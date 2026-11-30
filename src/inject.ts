// Runs inside the news page. Same jobs as BibBot's content script:
//   __bibbot(host)         detect paywall, derive the library search query
//   __bibbotInsert(h, p)   put the library text where the paywall was (upstream SiteBot.showArticle)
//   __bibbotSnapshot()     serialise the page for serving: original design, no scripts
import sites from '../vendor/bibbot/sites'
import SiteBot from '../vendor/bibbot/sitebot'
import Extractor from '../vendor/bibbot/extractor'
import { BAR_CSS } from './bar'

const w = window as any
const resolveHost = (host: string) => [host, host.replace(/^(m|amp)\./, 'www.')].find((h) => sites[h])
w.__bibbotSites = sites

w.__bibbot = (host: string) => {
  const site = sites[host]
  const siteBot: any = { start() {}, hideBot() {}, startInfoExtraction() {} }
  const ex = new Extractor(site, document.body, siteBot)
  siteBot.extractor = ex
  siteBot.runSelectorQuery = (s: any) => ex.runSelectorQuery(s)
  const paywall = ex.hasPaywall()
  ex.shouldExtract() // runs the site's own pre-step (e.g. hiding the paywall)
  const text = (s: any) => { try { return s ? ex.runSelectorQuery(s) : '' } catch { return '' } }
  const og = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
  const articleInfo = ex.extractArticleInfo()
  if (!articleInfo.dateStart) {
    // some pages have no <time> the site selector can use: fall back to machine-readable metadata
    const iso = document.querySelector('meta[property="article:published_time"], meta[name="date"]')?.getAttribute('content')
      ?? /"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/.exec(document.documentElement.innerHTML)?.[1]
    if (iso) Object.assign(articleInfo, ex.extractDateQuery(iso.slice(0, 10), site.dateRange || [4, 1]))
  }
  return {
    paywall,
    articleInfo,
    title: text(site.selectors.headline) || og || document.title,
    date: text(site.selectors.date),
  }
}

w.__bibbotInsert = (host: string, parts: string[]) => {
  const bot = new SiteBot(sites[host], document.body, host as any)
  bot.extractor.shouldExtract()
  bot.showArticle(parts, null)
}

// Markers `bibbot-read:` / `bibbot-home:` are replaced by the server with its public URL when serving.
w.__bibbotSnapshot = (host: string) => {
  const doc = document.cloneNode(true) as Document
  // CSS-in-JS often adds rules via the CSSOM only: copy them into the style text
  const live = [...document.querySelectorAll('style')]
  const copy = [...doc.querySelectorAll('style')]
  live.forEach((s, i) => {
    if (s.textContent?.trim() || !s.sheet) return
    try { copy[i].textContent = [...s.sheet.cssRules].map((r) => r.cssText).join('\n') } catch {}
  })
  // hide every paywall/subscription box the site defines (the extension only needs the first one)
  for (const sel of [sites[host]?.selectors.paywall].flat()) {
    if (typeof sel === 'string') doc.querySelectorAll<HTMLElement>(sel).forEach((e) => e.style.setProperty('display', 'none', 'important'))
  }
  doc.querySelectorAll('script, noscript, iframe, base, meta[http-equiv], link[rel~=preload], link[rel~=modulepreload], link[rel~=prefetch]').forEach((e) => e.remove())
  doc.querySelectorAll('*').forEach((el) => [...el.attributes].forEach((a) => /^on/i.test(a.name) && el.removeAttribute(a.name)))
  // Lazy-loading scripts (lazysizes & co.) keep the real URL in data-src while src is a placeholder.
  // Without scripts those images would stay empty, so move the real URL into src/srcset.
  const placeholder = (v: string | null) => !v || v.startsWith('data:') || /placeholder|blank|spacer|1x1/i.test(v)
  doc.querySelectorAll<HTMLElement>('img, source').forEach((el) => {
    const get = (...names: string[]) => names.map((n) => el.getAttribute(n)).find(Boolean) ?? null
    const src = get('data-src', 'data-lazy-src', 'data-original', 'data-lazy')
    const srcset = get('data-srcset', 'data-lazy-srcset')
    if (src && el.tagName === 'IMG' && placeholder(el.getAttribute('src'))) el.setAttribute('src', src)
    if (srcset && placeholder(el.getAttribute('srcset'))) el.setAttribute('srcset', srcset)
    if (src || srcset) el.classList.replace('lazyload', 'lazyloaded') // CSS often hides .lazyload until the script flips it
    if (el.getAttribute('sizes') === 'auto') el.setAttribute('sizes', '100vw')
  })
  // links to supported newspapers go back through the app (so they get the library treatment too)
  doc.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    try {
      const u = new URL(a.getAttribute('href')!, location.href)
      if (!/^https?:$/.test(u.protocol)) return
      u.hash = ''
      // the link text travels along as a search hint (the page itself may be unreachable for the server)
      // best headline-like text for this link: visible text, nearby heading, image alt, then title/aria-label
      const text = ([a.textContent, a.closest('article, li, section, div')?.querySelector('h1, h2, h3')?.textContent, a.querySelector('img')?.getAttribute('alt'),
        a.getAttribute('title'), a.getAttribute('aria-label')].map((t) => (t ?? '').replace(/\s+/g, ' ').replace(/^\w*verlinkung:\s*/i, '').trim()).find((t) => t.length > 15) ?? '').slice(0, 160)
      a.setAttribute('href', resolveHost(u.host) ? 'bibbot-read:' + encodeURIComponent(u.href) + (text.length > 15 ? '&t=' + encodeURIComponent(text) : '') : u.href)
      a.removeAttribute('target')
    } catch {}
  })
  // Consent/paywall dialogs lock scrolling (fixed body, overflow hidden) and their CSS outranks ours,
  // so drop the lock classes and the dialog containers, then force normal flow inline.
  doc.querySelectorAll('[id^="sp_message"], [class*="sp_message"]').forEach((e) => e.remove())
  for (const el of [doc.documentElement, doc.body]) {
    el.className = el.className.split(/\s+/).filter((c) => !/^(sp-message-open|no-?scroll|scroll-?lock\w*|modal-open|is-locked|overflow-hidden)$/.test(c)).join(' ')
    for (const [k, v] of [['overflow', 'visible'], ['position', 'static'], ['height', 'auto']]) el.style.setProperty(k, v, 'important')
  }
  const base = doc.createElement('base')
  base.href = location.href
  doc.head.prepend(base)
  const style = doc.createElement('style')
  style.textContent = BAR_CSS
  doc.head.append(style)
  const back = doc.createElement('a')
  back.setAttribute('data-bibbot', '')
  back.href = 'bibbot-home:'
  back.textContent = '← BibBot'
  doc.body.prepend(back)
  return '<!doctype html>' + doc.documentElement.outerHTML
}
