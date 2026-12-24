// Offline play. The page is fetched fresh whenever there is a connection. Built files have
// content-hashed names, so a cached copy of one is always the right one.
const NAME = 'outlier-v1'
/** photos and recorded movements. They carry a version in their address, so a saved copy is always right */
const MEDIA = 'outlier-media'
const home = () => self.registration.scope
// hosts often send a Vary header, which would make a saved file miss for no good reason
const saved = (r) => caches.match(r, { ignoreVary: true })
/** how long the network gets, in ms, before a saved copy is used instead */
const PATIENCE = 3000

/** The network's answer if a good one arrives in full and in time, otherwise the saved copy, otherwise whatever comes. */
async function soon(net, key) {
  const good = net.then(async (res) => {
    if (res.ok) await res.clone().arrayBuffer()
    return res.ok || res.type === 'opaqueredirect' ? res : null
  }).catch(() => null)
  const res = await Promise.race([good, new Promise((r) => setTimeout(r, PATIENCE, null))])
  return res ?? (await saved(key)) ?? net
}

/** Save everything a page needs, then the page itself, then drop files only older versions used. */
async function keep(page, tidy = true) {
  if (!page.ok) throw new Error(page.url)
  const cache = await caches.open(NAME)
  const html = await page.clone().text()
  const wanted = new Set([home()])
  const add = async (url) => {
    wanted.add(url)
    const had = await cache.match(url, { ignoreVary: true })
    if (had && url.includes('/assets/')) return had
    const res = await soon(fetch(url), url)
    if (!res.ok) throw new Error(url)
    await cache.put(url, res.clone())
    return res
  }
  for (const [, f] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) {
    const url = new URL(f, home()).href
    const res = await add(url)
    if (!url.endsWith('.css')) continue
    const css = await res.clone().text()
    await Promise.all([...css.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)].map((m) => add(new URL(m[1], url).href)))
  }
  await cache.put(home(), page)
  if (!tidy) return
  for (const k of await cache.keys()) if (!wanted.has(k.url)) await cache.delete(k, { ignoreVary: true })
}

self.addEventListener('install', (e) => e.waitUntil(fetch(home(), { cache: 'reload' }).then((res) => keep(res)).then(() => self.skipWaiting())))
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (e) => {
  const { request } = e
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return
  if (request.mode === 'navigate') {
    // only the game's own page is kept: a licence opened from the Sources list must not take its place
    const { pathname } = new URL(request.url)
    const root = new URL(home()).pathname
    if (pathname !== root && pathname !== root + 'index.html') return
    const net = fetch(request)
    const page = soon(net, home())
    e.respondWith(page)
    // a late answer still updates the saved copy. If it cannot be saved in full, the last complete version stays in place
    e.waitUntil(net.then(async (res) => {
      if (!res.ok || !res.headers.get('content-type')?.includes('text/html')) return
      const copy = res.clone()
      // when the saved page is the one on screen, its files must stay until the next visit
      await keep(copy, (await page) === res)
    }).catch(() => {}))
    return
  }
  if (/\/(moves|faces)\/[^/]+$/.test(new URL(request.url).pathname)) {
    e.respondWith(saved(request).then(async (hit) => {
      if (hit) return hit
      const res = await fetch(request)
      if (res.ok && res.status === 200) {
        const copy = res.clone()
        e.waitUntil(caches.open(MEDIA).then(async (cache) => {
          await cache.delete(request, { ignoreSearch: true, ignoreVary: true }) // the version before this one
          await cache.put(request, copy)
        }).catch(() => {})) // a full disk must not cost anyone the picture
      }
      return res
    }))
    return
  }
  // saved files never wait for the network; keep() refreshes them on each visit
  e.respondWith(saved(request).then((hit) => hit ?? fetch(request)))
})
