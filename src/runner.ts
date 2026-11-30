import { chromium, type Browser, type BrowserContext } from 'playwright'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, providerOptions } from './config.js'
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

export const hostFor = (url: URL) => [url.host, url.host.replace(/^(m|amp)\./, 'www.')].find((h) => sites[h])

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
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Zeitüberschreitung bei der Bibliothek')), config.jobTimeoutMs)
    const done = (fn: () => void) => { clearTimeout(timer); fn() }
    const bot = new SourceBot(site.source, config.providerId, providerOptions, site.sourceParams, articleInfo, (m: any) => {
      if (m.type === 'status') {
        if (m.action === 'interaction_required') done(() => reject(new Error('Die Bibliothek verlangt ein Captcha – bitte später erneut versuchen.')))
        else if (m.message) onStatus(m.message)
      } else if (m.type === 'success') done(() => resolve(m.content))
      else if (m.type === 'failed') done(() => reject(new Error(m.message)))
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
  if (!info.articleInfo.query) throw new Error('Aus dem Artikel konnte keine Suchanfrage ermittelt werden.')

  const parts = await readFromLibrary(site, info.articleInfo, onStatus)
  await library.storageState({ path: statePath })
  return {
    id, url: url.href, host, title: info.title, date: info.date,
    html: clean(parts.join('')), fetchedAt: new Date().toISOString(),
  }
}
