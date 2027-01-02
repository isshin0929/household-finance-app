// @ts-check
/**
 * Google Drive からの自動取り込み。
 * - Google Identity Services（GIS）のトークンモデル。クライアントシークレットは使わない
 * - スコープは drive.readonly。設定の自動保存を使うときだけ drive.file（アプリが作ったファイルのみ）を追加で求める
 * - アクセストークンはこのモジュールの変数（メモリ）にだけ保持し、保存しない。リフレッシュトークンは扱わない
 * - 読むのは指定フォルダ直下の mf-*.json / paypay-*.csv だけ
 * - 通信先は accounts.google.com（ログイン）と www.googleapis.com（Drive API）のみ（CSP で制限）
 */
import { CONFIG } from './config.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const API = 'https://www.googleapis.com/drive/v3';
export const TARGET_FILE = /^(mf-|paypay-).*\.(json|csv)$/i;

/** @type {{token: string, expiresAt: number, canSave: boolean} | null} */
let session = null;
/** @type {Promise<void>|null} */
let gisLoading = null;

/** GIS が読み込み済みか */
export function gisReady() {
  return !!(/** @type {any} */ (globalThis).google?.accounts?.oauth2);
}

/** GIS スクリプトを読み込む（Drive を使うときだけ）。 */
export function loadGis() {
  if (gisReady()) return Promise.resolve();
  if (gisLoading) return gisLoading;
  gisLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisLoading = null;
      reject(new Error('Google のログイン機能を読み込めませんでした（オフラインの可能性があります）'));
    };
    document.head.appendChild(s);
  });
  return gisLoading;
}

/** ログイン済み（有効なトークンをメモリに保持）か */
export function signedIn() {
  return !!session && session.expiresAt > Date.now();
}

/** 設定の保存（drive.file）が許可されたログインか */
export function canSave() {
  return signedIn() && !!session?.canSave;
}

/**
 * アクセストークンを取得する。ポップアップを開くため、ボタンのクリック処理の中から呼ぶこと。
 * @param {string} clientId
 * @param {{save?: boolean}} [o] save：設定の保存の権限も求める（許可されなくても取り込みは続けられる。結果は canSave() で確かめる）
 * @returns {Promise<string>}
 */
export function getToken(clientId, o = {}) {
  if (session && session.expiresAt > Date.now() && (!o.save || session.canSave)) return Promise.resolve(session.token);
  if (!gisReady()) return Promise.reject(new Error('Google のログイン機能の準備中です。もう一度押してください'));
  return new Promise((resolve, reject) => {
    const g = /** @type {any} */ (globalThis).google;
    const client = g.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: o.save ? `${CONFIG.driveScope} ${CONFIG.driveSaveScope}` : CONFIG.driveScope,
      callback: (/** @type {any} */ resp) => {
        if (resp.error) {
          reject(new Error(`Google の認可に失敗しました: ${resp.error_description ?? resp.error}`));
          return;
        }
        if (!g.accounts.oauth2.hasGrantedAllScopes(resp, CONFIG.driveScope)) {
          reject(new Error('Drive の読み取りが許可されませんでした'));
          return;
        }
        session = { token: resp.access_token, expiresAt: Date.now() + (Number(resp.expires_in ?? 3600) - 60) * 1000, canSave: !!g.accounts.oauth2.hasGrantedAllScopes(resp, CONFIG.driveSaveScope) };
        resolve(session.token);
      },
      error_callback: (/** @type {any} */ e) => reject(new Error(e?.type === 'popup_closed' ? 'ログインがキャンセルされました' : `ログインできませんでした（${e?.type ?? '不明なエラー'}）`)),
    });
    client.requestAccessToken();
  });
}

/** トークンを破棄し、Google 側の許可も取り消す。 */
export function signOut() {
  const g = /** @type {any} */ (globalThis).google;
  if (session && g?.accounts?.oauth2) g.accounts.oauth2.revoke(session.token, () => {});
  session = null;
}

/**
 * @param {string} path
 * @param {Record<string, string>} [params]
 * @param {'json'|'text'} [as]
 */
