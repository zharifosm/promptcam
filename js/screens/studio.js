import { getScript, putRecording, putChunk, updateRecording, deleteRecording } from '../store.js';
import { settings, setSettings, onSettings, resetSettings } from '../settings.js';
import { esc, fmtClock, hexToRgba, clamp, uid, isIOS, debounce } from '../util.js';
import { buildModel, matchPosition } from '../text.js';
import { Prompter, ScrollEngine } from '../prompter.js';
import { CameraManager, mediaSupport } from '../camera.js';
import { planFraming, recorderSupport, Compositor, Recording } from '../recorder.js';
import { VoiceFollower, voiceSupported } from '../voice.js';
import { toast, dialog, confirmDialog } from '../ui.js';
import { go, appState, maybeShowDeferredUpdate } from '../app.js';
import { SAMPLE_SCRIPT } from '../sample.js';
import { renderPreview } from './recording.js';

const TEXT_KEYS = ['fontSize', 'lineHeight', 'align', 'textColor', 'bgColor', 'textOpacity', 'bgOpacity', 'boxTop', 'boxLeft', 'boxWidth', 'boxHeight', 'guideShow', 'guidePos', 'showText', 'mirrorScript'];
const CAMERA_KEYS = ['facing', 'videoDeviceId', 'audioDeviceId', 'quality', 'fps'];

