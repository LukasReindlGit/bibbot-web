import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { getProviderSettings } from './store.js'
import { sites, SourceBot } from './vendor.js'
import { setContext } from './shim/browser.js'
import { clean } from './sanitize.js'
import { BAR_CSS } from './bar.js'

// kind 'article' = paywall replaced with the library text; 'page' = anything else (front page, free article)
export type Article = { id: string; url: string; host: string; title: string; date: string; kind: 'article' | 'page'; html: string; fetchedAt: string }

let injectJs = ''
const inject = () => (injectJs ||= readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'inject.js'), 'utf8'))
const statePath = join(config.dataDir, 'library-state.json')
const UA_TAIL = 'Safari/537.36'

// ---- browser lifecycle: started on demand, closed when idle, relaunched if it dies ----
let browser: Browser | null = null
let library: BrowserContext // the logged-in-to-the-library context; its cookies are persisted in statePath
let userAgent = ''
let launching: Promise<void> | null = null
let active = 0
let idleTimer: NodeJS.Timeout | undefined

async function launch() {
  const b = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  b.on('disconnected', () => { if (browser === b) browser = null }) // crash / OOM kill: next job starts a new one
  userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${b.version()} ${UA_TAIL}`
  library = await b.newContext({
    userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin',
    storageState: existsSync(statePath) ? statePath : undefined, // keeps the library login between runs
  })
  setContext(library)
  browser = b
}

async function closeBrowser() {
  const b = browser
  if (!b || active > 0) return
  browser = null
  await library.storageState({ path: statePath }).catch(() => {})
  await b.close().catch(() => {})
}

// Runs `fn` with a live browser. The browser closes `browserIdleMs` after the last user is done.
async function withBrowser<T>(fn: () => Promise<T>): Promise<T> {
  clearTimeout(idleTimer)
  active++
  try {
    for (let attempt = 0; ; attempt++) {
      if (!browser?.isConnected()) {
        launching ??= launch().finally(() => { launching = null })
        await launching
      }
      try {
        return await fn()
      } catch (e: any) {
        // the browser died under us: retry once with a fresh one
        if (attempt === 0 && !browser?.isConnected()) continue
        throw e
      }
    }
  } finally {
    if (--active === 0) idleTimer = setTimeout(closeBrowser, config.browserIdleMs)
  }
}

// for tests/diagnostics
export const browserRunning = () => !!browser?.isConnected()
export const killBrowserForTest = () => browser?.close()
export { withBrowser }

// call after the library login changed: forget the old library session
export async function resetLibrarySession() {
  await library?.clearCookies().catch(() => {}) // only exists while a browser has run
  rmSync(statePath, { force: true })
}

export const hostFor = (url: URL) => [url.host, url.host.replace(/^(m|amp)\./, 'www.')].find((h) => sites[h])

// 1. open the page in a browser, like a visitor would
async function openPage(url: URL, host: string) {
  const ctx = await browser!.newContext({ userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
  const page = await ctx.newPage()
  await page.goto(url.href, { waitUntil: 'load', timeout: 30_000 })
  const site = sites[host]
  await site.testSetup?.(page).catch(() => {}) // consent banners
  if (typeof site.waitOnLoad === 'number') await page.waitForTimeout(site.waitOnLoad)
  // scroll through once so lazy-loaded images get their real src
  await page.evaluate(async () => {
    for (let y = 0; y < Math.min(document.body.scrollHeight, 20000); y += 700) {
      scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 100))
    }
    scrollTo(0, 0)
  })
  await page.addScriptTag({ content: inject() })
  return { ctx, page }
}

// 2. log in to the library (upstream SourceBot) and extract the article text
function readFromLibrary(site: any, articleInfo: any, onStatus: (m: string) => void): Promise<string[]> {
  const provider = getProviderSettings()
  if (!provider) return Promise.reject(new Error('Bibliothek ist noch nicht eingerichtet (Einstellungen).'))
  // BibBot keeps provider options under "<provider>.options.<field>"
  const providerOptions = Object.fromEntries(Object.entries(provider.options).map(([k, v]) => [`${provider.id}.options.${k}`, v]))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Zeitüberschreitung bei der Bibliothek')), config.jobTimeoutMs)
    const done = (fn: () => void) => { clearTimeout(timer); fn() }
    const bot = new SourceBot(site.source, provider.id, providerOptions, site.sourceParams, articleInfo, (m: any) => {
      if (m.type === 'status') {
        if (m.action === 'interaction_required') done(() => reject(new Error('Die Bibliothek verlangt ein Captcha – bitte später erneut versuchen.')))
        else if (m.message) onStatus(m.message)
      } else if (m.type === 'success') done(() => resolve(m.content))
      else if (m.type === 'failed') done(() => reject(new Error(String(m.message).replace(/^Error: /, '').replace(/^failed to find content$/, 'Artikel nicht gefunden'))))
    })
    bot.run().catch((e: Error) => done(() => reject(e)))
  })
}

// ä/ö/ü/ß and their ae/oe/ue/ss spellings (URL slugs) must compare equal
const fold = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
const words = (s: string) => [...new Set(fold(s).match(/[a-z]{5,}/g) ?? [])]
// Is the library text really this article? (the press-database search can return a neighbour)
function looksRight(parts: string[], reference: string, strict = false) {
  const ref = words(reference)
  if (ref.length < 4) return !strict // too little to compare: fine for BibBot's own queries, not for guesses
  const text = fold(parts.join(' ').replace(/<[^>]+>/g, ' '))
  const hits = ref.filter((w) => text.includes(w)).length
  return hits >= 3 && hits / ref.length >= 0.4
}

// Some papers answer a server with a bot check instead of the article.
const isBlocked = (page: Page) =>
  page.evaluate(() => document.body.innerText.length < 700 && /Access to this page has been denied|Bestätigung erforderlich|Button gedrückt|verify you are (a )?human/i.test(document.body.innerText))

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const BLANK_INFO = { edition: '', dateStart: '', dateEnd: '', dateUSStart: '', dateUSEnd: '' }

// Fallback for blocked pages: search the library with the headline the user tapped (or the URL slug)
// and show the text in a plain reader. No original design, but the article is readable.
async function readerFromLibrary(url: URL, host: string, id: string, hint: string, onStatus: (m: string) => void): Promise<Article> {
  const slug = url.pathname.split('/').filter(Boolean).pop()?.replace(/(-a-[0-9a-f-]{36}|-?e?\d[\d.]*|\.html?)$/i, '') ?? ''
  // link texts look like "Kicker:Headline …"; the kicker only dilutes the search
  const headline = hint.replace(/^[^:]{2,40}:(?=\S)/, '')
  const queries = [...new Set([headline.split(/\s+/).slice(0, 10).join(' '), slug.split('-').filter((w) => w.length > 2).join(' ')].filter((q) => words(q).length >= 3))]
  if (!queries.length) throw new Error('Die Seite blockiert den Server (Bot-Prüfung), und ohne Überschrift lässt sich der Artikel nicht sicher in der Bibliothek finden. Bitte den Artikel über die Startseite öffnen.')
  onStatus('Seite blockiert den Server – suche den Text in der Bibliothek…')
  // Guessed queries must be verifiable: the text has to contain the query's words, or we'd risk showing a different article.
  let parts: string[] | null = null
  let failure: Error = new Error('Artikel nicht gefunden.')
  for (const query of queries) {
    try {
      const found = await readFromLibrary(sites[host], { ...BLANK_INFO, query }, onStatus)
      if (looksRight(found, query, true)) { parts = found; break }
      failure = new Error('Artikel nicht gefunden (der Treffer passte nicht zum Artikel).')
    } catch (e: any) { failure = e }
  }
  if (!parts) throw failure
  await library.storageState({ path: statePath })
  const title = (headline || slug.replace(/-/g, ' ')).slice(0, 100)
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{max-width:40rem;margin:0 auto;padding:4rem 16px 3rem;font:1.15rem/1.65 Georgia,serif;color:#1b1b1b;background:#fafaf7}@media(prefers-color-scheme:dark){body{background:#121212;color:#e8e6e1}}h1{font:700 1.5rem/1.25 system-ui,sans-serif}.note{font:.85rem system-ui,sans-serif;color:#6b7280}a{color:#b45309}${BAR_CSS}</style></head>
<body><a data-bibbot href="bibbot-home:">← BibBot</a><h1>${esc(title)}</h1>
<p class="note">${esc(host)} lässt den Server nicht auf die Seite – hier der Text aus der Bibliothek. <a href="${esc(url.href)}">Original öffnen</a></p>${parts.map(clean).join('')}</body></html>`
  return { id, url: url.href, host, title, date: '', kind: 'article', html, fetchedAt: new Date().toISOString() }
}

