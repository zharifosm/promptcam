// Camera / microphone acquisition with concurrency control, timeouts and fallbacks.
import { isTouchMobile, isIOS } from './util.js';

export const QUALITY = {
  hd: { long: 1280, short: 720, label: 'HD' },
  fhd: { long: 1920, short: 1080, label: 'Full HD' },
};

export function mediaSupport() {
  return {
    getUserMedia: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    secure: window.isSecureContext,
  };
}

export function stopStream(stream) {
  if (!stream) return;
  for (const t of stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
}

function describeError(err, kind) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError')
    return { code: 'denied', message: `Akses ${kind} ditolak. Benarkan akses dalam tetapan pelayar (Safari: aA › Website Settings › Camera/Microphone), kemudian tekan Cuba semula.` };
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError')
    return { code: 'notfound', message: `Tiada ${kind} yang sesuai ditemui pada peranti ini.` };
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError')
    return { code: 'busy', message: `${kind[0].toUpperCase() + kind.slice(1)} sedang digunakan oleh aplikasi lain atau tidak boleh dibuka. Tutup aplikasi lain dan cuba semula.` };
  return { code: 'error', message: `Tidak dapat membuka ${kind}: ${err && err.message ? err.message : name || 'ralat tidak diketahui'}` };
}

/**
 * Manages one live stream. Every open() is an "attempt"; results from older attempts
 * (or arriving after close()) are stopped immediately so the camera is never leaked.
 */
export class CameraManager {
  constructor({ onState } = {}) {
    this.attempt = 0;
    this.stream = null;
    this.state = 'idle'; // idle | requesting | slow | active | partial | error | closed
    this.error = null;
    this.onState = onState;
    this.closed = false;
    this.slowTimer = null;
    this.hasVideo = false; this.hasAudio = false;
  }

  emit(state, extra = {}) { this.state = state; this.onState?.(state, extra); }

  buildVideo({ facing, deviceId, quality, fps }, relaxed = false) {
    const q = QUALITY[quality === 'hd' ? 'hd' : 'fhd'];
    const v = {};
    if (deviceId) v.deviceId = { exact: deviceId };
    else v.facingMode = { ideal: facing || 'user' };
    if (!relaxed) {
      // Ask in sensor (landscape) terms; mobile browsers rotate to the device orientation.
      v.width = { ideal: q.long };
      v.height = { ideal: q.short };
      v.frameRate = { ideal: fps || 30 };
    }
    return v;
  }

  buildAudio({ audioDeviceId }) {
    const a = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (audioDeviceId) a.deviceId = { exact: audioDeviceId };
    return a;
  }

  async open(opts) {
    const id = ++this.attempt;
    this.closed = false;
    this.release();
    if (!navigator.mediaDevices?.getUserMedia) {
      this.error = { code: 'unsupported', message: window.isSecureContext ? 'Pelayar ini tidak menyokong akses kamera (getUserMedia).' : 'Kamera hanya boleh digunakan melalui HTTPS.' };
      this.emit('error', this.error);
      return null;
    }
    this.emit('requesting');
    clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => { if (id === this.attempt && this.state === 'requesting') this.emit('slow'); }, opts.slowAfter ?? 8000);

    const gum = (c) => navigator.mediaDevices.getUserMedia(c);
    const live = () => id === this.attempt && !this.closed;
    let stream = null, videoErr = null, audioErr = null;
    const wantAudio = opts.wantAudio !== false;

