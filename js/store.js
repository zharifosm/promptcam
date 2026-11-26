// Data repositories: scripts (meta + content) and recordings (meta + chunks) in IndexedDB.
import * as db from './db.js';
import { uid } from './util.js';
import { countWords } from './text.js';

const preview = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 160);

// ---------- Scripts ----------
export async function listScripts() {
  const all = await db.getAll('scripts');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getScript(id) {
  const [meta, content] = await Promise.all([db.get('scripts', id), db.get('contents', id)]);
  if (!meta) return null;
  return { ...meta, text: content ? content.text : '' };
}

export async function createScript({ title = '', text = '', category = '' } = {}) {
  const now = Date.now();
  const meta = { id: uid(), title: title || 'Skrip tanpa tajuk', category, createdAt: now, updatedAt: now, words: countWords(text), chars: text.length, preview: preview(text) };
  await db.batch([['scripts', 'put', meta], ['contents', 'put', { id: meta.id, text }]]);
  return meta;
}

export async function saveScript(id, { title, text, category }) {
  const meta = await db.get('scripts', id);
  if (!meta) throw new Error('Skrip tidak ditemui');
  const ops = [];
  if (title !== undefined) meta.title = title.trim() || 'Skrip tanpa tajuk';
  if (category !== undefined) meta.category = category.trim();
  if (text !== undefined) {
    meta.words = countWords(text); meta.chars = text.length; meta.preview = preview(text);
    ops.push(['contents', 'put', { id, text }]);
  }
  meta.updatedAt = Date.now();
  ops.push(['scripts', 'put', meta]);
  await db.batch(ops);
  return meta;
}

export async function duplicateScript(id) {
  const s = await getScript(id);
  if (!s) return null;
  return createScript({ title: s.title + ' (salinan)', text: s.text, category: s.category });
}

export async function deleteScript(id) {
  await db.batch([['scripts', 'delete', id], ['contents', 'delete', id]]);
}

/** Search titles, categories and full text. Returns a Set of matching ids. */
export async function searchScripts(query) {
  const q = query.trim().toLowerCase();
  const ids = new Set();
  if (!q) return null;
  const metas = await db.getAll('scripts');
  for (const m of metas) if (m.title.toLowerCase().includes(q) || (m.category || '').toLowerCase().includes(q)) ids.add(m.id);
  await db.each('contents', (c) => { if (!ids.has(c.id) && c.text.toLowerCase().includes(q)) ids.add(c.id); });
  return ids;
}

// ---------- Recordings ----------
export async function listRecordings() {
  const all = await db.getAll('recordings');
  return all.sort((a, b) => b.createdAt - a.createdAt);
}
export const getRecording = (id) => db.get('recordings', id);
export const putRecording = (rec) => db.put('recordings', rec);
export async function updateRecording(id, patch) {
  const r = await db.get('recordings', id);
  if (!r) return null;
  Object.assign(r, patch);
  await db.put('recordings', r);
  return r;
}
export const putChunk = (recId, seq, blob) => db.put('chunks', { recId, seq, blob });
export async function getRecordingBlob(id) {
  const rec = await db.get('recordings', id);
  if (!rec) return null;
  const chunks = await db.getRange('chunks', IDBKeyRange.bound([id, 0], [id, Infinity]));
  if (!chunks.length) return null;
  chunks.sort((a, b) => a.seq - b.seq);
  return new Blob(chunks.map((c) => c.blob), { type: (rec.mime || 'video/mp4').split(';')[0] });
}
export async function deleteRecording(id) {
  await db.deleteRange('chunks', IDBKeyRange.bound([id, 0], [id, Infinity]));
  await db.del('recordings', id);
}
/** Recordings left in "recording" state by a crash / reload are marked as interrupted (recoverable). */
export async function recoverInterrupted(activeId) {
  const recs = await db.getAll('recordings');
  const recovered = [];
  for (const r of recs) {
    if (r.status !== 'recording' || r.id === activeId) continue;
    const chunks = await db.getRange('chunks', IDBKeyRange.bound([r.id, 0], [r.id, Infinity]));
    if (!chunks.length) { await deleteRecording(r.id); continue; }
    r.status = 'interrupted';
    r.bytes = chunks.reduce((s, c) => s + c.blob.size, 0);
    if (!r.duration) r.duration = chunks.length; // ~1 s per chunk
    await db.put('recordings', r);
    recovered.push(r);
  }
  return recovered;
}
