import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv, csvCell } from '../src/core/csv.js';
import { parseFile, splitPaymentMethod } from '../src/core/parse.js';
import { buildLedger, emptyUserState, mergeMultiset, withCategoryEdit, PAYPAY_CARD_PATTERN } from '../src/core/ledger.js';
import { learnKeyFor } from '../src/core/categorize.js';
import { assetSeries, budgetKey, budgetUsage, categoryBreakdown, parseBudgetKey, detectFixedCosts, detectRecurring, monthly, paypayAnalysis, pointSummary } from '../src/core/analytics.js';
import { MF_BALANCES, MF_DAILY, MF_DEC, PAYPAY_CSV } from './fixtures/dummy.js';

let seq = 0;
const file = (name, data) => {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return { id: `${name}-${seq}`, name, text, importedAt: '2030-03-01T00:00:00Z', seq: seq++ };
};
const baseFiles = () => [file('mf.json', MF_DEC), file('daily.json', MF_DAILY), file('bal.json', MF_BALANCES), file('pp.csv', PAYPAY_CSV)];
const find = (L, pred) => L.transactions.find(pred);

test('CSV: BOM・クォート・改行入りセル・CRLF', () => {
  const rows = parseCsv('﻿a,b\r\n"1,000","x""y"\r\n"改\n行",-\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['1,000', 'x"y'], ['改\n行', '-']]);
});

test('CSV 書き出し: 数式になりうる文字列を無害化し BOM を付ける', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell(-500), '-500');
  assert.ok(toCsv([['a']]).startsWith('﻿'));
});

test('取引方法の分解', () => {
  assert.deepEqual(
    { ...splitPaymentMethod('PayPayポイント (30円), クレジット VISA 0000 (708円)', 738), labels: undefined },
    { credit: 708, point: 30, balance: 0, other: 0, labels: undefined },
  );
  assert.equal(splitPaymentMethod('クレジット VISA 0000', 500).credit, 500);
  assert.equal(splitPaymentMethod('PayPayカード VISA 0000', 500).credit, 500);
  assert.equal(splitPaymentMethod('PayPayポイント (1,000円), PayPay残高 (2,500円)', 3500).balance, 2500);
  assert.equal(splitPaymentMethod('ギフトカード', 1000).other, 1000);
});

test('ファイル判定: MF JSON（素の形・MCP 応答形）と PayPay CSV', () => {
  assert.equal(parseFile('a.json', JSON.stringify(MF_DEC)).kind, 'mf-transactions');
  assert.equal(parseFile('b.json', JSON.stringify(MF_DAILY)).kind, 'mf-transactions');
  assert.equal(parseFile('c.json', JSON.stringify(MF_BALANCES)).kind, 'mf-balances');
  const pp = parseFile('p.csv', PAYPAY_CSV);
  assert.equal(pp.kind, 'paypay-csv');
  assert.equal(pp.records.length, 14);
  assert.throws(() => parseFile('x.txt', 'hello'));
});

test('多重集合マージ: 同日同額の正当な2件は残し、ファイル間の重複だけ消す', () => {
  const a = { fileId: 'a', records: ['x', 'x', 'y'] };
  const b = { fileId: 'b', records: ['x', 'x', 'z'] };
  const out = mergeMultiset([a, b], (r) => r);
  assert.deepEqual(out.map((o) => o.record).sort(), ['x', 'x', 'y', 'z']);
});

test('多重集合マージ: 表記が変わった行は後の内容で置き換えてログに残す', () => {
  const log = [];
  const r = (d, desc) => ({ d, desc });
  const out = mergeMultiset(
    [
      { fileId: 'a', records: [r('2030-01-01', 'ｱｲｳ'), r('2030-01-02', 'B')] },
      { fileId: 'b', records: [r('2030-01-01', 'アイウ商店'), r('2030-01-02', 'B')] },
    ],
    (x) => `${x.d}|${x.desc}`,
    { looseKeyOf: (x) => x.d, dateOf: (x) => x.d, describe: (x) => x.desc, log },
  );
  assert.deepEqual(out.map((o) => o.record.desc).sort(), ['B', 'アイウ商店']);
  assert.equal(log.length, 1);
});

test('MF: 日次ファイルと重なっても重複しない／同日同額の2件は残る', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const rail = L.transactions.filter((t) => t.description === 'テスト鉄道');
  assert.equal(rail.length, 2);
  assert.notEqual(rail[0].id, rail[1].id);
  assert.ok(find(L, (t) => t.description === 'テストモバイル'));
});

