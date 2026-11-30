import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { timingSafeEqual, createHash, randomUUID } from 'node:crypto'
import { config } from './config.js'
import { buildPage, hostFor, resetLibrarySession } from './runner.js'
import * as store from './store.js'
import { ensureIcon, readIcon } from './icons.js'

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web')
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' }

// ---------- login throttle: 10 failures / IP / 15 min ----------
const fails = new Map<string, number[]>()
const throttled = (ip: string) => (fails.get(ip) ?? []).filter((t) => t > Date.now() - 9e5).length >= 10
const recordFail = (ip: string) => fails.set(ip, [...(fails.get(ip) ?? []).filter((t) => t > Date.now() - 9e5), Date.now()])
const sha = (s: string) => createHash('sha256').update(s).digest()

// ---------- jobs: one at a time (they share the library login) ----------
type Job = { state: 'queued' | 'running' | 'done' | 'failed'; message: string; articleId?: string }
const jobs = new Map<string, Job>()
let queue: Promise<unknown> = Promise.resolve()
function startJob(url: URL, id: string, hint: string): string {
  const jobId = randomUUID()
  const job: Job = { state: 'queued', message: 'In der Warteschlange…' }
  jobs.set(jobId, job)
  setTimeout(() => jobs.delete(jobId), 36e5)
  queue = queue.then(async () => {
    job.state = 'running'
    try {
      store.saveArticle(await buildPage(url, id, (m) => (job.message = m), hint))
      Object.assign(job, { state: 'done', articleId: id })
    } catch (e: any) {
      Object.assign(job, { state: 'failed', message: e.message })
    }
  })
  return jobId
}

// ---------- http helpers ----------
const send = (res: ServerResponse, status: number, body: unknown = {}, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}
const readBody = (req: IncomingMessage): Promise<any> =>
  new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy() })
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}) } catch { reject(new Error('bad json')) } })
  })
const cookieToken = (req: IncomingMessage) => /(?:^|; )session=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
const clientIp = (req: IncomingMessage) =>
  config.trustProxy ? String(req.headers['x-real-ip'] ?? '') : req.socket.remoteAddress ?? ''
// Re-send a valid session cookie with the current attributes: sessions created before SameSite was
// changed from Strict to Lax would otherwise be withheld on links out of the sandboxed page snapshots.
const refreshCookie = (req: IncomingMessage): Record<string, string> =>
  store.validSession(cookieToken(req)) ? { 'set-cookie': cookie(cookieToken(req), config.sessionDays * 86400) } : {}
const cookie = (value: string, maxAge: number) =>
  `session=${value}; Path=${config.basePath || '/'}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`