export async function mount(view, scriptId) {
  // ---------- Load script ----------
  let script = null;
  const sid = scriptId || settings.lastScriptId;
  if (sid) script = await getScript(sid);
  if (scriptId && !script) toast('Skrip tidak ditemui. Memaparkan contoh skrip.', { type: 'warn' });
  if (script) setSettings({ lastScriptId: script.id });
  const text = script ? script.text : SAMPLE_SCRIPT;
  const title = script ? script.title : 'Contoh skrip';

  view.innerHTML = template(title);
  const $ = (s) => view.querySelector(s);
  const stage = $('#stage'), frame = $('#frame'), video = $('#cam'), textbox = $('#textbox'), pvp = $('#pvp');
  const cleanups = [];
  let destroyed = false;
  let recording = null, compositor = null, recMeta = null, writeChain = Promise.resolve(), persistOk = true, timerId = 0, countdownCancel = null;
  let voice = null, voicePos = 0, plan = null, previewHandle = null, lastWide = -Infinity;

  // ---------- Prompter ----------
  const model = buildModel(text.trim() ? text : '(Skrip kosong — tulis skrip dalam Script Editor.)');
  const prompter = new Prompter(pvp);
  prompter.setLayout({ fontSize: settings.fontSize, lineHeight: settings.lineHeight, guidePct: settings.guidePos });
  prompter.setModel(model);
  const progressBar = $('#progress i');
  prompter.onChange = () => { progressBar.style.transform = `scaleX(${prompter.progress})`; };

  const engine = new ScrollEngine(prompter, pvp, {
    onState: (st, n) => { renderScrollState(st, n); },
    onManual: () => { if (voice) { voicePos = prompter.wordAtGuide(); engine.voiceTarget = prompter.p; } },
  });
  engine.speed = settings.speed;

  // ---------- Text box styling ----------
  function applyText() {
    const s = settings;
    textbox.style.top = s.boxTop + '%';
    textbox.style.left = s.boxLeft + '%';
    textbox.style.width = s.boxWidth + '%';
    textbox.style.height = s.boxHeight + '%';
    textbox.style.setProperty('--tb-bg', hexToRgba(s.bgColor, s.bgOpacity));
    textbox.style.setProperty('--tb-fg', hexToRgba(s.textColor, s.textOpacity));
    textbox.style.setProperty('--tb-align', s.align);
    textbox.hidden = !s.showText;
    pvp.classList.toggle('mirrored', !!s.mirrorScript);
    const guide = $('#guide');
    guide.hidden = !s.guideShow;
    guide.style.top = s.guidePos + '%';
    $('#btn-text').textContent = s.showText ? 'Hide text' : 'Show text';
    $('#btn-text').setAttribute('aria-pressed', String(!s.showText));
  }
  function applyMirrorPreview() { video.classList.toggle('mirrored', !!settings.mirrorPreview); }
  function applyOrientation() {
    view.querySelector('.studio').dataset.orient = settings.orientation;
    layoutFrame();
    updateInfo();
  }
  function layoutFrame() {
    const r = stage.getBoundingClientRect();
    const a = settings.orientation === 'portrait' ? 9 / 16 : 16 / 9;
    let w = r.width, h = w / a;
    if (h > r.height) { h = r.height; w = h * a; }
    frame.style.width = Math.floor(w) + 'px';
    frame.style.height = Math.floor(h) + 'px';
  }
  const ro = new ResizeObserver(layoutFrame); ro.observe(stage); cleanups.push(() => ro.disconnect());
  applyText(); applyMirrorPreview(); applyOrientation();

  // ---------- Camera ----------
  const cam = new CameraManager({ onState: (st, extra) => renderCamState(st, extra) });
  let devices = { video: [], audio: [] };
  async function openCamera() {
    if (recording) return;
    const stream = await cam.open({
      facing: settings.facing, deviceId: settings.videoDeviceId, audioDeviceId: settings.audioDeviceId,
      quality: settings.quality, fps: settings.fps, orientation: settings.orientation,
    });
    if (!stream || destroyed) return;
    attachPreview(stream);
    const at = stream.getAudioTracks()[0];
    if (at) at.addEventListener('mute', onMicMute);
    // Load device lists in the background (labels need permission first).
    cam.listDevices().then((d) => { devices = d; renderDeviceOptions(); });
  }
  const reopenCamera = debounce(openCamera, 350);

  // Show the camera in the preview and make sure frames actually arrive. iOS can refuse to
  // autoplay (e.g. Low Power Mode) — then a tap starts it. If no picture arrives, say so.
  let previewWatch = 0;
  function attachPreview(stream) {
    video.muted = true; video.playsInline = true;
    video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    video.srcObject = stream;
    tryPlay();
    clearTimeout(previewWatch);
    previewWatch = setTimeout(() => {
      if (destroyed || cam.stream !== stream || video.videoWidth > 0) return;
      const vt = stream.getVideoTracks()[0];
      const diag = vt ? `trek: ${vt.readyState}${vt.muted ? ', muted' : ''}; video: readyState ${video.readyState}, ${video.paused ? 'paused' : 'playing'}` : 'tiada trek video';
      if (video.paused) { showTapToStart(); return; }
      const box = $('#camstate');
      box.hidden = false; box.classList.remove('compact');
      box.innerHTML = `<p class="cam-err">Kamera dibuka tetapi tiada gambar diterima.</p>
        <p class="small">Tutup aplikasi lain yang menggunakan kamera (FaceTime, Kamera, WhatsApp), kemudian tekan Cuba semula.</p>
        <div class="row gap-s center"><button class="btn btn-primary" data-act="retry">Cuba semula</button></div>
        <p class="small muted">Diagnostik: ${esc(diag)}</p>`;
    }, 4000);
  }
  function tryPlay() {
    const p = video.play();
    if (p && p.catch) p.then(() => { if (!$('#camstate').dataset.tap) return; hideTap(); }).catch(() => showTapToStart());
  }
  function showTapToStart() {
    const box = $('#camstate');
    box.hidden = false; box.classList.remove('compact'); box.dataset.tap = '1';
    box.innerHTML = `<p>Kamera sedia. Ketik untuk paparkan pratonton.</p><button class="btn btn-primary btn-lg" data-act="play">Ketik untuk mula kamera</button>
      <p class="small">iPhone kadangkala menyekat video automatik (contohnya dalam Low Power Mode).</p>`;
  }
  function hideTap() { const box = $('#camstate'); delete box.dataset.tap; box.hidden = true; box.innerHTML = ''; }
  video.addEventListener('playing', () => { if ($('#camstate').dataset.tap) hideTap(); });
  cleanups.push(() => clearTimeout(previewWatch));
  video.addEventListener('loadedmetadata', () => { updateInfo(); });
  video.addEventListener('resize', () => updateInfo());
  function onMicMute() {
    if (voice && recording) {
      stopVoice();
      toast('Mikrofon rakaman terganggu oleh Voice Following. Beralih ke auto-scroll supaya audio terus dirakam.', { type: 'warn', timeout: 7000 });
      engine.mode = 'auto'; if (engine.state !== 'running') engine.start(0);
    }
  }

  function renderCamState(st, extra = {}) {
    const box = $('#camstate');
    const recBtn = $('#btn-rec');
    if (st === 'requesting') {
      box.hidden = false;
      box.innerHTML = `<div class="spinner"></div><p>Meminta akses kamera & mikrofon…</p><p class="small">Tekan <b>Allow</b> pada pop-up pelayar.</p>`;
    } else if (st === 'slow') {
      box.hidden = false;
      box.innerHTML = `<div class="spinner"></div><p>Masih menunggu kebenaran…</p><p class="small">Jika tiada pop-up, semak tetapan kamera pelayar. Anda boleh berlatih membaca sementara menunggu.</p><button class="btn btn-primary" data-act="retry">Cuba semula</button>`;
    } else if (st === 'error') {
      box.hidden = false;
      box.innerHTML = `<p class="cam-err">${esc(extra.message || cam.error?.message || 'Kamera tidak tersedia.')}</p>
        <div class="row gap-s center"><button class="btn btn-primary" data-act="retry">Enable camera</button><button class="btn" data-act="practice">Latihan tanpa kamera</button></div>
        <p class="small">Mod latihan: scroll automatik dan Voice Following masih berfungsi.</p>`;
    } else if (st === 'active' || st === 'partial') {
      box.hidden = true; box.innerHTML = '';
      if (st === 'partial' && extra.warning) toast(extra.warning.message, { type: 'warn', timeout: 7000 });
    } else if (st === 'practice') {
      box.hidden = false;
      box.innerHTML = `<p class="small">Mod latihan (tanpa kamera).</p><button class="btn btn-sm" data-act="retry">Enable camera</button>`;
      box.classList.add('compact');
      return;
    }
    box.classList.remove('compact');
    recBtn.disabled = !(cam.hasVideo) || !recorderSupport().supported;
    updateInfo();
  }
  $('#camstate').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'retry') openCamera();
    if (a === 'play') { video.play().then(hideTap).catch(() => toast('Pratonton masih disekat. Matikan Low Power Mode atau cuba semula.', { type: 'warn', timeout: 6000 })); }
    if (a === 'practice') { cam.close(); renderCamState('practice'); }
  });

  // ---------- Framing / info ----------
  function computePlan() {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return null;
    const sup = recorderSupport();
    return planFraming(w, h, { orientation: settings.orientation, quality: settings.quality, mirrorExport: settings.mirrorExport, canvasCapture: sup.canvasCapture });
  }
  function updateInfo() {
    if (recording) return;
    plan = computePlan();
    const chip = $('#info');
    if (!plan || !cam.hasVideo) { chip.hidden = true; return; }
    const fps = Math.round(cam.info().frameRate || 0);
    const src = `${plan.srcW}×${plan.srcH}${fps ? ' · ' + fps + 'fps' : ''}`;
    const out = `${plan.outW}×${plan.outH}`;
    chip.hidden = false;
    chip.innerHTML = (src.startsWith(out) ? esc(src) : `Kamera ${esc(src)} → Eksport ${esc(out)}`) + (plan.cropNeeded ? ` <span class="warn-dot" title="Crop">✂︎</span>` : '') + (!plan.aspectOk ? ' ⚠︎' : '');
    const notes = [];
    if (plan.cropNeeded) notes.push(`Kamera memberi imej ${plan.srcW > plan.srcH ? 'landskap' : 'potret'} ${plan.srcW}×${plan.srcH}. Crop tengah digunakan (pratonton dan fail sama); sudut pandangan disempitkan kepada ${plan.fovPct}% daripada imej kamera.`);
    if (plan.upscaled) notes.push(`Sumber selepas crop lebih kecil daripada ${plan.outW}×${plan.outH}, jadi imej diskalakan naik — ketajaman sebenar lebih rendah.`);
    if (plan.reason) notes.push(plan.reason);
    if (!plan.aspectOk) notes.push(`Peranti/pelayar ini tidak dapat menghasilkan ${settings.orientation === 'portrait' ? 'potret 9:16' : 'landskap 16:9'}; fail akan berdimensi ${plan.outW}×${plan.outH}.`);
    if (settings.fps === 60 && fps && fps < 55) notes.push(`60 FPS diminta tetapi kamera memberi ${fps} FPS.`);
    chip.dataset.notes = JSON.stringify(notes);
    $('#framing-note').hidden = !(plan.cropNeeded && plan.fovPct < 90) && !plan.reason;
    $('#framing-note').textContent = plan.reason ? '⚠︎ ' + plan.reason : `✂︎ Crop tengah: ${plan.fovPct}% sudut pandangan kamera`;
    renderCameraInfo();
  }
  $('#info').onclick = () => {
    const notes = JSON.parse($('#info').dataset.notes || '[]');
    const i = cam.info(); const sup = recorderSupport();
    dialog({
      title: 'Maklumat kamera & eksport',
      html: `<dl class="kv">
        <dt>Kamera</dt><dd>${esc(i.videoLabel || '—')}</dd>
        <dt>Resolusi kamera</dt><dd>${plan.srcW}×${plan.srcH} @ ${Math.round(i.frameRate || 0) || '?'} fps</dd>
        <dt>Fail eksport</dt><dd>${plan.outW}×${plan.outH} (${plan.mode === 'direct' ? 'rakaman terus' : 'diproses: crop/mirror'})</dd>
        <dt>Format</dt><dd>${esc(sup.mime || 'lalai pelayar')}</dd>
        <dt>Mikrofon</dt><dd>${esc(i.audioLabel || (cam.hasAudio ? 'aktif' : 'tiada'))}</dd></dl>
        ${notes.map((n) => `<p class="small">• ${esc(n)}</p>`).join('')}`,
    });
  };

  // ---------- Scroll controls ----------
  function renderScrollState(st, n) {
    const b = $('#btn-scroll');
    const label = { idle: 'Start', countdown: 'Cancel', running: 'Pause', paused: 'Resume', ended: 'Start' }[st];
    b.textContent = (st === 'running' || st === 'countdown' ? '❚❚ ' : '▶ ') + label;
    b.setAttribute('aria-label', label + ' scroll');
    const cd = $('#scroll-cd');
    if (st === 'countdown') { cd.hidden = false; cd.textContent = n; } else cd.hidden = true;
    view.querySelector('.studio').dataset.scroll = st;
  }
  renderScrollState('idle');
  $('#btn-scroll').onclick = () => {
    if (engine.state === 'countdown') { engine.pause(); engine.set('idle'); return; }
    engine.toggle(settings.scrollCountdown);
  };
  $('#btn-restart').onclick = () => { engine.restart(); if (voice) { voicePos = 0; engine.voiceTarget = 0; engine.set('running'); } };
  const setSpeed = (v) => { v = clamp(Math.round(v), 1, 30); engine.speed = v; setSettings({ speed: v }); $('#speed-val').textContent = v; };
  $('#speed-val').textContent = settings.speed;
  $('#btn-slower').onclick = () => setSpeed(settings.speed - 1);
  $('#btn-faster').onclick = () => setSpeed(settings.speed + 1);
  $('#btn-text').onclick = () => setSettings({ showText: !settings.showText });

  // ---------- Voice following ----------
  async function startVoice() {
    if (!voiceSupported()) {
      toast('Voice Following tidak disokong pada pelayar ini. Gunakan auto-scroll.', { type: 'warn', timeout: 6000 });
      return;
    }
    if (!settings.voiceConsent) {
      const ok = await dialog({
        title: 'Aktifkan Voice Following?',
        html: `<p>Voice Following menggunakan pengecaman suara terbina dalam pelayar (Web Speech API) untuk mengikut bacaan anda.</p>
          <p><b>Privasi:</b> bergantung pada pelayar, audio suara anda mungkin dihantar ke perkhidmatan pengecaman pembekal pelayar (cth. Google untuk Chrome, Apple untuk Safari) untuk diproses. PromptCam sendiri tidak menyimpan atau memuat naik audio ini, dan rakaman video tidak dimuat naik.</p>
          <p class="small">Pada sesetengah telefon, pengecaman suara boleh berkonflik dengan mikrofon rakaman. Jika ini berlaku, PromptCam akan beralih ke auto-scroll.</p>`,
        buttons: [{ label: 'Batal', value: false }, { label: 'Saya setuju', value: true, kind: 'primary' }],
      });
      if (!ok) return;
      setSettings({ voiceConsent: true });
    }
    voicePos = prompter.wordAtGuide();
    engine.mode = 'voice'; engine.voiceTarget = prompter.p;
    voice = new VoiceFollower({
      lang: settings.voiceLang,
      onWords: (words) => {
        let j = matchPosition(model.norms, voicePos, words);
        // Lost? (reader jumped ahead/back): re-sync over a wider window, needing a stronger match.
        const now = performance.now();
        if (j < 0 && words.length >= 4 && now - lastWide > 700) {
          lastWide = now;
          j = matchPosition(model.norms, voicePos, words, { back: 400, ahead: 2000, minScore: 3.2 });
        }
        if (j >= 0 && j !== voicePos) {
          voicePos = j;
          engine.voiceTarget = prompter.yOfWord(Math.max(0, j - 1));
        }
      },
      onState: (s) => { $('#btn-voice').dataset.listening = s === 'listening' ? '1' : ''; },
      onFail: (code, msg) => {
        voice = null; engine.mode = 'auto'; renderVoice();
        toast(`${msg} Beralih ke auto-scroll.`, { type: 'warn', timeout: 7000, action: { label: 'Start scroll', onClick: () => engine.start(0) } });
        if (engine.state === 'running') engine.pause();
      },
    });
    if (voice.start()) { engine.set('running'); toast(`Voice Following aktif (${settings.voiceLang === 'ms-MY' ? 'Bahasa Melayu' : 'English'}). Leret teks untuk membetulkan kedudukan.`, { type: 'success' }); }
    renderVoice();
  }
  function stopVoice() {
    if (voice) { const v = voice; voice = null; v.stop(); }
    engine.mode = 'auto'; engine.voiceTarget = null;
    if (engine.state === 'running') engine.pause();
    renderVoice();
  }
  function renderVoice() {
    const b = $('#btn-voice');
    b.classList.toggle('active', !!voice);
    b.setAttribute('aria-pressed', String(!!voice));
    view.querySelector('.studio').dataset.voice = voice ? 'on' : 'off';
  }
  $('#btn-voice').onclick = () => (voice ? stopVoice() : startVoice());

  // ---------- Recording ----------
  const recBtn = $('#btn-rec');

  async function countdown(n) {
    const el = $('#countdown');
    return new Promise((resolve) => {
      let left = n, cancelled = false;
      el.hidden = false; el.textContent = left;
      view.querySelector('.studio').dataset.rec = 'countdown';
      const t = setInterval(() => {
        left--;
        if (left <= 0) { clearInterval(t); el.hidden = true; countdownCancel = null; resolve(true); }
        else { el.textContent = left; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
      }, 1000);
      countdownCancel = () => { if (cancelled) return; cancelled = true; clearInterval(t); el.hidden = true; countdownCancel = null; view.querySelector('.studio').dataset.rec = ''; resolve(false); };
    });
  }

  async function startRecording() {
    if (recording || countdownCancel) return;
    const sup = recorderSupport();
    if (!sup.supported) { dialog({ title: 'Rakaman tidak disokong', body: 'Pelayar ini tidak menyokong MediaRecorder. Gunakan Safari 14.5+ pada iPhone, atau Chrome / Edge / Firefox terkini.' }); return; }
    if (!cam.hasVideo) { toast('Kamera tidak aktif. Tekan Enable camera dahulu.', { type: 'warn' }); return; }
    if (!cam.hasAudio && !(await confirmDialog('Tiada mikrofon', 'Mikrofon tidak aktif. Rakam video tanpa audio?', 'Rakam tanpa audio'))) return;
    plan = computePlan();
    if (!plan) { toast('Kamera belum bersedia. Cuba lagi sebentar.', { type: 'warn' }); return; }
    if (plan.reason) toast(plan.reason, { type: 'warn', timeout: 6000 });
    const ok = await countdown(settings.countdown);
    if (!ok || destroyed) return;
    if (!cam.stream || !cam.hasVideo) { toast('Kamera terputus sebelum rakaman bermula.', { type: 'error' }); view.querySelector('.studio').dataset.rec = ''; return; }
    plan = computePlan() || plan;

    let vstream = cam.stream;
    const fps = Math.round(cam.info().frameRate || settings.fps || 30);
    try {
      if (plan.mode === 'canvas') { compositor = new Compositor(video, plan, Math.min(60, fps)); vstream = compositor.start(); }
      const id = uid();
      recMeta = {
        id, createdAt: Date.now(), scriptId: script?.id || '', scriptTitle: title, status: 'recording', exported: false,
        width: plan.outW, height: plan.outH, srcWidth: plan.srcW, srcHeight: plan.srcH, mirrored: plan.mirror,
        orientation: settings.orientation, mime: sup.mime, duration: 0, bytes: 0,
      };
      persistOk = true;
      writeChain = putRecording(recMeta).catch((e) => persistFail(e));
      const bitrate = plan.outW * plan.outH >= 1920 * 1080 ? 8_000_000 : plan.outW * plan.outH >= 1280 * 720 ? 5_000_000 : 2_500_000;
      recording = new Recording({
        videoStream: vstream, audioTracks: cam.stream.getAudioTracks(), mime: sup.mime, bitrate,
        onChunk: (blob, seq) => { if (persistOk) writeChain = writeChain.then(() => putChunk(id, seq, blob)).catch((e) => persistFail(e)); },
        onError: (e) => { toast('Ralat rakaman: ' + (e?.message || e?.name || 'tidak diketahui') + '. Bahagian yang dirakam akan disimpan.', { type: 'error', timeout: 8000 }); stopRecording('error'); },
      });
      recMeta.mime = recording.mime;
      recording.start();
    } catch (e) {
      compositor?.stop(); compositor = null; recording = null;
      view.querySelector('.studio').dataset.rec = '';
      const fmt = e && (e.name === 'NotSupportedError' || /mime|type/i.test(e.message));
      dialog({ title: 'Rakaman gagal dimulakan', body: (fmt ? 'Format video tidak disokong oleh pelayar ini. ' : '') + (e?.message || String(e)) });
      return;
    }
    appState.recording = true; appState.activeRecordingId = recMeta.id;
    view.querySelector('.studio').dataset.rec = 'recording';
    setControlsLocked(true);
    timerId = setInterval(renderTimer, 250); renderTimer();
    if (settings.scrollWithRecording) {
      if (voice) engine.set('running');
      else if (engine.state !== 'running') engine.start(0);
    }
    for (const t of cam.stream.getTracks()) t.addEventListener('ended', onTrackEnded);
  }
  function persistFail(e) {
    if (!persistOk) return;
    persistOk = false;
    const quota = e && (e.name === 'QuotaExceededError' || /quota|space/i.test(e.message || ''));
    toast(quota ? 'Storan peranti hampir penuh — rakaman diteruskan dalam memori sahaja. Simpan / kongsi sebaik selesai.' : 'Salinan sandaran rakaman tidak dapat ditulis; rakaman diteruskan dalam memori.', { type: 'warn', timeout: 8000 });
  }
  function onTrackEnded() { if (recording) { toast('Kamera atau mikrofon terputus. Rakaman dihentikan dan bahagian yang dirakam disimpan.', { type: 'warn', timeout: 7000 }); stopRecording('interrupted'); } }
  function renderTimer() {
    if (!recording) return;
    const paused = recording.paused;
    $('#rec-timer').textContent = fmtClock(recording.elapsed);
    view.querySelector('.studio').dataset.rec = paused ? 'paused' : 'recording';
  }

  async function stopRecording(reason = null) {
    if (!recording) { countdownCancel?.(); return; }
    const r = recording; recording = null;
    clearInterval(timerId);
    for (const t of cam.stream?.getTracks() || []) t.removeEventListener('ended', onTrackEnded);
    const result = await r.stop(reason);
    compositor?.stop(); compositor = null;
    appState.recording = false; appState.activeRecordingId = null;
    view.querySelector('.studio').dataset.rec = '';
    setControlsLocked(false);
    if (engine.state === 'running' || engine.state === 'countdown') engine.pause();
    recMeta.duration = result.duration; recMeta.bytes = result.bytes; recMeta.mime = result.mime;
    recMeta.status = reason && reason !== 'user' ? 'interrupted' : 'complete';
    recMeta.persisted = persistOk;
    await writeChain;
    if (persistOk) await updateRecording(recMeta.id, recMeta).catch(() => { recMeta.persisted = false; });
    maybeShowDeferredUpdate();
    if (destroyed) return;
    if (!result.blob.size) { toast('Rakaman gagal: tiada data video diterima.', { type: 'error', timeout: 7000 }); deleteRecording(recMeta.id).catch(() => {}); return; }
    showPreview(result.blob, recMeta);
  }

  function setControlsLocked(locked) {
    for (const el of view.querySelectorAll('[data-lock]')) el.disabled = locked;
    recBtn.setAttribute('aria-label', locked ? 'Stop' : 'Record');
    $('#btn-pause').hidden = !locked || !recorderSupport().canPause;
  }

  recBtn.onclick = () => {
    if (countdownCancel) { countdownCancel(); return; }
    recording ? stopRecording('user') : startRecording();
  };
  $('#btn-pause').onclick = () => {
    if (!recording) return;
    if (recording.paused) { recording.resume(); $('#btn-pause').textContent = '❚❚'; $('#btn-pause').setAttribute('aria-label', 'Pause recording'); }
    else if (recording.pause()) { $('#btn-pause').textContent = '▶'; $('#btn-pause').setAttribute('aria-label', 'Resume recording'); if (engine.state === 'running') engine.pause(); }
    renderTimer();
  };
  $('#btn-flip').onclick = () => setSettings({ facing: settings.facing === 'user' ? 'environment' : 'user', videoDeviceId: '' });

  // ---------- Preview overlay ----------
  function showPreview(blob, meta) {
    const box = $('#preview');
    box.hidden = false;
    previewHandle = renderPreview(box, {
      blob, meta, fromStudio: true,
      onRetake: () => { closePreview(); engine.restart(); },
      onClose: () => { closePreview(); },
    });
  }
  function closePreview() { previewHandle?.destroy(); previewHandle = null; $('#preview').hidden = true; $('#preview').innerHTML = ''; }

  // ---------- Settings sheet ----------
  const sheet = $('#sheet');
  $('#btn-settings').onclick = () => { sheet.hidden = !sheet.hidden; if (!sheet.hidden) syncSheet(); };
  sheet.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { for (const t of sheet.querySelectorAll('[data-tab]')) t.classList.toggle('active', t === tab); for (const p of sheet.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== tab.dataset.tab; }
    if (e.target.closest('#sheet-close')) sheet.hidden = true;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'near-lens') setSettings({ boxTop: 1, boxLeft: 4, boxWidth: 92, boxHeight: 34, guidePos: 25 });
    if (act === 'reset-text') resetSettings(['fontSize', 'lineHeight', 'align', 'textColor', 'bgColor', 'textOpacity', 'bgOpacity', 'boxTop', 'boxLeft', 'boxWidth', 'boxHeight', 'guideShow', 'guidePos']);
    if (act === 'voice') { voice ? stopVoice() : startVoice(); }
  });
  sheet.addEventListener('input', (e) => {
    const el = e.target, key = el.dataset.key;
    if (!key) return;
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.type === 'range' || el.dataset.num) v = parseFloat(el.value);
    else v = el.value;
    if (key === 'speed') { setSpeed(v); return; }
    setSettings({ [key]: v });
    const out = sheet.querySelector(`[data-out="${key}"]`); if (out) out.textContent = fmtOut(key, v);
  });
  function syncSheet() {
    for (const el of sheet.querySelectorAll('[data-key]')) {
      const v = settings[el.dataset.key];
      if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
      const out = sheet.querySelector(`[data-out="${el.dataset.key}"]`); if (out) out.textContent = fmtOut(el.dataset.key, v);
    }
    renderDeviceOptions(); renderCameraInfo();
    $('#voice-support').textContent = voiceSupported() ? '' : 'Pelayar ini tidak menyokong pengecaman suara. Gunakan auto-scroll.';
    const sup = recorderSupport();
    $('#mirror-export-note').textContent = sup.canvasCapture ? 'Diproses semasa rakaman; audio dan framing dikekalkan.' : 'Tidak disokong pada pelayar ini (tiada canvas.captureStream).';
    sheet.querySelector('[data-key="mirrorExport"]').disabled = !sup.canvasCapture || !!recording;
  }
  function renderDeviceOptions() {
    const vs = sheet.querySelector('[data-key="videoDeviceId"]'), as = sheet.querySelector('[data-key="audioDeviceId"]');
    if (!vs) return;
    vs.innerHTML = `<option value="">Ikut pilihan depan/belakang</option>` + devices.video.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    as.innerHTML = `<option value="">Mikrofon lalai</option>` + devices.audio.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    vs.value = settings.videoDeviceId; as.value = settings.audioDeviceId;
    if (vs.value !== settings.videoDeviceId) vs.value = '';
    if (as.value !== settings.audioDeviceId) as.value = '';
  }
  function renderCameraInfo() {
    const el = $('#cam-info');
    if (!el) return;
    const i = cam.info();
    const fps60 = sheet.querySelector('option[value="60"]');
    if (fps60) { fps60.disabled = !!(i.maxFrameRate && i.maxFrameRate < 59); fps60.textContent = fps60.disabled ? '60 FPS (tidak disokong kamera ini)' : '60 FPS'; }
    el.textContent = cam.hasVideo && plan ? `Kamera: ${plan.srcW}×${plan.srcH} @ ${Math.round(i.frameRate || 0) || '?'} fps · Eksport: ${plan.outW}×${plan.outH}${plan.cropNeeded ? ` · crop ${plan.fovPct}%` : ''}` : 'Kamera tidak aktif.';
  }

  // ---------- Drag: text box position & reading guide ----------
  dragHandle($('#tb-move'), (dx, dy) => {
    const r = stage.getBoundingClientRect();
    setSettings({
      boxLeft: clamp(+(settings.boxLeft + dx / r.width * 100).toFixed(2), -10, 100 - Math.min(settings.boxWidth, 95)),
      boxTop: clamp(+(settings.boxTop + dy / r.height * 100).toFixed(2), 0, 100 - Math.min(settings.boxHeight, 95)),
    });
  });
  dragHandle($('#tb-resize'), (dx, dy) => {
    const r = stage.getBoundingClientRect();
    setSettings({
      boxWidth: clamp(+(settings.boxWidth + dx / r.width * 100).toFixed(2), 25, 100),
      boxHeight: clamp(+(settings.boxHeight + dy / r.height * 100).toFixed(2), 10, 100),
    });
  });
  dragHandle($('#guide-handle'), (dx, dy) => {
    const r = textbox.getBoundingClientRect();
    setSettings({ guidePos: clamp(+(settings.guidePos + dy / r.height * 100).toFixed(2), 5, 90) });
  });

  // ---------- Settings changes ----------
  const offSettings = onSettings((changed) => {
    const keys = Object.keys(changed);
    if (keys.some((k) => TEXT_KEYS.includes(k))) applyText();
    if ('fontSize' in changed || 'lineHeight' in changed || 'guidePos' in changed) prompter.setLayout({ fontSize: settings.fontSize, lineHeight: settings.lineHeight, guidePct: settings.guidePos });
    if ('mirrorPreview' in changed) applyMirrorPreview();
    if ('orientation' in changed) applyOrientation();
    if ('mirrorExport' in changed || 'quality' in changed) updateInfo();
    if ('voiceLang' in changed && voice) { stopVoice(); startVoice(); }
    if (keys.some((k) => CAMERA_KEYS.includes(k)) && !recording) reopenCamera();
    if (!sheet.hidden) syncSheet();
  });
  cleanups.push(offSettings);

  // ---------- Keyboard (desktop) ----------
  const onKey = (e) => {
    if (e.target.closest('input, textarea, select') || document.querySelector('.modal-backdrop')) return;
    if (e.code === 'Space') { e.preventDefault(); $('#btn-scroll').click(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSpeed(settings.speed + 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSpeed(settings.speed - 1); }
    else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) recBtn.click();
    else if (e.key.toLowerCase() === 'h') $('#btn-text').click();
  };
  document.addEventListener('keydown', onKey); cleanups.push(() => document.removeEventListener('keydown', onKey));

  // ---------- Background / wake lock ----------
  let wakeLock = null;
  const lockScreen = async () => { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignore */ } };
  lockScreen();
  const onVis = () => {
    if (document.visibilityState === 'hidden') {
      if (recording) stopRecording('background');
    } else {
      lockScreen();
      // iOS may end camera tracks while in background: reopen if needed.
      const vt = cam.stream?.getVideoTracks()[0];
      if (cam.state !== 'closed' && cam.state !== 'error' && (!vt || vt.readyState === 'ended') && !previewHandle) openCamera();
    }
  };
  document.addEventListener('visibilitychange', onVis); cleanups.push(() => document.removeEventListener('visibilitychange', onVis));

  $('#btn-close').onclick = () => go(script ? '#/editor/' + script.id : '#/');

  // Open the camera immediately; preview + Record are ready as soon as tracks are live.
  const ms = mediaSupport();
  if (!ms.getUserMedia) renderCamState('error', { message: ms.secure ? 'Pelayar ini tidak menyokong kamera. Anda masih boleh berlatih membaca.' : 'Kamera memerlukan sambungan HTTPS.' });
  else openCamera();

  // Expose state for automated tests.
  window.__promptcam.studio = { prompter, engine, cam, model, get plan() { return plan; }, get recording() { return recording; }, get voicePos() { return voicePos; }, get voice() { return voice; }, video };

  return {
    async canLeave() {
      if (recording || countdownCancel) {
        const ok = await confirmDialog('Rakaman sedang berjalan', 'Keluar akan menghentikan rakaman. Bahagian yang telah dirakam akan disimpan dalam Dashboard › Rakaman.', 'Hentikan & keluar', 'danger');
        if (!ok) return false;
        if (countdownCancel) countdownCancel();
        destroyed = true; // skip preview
        if (recording) { await stopRecording('user'); toast('Rakaman disimpan dalam Dashboard.', { type: 'success' }); }
        return true;
      }
      if (previewHandle) return previewHandle.confirmLeave();
      return true;
    },
    async unmount() {
      destroyed = true;
      if (recording) await stopRecording('user');
      stopVoice();
      cam.close();
      video.srcObject = null;
      engine.destroy(); prompter.destroy();
      closePreview();
      try { await wakeLock?.release(); } catch { /* ignore */ }
      for (const c of cleanups) c();
      delete window.__promptcam.studio;
    },
  };
}

