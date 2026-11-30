// Drives the *unmodified* upstream SourceBot through the Playwright shim against a
// fake library site (login form -> search -> article page).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import { setContext } from '../src/shim/browser'
import providers from '../vendor/bibbot/providers'
import sources from '../vendor/bibbot/sources'
import SourceBot from '../vendor/bibbot/sourcebot'

const page = (body: string) => `<!doctype html><meta charset=utf-8><body>${body}`
const server = createServer((req, res) => {
  const u = new URL(req.url!, 'http://x')
  const loggedIn = /ok=1/.test(req.headers.cookie ?? '')
  res.setHeader('content-type', 'text/html')
  if (u.pathname === '/login' && req.method === 'POST') { res.setHeader('set-cookie', 'ok=1; Path=/'); res.writeHead(302, { location: '/' }); return res.end() }
  if (u.pathname === '/search') return res.end(page(`<div id=out>${loggedIn ? `<a id=hit href="/a">Treffer ${u.searchParams.get('q')}</a>` : 'nope'}</div>`))
  if (u.pathname === '/a') return res.end(page('<div class=text><p>Absatz eins.</p><p>Absatz zwei.</p></div>'))
  res.end(page(loggedIn ? '<span id=in>drin</span>' : '<form method=post action=/login><input id=u><input id=p><button id=go>Login</button></form>'))
})

test('SourceBot logs in, searches and extracts via the shim', async () => {
  await new Promise<void>((r) => server.listen(0, r))
  const base = `http://localhost:${(server.address() as any).port}`
  ;(sources as any)['test.local'] = {
    loggedIn: '#in', start: base + '/', defaultParams: {},
    login: [[{ fill: { selector: '#u', key: 'options.username' } }, { fill: { selector: '#p', key: 'options.password' } }, { click: '#go' }]],
    search: [
      [{ message: 'suche' }, { url: base + '/search?q={query}' }],
      [{ click: '#hit' }],
      [{ extract: '.text' }],
    ],
  }
  ;(providers as any).test = { name: 'Test', web: '', params: {}, defaultSource: 'test.local', options: [], permissions: [] }

  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  setContext(await browser.newContext())
  try {
    const result = await new Promise<string[]>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 30_000)
      const bot = new (SourceBot as any)('test.local', 'test', { 'test.options.username': 'u', 'test.options.password': 'p' }, {}, { query: 'hallo' }, (m: any) => {
        if (m.type === 'success') { clearTimeout(t); resolve(m.content) }
        if (m.type === 'failed') { clearTimeout(t); reject(new Error(m.message)) }
      })
      bot.run()
    })
    assert.match(result.join(''), /Absatz eins.*Absatz zwei/)
  } finally {
    await browser.close()
    server.close()
  }
})
