/* PromptCam service worker
 * - Precaches the app shell so library, editor and reading practice work offline.
 * - Never answers a navigation with a redirected Response (Safari refuses those, e.g. when a
 *   host redirects /index.html -> /). Redirected responses are re-wrapped before use.
 * - Updates are installed in the background and only activated when the page asks
 *   (SKIP_WAITING), which the app does only when no recording is in progress.
 * - Only caches named "promptcam-shell-*" are touched; IndexedDB (scripts, recordings) never is.
 */
const VERSION = '1.0.0';
const CACHE = `promptcam-shell-${VERSION}`;
const SHELL = [
  './',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js', 'js/util.js', 'js/ui.js', 'js/db.js', 'js/settings.js', 'js/text.js', 'js/prompter.js',
  'js/camera.js', 'js/recorder.js', 'js/voice.js', 'js/store.js', 'js/share.js', 'js/history.js',
  'js/version.js', 'js/sample.js',
  'js/screens/dashboard.js', 'js/screens/library.js', 'js/screens/editor.js', 'js/screens/studio.js',
  'js/screens/recording.js', 'js/screens/settings.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];

const scopeURL = (p) => new URL(p, self.registration.scope).href;

/** Return a response that is safe to hand to a navigation (no redirect flag). */
async function clean(res) {
  if (!res || !res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (p) => {
      const url = scopeURL(p);
      const res = await fetch(new Request(url, { cache: 'reload', redirect: 'follow' }));
      if (!res.ok) throw new Error(`Precache failed for ${url}: ${res.status}`);
      await cache.put(url, await clean(res));
    }));
    // First install: take control straight away. Updates wait for the page's go-ahead.
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('promptcam-shell-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'VERSION') event.source?.postMessage({ type: 'VERSION', version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const shell = await cache.match(scopeURL('./'));
      if (shell) return clean(shell);
      try { return await clean(await fetch(req)); }
      catch { return new Response('<h1>Offline</h1><p>Buka PromptCam sekali secara online dahulu.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }); }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(req); }
    catch { return new Response('', { status: 504, statusText: 'Offline' }); }
  })());
});
