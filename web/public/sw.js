/* NEXUS service worker: keep the last loaded view available offline.
 *
 * Scope: same-origin GET requests only. Live API calls (IODA, RIPE RIS,
 * PortWatch, Digitraffic AIS vessel positions, CoinGecko, Frankfurter, USGS,
 * NASA EONET, GDACS, NOAA SWPC, Open-Meteo) and the OpenSky flight snapshot on
 * raw.githubusercontent.com go to other
 * origins and are never cached here.
 *
 * Two caches keep the offline fallback safe:
 *   - shell cache: app shell files (index.html, manifest, icon) and hashed
 *     assets. Every navigation response is stored under the single
 *     `index.html` key, so deep-link query strings cannot grow the cache or
 *     push the shell out. Shell files are never evicted by trimming.
 *   - data cache: the last good `/data/` files (snapshot, history, centroids),
 *     trimmed to a small fixed number of entries.
 */
const SHELL_CACHE = 'nexus-shell-v3';
const DATA_CACHE = 'nexus-data-v3';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon.svg'];
const MAX_SHELL_ENTRIES = 120;
const MAX_DATA_ENTRIES = 12;
const SHELL_URL = new URL('./index.html', self.location.href).href;
const PROTECTED = new Set(CORE.map((rel) => new URL(rel, self.location.href).href));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.all(
          CORE.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE && key !== DATA_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** Remove the oldest entries above `maxEntries`, never touching shell files. */
async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  let excess = keys.length - maxEntries;
  for (const key of keys) {
    if (excess <= 0) break;
    if (PROTECTED.has(key.url)) continue;
    if (await cache.delete(key)) excess -= 1;
  }
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      // All navigations serve the same app shell; one key is enough and the
      // deep-link query stays in the address bar for the app to parse.
      cache.put(SHELL_URL, response.clone()).catch(() => undefined);
    }
    return response;
  } catch (error) {
    const cached = await cache.match(SHELL_URL);
    if (cached) return cached;
    throw error;
  }
}

async function networkFirstData(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => undefined);
      trimCache(cache, MAX_DATA_ENTRIES).catch(() => undefined);
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw error;
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok && !PROTECTED.has(request.url)) {
        cache.put(request, response.clone()).catch(() => undefined);
        trimCache(cache, MAX_SHELL_ENTRIES).catch(() => undefined);
      }
      return response;
    })
    .catch(() => undefined);
  if (cached) return cached;
  const response = await network;
  if (response) return response;
  return new Response('offline', { status: 503, statusText: 'offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (url.pathname.includes('/data/')) {
    event.respondWith(networkFirstData(request));
    return;
  }
  if (/\.(?:js|css|wasm|svg|webmanifest|png|jpg|jpeg|ico|json)$/i.test(url.pathname) || url.pathname.endsWith('/')) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
