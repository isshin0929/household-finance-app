// Amazon の商品明細と請求の突き合わせ（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { amazonHint } from '../src/core/amazon.js';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { storeIndex } from '../src/core/stores.js';

const row = (date, amount, description, type, account, category = '未分類') => ({ account: { institution_name: account, name: account }, amount, category, subcategory: category, date, description, type });
const item = (date, amount, name, category) => row(date, amount, name, 'expense', 'Amazon.co.jp', category);
const off = (date, amount) => row(date, amount, 'Amazonポイント', 'income', 'Amazon.co.jp');
const bill = (date, amount, name = 'AMAZON.CO.JP') => row(date, amount, name, 'expense', 'テストカード', '日用品');
const file = (transactions, seq = 0, name = 'mf-2030-transactions.json') => ({ id: `f${seq}`, name, text: JSON.stringify({ currency: 'JPY', transactions }), importedAt: '2030-05-01T00:00:00Z', seq });
const ledger = (files, user = {}) => buildLedger(files, { ...emptyUserState(), ...user });
const outside = (L) => L.transactions.filter((t) => t.auto?.type === 'amazon' && t.auto.active).map((t) => -t.amount).sort((a, b) => a - b);
const spent = (L) => -L.transactions.filter((t) => t.kind === 'expense').reduce((s, t) => s + t.amount, 0);

test('Amazonの請求：同額・割引後・合算・定期便・分割を商品明細と対応付けて外す', () => {
  const L = ledger([file([
    item('2030-04-01', 1200, 'テスト品A'), bill('2030-04-02', 1200),
    item('2030-04-05', 2000, 'テスト品B'), off('2030-04-05', 150), bill('2030-04-20', 1850),
    item('2030-04-08', 700, 'テスト品C'), item('2030-04-08', 910, 'テスト品D'), off('2030-04-08', 33), bill('2030-04-09', 1577),
    item('2030-04-12', 3000, 'テスト品E'), item('2030-04-12', 1111, 'テスト品F'), off('2030-04-12', 401), bill('2030-04-13', 1510), bill('2030-04-14', 2200),
  ])]);
  assert.deepEqual(outside(L), [1200, 1510, 1577, 1850, 2200]);
  assert.equal(spent(L), 1200 + 2000 + 700 + 910 + 3000 + 1111);
  assert.equal(L.transactions.length, 14); // 元の明細は残る
});

test('Amazonの請求：1つの商品は1回だけ使い、会費・ほかの店・明細が始まる前の請求は残す', () => {
  const L = ledger([file([
    bill('2030-01-10', 500), item('2030-04-01', 500, 'テスト品A'),
    bill('2030-04-02', 500), bill('2030-04-03', 500),
    bill('2030-04-04', 500, 'アマゾンプライムカイヒ'), bill('2030-04-04', 500, 'AMZ*テストシヨツプ'),
  ])]);
  assert.deepEqual(outside(L), [500]);
  assert.equal(L.reviews.filter((r) => r.type === 'amazon-charge').length, 1);
  assert.equal(spent(L), 2500);
  // 全額ポイント払いの商品は、ほかの請求に割り当てない
  const P = ledger([file([item('2030-04-01', 800, 'テスト品'), off('2030-04-01', 800), bill('2030-04-02', 800)])]);
  assert.deepEqual(outside(P), []);
});

test('Amazonの請求：本人の判断が優先され、戻せる', () => {
  const rows = [item('2030-04-01', 1000, 'テスト品A'), bill('2030-04-02', 1000), item('2030-04-10', 3000, 'テスト品B'), bill('2030-04-11', 2900)];
  const L = ledger([file(rows)]);
  const [matched, unsure] = [1000, 2900].map((a) => L.transactions.find((t) => t.amount === -a && t.account === 'テストカード'));
  assert.equal(L.byId.get(L.reviews.find((r) => r.type === 'amazon-charge').candidateId).merchant, 'テスト品B');
  const M = ledger([file(rows)], { kindOverrides: { [matched.id]: 'expense', [unsure.id]: 'transfer' } });
  assert.deepEqual(outside(M), [2900]);
  assert.equal(M.byId.get(matched.id).auto.active, false);
  assert.equal(M.reviews.filter((r) => r.type === 'amazon-charge').length, 0);
});

test('Amazonの請求：前の年別ファイルと取り直したファイルが両方あっても二重にならず、手直しも残る', () => {
  const old = [bill('2030-04-02', 1000), bill('2030-04-20', 640), row('2030-04-03', 300, 'テスト商店', 'expense', 'テストカード')];
  const v2 = [item('2030-04-01', 1000, 'テスト品A'), item('2030-04-19', 640, 'テスト品B'), old[1], old[2]];
  const before = ledger([file(old)]);
  const shop = before.transactions.find((t) => t.merchant === 'テスト商店');
  const user = { overrides: { [shop.id]: { category: '食費', subcategory: '外食' } } };
  for (const fs of [[file(old, 0), file(v2, 1, 'mf-2030-transactions-v2.json')], [file(v2, 0, 'mf-2030-transactions-v2.json'), file(old, 1)]]) {
    const L = ledger(fs, user);
    assert.equal(spent(L), spent(before));
    assert.equal(L.byId.get(shop.id).category, '食費');
  }
});

test('Amazonの商品：候補は出すだけで分類は変えず、お店では1つにまとめる', () => {
  const L = ledger([file([item('2030-04-01', 500, 'テスト歯ブラシ'), item('2030-04-02', 600, '洗濯機 洗剤自動投入')])]);
  assert.ok(L.transactions.every((t) => t.category === '未分類'));
  assert.equal(L.reviews.filter((r) => r.type === 'amazon-category').length, 1);
  assert.equal(amazonHint('テスト歯ブラシ').subcategory, 'ボディケア');
  assert.equal(amazonHint('洗濯機 洗剤自動投入').subcategory, '家具・家電');
  assert.equal(amazonHint('なぞの品'), null);
  const idx = storeIndex(L.transactions);
  assert.equal(new Set(L.transactions.map((t) => idx.keyOf(t))).size, 1);
});