test('冪等性: 同じファイルを2回取り込んでも件数・合計が同じ', () => {
  const L1 = buildLedger(baseFiles(), emptyUserState());
  const L2 = buildLedger([...baseFiles(), ...baseFiles()], emptyUserState());
  const sum = (L) => L.transactions.reduce((s, t) => s + t.amount, 0);
  assert.equal(L2.transactions.length, L1.transactions.length);
  assert.equal(sum(L2), sum(L1));
  assert.deepEqual(L2.transactions.map((t) => t.id).sort(), L1.transactions.map((t) => t.id).sort());
});

test('チャージ: RTK ペイペイと PayPay チャージを対応付けて両方を振替にする', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const rtk = find(L, (t) => t.source === 'mf' && t.amount === -5000);
  const chg = find(L, (t) => t.source === 'paypay' && t.origType === 'チャージ' && t.amount === 5000);
  assert.equal(rtk.kind, 'transfer');
  assert.equal(chg.kind, 'transfer');
  assert.equal(rtk.linkedId, chg.id);
  assert.equal(chg.linkedId, rtk.id);
  // 対応先のない RTK は支出のまま要確認へ
  const lone = find(L, (t) => t.source === 'mf' && t.amount === -2222);
  assert.equal(lone.kind, 'expense');
  assert.ok(L.reviews.some((r) => r.type === 'rtk-unmatched' && r.txId === lone.id));
});

test('チャージ: 手動対応付けと「振替として扱う」指定', () => {
  const L0 = buildLedger(baseFiles(), emptyUserState());
  const lone = find(L0, (t) => t.source === 'mf' && t.amount === -2222);
  const u = { ...emptyUserState(), kindOverrides: { [lone.id]: 'transfer' } };
  const L = buildLedger(baseFiles(), u);
  assert.equal(L.byId.get(lone.id).kind, 'transfer');
  assert.ok(!L.reviews.some((r) => r.txId === lone.id));
});

test('PayPayカード: 引き落としを振替にし、前月クレジット分と照合（差額はエラーにしない）', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const card = find(L, (t) => /PAYPAY/.test(t.description));
  assert.equal(card.kind, 'transfer');
  const r = L.cardRecon[0];
  assert.equal(r.usageMonth, '2030-01');
  assert.equal(r.creditPayments, 30000);
  assert.equal(r.diff, 1000);
  assert.ok(!L.reviews.some((x) => x.txId === card.id));
});

test('PayPayカード: 利用月の CSV がなければ、引き落とし額を利用月の支出として計上（二重計上しない）', () => {
  // 2030-02 の CSV はあるが、2030-03-27 引き落とし（2030-02 利用分）… を作るため、1月分の CSV だけを使う
  const janOnly = PAYPAY_CSV.split('\r\n').filter((l, i) => i === 0 || l.startsWith('2030/01')).join('\r\n');
  const mf = { transactions: [
    { account: { name: 'サンプル銀行' }, amount: 31000, category: '食費', date: '2030-02-27', description: '口座振替 PAYPAYカ-ド', subcategory: '食料品', type: 'expense' },
    { account: { name: 'サンプル銀行' }, amount: 45000, category: '食費', date: '2030-03-27', description: '口座振替 PAYPAYカ-ド', subcategory: '食料品', type: 'expense' },
  ] };
  const L = buildLedger([file('mf.json', mf), file('pp.csv', janOnly)], emptyUserState());
  const cards = L.transactions.filter((t) => /PAYPAY/.test(t.description));
  const feb = cards.find((t) => t.amount === -31000);
  const mar = cards.find((t) => t.amount === -45000);
  assert.equal(feb.kind, 'transfer'); // 1月利用分は CSV で計上済み
  assert.equal(mar.kind, 'expense'); // 2月利用分は CSV がない → 2月の支出
  assert.equal(mar.date, '2030-02-28');
  assert.equal(mar.bookedFrom, '2030-03-27');
  assert.equal(mar.category, '現金・カード');
  const months = monthly(L.transactions);
  assert.equal(months.get('2030-01').expense, 31000); // CSV 分
  assert.equal(months.get('2030-02').expense, 45000); // 引き落とし額
  assert.equal(months.get('2030-03'), undefined);
  assert.ok(!L.reviews.some((r) => r.txId === mar.id));
});

test('PayPayカード: 旧表記「ペイペイカ-ド」も引き落としとして判定する', () => {
  for (const d of ['口座振替 ペイペイカ-ド', '口座振替 PAYPAYカ-ド', 'ペイペイカード']) assert.ok(PAYPAY_CARD_PATTERN.test(d), d);
  assert.ok(!PAYPAY_CARD_PATTERN.test('RTK ペイペイ'));
  const mf = { transactions: [
    { account: { name: 'サンプル銀行' }, amount: 31000, category: '食費', date: '2030-02-27', description: '口座振替 ペイペイカ-ド', subcategory: '食料品', type: 'expense' },
  ] };
  const L = buildLedger([file('mf.json', mf), file('pp.csv', PAYPAY_CSV)], emptyUserState());
  const card = L.transactions.find((t) => t.amount === -31000);
  assert.equal(card.kind, 'transfer');
});

