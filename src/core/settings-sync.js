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
const MAPS = /** @type {const} */ (['dict', 'overrides', 'kindOverrides', 'memos', 'fixedOverrides', 'oneOffs', 'endedCosts', 'newAccounts', 'storeAliases', 'plans', 'planDone', 'subs', 'loans', 'surplusGoals', 'dismissed']);

/** @param {unknown} v @returns {boolean} */
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {Record<string, any>} */
const asMap = (v) => (isMap(v) ? /** @type {Record<string, any>} */ (v) : {});
/** この版が知らない項目の名前。 @param {Record<string, any>} user */
const extraMaps = (user) => Object.keys(user).filter((k) => /^[a-z]\w*$/i.test(k) && k !== 'constructor' && !(/** @type {readonly string[]} */ (MAPS)).includes(k) && isMap(user[k]));

/**
 * 保存対象だけを取り出し、形をそろえる（壊れた項目は捨てる）。
 * この版が知らない「キー → 値の表」は、新しい版で増えた項目なので、消さずにそのまま残す。
 * @param {any} user @param {any} budgets
 * @returns {SettingsData}
 */
export function pickSettings(user, budgets) {
  /** @type {Record<string, any>} */
  const u = { ...emptyUserState(), dismissed: {} };
  for (const k of MAPS) u[k] = { ...asMap(user?.[k]) };
  for (const k of extraMaps(asMap(user))) u[k] = { ...user[k] };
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
  for (const k of [...MAPS, ...extraMaps(d.user)]) for (const [id, v] of Object.entries(d.user[k] ?? {})) m.set(`${k}|${id}`, canon(v));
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

/** @param {unknown} a @param {unknown} b */
const sameValue = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * 別の画面が先に保存していても消さないように、この画面で変えたところだけを保存済みの内容に重ねる。
 * 表は1件ずつ、対応付け（links）は明細ごとに比べる。
 * @template {Record<string, any>} T
 * @param {T} base 変える前のこの画面の内容 @param {T} mine 変えた後 @param {any} saved いま保存されている内容 @returns {T}
 */
export function mergeChanges(base, mine, saved) {
  if (!isMap(saved)) return mine;
  /** @type {Record<string, any>} */
  const out = { ...saved };
  for (const k of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    const a = base[k];
    const b = mine[k];
    if (sameValue(a, b)) {
      if (!(k in saved) && b !== undefined) out[k] = b;
    } else if (k === 'links' && Array.isArray(b)) {
      const id = (/** @type {any} */ l) => `${l?.mfId}|${l?.ppId}`;
      const had = new Set((a ?? []).map(id));
      const has = new Set(b.map(id));
      const added = b.filter((l) => !had.has(id(l)));
      const now = new Set(added.map((l) => l?.mfId));
      out[k] = [...(Array.isArray(saved[k]) ? saved[k] : []).filter((/** @type {any} */ l) => (has.has(id(l)) || !had.has(id(l))) && !now.has(l?.mfId)), ...added];
    } else if (isMap(b) && (a === undefined || isMap(a))) {
      const x = { ...asMap(saved[k]) };
      for (const id of new Set([...Object.keys(a ?? {}), ...Object.keys(b)])) {
        if (sameValue(a?.[id], b[id])) continue;
        if (id in b) x[id] = b[id];
        else delete x[id];
      }
      out[k] = x;
    } else if (b === undefined) delete out[k];
    else out[k] = b;
  }
  return /** @type {T} */ (out);
}
