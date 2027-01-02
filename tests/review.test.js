// 見直しで直した不具合のテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { cashBasis, monthly } from '../src/core/analytics.js';
import { makeBackup, readBackup } from '../src/core/backup.js';
import { learnKeyFor, lookupDict } from '../src/core/categorize.js';
import { buildLedger, emptyUserState, moveRenamed, withCategoryEdit } from '../src/core/ledger.js';
import { diffSettings, makeSettingsFile, mergeChanges, parseSettingsFile, pickSettings } from '../src/core/settings-sync.js';
import { subOf, subStatus } from '../src/core/subs.js';

const tx = (date, amount, description, account = 'みほんカード') => ({ account: { institution_name: account, name: account }, amount, category: '未分類', subcategory: '未分類', date, description, type: 'expense' });
const file = (name, rows, seq) => ({ id: name, name, text: JSON.stringify({ currency: 'JPY', transactions: rows }), importedAt: '2030-01-01T00:00:00Z', seq });
const PRE = 'マスター国内利用 MZZ ';

test('カード明細の確定で名前が変わっても、メモ・分類・印・覚えた分類が残る', () => {
  const early = file('mf-transactions-2030-02-10.json', [tx('2030-02-01', 500, 'はじめ'), tx('2030-02-05', 1200, `${PRE}みほん書店`), tx('2030-02-05', 1200, `${PRE}みほん食堂`), tx('2030-02-06', 800, `${PRE}みほん茶屋`), tx('2030-02-10', 300, 'おわり')], 0);
  const late = file('mf-transactions-2030-02-12.json', [tx('2030-02-01', 500, 'はじめ'), tx('2030-02-05', 1200, 'みほん書店'), tx('2030-02-05', 1200, 'みほん食堂'), tx('2030-02-06', 800, 'みほん茶屋'), tx('2030-02-10', 300, 'おわり')], 1);
  const a = buildLedger([early], emptyUserState());
  const id = (L, name) => L.transactions.find((t) => t.description.endsWith(name)).id;
  const shop = id(a, 'みほん書店');
  const cafe = id(a, 'みほん茶屋');
  let u = { ...emptyUserState(), memos: { [shop]: 'プレゼント' }, oneOffs: { [cafe]: 'yes' }, overrides: { [shop]: { category: '交際費', subcategory: 'プレゼント代' } }, planDone: { 'p|2030-02': cafe }, dismissed: { [`plan-paid:${shop}`]: true } };
  u = withCategoryEdit(u, a.transactions.find((t) => t.id === id(a, 'みほん食堂')), { category: '食費', subcategory: '外食' }, 'merchant', learnKeyFor);

  const b = buildLedger([early, late], u);
  assert.equal(b.transactions.length, 5);
  const at = (name) => b.transactions.find((t) => t.description === name);
  assert.deepEqual([at('みほん書店').memo, at('みほん書店').category], ['プレゼント', '交際費']);
  assert.equal(at('みほん茶屋').oneOff, true);
  assert.equal(at('みほん食堂').subcategory, '外食');

  const m = moveRenamed(u, b.renamed);
  assert.equal(m.memos[at('みほん書店').id], 'プレゼント');
  assert.ok(!(shop in m.memos));
  assert.equal(m.planDone['p|2030-02'], at('みほん茶屋').id);
  assert.ok(m.dismissed[`plan-paid:${at('みほん書店').id}`]);
  // 移した後に外した印が、元に戻らない
  assert.equal(moveRenamed({ ...m, oneOffs: {} }, b.renamed).oneOffs[at('みほん茶屋').id], undefined);
  assert.equal(moveRenamed(m, b.renamed), m);
  // 確定前の名前のまま覚えた以前の分類も、確定前の明細には効く
  assert.ok(lookupDict({ [`${PRE}みほん`.toLowerCase().replace(/\s/g, '')]: { category: 'x', subcategory: 'y' } }, `${PRE}みほん`));
});

test('台帳の計算し直しは、前の結果を書き換えず、分類を変えても正しい', () => {
  const files = [file('mf.json', [tx('2030-02-01', 500, 'みほん')], 0)];
  const a = buildLedger(files, emptyUserState());
  const b = buildLedger(files, { ...emptyUserState(), kindOverrides: { [a.transactions[0].id]: 'transfer' } });
  const c = buildLedger(files, emptyUserState());
  assert.deepEqual([a, b, c].map((L) => L.transactions[0].kind), ['expense', 'transfer', 'expense']);
});

