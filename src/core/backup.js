// @ts-check
/**
 * バックアップの書き出し・読み込み。パスワードを指定すると AES-GCM（鍵は PBKDF2-SHA256 で導出）で暗号化する。
 */

const MAGIC = 'kakeibo-backup';
const ITERATIONS = 600000;

/**
 * @typedef {{format: typeof MAGIC, version: 1, exportedAt: string, files: import('./ledger.js').StoredFile[], kv: Record<string, unknown>}} Backup
 * @typedef {{format: typeof MAGIC, version: 1, encrypted: true, kdf: 'PBKDF2-SHA256', iterations: number, salt: string, iv: string, data: string}} EncryptedBackup
 */

/** @param {Uint8Array} b */
const b64 = (b) => btoa(String.fromCharCode(...b));
/** @param {string} s */
const unb64 = (s) => /** @type {Uint8Array<ArrayBuffer>} */ (Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

/** @param {string} password @param {Uint8Array<ArrayBuffer>} salt @param {number} iterations */
async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * @param {Omit<Backup, 'format'|'version'|'exportedAt'>} content
 * @param {string} [password]
 * @returns {Promise<string>}
 */
export async function makeBackup(content, password) {
  /** @type {Backup} */
  const plain = { format: MAGIC, version: 1, exportedAt: new Date().toISOString(), ...content };
  const json = JSON.stringify(plain);
  if (!password) return json;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(json)));
  /** @type {EncryptedBackup} */
  const enc = { format: MAGIC, version: 1, encrypted: true, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), data: b64Chunked(data) };
  return JSON.stringify(enc);
}

/** 大きな配列でも落ちない base64 変換。 @param {Uint8Array} u */
function b64Chunked(u) {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** @param {string} text */
export function isBackup(text) {
  try {
    const o = JSON.parse(text);
    return o?.format === MAGIC;
  } catch {
    return false;
  }
}

/** @param {string} text */
export function isEncryptedBackup(text) {
  try {
    return JSON.parse(text)?.encrypted === true;
  } catch {
    return false;
  }
}

/**
 * @param {string} text
 * @param {string} [password]
 * @returns {Promise<Backup>}
 */
export async function readBackup(text, password) {
  const o = JSON.parse(text);
  if (o?.format !== MAGIC) throw new Error('バックアップファイルではありません');
  if (!o.encrypted) return checkBackup(o);
  if (!password) throw new Error('パスワードが必要です');
  const key = await deriveKey(password, unb64(o.salt), o.iterations);
  let inner;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, key, unb64(o.data));
    inner = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('パスワードが違うか、ファイルが壊れています');
  }
  return checkBackup(inner);
}

/** 復元で今のデータを置き換える前に、中身がそろっているか確かめる。 @param {any} o @returns {Backup} */
function checkBackup(o) {
  const map = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const file = (/** @type {any} */ f) => map(f) && typeof f.id === 'string' && !!f.id && typeof f.name === 'string' && typeof f.text === 'string' && Number.isFinite(f.seq);
  const kv = (/** @type {any} */ v) => v === undefined || map(v);
  if (!map(o) || !Array.isArray(o.files) || !o.files.every(file) || !map(o.kv) || !kv(o.kv.user) || !kv(o.kv.budgets) || !kv(o.kv.settings)) throw new Error('バックアップの中身が壊れているため、復元しませんでした（今のデータはそのままです）');
  return { ...o, exportedAt: String(o.exportedAt ?? '') };
}
