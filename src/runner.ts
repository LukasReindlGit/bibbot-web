import { chromium, type Browser, type BrowserContext } from 'playwright'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { getProviderSettings } from './store.js'
import { sites, SourceBot } from './vendor.js'
import { setContext } from './shim/browser.js'
import { clean } from './sanitize.js'

// kind 'article' = paywall replaced with the library text; 'page' = anything else (front page, free article)
export type Article = { id: string; url: string; host: string; title: string; date: string; kind: 'article' | 'page'; html: string; fetchedAt: string }

const injectJs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'inject.js'), 'utf8')
const statePath = join(config.dataDir, 'library-state.json')
const UA_TAIL = 'Safari/537.36'

let browser: Browser
let library: BrowserContext
let userAgent: string

async function start() {
  browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} ${UA_TAIL}`
  library = await browser.newContext({
    userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin',
    storageState: existsSync(statePath) ? statePath : undefined, // keeps the library login between runs
  })
  setContext(library)
}
const ready = start()

// call after the library login changed: forget the old library session
export async function resetLibrarySession() {
  await ready
  await library.clearCookies()
  rmSync(statePath, { force: true })
}

export const hostFor = (url: URL) => [url.host, url.host.replace(/^(m|amp)\./, 'www.')].find((h) => sites[h])

// 1. open the page in a browser, like a visitor would
async function openPage(url: URL, host: string) {
  const ctx = await browser.newContext({ userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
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
  await page.addScriptTag({ content: injectJs })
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
      else if (m.type === 'failed') done(() => reject(new Error(String(m.message).replace(/^Error: /, ''))))
    })
    bot.run().catch((e: Error) => done(() => reject(e)))
  })
}

const words = (s: string) => [...new Set(s.toLowerCase().match(/[a-zäöüß]{5,}/g) ?? [])]
// Is the library text really this article? (the press-database search can return a neighbour)
function looksRight(parts: string[], reference: string) {
  const ref = words(reference)
  if (ref.length < 4) return true
  const text = parts.join(' ').replace(/<[^>]+>/g, ' ').toLowerCase()
  const hits = ref.filter((w) => text.includes(w)).length
  return hits >= 3 && hits / ref.length >= 0.4
}

export async function buildPage(url: URL, id: string, onStatus: (m: string) => void): Promise<Article> {
  await ready
  const host = hostFor(url)
  if (!host) throw new Error('Diese Nachrichtenseite wird nicht unterstützt.')

  onStatus('Seite wird geöffnet…')
  const { ctx, page } = await openPage(url, host)
  try {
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
