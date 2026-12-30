// 口座間の移動とカードへの支払いを収支から外すテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { summarizeBy } from '../src/core/analytics.js';

const tx = (date, amount, description, type, account = 'サンプル銀行') => ({ account: { institution_name: account, name: account }, amount, category: 'その他', date, description, subcategory: 'その他', type });
const ledger = (transactions, user = {}) => buildLedger([{ id: 'f', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions }), importedAt: '2030-05-01T00:00:00Z', seq: 0 }], { ...emptyUserState(), ...user });
const auto = (L) => L.transactions.filter((t) => t.auto?.active).map((t) => t.description).sort();

test('口座間の移動：同額・逆向き・3日以内・同じ名前の対だけを収支から外す', () => {
  const L = ledger([
    tx('2030-04-01', 50000, '振込I2 テストヤマ タロウ', 'expense'),
    tx('2030-04-03', 50000, 'テストヤマ ハナコ', 'income', '別の銀行'),
    // 名前が違う・日付が離れている・振込と分からない・カードの返品は対象外
    tx('2030-04-10', 20000, '振込 テストヤマ タロウ', 'expense'),
    tx('2030-04-10', 20000, '振込 ベツノヒト', 'income', '別の銀行'),
    tx('2030-04-12', 30000, '振込 テストヤマ タロウ', 'expense'),
    tx('2030-04-16', 30000, '振込 テストヤマ タロウ', 'income', '別の銀行'),
    tx('2030-04-20', 7000, 'テストシヨツプ', 'expense'),
    tx('2030-04-20', 7000, 'テストシヨツプ', 'income', '別の銀行'),
    tx('2030-04-21', 8000, '振込 テストシヨツプ', 'expense', 'テストカード'),
    tx('2030-04-21', 8000, '振込 テストシヨツプ', 'income', 'テストカード'),
    // 「フリコミ」「カード」だけの一致は名前とみなさない
    tx('2030-04-25', 9000, '振込 フリコミ カード', 'expense'),
    tx('2030-04-25', 9000, '振込 フリコミ カード', 'income', '別の銀行'),
  ]);
  assert.deepEqual(auto(L), ['テストヤマ ハナコ', '振込I2 テストヤマ タロウ']);
  const s = summarizeBy(L.transactions, 'year').get('2030');
  assert.deepEqual([s.income, s.expense], [74000, 74000]);
});

test('口座間の移動：同じ銀行の2口座、同じ日に同額が2組あっても1対1で決まり、片方を戻すと対ごと集計に戻る', () => {
  const rows = [
    tx('2030-04-01', 20000, 'サンプル銀行 普通預金(依頼人名:テストヤマ タロウ)', 'expense'),
    tx('2030-04-01', 20000, 'テストヤマ タロウ', 'income'),
    tx('2030-04-01', 20000, '振込 テストヤマ タロウ', 'expense', '別の銀行'),
    tx('2030-04-01', 20000, 'テストヤマ タロウ', 'income'),
  ];
  const L = ledger(rows);
  const act = L.transactions.filter((t) => t.auto?.active);
  assert.equal(act.length, 4);
  for (const t of act) assert.equal(L.byId.get(t.auto.withId).auto.withId, t.id);
  const one = act.find((t) => t.amount > 0);
  const M = ledger(rows, { kindOverrides: { [one.id]: 'expense' } });
  assert.equal(M.transactions.filter((t) => t.auto?.active).length, 2);
  assert.equal(M.byId.get(one.id).kind, 'income');
  assert.equal(M.byId.get(one.auto.withId).kind, 'expense');
  assert.equal(M.byId.get(one.id).auto.active, false);
});

test('カードへの支払い：明細を取り込んでいる期間だけ支出から外し、戻せる', () => {
  const rows = [
    tx('2030-02-10', 3000, 'テスト商店', 'expense', '楽天カード'),
    tx('2030-03-31', 3000, '振込8 ラクテンカ-ド(カ', 'expense'),
    tx('2030-09-30', 5000, '振込8 ラクテンカ-ド(カ', 'expense'), // 前月・前々月の明細がない
    tx('2030-03-27', 4000, '口座振替 オリコ', 'expense'), // カードの明細がない
  ];
  const L = ledger(rows);
  const hit = L.transactions.filter((t) => t.auto?.active);
  assert.deepEqual(hit.map((t) => t.date), ['2030-03-31']);
  assert.equal(summarizeBy(L.transactions, 'year').get('2030').expense, 12000);
  const M = ledger(rows, { kindOverrides: { [hit[0].id]: 'expense' } });
  assert.equal(summarizeBy(M.transactions, 'year').get('2030').expense, 15000);
});