// ---------- routes ----------
async function api(req: IncomingMessage, res: ServerResponse, path: string) {
  const method = req.method!
  // CSRF: state-changing calls must be same-origin JSON (SameSite=Lax cookie is the second layer)
  if (method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403)
  const authed = store.validSession(cookieToken(req))

  if (path === '/api/session') return send(res, 200, { authenticated: authed }, refreshCookie(req))
  if (path === '/api/login' && method === 'POST') {
    const ip = clientIp(req)
    if (throttled(ip)) return send(res, 429, { error: 'Zu viele Versuche. Bitte später erneut.' })
    const { password = '' } = await readBody(req)
    if (!timingSafeEqual(sha(String(password)), sha(config.appPassword))) {
      recordFail(ip)
      return send(res, 401, { error: 'Falsches Passwort.' })
    }
    return send(res, 200, {}, { 'set-cookie': cookie(store.createSession(), config.sessionDays * 86400) })
  }
  if (!authed) return send(res, 401)

  if (path === '/api/logout' && method === 'POST') {
    store.endSession(cookieToken(req))
    return send(res, 200, {}, { 'set-cookie': cookie('', 0) })
  }
  if (path === '/api/settings') {
    if (method === 'PUT') {
      try {
        const { providerId, options } = await readBody(req)
        store.setProviderSettings(String(providerId), options ?? {})
      } catch (e: any) { return send(res, 400, { error: e.message }) }
      await resetLibrarySession()
    }
    const s = store.getProviderSettings()
    // never send secrets back: only which fields are set, and the non-password values
    const fields = s ? store.providerList().find((p) => p.id === s.id)!.fields : []
    const values = Object.fromEntries(fields.filter((f: any) => f.type !== 'password').map((f: any) => [f.id, s!.options[f.id]]))
    return send(res, 200, { providerId: s?.id ?? null, values, providers: store.providerList() })
  }
  if (path === '/api/tiles') {
    if (method === 'PUT') {
      try {
        const tiles = (await readBody(req)).tiles
        if (!Array.isArray(tiles) || tiles.length > 30) throw new Error()
        store.setTiles(tiles.map((t: any) => ({ name: String(t.name).slice(0, 60), url: store.normalizeUrl(String(t.url)).href })))
      } catch { return send(res, 400, { error: 'Ungültige Kachel.' }) }
    }
    // attach logo + brand colour (fetched once per site, then cached)
    const tiles = await Promise.all(store.getTiles().map(async (t) => {
      const host = new URL(t.url).hostname
      const m = await ensureIcon(host)
      return { ...t, supported: !!hostFor(new URL(t.url)), icon: m.type ? `api/icon/${host}` : null, color: m.color ?? null }
    }))
    return send(res, 200, { tiles })
  }
  const icon = /^\/api\/icon\/([\w.-]+)$/.exec(path)
  if (icon) {
    const i = readIcon(icon[1])
    if (!i) return send(res, 404)
    res.writeHead(200, { 'content-type': i.type, 'cache-control': 'private, max-age=86400', 'content-security-policy': 'sandbox' })
    return res.end(i.data)
  }
  if (path === '/api/articles' && method === 'GET') return send(res, 200, { articles: store.listArticles() })
  if (path === '/api/articles' && method === 'POST') {
    let url: URL
    let hint = ''
    try { const body = await readBody(req); url = store.normalizeUrl(body.url); hint = String(body.hint ?? '').slice(0, 300) } catch { return send(res, 400, { error: 'Ungültige URL.' }) }
    if (!hostFor(url)) return send(res, 400, { error: 'Diese Nachrichtenseite wird nicht unterstützt.' })
    const id = store.articleId(url)
    if (store.getArticle(id)) return send(res, 200, { articleId: id })
    return send(res, 202, { jobId: startJob(url, id, hint) })
  }
  const article = /^\/api\/articles\/([a-f0-9]+)$/.exec(path)
  if (article && method === 'DELETE') { store.deleteArticle(article[1]); return send(res, 200) }
  const job = /^\/api\/jobs\/([\w-]+)$/.exec(path)
  if (job) return jobs.has(job[1]) ? send(res, 200, jobs.get(job[1])) : send(res, 404)
  send(res, 404)
}

// GET /read?url=…  the newspaper page in its original design (library text injected if it was paywalled)
function read(req: IncomingMessage, res: ServerResponse) {
  const base = config.basePath
  if (!store.validSession(cookieToken(req))) { res.writeHead(302, { location: base + '/' }); return res.end() }
  let url: URL
  try { url = store.normalizeUrl(new URL(req.url!, 'http://x').searchParams.get('url') ?? '') } catch { return send(res, 400, { error: 'Ungültige URL.' }) }
  if (!hostFor(url)) return send(res, 400, { error: 'Diese Nachrichtenseite wird nicht unterstützt.' })
  const a = store.getArticle(store.articleId(url))
  if (!a) return serveStatic(res, '/read.html') // loading page: starts the job, reloads when done
  const proto = config.trustProxy ? String(req.headers['x-forwarded-proto'] ?? 'https') : 'http'
  const origin = `${proto}://${req.headers.host}${base}`
  // The snapshot is third-party markup: no scripts at all, and a sandbox so it can't touch this origin.
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-store',
    ...refreshCookie(req),
    'content-security-policy': "sandbox allow-popups allow-popups-to-escape-sandbox; script-src 'none'; default-src * data: blob: 'unsafe-inline'; frame-ancestors 'none'",
  })
  res.end(a.html.replaceAll('bibbot-read:', `${origin}/read?url=`).replaceAll('bibbot-home:', `${origin}/`))
}

function serveStatic(res: ServerResponse, path: string) {
  const file = path === '/' ? '/index.html' : path
  const full = join(webDir, file)
  if (!full.startsWith(webDir + '/') || !existsSync(full)) return send(res, 404)
  res.writeHead(200, { 'content-type': MIME[extname(full)] ?? 'application/octet-stream' })
  res.end(readFileSync(full))
}

createServer(async (req, res) => {
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  let path = new URL(req.url!, 'http://x').pathname
  const base = config.basePath
  if (base) {
    if (path === base) { res.writeHead(301, { location: base + '/' }); return res.end() }
    if (!path.startsWith(base + '/')) return send(res, 404)
    path = path.slice(base.length)
  }
  try {
    if (path === '/healthz') return send(res, 200)
    if (path === '/read') return read(req, res)
    return path.startsWith('/api/') ? await api(req, res, path) : serveStatic(res, path)
  } catch (e) {
    console.error(e)
    send(res, 500, { error: 'Interner Fehler' })
  }
}).listen(config.port, () => console.log(`bibbot-web listening on :${config.port}`))
