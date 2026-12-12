#!/usr/bin/env node
// 実データで受け入れ条件を確認するスクリプト（実データはリポジトリに置かないこと）。
//   node scripts/verify.mjs <家計データのフォルダ>
// フォルダ内の *.json / *.csv をファイル名順に取り込み、受け入れ条件を表示する。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildLedger, emptyUserState, withCategoryEdit } from '../src/core/ledger.js';
import { learnKeyFor } from '../src/core/categorize.js';
import { assetSeries, detectRecurring, monthly, paypayAnalysis } from '../src/core/analytics.js';

const dir = process.argv[2];
if (!dir) {
  console.error('使い方: node scripts/verify.mjs <データフォルダ>');
  process.exit(2);
}
const names = readdirSync(dir).filter((n) => /\.(json|csv)$/i.test(n) && n !== 'verify-expect.json').sort();
let seq = 0;
const load = (n) => {
  const text = readFileSync(join(dir, n), 'utf8');
  return { id: createHash('sha256').update(text).digest('hex'), name: n, text, importedAt: new Date().toISOString(), seq: seq++ };
};
const files = names.map(load);
const user = emptyUserState();

const t0 = performance.now();
const L = buildLedger(files, user);
const ms = Math.round(performance.now() - t0);

let failed = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'OK ' : 'NG '} ${label}${detail ? `  (${detail})` : ''}`);
};
const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;

console.log(`取り込み: ${files.length}ファイル / 明細 ${L.transactions.length}件 / ${ms}ms`);
for (const f of L.files) console.log(`  - ${f.file.name}: ${f.kind} ${f.count}件${f.error ? ' エラー: ' + f.error : ''}`);

// 期待値（実データ固有の金額・日付）はリポジトリに置かず、データフォルダの verify-expect.json から読む。
// 例: {"month":"YYYY-MM","paypayTotal":0,"paypayCredit":0,"charge":{"date":"YYYY-MM-DD","amount":0},
//      "cardDebit":{"date":"YYYY-MM-DD","amount":0},"year":{"year":"YYYY","bankCharges":0,"payCount":0,"payTotal":0}}
/** @type {any} */
let E = {};
try {
  E = JSON.parse(readFileSync(join(dir, 'verify-expect.json'), 'utf8'));
} catch {
  console.log('（verify-expect.json がないため、金額の照合は省略します）');
}

// 1. 対象月の PayPay 支払いが店別に表示される
if (E.month) {
  const [y, m] = E.month.split('-').map(Number);
  const pp = paypayAnalysis(L.transactions, { from: `${E.month}-01`, to: `${E.month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` });
  const credit = pp.payments.reduce((s, t) => s + (t.payment?.credit ?? 0), 0);
  check(`条件1: ${E.month} PayPay 支払い合計 ${yen(E.paypayTotal)}`, pp.total === E.paypayTotal, yen(pp.total));
  check(`条件1: うちクレジット分 ${yen(E.paypayCredit)}`, credit === E.paypayCredit, yen(credit));
  check('条件1: 店別ランキングが出る', pp.stores.length > 0, `${pp.stores.length}店`);
  const mon = monthly(L.transactions).get(E.month);
  console.log(`     ${E.month} 支出合計 ${yen(mon?.expense ?? 0)} 収入 ${yen(mon?.income ?? 0)}`);
}

// 2. 銀行からの PayPay チャージ（RTK ペイペイ）が振替になり、二重計上されない
if (E.charge) {
  const { date, amount } = E.charge;
  const rtk = L.transactions.find((t) => t.source === 'mf' && t.date === date && /RTK/.test(t.description) && t.amount === -amount);
  const chg = L.transactions.find((t) => t.source === 'paypay' && t.origType === 'チャージ' && t.amount === amount && t.date === date);
  check(`条件2: MF「RTK ペイペイ ${yen(amount)}」が振替`, rtk?.kind === 'transfer', rtk?.note);
  check(`条件2: PayPay チャージ ${yen(amount)} と相互に対応付け`, !!chg && rtk?.linkedId === chg.id && chg.linkedId === rtk?.id);
}

// 3. PayPayカード引き落とし：引き落とし月の支出に二重計上しない。
//    利用月の PayPay CSV があれば振替。なければ（2026-12-12 の決定）引き落とし額を利用月末の支出として計上する。
if (E.cardDebit) {
  const { date, amount } = E.cardDebit;
  const card = L.transactions.find((t) => t.source === 'mf' && /PAYPAY/i.test(t.description) && t.amount === -amount);
  const rec = L.cardRecon.find((r) => r.debitDate === date);
  check(`条件3: PAYPAYカ-ド ${yen(amount)} は引き落とし月の支出に入らない`, !!card && !(card.kind === 'expense' && card.date.slice(0, 7) === date.slice(0, 7)), card?.note);
  if (rec?.covered) check('条件3: 利用月の CSV があるので振替', card?.kind === 'transfer', card?.kind);
  else check('条件3: 利用月の CSV がないので利用月末の支出として計上', card?.kind === 'expense' && card.date < date.slice(0, 7), card?.date);
  console.log(`     照合: 引き落とし ${yen(rec?.debitAmount ?? 0)} / CSV ${rec?.covered ? yen(rec.expected) : '未取り込み'}`);
}

// 4. 冪等性：同じファイルを2回取り込んでも件数・合計が変わらない
const again = buildLedger([...files, ...names.map(load)], user);
const sum = (l) => l.transactions.reduce((s, t) => s + t.amount, 0);
check('条件4: 2回取り込んでも件数が同じ', again.transactions.length === L.transactions.length, `${L.transactions.length} → ${again.transactions.length}`);
check('条件4: 2回取り込んでも合計が同じ', sum(again) === sum(L));

// 5. 資産推移に残高スナップショット
const series = assetSeries(L.balances);
check('条件5: 資産推移の時点数 ≥ 13', series.length >= 13, `${series.length}時点`);

// 6. カテゴリ手動修正が同じ取引先の他の行にも適用
const fm = L.transactions.filter((t) => t.source === 'paypay' && t.kind === 'expense' && t.merchant.startsWith('ファミリーマート'));
if (fm.length >= 2) {
  const u2 = withCategoryEdit(user, fm[0], { category: '日用品', subcategory: 'その他日用品' }, 'merchant', learnKeyFor);
  const L2 = buildLedger(files, u2);
  const all = fm.map((t) => L2.byId.get(t.id));
  check('条件6: 1行の修正が同じチェーンの全行に適用', all.every((t) => t?.category === '日用品' && t.subcategory === 'その他日用品'), `${fm.length}行`);
} else {
  check('条件6: ファミリーマートの明細が2行以上必要', false);
}

// 年単位の突合
if (E.year) {
  const Y = E.year;
  const charges = L.transactions.filter((t) => t.source === 'paypay' && t.origType === 'チャージ' && t.date.startsWith(Y.year) && /銀行/.test(t.raw.method));
  const matched = charges.filter((t) => t.linkedId);
  check(`${Y.year}年: 銀行チャージ${Y.bankCharges}件がすべて RTK と対応付け`, charges.length === Y.bankCharges && matched.length === Y.bankCharges, `${matched.length}/${charges.length}`);
  const pays = L.transactions.filter((t) => t.source === 'paypay' && t.origType === '支払い' && t.date.startsWith(Y.year));
  const total = pays.reduce((s, t) => s - t.amount, 0);
  check(`${Y.year}年: 支払い${Y.payCount}件・${yen(Y.payTotal)}`, pays.length === Y.payCount && total === Y.payTotal, `${pays.length}件 ${yen(total)}`);
}

const recur = detectRecurring(L.transactions);
console.log(`定期支出（金額変動）${recur.length}件`);

const byType = {};
for (const r of L.reviews) byType[r.type] = (byType[r.type] ?? 0) + 1;
console.log('要確認:', byType);
console.log(`取り込みログ ${L.log.length}件`);
console.log(failed ? `\n${failed}件 NG` : '\nすべて OK');
process.exit(failed ? 1 : 0);