function fmtOut(key, v) {
  if (['textOpacity', 'bgOpacity'].includes(key)) return Math.round(v * 100) + '%';
  if (['boxTop', 'boxLeft', 'boxWidth', 'boxHeight', 'guidePos'].includes(key)) return Math.round(v) + '%';
  if (key === 'fontSize') return v + 'px';
  if (key === 'lineHeight') return (+v).toFixed(2);
  return String(v);
}

function dragHandle(el, onMove) {
  let id = null, x = 0, y = 0;
  el.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); id = e.pointerId; x = e.clientX; y = e.clientY; try { el.setPointerCapture(id); } catch { /* ignore */ } });
  el.addEventListener('pointermove', (e) => { if (e.pointerId !== id) return; const dx = e.clientX - x, dy = e.clientY - y; x = e.clientX; y = e.clientY; onMove(dx, dy); });
  const up = (e) => { if (e.pointerId === id) id = null; };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}

const range = (key, label, min, max, step) => `<label class="field"><span>${label} <output data-out="${key}"></output></span><input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}"></label>`;
const toggle = (key, label, hint = '', lock = false) => `<label class="field toggle"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" data-key="${key}" ${lock ? 'data-lock' : ''}></label>`;
const select = (key, label, opts, lock = false, num = false) => `<label class="field"><span>${label}</span><select data-key="${key}" ${lock ? 'data-lock' : ''} ${num ? 'data-num="1"' : ''}>${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>`;

