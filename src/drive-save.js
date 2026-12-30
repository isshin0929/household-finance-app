// @ts-check
/**
 * 手動の設定（分類など）を Google Drive に保存・復元する。
 * - 権限は drive.file。書き込めるのはこのアプリが作ったファイルだけ
 * - 保存先はアプリが作る専用フォルダ。最新版1つと、月ごとの控え（12か月分）を残す
 * - 別の端末が保存した内容を気づかずに上書きしないよう、保存の前に最新版が前回見たものと同じかを確かめる
 */
import { CONFIG } from './config.js';
import { api, q, request } from './drive.js';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,md5Checksum,modifiedTime,appProperties';
export const LATEST_NAME = '家計アプリ設定_最新.json';
export const KEEP_MONTHS = 12;

/**
 * @typedef {{id: string, name: string, md5Checksum?: string, modifiedTime: string, appProperties?: Record<string, string>}} SavedFile
 * @typedef {{folderId?: string, latestId?: string}} KnownIds 前回使った ID（作った直後は検索に出ないことがあるため覚えておく）
 */

/** ID で取得する（消えている・ごみ箱にある場合は null）。 @param {string} [id] @returns {Promise<SavedFile|null>} */
async function byId(id) {
  if (!id) return null;
  try {
    const f = await api(`files/${encodeURIComponent(id)}`, { fields: `${FIELDS},trashed` });
    return f.trashed ? null : f;
  } catch (e) {
    if (e instanceof Error && /（40[34]）/.test(e.message)) return null;
    throw e;
  }
}

/** アプリが付けた印（appProperties）で探す。 @param {string} role @param {string} [parent] @returns {Promise<SavedFile[]>} */
async function byRole(role, parent) {
  /** @type {SavedFile[]} */
  const out = [];
  let pageToken = '';
  do {
    /** @type {Record<string, string>} */
    const p = {
      q: `appProperties has { key='kakeibo' and value='${q(role)}' } and trashed = false${parent ? ` and '${q(parent)}' in parents` : ''}`,
      fields: `nextPageToken,files(${FIELDS})`,
      orderBy: 'modifiedTime desc',
      pageSize: '100',
    };
    if (pageToken) p.pageToken = pageToken;
    const r = await api('files', p);
    out.push(...(r.files ?? []));
    pageToken = r.nextPageToken ?? '';
  } while (pageToken);
  return out;
}

/** 専用フォルダ（なければ作る）。 @param {KnownIds} known @param {boolean} create @returns {Promise<string|null>} */
async function saveFolder(known, create) {
  const hit = (await byId(known.folderId)) ?? (await byRole('folder'))[0];
  if (hit) return hit.id;
  if (!create) return null;
  const f = await request(new URL(FILES), { fields: 'id' }, 'json', {
    method: 'POST',
    type: 'application/json',
    body: JSON.stringify({ name: CONFIG.driveSaveFolderName, mimeType: FOLDER_TYPE, appProperties: { kakeibo: 'folder' } }),
  });
  return f.id;
}

/** @param {string} parent @param {string} name @param {Record<string, string>} props @param {string} text @returns {Promise<SavedFile>} */
function createFile(parent, name, props, text) {
  const b = `kakeibo-${crypto.randomUUID()}`;
  const meta = JSON.stringify({ name, parents: [parent], mimeType: 'application/json', appProperties: props });
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`;
  return request(new URL(UPLOAD), { uploadType: 'multipart', fields: FIELDS }, 'json', { method: 'POST', type: `multipart/related; boundary=${b}`, body });
}

/** @param {string} id @param {string} text @returns {Promise<SavedFile>} */
function updateFile(id, text) {
  return request(new URL(`${UPLOAD}/${encodeURIComponent(id)}`), { uploadType: 'media', fields: FIELDS }, 'json', { method: 'PATCH', type: 'application/json; charset=UTF-8', body: text });
}

/** @param {string} id @returns {Promise<string>} */
export function readSaved(id) {
  return api(`files/${encodeURIComponent(id)}`, { alt: 'media' }, 'text');
}

/** 最新版のファイル（なければ null）。 @param {KnownIds} known */
export async function findLatest(known) {
  const folderId = await saveFolder(known, false);
  if (!folderId) return null;
  return (await byRole('latest', folderId))[0] ?? (await byId(known.latestId));
}

/** 復元できる保存データの一覧（最新版と控え、新しい順）。 @param {KnownIds} known @returns {Promise<SavedFile[]>} */
export async function listSaved(known) {
  const folderId = await saveFolder(known, false);
  if (!folderId) return [];
  const latest = await findLatest(known);
  const rest = [...(await byRole('monthly', folderId)), ...(await byRole('copy', folderId))].sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1));
  return latest ? [latest, ...rest] : rest;
}

/** 上書きや復元で消える内容を、日時付きの控えとして残す。 @param {KnownIds} known @param {string} text @param {Date} [now] */
export async function saveCopy(known, text, now = new Date()) {
  const folderId = /** @type {string} */ (await saveFolder(known, true));
  await createFile(folderId, `家計アプリ設定_控え_${localStamp(now)}.json`, { kakeibo: 'copy' }, text);
  return folderId;
}

/** 端末の時刻で YYYY-MM-DD_HHMM。 @param {Date} d */
function localStamp(d) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

/**
 * 最新版と今月の控えを保存する。
 * @param {{known: KnownIds, text: string, expectedMd5?: string, now?: Date}} o  expectedMd5：この端末が最後に見た最新版
 * @returns {Promise<{status: 'saved', known: KnownIds, md5: string} | {status: 'conflict', remote: SavedFile}>}
 */
export async function saveSettingsFile(o) {
  const latest = await findLatest(o.known);
  if (latest && latest.md5Checksum !== o.expectedMd5) return { status: 'conflict', remote: latest };
  const folderId = /** @type {string} */ (await saveFolder(o.known, true));
  const month = localStamp(o.now ?? new Date()).slice(0, 7);
  const monthly = await byRole('monthly', folderId);
  const cur = monthly.find((m) => m.appProperties?.month === month);
  if (cur) await updateFile(cur.id, o.text);
  else await createFile(folderId, `家計アプリ設定_${month}.json`, { kakeibo: 'monthly', month }, o.text);
  // 最新版は控えの後に書く（途中で失敗したとき、自分の書き込みを別の端末の保存と取り違えないため）
  const f = latest ? await updateFile(latest.id, o.text) : await createFile(folderId, LATEST_NAME, { kakeibo: 'latest' }, o.text);
  // 古い控えはごみ箱へ（自分が作った月ごとの控えだけ）。失敗しても次の保存でやり直す
  const old = monthly.filter((m) => m.appProperties?.month && m.appProperties.month !== month).sort((a, b) => ((a.appProperties?.month ?? '') < (b.appProperties?.month ?? '') ? 1 : -1)).slice(KEEP_MONTHS - 1);
  for (const m of old) await request(new URL(`${FILES}/${encodeURIComponent(m.id)}`), { fields: 'id' }, 'json', { method: 'PATCH', type: 'application/json', body: JSON.stringify({ trashed: true }) }).catch(() => {});
  return { status: 'saved', known: { folderId, latestId: f.id }, md5: f.md5Checksum ?? '' };
}
