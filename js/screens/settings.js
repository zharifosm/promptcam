import { settings, setSettings, resetSettings } from '../settings.js';
import { listRecordings, deleteRecording } from '../store.js';
import { fmtBytes, esc } from '../util.js';
import { recorderSupport } from '../recorder.js';
import { voiceSupported } from '../voice.js';
import { confirmDialog, toast } from '../ui.js';
import { APP_VERSION } from '../version.js';
import { appState } from '../app.js';

export async function mount(view) {
  const sup = recorderSupport();
  view.innerHTML = `
    <header class="topbar"><h1>Settings</h1></header>
    <section class="card form">
      <h2>Paparan</h2>
      <label class="field"><span>Tema</span><select data-key="theme"><option value="system">Ikut sistem</option><option value="light">Light Mode</option><option value="dark">Dark Mode</option></select></label>
      <label class="field"><span>Kelajuan bercakap untuk anggaran tempoh</span><select data-key="wpm" data-num="1"><option value="110">Perlahan (110 pp/min)</option><option value="140">Biasa (140 pp/min)</option><option value="170">Laju (170 pp/min)</option></select></label>
    </section>
    <section class="card form">
      <h2>Kamera & rakaman (lalai)</h2>
      <label class="field"><span>Kamera</span><select data-key="facing"><option value="user">Depan</option><option value="environment">Belakang</option></select></label>
      <label class="field"><span>Orientasi</span><select data-key="orientation"><option value="portrait">Potret 9:16</option><option value="landscape">Landskap 16:9</option></select></label>
      <label class="field"><span>Kualiti</span><select data-key="quality"><option value="auto">Auto</option><option value="hd">HD (720×1280)</option><option value="fhd">Full HD (1080×1920)</option></select></label>
      <label class="field"><span>Kadar bingkai</span><select data-key="fps" data-num="1"><option value="30">30 FPS</option><option value="60">60 FPS (jika kamera menyokong)</option></select></label>
      <label class="field"><span>Kiraan undur rakaman</span><select data-key="countdown" data-num="1"><option value="3">3 saat</option><option value="5">5 saat</option><option value="10">10 saat</option></select></label>
      <label class="field toggle"><span>Mirror camera preview</span><input type="checkbox" data-key="mirrorPreview"></label>
      <label class="field toggle"><span>Mirror saved video${sup.canvasCapture ? '' : '<small>Tidak disokong pada pelayar ini</small>'}</span><input type="checkbox" data-key="mirrorExport" ${sup.canvasCapture ? '' : 'disabled'}></label>
      <label class="field toggle"><span>Mirror script</span><input type="checkbox" data-key="mirrorScript"></label>
    </section>
    <section class="card form">
      <h2>Voice Following</h2>
      <label class="field"><span>Bahasa</span><select data-key="voiceLang"><option value="en-US">English</option><option value="ms-MY">Bahasa Melayu</option></select></label>
      <p class="small muted">${voiceSupported() ? 'Disokong oleh pelayar ini. Audio suara mungkin diproses oleh perkhidmatan pengecaman pembekal pelayar (Google / Apple).' : 'Tidak disokong oleh pelayar ini — gunakan auto-scroll.'}</p>
      <label class="field toggle"><span>Persetujuan Voice Following diberikan</span><input type="checkbox" data-key="voiceConsent"></label>
    </section>
    <section class="card">
      <h2>Storan</h2>
      <p id="storage" class="small muted">Mengira…</p>
      <div class="row gap-s"><button class="btn btn-sm btn-ghost danger" id="clear-recs">Padam semua rakaman dalam app</button></div>
    </section>
    <section class="card">
      <h2>Keserasian pelayar ini</h2>
      <ul class="compat small">
        <li>${sup.supported ? '✅' : '❌'} Rakaman video (MediaRecorder)${sup.mime ? ` — ${esc(sup.mime)}` : ''}</li>
        <li>${sup.canPause ? '✅' : '➖'} Pause / Resume rakaman</li>
        <li>${sup.canvasCapture ? '✅' : '❌'} Crop 9:16 & Mirror saved video</li>
        <li>${voiceSupported() ? '✅' : '➖'} Voice Following</li>
        <li>${'share' in navigator ? '✅' : '➖'} Share / Save</li>
        <li>${'serviceWorker' in navigator ? '✅' : '❌'} Offline (service worker)</li>
      </ul>
    </section>
    <section class="card">
      <h2>Privasi</h2>
      <p class="small">PromptCam percuma, tanpa log masuk, langganan atau bayaran. Skrip disimpan dalam IndexedDB dan rakaman disimpan pada peranti ini sahaja. Tiada rakaman dimuat naik. Tiada analitik atau penjejakan.</p>
      <p class="small muted">Versi ${APP_VERSION} <button class="btn btn-sm btn-ghost" id="check-update">Semak kemas kini</button></p>
      <button class="btn btn-sm btn-ghost" id="reset">Set semula semua tetapan</button>
    </section>`;

  const sync = () => {
    for (const el of view.querySelectorAll('[data-key]')) {
      const v = settings[el.dataset.key];
      if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
    }
  };
  sync();
  view.addEventListener('change', (e) => {
    const el = e.target, k = el.dataset.key;
    if (!k) return;
    const v = el.type === 'checkbox' ? el.checked : el.dataset.num ? Number(el.value) : el.value;
    const patch = { [k]: v };
    if (k === 'facing') patch.videoDeviceId = '';
    setSettings(patch);
    toast('Tetapan disimpan.', { type: 'success', timeout: 1200 });
  });

  async function storage() {
    const recs = await listRecordings();
    const recBytes = recs.reduce((s, r) => s + (r.bytes || 0), 0);
    let txt = `${recs.length} rakaman dalam app (${fmtBytes(recBytes)}).`;
    try {
      const est = await navigator.storage?.estimate?.();
      if (est) txt += ` Digunakan ${fmtBytes(est.usage)} daripada kira-kira ${fmtBytes(est.quota)} yang dibenarkan pelayar.`;
      const persisted = await navigator.storage?.persisted?.();
      if (persisted !== undefined) txt += persisted ? ' Storan kekal: aktif.' : ' Storan kekal belum diberikan — pelayar boleh membersihkan data jika ruang rendah.';
    } catch { /* ignore */ }
    view.querySelector('#storage').textContent = txt;
  }
  storage();
  view.querySelector('#clear-recs').onclick = async () => {
    if (!(await confirmDialog('Padam semua rakaman?', 'Semua rakaman yang disimpan dalam aplikasi akan dipadam. Fail yang telah disimpan ke Photos / Files tidak terjejas.', 'Padam semua', 'danger'))) return;
    for (const r of await listRecordings()) await deleteRecording(r.id);
    toast('Rakaman dipadam.'); storage();
  };
  view.querySelector('#reset').onclick = async () => {
    if (await confirmDialog('Set semula tetapan?', 'Semua tetapan kembali kepada nilai lalai. Skrip dan rakaman tidak dipadam.', 'Set semula')) { resetSettings(); sync(); }
  };
  view.querySelector('#check-update').onclick = async () => {
    const reg = appState.swReg;
    if (!reg) { toast('Service worker tidak aktif.'); return; }
    try { await reg.update(); toast(reg.waiting || reg.installing ? 'Kemas kini sedang dipasang…' : 'Anda menggunakan versi terkini.'); }
    catch { toast('Tidak dapat menyemak kemas kini (offline?).', { type: 'warn' }); }
  };
}
