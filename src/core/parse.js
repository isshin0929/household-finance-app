// @ts-check
import { parseCsv } from './csv.js';
import { normText, parseYen } from './util.js';

/**
 * @typedef {{institution_name?: string, name?: string}} MfAccount
 * @typedef {{date: string, amount: number, type: 'income'|'expense', category?: string, subcategory?: string,
 *   description?: string, account?: MfAccount}} MfTransaction
 * @typedef {{date: string, categories: {name: string, amount: number, accounts: {name: string, amount: number}[]}[]}} MfBalance
 * @typedef {{month: string, income: {category_name: string, value_in_jpy: number}[], expenses: {category_name: string, value_in_jpy: number}[]}} MfSummary
 *
 * @typedef {object} PayPayRow
 * @property {string} dateTime  ISO 風 "YYYY-MM-DDTHH:MM:SS"
 * @property {string} date      YYYY-MM-DD
 * @property {number} out       出金金額
 * @property {number} in        入金金額
 * @property {string} content   取引内容
 * @property {string} merchant  取引先
 * @property {string} method    取引方法（原文）
 * @property {string} installment 支払い区分
 * @property {string} user      利用者
 * @property {string} txNo      取引番号
 * @property {string} country   利用国
 * @property {number} foreignOut 海外出金金額
 * @property {string} currency
 *
 * @typedef {{kind: 'mf-transactions', records: MfTransaction[]}
 *   | {kind: 'mf-balances', records: MfBalance[]}
 *   | {kind: 'mf-summaries', records: MfSummary[]}
 *   | {kind: 'mf-holdings', records: object[]}
 *   | {kind: 'paypay-csv', records: PayPayRow[]}} ParsedFile
 */

export const PAYPAY_HEADER = [
  '取引日', '出金金額（円）', '入金金額（円）', '海外出金金額', '通貨', '変換レート（円）',
  '利用国', '取引内容', '取引先', '取引方法', '支払い区分', '利用者', '取引番号',
];

/**
 * ファイル内容から種類を判定して解析する。
 * @param {string} name ファイル名（判定の補助のみ）
 * @param {string} text
 * @returns {ParsedFile}
 */
export function parseFile(name, text) {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseMfJson(trimmed);
  if (trimmed.startsWith('取引日')) return { kind: 'paypay-csv', records: parsePayPayCsv(body) };
  throw new Error(`${name}: 対応していない形式です（マネーフォワードの JSON か PayPay の取引履歴 CSV を選んでください）`);
}

/**
 * Muse 経由の MF コネクタ JSON。素の形と MCP 応答の形（structuredContent）の両方を受け付ける。
 * @param {string} text
 * @returns {ParsedFile}
 */
export function parseMfJson(text) {
  /** @type {any} */
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new Error('JSON として読み込めません');
  }
  const d = obj && typeof obj === 'object' && obj.structuredContent ? obj.structuredContent : obj;
  if (Array.isArray(d?.transactions)) {
    return { kind: 'mf-transactions', records: d.transactions.map(validateMfTx) };
  }
  if (Array.isArray(d?.balances)) {
    for (const b of d.balances) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b?.date) || !Array.isArray(b.categories)) throw new Error('残高データの形式が不正です');
    }
    return { kind: 'mf-balances', records: d.balances };
  }
  if (Array.isArray(d?.household_summaries)) {
    return { kind: 'mf-summaries', records: d.household_summaries };
  }
  if (Array.isArray(d?.holdings)) {
    return { kind: 'mf-holdings', records: d.holdings };
  }
  throw new Error('マネーフォワードのデータ（transactions / balances / household_summaries / holdings）が見つかりません');
}

/** @param {any} t @returns {MfTransaction} */
function validateMfTx(t) {
  if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !Number.isFinite(t.amount) || !['income', 'expense'].includes(t.type)) {
    throw new Error(`明細の形式が不正です: ${JSON.stringify(t).slice(0, 120)}`);
  }
  return t;
}

/**
 * PayPay 取引履歴 CSV（13列、UTF-8 BOM、空欄は「-」、金額はカンマ区切り）。
 * @param {string} text
 * @returns {PayPayRow[]}
 */
export function parsePayPayCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim());
  /** @type {Record<string, number>} */
  const idx = {};
  for (const h of PAYPAY_HEADER) {
    const i = header.indexOf(h);
    if (i < 0) throw new Error(`PayPay CSV に列「${h}」がありません`);
    idx[h] = i;
  }
  const dash = (/** @type {string} */ s) => {
    const t = normText(s);
    return t === '-' ? '' : t;
  };
  return rows.slice(1).map((r, n) => {
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(r[idx['取引日']]?.trim() ?? '');
    if (!m) throw new Error(`${n + 2}行目: 取引日を解釈できません`);
    const date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    const time = `${(m[4] ?? '0').padStart(2, '0')}:${m[5] ?? '00'}:${m[6] ?? '00'}`;
    return {
      dateTime: `${date}T${time}`,
      date,
      out: parseYen(r[idx['出金金額（円）']]),
      in: parseYen(r[idx['入金金額（円）']]),
      foreignOut: Number(String(r[idx['海外出金金額']] ?? '').replace(/,/g, '')) || 0,
      currency: dash(r[idx['通貨']]),
      country: dash(r[idx['利用国']]),
      content: normText(r[idx['取引内容']]),
      merchant: dash(r[idx['取引先']]),
      method: dash(r[idx['取引方法']]),
      installment: dash(r[idx['支払い区分']]),
      user: dash(r[idx['利用者']]),
      txNo: normText(r[idx['取引番号']]),
    };
  });
}

/**
 * 取引方法を支払い手段ごとの金額に分解する。
 * 例: "PayPayポイント (30円), クレジット VISA 0000 (708円)" → {point: 30, credit: 708}
 * 内訳がない場合（"クレジット VISA 0000" など）は total 全額をその手段に割り当てる。
 * @param {string} method
 * @param {number} total
 * @returns {{credit: number, point: number, balance: number, other: number, labels: string[]}}
 */
export function splitPaymentMethod(method, total) {
  const res = { credit: 0, point: 0, balance: 0, other: 0, labels: /** @type {string[]} */ ([]) };
  const parts = [...method.matchAll(/([^,(]+?)\s*\(([\d,]+)円\)/g)].map((m) => ({ name: m[1].trim(), amount: parseYen(m[2]) }));
  const list = parts.length ? parts : [{ name: method.trim(), amount: total }];
  for (const p of list) {
    res[methodClass(p.name)] += p.amount;
    res.labels.push(p.name);
  }
  return res;
}

/**
 * @param {string} name
 * @returns {'credit'|'point'|'balance'|'other'}
 */
export function methodClass(name) {
  if (/ギフト/.test(name)) return 'other';
  if (/ポイント/.test(name)) return 'point';
  if (/クレジット|カード|VISA|Mastercard|JCB/i.test(name)) return 'credit';
  if (/残高/.test(name)) return 'balance';
  return 'other';
}
