// 大きな支払いの予定のテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { blackPace } from '../src/core/lookback.js';
import { nextBonus, openPlans, planMatches, planMonths, planReserve } from '../src/core/plans.js';
import { diffSettings, pickSettings } from '../src/core/settings-sync.js';

const p2 = (n) => String(n).padStart(2, '0');
const tx = (date, amount, category, subcategory, description, type = 'expense') => ({ account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount, category, subcategory, date, description, type });
/** 2030年は毎月1万円の赤字＋車検6万・授業料20万（10月）・旅行5万（8月）。賞与は6月と12月 */
function book(to, extra = []) {
  const rows = [];
  for (let y = 2030; y <= 2031; y++) for (let m = 1; m <= 12; m++) {
    const d = `${y}-${p2(m)}`;
    if (d > to) break;
    rows.push(tx(`${d}-25`, 200000, '収入', '給与', 'サンプル社 給与', 'income'), tx(`${d}-27`, 210000, '住宅', '家賃・地代', 'サンプル不動産'));
    if (m === 6 || m === 12) rows.push(tx(`${d}-10`, 1000, '収入', '一時所得', 'サンプル社 賞与', 'income'));
  }
  rows.push(tx('2030-08-10', 60000, '自動車', '車検', 'テスト車検'), tx('2030-10-08', 200000, '教養・教育', '学費', 'テスト大学'), tx('2030-08-15', 50000, '趣味・娯楽', '旅行', 'テスト旅行'), ...extra);
  rows.push(tx(`${to}-28`, 1, 'その他', '雑費', '端数'));
  const last = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5)), 0)).getUTCDate();
  rows.push(tx(`${to}-${last}`, 1, 'その他', '雑費', '端数2'));
  return buildLedger([{ id: 'a', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions: rows }), importedAt: '2031-12-31T00:00:00Z', seq: 0 }], emptyUserState());
}
const id = (L, name) => L.transactions.find((t) => t.description === name).id;
const plan = (o) => ({ name: 'よてい', amount: 200000, month: '2031-10', repeat: 'year', kind: 'pay', ...o });

test('予定の月：1回・毎年・半年ごと', () => {
  assert.deepEqual(planMonths(plan({ repeat: 'once', month: '2031-04' }), '2031-01', '2033-12'), ['2031-04']);
  assert.deepEqual(planMonths(plan({ repeat: 'half', month: '2031-04' }), '2031-05', '2032-04'), ['2031-10', '2032-04']);
  assert.deepEqual(planMonths(plan({ month: '2031-04' }), '2032-01', '2033-12'), ['2032-04', '2033-04']);
});

test('一定期間の繰り返し：最後の月で終わり、次の年の目標からも外れる', () => {
  const study = plan({ month: '2031-04', repeat: 'half', until: '2031-10' });
  assert.deepEqual(planMonths(study, '2031-01', '2035-12'), ['2031-04', '2031-10']);
  assert.deepEqual(planMonths(plan({ month: '2031-04', until: '2031-04' }), '2031-01', '2035-12'), ['2031-04']);
  const pay = (date, description) => tx(date, 200000, '教養・教育', '学費', description);
  const L = book('2031-12', [pay('2031-04-08', '前期分'), pay('2031-10-08', '後期分')]);
  const planDone = { 'x|2031-04': id(L, '前期分'), 'x|2031-10': id(L, '後期分') };
  const shift = (p) => blackPace(L, L.transactions, {}, { plans: { x: p }, planDone }).shift;
  assert.equal(shift(study), 400000); // 2031年に払った2回分が、2032年はなくなる
  assert.equal(shift({ ...study, until: '2032-04' }), 200000);
  assert.equal(shift({ ...study, until: undefined }), 0);
  assert.equal(openPlans({ plans: { x: { ...study, until: 'だめ' } } }, [], '2031-01-02', '2031-12').length, 0);
});

test('黒字の目標：去年と同じ支払いは影響なし、増えた分だけ重くなる。今年はない支払いは軽くなる', () => {
  const L = book('2030-12');
  const pace = (plans, ended = {}) => blackPace(L, L.transactions, ended, { plans, planDone: {} });
  const a = pace({});
  assert.equal(a.target, '2031');
  assert.equal(a.shift, 0);
  const from = id(L, 'テスト大学');
  assert.equal(pace({ x: plan({ from }) }).shift, 0);
  assert.equal(pace({ x: plan({ from, month: '2031-04', repeat: 'half' }) }).shift, -200000);
  assert.equal(pace({ x: plan({ amount: 30000, repeat: 'once' }) }).shift, -30000);
  const b = pace({ x: plan({ from, month: '2031-04', repeat: 'half' }) }, { [id(L, 'テスト車検')]: 'yes' });
  assert.equal(b.shift, -140000);
  assert.equal(Math.round((b.need - a.need) * 12), 140000);
  // 使う予算は、去年の同じ月の同じ分類と入れ替える
  const trip = { kind: 'budget', category: '趣味・娯楽', subcategory: '旅行', amount: 80000, repeat: 'once' };
  assert.equal(pace({ x: plan({ ...trip, month: '2031-08' }) }).shift, -30000);
  assert.equal(pace({ x: plan({ ...trip, month: '2031-05' }) }).shift, -80000);
  // 壊れた予定は数えない
  assert.equal(pace({ x: { name: 'だめ', amount: 'x', month: '2031-04', repeat: 'year', kind: 'pay' }, y: null }).shift, 0);
});

