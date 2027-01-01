// @ts-check
/** サブスクとローンの登録（DOM 非依存、純関数）。金額は登録した値を正とし、明細は確認のためだけに使う。 */
import { expenseOf, isCashflow } from './analytics.js';
import { addMonths, chainName, monthOf, normText } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {{name: string, amount: number, cycle: 'month'|'year', month?: string, match?: string}} Sub  month＝年払いの更新月（01〜12）、match＝明細の名前 */
/** @typedef {{name: string, amount: number, end?: string, bonus?: number, bonusMonths?: string[], payer?: string}} Loan  end＝最後に払う月、bonus＝賞与月に足す額、payer＝引き落としの明細（fixedKeyOf） */
/** @typedef {{subs?: Record<string, any>, loans?: Record<string, any>}} State */

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const MM = /^(0[1-9]|1[0-2])$/;
const ok = (/** @type {any} */ x) => x && typeof x.name === 'string' && Number.isFinite(x.amount) && x.amount > 0;

/** @param {State} u @returns {[string, Sub][]} */
export const subList = (u) => Object.entries(u.subs ?? {}).filter(([, s]) => ok(s) && (s.cycle === 'month' || (s.cycle === 'year' && MM.test(s.month))));
/** @param {State} u @returns {[string, Loan][]} */
export const loanList = (u) =>
  Object.entries(u.loans ?? {}).filter(([, l]) => ok(l) && (l.end === undefined || YM.test(l.end)) && (l.bonus === undefined || Number.isFinite(l.bonus)) && (l.bonusMonths === undefined || (Array.isArray(l.bonusMonths) && l.bonusMonths.every((/** @type {any} */ m) => MM.test(m)))));

/** 明細によって名前が変わるサービス（英字とカナなど） @type {[RegExp, string][]} */
const ALIAS = [
  [/netflix|ネットフリ/, 'netflix'], [/playstation|プレイステ|psplus/, 'playstation'], [/nintendo|ニンテンド|任天堂/, 'nintendo'],
  [/money-?forward|マネーフォ|マネフォ/, 'moneyforward'], [/googleone/, 'googleone'], [/1password/, '1password'], [/claude/, 'claude'],
  [/audible/, 'audible'], [/spotify/, 'spotify'], [/disney/, 'disney'], [/youtube/, 'youtube'], [/apple(?:music|combill|\.com)/, 'apple'],
];
/** サブスクの照合に使う名前。 @param {string} s */
export function subKey(s) {
  const k = normText(chainName(s)).toLowerCase().replace(/\S*国内利用 (?:[a-z]{2,4} )?|海外利用 \d+ /, '').replace(/利用国[a-z]*$/, '').replace(/[\s*・_]/g, '');
  return ALIAS.find(([re]) => re.test(k))?.[1] ?? k;
}

/** サブスクを月あたり・年あたりに直した合計。 @param {State} u */
export function subTotals(u) {
  const year = subList(u).reduce((a, [, s]) => a + s.amount * (s.cycle === 'month' ? 12 : 1), 0);
  return { year, month: Math.round(year / 12) };
}

/** 年払いの次の更新月（今月を含む）。 @param {Sub} s @param {string} now YYYY-MM */
export function nextRenewal(s, now) {
  const m = `${now.slice(0, 4)}-${s.month}`;
  return m >= now ? m : addMonths(m, 12);
}

