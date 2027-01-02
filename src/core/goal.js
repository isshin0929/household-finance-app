// @ts-check
/**
 * 黒字の目標を、分類ごとの月の目標に分ける（DOM 非依存、純関数）。
 * 案は「増えた分を前の年の額に戻す」を先に使い、足りない分だけを全体で少しずつ減らす。無理な額は出さない。
 */
import { budgetKey, expenseOf, fixedCostPlan, fixedKeyOf, parseBudgetKey } from './analytics.js';
import { blackPace, lateAccounts } from './lookback.js';
import { addMonths, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/**
 * @typedef {object} GoalRow
 * @property {string} key        目標のキー（budgetKey）
 * @property {string} name
 * @property {number} base       元の期間の月平均
 * @property {number} free       そのうち固定費を除いた額（減らせる分）
 * @property {number|null} prior その1年前の同じ月の平均（比べられなければ null）
 * @property {number|null} saved いま設定している目標
 * @property {number|null} plan  アプリの案（null＝今のまま）
 */

/** 目標の対象にしない分類（毎月決まっている支払いと、内容のわからないもの） */
const SKIP = ['住宅', '保険', '税・社会保障', '未分類', '収入', '振替'];
/** 一覧には出すが、減らす案は出さない分類 */
const KEEP = ['健康・医療', '教養・教育', 'その他'];
/** 中分類に分ける分類（食料品と外食では減らし方が違う） */
const SPLIT = ['食費'];
const MIN_FREE = 3000;
/** たまにしかない大きな支払い。毎月の目標では動かせないので、平均に入れない */
const BIG = 30000;
const BIG_MONTHS = 3;
const STEP = 1000;
/** 前の年の額に戻すときの上限と、全体で減らすときの上限（減らせる分に対する割合） */
const BACK_MAX = 0.3;
const EVEN_MAX = 0.2;
/** 前の年に記録のない支払い方がこの割合を超えたら、前の年と比べない */
const BLIND = 0.1;

/** 目標で減る額。目標が今より多ければ 0。 @param {GoalRow} r @param {number|null} goal */
export const cutOf = (r, goal) => (goal == null ? 0 : Math.max(0, r.base - goal));

/**
 * 月 need 円を減らす案。
 * @param {Omit<GoalRow, 'plan'>[]} rows @param {number} need @returns {(number|null)[]} 目標（null＝今のまま）
 */
export function suggestGoals(rows, need) {
  const auto = rows.map((r) => !KEEP.includes(parseBudgetKey(r.key).category));
  let cuts = rows.map((r, i) => (auto[i] && r.prior != null ? Math.min(Math.max(0, r.base - r.prior), r.free * BACK_MAX) : 0));
  const sum = (/** @type {number[]} */ xs) => xs.reduce((a, b) => a + b, 0);
  const back = sum(cuts);
  if (need <= 0) cuts = cuts.map(() => 0);
  else if (back >= need) cuts = cuts.map((c) => (c * need) / back);
  else {
    const at = (/** @type {number} */ x) => cuts.map((c, i) => (auto[i] ? Math.max(c, rows[i].free * x) : c));
    let lo = 0;
    let hi = EVEN_MAX;
    if (sum(at(hi)) > need) for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (sum(at(mid)) >= need) hi = mid; else lo = mid; }
    cuts = at(hi);
  }
  return rows.map((r, i) => {
    if (cuts[i] >= STEP / 2) return Math.floor((r.base - cuts[i]) / STEP) * STEP;
    // すでにある目標は消さない。今より低い目標は、今の額まで戻す
    return r.saved == null ? null : Math.max(r.saved, Math.ceil(r.base / STEP) * STEP);
  });
}

/**
 * 目標に届かなくなったときの立て直し。今の目標はゆるめず、足りない分だけをさらに少しずつ減らす。
 * @param {Omit<GoalRow, 'plan'>[]} rows @param {number} need 月あたりの必要額（今の目標で減る分も含む） @returns {(number|null)[]}
 */
export function recoverGoals(rows, need) {
  const cuts = rows.map((r) => (r.saved == null ? 0 : Math.max(0, r.base - r.saved)));
  const short = need - cuts.reduce((a, b) => a + b, 0);
  const next = suggestGoals(rows.map((r, i) => ({ ...r, base: r.base - cuts[i], free: Math.max(0, r.free - cuts[i]), prior: null })), short);
  return next.map((g, i) => (g != null && rows[i].saved != null ? Math.min(g, /** @type {number} */ (rows[i].saved)) : g));
}

/** いま設定している目標を守ったときの、その年の収支。 @param {{rows: GoalRow[], same: number, left: number}} p */
export const savedNet = (p) => netWith(p, p.rows.reduce((a, r) => a + cutOf(r, r.saved), 0));

