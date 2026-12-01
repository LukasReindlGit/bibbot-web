# BibBot Web

A self-hosted web app (works great as a phone PWA) that lets you read paywalled
articles of German news sites through **your own library account**.

It is a server-side port of the [BibBot](https://github.com/stefanw/bibbot) browser
extension by Stefan Wehrmeyer: BibBot can't run in mobile Chrome/Safari, so this runs the
same logic in a headless Chromium on your server and shows you the result in a simple reader.

1. You open a newspaper from a tile (or paste/share an article link).
2. The server loads the page in a headless Chromium, just like the extension would see it.
   If there is a paywall it derives a search query from the article, logs in to your
   library's press database (Genios, Munzinger, Nexis, …) and fetches the full text.
3. You get the **original page** (its design, fonts and pictures) with the library text in
   place of the paywall. Links to other articles of supported newspapers go through the app
   again, so you can browse the paper normally.

The landing page has **tiles** for your newspapers (Süddeutsche Zeitung and DER SPIEGEL by
default, with their logos; add, remove and share them across your devices with "Kacheln
bearbeiten"). Articles that were opened through the library show up under "Zuletzt gelesen".

You need a library card with access to a digital press database (usually ≤ 10 €/year).
All sites/libraries BibBot supports are supported here, because the definitions are
BibBot's own (vendored, see below).

## Run it

```sh
cp .env.example .env     # set APP_PASSWORD and DOMAIN
mkdir -p data && chown 1000:1000 data
docker compose up -d --build
```

Then open the app, sign in with `APP_PASSWORD`, go to **Einstellungen**, pick your library and
enter your library card's username and password. They are stored in `data/provider.json`
(mode 600) on your server and never sent back to the browser.

`docker-compose.yml` expects a [jwilder nginx-proxy](https://github.com/nginx-proxy/nginx-proxy)
on the external network `PROXY_NETWORK` and serves the app at `https://$DOMAIN$BASE_PATH/`
(`BASE_PATH=/bib` for a path, empty for a (sub)domain of its own). Without nginx-proxy,
publish port 8080 in a `docker-compose.override.yml` and put any TLS reverse proxy in front.
**Never expose it over plain HTTP**: the login cookie is `Secure` (set `INSECURE_COOKIES=1`
only for local testing on `localhost`).

On a phone: open the page, "Add to home screen". On Android the installed app also
shows up in the share menu, so you can share an article link straight from a news app.
On iOS paste the link into the field.

### Configuration

| Variable | |
|---|---|
| `APP_PASSWORD` | Login of the web app, ≥ 12 characters. Same on all devices; sessions last `SESSION_DAYS` (30). |
| `PROVIDER`, `PROVIDER_USERNAME`, `PROVIDER_PASSWORD` | Optional: library login from the environment instead of the settings page. |
| `BASE_PATH` | e.g. `/bib`. |
| `JOB_TIMEOUT_SECONDS` | Per-article limit (120). |
| `BROWSER_IDLE_SECONDS` | Chromium starts on demand and closes after this much inactivity (120); a crashed browser is replaced automatically. |
| `TRUST_PROXY=1` | Set by the compose file: believe `X-Real-IP` for the login throttle. |

State lives in `./data`: articles, tiles, the library login (`provider.json`), hashed session tokens and the library's login
cookies (`library-state.json`, treat like a password; delete it to log out of the library).
Sign out everywhere by deleting `data/sessions.json`.

## Security notes

- Everything except the login page needs the session cookie (`HttpOnly`, `SameSite=Strict`).
  Failed logins are throttled (10 per IP per 15 min).
- Only pages of sites BibBot knows are fetched, so the server can't be used as a
  generic proxy. The library text is sanitised, and the served page is third-party markup:
  all scripts are removed and it is sent with `sandbox` and `script-src 'none'`, so it can't
  run code or reach the app's origin.
- Your library credentials sit in `.env` on the server. If you host it on a shared origin
  (a path like `/bib` next to other apps), other apps on that origin can reach this API with
  your session; a subdomain of its own is safer.

## Limitations

- Some libraries show a captcha now and then (Genios); the app then reports it instead of
  solving it. Try again later.
- Some papers (Süddeutsche Zeitung article pages at the time of writing) answer a server with a bot check. Bot checks are not worked around: the app then searches the library with the headline of the link you tapped (or the URL slug) and shows the text in a plain reader without the original design. That only works if the article is in the library's press database, and a result is only shown if it verifiably matches.
- Pages are served as a scripts-free snapshot, so interactive widgets (comments, videos, menus) of the newspaper don't work; text, layout and pictures do.
- Press-database layouts and news-site markup change; fixes arrive upstream. Update with
  `scripts/sync-upstream.sh`, rebuild.
- Check your library's terms of use for automated access.

## How it works / development

`vendor/bibbot/` holds BibBot's own files, **unmodified** apart from a `// @ts-nocheck`
line (`UPSTREAM` has the commit). The extension APIs they call (`tabs.create`,
`scripting.executeScript`, …) are replaced at build time by a ~50 line Playwright shim
(`src/shim/browser.ts`), so BibBot's `SourceBot` drives a headless browser tab exactly as it
drives a real one. `src/inject.ts` runs BibBot's extractor inside the news page.

```
src/server.ts   http API + static files, job queue (one article at a time)
src/runner.ts   open page → paywall? → query → SourceBot → page with library text
src/inject.ts   runs inside the news page: detect paywall, insert text (upstream SiteBot), snapshot
src/store.ts    articles, tiles, sessions (JSON files)
web/            the UI (no build step, no framework)
test/           node --test: shim+SourceBot against a fake library, API tests
```

`docker run --rm -v "$PWD":/app -w /app mcr.microsoft.com/playwright:v1.55.0-noble sh -c "npm ci && npm test"`
runs the tests (needs Chromium, so use the Playwright image).

## License

GPL-3.0, like BibBot (this project contains its code). See `LICENSE`.
