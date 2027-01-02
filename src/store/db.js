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

/**
 * 保存されている値を読み、作り直した値を書く（読み書きの間に別の画面の保存が割り込まない）。
 * @template T @param {string} key @param {(saved: any) => T} fn @returns {Promise<T>}
 */
export async function updateKV(key, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    const s = tx.objectStore('kv');
    /** @type {T} */
    let next;
    const r = s.get(key);
    r.onsuccess = () => {
      next = fn(r.result);
      s.put(next, key);
    };
    tx.oncomplete = () => resolve(next);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** 共有メニュー経由で受け取ったファイル。 @returns {Promise<{name: string, text: string}[]>} */
export function readInbox() {
  return run('inbox', 'readonly', (s) => s.getAll());
}
export function clearInbox() {
  return run('inbox', 'readwrite', (s) => s.clear());
}

/**
 * ファイルと設定をまとめて置き換える。途中で失敗したら何も変わらない。
 * @param {import('../core/ledger.js').StoredFile[]} files @param {Record<string, unknown>} kv
 */
export async function replaceAll(files, kv) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['files', 'kv'], 'readwrite');
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('保存できませんでした'));
    try {
      const f = tx.objectStore('files');
      const k = tx.objectStore('kv');
      f.clear();
      k.clear();
      for (const x of files) f.put(x);
      for (const [key, v] of Object.entries(kv)) k.put(v, key);
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}

/** 全データ削除。 */
export async function clearAll() {
  await run('files', 'readwrite', (s) => s.clear());
  await run('kv', 'readwrite', (s) => s.clear());
  await run('inbox', 'readwrite', (s) => s.clear());
}
