// Virtualised teleprompter renderer + scroll engine.
// Only the blocks that intersect the visible window (plus a buffer) are in the DOM,
// so scripts with hundreds of thousands of words stay responsive.
import { clamp } from './util.js';

export class Prompter {
  constructor(viewport) {
    this.vp = viewport;
    this.track = document.createElement('div');
    this.track.className = 'prompter-track';
    this.vp.appendChild(this.track);
    this.nodes = new Map();
    this.model = null;
    this.heights = new Float64Array(0);
    this.tops = new Float64Array(1);
    this.measured = new Uint8Array(0);
    this.dirty = true;
    this.p = 0;
    this.fontSize = 34; this.lineHeight = 1.35; this.guidePct = 28;
    this.vw = 0; this.vh = 0;
    this.layoutDirty = true;
    this.onChange = null;
    this.ro = new ResizeObserver(() => this.relayout());
    this.ro.observe(this.vp);
  }

  destroy() { this.ro.disconnect(); this.track.remove(); this.nodes.clear(); }

  get lh() { return this.fontSize * this.lineHeight; }
  get guideY() { return this.vh * this.guidePct / 100; }
  get lead() { return this.guideY - this.lh / 2; }
  get max() { const n = this.model ? this.model.blocks.length : 0; return Math.max(0, (this.tops[n] || 0) - this.lh); }
  get progress() { const m = this.max; return m ? clamp(this.p / m, 0, 1) : 0; }

  setModel(model) {
    this.model = model;
    const n = model.blocks.length;
    this.heights = new Float64Array(n);
    this.measured = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.heights[i] = this.estimate(i);
    this.dirty = true;
    this.clearNodes();
    this.p = 0;
    this.render(true);
  }

  setLayout({ fontSize, lineHeight, guidePct }) {
    const anchor = this.model ? this.wordAtGuide() : -1;
    if (fontSize != null) this.fontSize = fontSize;
    if (lineHeight != null) this.lineHeight = lineHeight;
    if (guidePct != null) this.guidePct = guidePct;
    this.vp.style.setProperty('--pfs', this.fontSize + 'px');
    this.vp.style.setProperty('--plh', String(this.lineHeight));
    this.invalidate(anchor);
  }

  relayout() {
    const w = this.vp.clientWidth, h = this.vp.clientHeight;
    if (w === this.vw && h === this.vh) return;
    const widthChanged = w !== this.vw;
    const anchor = widthChanged && this.model ? this.wordAtGuide() : -1;
    this.vw = w; this.vh = h;
    if (widthChanged) this.invalidate(anchor); else this.render(true);
  }

  invalidate(anchorWord = -1) {
    if (!this.model) return;
    this.measured.fill(0);
    for (let i = 0; i < this.heights.length; i++) this.heights[i] = this.estimate(i);
    this.dirty = true;
    this.clearNodes();
    if (anchorWord >= 0) { this.recompute(); this.p = this.yOfWord(anchorWord, true); }
    this.render(true);
  }

  clearNodes() { for (const n of this.nodes.values()) n.remove(); this.nodes.clear(); }

  estimate(i) {
    const b = this.model.blocks[i];
    if (!b.text.trim()) return this.lh * 0.5;
    const textW = Math.max(60, (this.vw || 320) - 32);
    const cpl = Math.max(6, Math.floor(textW / (this.fontSize * 0.5)));
    const lines = Math.max(1, Math.ceil(b.text.length / cpl));
    return lines * this.lh + (b.last ? this.fontSize * 0.5 : 0);
  }

  recompute() {
    const n = this.heights.length;
    if (this.tops.length !== n + 1) this.tops = new Float64Array(n + 1);
    let acc = 0;
    for (let i = 0; i < n; i++) { this.tops[i] = acc; acc += this.heights[i]; }
    this.tops[n] = acc;
    this.dirty = false;
  }