test('ポイント: 獲得・失効は収支に含めず、ポイント払い分は支出に含める', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const earned = find(L, (t) => t.kind === 'point' && t.amount === 15);
  const pay = find(L, (t) => t.raw?.txNo === '90000000000000000004' && t.origType === '支払い');
  assert.equal(earned.linkedId, pay.id);
  const jan = monthly(L.transactions).get('2030-01');
  assert.equal(jan.expense, 31000); // ポイント払い 1,000 円を含む
  assert.equal(jan.income, 0);
  const pts = pointSummary(L.transactions);
  assert.equal(pts.get('2030-01').used, 1000);
  assert.equal(pts.get('2030-02').earned, 15);
  assert.equal(pts.get('2030-02').expired, 100);
});

test('返金・送金・受け取り・請求書払い・投資・ギフトカード・未知の取引内容', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const refund = find(L, (t) => t.origType === '返金');
  const orig = find(L, (t) => t.raw?.txNo === '90000000000000000005');
  assert.equal(refund.kind, 'refund');
  assert.equal(refund.linkedId, orig.id);
  assert.equal(refund.category, orig.category);
  assert.equal(find(L, (t) => t.origType === '送った金額').kind, 'expense');
  assert.equal(find(L, (t) => t.origType === '受け取った金額').kind, 'income');
  assert.equal(find(L, (t) => t.origType === '請求書払い').kind, 'expense');
  assert.equal(find(L, (t) => t.origType === '投資').kind, 'transfer');
  const gift = find(L, (t) => t.origType === 'チャージ' && t.amount === 2000);
  assert.equal(gift.kind, 'income'); // 受け取ったギフトカードは収入
  assert.equal(gift.subcategory, '一時所得');
  assert.ok(L.reviews.some((r) => r.type === 'unknown-content'));
  // 返金は同カテゴリの支出を相殺する
  const feb = monthly(L.transactions).get('2030-02');
  const conv = feb.byCategory.get('食費');
  assert.equal(conv, 1500); // 1,500 + 3,000 - 3,000
});

test('カテゴリ: 手動修正が辞書に学習され、同じチェーンの他店舗にも適用される', () => {
  const files = baseFiles();
  const L = buildLedger(files, emptyUserState());
  const a = find(L, (t) => t.merchant === 'テストマート - 本店');
  assert.equal(a.category, '未分類');
  const u = withCategoryEdit(emptyUserState(), a, { category: '日用品', subcategory: '日用品' }, 'merchant', learnKeyFor);
  const L2 = buildLedger(files, u);
  assert.equal(find(L2, (t) => t.merchant === 'テストマート - 本店').category, '日用品');
  assert.equal(find(L2, (t) => t.merchant === 'テストマート - 駅前店').category, '日用品');
  // この行だけの修正
  const u3 = withCategoryEdit(u, a, { category: '趣味・娯楽', subcategory: '本' }, 'row', learnKeyFor);
  const L3 = buildLedger(files, u3);
  assert.equal(L3.byId.get(a.id).category, '趣味・娯楽');
  assert.equal(find(L3, (t) => t.merchant === 'テストマート - 駅前店').category, '日用品');
});

test('組み込みルール: コンビニは食費/食料品', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const fm = find(L, (t) => t.merchant === 'ファミリーマート - テスト店' && t.kind === 'expense');
  assert.equal(fm.category, '食費');
  assert.equal(fm.categorySource, 'rule');
});

test('PayPay 分析: 店別・支払い方法別', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const a = paypayAnalysis(L.transactions, { from: '2030-01-01', to: '2030-01-31' });
  assert.equal(a.total, 31000);
  assert.equal(a.methods.credit, 30000);
  assert.equal(a.methods.point, 1000);
  assert.equal(a.stores[0].name, 'テストマート');
  assert.equal(a.stores[0].count, 2);
});