/**
 * @param {import('./ledger.js').Ledger} L @param {Tx[]} txs
 * @param {import('./ledger.js').UserState} u @param {Record<string, number>} budgets
 * @param {number} [amount]  年間でいくら残すか（なければ保存済みの目標、それもなければ 0＝黒字）
 */
export function goalPlan(L, txs, u, budgets, amount) {
  const p = blackPace(L, txs, u.endedCosts, u, amount);
  if (!p) return null;
  const months = p.left;
  const from = monthOf(p.rest.from);
  const before = { from: `${addMonths(from, -12)}-01`, to: `${addMonths(monthOf(p.rest.to), -12)}-31` };
  const old = txs.filter((t) => t.date >= before.from && t.date <= before.to && !t.oneOff);
  const hasOld = !!L.coverage.mf && monthOf(before.from) >= monthOf(L.coverage.mf.from);
  let ppMissing = false;
  for (let m = monthOf(before.from); m <= monthOf(before.to); m = addMonths(m, 1)) if (!L.coverage.paypayMonths.has(m)) ppMissing = true;
  const late = new Set(lateAccounts(txs, monthOf(p.rest.to).slice(0, 4), L.newAccounts).map((a) => a.account));
  // よく行く店は、月の合計がそろっていても固定費とみなさない（月2回までの支払いだけ）
  /** @type {Map<string, number>} */
  const times = new Map();
  for (const t of p.restTxs) if (t.kind === 'expense') times.set(fixedKeyOf(t), (times.get(fixedKeyOf(t)) ?? 0) + 1);
  const fixed = new Set(fixedCostPlan(txs, u.fixedOverrides).items.filter((x) => x.type === 'manual' || (times.get(x.key) ?? 0) <= months * 2).map((x) => x.key));
  /** 支払い先ごとの、払った月 @type {Map<string, Set<string>>} */
  const seen = new Map();
  for (const t of txs) if (t.kind === 'expense' && t.date >= before.from && t.date <= p.rest.to) seen.set(fixedKeyOf(t), (seen.get(fixedKeyOf(t)) ?? new Set()).add(monthOf(t.date)));
  const big = (/** @type {Tx} */ t) => t.category !== '現金・カード' && expenseOf(t) >= BIG && (seen.get(fixedKeyOf(t))?.size ?? 0) <= BIG_MONTHS * 2;
  const keyOf = (/** @type {Tx} */ t) => {
    if (SKIP.includes(t.category) || big(t)) return '';
    if (budgets[t.category] > 0) return t.category;
    const split = SPLIT.includes(t.category) || Object.keys(budgets).some((k) => budgets[k] > 0 && parseBudgetKey(k).sub && parseBudgetKey(k).category === t.category);
    return split && t.subcategory ? budgetKey(t.category, t.subcategory) : t.category;
  };
  /** @type {Map<string, {base: number, free: number, prior: number, blind: number}>} */
  const by = new Map();
  const at = (/** @type {string} */ k) => by.get(k) ?? { base: 0, free: 0, prior: 0, blind: 0 };
  for (const t of p.restTxs) {
    const k = t.oneOff ? '' : keyOf(t);
    const v = k ? expenseOf(t) : 0;
    if (!v) continue;
    const g = at(k);
    g.base += v;
    if (!fixed.has(fixedKeyOf(t))) g.free += v;
    if ((t.source === 'paypay' && ppMissing) || (t.source === 'mf' && late.has(t.account))) g.blind += v;
    by.set(k, g);
  }
  for (const t of old) {
    const g = by.get(keyOf(t));
    if (g) g.prior += expenseOf(t);
  }
  const rows = [...by]
    .map(([key, g]) => {
      const { category, sub } = parseBudgetKey(key);
      const saved = budgets[key] > 0 ? budgets[key] : null;
      return { key, name: sub || category, base: g.base / months, free: Math.max(0, g.free) / months, prior: hasOld && g.blind <= g.base * BLIND ? g.prior / months : null, saved };
    })
    .filter((r) => r.free >= MIN_FREE || r.saved != null)
    .sort((a, b) => b.free - a.free);
  const plan = suggestGoals(rows, p.need);
  const bigs = p.restTxs.filter((t) => !t.oneOff && t.kind === 'expense' && big(t));
  return { ...p, big: { count: bigs.length, total: bigs.reduce((a, t) => a + expenseOf(t), 0) }, rows: rows.map((r, i) => ({ ...r, plan: plan[i] })) };
}

/** 月 cut 円を減らしたときの、その年の収支。 @param {{same: number, left: number}} p @param {number} cut */
export const netWith = (p, cut) => p.same + cut * p.left;
