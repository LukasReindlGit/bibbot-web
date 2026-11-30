// Minimal stand-in for `webextension-polyfill` (+ `chrome.scripting`) so the
// unmodified upstream SourceBot/TabRunner drive Playwright pages instead of
// browser tabs. Only the calls upstream actually makes are implemented.
import type { BrowserContext, Page } from 'playwright'

type Listener = (tabId: number, info: { status: string }) => void
const listeners = new Set<Listener>()
const pages = new Map<number, Page>()
let context: BrowserContext
let nextId = 1

export const setContext = (c: BrowserContext) => { context = c }

export const tabs = {
  async create({ url }: { url: string }) {
    const page = await context.newPage()
    const id = nextId++
    pages.set(id, page)
    page.on('load', () => listeners.forEach((l) => l(id, { status: 'complete' })))
    page.on('close', () => pages.delete(id))
    page.goto(url, { waitUntil: 'commit' }).catch((e) => console.error('goto failed:', e.message))
    return { id }
  },
  async remove(id: number) { await pages.get(id)?.close() },
  async update() {},
  onUpdated: {
    addListener: (l: Listener) => listeners.add(l),
    removeListener: (l: Listener) => listeners.delete(l),
  },
}

export const scripting = {
  async executeScript({ target, func, args = [] }: { target: { tabId: number }; func: Function; args?: unknown[] }) {
    const page = pages.get(target.tabId)
    if (!page) throw new Error('tab closed')
    try {
      const result = await page.evaluate(
        ({ src, a }) => (new Function(`return (${src})`)())(...a),
        { src: func.toString(), a: args },
      )
      return [{ result }]
    } catch (e: any) {
      // A click that navigates destroys the context; upstream expects that to be fine.
      if (/context was destroyed|navigation/i.test(e.message)) return [{ result: undefined }]
      throw e
    }
  },
}

;(globalThis as any).chrome = { scripting }
export const pageFor = (id: number) => pages.get(id)
