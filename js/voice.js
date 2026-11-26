// Voice Following using the browser's Web Speech API (no API keys, no backend).
// NOTE: depending on the browser, speech audio may be processed by the browser vendor's
// online service (Google for Chrome, Apple for Safari). Consent is required before use.
import { tokenizeSpeech } from './text.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = () => !!SR;

const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'bad-grammar']);

export class VoiceFollower {
  constructor({ lang = 'en-US', onWords, onState, onFail }) {
    this.lang = lang; this.onWords = onWords; this.onState = onState; this.onFail = onFail;
    this.active = false; this.rec = null; this.failures = []; this.lastHeard = 0;
  }

  start() {
    if (!SR) { this.onFail?.('unsupported', 'Pelayar ini tidak menyokong pengecaman suara (Web Speech API).'); return false; }
    this.active = true;
    this.spawn();
    return true;
  }

  spawn() {
    if (!this.active) return;
    let rec;
    try {
      rec = new SR();
      rec.lang = this.lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
    } catch (e) { this.fail('error', 'Tidak dapat memulakan pengecaman suara.'); return; }
    this.rec = rec;
    rec.onstart = () => this.onState?.('listening');
    rec.onresult = (ev) => {
      let text = '';
      // Use the most recent results only (latest final + current interim)
      const from = Math.max(0, ev.results.length - 2);
      for (let i = from; i < ev.results.length; i++) text += ' ' + ev.results[i][0].transcript;
      const words = tokenizeSpeech(text);
      if (words.length) { this.lastHeard = performance.now(); this.onWords?.(words); }
    };
    rec.onerror = (ev) => {
      const err = ev.error || 'error';
      if (err === 'no-speech' || err === 'aborted') return; // normal; onend restarts
      if (FATAL.has(err)) {
        const msg = err === 'language-not-supported'
          ? 'Bahasa ini tidak disokong oleh pengecaman suara pelayar.'
          : err === 'audio-capture' ? 'Mikrofon tidak dapat digunakan untuk pengecaman suara (mungkin sedang digunakan oleh rakaman).'
          : 'Pengecaman suara tidak dibenarkan oleh pelayar atau peranti.';
        this.fail(err, msg); return;
      }
      this.noteFailure(err);
    };
    rec.onend = () => {
      if (!this.active || this.rec !== rec) return;
      this.onState?.('restarting');
      setTimeout(() => { if (this.active && this.rec === rec) this.spawn(); }, 250);
    };
    try { rec.start(); } catch (e) { this.noteFailure('start'); }
  }

  noteFailure(err) {
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < 15000);
    this.failures.push(now);
    if (this.failures.length >= 4) this.fail(err, err === 'network' ? 'Pengecaman suara memerlukan sambungan internet pada pelayar ini.' : 'Pengecaman suara tidak stabil.');
  }

  fail(code, message) {
    this.stop();
    this.onFail?.(code, message);
  }

  stop() {
    this.active = false;
    const r = this.rec; this.rec = null;
    if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch { /* ignore */ } }
    this.onState?.('stopped');
  }
}
