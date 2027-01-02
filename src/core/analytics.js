// @ts-check
/** 集計・分析（DOM 非依存、純関数） */
import { addMonths, chainName, dayDiff, dictKey, median, monthOf, normText } from './util.js';

/**
 * @typedef {import('./ledger.js').Tx} Tx
 * @typedef {import('./ledger.js').Ledger} Ledger
 */

/** 収支に含める明細か（振替・ポイント調整は含めない）。 @param {Tx} t */
export function isCashflow(t) {
  return t.kind === 'expense' || t.kind === 'income' || t.kind === 'refund';
}

/** 支出額（正の値）への寄与。返金は支出の相殺としてマイナスに働く。 @param {Tx} t */
export function expenseOf(t) {
  if (t.kind === 'expense') return -t.amount;
  if (t.kind === 'refund') return -t.amount;
  return 0;
}

/** @param {Tx} t */
export function incomeOf(t) {
  return t.kind === 'income' ? t.amount : 0;
}

/**
 * @typedef {object} TxFilter
 * @property {string} [from]  YYYY-MM-DD
 * @property {string} [to]
 * @property {string} [account]
 * @property {string} [category]
 * @property {string} [subcategory]
 * @property {string} [keyword]
 * @property {number} [minAmount] 絶対値
 * @property {number} [maxAmount]
 * @property {string} [kind]   expense/income/transfer/refund/point/cashflow
 * @property {string} [source] mf/paypay
 */

/**
 * @param {Tx[]} txs
 * @param {TxFilter} f
 */
