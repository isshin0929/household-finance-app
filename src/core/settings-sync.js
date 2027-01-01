// @ts-check
/**
 * 手動の設定（分類・手直し・メモ・一度きりの印・目標など）を Drive に保存するためのデータ形式と比較（DOM・通信に依存しない）。
 * 取り込んだ元ファイル（明細・残高）は含めない。
 */
import { emptyUserState } from './ledger.js';

const MAGIC = 'kakeibo-settings';

/**
 * @typedef {{user: Record<string, any>, budgets: Record<string, number>}} SettingsData
 * @typedef {{format: string, version: 1, savedAt: string, device: string, data: SettingsData}} SettingsFile
 */

/** 保存する項目（キー → 値の表）。links だけは配列なので別に扱う。 */
const MAPS = /** @type {const} */ (['dict', 'overrides', 'kindOverrides', 'memos', 'fixedOverrides', 'oneOffs', 'endedCosts', 'newAccounts', 'storeAliases', 'plans', 'planDone', 'subs', 'loans', 'dismissed']);

/** @param {unknown} v @returns {Record<string, any>} */
const asMap = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, any>} */ (v) : {});

/**
 * 保存対象だけを取り出し、形をそろえる（読み込んだファイルの余分な項目や壊れた項目も捨てる）。
 * @param {any} user @param {any} budgets
 * @returns {SettingsData}
 */
export function pickSettings(user, budgets) {
  /** @type {Record<string, any>} */
  const u = { ...emptyUserState(), dismissed: {} };
  for (const k of MAPS) u[k] = { ...asMap(user?.[k]) };
  u.links = (Array.isArray(user?.links) ? user.links : []).filter((/** @type {any} */ l) => typeof l?.mfId === 'string' && typeof l?.ppId === 'string').map((/** @type {any} */ l) => ({ mfId: l.mfId, ppId: l.ppId }));
  return { user: u, budgets: Object.fromEntries(Object.entries(asMap(budgets)).filter(([, v]) => Number.isFinite(v))) };
}

/** @param {SettingsData} data @param {string} device @param {string} [savedAt] */
export function makeSettingsFile(data, device, savedAt = new Date().toISOString()) {
  return JSON.stringify({ format: MAGIC, version: 1, savedAt, device, data }, null, 1);
}

/** @param {string} text @returns {SettingsFile} */
export function parseSettingsFile(text) {
  /** @type {any} */
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    throw new Error('保存データを読み込めません（JSON ではありません）');
  }
  if (o?.format !== MAGIC || o.version !== 1 || !o.data) throw new Error('このアプリの保存データではありません');
  return { format: MAGIC, version: 1, savedAt: String(o.savedAt ?? ''), device: String(o.device ?? ''), data: pickSettings(o.data.user, o.data.budgets) };
}

/** 比較用に「項目名 → 値」の1つの表へ広げる。 @param {SettingsData} d */
function flatten(d) {
  /** @type {Map<string, string>} */
  const m = new Map();
  const canon = (/** @type {any} */ v) => (v && typeof v === 'object' ? JSON.stringify(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : JSON.stringify(v));
  for (const k of MAPS) for (const [id, v] of Object.entries(d.user[k] ?? {})) m.set(`${k}|${id}`, canon(v));
  for (const l of d.user.links ?? []) m.set(`links|${l.mfId}|${l.ppId}`, '1');
  for (const [id, v] of Object.entries(d.budgets)) m.set(`budgets|${id}`, canon(v));
  return m;
}

/** 設定の件数。 @param {SettingsData} d */
export function countSettings(d) {
  return flatten(d).size;
}

/** 2つの設定で違っている件数（追加・変更・削除）。 @param {SettingsData} a @param {SettingsData} b */
export function diffSettings(a, b) {
  const x = flatten(a);
  const y = flatten(b);
  let n = 0;
  for (const [k, v] of x) if (y.get(k) !== v) n++;
  for (const k of y.keys()) if (!x.has(k)) n++;
  return n;
}
