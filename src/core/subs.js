// @ts-check
/** サブスクとローンの登録（DOM 非依存、純関数）。金額は登録した値を正とし、明細は確認のためだけに使う。 */
import { expenseOf, isCashflow } from './analytics.js';
import { houseOf } from './house.js';
import { addMonths, chainName, monthOf, normText } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {{name: string, amount: number, cycle: 'month'|'year', month?: string, match?: string}} Sub  month＝年払いの更新月（01〜12）、match＝明細の名前 */
/** @typedef {{name: string, amount: number, end?: string, bonus?: number, bonusMonths?: string[], payer?: string, house?: import('./house.js').House, change?: {from: string, amount: number, bonus?: number}}} Loan  end＝最後に払う月、bonus＝賞与月に足す額、payer＝引き落としの明細（fixedKeyOf）、house＝住宅ローンの残高と金利、change＝from の月より前に払っていた額 */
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

/** ほぼ同じ額か @param {number} a @param {number} b */
const sameYen = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.02);
/**
 * サブスクの支払いらしい明細（新しい順）。同じ店のほかの買い物を除くため、金額が5割以内のものだけ。
 * 登録した額の支払いと並んで出ている別の額は、値上げではなく、同じ店のほかのサブスクとみなして除く。
 * @param {Sub} s @param {Tx[]} txs @param {Sub[]} [all]  登録したサブスクの一覧
 */