test('資産推移・予算・固定費', () => {
  const L = buildLedger(baseFiles(), emptyUserState());
  const s = assetSeries(L.balances);
  assert.deepEqual(s.map((x) => x.net), [480000, 575000]);
  const months = monthly(L.transactions);
  const feb = { from: '2030-02-01', to: '2030-02-28' };
  const b = budgetUsage(L.transactions, feb, { 交通費: 2000 });
  assert.equal(b[0].spent, 2400);
  assert.ok(b[0].rate > 1);
  const sub = budgetUsage(L.transactions, feb, { [budgetKey('交通費', categoryBreakdown(L.transactions, feb, 'expense').find((c) => c.name === '交通費').subs[0].name)]: 3000 }, 12);
  assert.equal(sub[0].budget, 36000);
  assert.ok(sub[0].spent > 0 && sub[0].spent <= 2400);
  assert.deepEqual(parseBudgetKey('食費::外食'), { category: '食費', sub: '外食' });
  assert.deepEqual(parseBudgetKey('食費'), { category: '食費', sub: '' });

  const mk = (m, amount, desc = 'テスト動画配信') => ({ id: `${m}-${desc}`, source: 'mf', date: `2030-${m}-05`, amount: -amount, description: desc, merchant: desc, account: 'カード', category: '通信費', subcategory: '情報サービス', categorySource: 'mf', kind: 'expense', origType: 'expense', fileId: 'x', raw: {} });
  const txs = ['01', '02', '03', '04', '05'].map((m) => mk(m, 990)).concat([mk('02', 5000, 'たまたま'), mk('03', 300, 'たまたま')]);
  const f = detectFixedCosts(txs);
  assert.equal(f.length, 1);
  assert.equal(f[0].monthlyAmount, 990);
});

test('定期支出：金額は変わるが毎月同じ日ごろの引き落としを検出し、固定費・日常の買い物は除く', () => {
  const mk = (/** @type {string} */ date, /** @type {number} */ amount, desc = 'テストカード', source = 'mf') => ({ id: `${date}-${desc}-${amount}`, source, date, amount: -amount, description: desc, merchant: desc, account: '銀行', category: '現金・カード', subcategory: 'カード引き落とし', categorySource: 'mf', kind: 'expense', origType: 'expense', fileId: 'x', raw: {} });
  const txs = [
    // 26日引き落とし（土日で 28〜29日にずれる月あり）
    mk('2030-01-26', 41000), mk('2030-02-28', 18500), mk('2030-03-26', 63200), mk('2030-04-29', 25000), mk('2030-05-26', 33000),
    // 固定費（同額）は定期支出に出さない
    ...['01', '02', '03', '04', '05'].map((m) => mk(`2030-${m}-10`, 990, 'テスト動画配信')),
    // 日常の買い物（月に何度も）は出さない
    ...['01', '02', '03', '04', '05'].flatMap((m) => ['03', '12', '20'].map((d) => mk(`2030-${m}-${d}`, 500 + Number(d), 'テストスーパー'))),
    // PayPay の店舗払いは対象外
    ...['01', '02', '03', '04', '05'].map((m) => mk(`2030-${m}-26`, 1000 + Number(m), 'テスト店', 'paypay')),
  ];
  const r = detectRecurring(txs);
  assert.deepEqual(r.map((x) => x.merchant), ['テストカード']);
  assert.equal(r[0].months, 5);
  assert.equal(r[0].minAmount, 18500);
  assert.equal(r[0].maxAmount, 63200);
  assert.equal(r[0].typicalDay, 26);
  assert.equal(r[0].cadence, 1);

  // 隔月（水道料金）
  const water = ['01', '03', '05', '07', '09'].map((m, i) => mk(`2030-${m}-26`, 8000 + i * 700, 'テスト水道'));
  const w = detectRecurring(water);
  assert.equal(w.length, 1);
  assert.equal(w[0].cadence, 2);
  assert.equal(w[0].monthlyAmount, Math.round(w[0].averageAmount / 2));
});

test('Drive 取り込み：対象ファイル名と版の判定', async () => {
  const { TARGET_FILE, fileVersion } = await import('../src/drive.js');
  for (const n of ['mf-transactions-2030-01-01.json', 'mf-2030-balances.json', 'paypay-2030.csv', 'PayPay-203001.CSV']) assert.ok(TARGET_FILE.test(n), n);
  for (const n of ['memo.txt', 'mf-notes.txt', 'backup.kakeibo', 'other.csv', 'x-mf-a.json']) assert.ok(!TARGET_FILE.test(n), n);
  assert.equal(fileVersion({ id: 'a', name: 'x', md5Checksum: 'abc', modifiedTime: 't' }), 'abc');
  assert.equal(fileVersion({ id: 'a', name: 'x', modifiedTime: 't' }), 't');
});

