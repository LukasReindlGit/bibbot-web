import { chromium, type Browser, type BrowserContext } from 'playwright'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { getProviderSettings } from './store.js'
import { sites, SourceBot } from './vendor.js'
import { setContext } from './shim/browser.js'
import { clean } from './sanitize.js'

export type Article = { id: string; url: string; host: string; title: string; date: string; html: string; fetchedAt: string }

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

// Front page of a newspaper -> list of article links (cached 10 min)
const fronts = new Map<string, { at: number; items: { title: string; url: string }[] }>()
export async function frontPage(url: URL, host: string) {
  const hit = fronts.get(url.href)
  if (hit && Date.now() - hit.at < 600_000) return hit.items
  await ready
  const ctx = await browser.newContext({ userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
  try {
    const page = await ctx.newPage()
    await page.goto(url.href, { waitUntil: 'load', timeout: 30_000 })
    await sites[host].testSetup?.(page).catch(() => {}) // consent banner
    await page.waitForTimeout(1500)
    const items = await page.evaluate((h) => {
      const seen = new Set<string>(), out: { title: string; url: string }[] = []
      for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        const u = new URL(a.href)
        if (u.host !== h || u.pathname.split('/').filter(Boolean).length < 2) continue
        if (/^\/(gutscheine|thema|autoren|service|newsletter|abo|shop|video)\b/.test(u.pathname)) continue
        u.hash = ''; u.search = ''
        const title = (a.querySelector('h1,h2,h3,h4,[class*=headline]') ?? a).textContent!.replace(/\s+/g, ' ').trim()
        if (title.length < 25 || seen.has(u.href)) continue
        seen.add(u.href)
        out.push({ title: title.slice(0, 200), url: u.href })
      }
      return out.slice(0, 60)
    }, host)
    fronts.set(url.href, { at: Date.now(), items })
    return items
  } finally {
    await ctx.close()
  }
}

// 1. open the article (paywalled) page and derive a library search query from it
async function readArticlePage(url: URL, host: string) {
  const ctx = await browser.newContext({ userAgent, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
  try {
    const page = await ctx.newPage()
    await page.goto(url.href, { waitUntil: 'load', timeout: 30_000 })
    const site = sites[host]
    await site.testSetup?.(page).catch(() => {}) // consent banners
    if (typeof site.waitOnLoad === 'number') await page.waitForTimeout(site.waitOnLoad)
    await page.addScriptTag({ content: injectJs })
    return await page.evaluate((h) => (window as any).__bibbot(h), host)
  } finally {
    await ctx.close()
  }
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

export async function fetchArticle(url: URL, id: string, onStatus: (m: string) => void): Promise<Article> {
  await ready
  const host = hostFor(url)
  if (!host) throw new Error('Diese Nachrichtenseite wird nicht unterstützt.')
  const site = sites[host]

  onStatus('Artikel wird geöffnet…')
  const info = await readArticlePage(url, host)
  if (!info.paywall) throw new Error('Kein Paywall erkannt – dieser Artikel ist vermutlich frei lesbar (über „Seite im Browser öffnen“).')
  // BibBot's selectors sometimes find no teaser text; the headline is a decent search query then
  info.articleInfo.query ||= info.title.replace(/[!:?;'"„“”«»/()]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 12).join(' ')
  if (!info.articleInfo.query) throw new Error('Aus dem Artikel konnte keine Suchanfrage ermittelt werden.')

  const parts = await readFromLibrary(site, info.articleInfo, onStatus)
  await library.storageState({ path: statePath })
  return {
    id, url: url.href, host, title: info.title, date: info.date,
    html: clean(parts.join('')), fetchedAt: new Date().toISOString(),
  }
}
