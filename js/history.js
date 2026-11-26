// Diff-based undo/redo for a <textarea>; memory-friendly for very long scripts.
export class TextHistory {
  constructor(textarea, { limit = 200, onChange } = {}) {
    this.ta = textarea; this.limit = limit; this.onChange = onChange;
    this.undoStack = []; this.redoStack = [];
    this.base = textarea.value; this.baseSel = [0, 0];
    this.timer = null;
  }

  reset(text) { this.undoStack = []; this.redoStack = []; this.base = text; clearTimeout(this.timer); this.emit(); }

  /** Call on every input; groups rapid typing into one step. */
  noteInput() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.commit(), 700);
  }

  commit() {
    clearTimeout(this.timer); this.timer = null;
    const cur = this.ta.value, old = this.base;
    if (cur === old) return;
    let s = 0;
    const minLen = Math.min(cur.length, old.length);
    while (s < minLen && cur.charCodeAt(s) === old.charCodeAt(s)) s++;
    let eo = old.length, ec = cur.length;
    while (eo > s && ec > s && old.charCodeAt(eo - 1) === cur.charCodeAt(ec - 1)) { eo--; ec--; }
    this.undoStack.push({ start: s, removed: old.slice(s, eo), inserted: cur.slice(s, ec) });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.base = cur;
    this.emit();
  }

  apply(start, removeLen, insert) {
    const ta = this.ta;
    ta.focus({ preventScroll: true });
    if (typeof ta.setRangeText === 'function') ta.setRangeText(insert, start, start + removeLen, 'end');
    else ta.value = ta.value.slice(0, start) + insert + ta.value.slice(start + removeLen);
    ta.setSelectionRange(start + insert.length, start + insert.length);
    this.base = ta.value;
  }

  undo() {
    this.commit();
    const d = this.undoStack.pop();
    if (!d) return false;
    this.apply(d.start, d.inserted.length, d.removed);
    this.redoStack.push(d);
    this.emit(true);
    return true;
  }

  redo() {
    this.commit();
    const d = this.redoStack.pop();
    if (!d) return false;
    this.apply(d.start, d.removed.length, d.inserted);
    this.undoStack.push(d);
    this.emit(true);
    return true;
  }

  get canUndo() { return this.undoStack.length > 0 || this.ta.value !== this.base; }
  get canRedo() { return this.redoStack.length > 0; }
  emit(textChanged = false) { this.onChange?.(textChanged); }
}