function paidTx(s, txs, all = []) {
  const key = s.match || subKey(s.name);
  const others = all.filter((o) => o !== s && (o.match || subKey(o.name)) === key).map((o) => o.amount);
  const off = (/** @type {Tx} */ t) => Math.abs(expenseOf(t) - s.amount);
  const near = txs.filter((t) => t.kind === 'expense' && isCashflow(t) && off(t) <= s.amount * 0.5 && subKey(t.merchant) === key && !others.some((a) => Math.abs(expenseOf(t) - a) < off(t)));
  const exact = near.filter((t) => sameYen(expenseOf(t), s.amount));
  // 値上げなら前の支払いから1回分あく。並んで払っているなら、どこかで半分以内に近づく
  const limit = s.cycle === 'month' ? 20 : 200;
  const beside = near.filter((t) => !exact.includes(t) && exact.some((e) => Math.abs(gap(t, e)) < limit)).map(expenseOf);
  return near.filter((t) => exact.includes(t) || !beside.some((a) => sameYen(expenseOf(t), a))).sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * 登録したサブスクの状態。
 * price：最後の支払いが登録と違う。missing：払うはずの月に明細がない（一度は明細が見つかったものだけ）。
 * @param {State} u @param {Tx[]} txs @param {string} today @param {string} last 明細がそろっている最後の月
 */
export function subStatus(u, txs, today, last) {
  const now = monthOf(today);
  const all = subList(u).map(([, s]) => s);
  return subList(u)
    .map(([id, sub]) => {
      const paid = paidTx(sub, txs, all);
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

/** 明細の店名から、登録に使う短い名前を作る。 @param {string} s */
const subName = (s) => chainName(s).replace(/^\S*国内利用 (?:[A-Z]{2,4} )?|^海外利用 \d+ /, '').replace(/利用国.*$/, '').replace(/ 販売: .*$/, '').slice(0, 30);
/** 何日あいているか @param {Tx} a @param {Tx} b */
const gap = (a, b) => (Date.parse(a.date) - Date.parse(b.date)) / 864e5;

/** この明細の支払いに当たる登録済みのサブスク。 @param {State} u @param {Tx} t @param {Tx[]} txs */
export function subOf(u, t, txs) {
  const list = subList(u);
  const all = list.map(([, s]) => s);
  const key = subKey(t.merchant);
  return list.find(([, s]) => (s.match || subKey(s.name)) === key && paidTx(s, txs, all).some((x) => x.id === t.id)) ?? null;
}

/** 明細からサブスクの下書きを作る。1年ほどあけた近い額だけが見つかれば年払い、ほかは月払い。 @param {Tx} t @param {Tx[]} txs @returns {Sub} */
export function subFrom(t, txs) {
  const key = subKey(t.merchant);
  const gaps = txs.filter((x) => x.id !== t.id && x.kind === 'expense' && subKey(x.merchant) === key && Math.abs(expenseOf(x) - expenseOf(t)) <= expenseOf(t) * 0.3).map((x) => Math.abs(gap(x, t)));
  const year = !gaps.some((d) => d >= 20 && d <= 70) && (gaps.some((d) => d >= 330 && d <= 400) || /年額|年会費|年間/.test(t.merchant));
  return { name: subName(t.merchant), amount: expenseOf(t), cycle: year ? 'year' : 'month', month: t.date.slice(5, 7), match: key };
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
    const name = subName(g[0].merchant);
    const recent = g.filter((t) => monthOf(t.date) >= addMonths(now, -12));
    const monthly = recent.find((x) => monthOf(x.date) >= addMonths(now, -3) && expenseOf(x) >= 100 && new Set(recent.filter((t) => near(t, x, 0.05)).map((t) => monthOf(t.date))).size >= 3);
    if (monthly) {
      out.push({ key, sub: /** @type {Sub} */ ({ name, amount: expenseOf(monthly), cycle: 'month', match: key }) });
      continue;
    }
    const yearly = recent.find((x) => expenseOf(x) >= 1000 && ((g.length <= 2 && NAMED.test(x.merchant)) || (!/^(書籍|本)$/.test(x.subcategory) && g.some((t) => gap(x, t) >= 330 && gap(x, t) <= 400 && near(t, x, 0.3)))));
    if (yearly) out.push({ key, sub: /** @type {Sub} */ ({ name, amount: expenseOf(yearly), cycle: 'year', month: yearly.date.slice(5, 7), match: key }) });
  }
  return out.sort((a, b) => b.sub.amount * (b.sub.cycle === 'month' ? 12 : 1) - a.sub.amount * (a.sub.cycle === 'month' ? 12 : 1));
}

/** 返済額と終わる月（2本立ての住宅ローンは1本ずつ）。 @param {Loan} l @returns {{amount: number, bonus: number, end?: string}[]} */
const pieces = (l) => houseOf(l.house)?.parts.map((p) => ({ amount: p.pay, bonus: p.bonus ?? 0, end: p.end })) ?? [{ amount: l.amount, bonus: l.bonus ?? 0, end: l.end }];
/** その月に払う額。 @param {Loan} l @param {string} ym */
function loanIn(l, ym) {
  const extra = l.bonusMonths?.includes(ym.slice(5)) ? 1 : 0;
  const c = l.change;
  if (c && YM.test(c.from) && Number.isFinite(c.amount) && ym < c.from) return c.amount + extra * (c.bonus ?? 0);
  return pieces(l).reduce((a, p) => a + (p.end && ym > p.end ? 0 : p.amount + extra * p.bonus), 0);
}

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
    for (const p of pieces(l)) {
      if (!p.end || p.end < monthOf(today)) continue;
      const k = addMonths(p.end, 1);
      const x = m.get(k) ?? { names: [], amount: 0 };
      const name = l.end && p.end < l.end ? `${l.name}の1本` : l.name;
      if (!x.names.includes(name)) x.names.push(name);
      x.amount += p.amount;
      m.set(k, x);
    }
  }
  let sum = 0;
  return [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, x]) => ({ month, ...x, sum: (sum += x.amount) }));
}

/** 目標の年の from〜to 月に払うローンが、前の年の同じ月より減る額（返済額が上がればマイナス）。 @param {State} u @param {string} target @param {number} from @param {number} to */
export function loanEffect(u, target, from, to) {
  let v = 0;
  for (const [, l] of loanList(u)) {
    for (let i = from; i <= to; i++) {
      const m = `${target}-${String(i).padStart(2, '0')}`;
      v += loanIn(l, addMonths(m, -12)) - loanIn(l, m);
    }
  }
  return v;
}