    try {
      stream = await gum({ video: this.buildVideo(opts), audio: wantAudio ? this.buildAudio(opts) : false });
    } catch (e) {
      if (!live()) return null;
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        videoErr = e;
      } else {
        // Retry piece by piece so one failing device doesn't block the other.
        try { stream = await gum({ video: this.buildVideo(opts, name === 'OverconstrainedError') }); }
        catch (e2) {
          if (!live()) return null;
          videoErr = e2;
          if (opts.deviceId && (e2.name === 'OverconstrainedError' || e2.name === 'NotFoundError')) {
            try { stream = await gum({ video: this.buildVideo({ ...opts, deviceId: '' }, true) }); videoErr = null; } catch (e3) { videoErr = e3; }
          }
        }
        if (!live()) { stopStream(stream); return null; }
        if (wantAudio) {
          try {
            const a = await gum({ audio: opts.audioDeviceId ? this.buildAudio(opts) : true });
            if (!live()) { stopStream(a); stopStream(stream); return null; }
            if (stream) a.getAudioTracks().forEach((t) => stream.addTrack(t)); else stream = a;
          } catch (e4) { audioErr = e4; }
        }
      }
    }
    clearTimeout(this.slowTimer);
    if (!live()) { stopStream(stream); return null; }

    if (!stream) {
      this.error = describeError(videoErr || audioErr, 'kamera dan mikrofon');
      this.emit('error', this.error);
      return null;
    }
    this.stream = stream;
    this.hasVideo = stream.getVideoTracks().length > 0;
    this.hasAudio = stream.getAudioTracks().length > 0;
    const vt = stream.getVideoTracks()[0];
    // iOS already delivers frames in the device orientation at native field of view, and
    // applyConstraints on a live iOS camera track can freeze the preview — so skip it there.
    if (vt && !isIOS) {
      await this.preferNativeFov(vt);
      if (opts.orientation === 'portrait') await this.preferPortrait(vt, opts);
    }
    if (!live()) { stopStream(stream); this.stream = null; return null; }
    const partial = [];
    if (!this.hasVideo) partial.push(describeError(videoErr, 'kamera').message);
    if (wantAudio && !this.hasAudio) partial.push(describeError(audioErr, 'mikrofon').message);
    this.error = partial.length ? { code: 'partial', message: partial.join(' ') } : null;
    this.emit(partial.length ? 'partial' : 'active', { stream, warning: this.error });
    return stream;
  }

  /** Avoid digital zoom: reset to the minimum zoom the camera exposes. */
  async preferNativeFov(track) {
    try {
      const caps = track.getCapabilities?.();
      const s = track.getSettings();
      if (caps && caps.zoom && s.zoom != null && s.zoom > caps.zoom.min) await track.applyConstraints({ advanced: [{ zoom: caps.zoom.min }] });
    } catch { /* not supported */ }
  }

  /** On phones, if the browser gave a landscape frame while we want portrait, ask for a portrait mode. */
  async preferPortrait(track, opts) {
    const s = track.getSettings();
    if (!s.width || !s.height || s.height >= s.width || !isTouchMobile()) return;
    const q = QUALITY[opts.quality === 'hd' ? 'hd' : 'fhd'];
    try {
      await track.applyConstraints({ width: { ideal: q.short }, height: { ideal: q.long }, frameRate: { ideal: opts.fps || 30 } });
      const s2 = track.getSettings();
      if (!(s2.height > s2.width)) await track.applyConstraints({ width: { ideal: q.long }, height: { ideal: q.short }, frameRate: { ideal: opts.fps || 30 } });
    } catch { /* keep original */ }
  }

  info() {
    const vt = this.stream?.getVideoTracks()[0];
    const at = this.stream?.getAudioTracks()[0];
    const s = vt ? vt.getSettings() : {};
    let caps = {};
    try { caps = vt?.getCapabilities?.() || {}; } catch { /* ignore */ }
    return {
      width: s.width, height: s.height, frameRate: s.frameRate, facingMode: s.facingMode, deviceId: s.deviceId,
      maxFrameRate: caps.frameRate?.max, videoLabel: vt?.label || '', audioLabel: at?.label || '', audioDeviceId: at?.getSettings().deviceId,
    };
  }

  async listDevices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return {
        video: all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Kamera ${i + 1}` })),
        audio: all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Mikrofon ${i + 1}` })),
      };
    } catch { return { video: [], audio: [] }; }
  }

  release() { stopStream(this.stream); this.stream = null; this.hasVideo = this.hasAudio = false; }

  close() {
    this.attempt++;
    this.closed = true;
    clearTimeout(this.slowTimer);
    this.release();
    this.emit('closed');
  }
}
