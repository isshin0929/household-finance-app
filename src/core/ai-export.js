// @ts-check
/**
 * AI に読ませるための家計データ（1つの Markdown。表は CSV）。DOM 非依存、純関数。
 * 集計した数字だけを入れ、口座名・店名・明細の内容・メモは入れない。
 */
import { assetSeries, cashBasis, expenseOf, fixedCostPlan, fixedMonthly, incomeOf, isCashflow, summarizeBy } from './analytics.js';
import { lastFullMonth, lateAccounts, lookbackYears, lumpMonths, yearNet } from './lookback.js';
import { addMonths, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {import('./ledger.js').Ledger} Ledger */

/** @param {unknown} v */
const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
/** @param {string[]} head @param {unknown[][]} rows */
const table = (head, rows) => ['```csv', head.map(cell).join(','), ...rows.map((r) => r.map((v) => cell(typeof v === 'number' ? Math.round(v) : v)).join(',')), '```'].join('\n');

/** 続いている月をまとめる（2024-01〜2024-11）。 @param {string[]} months 昇順 */
function ranges(months) {
  /** @type {[string, string][]} */
  const out = [];
  for (const m of months) {
    const last = out[out.length - 1];
    if (last && addMonths(last[1], 1) === m) last[1] = m;
    else out.push([m, m]);
  }
  return out.map(([a, b]) => (a === b ? a : `${a}〜${b}`)).join('、');
}

/**
 * 書き出す期間。ファイル名と中身の「対象」を同じにするため、ここだけで決める。
 * @param {Ledger} L
 * @param {{cash?: boolean, years?: number}} o
 * @returns {{from: string, to: string} | null} 'YYYY-MM'。明細がなければ null
 */
export function aiPeriod(L, o) {
  const all = o.cash ? cashBasis(L.transactions) : L.transactions;
  if (!all.length) return null;
  const to = monthOf(all[0].date);
  const oldest = monthOf(all[all.length - 1].date);
  const cut = o.years ? `${Number(to.slice(0, 4)) - o.years + 1}-01` : oldest;
  return { from: cut > oldest ? cut : oldest, to };
}

/**
 * @param {Ledger} L
 * @param {{today: string, cash?: boolean, years?: number, budgets?: Record<string, number>, fixedOverrides?: Record<string, 'include'|'exclude'>}} o
 *   years: 直近の年数（0 = 全期間）
 * @returns {string}
 */
export function aiReport(L, o) {
  const all = o.cash ? cashBasis(L.transactions) : L.transactions;
  const period = aiPeriod(L, o);
  if (!period) return '';
  const last = lastFullMonth(L);
  const { from, to: newest } = period;
  const txs = all.filter((t) => monthOf(t.date) >= from);
  const months = summarizeBy(txs, 'month');
  const keys = [...months.keys()];
  const years = [...new Set(keys.map((k) => k.slice(0, 4)))];
  const partial = keys.filter((k) => !last || k > last);
  const lump = [...lumpMonths(txs)].sort();
  const thisYear = newest.slice(0, 4);
  const partMark = (/** @type {string} */ y) => (y === thisYear && last < `${y}-12` ? `${y}（途中）` : y);

  // 月・年ごとの一度きり
  /** @type {Map<string, number>} */
  const oneOff = new Map();
  for (const t of txs) if (t.oneOff && isCashflow(t)) oneOff.set(monthOf(t.date), (oneOff.get(monthOf(t.date)) ?? 0) + incomeOf(t) - expenseOf(t));
  const plan = fixedCostPlan(L.transactions, o.fixedOverrides ?? {});
  const fixed = fixedMonthly(txs, plan.items);

  /** 分類ごとの合計の多い順 @type {Map<string, number>} */
  const catTotal = new Map();
  /** 中分類 × 年 @type {Record<'expense'|'income', Map<string, Map<string, number>>>} */
  const subs = { expense: new Map(), income: new Map() };
  for (const t of txs) {
    if (!isCashflow(t)) continue;
    const e = expenseOf(t);
    if (e) catTotal.set(t.category, (catTotal.get(t.category) ?? 0) + e);
    for (const [kind, v] of /** @type {['expense'|'income', number][]} */ ([['expense', e], ['income', incomeOf(t)]])) {
      if (!v) continue;
      const k = JSON.stringify([t.category, t.subcategory || '未分類']);
      const m = subs[kind].get(k) ?? new Map();
      m.set(t.date.slice(0, 4), (m.get(t.date.slice(0, 4)) ?? 0) + v);
      subs[kind].set(k, m);
    }
  }
  const cats = [...catTotal].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  const subTable = (/** @type {'expense'|'income'} */ kind) =>
    table(['大分類', '中分類', ...years.map(partMark)], [...subs[kind]].map(([k, m]) => ({ k, m, s: [...m.values()].reduce((a, b) => a + b, 0) })).sort((a, b) => b.s - a.s).map(({ k, m }) => [.../** @type {string[]} */ (JSON.parse(k)), ...years.map((y) => m.get(y) ?? 0)]));

  // 途中から記録が始まった口座（名前は出さない）
  const lateNotes = years.map((y) => ({ y, late: lateAccounts(all, y, L.newAccounts).filter((a) => a.since.startsWith(y)) })).filter((x) => x.late.length);

  /** 月ごとの最後の残高 @type {Map<string, ReturnType<typeof assetSeries>[number]>} */
  const assets = new Map();
  for (const a of assetSeries(L.balances)) if (monthOf(a.date) >= from) assets.set(monthOf(a.date), a);
  /** @type {Map<string, number>} */
  const kinds = new Map();
  const kindOf = (/** @type {ReturnType<typeof assetSeries>[number]} */ a, /** @type {string} */ name) => a.categories.filter((c) => c.name === name).reduce((s, c) => s + (c.accounts ?? []).reduce((x, y) => x + y.amount, 0), 0);
  for (const a of assets.values()) for (const c of a.categories) kinds.set(c.name, Math.max(kinds.get(c.name) ?? 0, Math.abs(kindOf(a, c.name))));
  const kindNames = [...kinds].sort((a, b) => b[1] - a[1]).map(([n]) => n);

  /** 固定費を中分類ごとにまとめる（支払い先は出さない） @type {Map<string, {c: string, s: string, n: number, v: number}>} */
  const fx = new Map();
  for (const x of plan.items) {
    const k = JSON.stringify([x.category, x.subcategory]);
    const g = fx.get(k) ?? { c: x.category, s: x.subcategory || '未分類', n: 0, v: 0 };
    g.n++;
    g.v += x.monthlyAmount;
    fx.set(k, g);
  }
  const marked = txs.filter((t) => t.oneOff && isCashflow(t));
  const goals = Object.entries(o.budgets ?? {}).filter(([, v]) => v > 0);
  const full = lookbackYears(L);

  /** @type {(string|null)[]} */
  const notes = [
    '- 金額の単位は円。支出は返金を差し引いた額。',
    o.cash ? '- 月は、口座から引き落とされた日で分けている。' : '- 月は、お金を使った日で分けている（カードの引き落とし日ではない）。',
    '- 自分・家族の口座どうしの移動、カード代の引き落とし、チャージは、二重に数えないよう収入・支出から除いている。',
    partial.length ? `- 明細がまだそろっていない月：${ranges(partial)}。ほかの月と比べない。「年ごとの収支」には含めていないが、中分類の表の年の合計には含まれる。` : null,
    lump.length ? `- PayPay の内訳がない月：${ranges(lump)}。PayPay の支払いが引き落とし額だけで入っていて、費目に分かれていない。この期間の費目ごとの金額（とくに食費・日用品など）は、実際より少なく出る。合計は比べられる。` : null,
    ...lateNotes.map(({ y, late }) => `- ${y}年の途中から記録が始まった口座が${late.length}件ある（${late.map((a) => a.since).join('、')}から）。その前の収入・支出は一部が抜けているので、前後の年の合計をそのまま比べない。`),
    marked.length ? '- 「一度きり」は、毎年は出てこない大口として本人が印を付けたもの。ふだんの家計の力を見るときは除く。' : '- 「一度きり」の印は、この期間には付いていない。保険金・車の購入などの大口が、ふだんの収支に混じっている可能性がある。',
    '- 資産の増減には、株などの値動きと、口座の連携が付いた・外れた影響も含まれる。収支とは一致しない。',
    '- 増減の理由はこのデータには書かれていない。',
  ];

  return [
    '# 家計データ（AI 分析用）',
    `作成日：${o.today}　対象：${from}〜${newest}　明細がそろっている最後の月：${last || 'なし'}`,
    '## 答えるときのお願い',
    ['- 日本語で、結論から短く答える。', '- 使った数字と期間を示す。', '- 比べるときは、同じ月・同じ季節どうし、または同じ月数どうしで比べる。', '- 理由を推測したときは「推測」と書く。わからないことは質問する。'].join('\n'),
    '## 読むときの注意',
    notes.filter(Boolean).join('\n'),
    '## 年ごとの収支',
    table(
      ['年', '数えた月', '収入', '支出', '収支', '一度きりを除く収支'],
      years.map((y) => {
        const n = yearNet(L, txs, y);
        const r = keys.filter((k) => k.startsWith(y) && k <= `${y}-${String(n.months).padStart(2, '0')}`);
        const sum = (/** @type {'income'|'expense'} */ f) => r.reduce((a, k) => a + (months.get(k)?.[f] ?? 0), 0);
        return full.includes(y) ? [y, r.length, sum('income'), sum('expense'), n.raw, n.net] : [y, 0, 0, 0, 0, 0];
      }).filter((r) => r[1]),
    ),
    '## 月ごとの収支',
    table(['月', '収入', '支出', '収支', '一度きりを除く収支', 'うち固定費'], keys.map((k) => { const m = /** @type {NonNullable<ReturnType<typeof months.get>>} */ (months.get(k)); return [k, m.income, m.expense, m.net, m.net - (oneOff.get(k) ?? 0), fixed.get(k)?.total ?? 0]; })),
    '## 月ごとの支出（大分類）',
    table(['月', ...cats], keys.map((k) => [k, ...cats.map((c) => months.get(k)?.byCategory.get(c) ?? 0)])),
    '## 月ごとの光熱費・通信費など',
    monthlySubs(txs, keys),
    '## 年ごとの支出（中分類）',
    subTable('expense'),
    '## 年ごとの収入（中分類）',
    subTable('income'),
    '## いまの固定費（月あたり）',
    fx.size ? table(['大分類', '中分類', '件数', '月あたり'], [...fx.values()].sort((a, b) => b.v - a.v).map((g) => [g.c, g.s, g.n, g.v])) : 'なし',
    '## 一度きりの入出金',
    marked.length ? table(['月', '種類', '大分類', '中分類', '金額'], [...marked].reverse().map((t) => [monthOf(t.date), incomeOf(t) ? '収入' : '支出', t.category, t.subcategory || '未分類', incomeOf(t) || expenseOf(t)])) : 'なし',
    '## 資産（月の最後の残高）',
    assets.size ? table(['日付', '資産総額', '負債', '純資産', ...kindNames], [...assets.values()].map((a) => [a.date, a.assets, a.liabilities, a.net, ...kindNames.map((n) => kindOf(a, n))])) : 'なし',
    goals.length ? '## 月の目標金額' : null,
    goals.length ? table(['分類', '目標'], goals.map(([k, v]) => [k.replace('::', '／'), v])) : null,
  ].filter((x) => x != null).join('\n\n') + '\n';
}

/** 物価や使用量の変化を見やすい費目の、月ごとの金額。 @param {Tx[]} txs @param {string[]} keys */
function monthlySubs(txs, keys) {
  const names = ['食料品', '外食', '電気代', 'ガス・灯油代', '水道代', '携帯電話', 'インターネット', 'ガソリン'];
  /** @type {Map<string, number>} */
  const m = new Map();
  for (const t of txs) if (isCashflow(t) && names.includes(t.subcategory)) m.set(`${monthOf(t.date)} ${t.subcategory}`, (m.get(`${monthOf(t.date)} ${t.subcategory}`) ?? 0) + expenseOf(t));
  const used = names.filter((n) => keys.some((k) => m.get(`${k} ${n}`)));
  return used.length ? table(['月', ...used], keys.map((k) => [k, ...used.map((n) => m.get(`${k} ${n}`) ?? 0)])) : 'なし';
}
