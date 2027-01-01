// @ts-check
/**
 * お店ランキングの計算（DOM 非依存、純関数）。
 * PayPay とカードで店名の書き方が違うため、書き方の揺れを吸収し、残りは本人がまとめた指定（storeAliases）を使う。
 */
import { expenseOf, fixedCostPlan, fixedKeyOf } from './analytics.js';
import { isAmazonItem } from './amazon.js';
import { chainName, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */

const SMALL = 'ァィゥェォッャュョヮ';
const BIG = 'アイウエオツヤユヨワ';

/** 決済サービスが前後に付ける文字を外した店名。 @param {string} merchant @param {boolean} [paypay]  PayPay の店名（書き方が整っている）か */
export function storeLabel(merchant, paypay = false) {
  let s = chainName(merchant).replace(/^\S*国内利用 (?:[A-Z]{2,4} )?/, '');
  if (/^ETCカード売上/.test(s)) return '高速道路（ETC）';
  if (/^楽天SP\s/.test(s)) s = s.replace(/^楽天SP\s+/, '').replace(/\s+\d{6}$/, '').replace(/\s*アプリ$/, '').replace(/^楽天ペイ・/, '');
  if (s === '楽天ペイ加盟店') return '楽天ペイ（店名なし）';
  s = s
    .replace(/利用国[A-Z]{3}$/, '')
    .replace(/\/NFC$/i, '')
    .replace(/[*]+$/, '')
    .replace(/\s+\d{6}$/, '')
    .replace(/\s*モバイルオーダー$/, '')
    .trim();
  if (!paypay) s = s.replace(/(?<=[ァ-ヶー])-/g, 'ー'); // カードの明細は長音が「-」になる
  return (s.length > 4 ? s.replace(/グループ$/, '') : s) || chainName(merchant);
}

/** 照合用の形（小書きのカナ・大文字小文字・記号を無視）。 @param {string} label */
const fold = (label) => label.toLowerCase().replace(/[ァィゥェォッャュョヮ]/g, (c) => BIG[SMALL.indexOf(c)]).replace(/[\s・.,_()（）'’!&\-]/g, '');
/** 長音も無視した、店のキー。 @param {string} label */
export const storeKey = (label) => fold(label).replace(/ー/g, '') || label;

/** お店での支払いではないもの（いつも除く）：現金・電子マネーへの入金、カードの引き落とし、個人への送金 @param {Tx} t */
const notStore = (t) => t.category === '現金・カード' || t.subcategory === '個人への送金' || t.origType === '送った金額';
const BILL_CATS = new Set(['住宅', '水道・光熱費', '保険', '税・社会保障', '通信費']);
const BILL_SUBS = new Set(['学費', '塾', '自動車ローン', '寄付金', '事業投資', '事業経費']);
/** 固定費のほかに、お店の買い物と分けて扱う請求 @param {Tx} t */
const isBill = (t) => BILL_CATS.has(t.category) || BILL_SUBS.has(t.subcategory) || (t.source === 'mf' && /^(口座振替|振込|自払|税金|学費)|普通預金|チャージ$/.test(t.description));

/** 絞り込みに使う種類。食費だけは中分類（食料品・外食など）で分ける。 @param {Tx} t */
export const storeGenre = (t) => (t.category === '食費' ? t.subcategory || '食費' : t.category);

/**
 * @typedef {{key: string, name: string, total: number, count: number, rows: Tx[]}} Store
 */

/**
 * 明細 → 店のキーと名前。全期間の明細から作るので、期間を変えても同じ店は同じ名前になる。
 * @param {Tx[]} txs @param {Record<string, string>} [aliases]  店のキー → まとめ先のキー
 */
export function storeIndex(txs, aliases = {}) {
  /** @type {Map<string, {label: string, key: string, paypay: boolean, n: number}>} 元の取引先名 → 情報 */
  const byMerchant = new Map();
  for (const t of txs) {
    if ((t.kind !== 'expense' && t.kind !== 'refund') || notStore(t)) continue;
    const x = byMerchant.get(t.merchant);
    if (x) {
      x.n++;
      x.paypay ||= t.source === 'paypay';
      continue;
    }
    // Amazon の商品明細は取引先が商品名なので、1つの店にまとめる
    const label = isAmazonItem(t) ? 'Amazon.co.jp' : storeLabel(t.merchant, t.source === 'paypay');
    byMerchant.set(t.merchant, { label, key: storeKey(label), paypay: t.source === 'paypay', n: 1 });
  }
  // カードの明細は「店名＋支店名」がつながって書かれるので、PayPay の店名で始まるものは同じ店とみなす
  const chains = [...new Set([...byMerchant.values()].filter((x) => x.paypay).map((x) => fold(x.label)))].filter((k) => k.length >= 4).sort((a, b) => b.length - a.length);
  const known = new Set(chains.map((c) => c.replace(/ー/g, '')));
  for (const x of byMerchant.values()) {
    if (x.paypay || known.has(x.key)) continue;
    const f = fold(x.label);
    const c = chains.find((k) => f.startsWith(k));
    if (c) x.key = c.replace(/ー/g, '');
  }
  /** @param {string} key */
  const resolve = (key) => {
    const seen = new Set();
    while (aliases[key] && !seen.has(key)) {
      seen.add(key);
      key = aliases[key];
    }
    return key;
  };
  /** @type {Map<string, {name: string, score: number}>} 名前は PayPay の書き方、なければ回数の多い書き方 */
  const names = new Map();
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const x of byMerchant.values()) {
    const id = `${x.key}|${x.label}`;
    seen.set(id, (seen.get(id) ?? 0) + x.n);
  }
  for (const x of byMerchant.values()) {
    const score = (storeKey(x.label) === x.key ? 1e9 : 0) + (x.paypay ? 1e6 : 0) + (seen.get(`${x.key}|${x.label}`) ?? 0);
    const cur = names.get(x.key);
    if (!cur || score > cur.score) names.set(x.key, { name: x.label, score });
  }
  return {
    /** @param {Tx} t */
    keyOf: (t) => resolve(byMerchant.get(t.merchant)?.key ?? storeKey(storeLabel(t.merchant, t.source === 'paypay'))),
    /** @param {string} key */
    nameOf: (key) => names.get(key)?.name ?? key,
    /** お店として数える明細か @param {Tx} t */
    has: (t) => byMerchant.has(t.merchant) && !notStore(t),
    resolve,
  };
}

/**
 * ランキングの対象の明細。
 * @param {Tx[]} txs
 * @param {{from: string, to: string, source: ''|'mf'|'paypay', bills: boolean, fixedOverrides?: Record<string, 'include'|'exclude'>}} o  bills = 固定費や請求も含める
 */
export function storeTx(txs, o) {
  const manual = o.fixedOverrides ?? {};
  /** @type {Set<string>} */
  const fixed = new Set();
  if (!o.bills) {
    // 毎月通う店も合計が同じくらいだと固定費に見えるため、月に1回ほどの同額の支払いだけを外す（食費は外さない）
    /** @type {Map<string, {n: number, months: Set<string>}>} */
    const seen = new Map();
    for (const t of txs) {
      if (t.kind !== 'expense') continue;
      const k = fixedKeyOf(t);
      const x = seen.get(k) ?? { n: 0, months: new Set() };
      x.n++;
      x.months.add(monthOf(t.date));
      seen.set(k, x);
    }
    for (const x of fixedCostPlan(txs, manual).items) {
      const c = seen.get(x.key);
      if (manual[x.key] === 'include' || (x.type === 'fixed' && x.category !== '食費' && c && c.n / c.months.size <= 1.5)) fixed.add(x.key);
    }
  }
  return txs.filter(
    (t) => (t.kind === 'expense' || t.kind === 'refund') && t.date >= o.from && t.date <= o.to && (!o.source || t.source === o.source) && !notStore(t) && (o.bills || (!isBill(t) && !fixed.has(fixedKeyOf(t)))),
  );
}

/**
 * 店ごとの合計と回数（返金は合計から引き、回数には数えない）。
 * @param {Tx[]} list @param {ReturnType<typeof storeIndex>} index @param {'total'|'count'} by
 * @returns {Store[]}
 */
export function storeRanking(list, index, by) {
  /** @type {Map<string, Store>} */
  const m = new Map();
  for (const t of list) {
    const key = index.keyOf(t);
    const s = m.get(key) ?? { key, name: index.nameOf(key), total: 0, count: 0, rows: [] };
    s.total += expenseOf(t);
    if (t.kind === 'expense') s.count++;
    s.rows.push(t);
    m.set(key, s);
  }
  const other = by === 'total' ? 'count' : 'total';
  return [...m.values()].filter((s) => s.total > 0 && s.count > 0).sort((a, b) => b[by] - a[by] || b[other] - a[other]);
}
