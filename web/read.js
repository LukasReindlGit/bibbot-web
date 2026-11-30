// Loading page for /read?url=…: starts the job, shows progress, reloads when the page is ready.
import { $, api } from './common.js'

const app = document.getElementById('app')
const params = new URLSearchParams(location.search)
const url = params.get('url')
const status = $('p', { className: 'status', textContent: 'Wird geladen…' })
app.replaceChildren($('a', { href: './', textContent: '← BibBot' }), status)

try {
  const r = await api('api/articles', 'POST', { url, hint: params.get('t') ?? '' })
  for (let job = r.jobId; job; ) {
    await new Promise((res) => setTimeout(res, 1000))
    const j = await api(`api/jobs/${job}`)
    status.textContent = j.message
    if (j.state === 'done') location.reload()
    if (j.state === 'failed') throw new Error(j.message)
  }
  if (!r.jobId) location.reload() // already cached
} catch (e) {
  status.className = 'status error'
  status.textContent = e.message
  app.append($('p', { className: 'status' },
    $('a', { href: url, textContent: 'Original öffnen' }), ' · ', $('a', { href: './#settings', textContent: 'Einstellungen' })))
}