test('期間（週・月・年）のキー・範囲・集計', async () => {
  const { periodKeyOf, periodRange, shiftPeriod, periodLabel, summarizeBy, periodKeys } = await import('../src/core/analytics.js');
  assert.equal(periodKeyOf('week', '2030-01-09'), '2030-01-07'); // 水曜 → 月曜
  assert.equal(periodKeyOf('week', '2030-01-06'), '2029-12-31'); // 日曜 → 前の月曜
  assert.equal(periodKeyOf('month', '2030-01-09'), '2030-01');
  assert.equal(periodKeyOf('year', '2030-01-09'), '2030');
  assert.deepEqual(periodRange('month', '2030-02'), { from: '2030-02-01', to: '2030-02-28' });
  assert.deepEqual(periodRange('week', '2029-12-31'), { from: '2029-12-31', to: '2030-01-06' });
  assert.equal(shiftPeriod('week', '2029-12-31', 1), '2030-01-07');
  assert.equal(shiftPeriod('month', '2030-01', -1), '2029-12');
  assert.equal(shiftPeriod('year', '2030', 1), '2031');
  assert.equal(periodLabel('week', '2029-12-31'), '12/31〜1/6');
  assert.deepEqual(periodKeys('month', '2029-11', '2030-02'), ['2029-11', '2029-12', '2030-01', '2030-02']);
  const L = buildLedger(baseFiles(), emptyUserState());
  const byYear = summarizeBy(L.transactions, 'year');
  const byMonth = summarizeBy(L.transactions, 'month');
  const sum = (/** @type {Map<string, any>} */ m, /** @type {string} */ k) => [...m.values()].reduce((a, x) => a + x[k], 0);
  assert.equal(sum(byYear, 'expense'), sum(byMonth, 'expense'));
  assert.equal(sum(byYear, 'income'), sum(byMonth, 'income'));
});

test('マネフォ基準（引き落とし日）：チャージ・カード引き落としを支出に戻し、PayPay 明細は使わない', async () => {
  const { cashBasis, summarizeBy } = await import('../src/core/analytics.js');
  const L = buildLedger(baseFiles(), emptyUserState());
  const cb = cashBasis(L.transactions);
  assert.ok(cb.every((t) => t.source === 'mf'));
  const mfRows = L.transactions.filter((t) => t.source === 'mf');
  const rawExpense = mfRows.filter((t) => t.origType === 'expense').reduce((a, t) => a - t.amount, 0);
  const rawIncome = mfRows.filter((t) => t.origType === 'income').reduce((a, t) => a + t.amount, 0);
  const sums = [...summarizeBy(cb, 'year').values()];
  assert.equal(sums.reduce((a, x) => a + x.expense, 0), rawExpense);
  assert.equal(sums.reduce((a, x) => a + x.income, 0), rawIncome);
  assert.ok(cb.every((t) => t.category !== '振替'));
});

test('categoryBreakdown: 大項目→中項目の内訳（振替は除く）', async () => {
  const { categoryBreakdown } = await import('../src/core/analytics.js');
  /** @type {any[]} */
  const txs = [
    { date: '2030-01-02', amount: -1000, kind: 'expense', category: '食費', subcategory: '外食' },
    { date: '2030-01-03', amount: -500, kind: 'expense', category: '食費', subcategory: '食料品' },
    { date: '2030-01-04', amount: -300, kind: 'expense', category: '日用品', subcategory: '日用品' },
    { date: '2030-01-05', amount: -9000, kind: 'transfer', category: '振替', subcategory: '振替' },
    { date: '2030-01-06', amount: 2000, kind: 'income', category: '収入', subcategory: '給与' },
    { date: '2030-02-01', amount: -700, kind: 'expense', category: '食費', subcategory: '外食' },
  ];
  const r = categoryBreakdown(txs, { from: '2030-01-01', to: '2030-01-31' }, 'expense');
  assert.deepEqual(r.map((c) => [c.name, c.value]), [['食費', 1500], ['日用品', 300]]);
  assert.deepEqual(r[0].subs.map((s) => s.name), ['外食', '食料品']);
  assert.equal(categoryBreakdown(txs, { from: '2030-01-01', to: '2030-01-31' }, 'income')[0].value, 2000);
});

test('accountGroups: 金融機関を銀行・カード・証券に分ける', async () => {
  const { accountGroups } = await import('../src/core/analytics.js');
  const holdings = [
    { institution_name: 'テスト銀行', asset_category: '普通預金', name: '普通', current_value: 1000 },
    { institution_name: 'テスト証券', asset_category: '投資信託', name: 'ファンドA', current_value: 500 },
    { institution_name: 'テスト証券', asset_category: '預り金・MRF', name: '預り金', current_value: 50 },
    { institution_name: 'テストカード', asset_category: 'クレジットカード利用残高', name: '利用残高', current_value: -300 },
  ];
  const g = accountGroups([], holdings);
  assert.deepEqual(g.map((x) => [x.type, x.total]), [['銀行', 1000], ['カード', -300], ['証券', 550]]);
  const fromBal = accountGroups([{ date: '2030-01-01', fileId: 'x', categories: [{ name: '普通預金', amount: 10, accounts: [{ name: 'B', amount: 10 }] }] }], []);
  assert.equal(fromBal[0].institutions[0].name, 'B');
});

