// サブスクとローンのテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedKeyOf } from '../src/core/analytics.js';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { blackPace } from '../src/core/lookback.js';
import { planReserve } from '../src/core/plans.js';
import { loanLeft, loanRelief, subCandidates, subFrom, subKey, subOf, subStatus, subTotals } from '../src/core/subs.js';
import { diffSettings, pickSettings } from '../src/core/settings-sync.js';

const p2 = (n) => String(n).padStart(2, '0');
const tx = (date, amount, subcategory, description, type = 'expense', category = '趣味・娯楽') => ({ account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount, category, subcategory, date, description, type });
const book = (rows) => buildLedger([{ id: 'a', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions: rows }), importedAt: '2031-12-31T00:00:00Z', seq: 0 }], emptyUserState()).transactions;
const months = (from, n) => Array.from({ length: n }, (_, i) => { const k = from[1] - 1 + i; return `${from[0] + Math.floor(k / 12)}-${p2((k % 12) + 1)}`; });

test('サブスク：合計は月払いと年払いを年に直して足す。壊れた登録は数えない', () => {
  const u = { subs: { a: { name: 'A', amount: 1000, cycle: 'month' }, b: { name: 'B', amount: 6000, cycle: 'year', month: '03' }, c: { name: 'C', amount: 'x', cycle: 'month' }, d: { name: 'D', amount: 100, cycle: 'year' } } };
  assert.deepEqual(subTotals(u), { year: 18000, month: 1500 });
  assert.equal(subKey('NETFLIX.COM'), subKey('マスター国内利用 MZZ ネットフリックス'));
});

test('サブスクの候補：毎月の同額と、1年あけた近い額。ふつうの買い物・登録済み・違うと答えたものは出さない', () => {
  const t = book([
    ...months([2030, 1], 12).map((m, i) => tx(`${m}-21`, 990, '映画・音楽・ゲーム', i % 2 ? 'NETFLIX.COM' : 'ネットフリックス')),
    tx('2029-12-03', 10000, '情報サービス', 'みほん管理'), tx('2030-12-03', 12500, '情報サービス', 'みほん管理'),
    tx('2030-03-06', 30000, '情報サービス', 'SAMPLE SUBSCRIPTION'),
    tx('2030-05-06', 8000, '映画・音楽・ゲーム', 'ゲームの店'), tx('2030-09-06', 2000, '映画・音楽・ゲーム', 'ゲームの店'),
  ]);
  const c = subCandidates({}, t, '2031-01-02');
  assert.deepEqual(c.map((x) => [x.sub.cycle, x.sub.amount, x.sub.month]), [['year', 30000, '03'], ['year', 12500, '12'], ['month', 990, undefined]]);
  const u = { subs: { a: c[2].sub } };
  assert.equal(subCandidates(u, t, '2031-01-02', (k) => k === c[0].key).length, 1);
});

test('サブスクの状態：更新が近い・値上がり・支払いが見当たらない', () => {
  const t = book([tx('2029-12-03', 10000, '情報サービス', 'みほん管理'), tx('2030-12-03', 12500, '情報サービス', 'みほん管理'), ...months([2030, 1], 8).map((m) => tx(`${m}-10`, 500, '情報サービス', 'とまった会')), tx('2030-12-31', 1, '雑費', '端数')]);
  const u = { subs: { a: { name: 'みほん管理', amount: 10000, cycle: 'year', month: '12' }, b: { name: 'とまった会', amount: 500, cycle: 'month' }, c: { name: '明細にない会', amount: 300, cycle: 'month' } } };
  const s = Object.fromEntries(subStatus(u, t, '2030-12-20', '2030-11').map((x) => [x.id, x]));
  assert.deepEqual([s.a.price, s.a.next, s.a.missing], [12500, '2031-12', false]); // 今月分は払ったので次は来年
  assert.deepEqual([s.b.missing, s.c.missing], [true, false]);
  const n = subStatus(u, t, '2031-11-02', '2031-10').find((x) => x.id === 'a');
  assert.deepEqual([n.next, n.soon], ['2031-12', true]);
  // 年払いの更新は、用意するお金に入る
  const r = planReserve(u, t, [], '2031-01-02');
  assert.deepEqual([r.total, r.items[0].sub], [10000, true]);
});

