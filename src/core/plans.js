// @ts-check
/**
 * これからの大きな支払いの予定（DOM 非依存、純関数）。
 * - 確保しておくお金：まだ払っていない予定の合計
 * - 黒字の目標：去年の同じ支払いと入れ替えて、差だけを反映する
 * 支払い済みかどうかは本人が確かめて決める（自動で確定しない）。
 */
import { expenseOf, fixedKeyOf, isCashflow } from './analytics.js';
import { subStatus } from './subs.js';
import { addMonths, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/**
 * @typedef {object} Plan
 * @property {string} name
 * @property {number} amount  円（正の数）
 * @property {string} month   最初の月 YYYY-MM
 * @property {'once'|'year'|'half'} repeat
 * @property {string} [until]  繰り返しの最後の月 YYYY-MM（授業料など。なければずっと続く）
 * @property {'pay'|'budget'} kind  1回の支払い／何回かに分けて使う予算
 * @property {string} [from]        去年の支払いの明細ID（pay）
 * @property {string} [category]    budget の分類
 * @property {string} [subcategory]
 *
 * @typedef {{id: string, plan: Plan, month: string, amount: number, done: string}} PlanItem  done＝支払いの明細ID／'paid'（明細なしで済み）／''
 * @typedef {{plans?: Record<string, any>, planDone?: Record<string, string>, subs?: Record<string, any>}} PlanState
 */

const STEP = { once: 0, year: 12, half: 6 };
/** 払った確認がないまま過ぎた予定を、いつまで残すか（月） */
const OVERDUE_MONTHS = 3;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 壊れた予定を除いて取り出す。 @param {PlanState} u @returns {[string, Plan][]} */
export function planList(u) {
  return Object.entries(u.plans ?? {}).filter(([, p]) => p && typeof p.name === 'string' && Number.isFinite(p.amount) && p.amount > 0 && YM.test(p.month) && (p.until === undefined || YM.test(p.until)) && p.repeat in STEP && (p.kind === 'pay' || p.kind === 'budget'));
}

/** 予定に含まれる月（from〜to）。 @param {Plan} p @param {string} from @param {string} to */
export function planMonths(p, from, to) {
  const out = [];
  const end = p.until && p.until < to ? p.until : to;
  for (let m = p.month; m <= end; m = addMonths(m, STEP[p.repeat])) {
    if (m >= from) out.push(m);
    if (!STEP[p.repeat]) break;
  }
  return out;
}

/** @param {PlanState} u @param {string} from @param {string} to @returns {PlanItem[]} 月の順 */
export function planItems(u, from, to) {
  return planList(u)
    .flatMap(([id, plan]) => planMonths(plan, from, to).map((month) => ({ id, plan, month, amount: plan.amount, done: u.planDone?.[`${id}|${month}`] ?? '' })))
    .sort((a, b) => (a.month === b.month ? b.amount - a.amount : a.month < b.month ? -1 : 1));
}

/** 予算の分類に当たる支出か。 @param {Plan} p @param {Tx} t */
const inBudget = (p, t) => p.kind === 'budget' && isCashflow(t) && t.category === p.category && t.subcategory === p.subcategory;

/**
 * まだ払っていない予定。予算は、今月使った分を引いた残り。過ぎた月の予算は終わったものとする。
 * @param {PlanState} u @param {Tx[]} txs @param {string} today @param {string} to YYYY-MM
 */
export function openPlans(u, txs, today, to) {
  const now = monthOf(today);
  return planItems(u, addMonths(now, -OVERDUE_MONTHS), to).flatMap((x) => {
    if (x.done || (x.plan.kind === 'budget' && x.month < now)) return [];
    const used = x.plan.kind === 'budget' && x.month === now ? txs.reduce((a, t) => (monthOf(t.date) === now && inBudget(x.plan, t) ? a + expenseOf(t) : a), 0) : 0;
    const amount = Math.max(0, x.amount - used);
    return amount ? [{ ...x, amount, overdue: x.month < now }] : [];
  });
}

/** 次に賞与が入る月。この1年に賞与が入った月から決める。記録がなければ空文字。 @param {Tx[]} txs @param {string} today */
export function nextBonus(txs, today) {
  const now = monthOf(today);
  const got = new Set(txs.filter((t) => t.kind === 'income' && !t.oneOff && t.date <= today && monthOf(t.date) >= addMonths(now, -12) && /賞与|ボーナス/.test(`${t.description}${t.merchant}${t.memo ?? ''}`)).map((t) => monthOf(t.date)));
  const months = new Set([...got].map((m) => m.slice(5)));
  for (let m = now, i = 0; i <= 12; i++, m = addMonths(m, 1)) if (months.has(m.slice(5)) && !got.has(m)) return m;
  return '';
}

/**
 * 確保しておくお金。「賞与まで」は賞与の月より前に払う分、「年内」はその年の12月まで（11月からは来年の12月まで）。
 * @param {PlanState} u @param {Tx[]} txs @param {{date: string, categories: {name: string, amount: number}[]}[]} balances @param {string} today
 */
export function planReserve(u, txs, balances, today) {
  const now = monthOf(today);
  const year = String(Number(now.slice(0, 4)) + (Number(now.slice(5)) >= 11 ? 1 : 0));
  // 年払いのサブスクの更新も用意するお金に入れる（去年と同じ支払いなので、黒字の目標には影響しない）
  const subs = subStatus(u, txs, today, '')
    .filter((x) => x.next && x.next <= `${year}-12`)
    .map((x) => ({ id: x.id, plan: /** @type {Plan} */ ({ name: x.sub.name, amount: x.sub.amount, month: x.next, repeat: 'year', kind: 'pay' }), month: x.next, amount: x.sub.amount, done: '', overdue: false, sub: true }));
  const items = [...openPlans(u, txs, today, `${year}-12`).map((x) => ({ ...x, sub: false })), ...subs].sort((a, b) => (a.month === b.month ? b.amount - a.amount : a.month < b.month ? -1 : 1));
  const sum = (/** @type {typeof items} */ xs) => xs.reduce((a, x) => a + x.amount, 0);
  const bonus = nextBonus(txs, today);
  const last = balances[balances.length - 1];
  const cash = last ? last.categories.reduce((a, c) => (/^(普通|定期)預金$|^クレジットカード/.test(c.name) ? a + c.amount : a), 0) : null;
  const toBonus = bonus ? items.filter((x) => x.month < bonus) : [];
  return { year, items, total: sum(items), bonus, toBonus: sum(toBonus), cash, cashDate: last?.date ?? '' };
}

/**
 * 黒字の目標に反映する額。
 * replaced：元の年（r）から除く明細（予定と入れ替える支払い）。left：目標の年の、まだそろっていない月の予定の合計。
 * @param {PlanState} u @param {Tx[]} txs @param {{from: string, to: string}} r 元の年 @param {string} target 目標の年 @param {number} months 明細がそろっている月数
 */
export function planEffect(u, txs, r, target, months) {
  const from = `${target}-01`;
  const to = `${target}-12`;
  const byId = new Map(txs.map((t) => [t.id, t]));
  const seen = `${target}-${String(months).padStart(2, '0')}`; // この月までは実際の明細で数える
  /** 予定に結び付いた支払い（今年の分も含む） @type {Set<string>} */
  const linked = new Set([...planList(u).map(([, p]) => p.from ?? ''), ...Object.values(u.planDone ?? {})]);
  let left = 0;
  /** @type {{plan: Plan, mm: string}[]} */
  const budgets = [];
  for (const x of planItems(u, addMonths(from, -1), addMonths(to, 1))) {
    const t = byId.get(x.done);
    const month = t ? monthOf(t.date) : x.month;
    if (month < from || month > to) continue;
    if (x.plan.kind === 'budget') {
      budgets.push({ plan: x.plan, mm: month.slice(5) });
      if (month > seen) left += x.amount;
    } else if (month > seen || (!x.done && month > addMonths(seen, -OVERDUE_MONTHS))) left += t ? expenseOf(t) : x.amount; // 確認がないまま過ぎた予定は、まだ払っていないものとして数える
  }
  const swap = (/** @type {Tx} */ t) => linked.has(t.id) || budgets.some((b) => t.date.slice(5, 7) === b.mm && inBudget(b.plan, t));
  return { replaced: (/** @type {Tx} */ t) => t.date >= r.from && t.date <= r.to && swap(t), lump: swap, left };
}

/**
 * 予定の支払いらしい明細。前後1か月で、金額が2割以内（去年と同じ店なら5割以内）のものを1件ずつ。
 * @param {PlanState} u @param {Tx[]} txs @param {string} today @param {(txId: string) => boolean} [rejected]
 * @returns {{id: string, month: string, name: string, amount: number, tx: Tx}[]}
 */
export function planMatches(u, txs, today, rejected = () => false) {
  const used = new Set([...planList(u).map(([, p]) => p.from ?? ''), ...Object.values(u.planDone ?? {})]);
  const byId = new Map(txs.map((t) => [t.id, t]));
  const out = [];
  const items = openPlans(u, txs, today, addMonths(monthOf(today), 1)).filter((x) => x.plan.kind === 'pay');
  if (!items.length) return [];
  // 家賃のように毎月出ていく支払いは候補にしない
  /** @type {Map<string, Set<string>>} */
  const often = new Map();
  for (const t of txs) if (t.kind === 'expense' && monthOf(t.date) >= addMonths(monthOf(today), -12)) often.set(fixedKeyOf(t), (often.get(fixedKeyOf(t)) ?? new Set()).add(monthOf(t.date)));
  for (const x of items) {
    const shop = byId.get(x.plan.from ?? '')?.merchant;
    const a = addMonths(x.month, -1);
    const b = addMonths(x.month, 1);
    const gap = (/** @type {Tx} */ t) => Math.abs(expenseOf(t) - x.amount) / x.amount;
    const same = (/** @type {Tx} */ t) => !!shop && t.merchant === shop;
    const hit = txs
      .filter((t) => t.kind === 'expense' && isCashflow(t) && monthOf(t.date) >= a && monthOf(t.date) <= b && !used.has(t.id) && !rejected(t.id) && (same(t) || (often.get(fixedKeyOf(t))?.size ?? 0) <= 3) && gap(t) <= (same(t) ? 0.5 : 0.2))
      .sort((p, q) => Number(same(q)) - Number(same(p)) || gap(p) - gap(q))[0];
    if (!hit) continue;
    used.add(hit.id);
    out.push({ id: x.id, month: x.month, name: x.plan.name, amount: x.amount, tx: hit });
  }
  return out;
}
