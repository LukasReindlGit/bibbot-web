import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18765
const base = `http://localhost:${PORT}/bib`
let proc: ChildProcess
let cookie = ''
const call = (path: string, method = 'GET', body?: unknown) =>
  fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined })

before(async () => {
  proc = spawn('node', ['dist/server.js'], {
    env: { ...process.env, PORT: String(PORT), BASE_PATH: '/bib', DATA_DIR: mkdtempSync(join(tmpdir(), 'bb-')), APP_PASSWORD: 'correct horse battery', INSECURE_COOKIES: '1' },
    stdio: 'ignore',
  })
  for (let i = 0; i < 50; i++) { try { if ((await call('/healthz')).ok) return } catch {} await new Promise((r) => setTimeout(r, 200)) }
  throw new Error('server did not start')
})
after(() => proc.kill())

test('base path: redirect, 404 outside, static files', async () => {
  assert.equal((await fetch(`http://localhost:${PORT}/bib`, { redirect: 'manual' })).status, 301)
  assert.equal((await fetch(`http://localhost:${PORT}/`)).status, 404)
  assert.match(await (await call('/')).text(), /BibBot Web/)
  assert.equal((await call('/../package.json')).status, 404)
})

test('api needs login; wrong password rejected; session cookie works', async () => {
  assert.equal((await call('/api/tiles')).status, 401)
  assert.equal((await call('/api/login', 'POST', { password: 'nope' })).status, 401)
  const ok = await call('/api/login', 'POST', { password: 'correct horse battery' })
  assert.equal(ok.status, 200)
  const set = ok.headers.get('set-cookie')!
  assert.match(set, /Path=\/bib/)
  assert.match(set, /HttpOnly/)
  cookie = set.split(';')[0]
  assert.equal((await call('/api/tiles')).status, 200)
})

test('a valid session cookie is re-issued as SameSite=Lax (heals old Strict cookies)', async () => {
  const set = (await call('/api/session')).headers.get('set-cookie')!
  assert.match(set, /SameSite=Lax/)
  assert.equal(set.split(';')[0], cookie)
  assert.equal((await fetch(`${base}/api/session`)).headers.get('set-cookie'), null) // nothing to refresh without a session
})

test('default tiles, editing tiles, tile url validation', async () => {
  const { tiles } = await (await call('/api/tiles')).json()
  assert.deepEqual(tiles.map((t: any) => t.name), ['Süddeutsche Zeitung', 'DER SPIEGEL'])
  const put = await call('/api/tiles', 'PUT', { tiles: [...tiles, { name: 'Zeit', url: 'https://www.zeit.de' }] })
  assert.equal((await put.json()).tiles.length, 3)
  assert.equal((await call('/api/tiles', 'PUT', { tiles: [{ name: 'x', url: 'javascript:alert(1)' }] })).status, 400)
})

test('article requests: unsupported and invalid urls are rejected', async () => {
  assert.equal((await call('/api/articles', 'POST', { url: 'https://example.com/x' })).status, 400)
  assert.equal((await call('/api/articles', 'POST', { url: 'not a url' })).status, 400)
  assert.equal((await call('/api/articles/zzz')).status, 404)
})

test('/read: needs login, rejects unsupported sites, shows the loading page for new articles', async () => {
  const anon = await fetch(`${base}/read?url=https://www.spiegel.de/`, { redirect: 'manual' })
  assert.equal(anon.status, 302)
  assert.equal((await call('/read?url=https%3A%2F%2Fexample.com%2Fx')).status, 400)
  const page = await call('/read?url=https%3A%2F%2Fwww.spiegel.de%2Fx-a-1')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /read\.js/)
})

test('login is throttled after repeated failures', async () => {
  let last = 0
  for (let i = 0; i < 12; i++) last = (await call('/api/login', 'POST', { password: 'bad' + i })).status
  assert.equal(last, 429)
})

test('settings: saving the library login keeps the password secret', async () => {
  cookie = cookie || ''
  const before = await (await call('/api/settings')).json()
  assert.equal(before.providerId, null)
  assert.ok(before.providers.length > 5)
  assert.equal((await call('/api/settings', 'PUT', { providerId: 'nope', options: {} })).status, 400)
  assert.equal((await call('/api/settings', 'PUT', { providerId: 'voebb.de', options: { username: 'u' } })).status, 400)
  const ok = await (await call('/api/settings', 'PUT', { providerId: 'voebb.de', options: { username: 'u', password: 'secret-pw' } })).json()
  assert.equal(ok.providerId, 'voebb.de')
  assert.equal(ok.values.username, 'u')
  assert.doesNotMatch(JSON.stringify(ok.values), /secret-pw/)
  // blank password on update keeps the stored one
  assert.equal((await call('/api/settings', 'PUT', { providerId: 'voebb.de', options: { username: 'u2', password: '' } })).status, 200)
})
