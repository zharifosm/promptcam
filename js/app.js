import { applyTheme } from './settings.js';
import { toast, dialog } from './ui.js';
import { recoverInterrupted } from './store.js';
import { openDB } from './db.js';
import { APP_VERSION } from './version.js';
import * as dashboard from './screens/dashboard.js';
import * as library from './screens/library.js';
import * as editor from './screens/editor.js';
import * as studio from './screens/studio.js';
import * as recording from './screens/recording.js';
import * as settingsScreen from './screens/settings.js';

export const appState = {
  recording: false,       // true while MediaRecorder is active (blocks SW updates & leaving)
  activeRecordingId: null,
  installPrompt: null,
  updateReady: false,
  swReg: null,
};

const ROUTES = [
  [/^$/, 'home', dashboard],
  [/^library$/, 'library', library],
  [/^editor\/([\w-]+)$/, 'editor', editor],
  [/^studio(?:\/([\w-]+))?$/, 'studio', studio],
  [/^recording\/([\w-]+)$/, 'recording', recording],
  [/^settings$/, 'settings', settingsScreen],
];

const view = document.getElementById('view');
let current = null;        // { name, hash, handle }
let routing = Promise.resolve();
let suppressNext = false;

export function go(hash) {
  if (location.hash === hash || (hash === '#/' && !location.hash)) { route(true); return; }
  location.hash = hash;
}

function parse() {
  const path = location.hash.replace(/^#\/?/, '').replace(/\/$/, '');
  for (const [re, name, mod] of ROUTES) {
    const m = path.match(re);
    if (m) return { name, mod, params: m.slice(1) };
  }
  return { name: 'home', mod: dashboard, params: [] };
}

function route(force = false) {
  routing = routing.then(() => doRoute(force)).catch((e) => { console.error(e); toast('Ralat: ' + e.message, { type: 'error' }); });
  return routing;
}

async function doRoute(force) {
  if (suppressNext) { suppressNext = false; return; }
  const hash = location.hash || '#/';
  if (current && current.hash === hash && !force) return;
  if (current?.handle?.canLeave) {
    const ok = await current.handle.canLeave();
    if (!ok) { suppressNext = true; location.hash = current.hash; return; }
  }
  try { await current?.handle?.unmount?.(); } catch (e) { console.error(e); }
  const { name, mod, params } = parse();
  view.innerHTML = '';
  view.className = 'view view-' + name;
  document.body.dataset.screen = name;
  for (const a of document.querySelectorAll('#tabbar a')) a.classList.toggle('active', a.dataset.tab === (name === 'editor' ? 'library' : name === 'recording' ? 'home' : name));
  current = { name, hash, handle: null };
  current.handle = (await mod.mount(view, ...params)) || null;
  view.scrollTop = 0; window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => route());
window.addEventListener('beforeunload', (e) => {
  if (appState.recording) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- Service worker & safe updates ----------
function showUpdate() {
  appState.updateReady = true;
  if (appState.recording) return; // never interrupt a recording; shown again when it ends
  toast(`Versi baharu PromptCam tersedia.`, {
    timeout: 0,
    action: { label: 'Kemas kini', onClick: applyUpdate },
  });
}
export function maybeShowDeferredUpdate() { if (appState.updateReady && !appState.recording) showUpdate(); }

async function applyUpdate() {
  if (appState.recording) { toast('Hentikan rakaman dahulu.', { type: 'warn' }); return; }
  if (current?.handle?.flush) await current.handle.flush();
  const w = appState.swReg?.waiting;
  if (!w) { location.reload(); return; }
  w.postMessage({ type: 'SKIP_WAITING' });
}

if ('serviceWorker' in navigator && window.isSecureContext && !new URLSearchParams(location.search).has('nosw')) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !appState.updateReady) return; // first install: no reload needed
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
    appState.swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate();
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
      });
    });
    // Check for updates when returning to the app (not during recording).
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !appState.recording) reg.update().catch(() => {}); });
  }).catch((e) => console.warn('SW registration failed', e));
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); appState.installPrompt = e; document.dispatchEvent(new Event('promptcam:installable')); });
window.addEventListener('appinstalled', () => { appState.installPrompt = null; toast('PromptCam telah dipasang.', { type: 'success' }); });

// ---------- Boot ----------
async function boot() {
  applyTheme();
  try {
    await openDB();
    if (navigator.storage?.persisted) {
      const p = await navigator.storage.persisted();
      if (!p && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    }
    const rec = await recoverInterrupted(appState.activeRecordingId);
    if (rec.length) toast(`${rec.length} rakaman yang terganggu telah dipulihkan. Lihat di Dashboard.`, { type: 'warn', timeout: 7000 });
  } catch (e) {
    dialog({ title: 'Storan tidak tersedia', body: 'PromptCam tidak dapat membuka storan tempatan (IndexedDB). Skrip tidak boleh disimpan. Jika anda dalam mod Private, cuba buka dalam tab biasa. Butiran: ' + e.message });
  }
  route(true);
}

// Test / debug hook (read-only information + version).
window.__promptcam = { version: APP_VERSION, appState, get current() { return current; } };

boot();