function template(title) {
  return `
  <div class="studio" data-orient="portrait" data-rec="" data-scroll="idle" data-voice="off">
    <div class="stage" id="stage">
      <div class="frame" id="frame">
        <video id="cam" playsinline muted disablepictureinpicture></video>
        <div class="cam-state" id="camstate" hidden></div>
        <div class="framing-note" id="framing-note" hidden></div>
      </div>
      <div class="textbox" id="textbox">
        <div class="prompter-viewport" id="pvp" aria-label="Teks teleprompter"></div>
        <div class="guide" id="guide"><span class="guide-handle no-drag" id="guide-handle" title="Seret garis panduan"></span></div>
        <div class="tb-move no-drag" id="tb-move" title="Seret untuk mengalih kotak teks" aria-label="Alih kotak teks">⠿</div>
        <div class="tb-resize no-drag" id="tb-resize" title="Seret untuk ubah saiz" aria-label="Ubah saiz kotak teks"></div>
        <div class="progress" id="progress"><i></i></div>
        <div class="scroll-cd" id="scroll-cd" hidden></div>
      </div>
      <div class="countdown" id="countdown" hidden></div>
    </div>

    <div class="studio-top">
      <button class="sbtn" id="btn-close" aria-label="Tutup studio">✕</button>
      <div class="rec-pill"><span class="dot"></span><span id="rec-timer">0:00</span></div>
      <button class="chip-info" id="info" hidden></button>
      <span class="grow"></span>
      <button class="sbtn sbtn-text" id="btn-text">Hide text</button>
      <button class="sbtn" id="btn-settings" aria-label="Tetapan studio">⚙︎</button>
    </div>

    <div class="studio-bottom">
      <div class="scroll-row">
        <button class="sbtn" id="btn-restart" aria-label="Restart scroll">⟲</button>
        <button class="sbtn sbtn-wide" id="btn-scroll">▶ Start</button>
        <div class="speed"><button class="sbtn" id="btn-slower" aria-label="Perlahankan">−</button><span id="speed-val" aria-label="Kelajuan">4</span><button class="sbtn" id="btn-faster" aria-label="Lajukan">+</button></div>
        <button class="sbtn" id="btn-voice" aria-pressed="false" aria-label="Voice Following" title="Voice Following">🎙︎</button>
      </div>
      <div class="rec-row">
        <button class="sbtn" id="btn-flip" data-lock aria-label="Tukar kamera depan/belakang">⇄</button>
        <button class="rec-btn" id="btn-rec" aria-label="Record" disabled><span></span></button>
        <button class="sbtn" id="btn-pause" hidden aria-label="Pause recording">❚❚</button>
      </div>
      <div class="studio-title">${esc(title)}</div>
    </div>

    <div class="sheet" id="sheet" hidden>
      <div class="sheet-head"><div class="tabs">
        <button data-tab="text" class="active">Teks</button><button data-tab="scroll">Scroll</button><button data-tab="camera">Kamera</button><button data-tab="mirror">Mirror</button>
      </div><button class="sbtn" id="sheet-close" aria-label="Tutup">✕</button></div>
      <div class="sheet-body">
        <div data-panel="text">
          ${toggle('showText', 'Show text', 'Teks hanya pada skrin, tidak dirakam')}
          ${range('fontSize', 'Saiz huruf', 16, 96, 1)}
          ${range('lineHeight', 'Jarak baris', 1, 2.2, 0.05)}
          ${select('align', 'Penjajaran', [['left', 'Kiri'], ['center', 'Tengah'], ['right', 'Kanan']])}
          <div class="row gap-s"><label class="field color"><span>Warna teks</span><input type="color" data-key="textColor"></label><label class="field color"><span>Warna latar</span><input type="color" data-key="bgColor"></label></div>
          ${range('textOpacity', 'Kelegapan teks', 0.2, 1, 0.05)}
          ${range('bgOpacity', 'Kelegapan latar (0% = telus)', 0, 1, 0.05)}
          <div class="row gap-s"><button class="btn btn-sm" data-act="near-lens">Letak dekat lensa</button><button class="btn btn-sm btn-ghost" data-act="reset-text">Set semula</button></div>
          ${range('boxTop', 'Kedudukan atas', 0, 90, 1)}
          ${range('boxLeft', 'Kedudukan kiri', -10, 75, 1)}
          ${range('boxWidth', 'Lebar', 25, 100, 1)}
          ${range('boxHeight', 'Tinggi', 10, 100, 1)}
          ${toggle('guideShow', 'Garis panduan membaca')}
          ${range('guidePos', 'Kedudukan garis panduan', 5, 90, 1)}
        </div>
        <div data-panel="scroll" hidden>
          ${range('speed', 'Kelajuan scroll', 1, 30, 1)}
          ${select('scrollCountdown', 'Kiraan undur sebelum teks bergerak', [['0', 'Tiada'], ['3', '3 saat'], ['5', '5 saat']], false, true)}
          ${toggle('scrollWithRecording', 'Mula scroll bersama rakaman')}
          <h3>Voice Following</h3>
          <p class="small muted">Teks bergerak apabila anda bercakap dan berhenti apabila anda diam. Leret teks untuk membetulkan kedudukan.</p>
          ${select('voiceLang', 'Bahasa', [['en-US', 'English'], ['ms-MY', 'Bahasa Melayu']])}
          <button class="btn btn-sm" data-act="voice">Hidup / matikan Voice Following</button>
          <p class="small warn-text" id="voice-support"></p>
        </div>
        <div data-panel="camera" hidden>
          <p class="small muted" id="cam-info"></p>
          ${select('facing', 'Kamera', [['user', 'Depan'], ['environment', 'Belakang']], true)}
          <label class="field"><span>Kamera fizikal</span><select data-key="videoDeviceId" data-lock></select></label>
          <label class="field"><span>Mikrofon</span><select data-key="audioDeviceId" data-lock></select></label>
          ${select('orientation', 'Orientasi', [['portrait', 'Potret 9:16'], ['landscape', 'Landskap 16:9']], true)}
          ${select('quality', 'Kualiti', [['auto', 'Auto'], ['hd', 'HD (720p)'], ['fhd', 'Full HD (1080p)']], true)}
          ${select('fps', 'Kadar bingkai', [['30', '30 FPS'], ['60', '60 FPS']], true, true)}
          ${select('countdown', 'Kiraan undur rakaman', [['3', '3 saat'], ['5', '5 saat'], ['10', '10 saat']], false, true)}
          <p class="small muted">Resolusi dan FPS sebenar bergantung pada kamera dan pelayar; nilai sebenar dipaparkan di atas.</p>
        </div>
        <div data-panel="mirror" hidden>
          ${toggle('mirrorPreview', 'Mirror camera preview', 'Balikkan paparan kamera pada skrin sahaja')}
          ${toggle('mirrorExport', 'Mirror saved video', '', true)}<p class="small muted" id="mirror-export-note"></p>
          ${toggle('mirrorScript', 'Mirror script', 'Untuk cermin teleprompter fizikal')}
        </div>
      </div>
    </div>

    <div class="preview-overlay" id="preview" hidden></div>
  </div>`;
}
