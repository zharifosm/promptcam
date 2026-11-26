// Recording pipeline: framing plan, canvas compositor (crop / mirror) and MediaRecorder.
// Only camera pixels and microphone audio go into the file — the teleprompter UI is DOM
// on top of the preview and is never drawn into the recording.
import { QUALITY } from './camera.js';

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs="avc1.42E01E, mp4a.40.2"',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=h264,opus',
  'video/webm',
];

export function recorderSupport() {
  const MR = window.MediaRecorder;
  const canvasCapture = typeof HTMLCanvasElement !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  if (!MR) return { supported: false, mime: '', canPause: false, canvasCapture };
  let mime = '';
  if (typeof MR.isTypeSupported === 'function') mime = MIME_CANDIDATES.find((m) => { try { return MR.isTypeSupported(m); } catch { return false; } }) || '';
  return { supported: true, mime, canPause: typeof MR.prototype.pause === 'function', canvasCapture };
}

export function extForMime(mime) { return /mp4/i.test(mime) ? 'mp4' : /webm/i.test(mime) ? 'webm' : /quicktime/i.test(mime) ? 'mov' : 'mp4'; }

/** Minimal centred crop of a srcW×srcH frame to the outW:outH aspect (== CSS object-fit: cover). */
export function coverCrop(srcW, srcH, outW, outH) {
  const a = outW / outH;
  let sw = srcW, sh = srcH;
  if (srcW / srcH > a) sw = srcH * a; else sh = srcW / a;
  return { sx: (srcW - sw) / 2, sy: (srcH - sh) / 2, sw, sh };
}

/**
 * Work out crop rect and output size for the chosen orientation & quality.
 * The crop is the minimal centred crop (same as CSS object-fit: cover on a box with
 * the export aspect ratio), so preview and file show identical framing.
 */
export function planFraming(srcW, srcH, { orientation = 'portrait', quality = 'auto', mirrorExport = false, canvasCapture = true }) {
  const portrait = orientation === 'portrait';
  const aw = portrait ? 9 : 16, ah = portrait ? 16 : 9;
  const a = aw / ah;
  const srcA = srcW / srcH;
  let cw = srcW, ch = srcH;
  if (srcA > a + 1e-3) cw = srcH * a; else if (srcA < a - 1e-3) ch = srcW / a;
  const crop = { sx: (srcW - cw) / 2, sy: (srcH - ch) / 2, sw: cw, sh: ch };
  const cropNeeded = Math.abs(cw - srcW) > 1 || Math.abs(ch - srcH) > 1;
  const exact = srcW * ah === srcH * aw && srcW % 2 === 0 && srcH % 2 === 0;

  // Output size along the long edge
  const cropLong = portrait ? ch : cw;
  let longOut;
  if (quality === 'fhd') longOut = 1920;
  else if (quality === 'hd') longOut = 1280;
  else longOut = cropLong >= 1440 ? 1920 : cropLong >= 640 ? 1280 : 0;
  let outW, outH;
  if (longOut) {
    const q = longOut === 1920 ? QUALITY.fhd : QUALITY.hd;
    outW = portrait ? q.short : q.long; outH = portrait ? q.long : q.short;
  } else {
    // small source: exact 9:16 (or 16:9) at native crop size, even dimensions
    let k = Math.floor(Math.min(cw / aw, ch / ah));
    if (k % 2) k -= 1;
    outW = aw * Math.max(2, k); outH = ah * Math.max(2, k);
  }

  let mode, reason = '';
  // Direct recording of the camera track: best quality and least CPU. Only when the camera
  // already delivers an exact 9:16 (or 16:9) frame and no mirroring of the file is required.
  if (exact && !mirrorExport && (quality === 'auto' || Math.abs((portrait ? srcH : srcW) - longOut) < 2)) {
    mode = 'direct'; outW = srcW; outH = srcH;
  } else if (canvasCapture) {
    mode = 'canvas';
  } else {
    mode = 'direct'; outW = srcW; outH = srcH;
    reason = cropNeeded ? 'Pelayar ini tidak menyokong pemprosesan video (canvas.captureStream), jadi fail akan mengikut dimensi asal kamera dan tidak dapat dipotong ke ' + (portrait ? '9:16' : '16:9') + '.' : '';
    if (mirrorExport) reason += (reason ? ' ' : '') + 'Mirror saved video tidak disokong pada pelayar ini.';
  }
  const fovPct = Math.round((cw * ch) / (srcW * srcH) * 100);
  const upscaled = mode === 'canvas' && (portrait ? outH > ch * 1.02 : outW > cw * 1.02);
  return {
    mode, crop: mode === 'canvas' ? crop : { sx: 0, sy: 0, sw: srcW, sh: srcH },
    cropNeeded: mode === 'canvas' ? cropNeeded : false, wantedCrop: cropNeeded,
    outW, outH, srcW, srcH, fovPct, upscaled, aspectOk: mode === 'canvas' || exact || !cropNeeded, reason,
    mirror: mode === 'canvas' && mirrorExport,
  };
}

