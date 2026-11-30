// Site logos for the tiles: fetched once from the site itself, cached in data/icons.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.js'

const dir = join(config.dataDir, 'icons')
mkdirSync(dir, { recursive: true })

type Meta = { type?: string; color?: string; at: number }
const DAY = 864e5
const safeHost = (h: string) => h.toLowerCase().replace(/[^a-z0-9.-]/g, '')

// The server fetches user-supplied URLs, so refuse anything that resolves to a private address.
const isPrivate = (ip: string) =>
  /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|::1$|f[cd]|fe80)/i.test(ip) || ip === '::'
async function assertPublic(u: URL) {
  if (u.protocol !== 'https:') throw new Error('https only')
  const ips = isIP(u.hostname) ? [u.hostname] : (await lookup(u.hostname, { all: true })).map((a) => a.address)
  if (!ips.length || ips.some(isPrivate)) throw new Error('private address')
}
async function get(url: string, hops = 3): Promise<Response> {
  const u = new URL(url)
  await assertPublic(u)
  const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; bibbot-web)' } })
  if (res.status >= 300 && res.status < 400 && res.headers.get('location') && hops > 0) return get(new URL(res.headers.get('location')!, u).href, hops - 1)
  return res
}

// white/near-white theme colours would make an invisible accent
const tooLight = (hex: string) => {
  const h = hex.slice(1).length < 6 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  return 0.299 * r + 0.587 * g + 0.114 * b > 225
}

function pickIcon(html: string, base: string): { href: string; color?: string } {
  const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0])
    .filter((t) => /icon/i.test(attr(t, 'rel') ?? '') && attr(t, 'href'))
    .map((t) => ({
      href: attr(t, 'href')!,
      score: (/apple-touch/i.test(attr(t, 'rel')!) ? 1000 : 0) + (/svg/i.test(attr(t, 'type') ?? attr(t, 'href')!) ? 500 : 0) + (parseInt(attr(t, 'sizes') ?? '0') || 0),
    }))
    .sort((a, b) => b.score - a.score)
  const color = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => /theme-color/i.test(attr(t, 'name') ?? ''))
  const c = color && attr(color, 'content')
  return { href: new URL(links[0]?.href ?? '/favicon.ico', base).href, color: c && /^#[0-9a-f]{3,8}$/i.test(c) && !tooLight(c) ? c : undefined }
}

async function fetchIcon(host: string): Promise<Meta> {
  const res = await get(`https://${host}/`)
  const { href, color } = pickIcon((await res.text()).slice(0, 300_000), res.url || `https://${host}/`)
  const img = await get(href)
  const type = img.headers.get('content-type')?.split(';')[0] ?? ''
  const buf = Buffer.from(await img.arrayBuffer())
  if (!img.ok || !/^image\//.test(type) || buf.length > 1_000_000) throw new Error('no icon')
  writeFileSync(join(dir, host), buf)
  return { type, color, at: Date.now() }
}

const pending = new Map<string, Promise<Meta>>()
export function ensureIcon(rawHost: string): Promise<Meta> {
  const host = safeHost(rawHost)
  const metaPath = join(dir, `${host}.json`)
  const cached: Meta | null = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null
  if (cached && Date.now() - cached.at < (cached.type ? 30 * DAY : DAY)) return Promise.resolve(cached)
  if (!pending.has(host)) {
    pending.set(host, fetchIcon(host)
      .catch((): Meta => ({ at: Date.now() })) // remember failures for a day
      .then((m) => { writeFileSync(metaPath, JSON.stringify(m)); return m })
      .finally(() => pending.delete(host)))
  }
  return pending.get(host)!
}

export const readIcon = (rawHost: string) => {
  const host = safeHost(rawHost)
  const f = join(dir, host)
  const meta: Meta | null = existsSync(`${f}.json`) ? JSON.parse(readFileSync(`${f}.json`, 'utf8')) : null
  return meta?.type && existsSync(f) ? { type: meta.type, data: readFileSync(f) } : null
}
