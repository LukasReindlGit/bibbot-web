import { providers } from './vendor.js'

const env = process.env
const need = (k: string) => {
  const v = env[k]
  if (!v) throw new Error(`Missing required env var ${k}`)
  return v
}

export const config = {
  port: Number(env.PORT || 8080),
  basePath: (env.BASE_PATH || '').replace(/\/+$/, ''), // e.g. /bib when served below a path
  dataDir: env.DATA_DIR || './data',
  appPassword: need('APP_PASSWORD'),
  sessionDays: Number(env.SESSION_DAYS || 30),
  secureCookies: env.INSECURE_COOKIES !== '1',
  trustProxy: env.TRUST_PROXY === '1', // believe X-Real-IP (only when reachable solely via the reverse proxy)
  jobTimeoutMs: Number(env.JOB_TIMEOUT_SECONDS || 120) * 1000,
  providerId: need('PROVIDER'),
}

if (config.appPassword.length < 12) throw new Error('APP_PASSWORD must be at least 12 characters')

const provider = providers[config.providerId]
if (!provider) throw new Error(`Unknown PROVIDER "${config.providerId}" (run: npm run providers)`)

// PROVIDER_USERNAME / PROVIDER_PASSWORD / PROVIDER_CITY / PROVIDER_NAME -> BibBot's "<id>.options.<field>" keys
export const providerOptions: Record<string, string> = {}
for (const o of provider.options) {
  const v = env[`PROVIDER_${o.id.toUpperCase()}`]
  if (!v) throw new Error(`Missing env var PROVIDER_${o.id.toUpperCase()} (${o.display})`)
  providerOptions[`${config.providerId}.options.${o.id}`] = v
}
