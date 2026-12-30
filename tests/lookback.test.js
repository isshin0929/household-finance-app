// ふりかえり画面の計算のテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import * as B from '../src/core/lookback.js';

const tx = (date, amount, category, subcategory, type = 'expense', account = 'サンプル銀行', description = `${subcategory} テスト`) => ({ account: { institution_name: account, name: account }, amount, category, date, description, subcategory, type });
const p2 = (n) => String(n).padStart(2, '0');
const file = (name, text, seq) => ({ id: name, name, text, importedAt: '2031-01-01T00:00:00Z', seq });
const H = '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号';

/** 2028年1月〜2030年12月15日。PayPay の内訳は2030年1〜11月だけ。 */
function sample({ late = false, oneOff = false } = {}) {
  const rows = [];
  for (const y of [2028, 2029, 2030]) for (let m = 1; m <= 12; m++) {
    const d = `${y}-${p2(m)}`;
    if (d <= '2030-11') rows.push(tx(`${d}-28`, 200000, '収入', '給与', 'income'), tx(`${d}-28`, 180000 + (y === 2029 ? 30000 : 25000), '住宅', '家賃・地代'));
    rows.push(tx(`${d}-10`, y === 2030 ? 12000 : 10000, '水道・光熱費', '電気代'), tx(`${d}-11`, 20000, '食費', '食料品'));
    if (y < 2030) rows.push(tx(`${d}-27`, 5000, 'その他', 'その他', 'expense', 'サンプル銀行', '口座振替 PAYPAYカ-ド'));
  }
  if (late) for (let m = 1; m <= 11; m++) rows.push(tx(`2030-${p2(m)}-05`, 15000, '収入', 'その他入金', 'income', 'あとから銀行'));
  if (oneOff) rows.push(tx('2030-05-01', 1000000, '収入', 'その他入金', 'income', 'サンプル銀行', 'テスト満期'));
  const pp = Array.from({ length: 11 }, (_, i) => `2030/${p2(i + 1)}/05 12:00:00,"4,000",-,-,-,-,-,支払い,テスト食堂,PayPay残高,-,-,N${i}`);
  const files = [file('mf.json', JSON.stringify({ currency: 'JPY', transactions: rows }), 0), file('paypay-2030.csv', [H, ...pp].join('\n'), 1)];
  let L = buildLedger(files, emptyUserState());
  const user = emptyUserState();
  for (const t of L.transactions) if (t.source === 'paypay') user.overrides[t.id] = { category: '食費', subcategory: '外食' };
  if (oneOff) user.oneOffs[L.transactions.find((t) => t.description === 'テスト満期').id] = 'yes';
  L = buildLedger(files, user);
  return L;
}

test('ふりかえり：途中の月を除き、内訳のない年とは食費を比べず、電気は比べる', () => {
  const L = sample();
  assert.equal(B.lastFullMonth(L), '2030-11');
  assert.deepEqual(B.lookbackYears(L), ['2030', '2029', '2028']);
  assert.equal(B.monthsIn(L, '2029'), 12);
  const c = B.monthlyCosts(L, L.transactions, '2030');
  assert.deepEqual(c.map((x) => [x.key, Math.round(x.now), x.prev && Math.round(x.prev), x.reason]), [['food', 24000, null, 'paypay'], ['power', 12000, 10000, '']]);
  assert.equal(B.costHeadline(c), '電気代が月2,000円増えた');
  assert.equal(B.costHeadline(c.filter((x) => x.key === 'food')), '去年とは比べられません');
});

test('ふりかえり：同じ季節の比較は途中の季節を見出しに使わず、内訳のない季節は出さない', () => {
  const L = sample();
  const p = B.seasonCosts(L, L.transactions, '2030', 'power');
  assert.deepEqual(p.years, ['2028', '2029', '2030']);
  assert.deepEqual(p.values[2], [{ value: 36000, partial: false }, { value: 36000, partial: false }, { value: 36000, partial: false }, { value: 24000, partial: true }]);
  assert.equal(p.hidden, false);
  assert.equal(B.seasonHeadline(p), '電気代は、どの季節も去年より高い');
  const f = B.seasonCosts(L, L.transactions, '2030', 'food');
  assert.deepEqual(f.values[1], [null, null, null, null]);
  assert.equal(f.hidden, true);
  assert.equal(B.seasonHeadline(f), '食費は、まだ去年と比べられない');
});

