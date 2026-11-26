// User preferences (small, synchronous) in localStorage with in-memory fallback.
const KEY = 'promptcam.settings';

export const DEFAULTS = Object.freeze({
  theme: 'system',            // system | light | dark
  // camera
  facing: 'user',             // user | environment
  orientation: 'portrait',    // portrait | landscape
  quality: 'auto',            // auto | hd | fhd
  fps: 30,                    // 30 | 60
  videoDeviceId: '',
  audioDeviceId: '',
  // recording
  countdown: 3,               // 3 | 5 | 10
  scrollWithRecording: true,
  // scroll
  speed: 4,                   // 1..30
  scrollCountdown: 3,         // 0 | 3 | 5
  // text
  showText: true,
  fontSize: 34,
  lineHeight: 1.35,
  align: 'left',              // left | center | right
  textColor: '#ffffff',
  bgColor: '#000000',
  textOpacity: 1,
  bgOpacity: 0.45,
  boxTop: 7,                  // % of stage height
  boxLeft: 4,                 // % of stage width
  boxWidth: 92,               // %
  boxHeight: 36,              // %
  guideShow: true,
  guidePos: 28,               // % within text box
  // mirrors (independent)
  mirrorPreview: true,
  mirrorExport: false,
  mirrorScript: false,
  // voice
  voiceLang: 'en-US',         // en-US | ms-MY
  voiceConsent: false,
  // editor
  wpm: 140,
  lastScriptId: '',
});

let state = { ...DEFAULTS };
const listeners = new Set();

try {
  const raw = localStorage.getItem(KEY);
  if (raw) state = { ...DEFAULTS, ...JSON.parse(raw) };
} catch { /* private mode etc. */ }

export const settings = new Proxy({}, { get: (_, k) => state[k] });

export function getSettings() { return { ...state }; }

export function setSettings(patch) {
  const changed = {};
  for (const [k, v] of Object.entries(patch)) {
    if (state[k] !== v) { changed[k] = v; state[k] = v; }
  }
  if (!Object.keys(changed).length) return;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  for (const fn of listeners) fn(changed, state);
}

export function resetSettings(keys) {
  const patch = {};
  for (const k of keys || Object.keys(DEFAULTS)) patch[k] = DEFAULTS[k];
  setSettings(patch);
}

export function onSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function applyTheme() {
  let t = state.theme;
  if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
onSettings((c) => { if ('theme' in c) applyTheme(); });
