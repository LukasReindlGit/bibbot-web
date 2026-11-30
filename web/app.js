const app = document.getElementById('app')
const $ = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...kids)
  return el
}
const api = async (path, method = 'GET', body) => {
  const res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && path !== 'api/login') return showLogin()
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`)
  return data
}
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

// pull the first http(s) link out of whatever was pasted/shared ("Headline https://…")
const findUrl = (text) => /https?:\/\/\S+/.exec(text || '')?.[0]

async function showHome() {
  const [{ tiles }, { articles }] = await Promise.all([api('api/tiles'), api('api/articles')])
  let editing = false
  const err = $('p', { className: 'error' })
  const input = $('input', { type: 'url', placeholder: 'Artikel-Link einfügen', required: true })
  const form = $('form', { className: 'row' }, input, $('button', { className: 'primary', textContent: 'Lesen' }))
  form.onsubmit = (e) => { e.preventDefault(); openArticle(findUrl(input.value) || input.value, err) }

  const saveTiles = (t) => api('api/tiles', 'PUT', { tiles: t }).then(showHome).catch((x) => (err.textContent = x.message))
  const grid = $('div', { className: 'tiles' })
  const renderTiles = () => {
    grid.replaceChildren(...tiles.map((t, i) => {
      const el = $('a', { className: 'tile', href: t.url, target: '_blank', rel: 'noopener', textContent: t.name })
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
    $('li', {}, $('a', { href: `#a=${a.id}`, textContent: a.title || a.url }), $('div', { className: 'meta', textContent: `${a.host} · ${fmt(a.fetchedAt)}` }))))
  show(
    $('header', {}, $('h1', { textContent: 'BibBot Web' }), $('button', { className: 'link', textContent: 'Abmelden', onclick: () => api('api/logout', 'POST').then(route) })),
    form, err, $('h2', { textContent: 'Zeitungen' }), grid, edit,
    ...(articles.length ? [$('h2', { textContent: 'Zuletzt gelesen' }), recent] : []),
  )
}

async function openArticle(url, errEl) {
  try {
    const r = await api('api/articles', 'POST', { url })
    if (r.articleId) return (location.hash = `a=${r.articleId}`)
    const status = $('p', { className: 'status', textContent: 'Wird geladen…' })
    show($('button', { className: 'link', textContent: '← Zurück', onclick: () => (location.href = './') }), status)
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000))
      const j = await api(`api/jobs/${r.jobId}`)
      status.textContent = j.message
      if (j.state === 'done') return (location.hash = `a=${j.articleId}`)
      if (j.state === 'failed') { status.className = 'status error'; return }
    }
  } catch (e) { (errEl || app.appendChild($('p'))).textContent = e.message; errEl && (errEl.className = 'error') }
}

async function showArticle(id) {
  const a = await api(`api/articles/${id}`)
  const body = $('article', {}, $('h1', { textContent: a.title }))
  body.insertAdjacentHTML('beforeend', a.html) // sanitized server-side
  show(
    $('header', {},
      $('button', { className: 'link', textContent: '← Zurück', onclick: () => { location.hash = '' } }),
      $('button', { className: 'link', textContent: 'Löschen', onclick: async () => { await api(`api/articles/${id}`, 'DELETE'); location.hash = '' } })),
    $('p', { className: 'meta' }, `${a.host} · ${a.date || fmt(a.fetchedAt)} · `, $('a', { href: a.url, textContent: 'Original', target: '_blank', rel: 'noopener' })),
    body,
  )
}

async function route() {
  const { authenticated } = await api('api/session')
  if (!authenticated) return showLogin()
  // Android share target / deep link: /?url=…  or  /?text=Headline https://…
  const q = new URLSearchParams(location.search)
  const shared = findUrl(q.get('url') || q.get('text') || '')
  if (shared) { history.replaceState(null, '', './'); return openArticle(shared) }
  const id = /^#a=([a-f0-9]+)$/.exec(location.hash)?.[1]
  return id ? showArticle(id) : showHome()
}
addEventListener('hashchange', route)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js')
route()
