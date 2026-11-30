import { $, api, findUrl, readLink, setUnauthorizedHandler } from './common.js'

const app = document.getElementById('app')
const show = (...nodes) => app.replaceChildren(...nodes)
const fmt = (iso) => new Date(iso).toLocaleDateString('de-DE')

function showLogin(msg = '') {
  const pw = $('input', { type: 'password', placeholder: 'Passwort', autocomplete: 'current-password', required: true })
  const err = $('p', { className: 'error', textContent: msg })
  const form = $('form', { className: 'row' }, pw, $('button', { className: 'primary', textContent: 'Anmelden' }))
  form.onsubmit = async (e) => {
    e.preventDefault()
    try { await api('api/login', 'POST', { password: pw.value }); route() } catch (x) { err.textContent = x.message }
  }
  show($('h1', { textContent: 'BibBot Web' }), form, err)
}

async function showHome() {
  const [{ tiles }, { articles }, settings] = await Promise.all([api('api/tiles'), api('api/articles'), api('api/settings')])
  let editing = false
  const err = $('p', { className: 'error' })
  const input = $('input', { type: 'url', placeholder: 'Artikel-Link einfügen', required: true })
  const form = $('form', { className: 'row' }, input, $('button', { className: 'primary', textContent: 'Lesen' }))
  form.onsubmit = (e) => { e.preventDefault(); location.href = readLink(findUrl(input.value) || input.value) }

  const saveTiles = (t) => api('api/tiles', 'PUT', { tiles: t }).then(showHome).catch((x) => (err.textContent = x.message))
  const grid = $('div', { className: 'tiles' })
  const renderTiles = () => {
    grid.replaceChildren(...tiles.map((t, i) => {
      const badge = $('span', { className: 'logo letter', textContent: t.name.trim()[0]?.toUpperCase() ?? '?' })
      let logo = badge
      if (t.icon) {
        logo = $('img', { className: 'logo', src: t.icon, alt: '', loading: 'lazy' })
        logo.addEventListener('error', () => logo.replaceWith(badge)) // no logo found -> initial letter
      }
      // supported newspapers open through the app (original design + library text); others just open the site
      const link = t.supported ? { href: readLink(t.url) } : { href: t.url, target: '_blank', rel: 'noopener' }
      const el = $('a', { className: 'tile', ...link }, logo, $('span', { className: 'name', textContent: t.name }))
      if (t.color) el.style.setProperty('--tile-color', t.color)
      if (editing) {
        el.removeAttribute('href')
        el.append($('button', { className: 'link x', textContent: '✕', onclick: () => saveTiles(tiles.filter((_, j) => j !== i)) }))
      }
      return el
    }))
    if (editing) grid.append($('button', { className: 'tile add', textContent: '+ Kachel', onclick: () => {
      const name = prompt('Name der Seite?'), url = name && prompt('Adresse (https://…)?')
      if (url) saveTiles([...tiles, { name, url }])
    } }))
  }
  renderTiles()
  const edit = $('button', { className: 'link', textContent: 'Kacheln bearbeiten', onclick: () => { editing = !editing; renderTiles() } })

  const recent = $('ul', { className: 'recent' }, ...articles.map((a) =>
    $('li', {}, $('a', { href: readLink(a.url), textContent: a.title || a.url }), $('div', { className: 'meta' }, `${a.host} · ${fmt(a.fetchedAt)} · `,
      $('button', { className: 'link', textContent: 'Entfernen', onclick: () => api(`api/articles/${a.id}`, 'DELETE').then(showHome) })))))
  show(
    $('header', {}, $('h1', { textContent: 'BibBot Web' }),
      $('span', {}, $('a', { href: '#settings', textContent: 'Einstellungen' }), ' ', $('button', { className: 'link', textContent: 'Abmelden', onclick: () => api('api/logout', 'POST').then(route) }))),
    ...(settings.providerId ? [] : [$('p', {}, $('a', { href: '#settings', textContent: 'Bibliothek einrichten →' }), ' (nötig, um Artikel zu lesen)')]),
    form, err, $('h2', { textContent: 'Zeitungen' }), grid, edit,
    ...(articles.length ? [$('h2', { textContent: 'Zuletzt gelesen' }), recent] : []),
  )
}

async function showSettings() {
  const s = await api('api/settings')
  const err = $('p', { className: 'error' })
  const select = $('select', {}, $('option', { value: '', textContent: '– Bibliothek wählen –' }),
    ...s.providers.map((p) => $('option', { value: p.id, textContent: p.name, selected: p.id === s.providerId })))
  const fields = $('div')
  const renderFields = () => {
    const p = s.providers.find((x) => x.id === select.value)
    fields.replaceChildren(...(p?.fields ?? []).map((f) => $('label', {}, f.display, $('input', {
      name: f.id, type: f.type, autocomplete: 'off', required: f.type !== 'password' || select.value !== s.providerId,
      placeholder: f.type === 'password' && select.value === s.providerId ? '(gespeichert – leer lassen zum Behalten)' : '',
      value: select.value === s.providerId ? s.values[f.id] ?? '' : '',
    }))))
  }
  select.onchange = renderFields
  renderFields()
  const form = $('form', { className: 'stack' }, $('label', {}, 'Bibliothek', select), fields, $('button', { className: 'primary', textContent: 'Speichern' }), err)
  form.onsubmit = async (e) => {
    e.preventDefault()
    const options = Object.fromEntries([...fields.querySelectorAll('input')].map((i) => [i.name, i.value]))
    try { await api('api/settings', 'PUT', { providerId: select.value, options }); location.hash = '' } catch (x) { err.textContent = x.message }
  }
  show($('button', { className: 'link', textContent: '← Zurück', onclick: () => { location.hash = '' } }), $('h1', { textContent: 'Einstellungen' }),
    $('p', { className: 'meta', textContent: 'Zugangsdaten Ihrer Bibliothek (Bibliotheksausweis). Sie werden nur auf Ihrem Server gespeichert.' }), form)
}

async function route() {
  const { authenticated } = await api('api/session')
  if (!authenticated) return showLogin()
  // Android share target / deep link: /?url=…  or  /?text=Headline https://…
  const q = new URLSearchParams(location.search)
  const shared = findUrl(q.get('url') || q.get('text') || '')
  if (shared) return location.replace(readLink(shared))
  return location.hash === '#settings' ? showSettings() : showHome()
}
setUnauthorizedHandler(() => showLogin())
addEventListener('hashchange', route)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js')
route()