  findBlock(y) {
    const n = this.heights.length;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid] <= y) lo = mid; else hi = mid - 1;
    }
    return Math.max(0, lo);
  }

  makeNode(i) {
    const b = this.model.blocks[i];
    const el = document.createElement('div');
    el.className = 'pblock' + (b.text.trim() ? '' : ' blank') + (b.last ? ' plast' : '');
    el.textContent = b.text.trim() ? b.text : '';
    return el;
  }

  setPos(p, force = false) {
    const np = clamp(p, 0, this.max);
    if (np === this.p && !force) return;
    this.p = np;
    this.render();
  }

  render(force = false) {
    if (!this.model || !this.model.blocks.length) { this.track.style.transform = 'none'; return; }
    const n = this.model.blocks.length;
    const buf = Math.max(this.vh, 300);
    let positionsDirty = force;
    for (let iter = 0; iter < 4; iter++) {
      if (this.dirty) { this.recompute(); positionsDirty = true; }
      this.p = clamp(this.p, 0, this.max);
      const lead = this.lead;
      const viewTop = this.p - lead - buf;
      const viewBottom = this.p - lead + this.vh + buf;
      const i0 = this.findBlock(Math.max(0, viewTop));
      let i1 = i0;
      while (i1 < n && this.tops[i1] < viewBottom) i1++;
      for (const [i, node] of this.nodes) if (i < i0 || i >= i1) { node.remove(); this.nodes.delete(i); }
      const fresh = [];
      for (let i = i0; i < i1; i++) {
        if (!this.nodes.has(i)) { const node = this.makeNode(i); this.track.appendChild(node); this.nodes.set(i, node); fresh.push(i); }
      }
      if (fresh.length || i0 !== this.i0) positionsDirty = true;
      this.i0 = i0;
      this.base = this.tops[i0];
      if (positionsDirty) {
        for (const [i, node] of this.nodes) node.style.transform = `translateY(${this.tops[i] - this.base}px)`;
        positionsDirty = false;
      }
      this.track.style.transform = `translate3d(0, ${(lead + this.base - this.p).toFixed(2)}px, 0)`;
      if (!fresh.length) break;
      let changed = false, anchorDelta = 0;
      for (const i of fresh) {
        const h = this.nodes.get(i).offsetHeight;
        this.measured[i] = 1;
        if (Math.abs(h - this.heights[i]) > 0.5) {
          if (this.tops[i] + this.heights[i] <= this.p) anchorDelta += h - this.heights[i];
          this.heights[i] = h; changed = true;
        }
      }
      if (!changed) break;
      this.dirty = true;
      this.p += anchorDelta;
    }
    this.onChange?.(this.p);
  }

  /** Scroll position (content y) that puts word `wi` on the reading guide. */
  yOfWord(wi, estimateOnly = false) {
    const m = this.model;
    if (!m || !m.norms.length) return 0;
    wi = clamp(wi, 0, m.norms.length - 1);
    const b = m.wordBlock[wi], off = m.wordOffset[wi];
    if (this.dirty) this.recompute();
    const node = !estimateOnly && this.nodes.get(b);
    if (node && node.firstChild) {
      try {
        const r = document.createRange();
        r.setStart(node.firstChild, off); r.setEnd(node.firstChild, Math.min(off + 1, node.firstChild.length));
        const rect = r.getClientRects()[0];
        const nr = node.getBoundingClientRect();
        if (rect) return this.tops[b] + (rect.top - nr.top) + (rect.height - this.lh) / 2;
      } catch { /* fall through */ }
    }
    const text = m.blocks[b].text;
    const contentH = Math.max(this.lh, this.heights[b] - (m.blocks[b].last ? this.fontSize * 0.5 : 0));
    const lines = Math.max(1, Math.round(contentH / this.lh));
    const line = Math.min(lines - 1, Math.floor((off / Math.max(1, text.length)) * lines));
    return this.tops[b] + line * this.lh;
  }

  /** Index of the first word on the line currently at the reading guide. */
  wordAtGuide() {
    const m = this.model;
    if (!m || !m.norms.length) return 0;
    if (this.dirty) this.recompute();
    const y = this.p + this.lh * 0.5;
    let b = this.findBlock(y);
    // find a block with words at or after b
    while (b < m.blocks.length - 1 && m.blocks[b].wordCount === 0) b++;
    const blk = m.blocks[b];
    if (!blk.wordCount) return Math.max(0, blk.wordStart - 1);
    for (let wi = blk.wordStart; wi < blk.wordStart + blk.wordCount; wi++) {
      if (this.yOfWord(wi) + this.lh * 0.5 >= y - 1) return wi;
    }
    return blk.wordStart + blk.wordCount - 1;
  }
}