test('ふりかえり：黒字までの額、去年の同じ時期との差、途中から始まった口座の注意', () => {
  const L = sample();
  const s = B.yearSummary(L, L.transactions, '2030');
  // 月 200000-205000-12000-20000-4000 = -41000 が11か月
  assert.deepEqual([s.months, s.net], [11, -451000]);
  assert.equal(s.goal, '12月に45.1万円残せば、年間で黒字です。');
  // 去年は月 200000-210000-10000-20000-5000 = -45000（引き落としは前月分として計上）
  assert.equal(s.versus, '去年の同じ時期より4.4万円良い結果です。');
  assert.match(B.yearSummary(L, L.transactions, '2029').goal, /の改善で黒字でした/);
  const M = sample({ late: true, oneOff: true });
  const t = B.yearSummary(M, M.transactions, '2030');
  assert.deepEqual(t.late, [{ account: 'あとから銀行', since: '2030-01' }]);
  assert.equal(t.versus, '前からある口座だけで比べると、去年の同じ時期より4.4万円良い結果です。');
  assert.deepEqual([t.oneOffs, t.raw - t.net], [1, 1000000]);
});

test('支出の比較：前の月・途中の年・途中の月・内訳のない月・あとからの口座', () => {
  const L = sample();
  const m = B.comparePeriod(L, L.transactions, 'month', '2030-01', 'expense');
  assert.equal(m.reason, '');
  assert.equal(m.than, '12月');
  assert.equal(m.diffs.get('水道・光熱費'), 2000);
  assert.equal(m.diffs.get('水道・光熱費::電気代'), 2000);
  // PayPay の内訳がない月は食費を出さず、電気は比べる
  const o = B.comparePeriod(L, L.transactions, 'month', '2029-11', 'expense');
  assert.deepEqual([o.than, o.diffs.get('食費'), o.diffs.get('水道・光熱費'), o.blind.includes('食費')], ['10月', null, 0, true]);
  const n = B.comparePeriod(L, L.transactions, 'month', '2030-03', 'expense');
  assert.deepEqual([n.than, n.diffs.get('食費'), n.diffs.get('水道・光熱費'), n.blind], ['2月', 0, 0, []]);
  // 途中の月・記録の始まる前とは比べない
  assert.equal(B.comparePeriod(L, L.transactions, 'month', '2030-12', 'expense').reason, 'partial');
  assert.equal(B.comparePeriod(L, L.transactions, 'month', '2028-01', 'expense').reason, 'none');
  // 途中の年は11月までどうし（電気 12,000×11 − 10,000×11）
  const y = B.comparePeriod(L, L.transactions, 'year', '2030', 'expense');
  assert.equal(y.than, '去年の同じ時期（11月まで）');
  assert.equal(y.diffs.get('水道・光熱費'), 22000);
  // あとから記録が始まった口座の収入は両方から除く
  const M = sample({ late: true });
  const i = B.comparePeriod(M, M.transactions, 'month', '2030-01', 'income');
  assert.equal(i.now, 200000);
  assert.equal(i.late[0].account, 'あとから銀行');
});

test('ふりかえり：季節の棒の内訳は、棒の合計と一致し、途中の月は出さない', () => {
  const L = sample();
  const Z = B.seasonCosts(L, L.transactions, '2030', 'power');
  const d = B.seasonDetail(L, L.transactions, Z, 3);
  assert.deepEqual(d.years, ['2028', '2029', '2030']);
  assert.deepEqual(d.totals, [30000, 30000, 24000]);
  assert.deepEqual(d.months.map((x) => x.values), [[10000, 10000, 12000], [10000, 10000, 12000], [10000, 10000, null]]);
  assert.deepEqual([d.category, d.subcategory, d.range], ['水道・光熱費', '電気代', { from: '2030-10-01', to: '2030-11-30' }]);
  // 内訳のない年は出さず、中分類ごとの合計も棒と合う
  const F = B.seasonCosts(L, L.transactions, '2030', 'food');
  const f = B.seasonDetail(L, L.transactions, F, 0);
  assert.deepEqual([f.years, f.totals], [['2030'], [72000]]);
  assert.deepEqual(f.subs.map((x) => [x.name, x.values[0]]), [['食料品', 60000], ['外食', 12000]]);
  assert.equal(f.subcategory, '');
});