/**
 * Draws the camera video into a canvas with the planned crop/mirror and exposes a
 * MediaStream from it. The same crop is applied by CSS object-fit: cover to the preview.
 */
export class Compositor {
  constructor(video, plan, fps) {
    this.video = video; this.plan = plan; this.fps = fps;
    this.canvas = document.createElement('canvas');
    this.canvas.width = plan.outW; this.canvas.height = plan.outH;
    this.canvas.className = 'compositor-canvas';
    document.body.appendChild(this.canvas); // some WebKit builds only capture attached canvases
    this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.ctx.imageSmoothingQuality = 'high';
    this.running = false;
    this.draw = this.draw.bind(this);
  }
  start() {
    this.running = true;
    this.drawFrame();
    this.stream = this.canvas.captureStream(this.fps);
    this.draw();
    return this.stream;
  }
  drawFrame() {
    const v = this.video, p = this.plan, c = this.ctx;
    if (v.readyState < 2 || !v.videoWidth) return;
    // Source can change size mid-recording (e.g. device rotation): keep a centred cover crop.
    if (v.videoWidth !== p.srcW || v.videoHeight !== p.srcH) {
      p.srcW = v.videoWidth; p.srcH = v.videoHeight;
      p.crop = coverCrop(p.srcW, p.srcH, p.outW, p.outH);
    }
    c.setTransform(p.mirror ? -1 : 1, 0, 0, 1, p.mirror ? p.outW : 0, 0);
    c.drawImage(v, p.crop.sx, p.crop.sy, p.crop.sw, p.crop.sh, 0, 0, p.outW, p.outH);
    this.frames = (this.frames || 0) + 1;
  }
  draw() {
    if (!this.running) return;
    this.drawFrame();
    // Draw once per decoded camera frame when supported, otherwise once per display frame.
    if (this.video.requestVideoFrameCallback) this.vfc = this.video.requestVideoFrameCallback(this.draw);
    else this.raf = requestAnimationFrame(this.draw);
  }
  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    if (this.vfc && this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.vfc);
    this.stream?.getVideoTracks().forEach((t) => t.stop());
    this.canvas.remove();
  }
}

/**
 * Wraps MediaRecorder: chunked recording (1 s timeslice) so partial footage survives
 * interruptions, pause/resume, accurate elapsed time.
 */
export class Recording {
  constructor({ videoStream, audioTracks, mime, bitrate, onChunk, onStop, onError }) {
    const tracks = [...videoStream.getVideoTracks(), ...audioTracks];
    this.stream = new MediaStream(tracks);
    const opts = {};
    if (mime) opts.mimeType = mime;
    if (bitrate) opts.videoBitsPerSecond = bitrate;
    if (audioTracks.length) opts.audioBitsPerSecond = 128000;
    // Regular keyframes => each 1 s chunk is a self-contained fragment, so partial recordings
    // can be recovered after an interruption. Ignored by browsers that don't support it.
    opts.videoKeyFrameIntervalDuration = 1000;
    try { this.mr = new MediaRecorder(this.stream, opts); }
    catch (e) {
      try { this.mr = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined); }
      catch { this.mr = new MediaRecorder(this.stream); }
    }
    this.mime = this.mr.mimeType || mime || 'video/mp4';
    this.chunks = []; this.seq = 0; this.bytes = 0;
    this.elapsedBefore = 0; this.startedAt = 0; this.paused = false;
    this.stopReason = null;
    this.mr.ondataavailable = (e) => {
      if (e.data && e.data.size) {
        this.chunks.push(e.data); this.bytes += e.data.size;
        onChunk?.(e.data, this.seq++);
      }
    };
    this.mr.onerror = (e) => { this.error = e.error || e; onError?.(this.error); };
    this.done = new Promise((res) => {
      this.mr.onstop = () => {
        const blob = new Blob(this.chunks, { type: this.mime.split(';')[0] || 'video/mp4' });
        const result = { blob, mime: this.mime, duration: this.elapsed, bytes: blob.size, reason: this.stopReason };
        onStop?.(result);
        res(result);
      };
    });
  }
  get elapsed() { return this.elapsedBefore + (this.startedAt && !this.paused ? (performance.now() - this.startedAt) / 1000 : 0); }
  get state() { return this.mr.state; }
  start() { this.mr.start(1000); this.startedAt = performance.now(); }
  pause() {
    if (this.mr.state !== 'recording' || typeof this.mr.pause !== 'function') return false;
    this.mr.pause(); this.elapsedBefore = this.elapsed; this.paused = true; return true;
  }
  resume() {
    if (this.mr.state !== 'paused') return false;
    this.mr.resume(); this.startedAt = performance.now(); this.paused = false; return true;
  }
  stop(reason = null) {
    if (this.mr.state === 'inactive') return this.done;
    this.elapsedBefore = this.elapsed; this.startedAt = 0; this.stopReason = reason;
    try { this.mr.requestData?.(); } catch { /* ignore */ }
    try { this.mr.stop(); } catch { /* ignore */ }
    return this.done;
  }
}
