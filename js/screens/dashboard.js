import { listScripts, createScript, listRecordings } from '../store.js';
import { settings } from '../settings.js';
import { esc, fmtDate, fmtBytes, fmtClock, isIOS, isStandalone } from '../util.js';
import { go, appState } from '../app.js';
import { SAMPLE_SCRIPT } from '../sample.js';

export async function mount(view) {
  view.innerHTML = `
    <header class="topbar"><div class="brand"><img src="icons/icon.svg" alt="" width="28" height="28"><h1>PromptCam</h1></div>
      <button class="icon-btn" id="theme-toggle" aria-label="Tukar tema">◐</button></header>
    <section class="hero card">
      <p class="muted">Teleprompter + perakam video. Percuma, tanpa log masuk — skrip dan rakaman kekal pada peranti anda.</p>
      <div class="hero-actions">
        <button class="btn btn-primary btn-lg" id="new-script">＋ Skrip baharu</button>
        <button class="btn btn-lg" id="open-studio">🎥 Buka Studio</button>
      </div>
      <div id="continue"></div>
    </section>
    <div id="install"></div>
    <section><div class="section-head"><h2>Skrip terkini</h2><a href="#/library" class="link">Semua skrip ›</a></div><div id="recent" class="list"><div class="skeleton"></div></div></section>
    <section><div class="section-head"><h2>Rakaman pada peranti</h2></div><div id="recs" class="list"></div>
      <p class="muted small">Rakaman disimpan dalam storan aplikasi pada peranti ini sehingga anda memadamnya. Gunakan Share / Save atau Download untuk menyimpan ke Photos / Files.</p></section>`;

  view.querySelector('#theme-toggle').onclick = async () => {
    const { setSettings } = await import('../settings.js');
    const cur = document.documentElement.getAttribute('data-theme');
    setSettings({ theme: cur === 'dark' ? 'light' : 'dark' });
  };
  view.querySelector('#new-script').onclick = async () => {
    const s = await createScript({ title: 'Skrip baharu' });
    go('#/editor/' + s.id);
  };
  view.querySelector('#open-studio').onclick = () => go('#/studio' + (settings.lastScriptId ? '/' + settings.lastScriptId : ''));

  const scripts = await listScripts();
  if (!scripts.length) {
    // First run: seed one sample so the studio has something to read.
    const s = await createScript({ title: 'Contoh skrip (boleh dipadam)', text: SAMPLE_SCRIPT, category: 'Contoh' });
    scripts.push(s);
  }
  const last = scripts.find((s) => s.id === settings.lastScriptId) || scripts[0];
  view.querySelector('#continue').innerHTML = last ? `
    <div class="continue">
      <div><div class="muted small">Teruskan</div><strong>${esc(last.title)}</strong></div>
      <div class="row gap-s"><a class="btn btn-sm" href="#/editor/${last.id}">Sunting</a><a class="btn btn-sm btn-primary" href="#/studio/${last.id}">Start Teleprompter</a></div>
    </div>` : '';
  view.querySelector('#recent').innerHTML = scripts.slice(0, 4).map(scriptItem).join('') || '<p class="muted">Belum ada skrip.</p>';

  const recs = await listRecordings();
  view.querySelector('#recs').innerHTML = recs.length ? recs.map((r) => `
    <a class="item" href="#/recording/${r.id}">
      <div class="item-main"><strong>${esc(r.scriptTitle || 'Rakaman')}</strong>
        <div class="muted small">${fmtDate(r.createdAt)} · ${fmtClock(r.duration)} · ${r.width}×${r.height} · ${fmtBytes(r.bytes)}</div></div>
      ${r.status === 'interrupted' ? '<span class="badge warn">Dipulihkan</span>' : r.exported ? '<span class="badge ok">Disimpan</span>' : '<span class="badge">Belum dieksport</span>'}
    </a>`).join('') : '<p class="muted small">Tiada rakaman.</p>';

  const renderInstall = () => {
    const el = view.querySelector('#install');
    if (!el || isStandalone()) return;
    if (appState.installPrompt) {
      el.innerHTML = `<div class="card tip"><span>Pasang PromptCam sebagai aplikasi untuk akses pantas & offline.</span><button class="btn btn-sm btn-primary" id="install-btn">Pasang</button></div>`;
      el.querySelector('#install-btn').onclick = async () => { const p = appState.installPrompt; appState.installPrompt = null; p.prompt(); await p.userChoice.catch(() => {}); renderInstall(); };
    } else if (isIOS) {
      el.innerHTML = `<div class="card tip"><span>Pasang pada iPhone: tekan <b>Share</b> <span aria-hidden="true">⬆︎</span> dalam Safari, kemudian <b>Add to Home Screen</b>.</span></div>`;
    } else el.innerHTML = '';
  };
  renderInstall();
  document.addEventListener('promptcam:installable', renderInstall);
  return { unmount: () => document.removeEventListener('promptcam:installable', renderInstall) };
}

export function scriptItem(s) {
  return `<div class="item" data-id="${s.id}">
    <a class="item-main" href="#/editor/${s.id}"><strong>${esc(s.title)}</strong>
      <div class="muted small">${s.words.toLocaleString()} perkataan · ${fmtDate(s.updatedAt)}${s.category ? ` · <span class="chip-inline">${esc(s.category)}</span>` : ''}</div>
      <div class="snippet">${esc(s.preview || '')}</div></a>
    <a class="btn btn-sm btn-primary item-go" href="#/studio/${s.id}" aria-label="Start Teleprompter: ${esc(s.title)}">▶</a>
  </div>`;
}