export const buildPage = (url: URL, id: string, onStatus: (m: string) => void, hint = ''): Promise<Article> =>
  withBrowser(() => build(url, id, onStatus, hint))

async function build(url: URL, id: string, onStatus: (m: string) => void, hint: string): Promise<Article> {
  const host = hostFor(url)
  if (!host) throw new Error('Diese Nachrichtenseite wird nicht unterstützt.')

  onStatus('Seite wird geöffnet…')
  const { ctx, page } = await openPage(url, host)
  try {
    if (await isBlocked(page)) return await readerFromLibrary(url, host, id, hint, onStatus)
    const info = await page.evaluate((h) => (window as any).__bibbot(h), host)
    let kind: Article['kind'] = 'page'
    if (info.paywall) {
      // BibBot's own query first; the headline is the fallback (and the only query if its selectors found nothing)
      const headline = info.title.replace(/[!:?;'"„“”«»/()]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 12).join(' ')
      const queries = [...new Set([info.articleInfo.query, headline].filter(Boolean))]
      if (!queries.length) throw new Error('Aus dem Artikel konnte keine Suchanfrage ermittelt werden.')
      let parts: string[] | null = null
      let failure: Error | null = null
      for (const query of queries) {
        try {
          const found = await readFromLibrary(sites[host], { ...info.articleInfo, query }, onStatus)
          if (looksRight(found, `${info.articleInfo.query} ${info.title}`)) { parts = found; break }
          failure = new Error('Artikel nicht gefunden (der Treffer passte nicht zum Artikel).')
        } catch (e: any) { failure = e }
      }
      if (!parts) throw failure!
      await library.storageState({ path: statePath })
      await page.evaluate(([h, p]) => (window as any).__bibbotInsert(h, p), [host, parts.map(clean)] as const)
      kind = 'article'
    }
    const html: string = await page.evaluate((h) => (window as any).__bibbotSnapshot(h), host)
    return { id, url: url.href, host, title: info.title, date: info.date, kind, html, fetchedAt: new Date().toISOString() }
  } finally {
    await ctx.close()
  }
}
