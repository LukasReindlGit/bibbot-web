// The in-page half: inject the library text like the extension, then snapshot the page for serving.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const html = `<!doctype html><html class="sp-message-open"><head><title>t</title>
<style id=a>.main{color:red} html.sp-message-open body{position:fixed!important;overflow:hidden!important}</style><style id=b></style></head>
<body onload="alert(1)" style="position:fixed;overflow:hidden"><div style="height:3000px"></div><h1>Titel der Meldung mit genug Wörtern</h1>
<div class=pay>Bitte zahlen</div><div class=pay id=p2>Nochmal zahlen</div><div class=main><p>Teaser</p></div>
<img src="/pic.png"><img class="lazyload" src="data:image/gif;base64,R0lGOD" data-src="/lazy.png" sizes="auto"><picture><source data-srcset="/a.webp 1x"><img class="lazyload" src="data:image/svg+xml,%3Csvg%3E" data-src="/b.png"></picture><a href="https://www.spiegel.de/politik/x-a-1" target=_blank>spiegel</a><a href="https://example.com/z">other</a>
<div id="promo" style="position:fixed;bottom:0;width:100%;height:200px"><button>Dialog schließen</button>Jahresabo gratis</div><div id="veil" style="position:fixed;inset:0"></div><header id="top" style="position:fixed;top:0">Menü</header>
<script>document.title='changed'</script><noscript>nojs</noscript><iframe src="https://ads.example"></iframe>
<script>document.getElementById('b').sheet.insertRule('.cssom{color:blue}')</script></body></html>`

test('insert replaces the paywall with the library text; snapshot keeps design, drops scripts', async () => {
  const server = createServer((_, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(html) })
  await new Promise<void>((r) => server.listen(0, r))
  const host = `localhost:${(server.address() as any).port}`
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    await page.goto(`http://${host}/`)
    await page.addScriptTag({ content: readFileSync('dist/inject.js', 'utf8') })
    await page.evaluate((h) => {
      ;(window as any).__bibbotSites[h] = { selectors: { query: 'h1', paywall: '.pay', main: '.main', headline: 'h1' }, source: 'genios.de', sourceParams: {} }
    }, host)

    const info = await page.evaluate((h) => (window as any).__bibbot(h), host)
    assert.equal(info.paywall, true)
    assert.match(info.articleInfo.query, /Titel der Meldung/)

    await page.evaluate((h) => (window as any).__bibbotInsert(h, ['<p>Volltext eins.</p>', '<p>Volltext zwei.</p>']), host)
    const snap: string = await page.evaluate((h) => (window as any).__bibbotSnapshot(h), host)

    assert.match(snap, /Volltext eins\.<\/p><p>Volltext zwei\./)
    assert.doesNotMatch(snap, /Teaser/)                       // main area was replaced
    assert.match(snap, /class="pay"[^>]*display: ?none/)      // paywall hidden
    assert.match(snap, /id="p2"[^>]*display: ?none/)         // every paywall box hidden, not just the first
    assert.match(snap, /\.main\{color:red\}/)                 // original CSS kept
    assert.match(snap, /\.cssom\s*\{\s*color: blue/)          // CSSOM-only rules copied into the markup
    assert.match(snap, /<img src="\/pic\.png">/)              // pictures kept (resolved through <base>)
    assert.match(snap, /<img class="lazyloaded" src="\/lazy\.png"/)       // lazy images get their real src
    assert.match(snap, /<source data-srcset="\/a\.webp 1x" srcset="\/a\.webp 1x"/)
    assert.match(snap, /src="\/b\.png"/)
    assert.match(snap, new RegExp(`<base href="http://${host}/">`))
    assert.doesNotMatch(snap, /<script|onload|<iframe|<noscript/i)
    assert.match(snap, /href="bibbot-read:https%3A%2F%2Fwww\.spiegel\.de%2Fpolitik%2Fx-a-1"/) // supported paper -> via the app
    assert.match(snap, /href="https:\/\/example\.com\/z"/)    // everything else untouched
    assert.doesNotMatch(snap, /id="promo"|id="veil"/)        // pop-ups and tap-blocking layers dropped
    assert.match(snap, /id="top"/)                            // normal fixed header kept
    assert.match(snap, /data-bibbot[^>]*href="bibbot-home:"/)

    // the snapshot must scroll even though the original body was scroll-locked
    const view = await browser.newPage({ viewport: { width: 390, height: 700 } })
    await view.setContent(snap)
    const scrolled = await view.evaluate(() => { scrollTo(0, 500); return [document.scrollingElement!.scrollTop, document.scrollingElement!.scrollHeight] })
    assert.equal(scrolled[0], 500)
    assert.ok(scrolled[1] > 3000)
  } finally {
    await browser.close()
    server.close()
  }
})
