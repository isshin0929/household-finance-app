// お店ランキングの計算のテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { storeIndex, storeKey, storeLabel, storeRanking, storeTx } from '../src/core/stores.js';

let n = 0;
const tx = (merchant, amount, o = {}) => ({ id: `t${n++}`, source: 'mf', date: '2030-05-10', amount: -amount, description: merchant, merchant, account: 'サンプルカード', category: '食費', subcategory: '食料品', kind: amount < 0 ? 'refund' : 'expense', origType: 'expense', ...o });
const pp = (merchant, amount, o = {}) => tx(merchant, amount, { source: 'paypay', account: 'PayPay', origType: '支払い', ...o });
const ALL = { from: '2030-01-01', to: '2030-12-31', source: '', bills: false };

test('お店：カードの明細の前後の文字と、カナの書き方の違いを吸収する', () => {
  assert.equal(storeLabel('楽天SP みほん薬局 アプリ 123456'), 'みほん薬局');
  assert.equal(storeLabel('マスター国内利用 ABC テスト-マ-ト'), 'テストーマート');
  assert.equal(storeLabel('楽天SP 楽天ペイ加盟店 アプリ'), '楽天ペイ（店名なし）');
  assert.equal(storeLabel('SAMPLE.COM利用国USA'), 'SAMPLE.COM');
  assert.equal(storeLabel('テスト-マート - 東店', true), 'テスト-マート');
  assert.equal(storeKey(storeLabel('シヨツプ サンプル')), storeKey(storeLabel('ショップサンプル', true)));
});

test('お店：PayPay とカードの同じ店をまとめ、手動のまとめも効く', () => {
  const list = [pp('テストマート - 東店', 1000), tx('テストマ-トニシテン', 3000), tx('楽天SP テストマートアプリ', 500), pp('ミニ', 100), tx('ミニストアサンプル', 200), tx('べつの店', 5000), tx('べつの店', -1000)];
  const r = storeRanking(storeTx(list, ALL), storeIndex(list), 'total');
  // 「ミニ」のような短い名前では、始まりが同じでもまとめない
  assert.deepEqual(r.map((x) => [x.name, x.total, x.count]), [['テストマート', 4500, 3], ['べつの店', 4000, 1], ['ミニストアサンプル', 200, 1], ['ミニ', 100, 1]]);
  const ix = storeIndex(list, { [storeKey('べつの店')]: storeKey('テストマート') });
  const m = storeRanking(storeTx(list, ALL), ix, 'count');
  assert.deepEqual([m[0].name, m[0].total, m[0].count], ['テストマート', 8500, 4]);
  // まとめ先が輪になっても止まる
  const loop = storeIndex(list, { a: 'b', b: 'a' });
  assert.ok(['a', 'b'].includes(loop.resolve('a')));
});

test('お店：現金・送金はいつも除き、請求は選んだときだけ含める', () => {
  const list = [tx('サンプル銀行ATM', 30000, { category: '現金・カード', subcategory: 'ATM引き出し' }), pp('ともだち', 2000, { category: 'その他', subcategory: '個人への送金' }), tx('口座振替 サンプル', 9000), tx('サンプル電力', 8000, { category: '水道・光熱費', subcategory: '電気代' }), pp('テスト食堂', 900)];
  assert.deepEqual(storeTx(list, ALL).map((t) => t.merchant), ['テスト食堂']);
  assert.equal(storeTx(list, { ...ALL, bills: true }).length, 3);
  assert.equal(storeTx(list, { ...ALL, source: 'mf' }).length, 0);
});

test('お店：毎月通う店は固定費として外さず、月1回の同額の支払いだけを外す', () => {
  const list = [];
  for (let m = 1; m <= 12; m++) {
    const d = `2030-${String(m).padStart(2, '0')}`;
    for (const day of ['05', '12', '19']) list.push(tx('テスト雑貨', 1000, { date: `${d}-${day}`, category: '日用品', subcategory: '日用品' }));
    list.push(tx('テスト会費', 3000, { date: `${d}-20`, category: '趣味・娯楽', subcategory: 'スポーツ' }));
  }
  assert.deepEqual([...new Set(storeTx(list, ALL).map((t) => t.merchant))], ['テスト雑貨']);
  assert.deepEqual([...new Set(storeTx(list, { ...ALL, bills: true }).map((t) => t.merchant))], ['テスト雑貨', 'テスト会費']);
});

test('お店の分類をまとめて変える：書き方の違う取引先もそろえ、1件だけの指定は残し、自動にも戻せる', async () => {
  const { emptyUserState, withStoreCategory } = await import('../src/core/ledger.js');
  const { lookupDict } = await import('../src/core/categorize.js');
  const rows = [pp('テストマート - 東店', 1000), tx('楽天SP テストマートアプリ', 500)];
  const u0 = { ...emptyUserState(), overrides: { [rows[0].id]: { category: '趣味・娯楽', subcategory: '本' } } };
  const cat = { category: '日用品', subcategory: '日用品' };
  const u = withStoreCategory(u0, rows, cat);
  for (const t of rows) assert.equal(lookupDict(u.dict, t.merchant)?.category, '日用品');
  assert.deepEqual(u.overrides, u0.overrides);
  assert.deepEqual(withStoreCategory(u, rows, null).dict, {});
  assert.deepEqual(u0.dict, {});
});
