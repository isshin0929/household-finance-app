// 住宅ローンの試算のテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { houseOf, housePeak, reviewMonths, simulateHouse } from '../src/core/house.js';
import { blackPace } from '../src/core/lookback.js';
import { loanRelief } from '../src/core/subs.js';

const near = (a, b, d) => assert.ok(Math.abs(a - b) <= d, `${a} と ${b}`);
const annuity = (v, n, r) => (v * r) / (1 - (1 + r) ** -n);
// 1000万円・20年・2%。返済額は元利均等の式どおり
const PAY = Math.round(annuity(1e7, 240, 0.02 / 12));
const house = { rate: 2, asOf: '2030-12', review: '2036-01', parts: [{ balance: 1e7, pay: PAY, end: '2050-12' }] };

test('住宅ローン：金利が同じなら返済額は変わらず、利息は式どおり', () => {
  assert.deepEqual(reviewMonths(house), ['2036-01', '2041-01', '2046-01']);
  const s = simulateHouse(house, [2, 2, 2]);
  for (const x of s.steps) near(x.pay, PAY, 1);
  near(s.interest, PAY * 240 - 1e7, 100);
  near(s.total - s.interest, 1e7, 1);
  assert.equal(houseOf({ ...house, parts: [] }), null);
  assert.equal(houseOf({ ...house, parts: [{ ...house.parts[0], bonus: 1000 }] }), null);
});

test('住宅ローン：見直しで金利が上がると、残りの年数で返す額に変わる', () => {
  const s = simulateHouse(house, [3, 3, 3]);
  const left = 1e7 * (1 + 0.02 / 12) ** 60 - PAY * (((1 + 0.02 / 12) ** 60 - 1) / (0.02 / 12));
  near(s.steps[1].pay, annuity(left, 180, 0.03 / 12), 1);
  const p = housePeak(s);
  assert.deepEqual([p.month, p.year], ['2036-01', p.pay * 12]);
  assert.equal(housePeak(simulateHouse(house, [2.5, 3, 3.5])).month, '2046-01');
});

test('住宅ローン：上がるのは1.25倍まで。払いきれない分も満期までに払う', () => {
  const s = simulateHouse(house, [12, 12, 12]);
  assert.equal(s.steps[1].pay, Math.floor(PAY * 1.25));
  near(s.total - s.interest, 1e7, 1);
});

test('住宅ローン：賞与分は賞与月だけ払い、2本目は先に終わる', () => {
  const two = { ...house, parts: [{ balance: 1e7, pay: PAY, bonusBalance: 2e6, bonus: Math.round(annuity(2e6, 40, 0.01)), end: '2050-12' }, { balance: 3e6, pay: 16000, end: '2050-06' }] };
  const s = simulateHouse(two, [2, 2, 2]);
  near(s.steps[1].bonus, s.steps[0].bonus, 60); // 利息を月ごとにつけるので少しだけずれる
  near(s.total - s.interest, 1.5e7, 1);
  const u = { loans: { a: { name: '家', amount: PAY + 16000, end: '2050-12', house: two } } };
  assert.deepEqual(loanRelief(u, '2031-01-02').map((x) => [x.month, x.amount]), [['2050-07', 16000], ['2051-01', PAY]]);
});

test('黒字の目標：返済額の変更を残りの月に反映し、払い始めた月の分を二重に数えない', () => {
  const p2 = (n) => String(n).padStart(2, '0');
  const tx = (date, amount, description, type) => ({ account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount, category: type === 'income' ? '収入' : '住宅', subcategory: type === 'income' ? '給与' : 'ローン返済', date, description, type });
  const ledger = (to) => {
    const rows = [];
    for (let i = 1; i <= 24; i++) {
      const y = i > 12 ? 2031 : 2030;
      const d = `${y}-${p2(((i - 1) % 12) + 1)}`;
      if (d <= to) rows.push(tx(`${d}-25`, 100000, '給与', 'income'), tx(`${d}-27`, (y === 2031 ? 88000 : 80000) + (/-(06|12)$/.test(d) ? (y === 2031 ? 92000 : 84000) : 0), 'ローン', 'expense'));
    }
    rows.push(tx(to === '2030-12' ? '2030-12-31' : '2031-04-30', 1, '端数', 'expense'));
    return buildLedger([{ id: 'a', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions: rows }), importedAt: '2031-12-31T00:00:00Z', seq: 0 }], emptyUserState());
  };
  const u = { loans: { a: { name: '家', amount: 88000, bonus: 92000, bonusMonths: ['06', '12'], change: { from: '2031-01', amount: 80000, bonus: 84000 } } } };
  const a = ledger('2030-12');
  const p = blackPace(a, a.transactions, {}, u);
  assert.deepEqual([p.target, p.loanShift], ['2031', -112000]); // 8,000円×12 ＋ 8,000円×2
  const b = ledger('2031-04');
  const q = blackPace(b, b.transactions, {}, u);
  // 1年分の実際：収入120万 − 返済（88,000×12 ＋ 92,000×2）
  near(q.forecast, 1200000 - 88000 * 12 - 92000 * 2, 10);
});