export function filterTx(txs, f) {
  const kw = f.keyword ? normText(f.keyword).toLowerCase() : '';
  return txs.filter((t) => {
    if (f.from && t.date < f.from) return false;
    if (f.to && t.date > f.to) return false;
    if (f.account && t.account !== f.account) return false;
    if (f.category && t.category !== f.category) return false;
    if (f.subcategory && t.subcategory !== f.subcategory) return false;
    if (f.source && t.source !== f.source) return false;
    if (f.kind) {
      if (f.kind === 'cashflow' ? !isCashflow(t) : t.kind !== f.kind) return false;
    }
    const a = Math.abs(t.amount);
    if (f.minAmount != null && a < f.minAmount) return false;
    if (f.maxAmount != null && a > f.maxAmount) return false;
    if (kw) {
      const hay = `${t.description} ${t.merchant} ${t.memo ?? ''} ${t.note ?? ''} ${t.category} ${t.subcategory}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

/**
 * @typedef {{month: string, income: number, expense: number, net: number,
 *   byCategory: Map<string, number>, bySub: Map<string, number>, incomeByCategory: Map<string, number>}} MonthSummary
 */

/**
 * 月別の収入・支出・カテゴリ別内訳。
 * @param {Tx[]} txs
 * @returns {Map<string, MonthSummary>}
 */
export function monthly(txs) {
  return summarizeBy(txs, 'month');
}

/**
 * 前月比・前年同月比。
 * @param {Map<string, MonthSummary>} months
 * @param {string} month
 */
export function compare(months, month) {
  const cur = months.get(month);
  const prev = months.get(addMonths(month, -1));
  const yoy = months.get(addMonths(month, -12));
  const ratio = (/** @type {number} */ a, /** @type {number|undefined} */ b) => (b ? (a - b) / b : null);
  return {
    cur,
    prev,
    yoy,
    expenseMoM: cur && prev ? ratio(cur.expense, prev.expense) : null,
    expenseYoY: cur && yoy ? ratio(cur.expense, yoy.expense) : null,
    incomeMoM: cur && prev ? ratio(cur.income, prev.income) : null,
    incomeYoY: cur && yoy ? ratio(cur.income, yoy.income) : null,
  };
}

/**
 * 日別の収入・支出（カレンダー用）。
 * @param {Tx[]} txs
 * @param {string} month YYYY-MM
 */
export function daily(txs, month) {
  /** @type {Map<string, {income: number, expense: number, count: number}>} */
  const out = new Map();
  for (const t of txs) {
    if (!isCashflow(t) || monthOf(t.date) !== month) continue;
    const d = out.get(t.date) ?? { income: 0, expense: 0, count: 0 };
    d.income += incomeOf(t);
    d.expense += expenseOf(t);
    d.count++;
    out.set(t.date, d);
  }
  return out;
}

/** 中分類の目標キーの区切り（大分類のみのキーはカテゴリ名そのまま）。 */
export const BUDGET_SEP = '::';
/** 目標（月予算）のキー。 @param {string} category @param {string} [sub] */
export function budgetKey(category, sub) {
  return sub ? `${category}${BUDGET_SEP}${sub}` : category;
}
/** @param {string} key */
export function parseBudgetKey(key) {
  const i = key.indexOf(BUDGET_SEP);
  return i < 0 ? { category: key, sub: '' } : { category: key.slice(0, i), sub: key.slice(i + BUDGET_SEP.length) };
}

/**
 * 目標（月予算）の消化。大分類・中分類どちらのキーにも対応する。
 * @param {Tx[]} txs
 * @param {{from: string, to: string}} range 集計期間
 * @param {Record<string, number>} budgets 月あたりの目標（キーは budgetKey）
 * @param {number} [factor] 期間の月数（年なら 12）
 */
export function budgetUsage(txs, range, budgets, factor = 1) {
  const cats = categoryBreakdown(txs, range, 'expense');
  return Object.entries(budgets)
    .filter(([, b]) => b > 0)
    .map(([key, monthlyBudget]) => {
      const { category, sub } = parseBudgetKey(key);
      const c = cats.find((x) => x.name === category);
      const spent = (sub ? c?.subs.find((x) => x.name === sub)?.value : c?.value) ?? 0;
      const budget = monthlyBudget * factor;
      return { key, category, sub, budget, spent, rate: spent / budget, remaining: budget - spent };
    })
    .sort((a, b) => b.rate - a.rate);
}

/** 固定費判定用に取引先名を丸める（月表記・数字の揺れを除く）。 @param {string} s */
export function fixedCostKey(s) {
  // カードの明細は、確定前だけ「◯◯国内利用 ABC」が前に付いたり、「12ガツセイキュウ」が後ろに付いたりする
  const name = chainName(s).replace(/^\S*国内利用 (?:[A-Z]{2,4} )?/, '').replace(/\s*\d{1,2}ガツセイキュウ$/, '');
  return dictKey(name).replace(/[0-9０-９]+/g, '#');
}

/**
 * 固定費の検出：同じ取引先で、3か月以上・対象期間の6割以上の月に、ほぼ同額（中央値±15%）の支出があるもの。
 * @param {Tx[]} txs
 * @param {{months?: number, tolerance?: number}} [opt]
 */
export function detectFixedCosts(txs, opt = {}) {
  const span = opt.months ?? 12;
  const tol = opt.tolerance ?? 0.15;
  const expenses = txs.filter((t) => t.kind === 'expense');
  if (!expenses.length) return [];
  const last = expenses.reduce((m, t) => (t.date > m ? t.date : m), '');
  const fromMonth = addMonths(monthOf(last), -(span - 1));
  /** @type {Map<string, Tx[]>} */
  const groups = new Map();
  for (const t of expenses) {
    if (monthOf(t.date) < fromMonth) continue;
    const k = `${fixedCostKey(t.merchant)}|${t.account}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const firstMonth = expenses.reduce((m, t) => (monthOf(t.date) < m ? monthOf(t.date) : m), monthOf(last));
  const effectiveSpan = Math.min(span, monthsBetween(firstMonth > fromMonth ? firstMonth : fromMonth, monthOf(last)));
  const out = [];
  for (const [key, g] of groups) {
    /** @type {Map<string, number>} */
    const perMonth = new Map();
    for (const t of g) perMonth.set(monthOf(t.date), (perMonth.get(monthOf(t.date)) ?? 0) - t.amount);
    const amounts = [...perMonth.values()];
    const med = median(amounts);
    if (med <= 0) continue;
    const steady = amounts.filter((a) => Math.abs(a - med) <= med * tol);
    if (steady.length < 3 || steady.length < effectiveSpan * 0.6) continue;
    const latest = g.reduce((a, b) => (a.date > b.date ? a : b));
    const days = g.map((t) => Number(t.date.slice(8, 10)));
    out.push({
      key,
      merchant: latest.description,
      account: latest.account,
      category: latest.category,
      subcategory: latest.subcategory,
      monthlyAmount: Math.round(med),
      months: steady.length,
      lastDate: latest.date,
      typicalDay: Math.round(median(days)),
      annual: Math.round(med * 12),
    });
  }
  return out.sort((a, b) => b.monthlyAmount - a.monthlyAmount);
}

/**
 * 定期支出（金額は変わるが、毎月または隔月の同じ日ごろに同じ取引先・口座から出ていく支出。口座振替のカード代・公共料金など）。
 * 固定費（ほぼ同額）として検出されたものは除く。PayPay の店舗払いは対象外。
 * @param {Tx[]} txs
 * @param {{months?: number, dayTolerance?: number}} [opt]
 */
export function detectRecurring(txs, opt = {}) {
  const span = opt.months ?? 12;
  const dayTol = opt.dayTolerance ?? 4;
  const expenses = txs.filter((t) => t.kind === 'expense' && t.source !== 'paypay');
  if (!expenses.length) return [];
  const last = expenses.reduce((m, t) => (t.date > m ? t.date : m), '');
  const fromMonth = addMonths(monthOf(last), -(span - 1));
  const firstMonth = expenses.reduce((m, t) => (monthOf(t.date) < m ? monthOf(t.date) : m), monthOf(last));
  const effectiveSpan = Math.min(span, monthsBetween(firstMonth > fromMonth ? firstMonth : fromMonth, monthOf(last)));
  const fixedKeys = new Set(detectFixedCosts(txs, { months: span }).map((x) => `${fixedCostKey(x.merchant)}|${x.account}`));
  /** @type {Map<string, Tx[]>} */
  const groups = new Map();
  for (const t of expenses) {
    if (monthOf(t.date) < fromMonth) continue;
    const k = `${fixedCostKey(t.merchant)}|${t.account}`;
    if (fixedKeys.has(k)) continue;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  /** 月をまたぐ日付の差（26日と翌月1日は5日差）。 @param {number} a @param {number} b */
  const dayGap = (a, b) => Math.min(Math.abs(a - b), 31 - Math.abs(a - b));
  const out = [];
  for (const [key, g] of groups) {
    /** @type {Map<string, Tx[]>} */
    const perMonth = new Map();
    for (const t of g) perMonth.set(monthOf(t.date), [...(perMonth.get(monthOf(t.date)) ?? []), t]);
    // 月に1〜2回だけ出ていく取引先に限る（日常の買い物を除く）
    const months = [...perMonth.values()];
    if (months.filter((m) => m.length <= 2).length < months.length * 0.8) continue;
    const day = Math.round(median(g.map((t) => Number(t.date.slice(8, 10)))));
    /** @type {number[]} */
    const amounts = [];
    /** @type {string[]} */
    const hitMonths = [];
    for (const [ym, m] of [...perMonth.entries()].sort()) {
      const hit = m.filter((t) => dayGap(Number(t.date.slice(8, 10)), day) <= dayTol);
      if (!hit.length) continue;
      amounts.push(-hit.reduce((s, t) => s + t.amount, 0));
      hitMonths.push(ym);
    }
    if (amounts.length < 3) continue;
    // 毎月か隔月か（水道料金などは2か月ごと）
    const gaps = hitMonths.slice(1).map((ym, i) => monthsBetween(hitMonths[i], ym) - 1);
    const bimonthly = gaps.filter((g) => g === 2).length >= gaps.length * 0.8;
    const cadence = bimonthly ? 2 : 1;
    if (amounts.length < (effectiveSpan / cadence) * 0.6) continue;
    // 隔月は日付の揃い方が偶然でも起きやすいので、検出月以外の月にその取引先の支出がないことも条件にする
    if (bimonthly && perMonth.size > hitMonths.length) continue;
    const latest = g.reduce((a, b) => (a.date > b.date ? a : b));
    const avg = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    out.push({
      key,
      merchant: latest.description,
      account: latest.account,
      category: latest.category,
      subcategory: latest.subcategory,
      cadence,
      averageAmount: Math.round(avg),
      monthlyAmount: Math.round(avg / cadence),
      minAmount: Math.min(...amounts),
      maxAmount: Math.max(...amounts),
      lastAmount: -latest.amount,
      months: amounts.length,
      lastDate: latest.date,
      typicalDay: day,
    });
  }
  return out.sort((a, b) => b.averageAmount - a.averageAmount);
}

/** @param {string} a YYYY-MM @param {string} b */
function monthsBetween(a, b) {
  const [ya, ma] = a.split('-').map(Number);
  const [yb, mb] = b.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma) + 1;
}

/**
 * PayPay 分析。
 * @param {Tx[]} txs
 * @param {{from?: string, to?: string}} [range]
 */
export function paypayAnalysis(txs, range = {}) {
  const pays = txs.filter(
    (t) => t.source === 'paypay' && t.kind === 'expense' && t.origType !== '送った金額' && (!range.from || t.date >= range.from) && (!range.to || t.date <= range.to),
  );
  /** @type {Map<string, {name: string, total: number, count: number, category: string}>} */
  const stores = new Map();
  /** @type {Map<string, {total: number, credit: number, point: number, balance: number, other: number, count: number}>} */
  const months = new Map();
  const methods = { credit: 0, point: 0, balance: 0, other: 0 };
  for (const t of pays) {
    const name = chainName(t.merchant);
    const s = stores.get(name) ?? { name, total: 0, count: 0, category: t.category };
    s.total += -t.amount;
    s.count++;
    stores.set(name, s);
    const m = monthOf(t.date);
    const ms = months.get(m) ?? { total: 0, credit: 0, point: 0, balance: 0, other: 0, count: 0 };
    ms.total += -t.amount;
    ms.count++;
    for (const k of /** @type {const} */ (['credit', 'point', 'balance', 'other'])) {
      ms[k] += t.payment?.[k] ?? 0;
      methods[k] += t.payment?.[k] ?? 0;
    }
    months.set(m, ms);
  }
  return {
    payments: pays,
    total: pays.reduce((s, t) => s - t.amount, 0),
    methods,
    stores: [...stores.values()].sort((a, b) => b.total - a.total),
    months: new Map([...months.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
  };
}

/**
 * ポイントの増減（収支には含めない）。
 * @param {Tx[]} txs
 */
export function pointSummary(txs) {
  /** @type {Map<string, {earned: number, used: number, expired: number, cancelled: number}>} */
  const months = new Map();
  for (const t of txs) {
    if (t.source !== 'paypay') continue;
    const m = monthOf(t.date);
    const s = months.get(m) ?? { earned: 0, used: 0, expired: 0, cancelled: 0 };
    if (t.kind === 'point') {
      if (/失効/.test(t.description)) s.expired += -t.amount;
      else if (/取消/.test(t.description)) s.cancelled += -t.amount;
      else s.earned += t.amount;
    } else if (t.kind === 'expense') {
      s.used += t.payment?.point ?? 0;
    }
    months.set(m, s);
  }
  return new Map([...months.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/**
 * 残高スナップショットから資産・負債・純資産。
 * @param {Ledger['balances']} balances
 */
export function assetSeries(balances) {
  return balances.map((b) => {
    let assets = 0;
    let liabilities = 0;
    for (const c of b.categories) {
      for (const a of c.accounts ?? []) {
        if (a.amount >= 0) assets += a.amount;
        else liabilities += -a.amount;
      }
    }
    return { date: b.date, assets, liabilities, net: assets - liabilities, categories: b.categories };
  });
}

/**
 * 口座一覧（最新スナップショット）。
 * @param {Ledger['balances']} balances
 */
export function latestAccounts(balances) {
  const last = balances[balances.length - 1];
  if (!last) return null;
  return {
    date: last.date,
    categories: last.categories.map((c) => ({ name: c.name, amount: c.amount, accounts: [...(c.accounts ?? [])].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)) })),
  };
}

// ======================= 期間（週・月・年） =======================
/** @typedef {'week'|'month'|'year'|'all'} Scale  all＝全期間（キーは常に 'all'） */

/** @param {string} d YYYY-MM-DD @param {number} n */
function addDays(d, n) {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/**
 * 日付が属する期間のキー（週=その週の月曜日 YYYY-MM-DD、月=YYYY-MM、年=YYYY）。
 * @param {Scale} scale @param {string} date YYYY-MM-DD
 */
export function periodKeyOf(scale, date) {
  if (scale === 'all') return 'all';
  if (scale === 'year') return date.slice(0, 4);
  if (scale === 'month') return date.slice(0, 7);
  const wd = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7; // 月曜=0
  return addDays(date, -wd);
}

/** 期間の初日・末日。 @param {Scale} scale @param {string} key */
export function periodRange(scale, key) {
  if (scale === 'all') return { from: '0000-01-01', to: '9999-12-31' };
  if (scale === 'year') return { from: `${key}-01-01`, to: `${key}-12-31` };
  if (scale === 'month') {
    const [y, m] = key.split('-').map(Number);
    return { from: `${key}-01`, to: `${key}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` };
  }
  return { from: key, to: addDays(key, 6) };
}

/** n 期間ずらしたキー。 @param {Scale} scale @param {string} key @param {number} n */
export function shiftPeriod(scale, key, n) {
  if (scale === 'all') return 'all';
  if (scale === 'year') return String(Number(key) + n);
  if (scale === 'month') return addMonths(key, n);
  return addDays(key, 7 * n);
}

/** 画面表示用の期間名。 @param {Scale} scale @param {string} key */
export function periodLabel(scale, key) {
  if (scale === 'all') return '全期間';
  if (scale === 'year') return `${key}年`;
  if (scale === 'month') return `${key.slice(0, 4)}年${Number(key.slice(5))}月`;
  const { to } = periodRange(scale, key);
  const md = (/** @type {string} */ d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return `${md(key)}〜${md(to)}`;
}

/** グラフの軸用の短い期間名。 @param {Scale} scale @param {string} key */
export function periodShortLabel(scale, key) {
  if (scale === 'all') return '全期間';
  if (scale === 'year') return key;
  if (scale === 'month') return `${Number(key.slice(5))}月`;
  return `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
}

/**
 * 期間ごとの収支（月別集計と同じ形）。
 * @param {Tx[]} txs
 * @param {Scale} scale
 * @returns {Map<string, MonthSummary>} キーの昇順
 */
export function summarizeBy(txs, scale) {
  /** @type {Map<string, MonthSummary>} */
  const out = new Map();
  for (const t of txs) {
    if (!isCashflow(t)) continue;
    const k = periodKeyOf(scale, t.date);
    let s = out.get(k);
    if (!s) {
      s = { month: k, income: 0, expense: 0, net: 0, byCategory: new Map(), bySub: new Map(), incomeByCategory: new Map() };
      out.set(k, s);
    }
    const e = expenseOf(t);
    const i = incomeOf(t);
    s.expense += e;
    s.income += i;
    if (e) {
      s.byCategory.set(t.category, (s.byCategory.get(t.category) ?? 0) + e);
      const sk = `${t.category}/${t.subcategory}`;
      s.bySub.set(sk, (s.bySub.get(sk) ?? 0) + e);
    }
    if (i) s.incomeByCategory.set(t.subcategory || t.category, (s.incomeByCategory.get(t.subcategory || t.category) ?? 0) + i);
  }
  for (const s of out.values()) s.net = s.income - s.expense;
  return new Map([...out.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** 最初から最後までの期間キー一覧（データのない期間も含む）。 @param {Scale} scale @param {string} first @param {string} last */
export function periodKeys(scale, first, last) {
  if (scale === 'all') return ['all'];
  const out = [];
  for (let k = first; k <= last && out.length < 2000; k = shiftPeriod(scale, k, 1)) out.push(k);
  return out;
}

/**
 * マネーフォワードと同じ基準（口座から出た日）の明細。
 * マネフォの明細だけを使い、PayPay チャージ・PayPayカード引き落としも
 * マネフォどおり支出として数える（PayPay の店別明細は使わない）。
 * @param {Tx[]} txs
 * @returns {Tx[]}
 */
export function cashBasis(txs) {
  let moved = false;
  const out = txs
    .filter((t) => t.source === 'mf')
    .map((x) => {
      let t = x;
      // 使った月に移した PayPayカードの引き落としを、引き落とされた日に戻す
      if (x.bookedFrom) {
        moved = true;
        t = { ...x, date: x.bookedFrom, bookedFrom: undefined };
      }
      /** @type {'income'|'expense'} */
      const kind = t.origType === 'income' ? 'income' : 'expense';
      if (t.kind === kind) return t;
      return { ...t, kind, category: t.raw?.category || t.category, subcategory: t.raw?.subcategory || t.raw?.category || t.subcategory };
    });
  return moved ? out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) : out;
}

/**
 * 期間内の支出または収入を、大項目→中項目に分けて集計する（家計簿画面）。
 * @param {Tx[]} txs
 * @param {{from: string, to: string}} range
 * @param {'expense'|'income'} mode
 * @returns {{name: string, value: number, subs: {name: string, value: number}[]}[]} 大きい順
 */
export function categoryBreakdown(txs, range, mode) {
  /** @type {Map<string, Map<string, number>>} */
  const m = new Map();
  for (const t of txs) {
    if (t.date < range.from || t.date > range.to || !isCashflow(t)) continue;
    const v = mode === 'expense' ? expenseOf(t) : incomeOf(t);
    if (!v) continue;
    let subs = m.get(t.category);
    if (!subs) m.set(t.category, (subs = new Map()));
    const sub = t.subcategory || '未分類';
    subs.set(sub, (subs.get(sub) ?? 0) + v);
  }
  return [...m.entries()]
    .map(([name, subs]) => ({
      name,
      value: [...subs.values()].reduce((a, b) => a + b, 0),
      subs: [...subs.entries()].map(([n, v]) => ({ name: n, value: v })).sort((a, b) => b.value - a.value),
    }))
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);
}

/** 残高の日付からこの日数以上前に最後に更新された口座を「更新なし」とする（毎朝の更新が1〜2回抜けただけでは出さない） */
export const STALE_DAYS = 3;

/**
 * マネーフォワードでの更新が止まっている口座（連携切れの早期発見用）。
 * 基準は端末の今日ではなく残高データの日付。アプリに取り込んでいないだけの口座を「更新なし」にしないため。
 * 同じ名前の口座が複数あるときは、最も古い更新日を採用する。
 * @param {Ledger['balances']} balances 日付昇順
 * @returns {Map<string, {since: string, days: number}>} 口座名（normText 済み）→ 最後に更新された日（日本時間）と経過日数
 */
export function staleAccounts(balances) {
  /** @type {Map<string, {since: string, days: number}>} */
  const out = new Map();
  const last = balances[balances.length - 1];
  for (const c of last?.categories ?? []) {
    for (const a of c.accounts ?? []) {
      const t = Date.parse(/** @type {any} */ (a).last_retrieved_at ?? '');
      if (Number.isNaN(t)) continue; // 最終取得日時のない古い形式のデータ
      const since = new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const days = dayDiff(since, last.date);
      const name = normText(a.name);
      if (days >= STALE_DAYS && days > (out.get(name)?.days ?? 0)) out.set(name, { since, days });
    }
  }
  return out;
}

/** 資産の分類（マネーフォワードの資産カテゴリ名）→ 口座の種類。 */
const ACCOUNT_TYPE_OF = /** @type {Record<string, string>} */ ({
  クレジットカード利用残高: 'カード',
  投資信託: '証券', 国内株: '証券', 米国株: '証券', '預り金・MRF': '証券', 株式: '証券', 債券: '証券',
  暗号資産: '暗号資産・FX',
});
/** 口座の種類の並び順 */
export const ACCOUNT_TYPES = ['銀行', 'カード', '証券', '暗号資産・FX', 'その他'];

/**
 * 口座画面：金融機関ごとの残高を、種類（銀行・カード・証券…）に分けて返す。
 * 保有資産（holdings）があればそれを、なければ最新の残高スナップショットを使う。
 * @param {Ledger['balances']} balances
 * @param {any[]} holdings
 * @returns {{type: string, total: number, institutions: {name: string, total: number, items: {name: string, amount: number}[]}[]}[]}
 */
export function accountGroups(balances, holdings) {
  /** @type {{inst: string, cat: string, name: string, amount: number}[]} */
  const rows = [];
  if (holdings?.length) {
    for (const x of holdings) {
      const amount = Number(x.current_value);
      if (!Number.isFinite(amount)) continue;
      rows.push({ inst: String(x.institution_name || x.account_name || '不明'), cat: String(x.asset_category || ''), name: String(x.name || x.asset_category || ''), amount });
    }
  } else {
    const last = balances[balances.length - 1];
    for (const c of last?.categories ?? []) for (const a of c.accounts ?? []) rows.push({ inst: a.name, cat: c.name, name: c.name, amount: a.amount });
  }
  /** @type {Map<string, {cats: Set<string>, items: {name: string, amount: number}[]}>} */
  const inst = new Map();
  for (const r of rows) {
    let g = inst.get(r.inst);
    if (!g) inst.set(r.inst, (g = { cats: new Set(), items: [] }));
    g.cats.add(r.cat);
    g.items.push({ name: r.name, amount: r.amount });
  }
  /** @type {Map<string, {name: string, total: number, items: {name: string, amount: number}[]}[]>} */
  const byType = new Map();
  for (const [name, g] of inst) {
    const types = [...g.cats].map((c) => ACCOUNT_TYPE_OF[c] ?? (/預金|現金/.test(c) ? '銀行' : 'その他'));
    const type = ACCOUNT_TYPES.find((t) => t !== '銀行' && types.includes(t)) ?? types[0] ?? 'その他';
    const items = g.items.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    if (!byType.has(type)) byType.set(type, []);
    /** @type {any[]} */ (byType.get(type)).push({ name, total: items.reduce((s, i) => s + i.amount, 0), items });
  }
  return ACCOUNT_TYPES.filter((t) => byType.has(t)).map((type) => {
    const list = /** @type {{name: string, total: number, items: {name: string, amount: number}[]}[]} */ (byType.get(type)).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
    return { type, total: list.reduce((s, i) => s + i.total, 0), institutions: list };
  });
}

/**
 * 資産の内訳（最新スナップショット、マイナスの分類＝負債は除く）。
 * @param {Ledger['balances']} balances
 */
export function assetBreakdown(balances) {
  const last = balances[balances.length - 1];
  if (!last) return [];
  return last.categories
    .map((c) => ({ name: c.name, value: (c.accounts ?? []).reduce((s, a) => s + (a.amount > 0 ? a.amount : 0), 0) }))
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);
}

/**
 * 残高スナップショットの間で、急に現れた・消えた口座を探す（連携の付け外しの目印）。
 * 同じ分類・同じ名前の口座はまとめて比べる。小さな口座は無視する。
 * @param {Ledger['balances']} balances 日付昇順
 * @param {{minAmount?: number, minShare?: number}} [opt]
 * @returns {{date: string, prevDate: string, type: 'appeared'|'disappeared', category: string, name: string, amount: number}[]}
 */
export function accountChanges(balances, opt = {}) {
  const minAmount = opt.minAmount ?? 300000;
  const minShare = opt.minShare ?? 0.1;
  const snap = (/** @type {Ledger['balances'][number]} */ b) => {
    /** @type {Map<string, {category: string, name: string, amount: number}>} */
    const m = new Map();
    let assets = 0;
    for (const c of b.categories) {
      for (const a of c.accounts ?? []) {
        const k = `${c.name}|${a.name}`;
        const cur = m.get(k) ?? { category: c.name, name: a.name, amount: 0 };
        cur.amount += a.amount;
        m.set(k, cur);
        if (a.amount > 0) assets += a.amount;
      }
    }
    return { m, assets };
  };
  /** @type {ReturnType<typeof accountChanges>} */
  const out = [];
  for (let i = 1; i < balances.length; i++) {
    const p = snap(balances[i - 1]);
    const c = snap(balances[i]);
    const limit = Math.max(minAmount, minShare * Math.max(p.assets, c.assets));
    for (const [k, v] of p.m) if (!c.m.has(k) && Math.abs(v.amount) >= limit) out.push({ date: balances[i].date, prevDate: balances[i - 1].date, type: 'disappeared', ...v });
    for (const [k, v] of c.m) if (!p.m.has(k) && Math.abs(v.amount) >= limit) out.push({ date: balances[i].date, prevDate: balances[i - 1].date, type: 'appeared', ...v });
  }
  return out;
}

/** 固定費の取引先キー（取引先名の揺れを丸めた名前＋口座）。 @param {Tx} t */
export function fixedKeyOf(t) {
  return `${fixedCostKey(t.merchant)}|${t.account}`;
}

/** これより少ない月額は固定費に数えない（数円の明細などのノイズ） */
export const FIXED_MIN_AMOUNT = 300;

/**
 * @typedef {object} FixedItem
 * @property {string} key
 * @property {string} merchant
 * @property {string} account
 * @property {string} category
 * @property {string} subcategory
 * @property {number} monthlyAmount  月あたり（隔月は半分）
 * @property {'fixed'|'recurring'|'manual'} type  ほぼ同額／金額が変わる定期支出／手動で追加
 * @property {number} typicalDay
 * @property {string} lastDate
 * @property {number} lastAmount
 * @property {string} firstMonth  直近12か月で最初に出た月
 * @property {number} [cadence]
 */

/**
 * 固定費の一覧。自動検出（固定費＋定期支出）に手動の追加・除外を反映する。
 * @param {Tx[]} txs
 * @param {Record<string, 'include'|'exclude'>} overrides  fixedKeyOf → 手動の指定
 * @returns {{items: FixedItem[], excluded: FixedItem[]}}
 */
export function fixedCostPlan(txs, overrides = {}) {
  const expenses = txs.filter((t) => t.kind === 'expense');
  if (!expenses.length) return { items: [], excluded: [] };
  const last = expenses.reduce((m, t) => (t.date > m ? t.date : m), '');
  const fromMonth = addMonths(monthOf(last), -11);
  /** @type {Map<string, Tx[]>} */
  const byKey = new Map();
  for (const t of expenses) {
    if (monthOf(t.date) < fromMonth) continue;
    const k = fixedKeyOf(t);
    byKey.set(k, [...(byKey.get(k) ?? []), t]);
  }
  /** @param {string} key */
  const extra = (key) => {
    const g = byKey.get(key) ?? [];
    const latest = g.reduce((a, b) => (a.date > b.date ? a : b), g[0]);
    return {
      lastAmount: latest ? -latest.amount : 0,
      firstMonth: g.length ? g.map((t) => monthOf(t.date)).sort()[0] : '',
    };
  };
  /** @type {FixedItem[]} */
  const all = [
    ...detectFixedCosts(txs).map((x) => ({ ...x, type: /** @type {const} */ ('fixed'), ...extra(x.key) })),
    ...detectRecurring(txs).map((x) => ({ ...x, type: /** @type {const} */ ('recurring'), ...extra(x.key) })),
  ];
  const seen = new Set(all.map((x) => x.key));
  for (const [key, v] of Object.entries(overrides)) {
    if (v !== 'include' || seen.has(key)) continue;
    const g = byKey.get(key);
    if (!g?.length) continue;
    /** @type {Map<string, number>} */
    const perMonth = new Map();
    for (const t of g) perMonth.set(monthOf(t.date), (perMonth.get(monthOf(t.date)) ?? 0) - t.amount);
    const latest = g.reduce((a, b) => (a.date > b.date ? a : b));
    all.push({
      key,
      merchant: latest.description,
      account: latest.account,
      category: latest.category,
      subcategory: latest.subcategory,
      monthlyAmount: Math.round(median([...perMonth.values()])),
      type: 'manual',
      typicalDay: Math.round(median(g.map((t) => Number(t.date.slice(8, 10))))),
      lastDate: latest.date,
      ...extra(key),
    });
  }
  const items = [];
  const excluded = [];
  for (const x of all) {
    if (overrides[x.key] === 'exclude') excluded.push(x);
    else if (x.type === 'manual' || x.monthlyAmount >= FIXED_MIN_AMOUNT) items.push(x);
  }
  const byAmount = (/** @type {FixedItem} */ a, /** @type {FixedItem} */ b) => b.monthlyAmount - a.monthlyAmount;
  return { items: items.sort(byAmount), excluded: excluded.sort(byAmount) };
}

/**
 * 固定費の月ごとの実額（その月に実際に出ていった額）。
 * @param {Tx[]} txs
 * @param {FixedItem[]} items
 * @returns {Map<string, {total: number, byCategory: Map<string, number>}>}
 */
export function fixedMonthly(txs, items) {
  const keys = new Map(items.map((x) => [x.key, x.category]));
  /** @type {Map<string, {total: number, byCategory: Map<string, number>}>} */
  const out = new Map();
  for (const t of txs) {
    if (t.kind !== 'expense' && t.kind !== 'refund') continue;
    const cat = keys.get(fixedKeyOf(t));
    if (cat == null) continue;
    const ym = monthOf(t.date);
    let m = out.get(ym);
    if (!m) out.set(ym, (m = { total: 0, byCategory: new Map() }));
    const v = expenseOf(t);
    m.total += v;
    m.byCategory.set(cat, (m.byCategory.get(cat) ?? 0) + v);
  }
  return out;
}

/** 一度きりの候補にする金額の下限 */
export const ONE_OFF_MIN = 100000;

/**
 * 一度きりの入出金の候補（大口で、同じ相手・同じ向きの大口がほかの月に出てこないもの）。
 * 賞与や学費のように毎年ある入出金は、別の年にも出てくるので候補にならない（1年分しかデータがなければ候補に出る）。
 * カードの引き落とし・ATM は中身が分からないので除く。印を付けた・「ふだんの収支」にした明細も除く。
 * @param {Tx[]} txs
 * @param {Record<string, 'yes'|'no'>} [marks]
 * @returns {Tx[]} 新しい順
 */
export function oneOffCandidates(txs, marks = {}) {
  /** @type {Map<string, Tx[]>} */
  const groups = new Map();
  const big = txs.filter((t) => (t.kind === 'expense' || t.kind === 'income') && Math.abs(t.amount) >= ONE_OFF_MIN / 2);
  const keyOf = (/** @type {Tx} */ t) => `${t.kind}|${fixedKeyOf(t)}`;
  for (const t of big) groups.set(keyOf(t), [...(groups.get(keyOf(t)) ?? []), t]);
  return big
    .filter((t) => {
      const a = Math.abs(t.amount);
      if (a < ONE_OFF_MIN || marks[t.id] || /カード引き落とし|ATM/.test(t.subcategory)) return false;
      return !(groups.get(keyOf(t)) ?? []).some((o) => {
        const r = Math.abs(o.amount) / a;
        return monthOf(o.date) !== monthOf(t.date) && r >= 0.5 && r <= 2;
      });
    })
    .sort((x, y) => (x.date < y.date ? 1 : -1));
}

/**
 * 一度きりの入出金の合計（期間内の収支から除く分）。
 * @param {Tx[]} txs @param {{from: string, to: string}} range
 */
export function oneOffTotals(txs, range) {
  let income = 0;
  let expense = 0;
  let count = 0;
  for (const t of txs) {
    if (!t.oneOff || !isCashflow(t) || t.date < range.from || t.date > range.to) continue;
    income += incomeOf(t);
    expense += expenseOf(t);
    count++;
  }
  return { income, expense, net: income - expense, count };
}
