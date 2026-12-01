// Bundles the server (node) and the in-page extractor (browser IIFE).
// NOTE: do not enable esbuild `keepNames` — upstream action functions are
// serialised with Function.toString() and run inside the page, where the
// injected `__name` helper would not exist.
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'

mkdirSync('dist', { recursive: true })

await build({
  entryPoints: { server: 'src/server.ts', cli: 'src/cli.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  alias: { 'webextension-polyfill': './src/shim/browser.ts' },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'info',
})

// test bundles, only with --tests (the Docker image does not contain test/)
if (process.argv.includes('--tests')) await build({
  entryPoints: ['test/library.test.ts', 'test/server.test.ts', 'test/snapshot.test.ts', 'test/browser.test.ts'],
  outdir: 'dist-test',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  alias: { 'webextension-polyfill': './src/shim/browser.ts' },
  logLevel: 'warning',
})

await build({
  entryPoints: { inject: 'src/inject.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'browser',
  alias: { 'webextension-polyfill': './src/shim/browser.ts' }, // SiteBot imports it; unused in the page
  format: 'iife',
  target: 'chrome120',
  logLevel: 'info',
})
