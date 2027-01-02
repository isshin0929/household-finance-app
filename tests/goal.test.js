import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutOf, goalPlan, netWith, recoverGoals, savedNet, suggestGoals } from '../src/core/goal.js';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { diffSettings, pickSettings } from '../src/core/settings-sync.js';

const row = (key, base, prior, o = {}) => ({ key, name: key, base, free: base, prior, saved: null, ...o });
const total = (rows, goals) => rows.reduce((a, r, i) => a + cutOf(r, goals[i]), 0);

test('目標の案：増えた分を前の年に戻すだけで足りれば、ほかの費目は減らさない', () => {
  const rows = [row('趣味・娯楽', 50000, 38000), row('日用品', 40000, 40000)];
  const g = suggestGoals(rows, 10000);
  assert.deepEqual(g, [40000, null]);
});

test('目標の案：足りない分は全体で少しずつ。医療・教育は減らさず、減らしすぎない', () => {
  const rows = [row('趣味・娯楽', 50000, 45000), row('日用品', 50000, null), row('健康・医療', 30000, 10000)];
  const g = suggestGoals(rows, 15000);
  assert.ok(total(rows, g) >= 15000);
  assert.equal(g[2], null);
  const far = suggestGoals(rows, 90000);
  assert.deepEqual(far, [40000, 40000, null]); // 2割まで。足りないことは画面で伝える
});

test('目標の案：固定費の分は減らす額に入れない。必要がなければ今のまま、設定済みの目標は消さない', () => {
  assert.deepEqual(suggestGoals([row('通信費', 20000, null, { free: 5000 })], 90000), [19000]);
  assert.deepEqual(suggestGoals([row('日用品', 40000, 30000), row('食費', 50000, null, { saved: 60000 })], 0), [null, 60000]);
});

test('年間で残す額は設定と一緒に保存される', () => {
  const a = pickSettings({ surplusGoals: { 2031: 300000 } }, {});
  assert.equal(a.user.surplusGoals['2031'], 300000);
  assert.equal(diffSettings(a, pickSettings({}, {})), 1);
});

/** 2029〜2030年の架空の明細。 @param {(y: number, m: string) => any[]} f */
const book = (f) => {
  const transactions = [2029, 2030].flatMap((y) => Array.from({ length: 12 }, (_, i) => f(y, `${y}-${String(i + 1).padStart(2, '0')}`)).flat());
  return buildLedger([{ id: 'a', name: 'mf-transactions-2030-12-31.json', text: JSON.stringify({ currency: 'JPY', transactions }), importedAt: '2031-01-01T00:00:00Z', seq: 1 }], emptyUserState());
};
const mf = (date, amount, category, subcategory, description, type = 'expense') => ({ account: { institution_name: '見本銀行', name: '見本銀行' }, amount, category, subcategory, date, description, type });

test('黒字の目標：よく行く店は減らせる費目、月1回の同額は固定費、大きな支払いは分ける', () => {
  const L = book((y, m) => [
    mf(`${m}-25`, 200000, '収入', '給与', '見本の給与', 'income'),
    mf(`${m}-27`, 120000, '住宅', '家賃・地代', '見本不動産'),
    ...[3, 8, 13, 18, 23].map((d) => mf(`${m}-${String(d).padStart(2, '0')}`, y === 2030 ? 20000 : 16000, '食費', '食料品', 'みどりスーパー')),
    mf(`${m}-10`, 9000, '通信費', '情報サービス', '見本の回線'),
    ...(m === '2030-06' ? [mf('2030-06-15', 240000, '特別な支出', '家具・家電', '見本電器')] : []),
  ]);
  const p = goalPlan(L, L.transactions, emptyUserState(), {});
  assert.equal(p.target, '2031');
  assert.equal(p.same, 12 * (200000 - 120000 - 100000 - 9000) - 240000);
  assert.deepEqual(p.rows.map((r) => [r.key, r.base, r.free, r.prior]), [['食費::食料品', 100000, 100000, 80000]]);
  assert.deepEqual(p.big, { count: 1, total: 240000 });
  assert.equal(netWith(p, 49000), 0);
  // 残す額を上げると、その分だけ月の必要額が増える
  assert.equal(goalPlan(L, L.transactions, emptyUserState(), {}, 120000).need, 59000);
  assert.equal(goalPlan(L, L.transactions, { ...emptyUserState(), surplusGoals: { 2031: 120000 } }, {}).need, 59000);
});

test('立て直し：今の目標はゆるめず、足りない分だけさらに下げる。足りていれば変えない', () => {
  const rows = [row('趣味・娯楽', 50000, 48000, { saved: 30000 }), row('日用品', 50000, 50000), row('健康・医療', 30000, 10000)];
  assert.deepEqual(recoverGoals(rows, 20000), [30000, null, null]);
  const g = recoverGoals(rows, 30000);
  assert.ok(total(rows, g) >= 30000 && g[0] <= 30000 && g[1] < 50000);
  assert.equal(g[2], null);
  assert.equal(savedNet({ rows, same: -100000, left: 6 }), 20000);
});

test('突発の支出は残りの月に割り振られ、赤字の上限を目標にもできる', () => {
  const year = (extra) => {
    const transactions = [2029, 2030, 2031].flatMap((y) => Array.from({ length: y === 2031 ? 6 : 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`)).flatMap((m) => [mf(`${m}-01`, 200000, '収入', '給与', '見本の給与', 'income'), mf(`${m}-27`, 200000, '住宅', '家賃・地代', '見本不動産')]);
    if (extra) transactions.push(mf('2031-06-10', extra, '特別な支出', '家具・家電', '見本電器'));
    return buildLedger([{ id: 'a', name: 'mf-transactions-2031-06-30.json', text: JSON.stringify({ currency: 'JPY', transactions }), importedAt: '2031-07-01T00:00:00Z', seq: 1 }], emptyUserState());
  };
  const plan = (L, n) => goalPlan(L, L.transactions, emptyUserState(), {}, n);
  assert.equal(plan(year(0)).need, 0);
  assert.equal(plan(year(60000)).need, 10000);
  assert.equal(plan(year(60000), -60000).need, 0);
});
