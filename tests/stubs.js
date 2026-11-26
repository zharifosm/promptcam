// Browser-side stubs injected by the E2E tests (page.addInitScript).
// A deterministic camera: a horizontal hue gradient (x = 0 → hue 0°, x = width → hue 300°),
// so the crop and mirror of any frame can be measured from pixel colours.
// Configuration lives in localStorage.__testcam so it survives reloads.
module.exports = function installStubs() {
  const cfg = () => Object.assign({ w: 1280, h: 720, mode: 'ok', delay: 0 }, JSON.parse(localStorage.getItem('__testcam') || '{}'));
  window.__testTracks = [];
  window.__gumCalls = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function makeVideo(w, h) {
    const bg = document.createElement('canvas'); bg.width = w; bg.height = h;
    const bx = bg.getContext('2d');
    for (let i = 0; i < w; i += 2) { bx.fillStyle = `hsl(${(i / w) * 300}, 100%, 50%)`; bx.fillRect(i, 0, 2, h); }
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    const draw = () => { x.drawImage(bg, 0, 0); x.fillStyle = '#fff'; x.fillRect((performance.now() / 8) % w, h - 24, 12, 12); };
    draw();
    const iv = setInterval(draw, 33);
    const s = c.captureStream(30);
    const tr = s.getVideoTracks()[0];
    const gs = tr.getSettings.bind(tr);
    tr.getSettings = () => ({ ...gs(), width: w, height: h, frameRate: 30, facingMode: 'user', deviceId: 'stubcam' });
    tr.getCapabilities = () => ({ frameRate: { min: 1, max: 30 }, width: { max: w }, height: { max: h } });
    Object.defineProperty(tr, 'label', { value: 'Stub Camera' });
    tr.addEventListener('ended', () => clearInterval(iv));
    const stop = tr.stop.bind(tr); tr.stop = () => { clearInterval(iv); stop(); };
    return tr;
  }
  function makeAudio() {
    const ac = new AudioContext();
    const o = ac.createOscillator(); o.frequency.value = 440;
    const g = ac.createGain(); g.gain.value = 0.3;
    const d = ac.createMediaStreamDestination();
    o.connect(g); g.connect(d); o.start();
    return d.stream.getAudioTracks()[0];
  }
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.__gumCalls++;
      const k = cfg();
      if (k.mode === 'deny') { await sleep(50); throw new DOMException('Permission denied', 'NotAllowedError'); }
      if (k.mode === 'hang') return new Promise(() => {});
      if (k.delay) await sleep(k.delay);
      const s = new MediaStream();
      if (c.video) s.addTrack(makeVideo(k.w, k.h));
      if (c.audio) s.addTrack(makeAudio());
      window.__testTracks.push(...s.getTracks());
      return s;
    };
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'videoinput', deviceId: 'stubcam', label: 'Stub Camera', groupId: 'a' },
      { kind: 'audioinput', deviceId: 'stubmic', label: 'Stub Mic', groupId: 'b' },
    ];
  }

  // Fake Web Speech API, driven by window.__say(text) / window.__srError(code)
  class FakeSR {
    constructor() { window.__sr = this; this.lang = ''; }
    start() { window.__srStarts = (window.__srStarts || 0) + 1; setTimeout(() => this.onstart && this.onstart(), 5); }
    stop() { setTimeout(() => this.onend && this.onend(), 5); }
    abort() { this.aborted = true; }
  }
  window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR;
  window.__heard = '';
  window.__say = (text) => {
    window.__heard += ' ' + text;
    const res = [[{ transcript: window.__heard.trim() }]];
    window.__sr && window.__sr.onresult && window.__sr.onresult({ results: res });
  };
  window.__srError = (error) => window.__sr && window.__sr.onerror && window.__sr.onerror({ error });
};
