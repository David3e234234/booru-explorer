const CACHE_NAME = 'booru-explorer-v14.2';
const MEDIA_CACHE = 'booru-media-v2';
const MAX_MEDIA_ENTRIES = 400;
const MAX_CACHED_MEDIA_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL_MEDIA_BYTES = 64 * 1024 * 1024;

const offlineResponse = () => new Response(null, { status: 504, statusText: 'Gateway Timeout' });

async function safeRespond(request, strategy) {
  try {
    return await strategy();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const cached = await caches.match(request).catch(() => undefined);
      return cached || offlineResponse();
    }
    console.warn('[ServiceWorker] Ошибка обработки запроса:', request.url, err);
    try {
      const cached = await caches.match(request);
      if (cached) return cached;
    } catch (_) {}
    return offlineResponse();
  }
}

const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json?v=14.2',
  '/dist/app.css?v=14.2',
  '/dist/overlays.css?v=14.2',
  '/dist/app.js?v=14.2',
  '/icons/favicon.png?v=14.2',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png?v=14.2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch(err => {
        console.warn('[ServiceWorker] Не удалось закэшировать часть ресурсов:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== MEDIA_CACHE) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

let trimMediaCacheTimer = null;
let mediaEntryCount = 0;

function scheduleTrimMediaCache() {
  if (trimMediaCacheTimer) return;
  trimMediaCacheTimer = setTimeout(() => {
    trimMediaCacheTimer = null;
    trimMediaCache().catch(() => {});
  }, 30000);
}

async function trimMediaCache() {
  const cache = await caches.open(MEDIA_CACHE);
  const keys = await cache.keys();
  if (keys.length <= MAX_MEDIA_ENTRIES) {
    mediaEntryCount = keys.length;
    return;
  }
  const entries = [];
  for (const key of keys) {
    const response = await cache.match(key);
    const length = Number(response?.headers.get('content-length') || 0);
    entries.push({ key, length: Number.isFinite(length) ? length : 0 });
  }
  let total = entries.reduce((sum, entry) => sum + entry.length, 0);
  let index = 0;
  while ((entries.length - index > MAX_MEDIA_ENTRIES || total > MAX_TOTAL_MEDIA_BYTES) && index < entries.length) {
    total -= entries[index].length;
    await cache.delete(entries[index].key);
    index += 1;
  }
  mediaEntryCount = entries.length - index;
}

function isCacheableMediaResponse(response) {
  const type = response.headers.get('content-type') || '';
  if (!type.startsWith('image/') || type.includes('svg+xml')) return false;
  const cl = response.headers.get('content-length');
  if (cl === null) return false;
  const len = parseInt(cl, 10);
  return Number.isFinite(len) && len > 0 && len <= MAX_CACHED_MEDIA_BYTES;
}

function putSafe(cache, request, response) {
  try {
    const resClone = response.clone();
    return cache.put(request, resClone).catch(() => {});
  } catch (_) {
    return Promise.resolve();
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Proxied thumbnails are immutable — Cache First
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/api/proxy') || url.pathname === '/api/video-thumbnail')
  ) {
    event.respondWith(safeRespond(event.request, async () => {
      const cache = await caches.open(MEDIA_CACHE);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response && response.status === 200 && isCacheableMediaResponse(response)) {
        putSafe(cache, event.request, response).then(() => {
          mediaEntryCount++;
          if (mediaEntryCount > MAX_MEDIA_ENTRIES) {
            trimMediaCache().catch(() => {});
          } else {
            scheduleTrimMediaCache();
          }
        });
      }
      return response;
    }));
    return;
  }

  // Anonymous feeds/favorites: Network First with offline fallback
  if (url.pathname === '/api/favorites' || url.pathname === '/api/posts') {
    const hasAuth = event.request.headers.has('authorization') || event.request.headers.has('x-booru-auth');
    event.respondWith(safeRespond(event.request, async () => {
      try {
        const response = await fetch(event.request);
        if (response && response.status === 200 && !hasAuth) {
          const cache = await caches.open(CACHE_NAME);
          putSafe(cache, event.request, response);
        }
        return response;
      } catch (networkErr) {
        if (networkErr && networkErr.name === 'AbortError') throw networkErr;
        if (!hasAuth) {
          const cached = await caches.match(event.request);
          if (cached) return cached;
        }
        return offlineResponse();
      }
    }));
    return;
  }

  // Versioned static bundles and hashed chunks are immutable — Cache First!
  const isSameOrigin = url.origin === self.location.origin;
  const isImmutableAsset = isSameOrigin && (
    url.pathname.startsWith('/dist/chunks/') ||
    ((url.searchParams.has('v') && url.searchParams.get('v') !== '') &&
      (url.pathname.endsWith('.css') || url.pathname.endsWith('.js') || url.pathname.endsWith('.png') || url.pathname.endsWith('.json')))
  );
  if (isImmutableAsset) {
    event.respondWith(safeRespond(event.request, async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const networkResponse = await fetch(event.request);
      if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
        putSafe(cache, event.request, networkResponse);
      }
      return networkResponse;
    }));
    return;
  }

  // HTML documents and unversioned shell files: Network First
  if (
    isSameOrigin &&
    (url.pathname === '/' ||
     url.pathname.endsWith('.html') ||
     url.pathname.endsWith('.css') ||
     url.pathname.endsWith('.js') ||
     url.pathname.endsWith('.svg') ||
     url.pathname.endsWith('.json'))
  ) {
    event.respondWith(safeRespond(event.request, async () => {
      const cleanRequest = new Request(url.origin + url.pathname);
      try {
        const networkResponse = await fetch(event.request);
        if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
          const cache = await caches.open(CACHE_NAME);
          putSafe(cache, event.request, networkResponse);
          putSafe(cache, cleanRequest, networkResponse);
        }
        return networkResponse;
      } catch (networkErr) {
        if (networkErr && networkErr.name === 'AbortError') throw networkErr;
        const cached = await caches.match(event.request) || await caches.match(cleanRequest);
        return cached || offlineResponse();
      }
    }));
    return;
  }

  if (isSameOrigin && url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(safeRespond(event.request, async () => {
    try {
      return await fetch(event.request);
    } catch (networkErr) {
      if (networkErr && networkErr.name === 'AbortError') throw networkErr;
      const cached = await caches.match(event.request);
      return cached || offlineResponse();
    }
  }));
});
