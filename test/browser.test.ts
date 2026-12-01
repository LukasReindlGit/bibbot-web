// The browser must run only while it is needed: start on demand, close when idle, recover from a crash.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

Object.assign(process.env, { APP_PASSWORD: 'correct horse battery', DATA_DIR: mkdtempSync(join(tmpdir(), 'bb-')), BROWSER_IDLE_SECONDS: '1' })
const { withBrowser, browserRunning, killBrowserForTest } = await import('../src/runner')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('browser starts on demand, closes when idle, starts again on next use', async () => {
  assert.equal(browserRunning(), false) // nothing launched at startup
  assert.equal(await withBrowser(async () => browserRunning()), true)
  assert.equal(browserRunning(), true)   // still warm right after the job
  await sleep(2500)
  assert.equal(browserRunning(), false)  // closed after the idle time
  assert.equal(await withBrowser(async () => browserRunning()), true) // and back when used
})

test('overlapping jobs keep the browser open until the last one is done', async () => {
  const slow = withBrowser(async () => { await sleep(1800); return browserRunning() })
  await withBrowser(async () => {})
  await sleep(1500) // idle time of the short job has passed, the long one still runs
  assert.equal(browserRunning(), true)
  assert.equal(await slow, true)
})

test('a crashed browser is replaced and the job retried once', async () => {
  let runs = 0
  const result = await withBrowser(async () => {
    runs++
    if (runs === 1) { await killBrowserForTest(); throw new Error('Target page, context or browser has been closed') }
    return browserRunning()
  })
  assert.equal(runs, 2)
  assert.equal(result, true)
})