test('ローン：残りの回数と合計、軽くなる時期、黒字の目標', () => {
  const u = { loans: { a: { name: '機器', amount: 4000, end: '2031-06' }, b: { name: '設備', amount: 12000, end: '2031-06' }, c: { name: '屋根', amount: 14000, end: '2032-08' }, d: { name: '家', amount: 80000, bonus: 84000, bonusMonths: ['06', '12'] } } };
  assert.deepEqual(loanLeft(u.loans.a, [], '2031-01-02', fixedKeyOf), { count: 6, total: 24000 });
  assert.equal(loanLeft(u.loans.d, [], '2031-01-02', fixedKeyOf), null);
  assert.deepEqual(loanLeft({ ...u.loans.d, end: '2031-06' }, [], '2031-01-02', fixedKeyOf), { count: 6, total: 564000 });
  const t = book([tx('2031-01-27', 18000, 'ローン返済', '口座振替 サンプル', 'expense', '住宅')]);
  assert.equal(loanLeft({ ...u.loans.a, payer: fixedKeyOf(t[0]) }, t, '2031-01-28', fixedKeyOf).count, 5);
  assert.deepEqual(loanRelief(u, '2031-01-02').map((x) => [x.month, x.amount, x.sum]), [['2031-07', 16000, 16000], ['2032-09', 14000, 30000]]);
  const rows = months([2030, 1], 12).flatMap((m) => [tx(`${m}-25`, 100000, '給与', '給与', 'income', '収入'), tx(`${m}-27`, 120000, 'ローン返済', 'ローン', 'expense', '住宅')]);
  const L = buildLedger([{ id: 'a', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions: [...rows, tx('2030-12-31', 1, '雑費', '端数')] }), importedAt: '2031-01-01T00:00:00Z', seq: 0 }], emptyUserState());
  const p = blackPace(L, L.transactions, {}, u);
  assert.deepEqual([p.target, p.shift, p.loanShift], ['2031', 96000, 96000]); // 7〜12月の16,000円
});

test('明細からサブスクの下書きを作る：月払いと年払い、登録済みの見分け', () => {
  const t = book([
    ...months([2030, 1], 3).map((m) => tx(`${m}-10`, 980, '映画・音楽・ゲーム', 'マスター国内利用 MZZ みほん動画')),
    tx('2029-04-03', 10000, '情報サービス', 'みほん管理'), tx('2030-04-03', 12500, '情報サービス', 'みほん管理'), tx('2030-05-05', 700, '雑費', 'はじめての店'),
  ]);
  const at = (d) => t.find((x) => x.date === d);
  const a = subFrom(at('2030-03-10'), t);
  assert.deepEqual([a.name, a.amount, a.cycle], ['みほん動画', 980, 'month']);
  const b = subFrom(at('2030-04-03'), t);
  assert.deepEqual([b.amount, b.cycle, b.month], [12500, 'year', '04']);
  assert.equal(subFrom(at('2030-05-05'), t).cycle, 'month');
  const u = { subs: { x: { ...a, name: '動画' } } };
  assert.equal(subOf(u, at('2030-01-10'), t)[0], 'x');
  assert.equal(subOf(u, at('2030-04-03'), t), null);
});

test('サブスクとローンは設定と一緒に保存される', () => {
  const a = pickSettings({ subs: { a: { name: 'A', amount: 1, cycle: 'month' } }, loans: { b: { name: 'B', amount: 2 } } }, {});
  assert.equal(diffSettings(a, pickSettings({}, {})), 2);
});