export async function api(path, params = {}, as = 'json') {
  return request(new URL(`${API}/${path}`), params, as);
}

/**
 * @param {URL} url
 * @param {Record<string, string>} params
 * @param {'json'|'text'} as
 * @param {{method?: string, body?: string, type?: string}} [o]
 */
export async function request(url, params, as, o = {}) {
  if (!signedIn()) throw new Error('Google にログインしていません');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { method: o.method ?? 'GET', body: o.body, headers: { Authorization: `Bearer ${session?.token}`, ...(o.type ? { 'Content-Type': o.type } : {}) }, cache: 'no-store', referrerPolicy: 'no-referrer' });
  if (res.status === 401) {
    session = null;
    throw new Error('ログインの有効期限が切れました。もう一度取り込んでください');
  }
  if (!res.ok) throw new Error(`Drive API エラー（${res.status}）`);
  return as === 'json' ? res.json() : res.text();
}

/** Drive の検索クエリ用に文字列をエスケープ。 @param {string} s */
export const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/**
 * 取り込み元フォルダの ID を決める（ID の指定がなければ名前で探す）。
 * @param {{folderId?: string, folderName: string}} o
 */
export async function resolveFolder(o) {
  if (o.folderId) return o.folderId;
  const r = await api('files', {
    q: `mimeType = 'application/vnd.google-apps.folder' and name = '${q(o.folderName)}' and trashed = false`,
    fields: 'files(id,name)',
    pageSize: '10',
    spaces: 'drive',
  });
  const files = /** @type {{id: string}[]} */ (r.files ?? []);
  if (!files.length) throw new Error(`Drive にフォルダ「${o.folderName}」が見つかりません`);
  if (files.length > 1) throw new Error(`フォルダ「${o.folderName}」が${files.length}個あります。「データ」画面でフォルダ ID を指定してください`);
  return files[0].id;
}

/**
 * @typedef {{id: string, name: string, md5Checksum?: string, modifiedTime: string, size?: string}} DriveFile
 */

/**
 * フォルダ直下の取り込み対象ファイル一覧。
 * @param {string} folderId
 * @returns {Promise<DriveFile[]>}
 */
export async function listTargetFiles(folderId) {
  /** @type {DriveFile[]} */
  const out = [];
  let pageToken = '';
  do {
    /** @type {Record<string, string>} */
    const params = {
      q: `'${q(folderId)}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
      fields: 'nextPageToken,files(id,name,md5Checksum,modifiedTime,size)',
      pageSize: '1000',
    };
    if (pageToken) params.pageToken = pageToken;
    const r = await api('files', params);
    out.push(...(r.files ?? []));
    pageToken = r.nextPageToken ?? '';
  } while (pageToken);
  return out.filter((f) => TARGET_FILE.test(f.name));
}

/** @param {DriveFile} f */
export function fileVersion(f) {
  return f.md5Checksum ?? f.modifiedTime;
}

/**
 * 前回から新しく追加・更新されたファイルだけをダウンロードする。
 * @param {{folderId?: string, folderName: string, seen: Record<string, string>}} o
 * @returns {Promise<{items: {name: string, text: string, driveId: string}[], seen: Record<string, string>, total: number, folderId: string}>}
 */
export async function fetchNewFiles(o) {
  const folderId = await resolveFolder(o);
  const files = await listTargetFiles(folderId);
  // Drive の一覧は順番が決まっていないので、古いものから取り込む（後から取り込んだ方を正とするため）
  const fresh = files
    .filter((f) => o.seen[f.id] !== fileVersion(f))
    .sort((a, b) => (a.modifiedTime === b.modifiedTime ? (a.name < b.name ? -1 : 1) : a.modifiedTime < b.modifiedTime ? -1 : 1));
  /** @type {{name: string, text: string, driveId: string}[]} */
  const items = [];
  const seen = { ...o.seen };
  for (const f of fresh) {
    const text = /** @type {string} */ (await api(`files/${encodeURIComponent(f.id)}`, { alt: 'media' }, 'text'));
    items.push({ name: f.name, text, driveId: f.id });
    seen[f.id] = fileVersion(f);
  }
  return { items, seen, total: files.length, folderId };
}
