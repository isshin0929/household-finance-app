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

test('ふりかえり：途中の月を除き、内訳のない年とは外食を比べず、食料品と電気は比べる', () => {
  const L = sample();
  assert.equal(B.lastFullMonth(L), '2030-11');
  assert.deepEqual(B.lookbackYears(L), ['2030', '2029', '2028']);
  assert.equal(B.monthsIn(L, '2029'), 12);
  const c = B.monthlyCosts(L, L.transactions, '2030');
  assert.deepEqual(c.map((x) => [x.key, Math.round(x.now), x.prev && Math.round(x.prev), x.reason]), [['food', 20000, 20000, ''], ['eatout', 4000, null, 'paypay'], ['power', 12000, 10000, '']]);
  assert.equal(B.costHeadline(c), '電気代が月2,000円増えた');
  assert.equal(B.costHeadline(c.filter((x) => x.key === 'eatout')), '去年とは比べられません');
});

test('ふりかえり：同じ季節の比較は途中の季節を見出しに使わず、内訳のない季節は出さない', () => {
  const L = sample();
  const p = B.seasonCosts(L, L.transactions, '2030', 'power');
  assert.deepEqual(p.years, ['2028', '2029', '2030']);
  assert.deepEqual(p.values[2], [{ value: 36000, partial: false }, { value: 36000, partial: false }, { value: 36000, partial: false }, { value: 24000, partial: true }]);
  assert.equal(p.hidden, false);
  assert.equal(B.seasonHeadline(p), '電気代は、どの季節も去年より高い');
  const f = B.seasonCosts(L, L.transactions, '2030', 'eatout');
  assert.deepEqual(f.values[1], [null, null, null, null]);
  assert.equal(f.hidden, true);
  assert.equal(B.seasonHeadline(f), '外食は、まだ去年と比べられない');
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
  assert.equal(t.versus, '去年の同じ時期より4.4万円良い結果です。');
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
  const F = B.seasonCosts(L, L.transactions, '2030', 'eatout');
  const f = B.seasonDetail(L, L.transactions, F, 0);
  assert.deepEqual([f.years, f.totals], [['2030'], [12000]]);
  assert.deepEqual(f.subs.map((x) => [x.name, x.values[0]]), [['外食', 12000]]);
  assert.equal(f.subcategory, '外食');
  // 食料品などは、外食だけを除いた食費
  const g = B.seasonDetail(L, L.transactions, B.seasonCosts(L, L.transactions, '2030', 'food'), 0);
  assert.deepEqual([g.years, g.totals, g.subs.map((x) => x.name)], [['2028', '2029', '2030'], [60000, 60000, 60000], ['食料品']]);
});

/** 月の収支を決めて作る帳簿（すべて架空）。 @param {Record<string, number>} nets  YYYY-MM → 収支 */
function book(nets, extra = []) {
  const rows = [...extra];
  for (const [ym, v] of Object.entries(nets)) rows.push(tx(`${ym}-01`, 100000, '収入', '給与', 'income'), tx(`${ym}-28`, 100000 - v, '住宅', '家賃・地代'));
  const end = Object.keys(nets).sort().at(-1);
  rows.push(tx(`${end}-31`, 1, 'その他', '雑費'));
  return buildLedger([file('mf.json', JSON.stringify({ currency: 'JPY', transactions: rows }), 0)], emptyUserState());
}
const flat = (year, v, months = 12) => Object.fromEntries(Array.from({ length: months }, (_, i) => [`${year}-${p2(i + 1)}`, v]));

