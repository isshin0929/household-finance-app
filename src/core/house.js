// @ts-check
/** 変動金利の住宅ローンの試算（DOM 非依存、純関数）。5年ごとに返済額を見直し、増えるのは前の1.25倍まで。金利は見直しの月にだけ変わるものとして計算する。 */
import { addMonths } from './util.js';

/** @typedef {{balance: number, pay: number, bonusBalance?: number, bonus?: number, end: string}} HousePart  残高と返済額（毎月分・賞与分）、end＝満期の月 */
/** @typedef {{rate: number, asOf: string, review: string, parts: HousePart[]}} House  rate＝年利（%）、asOf＝どの月の返済後の残高か、review＝次に返済額を見直す月 */

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const pos = (/** @type {any} */ x) => Number.isFinite(x) && x > 0;
/** 見直しの間隔（月）と、1回に上がる上限 */
const STEP = 60;
const CAP = 1.25;

/** 登録が正しければ返す。 @param {any} h @returns {House|null} */
export function houseOf(h) {
  const part = (/** @type {any} */ p) => p && pos(p.balance) && pos(p.pay) && YM.test(p.end) && p.end > h.asOf && (p.bonus === undefined ? p.bonusBalance === undefined : pos(p.bonus) && pos(p.bonusBalance));
  return h && Number.isFinite(h.rate) && h.rate >= 0 && h.rate <= 20 && YM.test(h.asOf) && YM.test(h.review) && h.review > h.asOf && Array.isArray(h.parts) && h.parts.length && h.parts.every(part) ? h : null;
}

/** 返済額を見直す月の一覧（残り1年を切ってからは見直さない）。 @param {House} h */
export function reviewMonths(h) {
  const end = h.parts.reduce((a, p) => (p.end > a ? p.end : a), '');
  const out = [];
  for (let m = h.review; addMonths(m, 12) <= end; m = addMonths(m, STEP)) out.push(m);
  return out;
}

/** n 回で返し終わる1回分の額。 @param {number} v @param {number} n @param {number} r 1回あたりの利率 */
const annuity = (v, n, r) => (r ? (v * r) / (1 - (1 + r) ** -n) : v / n);

/**
 * 見直しごとの金利を決めたときの返済額と利息。
 * @param {House} h @param {number[]} rates reviewMonths の順の年利（%） @param {string[]} [bonusMonths] 賞与月（01〜12）
 * @returns {{steps: {month: string, rate: number, pay: number, bonus: number}[], interest: number, total: number}} steps の先頭は今の返済額
 */
export function simulateHouse(h, rates, bonusMonths = ['06', '12']) {
  const reviews = reviewMonths(h);
  const start = addMonths(h.asOf, 1);
  const isBonus = (/** @type {string} */ m) => bonusMonths.includes(m.slice(5));
  const lines = h.parts.flatMap((p) => [
    { balance: p.balance, unpaid: 0, pay: p.pay, end: p.end, bonus: false },
    ...(p.bonus && p.bonusBalance ? [{ balance: p.bonusBalance, unpaid: 0, pay: p.bonus, end: p.end, bonus: true }] : []),
  ]);
  const last = lines.reduce((a, l) => (l.end > a ? l.end : a), '');
  const step = (/** @type {string} */ month, /** @type {number} */ rate) => {
    const sum = (/** @type {boolean} */ b) => lines.filter((l) => l.bonus === b && l.end >= month).reduce((a, l) => a + l.pay, 0);
    return { month, rate, pay: sum(false), bonus: sum(true) };
  };
  let rate = h.rate;
  let interest = 0;
  let total = 0;
  const steps = [step(start, rate)];
  for (let m = start; m <= last; m = addMonths(m, 1)) {
    const k = reviews.indexOf(m);
    if (k >= 0) {
      rate = rates[k] ?? rate;
      for (const l of lines) {
        const due = l.balance + l.unpaid;
        if (due <= 0 || l.end < m) continue;
        let n = 0;
        for (let x = m; x <= l.end; x = addMonths(x, 1)) if (!l.bonus || isBonus(x)) n++;
        if (n) l.pay = Math.min(Math.round(annuity(due, n, rate / 100 / (l.bonus ? 2 : 12))), Math.floor(l.pay * CAP));
      }
      steps.push(step(m, rate));
    }
    for (const l of lines) {
      if (l.balance + l.unpaid <= 0) continue;
      const i = (l.balance * rate) / 1200;
      interest += i;
      l.unpaid += i;
      // 満期には残りをすべて払う
      const pay = m === l.end ? l.balance + l.unpaid : !l.bonus || isBonus(m) ? Math.min(l.pay, l.balance + l.unpaid) : 0;
      const toInterest = Math.min(pay, l.unpaid);
      l.unpaid -= toInterest;
      l.balance = Math.max(0, l.balance - (pay - toInterest));
      total += pay;
      if (m === l.end) l.balance = l.unpaid = 0;
    }
  }
  return { steps, interest: Math.round(interest), total: Math.round(total) };
}

/** 今の返済額からいちばん増えるとき（ほぼ同じ額なら早い方）。year＝1年分の増加。 @param {ReturnType<typeof simulateHouse>} s */
export function housePeak(s) {
  const now = s.steps[0];
  const list = s.steps.slice(1).map((x) => ({ month: x.month, pay: x.pay - now.pay, year: (x.pay - now.pay) * 12 + (x.bonus - now.bonus) * 2 }));
  const max = Math.max(...list.map((x) => x.pay));
  return list.find((x) => x.pay >= max - 100) ?? null;
}
