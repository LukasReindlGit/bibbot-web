import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { config } from './config.js'
import type { Article } from './runner.js'
import { providers } from './vendor.js'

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
// Library articles are kept; other pages (front pages, free articles) only for a few minutes.
const PAGE_TTL_MS = 10 * 60_000
export const isFresh = (a: Article) => a.kind === 'article' || Date.now() - Date.parse(a.fetchedAt) < PAGE_TTL_MS
export const getArticle = (id: string) => {
  const a = readJson<Article | null>(articlePath(id), null)
  return a && isFresh(a) ? a : null
}
export const saveArticle = (a: Article) => writeJson(articlePath(a.id), a)
export const deleteArticle = (id: string) => rmSync(articlePath(id), { force: true })
export const listArticles = () =>
  readdirSync(dir('articles'))
    .map((f) => readJson<Article | null>(dir('articles', f), null))
    .filter((a): a is Article => !!a && a.kind === 'article')
    .map(({ html, ...meta }) => meta)
    .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))
    .slice(0, 50)

// drop stale pages on startup
for (const f of readdirSync(dir('articles'))) {
  const a = readJson<Article | null>(dir('articles', f), null)
  if (!a || (a.kind !== 'article' && Date.now() - Date.parse(a.fetchedAt) > 864e5)) rmSync(dir('articles', f), { force: true })
}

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

// ---- library (provider) login, set on the settings page ----
export type ProviderSettings = { id: string; options: Record<string, string> }
const providerPath = dir('provider.json')
const fieldsOf = (id: string): { id: string; display: string; type: string }[] => (providers as any)[id]?.options ?? []
export const providerList = () => Object.entries<any>(providers).map(([id, p]) => ({ id, name: p.name, fields: p.options }))

export function getProviderSettings(): ProviderSettings | null {
  const saved = readJson<ProviderSettings | null>(providerPath, null)
  if (saved) return saved
  // optional fallback: PROVIDER + PROVIDER_<FIELD> env vars
  const id = process.env.PROVIDER
  if (!id || !fieldsOf(id).length) return null
  return { id, options: Object.fromEntries(fieldsOf(id).map((f) => [f.id, process.env[`PROVIDER_${f.id.toUpperCase()}`] ?? ''])) }
}
export function setProviderSettings(id: string, input: Record<string, string>) {
  const fields = fieldsOf(id)
  if (!fields.length) throw new Error('Unbekannte Bibliothek.')
  const old = getProviderSettings()?.id === id ? getProviderSettings()!.options : {}
  // a blank field keeps the stored value (so the password never has to be sent back)
  const options = Object.fromEntries(fields.map((f) => [f.id, String(input[f.id] || old[f.id] || '').trim()]))
  if (Object.values(options).some((v) => !v)) throw new Error('Bitte alle Felder ausfüllen.')
  writeJson(providerPath, { id, options })
}