/** サブスクの支払いらしい明細（新しい順）。同じ店のほかの買い物を除くため、金額が5割以内のものだけ。 @param {Sub} s @param {Tx[]} txs */
function paidTx(s, txs) {
  const key = s.match || subKey(s.name);
  return txs.filter((t) => t.kind === 'expense' && isCashflow(t) && Math.abs(expenseOf(t) - s.amount) <= s.amount * 0.5 && subKey(t.merchant) === key).sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * 登録したサブスクの状態。
 * price：最後の支払いが登録と違う。missing：払うはずの月に明細がない（一度は明細が見つかったものだけ）。
 * @param {State} u @param {Tx[]} txs @param {string} today @param {string} last 明細がそろっている最後の月
 */
export function subStatus(u, txs, today, last) {
  const now = monthOf(today);
  return subList(u)
    .map(([id, sub]) => {
      const paid = paidTx(sub, txs);
      const latest = paid[0];
      const renewal = sub.cycle === 'year' ? nextRenewal(sub, now) : '';
      const done = sub.cycle === 'year' && renewal === now && !!latest && monthOf(latest.date) >= addMonths(now, -1);
      const next = done ? addMonths(renewal, 12) : renewal;
      // 年払いは、更新月の次の月までそろってから判断する
      const due = sub.cycle === 'month' ? addMonths(last, -1) : addMonths(nextRenewal(sub, addMonths(last, -12)), -1);
      const missing = !!latest && !!last && monthOf(latest.date) < due && (sub.cycle === 'month' || addMonths(due, 2) <= last);
      const amount = latest ? expenseOf(latest) : 0;
      return { id, sub, next, soon: !!next && next <= addMonths(now, 1), latest, price: !missing && latest && Math.abs(amount - sub.amount) > Math.max(1, sub.amount * 0.02) ? amount : 0, missing };
    })
    .sort((a, b) => (b.sub.cycle === 'month' ? b.sub.amount * 12 : b.sub.amount) - (a.sub.cycle === 'month' ? a.sub.amount * 12 : a.sub.amount));
}

/** サブスクらしい分類と名前 */
const SUBSCRIBED = new Set(['情報サービス', '映画・音楽・ゲーム', '書籍', '本', 'その他趣味・娯楽', 'その他通信費', '会費']);
/** 名前が似ていても、会費ではないもの */
const NOT_SUB = /商品券|シヨウヒンケン|ショウヒンケン/;
const NAMED = /subscr|会員|メンバーシップ|ファンクラブ|プレミアム|premium|月額|年額|定期購読/i;

/**
 * 明細から見つけたサブスクの候補。登録済みと、違うと答えたものは出さない。
 * 月払い：直近12か月のうち3か月以上、ほぼ同じ額。年払い：11〜13か月あけて近い額（3割以内）、または名前から会費とわかるもの。
 * @param {State} u @param {Tx[]} txs @param {string} today @param {(key: string) => boolean} [rejected]
 * @returns {{key: string, sub: Sub}[]}
 */
export function subCandidates(u, txs, today, rejected = () => false) {
  const now = monthOf(today);
  const known = new Set(subList(u).map(([, s]) => s.match || subKey(s.name)));
  /** @type {Map<string, Tx[]>} */
  const groups = new Map();
  for (const t of txs) {
    if (t.kind !== 'expense' || !isCashflow(t) || monthOf(t.date) < addMonths(now, -25) || NOT_SUB.test(t.merchant) || !(SUBSCRIBED.has(t.subcategory) || NAMED.test(t.merchant))) continue;
    const k = subKey(t.merchant);
    if (k && !known.has(k) && !rejected(k)) groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const out = [];
  for (const [key, g] of groups) {
    g.sort((a, b) => (a.date < b.date ? 1 : -1));
    const near = (/** @type {Tx} */ a, /** @type {Tx} */ b, /** @type {number} */ r) => Math.abs(expenseOf(a) - expenseOf(b)) <= expenseOf(b) * r;
    const name = chainName(g[0].merchant).replace(/^\S*国内利用 (?:[A-Z]{2,4} )?|^海外利用 \d+ /, '').replace(/利用国.*$/, '').replace(/ 販売: .*$/, '').slice(0, 30);
    const recent = g.filter((t) => monthOf(t.date) >= addMonths(now, -12));
    const monthly = recent.find((x) => monthOf(x.date) >= addMonths(now, -3) && expenseOf(x) >= 100 && new Set(recent.filter((t) => near(t, x, 0.05)).map((t) => monthOf(t.date))).size >= 3);
    if (monthly) {
      out.push({ key, sub: /** @type {Sub} */ ({ name, amount: expenseOf(monthly), cycle: 'month', match: key }) });
      continue;
    }
    const gap = (/** @type {Tx} */ a, /** @type {Tx} */ b) => (Date.parse(a.date) - Date.parse(b.date)) / 864e5;
    const yearly = recent.find((x) => expenseOf(x) >= 1000 && ((g.length <= 2 && NAMED.test(x.merchant)) || (!/^(書籍|本)$/.test(x.subcategory) && g.some((t) => gap(x, t) >= 330 && gap(x, t) <= 400 && near(t, x, 0.3)))));
    if (yearly) out.push({ key, sub: /** @type {Sub} */ ({ name, amount: expenseOf(yearly), cycle: 'year', month: yearly.date.slice(5, 7), match: key }) });
  }
  return out.sort((a, b) => b.sub.amount * (b.sub.cycle === 'month' ? 12 : 1) - a.sub.amount * (a.sub.cycle === 'month' ? 12 : 1));
}

/** その月に払う額。 @param {Loan} l @param {string} ym */
const loanIn = (l, ym) => (l.end && ym > l.end ? 0 : l.amount + (l.bonusMonths?.includes(ym.slice(5)) ? (l.bonus ?? 0) : 0));

/** 残りの回数と合計。今月分をもう払っていれば来月から数える。 @param {Loan} l @param {Tx[]} txs @param {string} today @param {(t: Tx) => string} keyOf */
export function loanLeft(l, txs, today, keyOf) {
  if (!l.end) return null;
  const now = monthOf(today);
  const paid = !!l.payer && txs.some((t) => monthOf(t.date) === now && t.kind === 'expense' && keyOf(t) === l.payer);
  let count = 0;
  let total = 0;
  for (let m = paid ? addMonths(now, 1) : now; m <= l.end; m = addMonths(m, 1)) {
    count++;
    total += loanIn(l, m);
  }
  return { count, total };
}

/** ローンが終わって軽くなる時期（終わる月の次の月ごと）。 @param {State} u @param {string} today */
export function loanRelief(u, today) {
  /** @type {Map<string, {names: string[], amount: number}>} */
  const m = new Map();
  for (const [, l] of loanList(u)) {
    if (!l.end || l.end < monthOf(today)) continue;
    const k = addMonths(l.end, 1);
    const x = m.get(k) ?? { names: [], amount: 0 };
    x.names.push(l.name);
    x.amount += l.amount;
    m.set(k, x);
  }
  let sum = 0;
  return [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, x]) => ({ month, ...x, sum: (sum += x.amount) }));
}

/** 目標の年の、まだそろっていない月のうち、ローンが終わって前の年より減る額。 @param {State} u @param {string} target @param {number} months */
export function loanEffect(u, target, months) {
  let v = 0;
  for (const [, l] of loanList(u)) {
    for (let i = months + 1; i <= 12; i++) {
      const m = `${target}-${String(i).padStart(2, '0')}`;
      if (l.end && m > l.end) v += loanIn(l, addMonths(m, -12));
    }
  }
  return v;
}
