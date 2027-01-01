// AI用のデータのテスト（すべて架空の値）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { aiPeriod, aiReport } from '../src/core/ai-export.js';

const p2 = (n) => String(n).padStart(2, '0');
const tx = (date, amount, category, subcategory, type, description, account = 'ひみつ銀行') => ({ account: { institution_name: account, name: account }, amount, category, subcategory, date, description, type });

function sample() {
  const rows = [];
  for (const y of [2028, 2029, 2030]) for (let m = 1; m <= 12; m++) {
    const d = `${y}-${p2(m)}`;
    if (d <= '2030-11') rows.push(tx(`${d}-28`, 200000, '収入', '給与', 'income', 'ひみつ商事 給与'));
    rows.push(tx(`${d}-10`, y === 2030 ? 12000 : 10000, '水道・光熱費', '電気代', 'expense', 'ひみつ電力'));
    if (d <= '2028-06') rows.push(tx(`${d}-27`, 5000, 'その他', 'その他', 'expense', '口座振替 PAYPAYカ-ド'));
    if (y === 2030) rows.push(tx(`${d}-05`, 15000, '収入', 'その他入金', 'income', 'ひみつ入金', 'ないしょ銀行'));
  }
  rows.push(tx('2030-05-01', 1000000, '収入', 'その他入金', 'income', 'ひみつ満期'));
  const balances = [{ date: '2030-11-30', categories: [{ name: '普通預金', amount: 500000, accounts: [{ name: 'ひみつ銀行', amount: 500000 }] }] }];
  const files = [['mf.json', { currency: 'JPY', transactions: rows }], ['mf-balances.json', { balances }]].map(([name, v], seq) => ({ id: name, name, text: JSON.stringify(v), importedAt: '2031-01-01T00:00:00Z', seq }));
  const user = emptyUserState();
  const t = buildLedger(files, user).transactions.find((x) => x.amount === 1000000);
  user.oneOffs[t.id] = 'yes';
  user.memos[t.id] = 'ひみつのメモ';
  return buildLedger(files, user);
}

test('AI用のデータ：店名・口座名・メモを入れず、合計と注意書きを正しく出す', () => {
  const s = aiReport(sample(), { today: '2030-12-15', years: 0, budgets: { 食費: 30000 } });
  assert.doesNotMatch(s, /ひみつ|ないしょ/);
  // 2030年は11月まで：収入 (200,000+15,000)×11＋1,000,000、支出 12,000×11
  assert.match(s, /^2030,11,3365000,132000,3233000,2233000$/m);
  assert.match(s, /^2030-05,1215000,12000,1203000,203000,/m);
  assert.match(s, /明細がまだそろっていない月：2030-12/);
  assert.match(s, /PayPay の内訳がない月：/);
  assert.match(s, /2030年の途中から記録が始まった口座が1件|2030-05,収入,収入,その他入金,1000000/);
  assert.match(s, /^2030-11-30,500000,0,500000,500000$/m);
  assert.match(s, /^食費,30000$/m);
  // 期間を絞ると古い年は出ない
  assert.doesNotMatch(aiReport(sample(), { today: '2030-12-15', years: 1 }), /2029-|^2029,/m);
  // ファイル名に使う期間は、中身の「対象」と同じ
  for (const years of [0, 1, 2]) {
    const p = aiPeriod(sample(), { years });
    assert.ok(aiReport(sample(), { today: '2030-12-15', years }).includes(`対象：${p?.from}〜${p?.to}　`));
  }
  assert.deepEqual(aiPeriod(sample(), { years: 2 }), { from: '2029-01', to: '2030-12' });
  assert.equal(aiPeriod(buildLedger([], emptyUserState()), {}), null);
});