test('ruleCategory: チェーン名・店名の言葉で分類し、紛らわしいものは先に判定する', async () => {
  const { ruleCategory } = await import('../src/core/categorize.js');
  const cat = (/** @type {string} */ m) => { const c = ruleCategory(m); return c ? `${c.category}/${c.subcategory}` : null; };
  assert.equal(cat('ゲンキー - テスト店'), '食費/食料品');
  assert.equal(cat('テスト らーめん'), '食費/外食');
  assert.equal(cat('まんが喫茶テスト'), '趣味・娯楽/その他趣味・娯楽');
  assert.equal(cat('喫茶テスト'), '食費/カフェ');
  assert.equal(cat('テスト駐車場'), '自動車/駐車場');
  assert.equal(cat('ユニクロ'), '衣服・美容/衣服');
  assert.equal(cat('カルビープラス'), null);
  assert.equal(cat('B.LEAGUEチケット'), '趣味・娯楽/その他趣味・娯楽');
});

test('PayPay で個人に送ったお金は「その他／個人への送金」、手動の分類が優先', async () => {
  const csv = '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号\n2030/01/05 10:00:00,"3,000",-,-,-,-,-,送った金額,テスト太郎,PayPay残高,-,-,0001\n2030/01/06 10:00:00,"2,000",-,-,-,-,-,送った金額,テスト花子,PayPay残高,-,-,0002\n';
  const u = emptyUserState();
  u.dict[learnKeyFor('テスト花子')] = { category: '交際費', subcategory: '交際費' };
  const L = buildLedger([{ id: 'p', name: 'paypay-test.csv', text: csv, importedAt: '', seq: 0 }], u);
  const by = Object.fromEntries(L.transactions.map((t) => [t.merchant, `${t.category}/${t.subcategory}`]));
  assert.equal(by['テスト太郎'], 'その他/個人への送金');
  assert.equal(by['テスト花子'], '交際費/交際費');
});

test('残高：住宅ローン・確定拠出年金は除き、口座の急な出現・消失を見つける', async () => {
  const { accountChanges } = await import('../src/core/analytics.js');
  const bal = (date, cats) => ({ date, categories: cats.map(([name, accounts]) => ({ name, amount: accounts.reduce((a, [, v]) => a + v, 0), accounts: accounts.map(([n, v]) => ({ name: n, amount: v })) })) });
  const json = JSON.stringify({ balances: [
    bal('2030-01-31', [['普通預金', [['A銀行', 1000000]]], ['住宅ローン', [['A銀行', -20000000]]], ['確定拠出年金', [['DC', 5000000]]]]),
    bal('2030-02-28', [['普通預金', [['A銀行', 1000000]]], ['投資信託', [['B証券', 800000]]]]),
    bal('2030-03-31', [['普通預金', [['A銀行', 1000000]]], ['投資信託', [['B証券', 900000]]], ['暗号資産', [['C', 5000]]]]),
    bal('2030-04-30', [['普通預金', [['A銀行', 1000000]]]]),
  ] });
  const L = buildLedger([{ id: 'b', name: 'mf-balances-test.json', text: json, importedAt: '', seq: 0 }], emptyUserState());
  assert.deepEqual(L.balances[0].categories.map((c) => c.name), ['普通預金']);
  const ch = accountChanges(L.balances);
  assert.deepEqual(ch.map((c) => [c.date, c.type, c.name]), [['2030-02-28', 'appeared', 'B証券'], ['2030-04-30', 'disappeared', 'B証券']]);
});

test('未分類の整理：手動で振替に指定・学習した分類は同じ向きの明細にだけ使う', () => {
  const mf = { transactions: [
    { account: { name: 'サンプル銀行' }, amount: 50000, category: '未分類', date: '2030-02-10', description: 'テスト タロウ', subcategory: '未分類', type: 'expense' },
    { account: { name: 'サンプル銀行' }, amount: 3000, category: '未分類', date: '2030-02-11', description: 'テスト商店', subcategory: '未分類', type: 'expense' },
    { account: { name: 'サンプル銀行' }, amount: 8000, category: '収入', date: '2030-02-12', description: 'テスト商店', subcategory: 'その他入金', type: 'income' },
  ] };
  const L0 = buildLedger([file('mf.json', mf)], emptyUserState());
  const person = L0.transactions.find((t) => t.description === 'テスト タロウ');
  const shop = L0.transactions.find((t) => t.description === 'テスト商店' && t.kind === 'expense');
  let u = { ...emptyUserState(), kindOverrides: { [person.id]: 'transfer' } };
  u = withCategoryEdit(u, shop, { category: '食費', subcategory: '外食' }, 'merchant', learnKeyFor);
  const L = buildLedger([file('mf.json', mf)], u);
  assert.equal(L.transactions.find((t) => t.id === person.id).kind, 'transfer');
  assert.equal(L.transactions.find((t) => t.description === 'テスト商店' && t.kind === 'expense').category, '食費');
  assert.equal(L.transactions.find((t) => t.description === 'テスト商店' && t.kind === 'income').category, '収入');
});