/** Drives the prompter: auto-scroll, voice-following target, drag and wheel. */
export class ScrollEngine {
  constructor(prompter, viewport, { onState, onManual } = {}) {
    this.pr = prompter;
    this.state = 'idle';           // idle | countdown | running | paused | ended
    this.speed = 4; this.mode = 'auto';
    this.voiceTarget = null;
    this.onState = onState; this.onManual = onManual;
    this.dragging = false;
    this.raf = 0; this.last = 0;
    this.countTimer = null;
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    this.bindInput(viewport);
  }

  destroy() { cancelAnimationFrame(this.raf); clearInterval(this.countTimer); this.unbind?.(); }

  get pxPerSec() { return this.speed * this.pr.fontSize * 0.16; }

  set(state, extra) { this.state = state; this.onState?.(state, extra); }

  start(countdown = 0) {
    clearInterval(this.countTimer);
    if (this.state === 'ended' || this.pr.p >= this.pr.max - 0.5) this.pr.setPos(0);
    if (!countdown) { this.set('running'); return; }
    let n = countdown;
    this.set('countdown', n);
    this.countTimer = setInterval(() => {
      n--;
      if (n <= 0) { clearInterval(this.countTimer); this.set('running'); }
      else this.set('countdown', n);
    }, 1000);
  }
  pause() { clearInterval(this.countTimer); if (this.state === 'running' || this.state === 'countdown') this.set('paused'); }
  resume() { if (this.state === 'paused') this.set('running'); }
  restart() { clearInterval(this.countTimer); this.pr.setPos(0); this.voiceTarget = this.mode === 'voice' ? 0 : null; this.set('idle'); }
  toggle(countdown) {
    if (this.state === 'running' || this.state === 'countdown') this.pause();
    else if (this.state === 'paused') this.resume();
    else this.start(countdown);
  }

  loop(t) {
    this.raf = requestAnimationFrame(this.loop);
    const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
    this.last = t;
    if (this.dragging || !dt) return;
    const pr = this.pr;
    if (this.mode === 'voice' && this.voiceTarget != null && this.state === 'running') {
      const delta = this.voiceTarget - pr.p;
      if (Math.abs(delta) > 0.5) {
        const maxV = Math.max(pr.lh * 6, Math.abs(delta) * 2.5);
        const v = clamp(delta * 3.2, -maxV, maxV);
        pr.setPos(pr.p + v * dt);
      }
    } else if (this.mode === 'auto' && this.state === 'running') {
      pr.setPos(pr.p + this.pxPerSec * dt);
      if (pr.p >= pr.max - 0.01) this.set('ended');
    }
  }

  bindInput(el) {
    let lastY = 0, startY = 0, moved = false, id = null;
    const down = (e) => {
      if (e.target.closest('button, input, .no-drag')) return;
      id = e.pointerId; lastY = startY = e.clientY; moved = false; this.dragging = true;
      try { el.setPointerCapture(id); } catch { /* ignore */ }
    };
    const move = (e) => {
      if (!this.dragging || e.pointerId !== id) return;
      const dy = e.clientY - lastY; lastY = e.clientY;
      if (Math.abs(e.clientY - startY) > 4) moved = true;
      this.pr.setPos(this.pr.p - dy);
      e.preventDefault();
    };
    const up = (e) => {
      if (e.pointerId !== id) return;
      this.dragging = false; id = null;
      if (moved) { if (this.state === 'ended' && this.pr.p < this.pr.max - 1) this.set('paused'); this.onManual?.(); }
    };
    const wheel = (e) => {
      e.preventDefault();
      this.pr.setPos(this.pr.p + e.deltaY);
      clearTimeout(this.wheelT);
      this.wheelT = setTimeout(() => this.onManual?.(), 250);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move, { passive: false });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    this.unbind = () => {
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.removeEventListener('wheel', wheel);
    };
  }
}
