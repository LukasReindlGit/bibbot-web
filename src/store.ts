import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { config } from './config.js'
import type { Article } from './runner.js'

const dir = (...p: string[]) => join(config.dataDir, ...p)
mkdirSync(dir('articles'), { recursive: true })

const readJson = <T>(path: string, fallback: T): T => {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return fallback }
}
const writeJson = (path: string, v: unknown) => writeFileSync(path, JSON.stringify(v), { mode: 0o600 })

// ---- articles (also the "recent" list) ----
const TRACKING = /^(utm_|fbclid|gclid|wt_|cmp|sc_)/i
export function normalizeUrl(raw: string): URL {
  const u = new URL(raw)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Ungültige URL')
  u.hash = ''
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
  return u
}
export const articleId = (u: URL) => createHash('sha1').update(u.href).digest('hex').slice(0, 16)

const articlePath = (id: string) => dir('articles', `${id.replace(/[^a-f0-9]/g, '')}.json`)
export const getArticle = (id: string) => readJson<Article | null>(articlePath(id), null)
export const saveArticle = (a: Article) => writeJson(articlePath(a.id), a)
export const deleteArticle = (id: string) => rmSync(articlePath(id), { force: true })
export const listArticles = () =>
  readdirSync(dir('articles'))
    .map((f) => readJson<Article | null>(dir('articles', f), null))
    .filter((a): a is Article => !!a)
    .map(({ html, ...meta }) => meta)
    .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))
    .slice(0, 50)

// ---- landing-page tiles (shared by all devices) ----
export type Tile = { name: string; url: string }
const DEFAULT_TILES: Tile[] = [
  { name: 'Süddeutsche Zeitung', url: 'https://www.sueddeutsche.de/' },
  { name: 'DER SPIEGEL', url: 'https://www.spiegel.de/' },
]
const tilesPath = dir('tiles.json')
export const getTiles = () => (existsSync(tilesPath) ? readJson<Tile[]>(tilesPath, DEFAULT_TILES) : DEFAULT_TILES)
export const setTiles = (tiles: Tile[]) => writeJson(tilesPath, tiles)

// ---- sessions ----
const sessionsPath = dir('sessions.json')
const sessions: Record<string, number> = readJson(sessionsPath, {}) // sha256(token) -> expiry ms
const hash = (t: string) => createHash('sha256').update(t).digest('hex')
export function createSession(): string {
  const token = createHash('sha256').update(crypto.randomUUID() + crypto.randomUUID()).digest('hex')
  const now = Date.now()
  for (const k in sessions) if (sessions[k] < now) delete sessions[k]
  sessions[hash(token)] = now + config.sessionDays * 864e5
  writeJson(sessionsPath, sessions)
  return token
}
export const validSession = (t: string) => (sessions[hash(t)] ?? 0) > Date.now()
export function endSession(t: string) { delete sessions[hash(t)]; writeJson(sessionsPath, sessions) }
