// PromptCam end-to-end tests (Chromium via Playwright, ffprobe/ffmpeg for file checks).
//   node tests/e2e.js            (all)      node tests/e2e.js voice scroll   (filter by name)
// Requires: playwright (with Chromium), ffmpeg + ffprobe on PATH.
const { chromium, devices } = require('playwright');
const { spawn, execFileSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const installStubs = require('./stubs.js');

const PORT = 8411, RPORT = 8412;
const BASE = `http://localhost:${PORT}/`;
const RBASE = `http://localhost:${RPORT}/`;
const OUT = process.env.OUT_DIR || path.join(os.tmpdir(), 'promptcam-e2e');
fs.mkdirSync(OUT, { recursive: true });
const filters = process.argv.slice(2);
const results = [];

// ---------- helpers ----------
function assert(c, msg) { if (!c) throw new Error(msg); }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, extra = []) {
  const p = spawn('node', [path.join(__dirname, 'server.js'), String(port), '--test', ...extra], { stdio: 'ignore' });
  return sleep(500).then(() => p);
}

async function test(name, fn) {
  if (filters.length && !filters.some((f) => name.toLowerCase().includes(f.toLowerCase()))) return;
  const t0 = Date.now();
  process.stdout.write(`• ${name} … `);
  try {
    const info = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, info });
    console.log(`PASS (${((Date.now() - t0) / 1000).toFixed(1)}s)${info ? ' ' + JSON.stringify(info) : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: e.message });
    console.log(`FAIL\n    ${e.message.split('\n').join('\n    ')}`);
  }
}

async function newPage(browser, { cam = {}, iphone = true, prefs = {}, base = BASE, errors = [] } = {}) {
  const ctx = await browser.newContext({
    ...(iphone ? devices['iPhone 11'] : { viewport: { width: 1280, height: 800 } }),
    permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'], acceptDownloads: true,
  });
  await ctx.addInitScript(installStubs);
  await ctx.addInitScript(([c, p]) => {
    if (!localStorage.getItem('__testcam')) localStorage.setItem('__testcam', JSON.stringify(c));
    if (!localStorage.getItem('__prefsApplied')) {
      localStorage.setItem('promptcam.settings', JSON.stringify(p));
      localStorage.setItem('__prefsApplied', '1');
    }
  }, [cam, prefs]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(base);
  await page.waitForSelector('#view .topbar, #view .studio');
  return { ctx, page };
}

const setCam = (page, cfg) => page.evaluate((c) => localStorage.setItem('__testcam', JSON.stringify(c)), cfg);
const studio = (page, expr) => page.evaluate(expr);

async function openStudio(page, hash = '#/studio', waitActive = true) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForSelector('.studio');
  if (waitActive) await page.waitForFunction(() => window.__promptcam.studio?.cam.state === 'active' && window.__promptcam.studio.plan, null, { timeout: 15000 });
}

async function recordFor(page, secs, { pauseAt = null } = {}) {
  await page.click('#btn-rec');
  await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording', null, { timeout: 20000 });
  if (pauseAt != null) {
    await sleep(pauseAt * 1000);
    await page.click('#btn-pause');
    await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'paused');
    const t1 = await page.textContent('#rec-timer');
    await sleep(1200);
    const t2 = await page.textContent('#rec-timer');
    assert(t1 === t2, `timer moved while paused (${t1} → ${t2})`);
    await page.click('#btn-pause');
    await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording');
  }
  await sleep(secs * 1000);
  await page.click('#btn-rec');
  await page.waitForSelector('#preview:not([hidden]) video', { timeout: 20000 });
}

async function download(page, name) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="download"]')]);
  const sug = dl.suggestedFilename();
  const file = path.join(OUT, name + path.extname(sug));
  await dl.saveAs(file);
  return { file, suggested: sug };
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).toString());
}
function videoInfo(file) {
  const j = probe(file);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  // WebM from MediaRecorder has no duration header: count by decoding.
  let duration = parseFloat(j.format.duration);
  if (!duration || isNaN(duration)) {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-', '-progress', 'pipe:1']);
    const m = [...r.stdout.toString().matchAll(/out_time_ms=(\d+)/g)].pop();
    duration = m ? Number(m[1]) / 1e6 : 0;
  }
  return { width: v.width, height: v.height, vcodec: v.codec_name, acodec: a && a.codec_name, hasAudio: !!a, duration: +duration.toFixed(2), format: j.format.format_name };
}
function frame(file, ss = null) {
  const v = probe(file).streams.find((s) => s.codec_type === 'video');
  const args = ['-v', 'error'];
  if (ss != null) args.push('-ss', String(ss));
  args.push('-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  return { w: v.width, h: v.height, buf: execFileSync('ffmpeg', args, { maxBuffer: 1e9 }) };
}
function hueAt(f, fx, fy) {
  const cx = Math.round(fx * (f.w - 1)), cy = Math.round(fy * (f.h - 1));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
    if (x < 0 || y < 0 || x >= f.w || y >= f.h) continue;
    const i = (y * f.w + x) * 3; r += f.buf[i]; g += f.buf[i + 1]; b += f.buf[i + 2]; n++;
  }
  r /= n * 255; g /= n * 255; b /= n * 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return Math.round(h);
}
function countMagenta(f) {
  let n = 0;
  for (let i = 0; i < f.buf.length; i += 3) if (f.buf[i] > 200 && f.buf[i + 1] < 70 && f.buf[i + 2] > 200) n++;
  return n;
}
function meanVolume(file) {
  const r = spawnSync('ffmpeg', ['-v', 'info', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
  const m = r.stderr.toString().match(/mean_volume:\s*(-?[\d.]+) dB/);
  return m ? parseFloat(m[1]) : -Infinity;
}
async function shotFrame(page, name, sel = '#frame') {
  const file = path.join(OUT, name + '.png');
  await page.locator(sel).screenshot({ path: file });
  return frame(file);
}
async function clickDialog(page, label) {
  await page.waitForSelector(`.modal button:has-text("${label}")`);
  await page.click(`.modal button:has-text("${label}")`);
}

// Expected hues for a 1280×720 gradient source centre-cropped to 9:16 (405 px wide)
const SRC_W = 1280, CROP_W = 720 * 9 / 16;
const hueOfSrcX = (x) => (x / SRC_W) * 300;
const EXP_LEFT = hueOfSrcX((SRC_W - CROP_W) / 2 + 0.03 * CROP_W);
const EXP_RIGHT = hueOfSrcX((SRC_W - CROP_W) / 2 + 0.97 * CROP_W);

(async () => {
  const servers = [await startServer(PORT), await startServer(RPORT, ['--redirect-index'])];
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const fakeBrowser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const recPrefs = { countdown: 3, mirrorPreview: false, mirrorExport: false, mirrorScript: false, textColor: '#ff00ff', bgOpacity: 0, fontSize: 44, quality: 'auto', orientation: 'portrait', scrollCountdown: 0 };

  try {
    // ======================= Library & editor =======================
    await test('Editor: create, autosave, reopen, undo/redo, paste, select all, counts', async () => {
      const { ctx, page } = await newPage(browser);
      await page.click('#new-script');
      await page.waitForSelector('#text');
      await page.fill('#title', 'Ujian Autosave');
      await page.click('#text');
      await page.keyboard.type('Satu dua tiga empat lima. Zebrafish unik di sini.');
      await page.waitForFunction(() => /Disimpan/.test(document.querySelector('#status').textContent), null, { timeout: 5000 });
      const wc = await page.textContent('#wc');
      assert(/^9 perkataan/.test(wc), 'word count: ' + wc);
      assert(/bercakap/.test(await page.textContent('#dur')), 'duration estimate missing');
      // undo / redo
      await sleep(800);
      await page.keyboard.type(' Tambahan');
      await sleep(800);
      await page.click('#undo');
      let v = await page.inputValue('#text');
      assert(!v.includes('Tambahan'), 'undo failed: ' + v);
      await page.click('#redo');
      v = await page.inputValue('#text');
      assert(v.endsWith(' Tambahan'), 'redo failed: ' + v);
      // paste button
      await page.evaluate(() => navigator.clipboard.writeText(' DariPapanKlip'));
      await page.evaluate(() => { const t = document.querySelector('#text'); t.setSelectionRange(t.value.length, t.value.length); });
      await page.click('#paste');
      await page.waitForFunction(() => document.querySelector('#text').value.endsWith('DariPapanKlip'));
      // select all
      await page.click('#selall');
      const sel = await page.evaluate(() => { const t = document.querySelector('#text'); return [t.selectionStart, t.selectionEnd, t.value.length]; });
      assert(sel[0] === 0 && sel[1] === sel[2], 'select all: ' + sel);
      await page.waitForFunction(() => /Disimpan/.test(document.querySelector('#status').textContent), null, { timeout: 5000 });
      // reopen app (full reload) and check persistence
      const url = page.url();
      await page.reload();
      await page.waitForSelector('#text');
      assert(page.url() === url, 'url changed');
      assert((await page.inputValue('#title')) === 'Ujian Autosave', 'title not persisted');
      assert((await page.inputValue('#text')).includes('Zebrafish unik di sini. Tambahan DariPapanKlip'), 'text not persisted');
      // switching screens saves immediately (no debounce wait)
      await page.fill('#title', 'Ujian Autosave 2');
      await page.click('a[href="#/library"]');
      await page.waitForSelector('.view-library .item');
      await page.reload();
      await page.waitForSelector('.view-library .item');
      assert((await page.textContent('#list')).includes('Ujian Autosave 2'), 'title change lost on screen switch');
      await ctx.close();
    });

    await test('Library: search (title + full text), category filter, rename, duplicate, delete', async () => {
      const { ctx, page } = await newPage(browser);
      await page.evaluate(async () => {
        const s = await import('/js/store.js');
        await s.createScript({ title: 'Alpha video', text: 'Kandungan pertama tentang kucing.', category: 'YouTube' });
        await s.createScript({ title: 'Beta kelas', text: 'Isi kedua menyebut perkataan zirafah di tengah.', category: 'Kelas' });
      });
      await page.goto(BASE + '#/library');
      await page.waitForSelector('.view-library .item');
      const count = () => page.$$eval('#list .item', (l) => l.length);
      const total = await count();
      await page.fill('#q', 'zirafah');
      await page.waitForFunction(() => document.querySelectorAll('#list .item').length === 1);
      assert((await page.textContent('#list')).includes('Beta kelas'), 'full-text search');
      await page.fill('#q', 'ALPHA');
      await page.waitForFunction(() => document.querySelectorAll('#list .item').length === 1 && document.querySelector('#list').textContent.includes('Alpha'));
      await page.fill('#q', 'tiadaapaapa');
      await page.waitForSelector('#list .empty');
      await page.fill('#q', '');
      await page.waitForFunction((n) => document.querySelectorAll('#list .item').length === n, total);
      await page.click('.chip[data-cat="Kelas"]');
      assert((await count()) === 1, 'category filter');
      await page.click('.chip[data-cat=""]');
      // rename
      const alpha = page.locator('#list .item', { hasText: 'Alpha video' });
      await alpha.locator('[data-menu]').click();
      await clickDialog(page, 'Namakan semula');
      await page.fill('.modal-input', 'Alpha dinamakan semula');
      await clickDialog(page, 'Simpan');
      await page.waitForFunction(() => document.querySelector('#list').textContent.includes('Alpha dinamakan semula'));
      // duplicate
      await page.locator('#list .item', { hasText: 'Alpha dinamakan semula' }).locator('[data-menu]').click();
      await clickDialog(page, 'Duplikasi');
      await page.waitForFunction((n) => document.querySelectorAll('#list .item').length === n + 1, total);
      // delete the copy
      await page.locator('#list .item', { hasText: '(salinan)' }).locator('[data-menu]').click();
      await clickDialog(page, 'Padam');
      await clickDialog(page, 'Padam');
      await page.waitForFunction((n) => document.querySelectorAll('#list .item').length === n, total);
      await ctx.close();
    });

    await test('Long script (~200k words): autosave, reopen, search, virtualised studio scroll', async () => {
      const { ctx, page } = await newPage(browser, { prefs: { scrollCountdown: 0, speed: 30 } });
      const id = await page.evaluate(async () => (await (await import('/js/store.js')).createScript({ title: 'Panjang' })).id);
      await page.goto(BASE + '#/editor/' + id);
      await page.waitForSelector('#text');
      const t0 = Date.now();
      const len = await page.evaluate(() => {
        const words = ['teleprompter', 'membaca', 'skrip', 'kamera', 'video', 'cahaya', 'suara', 'lensa', 'rakaman', 'audio'];
        const paras = [];
        for (let p = 0; p < 4000; p++) { const w = []; for (let i = 0; i < 50; i++) w.push(words[(p * 7 + i * 3) % 10]); paras.push(w.join(' ') + '.'); }
        paras.push('PenandaAkhirSkrip selesai.');
        const t = document.querySelector('#text'); t.value = paras.join('\n\n'); t.dispatchEvent(new Event('input', { bubbles: true }));
        return t.value.length;
      });
      await page.waitForFunction(() => /^Disimpan/.test(document.querySelector('#status').textContent), null, { timeout: 15000 });
      const saveMs = Date.now() - t0;
      await page.waitForFunction(() => /200,002 perkataan/.test(document.querySelector('#wc').textContent), null, { timeout: 5000 });
      await page.reload();
      await page.waitForSelector('#text');
      assert((await page.inputValue('#text')).length === len, 'long text not restored');
      await page.goto(BASE + '#/library');
      await page.waitForSelector('#list .item');
      await page.fill('#q', 'PenandaAkhirSkrip');
      await page.waitForFunction(() => document.querySelectorAll('#list .item').length === 1, null, { timeout: 10000 });
      const t1 = Date.now();
      await openStudio(page, '#/studio/' + id);
      const studioMs = Date.now() - t1;
      const nodes = await page.$$eval('.pblock', (l) => l.length);
      assert(nodes < 80, 'too many DOM blocks: ' + nodes);
      // jump to the middle and auto-scroll; measure frame pacing
      const perf = await page.evaluate(async () => {
        const { prompter, engine } = window.__promptcam.studio;
        prompter.setPos(prompter.max / 2);
        engine.start(0);
        const times = []; let last = performance.now();
        await new Promise((res) => { const f = (t) => { times.push(t - last); last = t; if (times.length < 120) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
        engine.pause();
        times.sort((a, b) => a - b);
        return { p95: times[Math.floor(times.length * 0.95)], max: prompter.max, nodes: document.querySelectorAll('.pblock').length };
      });
      // end of script reachable
      const endWord = await page.evaluate(() => { const { prompter } = window.__promptcam.studio; prompter.setPos(prompter.max); return prompter.wordAtGuide() >= window.__promptcam.studio.model.norms.length - 3; });
      assert(endWord, 'end of script not reachable');
      assert(perf.p95 < 50, 'janky scroll p95=' + perf.p95);
      await ctx.close();
      return { chars: len, saveMs, studioOpenMs: studioMs, domBlocks: nodes, frameP95ms: +perf.p95.toFixed(1), heightPx: Math.round(perf.max) };
    });

    // ======================= Camera & permissions =======================
    await test('Camera: permission denied → clear message, practice mode scroll works, retry succeeds', async () => {
      const { ctx, page } = await newPage(browser, { cam: { mode: 'deny' }, prefs: { scrollCountdown: 0 } });
      await openStudio(page, '#/studio', false);
      await page.waitForSelector('#camstate:not([hidden]) .cam-err');
      const msg = await page.textContent('#camstate');
      assert(/ditolak/.test(msg), 'denied message: ' + msg);
      assert(await page.$eval('#btn-rec', (b) => b.disabled), 'record should be disabled');
      await page.click('[data-act="practice"]');
      await page.click('#btn-scroll');
      const p0 = await studio(page, () => window.__promptcam.studio.prompter.p);
      await sleep(800);
      const p1 = await studio(page, () => window.__promptcam.studio.prompter.p);
      assert(p1 > p0 + 5, 'practice scroll did not move');
      await page.click('#btn-scroll');
      await setCam(page, { mode: 'ok' });
      await page.click('[data-act="retry"]');
      await page.waitForFunction(() => window.__promptcam.studio.cam.state === 'active', null, { timeout: 5000 });
      assert(!(await page.$eval('#btn-rec', (b) => b.disabled)), 'record should be enabled after retry');
      await ctx.close();
    });

    await test('Camera: hung permission request → "still waiting" + retry; late stream from old attempt is stopped', async () => {
      const { ctx, page } = await newPage(browser, { cam: { mode: 'ok', delay: 11000 } });
      await openStudio(page, '#/studio', false);
      await page.waitForFunction(() => /Masih menunggu/.test(document.querySelector('#camstate').textContent), null, { timeout: 10000 });
      await setCam(page, { mode: 'ok', delay: 0 });
      await page.click('#camstate [data-act="retry"]');
      await page.waitForFunction(() => window.__promptcam.studio.cam.state === 'active', null, { timeout: 5000 });
      await sleep(3500); // the first (slow) request resolves now
      const r = await page.evaluate(() => ({
        calls: window.__gumCalls,
        live: window.__testTracks.filter((t) => t.readyState === 'live').length,
        total: window.__testTracks.length,
        state: window.__promptcam.studio.cam.state,
      }));
      assert(r.total === 4 && r.live === 2, 'expected old attempt tracks stopped: ' + JSON.stringify(r));
      assert(r.state === 'active', 'current stream should stay active');
      // closing the studio releases camera + mic
      await page.click('#btn-close');
      await page.waitForFunction(() => window.__testTracks.every((t) => t.readyState === 'ended'));
      await ctx.close();
      return r;
    });

    await test('Camera: autoplay blocked (iOS Low Power Mode) → "tap to start" button shows the preview', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 } });
      await page.evaluate(() => {
        const orig = HTMLMediaElement.prototype.play;
        window.__blockPlay = true;
        HTMLMediaElement.prototype.play = function () {
          if (window.__blockPlay && this.id === 'cam') { window.__blockPlay = false; return Promise.reject(new DOMException('blocked', 'NotAllowedError')); }
          return orig.call(this);
        };
      });
      await openStudio(page, '#/studio', false);
      await page.waitForSelector('[data-act="play"]', { timeout: 5000 });
      await page.click('[data-act="play"]');
      await page.waitForFunction(() => { const v = document.querySelector('#cam'); return !v.paused && v.videoWidth > 0; }, null, { timeout: 5000 });
      await page.waitForSelector('#camstate', { state: 'hidden', timeout: 3000 }); // overlay hides once preview plays
      await sleep(4200); // watchdog must not bring the overlay back once frames arrive
      assert(await page.isHidden('#camstate'), 'overlay came back');
      await ctx.close();
    });

    await test('Camera: stream that arrives after leaving the studio is released', async () => {
      const { ctx, page } = await newPage(browser, { cam: { mode: 'ok', delay: 2500 } });
      await openStudio(page, '#/studio', false);
      await sleep(400);
      await page.evaluate(() => { location.hash = '#/library'; });
      await sleep(3000);
      const r = await page.evaluate(() => ({ total: window.__testTracks.length, live: window.__testTracks.filter((t) => t.readyState === 'live').length }));
      assert(r.total === 2 && r.live === 0, 'late tracks not stopped: ' + JSON.stringify(r));
      await ctx.close();
      return r;
    });

    await test('Camera: changing text, scroll speed, theme and mirrors does NOT reopen the camera; flip camera does', async () => {
      const { ctx, page } = await newPage(browser);
      await openStudio(page);
      const before = await page.evaluate(() => window.__gumCalls);
      await page.click('#btn-faster');
      await page.evaluate(async () => {
        const { setSettings } = await import('/js/settings.js');
        setSettings({ fontSize: 50, lineHeight: 1.6, boxTop: 10, guidePos: 40, textColor: '#00ff00', bgOpacity: 0.2, theme: 'dark', mirrorPreview: true, mirrorScript: true, align: 'center' });
      });
      await page.click('#btn-text'); await page.click('#btn-text');
      await sleep(800);
      const mid = await page.evaluate(() => window.__gumCalls);
      assert(mid === before, `camera reopened (${before} → ${mid})`);
      await page.click('#btn-flip');
      await page.waitForFunction((b) => window.__gumCalls > b && window.__promptcam.studio.cam.state === 'active', before, { timeout: 5000 });
      await ctx.close();
      return { gumCallsBefore: before, afterTextChanges: mid };
    });

    // ======================= Recording & framing =======================
    await test('Record portrait from LANDSCAPE source: preview == export framing, 720×1280 file, audio, no prompter text in video', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1280, h: 720 }, prefs: recPrefs });
      await openStudio(page);
      const plan = await studio(page, () => window.__promptcam.studio.plan);
      assert(plan.mode === 'canvas' && plan.outW === 720 && plan.outH === 1280 && plan.cropNeeded, 'plan: ' + JSON.stringify(plan));
      const chip = await page.textContent('#info');
      assert(/1280×720.*720×1280/.test(chip), 'info chip: ' + chip);
      assert(await page.isVisible('#framing-note'), 'crop note should be visible');
      // frame box must be 9:16 on screen
      const box = await page.locator('#frame').boundingBox();
      assert(near(box.width / box.height, 9 / 16, 0.01), 'preview frame not 9:16: ' + JSON.stringify(box));
      // preview colours (text hidden for clean sampling)
      await page.click('#btn-text');
      const pv = await shotFrame(page, 'preview-landscape-src');
      await page.click('#btn-text');
      const stageShot = await shotFrame(page, 'stage-with-text', '.studio');
      const magentaOnScreen = countMagenta(stageShot);
      assert(magentaOnScreen > 300, 'prompter text should be visible on screen (magenta px=' + magentaOnScreen + ')');
      // record with countdown + pause/resume
      await page.click('#btn-rec');
      await page.waitForFunction(() => !document.querySelector('#countdown').hidden && document.querySelector('#countdown').textContent === '3');
      await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording', null, { timeout: 6000 });
      await sleep(1500);
      await page.click('#btn-pause');
      await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'paused');
      const t1 = await page.textContent('#rec-timer'); await sleep(1200); const t2 = await page.textContent('#rec-timer');
      assert(t1 === t2, 'timer moved while paused');
      await page.click('#btn-pause');
      await sleep(2000);
      const scrolled = await studio(page, () => window.__promptcam.studio.prompter.p);
      assert(scrolled > 10, 'scroll should start with recording');
      await page.click('#btn-rec');
      await page.waitForSelector('#preview:not([hidden]) video');
      await page.waitForFunction(() => document.querySelector('#preview video').videoWidth > 0, null, { timeout: 10000 });
      const pvDims = await page.evaluate(() => { const v = document.querySelector('#preview video'); return [v.videoWidth, v.videoHeight]; });
      const { file, suggested } = await download(page, 'landscape-src');
      const info = videoInfo(file);
      assert(info.width === 720 && info.height === 1280, 'file dims ' + info.width + 'x' + info.height);
      assert(info.hasAudio, 'no audio stream');
      const vol = meanVolume(file);
      assert(vol > -45, 'audio too quiet / silent: ' + vol);
      assert(info.duration >= 2.5 && info.duration < 6, 'duration ' + info.duration);
      const fr = frame(file, 1);
      const ex = { l: hueAt(fr, 0.03, 0.5), r: hueAt(fr, 0.97, 0.5) };
      const pr = { l: hueAt(pv, 0.03, 0.55), r: hueAt(pv, 0.97, 0.55) };
      assert(near(ex.l, EXP_LEFT, 8) && near(ex.r, EXP_RIGHT, 8), `export framing ${JSON.stringify(ex)} expected ~${EXP_LEFT.toFixed(0)}/${EXP_RIGHT.toFixed(0)}`);
      assert(near(pr.l, ex.l, 8) && near(pr.r, ex.r, 8), `preview ${JSON.stringify(pr)} != export ${JSON.stringify(ex)}`);
      const magentaInFile = countMagenta(fr);
      assert(magentaInFile === 0, 'prompter text leaked into video: ' + magentaInFile);
      assert(/^PromptCam-\d{8}-\d{6}\.(mp4|webm)$/.test(suggested), 'filename ' + suggested);
      await ctx.close();
      return { file: info, previewVideoDims: pvDims, hues: { preview: pr, export: ex }, magentaOnScreen, magentaInFile, meanVolumeDb: vol, filename: suggested };
    });

    await test('Mirrors are independent: preview-only / script-only / export-only', async () => {
      // A) mirror preview + mirror script ON, export OFF
      let { ctx, page } = await newPage(browser, { cam: { w: 1280, h: 720 }, prefs: { ...recPrefs, mirrorPreview: true, mirrorScript: true, mirrorExport: false } });
      await openStudio(page);
      let cls = await page.evaluate(() => ({ video: document.querySelector('#cam').classList.contains('mirrored'), script: document.querySelector('#pvp').classList.contains('mirrored'), exp: window.__promptcam.studio.plan.mirror }));
      assert(cls.video && cls.script && !cls.exp, 'A classes ' + JSON.stringify(cls));
      await page.click('#btn-text');
      const pvA = await shotFrame(page, 'preview-mirrored');
      await page.click('#btn-text');
      await recordFor(page, 2);
      let f = frame((await download(page, 'mirror-A')).file, 1);
      const A = { preview: [hueAt(pvA, 0.03, 0.55), hueAt(pvA, 0.97, 0.55)], file: [hueAt(f, 0.03, 0.5), hueAt(f, 0.97, 0.5)] };
      assert(near(A.preview[0], EXP_RIGHT, 8) && near(A.preview[1], EXP_LEFT, 8), 'preview should be mirrored ' + JSON.stringify(A));
      assert(near(A.file[0], EXP_LEFT, 8) && near(A.file[1], EXP_RIGHT, 8), 'file should NOT be mirrored ' + JSON.stringify(A));
      await ctx.close();
      // B) export mirror ON only
      ({ ctx, page } = await newPage(browser, { cam: { w: 1280, h: 720 }, prefs: { ...recPrefs, mirrorPreview: false, mirrorScript: false, mirrorExport: true } }));
      await openStudio(page);
      cls = await page.evaluate(() => ({ video: document.querySelector('#cam').classList.contains('mirrored'), script: document.querySelector('#pvp').classList.contains('mirrored'), exp: window.__promptcam.studio.plan.mirror }));
      assert(!cls.video && !cls.script && cls.exp, 'B classes ' + JSON.stringify(cls));
      await recordFor(page, 2);
      const fileB = (await download(page, 'mirror-B')).file;
      f = frame(fileB, 1);
      const B = { file: [hueAt(f, 0.03, 0.5), hueAt(f, 0.97, 0.5)] };
      assert(near(B.file[0], EXP_RIGHT, 8) && near(B.file[1], EXP_LEFT, 8), 'file should be mirrored ' + JSON.stringify(B));
      const ib = videoInfo(fileB);
      assert(ib.hasAudio && ib.width === 720 && ib.height === 1280, 'mirrored export lost audio/framing ' + JSON.stringify(ib));
      await ctx.close();
      return { A, B };
    });

    await test('Portrait source 1080×1920 → direct recording, exact 1080×1920 file', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 }, prefs: recPrefs });
      await openStudio(page);
      const plan = await studio(page, () => window.__promptcam.studio.plan);
      assert(plan.mode === 'direct' && plan.outW === 1080 && plan.outH === 1920 && !plan.cropNeeded, JSON.stringify(plan));
      assert(await page.isHidden('#framing-note'), 'no crop note expected');
      await recordFor(page, 2);
      const info = videoInfo((await download(page, 'portrait-src')).file);
      assert(info.width === 1080 && info.height === 1920 && info.hasAudio, JSON.stringify(info));
      await ctx.close();
      return info;
    });

    await test('Full HD from 1920×1080 landscape source → 1080×1920 file with upscale notice', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1920, h: 1080 }, prefs: { ...recPrefs, quality: 'fhd' } });
      await openStudio(page);
      const plan = await studio(page, () => window.__promptcam.studio.plan);
      assert(plan.outW === 1080 && plan.outH === 1920 && plan.upscaled && plan.fovPct === 32, JSON.stringify(plan));
      await recordFor(page, 2);
      const info = videoInfo((await download(page, 'fhd')).file);
      assert(info.width === 1080 && info.height === 1920, JSON.stringify(info));
      await ctx.close();
      return { plan: { outW: plan.outW, outH: plan.outH, fovPct: plan.fovPct, upscaled: plan.upscaled }, file: info };
    });

    await test('Landscape 16:9 option → 1280×720 file, 16:9 preview frame', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1280, h: 720 }, prefs: { ...recPrefs, orientation: 'landscape' } });
      await openStudio(page);
      const box = await page.locator('#frame').boundingBox();
      assert(near(box.width / box.height, 16 / 9, 0.02), 'frame ' + JSON.stringify(box));
      await recordFor(page, 2);
      const info = videoInfo((await download(page, 'landscape')).file);
      assert(info.width === 1280 && info.height === 720, JSON.stringify(info));
      await ctx.close();
      return info;
    });

    await test('Retake keeps the camera open (no new permission request) and offers to save first', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 }, prefs: recPrefs });
      await openStudio(page);
      await recordFor(page, 1);
      const calls = await page.evaluate(() => window.__gumCalls);
      await page.click('[data-act="retake"]');
      await page.waitForSelector('.modal:has-text("belum disimpan")');
      await clickDialog(page, 'Simpan dalam app sahaja');
      await page.waitForSelector('#preview', { state: 'hidden' });
      assert((await page.evaluate(() => window.__gumCalls)) === calls, 'camera was reopened');
      assert((await page.evaluate(() => window.__promptcam.studio.cam.state)) === 'active', 'camera not active');
      await page.goto(BASE + '#/');
      await page.waitForSelector('#recs .item');
      assert((await page.$$('#recs .item')).length === 1, 'recording should be kept in app');
      await ctx.close();
    });

    await test('Leaving the studio while recording asks first; footage is kept', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 }, prefs: recPrefs });
      await openStudio(page);
      await page.click('#btn-rec');
      await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording', null, { timeout: 6000 });
      await sleep(1500);
      await page.click('#btn-close');
      await clickDialog(page, 'Batal');
      await sleep(300);
      assert((await page.evaluate(() => document.querySelector('.studio')?.dataset.rec)) === 'recording', 'should still record after cancel');
      await page.click('#btn-close');
      await clickDialog(page, 'Hentikan & keluar');
      await page.waitForSelector('.view-editor, .view-home');
      await page.goto(BASE + '#/');
      await page.waitForSelector('#recs .item');
      const txt = await page.textContent('#recs');
      await ctx.close();
      return { dashboard: txt.trim().replace(/\s+/g, ' ').slice(0, 80) };
    });

    await test('Interrupted recording (page reload mid-recording) is recovered and playable', async () => {
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 }, prefs: recPrefs });
      await openStudio(page);
      await page.click('#btn-rec');
      await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording', null, { timeout: 6000 });
      await sleep(3500);
      await page.reload(); // simulates crash / tab killed
      await page.waitForSelector('.toast:has-text("dipulihkan")', { timeout: 8000 });
      await page.goto(BASE + '#/');
      await page.waitForSelector('#recs .badge.warn');
      await page.click('#recs .item');
      await page.waitForSelector('.preview video');
      const info = videoInfo((await download(page, 'recovered')).file);
      assert(info.width === 1080 && info.height === 1920 && info.duration >= 1.5, JSON.stringify(info));
      await ctx.close();
      return info;
    });

    // ======================= Scroll =======================
    await test('Scroll: countdown, start/pause/resume/restart, speed change, drag, show/hide text', async () => {
      const { ctx, page } = await newPage(browser, { prefs: { scrollCountdown: 3, speed: 8 } });
      await openStudio(page);
      const P = () => page.evaluate(() => window.__promptcam.studio.prompter.p);
      await page.click('#btn-scroll');
      await page.waitForFunction(() => !document.querySelector('#scroll-cd').hidden && document.querySelector('#scroll-cd').textContent === '3');
      assert((await P()) === 0, 'moved during countdown');
      await page.waitForFunction(() => window.__promptcam.studio.engine.state === 'running', null, { timeout: 5000 });
      const a = await P(); await sleep(1000); const b = await P();
      const v8 = b - a;
      assert(v8 > 20, 'not scrolling: ' + v8);
      await page.click('#btn-faster'); await page.click('#btn-faster');
      const c = await P(); await sleep(1000); const d = await P();
      assert(d - c > v8 * 1.1, `speed change ignored ${v8} vs ${d - c}`);
      await page.click('#btn-scroll'); // pause
      const e = await P(); await sleep(600); const f = await P();
      assert(e === f, 'moved while paused');
      // drag text backwards (finger moves down = earlier text)
      const vp = await page.locator('#pvp').boundingBox();
      await page.mouse.move(vp.x + vp.width / 2, vp.y + 40);
      await page.mouse.down();
      await page.mouse.move(vp.x + vp.width / 2, vp.y + 100, { steps: 5 });
      await page.mouse.up();
      const g = await P();
      assert(near(f - g, 60, 3), `drag moved ${f - g}px`);
      await page.click('#btn-scroll'); // resume
      assert((await page.evaluate(() => window.__promptcam.studio.engine.state)) === 'running', 'resume');
      await page.click('#btn-restart');
      assert((await P()) === 0, 'restart');
      const speedSaved = await page.evaluate(() => JSON.parse(localStorage.getItem('promptcam.settings')).speed);
      assert(speedSaved === 10, 'speed not saved: ' + speedSaved);
      await page.click('#btn-text');
      assert(await page.isHidden('#textbox'), 'hide text');
      await page.click('#btn-text');
      assert(await page.isVisible('#textbox'), 'show text');
      await ctx.close();
      return { pxPerSecAtSpeed8: Math.round(v8), pxPerSecAtSpeed10: Math.round(d - c) };
    });

    // ======================= Voice following =======================
    await test('Voice Following: consent, follows speech, stops on silence, manual correction, Malay, fallback to auto-scroll', async () => {
      const { ctx, page } = await newPage(browser, { prefs: { fontSize: 30 } });
      await openStudio(page);
      await page.click('#btn-voice');
      await page.waitForSelector('.modal:has-text("Privasi")');
      await clickDialog(page, 'Saya setuju');
      await page.waitForFunction(() => window.__promptcam.studio.voice && window.__srStarts >= 1);
      const target = await page.evaluate(() => window.__promptcam.studio.model.norms.indexOf('hello'));
      await page.evaluate(() => window.__say('hello and welcome to promptcam you can also try voice following'));
      const pos = await page.evaluate(() => window.__promptcam.studio.voicePos);
      if (process.env.DEBUG_VOICE) console.log(await page.evaluate(async () => { const t = await import('/js/text.js'); const st = window.__promptcam.studio; return { heard: window.__heard, sr: !!window.__sr.onresult, starts: window.__srStarts, wide: t.matchPosition(st.model.norms, 0, t.tokenizeSpeech(window.__heard), { back: 400, ahead: 2000, minScore: 3.2 }) }; }));
      assert(pos >= target + 10 && pos <= target + 13, `voicePos ${pos}, expected ~${target + 11}`);
      await sleep(1200);
      const s = await page.evaluate(() => { const { prompter, engine } = window.__promptcam.studio; return { p: prompter.p, t: engine.voiceTarget, lh: prompter.lh }; });
      assert(s.p > 0 && Math.abs(s.p - s.t) < s.lh, 'did not follow: ' + JSON.stringify(s));
      await sleep(1500); // settle
      const p1 = await page.evaluate(() => window.__promptcam.studio.prompter.p);
      await sleep(1000); // silence: nothing new heard
      const p2 = await page.evaluate(() => window.__promptcam.studio.prompter.p);
      assert(Math.abs(p2 - p1) < 1, `moved during silence ${p1} → ${p2}`);
      // misheard word still tracks
      await page.evaluate(() => window.__say('the tex moves when you speek'));
      const pos2 = await page.evaluate(() => window.__promptcam.studio.voicePos);
      assert(pos2 > pos + 3, 'fuzzy match failed ' + pos2);
      // manual correction: drag back to the top
      const vp = await page.locator('#pvp').boundingBox();
      await page.mouse.move(vp.x + 100, vp.y + 30); await page.mouse.down();
      await page.mouse.move(vp.x + 100, vp.y + vp.height - 10, { steps: 8 }); await page.mouse.move(vp.x + 100, vp.y + vp.height * 3, { steps: 8 }); await page.mouse.up();
      await sleep(400);
      const pos3 = await page.evaluate(() => window.__promptcam.studio.voicePos);
      assert(pos3 < pos2, 'manual correction did not reset voice position ' + pos3);
      // language switch restarts recognition with ms-MY
      await page.evaluate(async () => (await import('/js/settings.js')).setSettings({ voiceLang: 'ms-MY' }));
      await page.waitForFunction(() => window.__sr.lang === 'ms-MY');
      // failure → fallback
      await page.evaluate(() => window.__srError('audio-capture'));
      await page.waitForSelector('.toast:has-text("Beralih ke auto-scroll")');
      const st = await page.evaluate(() => ({ mode: window.__promptcam.studio.engine.mode, voice: !!window.__promptcam.studio.voice }));
      assert(st.mode === 'auto' && !st.voice, 'fallback ' + JSON.stringify(st));
      await page.click('.toast-action:has-text("Start scroll")');
      await page.waitForFunction(() => window.__promptcam.studio.engine.state === 'running');
      await ctx.close();
      return { matchedWordIndex: pos, expected: target + 11 };
    });

    await test('Voice Following unsupported → clear message, auto-scroll still available', async () => {
      const { ctx, page } = await newPage(browser);
      await ctx.addInitScript(() => { delete window.SpeechRecognition; delete window.webkitSpeechRecognition; });
      await page.reload();
      await openStudio(page);
      await page.click('#btn-voice');
      await page.waitForSelector('.toast:has-text("tidak disokong")');
      await page.click('#btn-scroll');
      await page.waitForFunction(() => window.__promptcam.studio.engine.state !== 'idle');
      await ctx.close();
    });

    // ======================= PWA =======================
    await test('PWA: manifest, icons, apple-touch-icon, service worker', async () => {
      const { ctx, page } = await newPage(browser);
      const m = await (await page.request.get(BASE + 'manifest.webmanifest')).json();
      assert(m.display === 'standalone' && m.start_url && m.icons.some((i) => i.sizes === '512x512') && m.icons.some((i) => i.purpose === 'maskable'), 'manifest');
      for (const i of m.icons) assert((await page.request.get(BASE + i.src)).ok(), 'icon ' + i.src);
      const apple = await page.getAttribute('link[rel="apple-touch-icon"]', 'href');
      assert((await page.request.get(BASE + apple)).ok(), 'apple-touch-icon');
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10000 });
      await ctx.close();
      return { name: m.name, icons: m.icons.length };
    });

    await test('Offline: after one online visit, dashboard, library, editor (with autosave) and reading practice work offline', async () => {
      const { ctx, page } = await newPage(browser, { cam: { mode: 'deny' }, prefs: { scrollCountdown: 0 } });
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10000 });
      await page.waitForSelector('#recent .item');
      await ctx.setOffline(true);
      await page.reload();
      await page.waitForSelector('#recent .item');
      await page.click('a[href="#/library"]');
      await page.waitForSelector('#list .item');
      await page.click('#list .item-main');
      await page.waitForSelector('#text');
      await page.fill('#title', 'Disunting secara offline');
      await page.waitForFunction(() => /^Disimpan/.test(document.querySelector('#status').textContent), null, { timeout: 5000 });
      await page.click('#start');
      await page.waitForSelector('.studio');
      await page.waitForSelector('#camstate:not([hidden])');
      await page.click('[data-act="practice"]');
      await page.click('#btn-scroll');
      await sleep(600);
      assert((await page.evaluate(() => window.__promptcam.studio.prompter.p)) > 5, 'practice scroll offline');
      await page.goto(BASE + '#/library');
      await page.waitForSelector('#list .item');
      assert((await page.textContent('#list')).includes('Disunting secara offline'), 'offline edit lost');
      await ctx.close();
    });

    await test('Safari redirect case: host redirects /index.html → / ; SW never serves redirected navigations (online + offline)', async () => {
      const errors = [];
      const { ctx, page } = await newPage(browser, { base: RBASE + 'index.html', errors });
      assert(page.url() === RBASE, 'expected redirect to / : ' + page.url());
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10000 });
      const cached = await page.evaluate(async () => {
        const keys = await caches.keys();
        const c = await caches.open(keys.find((k) => k.startsWith('promptcam-shell-')));
        const r = await c.match(new URL('./', location.href).href);
        return { found: !!r, redirected: r && r.redirected, status: r && r.status };
      });
      assert(cached.found && !cached.redirected && cached.status === 200, 'cached shell ' + JSON.stringify(cached));
      for (const offline of [false, true]) {
        await ctx.setOffline(offline);
        for (const u of [RBASE + 'index.html', RBASE, RBASE + '#/library']) {
          const resp = await page.goto(u);
          await page.waitForSelector('#view .topbar', { timeout: 8000 });
          if (resp) assert(!resp.request().redirectedFrom() || !offline, 'unexpected redirect offline ' + u);
        }
      }
      const bad = errors.filter((e) => /redirect/i.test(e));
      assert(!bad.length, 'redirect errors: ' + bad.join('; '));
      await ctx.close();
      return cached;
    });

    await test('SW update: waits for user, never during recording, keeps scripts, removes only old shell cache', async () => {
      await fetch(BASE + '__version?v=');
      const { ctx, page } = await newPage(browser, { cam: { w: 1080, h: 1920 }, prefs: recPrefs });
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10000 });
      await page.waitForSelector('#recent .item');
      const n0 = await page.$$eval('#recent .item', (l) => l.length);
      await fetch(BASE + '__version?v=9.9.1');
      await page.evaluate(() => window.__promptcam.appState.swReg.update());
      await page.waitForSelector('.toast:has-text("Versi baharu")', { timeout: 10000 });
      await Promise.all([page.waitForEvent('load'), page.click('.toast-action:has-text("Kemas kini")')]);
      await page.waitForSelector('#recent .item');
      const keys = await page.evaluate(() => caches.keys());
      assert(keys.length === 1 && keys[0] === 'promptcam-shell-9.9.1', 'caches ' + keys);
      assert((await page.$$eval('#recent .item', (l) => l.length)) === n0, 'scripts lost after update');
      // update arrives during a recording: must not prompt until recording ends
      await openStudio(page);
      await page.click('#btn-rec');
      await page.waitForFunction(() => document.querySelector('.studio').dataset.rec === 'recording', null, { timeout: 6000 });
      await fetch(BASE + '__version?v=9.9.2');
      await page.evaluate(() => window.__promptcam.appState.swReg.update());
      await page.waitForFunction(() => window.__promptcam.appState.swReg.waiting, null, { timeout: 10000 });
      await sleep(500);
      assert(!(await page.$('.toast:has-text("Versi baharu")')), 'update prompt shown during recording');
      assert((await page.evaluate(() => document.querySelector('.studio').dataset.rec)) === 'recording', 'recording interrupted');
      await page.click('#btn-rec');
      await page.waitForSelector('.toast:has-text("Versi baharu")', { timeout: 10000 });
      await fetch(BASE + '__version?v=');
      await ctx.close();
      return { cachesAfterUpdate: keys };
    });

    await test('Theme: Light/Dark choice persists', async () => {
      const { ctx, page } = await newPage(browser);
      await page.goto(BASE + '#/settings');
      await page.selectOption('[data-key="theme"]', 'dark');
      await page.reload();
      await page.waitForSelector('.view-settings');
      assert((await page.getAttribute('html', 'data-theme')) === 'dark', 'dark');
      await page.selectOption('[data-key="theme"]', 'light');
      await page.reload();
      assert((await page.getAttribute('html', 'data-theme')) === 'light', 'light');
      await ctx.close();
    });

    // ======================= Real (fake-device) Chromium camera =======================
    await test('Chromium built-in fake camera + mic (no stubs, desktop): portrait 9:16 export with audio', async () => {
      const ctx = await fakeBrowser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['camera', 'microphone'], acceptDownloads: true });
      await ctx.addInitScript((p) => { if (!localStorage.getItem('x')) { localStorage.setItem('promptcam.settings', JSON.stringify(p)); localStorage.setItem('x', 1); } }, recPrefs);
      const page = await ctx.newPage();
      await page.goto(BASE + '#/studio');
      await page.waitForFunction(() => window.__promptcam.studio?.cam.state === 'active' && window.__promptcam.studio.plan, null, { timeout: 15000 });
      const plan = await studio(page, () => window.__promptcam.studio.plan);
      const devicesListed = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).length);
      await recordFor(page, 3);
      const info = videoInfo((await download(page, 'fake-device')).file);
      assert(info.width * 16 === info.height * 9, 'not 9:16: ' + JSON.stringify(info));
      assert(info.hasAudio, 'no audio');
      await ctx.close();
      return { camera: `${plan.srcW}x${plan.srcH}`, mode: plan.mode, file: info, devicesListed };
    });
  } finally {
    await browser.close(); await fakeBrowser.close();
    servers.forEach((s) => s.kill());
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify({ date: new Date().toISOString(), browser: 'Chromium ' + require('playwright').chromium.name(), results }, null, 2));
  process.exit(passed === results.length ? 0 : 1);
})();