test('固定費：手動で外す・含める、少額は除く、月ごとの実額', async () => {
  const { fixedCostPlan, fixedMonthly, fixedKeyOf } = await import('../src/core/analytics.js');
  const mk = (m, amount, desc, cat = '通信費') => ({ id: `${m}-${desc}`, source: 'mf', date: `2030-${m}-05`, amount: -amount, description: desc, merchant: desc, account: '銀行', category: cat, subcategory: 'x', categorySource: 'mf', kind: 'expense', origType: 'expense', fileId: 'x', raw: {} });
  const ms = ['01', '02', '03', '04', '05'];
  const txs = [...ms.map((m) => mk(m, 990, 'テスト配信')), ...ms.map((m) => mk(m, 2, 'テスト少額')), mk('03', 5000, 'テストジム', '健康・医療'), mk('05', 5000, 'テストジム', '健康・医療')];
  let p = fixedCostPlan(txs);
  assert.deepEqual(p.items.map((x) => x.merchant), ['テスト配信']);
  const gym = fixedKeyOf(txs.find((t) => t.description === 'テストジム'));
  p = fixedCostPlan(txs, { [p.items[0].key]: 'exclude', [gym]: 'include' });
  assert.deepEqual(p.items.map((x) => [x.merchant, x.type]), [['テストジム', 'manual']]);
  assert.equal(p.excluded.length, 1);
  const fm = fixedMonthly(txs, p.items);
  assert.equal(fm.get('2030-03').total, 5000);
  assert.equal(fm.get('2030-01'), undefined);
});

const mfTx = (date, amount, description, category = '食費', bank = 'テストカード') => ({ account: { institution_name: bank, name: bank }, amount, category, subcategory: category, date, description, type: 'expense' });
const at = (name, s, data) => ({ id: `${name}#${s}`, name, text: JSON.stringify(data), importedAt: '', seq: s });

test('日次ファイル：取り込んだ順番に関係なく、名前の日付が新しい内容を正とする', () => {
  const holding = (v) => ({ holdings: [{ name: 'テスト株', asset_category: '国内株', current_value: v }] });
  const summary = (v) => ({ household_summaries: [{ month: '2030-03', income: [], expenses: [{ category_name: '食費', value_in_jpy: v }] }] });
  const tx = (cat) => ({ transactions: [mfTx('2030-03-05', 700, 'テスト店', cat)] });
  const L = buildLedger([
    at('mf-holdings-2030-03-11.json', 0, holding(200)), at('mf-holdings-2030-03-10.json', 1, holding(100)),
    at('mf-summaries-2030-03-11.json', 2, summary(20)), at('mf-summaries-2030-03-10.json', 3, summary(10)),
    at('mf-transactions-2030-03-11.json', 4, tx('趣味・娯楽')), at('mf-transactions-2030-03-10.json', 5, tx('食費')),
  ], emptyUserState());
  assert.equal(L.holdings[0].current_value, 200);
  assert.equal(L.summaries[0].expenses[0].value_in_jpy, 20);
  assert.deepEqual(L.transactions.map((t) => t.category), ['趣味・娯楽']);
});

test('日次ファイル：新しい明細にない行は外してログに残し、期間が過ぎても復活しない', () => {
  const history = at('mf-history-transactions.json', 0, { transactions: [mfTx('2030-02-01', 100, '期間外')] });
  const d1 = at('mf-transactions-2030-03-10.json', 1, { transactions: [
    mfTx('2030-03-01', 100, '残る'), mfTx('2030-03-05', 555, '消える'), mfTx('2030-03-06', 300, '2件が1件に'), mfTx('2030-03-06', 300, '2件が1件に'),
    mfTx('2030-03-07', 400, '連携切れ', '食費', '別の銀行'), mfTx('2030-03-09', 100, '残る'),
  ] });
  const d2 = at('mf-transactions-2030-03-11.json', 2, { transactions: [mfTx('2030-03-01', 100, '残る'), mfTx('2030-03-06', 300, '2件が1件に'), mfTx('2030-03-09', 100, '残る')] });
  const d3 = at('mf-transactions-2030-04-20.json', 3, { transactions: [mfTx('2030-03-20', 100, '残る')] });
  const names = (L) => L.transactions.map((t) => t.description).sort();
  const want = ['2件が1件に', '期間外', '残る', '残る', '連携切れ'].sort();
  const L = buildLedger([history, d1, d2], emptyUserState());
  assert.deepEqual(names(L), want);
  assert.equal(L.log.filter((l) => /集計から外しました/.test(l.message)).length, 2);
  assert.deepEqual(names(buildLedger([d3, d2, history, d1], emptyUserState())), [...want, '残る'].sort());
});

