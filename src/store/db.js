// @ts-check
/**
 * IndexedDB ラッパー。家計データはこの端末の IndexedDB にのみ保存し、外部へ送信しない。
 * スキーマは sw.js（共有メニューからの受け取り）と共通。変更時は両方の DB_VERSION を上げること。
 */
export const DB_NAME = 'kakeibo';
export const DB_VERSION = 1;

/** @type {Promise<IDBDatabase>|null} */
let dbp = null;

/** @returns {Promise<IDBDatabase>} */
export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

/**
 * @template T
 * @param {string} store
 * @param {IDBTransactionMode} mode
 * @param {(s: IDBObjectStore) => IDBRequest<T>|void} fn
 * @returns {Promise<T>}
 */
async function run(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const s = tx.objectStore(store);
    const r = fn(s);
    tx.oncomplete = () => resolve(/** @type {T} */ (r ? r.result : undefined));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** @returns {Promise<import('../core/ledger.js').StoredFile[]>} */
export function listFiles() {
  return run('files', 'readonly', (s) => s.getAll());
}
/** @param {import('../core/ledger.js').StoredFile} f */
export function putFile(f) {
  return run('files', 'readwrite', (s) => s.put(f));
}
/** @param {string} id */
export function deleteFile(id) {
  return run('files', 'readwrite', (s) => s.delete(id));
}
/** @param {string} key */
export function getKV(key) {
  return run('kv', 'readonly', (s) => s.get(key));
}
/** @param {string} key @param {unknown} value */
export function setKV(key, value) {
  return run('kv', 'readwrite', (s) => s.put(value, key));
}

/** 共有メニュー経由で受け取ったファイルを取り出して空にする。 @returns {Promise<{name: string, text: string}[]>} */
export async function drainInbox() {
  const items = /** @type {{name: string, text: string}[]} */ (await run('inbox', 'readonly', (s) => s.getAll()));
  if (items.length) await run('inbox', 'readwrite', (s) => s.clear());
  return items;
}

/** 全データ削除。 */
export async function clearAll() {
  await run('files', 'readwrite', (s) => s.clear());
  await run('kv', 'readwrite', (s) => s.clear());
  await run('inbox', 'readwrite', (s) => s.clear());
}
