import { getRecording, getRecordingBlob, updateRecording, deleteRecording } from '../store.js';
import { esc, fmtClock, fmtBytes, fileStamp, isIOS, isAndroid } from '../util.js';
import { shareFile, downloadBlob, canShareFile } from '../share.js';
import { extForMime } from '../recorder.js';
import { toast, dialog, confirmDialog } from '../ui.js';
import { go } from '../app.js';

/** Route: #/recording/:id — review a recording stored on the device. */
export async function mount(view, id) {
  const meta = await getRecording(id);
  const blob = meta && await getRecordingBlob(id);
  if (!meta || !blob) {
    view.innerHTML = `<header class="topbar"><a href="#/" class="icon-btn" aria-label="Kembali">‹</a><h1>Recording Preview</h1></header>
      <div class="empty">Rakaman ini tidak ditemui atau tiada data yang boleh dipulihkan.${meta ? '<br><button class="btn btn-danger" id="del">Padam entri</button>' : ''}</div>`;
    view.querySelector('#del')?.addEventListener('click', async () => { await deleteRecording(id); go('#/'); });
    return;
  }
  view.innerHTML = `<div class="recording-page"></div>`;
  const handle = renderPreview(view.querySelector('.recording-page'), { blob, meta, fromStudio: false, onClose: () => go('#/') });
  return { unmount: () => handle.destroy(), canLeave: () => handle.confirmLeave() };
}

/**
 * Recording preview UI used both inside the studio (after Stop) and from the dashboard.
 */
