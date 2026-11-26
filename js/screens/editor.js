import { getScript, saveScript, listScripts } from '../store.js';
import { settings, setSettings } from '../settings.js';
import { esc, debounce, fmtDuration } from '../util.js';
import { countWords } from '../text.js';
import { TextHistory } from '../history.js';
import { toast } from '../ui.js';
import { go } from '../app.js';

export async function mount(view, id) {
  const script = await getScript(id);
  if (!script) {
    view.innerHTML = `<header class="topbar"><a href="#/library" class="icon-btn" aria-label="Kembali">‹</a><h1>Script Editor</h1></header><div class="empty">Skrip tidak ditemui. Mungkin telah dipadam.</div>`;
    return;
  }
  setSettings({ lastScriptId: id });
  const cats = [...new Set((await listScripts()).map((s) => s.category).filter(Boolean))];
  view.innerHTML = `
    <header class="topbar editor-top">
      <a href="#/library" class="icon-btn" aria-label="Kembali ke Script Library">‹</a>
      <span class="save-status" id="status" aria-live="polite">Disimpan</span>
      <a class="btn btn-primary btn-sm" id="start" href="#/studio/${id}">Start Teleprompter</a>
    </header>
    <div class="editor">
      <input class="input title-input" id="title" value="${esc(script.title)}" placeholder="Tajuk skrip" aria-label="Tajuk skrip" maxlength="300">
      <div class="row gap-s"><input class="input input-sm" id="cat" list="cat-list" value="${esc(script.category || '')}" placeholder="Kategori (pilihan)" aria-label="Kategori">
        <datalist id="cat-list">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
      <div class="toolbar" role="toolbar" aria-label="Alat penyunting">
        <button class="btn btn-sm" id="paste">Paste</button>
        <button class="btn btn-sm" id="selall">Select all</button>
        <button class="btn btn-sm" id="undo" disabled>Undo</button>
        <button class="btn btn-sm" id="redo" disabled>Redo</button>
      </div>
      <textarea id="text" class="script-text" placeholder="Tulis atau tampal skrip anda di sini…" spellcheck="true" autocapitalize="sentences"></textarea>
      <div class="editor-foot"><span id="wc"></span><span id="dur"></span></div>
    </div>`;

  const ta = view.querySelector('#text');
  const titleEl = view.querySelector('#title');
  const catEl = view.querySelector('#cat');
  const statusEl = view.querySelector('#status');
  ta.value = script.text;
  let lastSaved = { title: script.title, text: script.text, category: script.category || '' };
  let saving = null;
  let dirty = false;

  const setStatus = (s, cls = '') => { statusEl.textContent = s; statusEl.className = 'save-status ' + cls; };

  async function save() {
    const cur = { title: titleEl.value, text: ta.value, category: catEl.value };
    if (cur.title === lastSaved.title && cur.text === lastSaved.text && cur.category === lastSaved.category) { dirty = false; setStatus('Disimpan', 'ok'); return; }
    setStatus('Menyimpan…', 'busy');
    const patch = {};
    if (cur.title !== lastSaved.title) patch.title = cur.title;
    if (cur.category !== lastSaved.category) patch.category = cur.category;
    if (cur.text !== lastSaved.text) patch.text = cur.text;
    saving = saveScript(id, patch).then(() => {
      lastSaved = cur; dirty = false;
      setStatus('Disimpan ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 'ok');
    }).catch((e) => {
      const quota = e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message));
      setStatus('Gagal simpan', 'err');
      toast(quota ? 'Storan peranti tidak mencukupi untuk menyimpan skrip.' : 'Gagal menyimpan: ' + e.message, { type: 'error', timeout: 6000 });
    }).finally(() => { saving = null; });
    return saving;
  }
  const autosave = debounce(save, 600);
  const changed = () => { dirty = true; setStatus('Belum disimpan…', 'busy'); autosave(); };

  const updateCounts = debounce(() => {
    const w = countWords(ta.value);
    view.querySelector('#wc').textContent = `${w.toLocaleString()} perkataan · ${ta.value.length.toLocaleString()} aksara`;
    view.querySelector('#dur').textContent = `≈ ${fmtDuration((w / (settings.wpm || 140)) * 60)} bercakap (${settings.wpm} pp/min)`;
  }, 250);
  updateCounts(); updateCounts.flush();

  const hist = new TextHistory(ta, { onChange: (textChanged) => {
    view.querySelector('#undo').disabled = !hist.canUndo;
    view.querySelector('#redo').disabled = !hist.canRedo;
    if (textChanged) { changed(); updateCounts(); }
  } });

  ta.addEventListener('input', () => { hist.noteInput(); view.querySelector('#undo').disabled = false; changed(); updateCounts(); });
  titleEl.addEventListener('input', changed);
  catEl.addEventListener('input', changed);
  ta.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? hist.redo() : hist.undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); hist.redo(); }
  });
  view.querySelector('#undo').onclick = () => hist.undo();
  view.querySelector('#redo').onclick = () => hist.redo();
  view.querySelector('#selall').onclick = () => { ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); };
  view.querySelector('#paste').onclick = async () => {
    if (!navigator.clipboard?.readText) { toast('Pelayar tidak membenarkan butang Paste. Tekan lama dalam ruang teks dan pilih Paste.', { type: 'warn', timeout: 5000 }); ta.focus(); return; }
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip) { toast('Papan klip kosong.'); return; }
      hist.commit();
      const s = ta.selectionStart, e = ta.selectionEnd;
      ta.focus();
      ta.setRangeText(clip, s, e, 'end');
      hist.commit();
      changed(); updateCounts();
    } catch {
      toast('Akses papan klip ditolak. Tekan lama dalam ruang teks dan pilih Paste.', { type: 'warn', timeout: 5000 });
      ta.focus();
    }
  };

  // Save before leaving / backgrounding / closing.
  const flush = async () => { hist.commit(); autosave.cancel(); await save(); if (saving) await saving; };
  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
  const onPageHide = () => flush();
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', onPageHide);
  view.querySelector('#start').addEventListener('click', async (e) => { e.preventDefault(); await flush(); go('#/studio/' + id); });

  if (!script.text) ta.focus();

  return {
    flush,
    canLeave: async () => { await flush(); return true; },
    unmount: async () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      await flush();
    },
    get dirty() { return dirty; },
  };
}
