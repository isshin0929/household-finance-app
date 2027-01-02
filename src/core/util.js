// @ts-check
/** 共通ユーティリティ（ブラウザ / Node 両用、DOM 非依存） */

/**
 * 表示・照合用に文字列を正規化する（全角英数→半角、空白の連続を1つに、前後空白除去）。
 * @param {unknown} s
 */
export function normText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * カードの明細が確定する前だけ付く「◯◯国内利用 ABC」を外した名前（確定の前後で同じ取引先として扱う）。
 * @param {string} s
 */
export const settledName = (s) => s.replace(/^\S*国内利用 (?:[A-Z]{2,4} )?(?=\S)/, '');

/**
 * 取引先・内容から辞書キーを作る（大文字小文字・空白を無視）。
 * @param {unknown} s
 */
export function dictKey(s) {
  return normText(s)
    .toLowerCase()
    .replace(/\(\d{1,2}ガツ\)|\d{1,2}月分/g, '') // 「ソフトバンクM(11ガツ)」等の月表記は同じ取引先として扱う
    .replace(/\s/g, '');
}

/**
 * 「チェーン名 - 店舗名」のチェーン名部分。
 * @param {string} merchant
 */
export function chainName(merchant) {
  const m = normText(merchant);
  const i = m.indexOf(' - ');
  return i >= 0 ? m.slice(0, i).trim() : m;
}

/**
 * "1,234" / "-" / "" を整数円にする。
 * @param {unknown} s
 */
export function parseYen(s) {
  const t = String(s ?? '').trim();
  if (t === '' || t === '-' || t === 'ー') return 0;
  const n = Number(t.replace(/[,，円¥\s]/g, ''));
  if (!Number.isFinite(n)) throw new Error(`金額を解釈できません: ${t}`);
  return Math.round(n);
}

/** @param {string} date YYYY-MM-DD */
export function monthOf(date) {
  return date.slice(0, 7);
}

/**
 * YYYY-MM に月を加算する。
 * @param {string} ym
 * @param {number} delta
 */
export function addMonths(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * 2つの日付 (YYYY-MM-DD) の差（b - a、日数）。
 * @param {string} a
 * @param {string} b
 */
export function dayDiff(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/**
 * from..to の月一覧（両端含む）。
 * @param {string} from YYYY-MM
 * @param {string} to YYYY-MM
 */
export function monthRange(from, to) {
  /** @type {string[]} */
  const out = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** @param {number} n */
export function formatYen(n) {
  const sign = n < 0 ? '-' : '';
  return `${sign}¥${Math.abs(Math.round(n)).toLocaleString('ja-JP')}`;
}

/** @param {number} n 符号付き表示（収入 +、支出 -） */
export function formatSignedYen(n) {
  if (n === 0) return '¥0';
  return (n > 0 ? '+' : '-') + `¥${Math.abs(Math.round(n)).toLocaleString('ja-JP')}`;
}

/**
 * 中央値。
 * @param {number[]} xs
 */
export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * 文字列の SHA-256（16進）。ファイル同一判定に使う。
 * @param {string} text
 */
export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 端末の時計での今日（YYYY-MM-DD）。 */
export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
