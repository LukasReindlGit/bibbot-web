export const $ = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...kids)
  return el
}

let onUnauthorized = () => { location.href = './' }
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn }

export const api = async (path, method = 'GET', body) => {
  const res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && path !== 'api/login') return onUnauthorized()
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`)
  return data
}

// pull the first http(s) link out of whatever was pasted/shared ("Headline https://…")
export const findUrl = (text) => /https?:\/\/\S+/.exec(text || '')?.[0]
export const readLink = (url) => `read?url=${encodeURIComponent(url)}`