test('黒字ペース：年末は来年の目標、途中の年は残りの月で必要な額と見通し', () => {
  const y = book(flat(2030, -10000));
  const a = B.blackPace(y, y.transactions);
  assert.deepEqual([a.target, a.baseLabel, a.months, Math.round(a.need), a.progress], ['2031', '2030年', 0, 10000, 0]);
  // 3月まで月4000円良くなった：残り9か月は去年のままなら (−6000×3 − 10000×9)、このペースなら −6000×12
  const L = book({ ...flat(2030, -10000), ...flat(2031, -6000, 3) });
  const b = B.blackPace(L, L.transactions);
  assert.deepEqual([b.target, b.months, b.left, Math.round(b.need)], ['2031', 3, 9, 12000]);
  assert.ok(Math.abs(b.forecast + 72000) < 10);
  assert.ok(Math.abs(b.progress - 0.4) < 0.01);
  // 1年分の記録がないときは出さない
  const s = book(flat(2030, -10000, 5));
  assert.equal(B.blackPace(s, s.transactions), null);
});

test('黒字ペース：もう払わない支出は元の年からだけ除く', () => {
  const L = book({ ...flat(2030, -10000), ...flat(2031, -10000, 3) }, [tx('2030-08-10', 60000, '自動車', '車検', 'expense', 'サンプル銀行', 'テスト車検')]);
  const t = L.transactions.find((x) => x.description === 'テスト車検');
  const a = B.blackPace(L, L.transactions);
  assert.ok(a.candidates.includes(t));
  assert.ok(!a.candidates.some((x) => x.subcategory === '家賃・地代'));
  const b = B.blackPace(L, L.transactions, { [t.id]: 'yes' });
  assert.equal(b.base, a.base);
  assert.equal(Math.round(b.shift), 60000);
  assert.deepEqual(b.ended, { count: 1, total: 60000 });
});

test('固定費の変化：始まった・値上がり・止まったを、途中の月で誤らずに出す', () => {
  const monthsOf = (from, to) => { const out = []; for (let m = from; m <= to; m++) out.push(`${2030 + Math.floor((m - 1) / 12)}-${p2(((m - 1) % 12) + 1)}`); return out; };
  const pay = (name, from, to, amount) => monthsOf(from, to).map((m, i) => tx(`${m}-10`, typeof amount === 'function' ? amount(i) : amount, '趣味・娯楽', '会費', 'expense', 'サンプル銀行', name));
  const make = (last, extra) => {
    const rows = [...pay('ずっと同じ', 1, last, 3000), ...extra, tx(`${monthsOf(last, last)[0]}-20`, 500, '食費', '食料品')];
    return buildLedger([file('mf.json', JSON.stringify({ currency: 'JPY', transactions: rows }), 0)], emptyUserState());
  };
  // 12か月目は20日まで（途中）。そろっているのは11か月目まで
  const L = make(12, [
    ...pay('あたらしい', 10, 12, 2000), ...pay('ねあがり', 1, 12, (i) => (i < 10 ? 1000 : 1200)), ...pay('とまった', 1, 9, 5000),
    ...pay('今月まだ', 1, 11, 4000), ...pay('ばらばら', 1, 12, (i) => 3000 + i * 700), ...pay('まとめ払い', 1, 12, (i) => (i < 11 ? 1000 : 9000)),
    ...pay('三回だけ', 7, 9, 1300),
    ...pay('分類がえ', 1, 9, 2600).map((x) => ({ ...x, category: '現金・カード', subcategory: 'カード引き落とし' })), ...pay('分類がえ', 10, 12, 2600),
    ...pay('なまえ確定前', 1, 11, 2700), ...pay('テスト国内利用 ABC なまえ確定前', 12, 12, 2700), ...pay('せいきゅう', 1, 10, 1900), ...pay('せいきゅう 11ガツセイキュウ', 11, 11, 1900),
    ...pay('口座がえ', 1, 10, 2500), ...pay('口座がえ', 11, 12, 2500).map((x) => ({ ...x, account: { institution_name: 'べつの銀行', name: 'べつの銀行' } })), tx('2030-01-15', 500, '食費', '食料品', 'expense', 'べつの銀行'),
  ]);
  const r = B.fixedChanges(L);
  assert.deepEqual(r.map((x) => [x.type, x.name, x.before, x.amount, x.month]), [
    ['started', 'あたらしい', 0, 2000, '2030-10'], ['raised', 'ねあがり', 1000, 1200, '2030-11'], ['stopped', 'とまった', 0, 5000, '2030-09'],
  ]);
  assert.equal(B.fixedChanges(L, { [r[0].key]: 'exclude' }).length, 2);
});

