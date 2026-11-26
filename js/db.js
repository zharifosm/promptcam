// Minimal promise wrapper around IndexedDB.
const DB_NAME = 'promptcam';
const DB_VERSION = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB tidak disokong oleh pelayar ini.')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('scripts')) {
        const s = db.createObjectStore('scripts', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('contents')) db.createObjectStore('contents', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('recordings')) {
        const r = db.createObjectStore('recordings', { keyPath: 'id' });
        r.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['recId', 'seq'] });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB upgrade blocked');
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}

const reqP = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const txDone = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('Transaction aborted')); });

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}
export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}
export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return txDone(tx);
}
export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return txDone(tx);
}
/** Run several writes atomically: ops = [[store, 'put'|'delete', valueOrKey]] */
export async function batch(ops) {
  const db = await openDB();
  const stores = [...new Set(ops.map((o) => o[0]))];
  const tx = db.transaction(stores, 'readwrite');
  for (const [s, op, v] of ops) tx.objectStore(s)[op](v);
  return txDone(tx);
}
/** Iterate a store with a cursor. cb(value) returning false stops. */
export async function each(store, cb) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const req = db.transaction(store).objectStore(store).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return res();
      if (cb(c.value) === false) return res();
      c.continue();
    };
    req.onerror = () => rej(req.error);
  });
}
export async function getRange(store, range) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll(range));
}
export async function deleteRange(store, range) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(range);
  return txDone(tx);
}