test('マネフォ基準では、PayPayカードは引き落とされた日で数える', () => {
  const L = buildLedger([file('mf.json', [tx('2030-02-27', 31000, '口座振替 PAYPAYカ-ド', 'みほん銀行'), tx('2030-02-10', 500, 'みほん')], 0)], emptyUserState());
  assert.equal(monthly(L.transactions).get('2030-01')?.expense, 31000);
  const cash = cashBasis(L.transactions);
  assert.deepEqual([...monthly(cash)].map(([k, v]) => [k, v.expense]), [['2030-02', 31500]]);
  assert.equal(cash[0].date, '2030-02-27');
});

test('壊れたバックアップは、置き換える前に断る', async () => {
  const good = { files: [{ id: 'a', name: 'a', text: '', importedAt: '', seq: 0 }], kv: { user: {}, budgets: {} } };
  assert.equal((await readBackup(await makeBackup(good))).files.length, 1);
  for (const bad of [{ ...good, files: [{ name: 'a' }] }, { ...good, files: [null] }, { files: good.files }, { kv: {} }, { ...good, kv: { user: [] } }]) {
    await assert.rejects(readBackup(await makeBackup(bad)), /今のデータはそのまま/);
    await assert.rejects(readBackup(await makeBackup(bad, 'pw'), 'pw'), /今のデータはそのまま/);
  }
});

test('2つの画面の保存：後から保存した画面が、先の登録を消さない', () => {
  const base = { memos: { a: '元', b: '消す' }, subs: {}, links: [{ mfId: '1', ppId: 'x' }] };
  const saved = { ...base, subs: { s1: { name: '先の登録' } }, memos: { a: '元', b: '消す', c: '別の画面' }, links: [...base.links, { mfId: '2', ppId: 'y' }] };
  const mine = { ...base, memos: { a: '変更' }, links: [{ mfId: '1', ppId: 'z' }] };
  assert.deepEqual(mergeChanges(base, mine, saved), { memos: { a: '変更', c: '別の画面' }, subs: { s1: { name: '先の登録' } }, links: [{ mfId: '2', ppId: 'y' }, { mfId: '1', ppId: 'z' }] });
  assert.equal(mergeChanges(base, mine, undefined), mine);
  assert.deepEqual(mergeChanges({ basis: 'use', driveFolderId: 'f' }, { basis: 'cash', driveFolderId: undefined }, { basis: 'use', driveFolderId: 'f', driveSave: true }), { basis: 'cash', driveSave: true });
});

test('知らない項目（新しい版で増えたもの）を、保存のときに落とさない', () => {
  const a = pickSettings({ memos: { a: 'メモ' }, future: { x: { n: 1 } } }, {});
  const b = parseSettingsFile(makeSettingsFile(a, 'PC')).data;
  assert.deepEqual(b.user.future, { x: { n: 1 } });
  assert.equal(diffSettings(a, pickSettings({ memos: { a: 'メモ' } }, {})), 1);
});

test('同じ店の金額が近い2つのサブスクを混同しない。値上げは見つける', () => {
  const months = ['01', '02', '03', '04', '05', '06'];
  const two = buildLedger([file('mf.json', months.flatMap((m) => [tx(`2030-${m}-05`, 1000, 'みほん会員'), tx(`2030-${m}-20`, 1400, 'みほん会員')]), 0)], emptyUserState()).transactions;
  const one = { subs: { a: { name: 'みほん会員', amount: 1000, cycle: 'month' } } };
  const s = subStatus(one, two, '2030-06-25', '2030-06')[0];
  assert.deepEqual([s.price, s.missing, s.latest.date], [0, false, '2030-06-05']);
  const big = two.find((t) => t.amount === -1400);
  assert.equal(subOf(one, big, two), null);
  const both = { subs: { ...one.subs, b: { name: 'みほん会員', amount: 1400, cycle: 'month' } } };
  assert.equal(subOf(both, big, two)[0], 'b');
  assert.deepEqual(subStatus(both, two, '2030-06-25', '2030-06').map((x) => x.price), [0, 0]);
  // 1,000円 → 1,200円の値上げ
  const up = buildLedger([file('mf.json', months.map((m, i) => tx(`2030-${m}-05`, i < 4 ? 1000 : 1200, 'みほん会員')), 0)], emptyUserState()).transactions;
  assert.equal(subStatus(one, up, '2030-06-25', '2030-06')[0].price, 1200);
});