test('支出の比較：2か月に1回の支払いは前回と比べ、払わない月は増減に数えない', () => {
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    rows.push(tx(`2030-${p2(m)}-18`, 10000 + m * 100, '水道・光熱費', '電気代'), tx(`2030-${p2(m)}-31`.replace(/-(02|04|06|09|11)-31$/, '-$1-28'), 1, 'その他', '雑費'));
    if (m % 2) rows.push(tx(`2030-${p2(m)}-26`, 5000 + m * 300, '水道・光熱費', '水道代'));
  }
  const L = buildLedger([file('mf.json', JSON.stringify({ currency: 'JPY', transactions: rows }), 0)], emptyUserState());
  const K = '水道・光熱費::水道代';
  const get = (key) => B.comparePeriod(L, L.transactions, 'month', key, 'expense');
  const paid = get('2030-11'); // 9月 7,700円 → 11月 8,300円
  assert.deepEqual([paid.diffs.get(K), paid.diffs.get('水道・光熱費'), paid.cycles.get(K)], [600, 700, { paid: true, month: '2030-09' }]);
  const skip = get('2030-10');
  assert.deepEqual([skip.diffs.get(K), skip.diffs.get('水道・光熱費'), skip.cycles.get(K)], [0, 100, { paid: false, month: '2030-09' }]);
  assert.equal(get('2030-11').diffs.get('水道・光熱費::電気代'), 100);
  // 年どうしの比較には影響しない
  assert.equal(B.comparePeriod(L, L.transactions, 'year', '2030', 'expense').cycles.size, 0);
});

test('明細のそろい方：月末に明細がなくても、月末日付の毎朝のファイルがあればその月はそろったとみなす', () => {
  const rows = Array.from({ length: 12 }, (_, i) => tx(`2030-${p2(i + 1)}-10`, 1000, '食費', '食料品'));
  const json = (list) => JSON.stringify({ currency: 'JPY', transactions: list });
  const at = (day) => buildLedger([file('mf.json', json(rows.slice(0, 11)), 0), file(`mf-transactions-${day}.json`, json(rows.slice(10)), 1)], emptyUserState());
  const before = at('2030-12-30');
  assert.deepEqual([before.coverage.mf.to, B.lastFullMonth(before)], ['2030-12-30', '2030-11']);
  const after = at('2030-12-31');
  assert.deepEqual([after.coverage.mf.to, B.lastFullMonth(after)], ['2030-12-31', '2030-12']);
  assert.equal(B.comparePeriod(after, after.transactions, 'month', '2030-12', 'expense').reason, '');
});

test('途中から始まった口座：新しく作ったと答えた口座は、不足とみなさず比較にも入れる', () => {
  const L = sample({ late: true });
  const M = { ...L, newAccounts: new Set(['あとから銀行']) };
  assert.equal(B.lateAccounts(L.transactions, '2029', L.newAccounts).length, 1);
  assert.equal(B.lateAccounts(M.transactions, '2029', M.newAccounts).length, 0);
  // 比べる額に、あとから銀行の入金 15,000×11 が入る
  assert.equal(B.yearSummary(L, L.transactions, '2030').versus, '去年の同じ時期より4.4万円良い結果です。');
  const s = B.yearSummary(M, M.transactions, '2030');
  assert.deepEqual([s.versus, s.late], ['去年の同じ時期より20.9万円良い結果です。', []]);
});

test('ふりかえり：食費は「食料品など」と「外食（カフェを含む）」に分け、合計は食費と一致する', () => {
  const t = (subcategory) => ({ category: '食費', subcategory });
  const hit = (s) => B.COSTS.filter((c) => c.match(t(s))).map((c) => c.key);
  assert.deepEqual(['食料品', '外食', 'カフェ', 'その他食費', ''].map(hit), [['food'], ['eatout'], ['eatout'], ['food'], ['food']]);
});