test('日次ファイル：明細が0件になった口座も、同じ日の残高にあれば（連携が続いていれば）外す', () => {
  const d1 = at('mf-transactions-2030-03-10.json', 0, { transactions: [mfTx('2030-03-01', 100, 'A', '食費', '銀行'), mfTx('2030-03-05', 900, 'カード払い'), mfTx('2030-03-09', 100, 'A', '食費', '銀行')] });
  const d2 = at('mf-transactions-2030-03-11.json', 1, { transactions: [mfTx('2030-03-01', 100, 'A', '食費', '銀行'), mfTx('2030-03-05', 900, '通販の明細', '食費', '通販'), mfTx('2030-03-09', 100, 'A', '食費', '銀行')] });
  const bal = (name, account) => at(name, 2, { balances: [{ date: '2030-03-11', categories: [{ name: 'クレジットカード利用残高', amount: -900, accounts: [{ name: account, amount: -900 }] }] }] });
  const has = (b) => buildLedger([d1, d2, b], emptyUserState()).transactions.some((t) => t.description === 'カード払い');
  assert.equal(has(bal('mf-balances-2030-03-11.json', 'テストカード')), false);
  assert.equal(has(bal('mf-balances-2030-03-11.json', '別の口座')), true);
});

test('日次ファイル：後から取り込んだ日付のないファイルにある行は外さない', () => {
  const d = at('mf-transactions-2030-03-11.json', 0, { transactions: [mfTx('2030-03-01', 100, 'A'), mfTx('2030-03-09', 100, 'A')] });
  const yearly = { transactions: [mfTx('2030-03-05', 555, '手入力')] };
  assert.equal(buildLedger([d, at('mf-2030-transactions.json', 1, yearly)], emptyUserState()).transactions.length, 3);
  assert.equal(buildLedger([{ ...d, seq: 2 }, at('mf-2030-transactions.json', 1, yearly)], emptyUserState()).transactions.length, 2);
});

test('折れ線グラフ：横の位置は実際の日付の間隔になり、軸ラベルは重ならない', async () => {
  const { linePositions, nearestIndex, spacedTicks } = await import('../src/ui/charts.js');
  const pos = linePositions(4, ['2030-01-01', '2030-01-31', '2030-04-10', '2030-04-11']);
  assert.deepEqual(pos.map((x) => Math.round(x * 100)), [0, 30, 99, 100]);
  assert.equal(nearestIndex(pos, 0.4), 1);
  assert.deepEqual(spacedTicks(pos, ['30/01', '30/01', '30/04', '30/04']), [1, 3]);
  assert.deepEqual(linePositions(3), [0, 0.5, 1]);
  assert.deepEqual(linePositions(1, ['2030-01-01']), [0.5]);
});

test('口座：残高データの日付より3日以上更新が止まった口座だけを「更新なし」にする', async () => {
  const { staleAccounts } = await import('../src/core/analytics.js');
  const acc = (name, last_retrieved_at) => ({ name, amount: 1000, ...(last_retrieved_at ? { last_retrieved_at } : {}) });
  const bal = (date, accounts) => ({ date, categories: [{ name: '普通預金', amount: 0, accounts }], fileId: 'x' });
  const old = bal('2030-03-19', [acc('前日だけ停止', '2030-01-01T00:00:00+09:00')]);
  const m = staleAccounts([old, bal('2030-03-20', [
    acc('毎日更新', '2030-03-21T06:00:00+09:00'),
    acc('2日前', '2030-03-18T06:00:00+09:00'),
    acc('停止', '2030-03-10T23:30:00+09:00'),
    acc('日本時間で17日', '2030-03-16T20:00:00Z'),
    acc('古い形式'),
    acc('同名', '2030-03-20T06:00:00+09:00'), acc('同名', '2030-03-15T06:00:00+09:00'),
  ])]);
  assert.deepEqual([...m], [['停止', { since: '2030-03-10', days: 10 }], ['日本時間で17日', { since: '2030-03-17', days: 3 }], ['同名', { since: '2030-03-15', days: 5 }]]);
  assert.equal(staleAccounts([]).size, 0);
});