export function renderPreview(root, { blob, meta, fromStudio, onRetake, onClose }) {
  const url = URL.createObjectURL(blob);
  const ext = extForMime(blob.type || meta.mime || '');
  const name = `PromptCam-${fileStamp(meta.createdAt)}.${ext}`;
  const file = new File([blob], name, { type: blob.type || 'video/mp4' });
  const shareable = canShareFile(file);
  let exported = !!meta.exported;
  const persisted = meta.persisted !== false;

  root.innerHTML = `
    <div class="preview">
      <header class="preview-head">
        <button class="sbtn" data-act="close" aria-label="Tutup pratonton">✕</button>
        <h2>Recording Preview</h2><span></span>
      </header>
      ${meta.status === 'interrupted' ? `<div class="banner warn">Rakaman ini terganggu dan telah dipulihkan setakat bahagian yang berjaya dirakam.</div>` : ''}
      <div class="preview-video"><video controls playsinline preload="metadata" src="${url}"></video></div>
      <div class="preview-info small muted" id="pinfo">${meta.width}×${meta.height} · ${fmtClock(meta.duration)} · ${fmtBytes(blob.size)} · ${esc(ext.toUpperCase())}${meta.mirrored ? ' · dimirror' : ''}</div>
      <div class="preview-actions">
        ${shareable ? `<button class="btn btn-primary btn-lg" data-act="share">Share / Save</button>` : ''}
        <button class="btn ${shareable ? '' : 'btn-primary'} btn-lg" data-act="download">Download</button>
      </div>
      <p class="small muted hint">${isIOS
        ? (shareable ? 'iPhone: tekan <b>Share / Save</b> › <b>Save Video</b> untuk simpan ke Photos. <b>Download</b> menyimpan fail ke Files › Downloads.' : 'iPhone: <b>Download</b> menyimpan fail ke Files › Downloads. Dari Files, anda boleh kongsi › Save Video.')
        : isAndroid ? 'Android: <b>Share / Save</b> membuka senarai aplikasi (cth. Photos, Drive). <b>Download</b> menyimpan ke folder Downloads.' : '<b>Download</b> menyimpan fail video ke komputer anda.'}</p>
      <div class="preview-actions secondary">
        ${fromStudio ? `<button class="btn" data-act="retake">Retake</button>` : ''}
        <button class="btn btn-ghost danger" data-act="delete">Padam</button>
        <button class="btn" data-act="done">Selesai</button>
      </div>
      <p class="small muted">${persisted ? 'Salinan rakaman disimpan dalam aplikasi pada peranti ini (Dashboard › Rakaman) sehingga anda memadamnya.' : '<b>Amaran:</b> rakaman ini hanya dalam memori. Simpan atau kongsi sebelum keluar.'}</p>
    </div>`;

  const video = root.querySelector('video');
  // WebM from MediaRecorder lacks a duration header: seek to the end once to make the scrubber work.
  video.addEventListener('loadedmetadata', function fix() {
    const info = root.querySelector('#pinfo');
    if (video.videoWidth) info.textContent = info.textContent.replace(/^\d+×\d+/, `${video.videoWidth}×${video.videoHeight}`);
    if (video.duration === Infinity) {
      video.currentTime = 1e101;
      video.addEventListener('timeupdate', function back() { video.removeEventListener('timeupdate', back); video.currentTime = 0; });
    }
  }, { once: true });
  video.addEventListener('error', () => toast('Pelayar tidak dapat memainkan format ini, tetapi fail masih boleh dimuat turun.', { type: 'warn', timeout: 6000 }));

  async function markExported() {
    exported = true; meta.exported = true;
    if (persisted) await updateRecording(meta.id, { exported: true }).catch(() => {});
  }

  async function confirmLeave() {
    if (exported) return true;
    const choice = await dialog({
      title: 'Rakaman belum disimpan',
      body: persisted
        ? 'Rakaman ini belum dikongsi atau dimuat turun. Ia masih ada dalam aplikasi (Dashboard › Rakaman), tetapi disyorkan simpan ke Photos / Files sekarang.'
        : 'Rakaman ini belum dikongsi atau dimuat turun dan akan hilang jika anda teruskan.',
      buttons: [
        { label: 'Batal', value: 'cancel' },
        { label: shareable ? 'Share / Save dahulu' : 'Download dahulu', value: 'save', kind: 'primary' },
        ...(persisted ? [{ label: 'Simpan dalam app sahaja', value: 'keep' }] : []),
        { label: 'Buang rakaman', value: 'discard', kind: 'danger' },
      ],
    });
    if (choice === 'save') { shareable ? doShare() : doDownload(); return false; }
    if (choice === 'keep') return true;
    if (choice === 'discard') { await deleteRecording(meta.id).catch(() => {}); return true; }
    return false;
  }

  async function doShare() {
    const r = await shareFile(blob, name, meta.scriptTitle || 'PromptCam');
    if (r.result === 'shared') { await markExported(); toast('Rakaman dikongsi / disimpan.', { type: 'success' }); }
    else if (r.result === 'unsupported') { toast('Perkongsian fail tidak disokong. Gunakan Download.', { type: 'warn' }); }
    else if (r.result === 'error') toast('Perkongsian gagal: ' + (r.error?.message || 'ralat') + '. Cuba Download.', { type: 'error', timeout: 6000 });
  }
  function doDownload() {
    try { downloadBlob(blob, name); markExported(); toast(isIOS ? 'Muat turun dimulakan — semak Files › Downloads.' : 'Muat turun dimulakan.', { type: 'success' }); }
    catch (e) { toast('Muat turun gagal: ' + e.message, { type: 'error' }); }
  }

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'share') doShare();
    else if (act === 'download') doDownload();
    else if (act === 'retake') { if (await confirmLeave()) { video.pause(); onRetake?.(); } }
    else if (act === 'close' || act === 'done') { if (await confirmLeave()) { video.pause(); onClose?.(); } }
    else if (act === 'delete') {
      if (await confirmDialog('Padam rakaman?', 'Rakaman ini akan dipadam daripada aplikasi. Fail yang telah dikongsi / dimuat turun tidak terjejas.', 'Padam', 'danger')) {
        await deleteRecording(meta.id).catch(() => {});
        exported = true; video.pause();
        fromStudio ? onRetake?.() : onClose?.();
      }
    }
  });

  return {
    confirmLeave,
    destroy() { video.pause(); video.removeAttribute('src'); video.load(); setTimeout(() => URL.revokeObjectURL(url), 1000); },
  };
}