test('黒字の目標：払ったあとも二重に数えない', () => {
  const pay = tx('2031-04-08', 210000, '教養・教育', '学費', 'テスト大学 前期');
  const from = (L) => id(L, 'テスト大学');
  const need = (L, planDone) => { const p = blackPace(L, L.transactions, {}, { plans: { x: plan({ from: from(L), month: '2031-04', repeat: 'half' }) }, planDone }); return Math.round(p.need * p.left); };
  const m3 = book('2031-03');
  const m4 = book('2031-04', [pay]);
  const done = { 'x|2031-04': id(m4, 'テスト大学 前期') };
  // 3月まで：1年の不足は元と同じ。4月に予定より1万円多く払った分だけ増える
  const before = need(m3, {});
  assert.ok(Math.abs(need(m4, done) - before - 10000) < 10, `${need(m4, done)} ${before}`);
  // 予定より早く、3月に払った場合も1回だけ
  const early = book('2031-03', [{ ...pay, date: '2031-03-28' }]);
  assert.ok(Math.abs(need(early, { 'x|2031-04': id(early, 'テスト大学 前期') }) - before - 10000) < 10);
  // 次の年の目標では、払った明細を元の年から除き、次の予定と入れ替える
  const y = book('2031-12', [pay, { ...pay, date: '2031-10-08', amount: 200000, description: 'テスト大学 後期' }]);
  const p = blackPace(y, y.transactions, {}, { plans: { x: plan({ from: from(y), month: '2031-04', repeat: 'half' }) }, planDone: { 'x|2031-04': id(y, 'テスト大学 前期'), 'x|2031-10': id(y, 'テスト大学 後期') } });
  assert.equal(p.target, '2032');
  assert.equal(p.shift, 10000);
});

test('確保しておくお金：賞与の前までと年内、預金からカードの未払いを引いた額', () => {
  const L = book('2030-12');
  const u = { plans: { a: plan({ month: '2031-04', repeat: 'half' }), b: plan({ name: '税', amount: 110000, month: '2031-04' }), c: plan({ amount: 50000, month: '2031-06', repeat: 'once' }) }, planDone: {} };
  const balances = [{ date: '2030-12-31', categories: [{ name: '普通預金', amount: 900000 }, { name: '投資信託', amount: 500000 }, { name: 'その他預金', amount: 7000 }, { name: 'クレジットカード利用残高', amount: -100000 }] }];
  const r = planReserve(u, L.transactions, balances, '2031-01-02');
  assert.deepEqual([r.year, r.bonus, r.toBonus, r.total, r.cash], ['2031', '2031-06', 310000, 560000, 800000]);
  assert.equal(nextBonus(L.transactions, '2030-12-20'), '2031-06');
  assert.equal(nextBonus([], '2031-01-02'), '');
  // 済んだ予定は外れ、過ぎた予定は確かめるまで残る
  const late = openPlans({ ...u, planDone: { 'a|2031-04': 'paid' } }, [], '2031-05-10', '2031-12');
  assert.deepEqual(late.map((x) => [x.id, x.month, x.overdue]), [['b', '2031-04', true], ['c', '2031-06', false], ['a', '2031-10', false]]);
  // 予算は今月使った分を引いた残り。月が過ぎたら終わり
  const trip = { plans: { t: plan({ kind: 'budget', category: '趣味・娯楽', subcategory: '旅行', amount: 80000, month: '2030-08', repeat: 'once' }) } };
  assert.equal(openPlans(trip, L.transactions, '2030-08-20', '2030-12')[0].amount, 30000);
  assert.equal(openPlans(trip, L.transactions, '2030-09-01', '2030-12').length, 0);
});

test('支払いの照合：近い明細を1件だけ出し、違うと答えたものと結び付け済みは出さない', () => {
  const L = book('2031-04', [tx('2031-04-08', 210000, '教養・教育', '学費', 'テスト大学'), tx('2031-04-09', 90000, '教養・教育', '学費', '別の支払い')]);
  const from = L.transactions.find((t) => t.date === '2030-10-08').id;
  const hit = L.transactions.find((t) => t.date === '2031-04-08').id;
  const u = { plans: { x: plan({ from, month: '2031-04', repeat: 'half' }) }, planDone: {} };
  assert.deepEqual(planMatches(u, L.transactions, '2031-04-30').map((m) => [m.id, m.month, m.tx.id]), [['x', '2031-04', hit]]);
  assert.deepEqual(planMatches(u, L.transactions, '2031-04-30', (t) => t === hit), []);
  assert.deepEqual(planMatches({ ...u, planDone: { 'x|2031-04': hit } }, L.transactions, '2031-04-30'), []);
});

test('予定は設定と一緒に保存される', () => {
  const a = pickSettings({ plans: { x: plan({}) }, planDone: { 'x|2031-10': 'paid' } }, {});
  assert.equal(a.user.plans.x.amount, 200000);
  assert.equal(diffSettings(a, pickSettings({}, {})), 2);
});
