const CACHE_NAME = 'ebook-shelf-v6';
const STATIC_ASSETS = [
  './',
  './styles.css',
  './app.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never intercept or cache Google Apps Script or Gemini API requests
  if (
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com') ||
    url.hostname.includes('generativelanguage.googleapis.com')
  ) {
    return;
  }

  // Only handle same-origin static assets
  if (url.origin !== self.location.origin) return;

  const isNavigate = req.mode === 'navigate';
  // Normalize /index.html navigations to './' so Cloudflare Pages' 308 redirect
  // never causes redirected response errors
  const normalizedTarget = (isNavigate && url.pathname.endsWith('/index.html'))
    ? './'
    : req;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cachedResponse = await cache.match(normalizedTarget);
      const usableCached = (cachedResponse && !(isNavigate && cachedResponse.redirected))
        ? cachedResponse
        : null;

      const networkPromise = fetch(normalizedTarget)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok && !networkResponse.redirected) {
            cache.put(normalizedTarget, networkResponse.clone());
          }
          return networkResponse;
        })
        .catch(() => null);

      if (usableCached) {
        event.waitUntil(networkPromise);
        return usableCached;
      }

      const networkResponse = await networkPromise;
      if (networkResponse) return networkResponse;

      if (isNavigate) {
        const fallback = await cache.match('./');
        if (fallback && !fallback.redirected) return fallback;
      }

      return new Response('Offline', { status: 503, statusText: 'Offline' });
    })
  );
});
