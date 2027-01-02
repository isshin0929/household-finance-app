// @ts-check
/**
 * ふりかえり画面の計算（DOM 非依存、純関数）。
 * 記録がそろっていない期間とは比べない：
 * - PayPay の内訳がない月（カードの引き落とし額しか分からない月）を含む費目
 * - 途中から記録が始まった口座がある年の収支
 */
import { detectRecurring, expenseOf, FIXED_MIN_AMOUNT, fixedCostKey, fixedKeyOf, incomeOf, isCashflow, oneOffTotals } from './analytics.js';
import { planEffect } from './plans.js';
import { loanEffect } from './subs.js';
import { addMonths, chainName, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {import('./ledger.js').Ledger} Ledger */

/** 食費のうち、外食として数える中分類 */
const EATOUT = ['外食', 'カフェ'];
/** 毎月かかる費用として見る費目 @type {{key: string, label: string, noun: string, match: (t: Tx) => boolean}[]} */
export const COSTS = [
  { key: 'food', label: '食料品など', noun: '食料品など', match: (t) => t.category === '食費' && !EATOUT.includes(t.subcategory) },
  { key: 'eatout', label: '外食', noun: '外食', match: (t) => t.category === '食費' && EATOUT.includes(t.subcategory) },
  { key: 'daily', label: '日用品', noun: '日用品', match: (t) => t.category === '日用品' },
  { key: 'power', label: '電気', noun: '電気代', match: (t) => t.subcategory === '電気代' },
  { key: 'gas', label: 'ガス', noun: 'ガス代', match: (t) => t.subcategory === 'ガス・灯油代' },
  { key: 'water', label: '水道', noun: '水道代', match: (t) => t.subcategory === '水道代' },
  { key: 'mobile', label: '携帯', noun: '携帯代', match: (t) => t.subcategory === '携帯電話' },
  { key: 'fuel', label: 'ガソリン', noun: 'ガソリン代', match: (t) => t.subcategory === 'ガソリン' },
];
/** PayPay 払いがこの割合以上の費目は、内訳のない月と比べない */
const PAYPAY_SHARE = 0.05;
/** 記録の不足として知らせる口座の、年間の出入りの下限 */
const ACCOUNT_MIN = 100000;
/** 口座の最初の明細がこの月日より後なら「途中から」とみなす（年始は明細がないだけのことがある） */
const LATE_AFTER = '-03-01';

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
const lastDay = (/** @type {string} */ ym) => `${ym}-${pad(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate())}`;

/**
 * 明細がそろっている最後の月（YYYY-MM）。月の途中までの月と、PayPay CSV を取り込んでいない月は含めない。
 * @param {Ledger} L
 */
export function lastFullMonth(L) {
  const to = L.coverage.mf?.to ?? L.transactions[0]?.date;
  if (!to) return '';
  const back = (/** @type {string} */ ym) => (ym.endsWith('-01') ? `${Number(ym.slice(0, 4)) - 1}-12` : `${ym.slice(0, 5)}${pad(Number(ym.slice(5)) - 1)}`);
  let m = monthOf(to);
  if (to < lastDay(m)) m = back(m);
  const pp = [...L.coverage.paypayMonths].sort().at(-1);
  // PayPay を使わなくなった場合に止まらないよう、3か月以内の遅れのときだけ待つ
  if (pp && pp < m && back(back(back(m))) <= pp) m = pp;
  return m;
}

/** ふりかえられる年（新しい順）と、最初に見せる年。 @param {Ledger} L */
export function lookbackYears(L) {
  const last = lastFullMonth(L);
  if (!last) return [];
  // PayPayカードの引き落としは前月分として数えるので、最初の年は元の日付（取り込んだ範囲）で決める
  const first = (L.coverage.mf?.from ?? L.transactions[L.transactions.length - 1].date).slice(0, 4);
  /** @type {string[]} */
  const out = [];
  for (let y = Number(last.slice(0, 4)); y >= Number(first); y--) out.push(String(y));
  return out;
}

/** その年に見る最後の月（1〜12）。 @param {Ledger} L @param {string} year */
export function monthsIn(L, year) {
  const last = lastFullMonth(L);
  return last.slice(0, 4) === year ? Number(last.slice(5)) : 12;
}

/** @param {string} year @param {number} from @param {number} to */
const span = (year, from, to) => ({ from: `${year}-${pad(from)}-01`, to: lastDay(`${year}-${pad(to)}`) });
/** @param {Tx} t @param {{from: string, to: string}} r */
const within = (t, r) => t.date >= r.from && t.date <= r.to;

/** PayPay の内訳がなく、カードの引き落とし額だけで数えている月。 @param {Tx[]} txs @returns {Set<string>} */
export function lumpMonths(txs) {
  return new Set(txs.filter((t) => t.kind === 'expense' && t.bookedFrom).map((t) => monthOf(t.date)));
}

/** @param {Tx[]} txs @param {(t: Tx) => boolean} match */
const sum = (txs, match) => txs.reduce((a, t) => (isCashflow(t) && match(t) ? a + expenseOf(t) : a), 0);

/** 直近1年の支払いに PayPay がどれだけ含まれるか。 @param {Tx[]} txs @param {(t: Tx) => boolean} match @param {string} last */
function usesPaypay(txs, match, last) {
  const r = { from: `${Number(last.slice(0, 4)) - 1}${last.slice(4)}-01`, to: lastDay(last) };
  const all = sum(txs, (t) => match(t) && within(t, r));
  return all > 0 && sum(txs, (t) => match(t) && within(t, r) && t.source === 'paypay') / all >= PAYPAY_SHARE;
}

/** 期間に内訳のない月があるか。 @param {Set<string>} lump @param {{from: string, to: string}} r */
const hasLump = (lump, r) => [...lump].some((m) => m >= r.from.slice(0, 7) && m <= r.to.slice(0, 7));

/**
 * 毎月かかる費用：今年の月平均と、去年の同じ時期。
 * @param {Ledger} L @param {Tx[]} txs @param {string} year
 * @returns {{key: string, label: string, noun: string, now: number, prev: number|null, reason: ''|'paypay'|'none'}[]}
 */
export function monthlyCosts(L, txs, year) {
  const n = monthsIn(L, year);
  const cur = span(year, 1, n);
  const old = span(String(Number(year) - 1), 1, n);
  const lump = lumpMonths(txs);
  const last = lastFullMonth(L);
  return COSTS.map((c) => {
    const now = sum(txs, (t) => c.match(t) && within(t, cur)) / n;
    const before = sum(txs, (t) => c.match(t) && within(t, old)) / n;
    const blind = usesPaypay(txs, c.match, last) && (hasLump(lump, old) || hasLump(lump, cur));
    const reason = /** @type {''|'paypay'|'none'} */ (blind ? 'paypay' : before > 0 ? '' : 'none');
    return { key: c.key, label: c.label, noun: c.noun, now, prev: reason ? null : before, reason };
  }).filter((c) => c.now > 0);
}

/** 月あたりの金額を文に入れる形（100円単位）。 @param {number} v */
const yen = (v) => `${(Math.round(Math.abs(v) / 100) * 100).toLocaleString('ja-JP')}円`;

/** 費用の見出し：いちばん増えたものと減ったもの（月500円以上）。 @param {ReturnType<typeof monthlyCosts>} costs */
export function costHeadline(costs) {
  const d = costs.filter((c) => c.prev != null).map((c) => ({ c, d: c.now - /** @type {number} */ (c.prev) })).sort((a, b) => b.d - a.d);
  if (!d.length) return '去年とは比べられません';
  const up = d[0].d >= 500 ? d[0] : null;
  const down = d[d.length - 1].d <= -500 ? d[d.length - 1] : null;
  if (up && down) return `${up.c.noun}が月${yen(up.d)}増え、${down.c.noun}は${yen(down.d)}減った`;
  if (up) return `${up.c.noun}が月${yen(up.d)}増えた`;
  if (down) return `${down.c.noun}が月${yen(down.d)}減った`;
  return '去年と大きな変化はない';
}

export const SEASONS = /** @type {const} */ ([['1〜3月', 1, 3], ['4〜6月', 4, 6], ['7〜9月', 7, 9], ['10〜12月', 10, 12]]);

/**
 * 同じ季節の比較：指定した年までの3年分。内訳のない季節・データのない季節は null。
 * @param {Ledger} L @param {Tx[]} txs @param {string} year @param {string} key
 */
export function seasonCosts(L, txs, year, key) {
  const c = COSTS.find((x) => x.key === key) ?? COSTS[0];
  const lump = lumpMonths(txs);
  const last = lastFullMonth(L);
  const pp = usesPaypay(txs, c.match, last);
  const first = txs[txs.length - 1]?.date ?? '';
  let hidden = false;
  const years = [2, 1, 0].map((k) => String(Number(year) - k));
  const values = years.map((y) =>
    SEASONS.map(([, a, b]) => {
      const r = span(y, a, b);
      if (r.from > lastDay(last) || r.from < first.slice(0, 8) + '01') return null;
      if (pp && hasLump(lump, r)) {
        hidden = true;
        return null;
      }
      const end = r.to > lastDay(last) ? lastDay(last) : r.to;
      const v = sum(txs, (t) => c.match(t) && t.date >= r.from && t.date <= end);
      return { value: v, partial: end < r.to };
    }),
  );
  return { cost: c, years, values, hidden };
}

/**
 * 季節の棒の内訳。棒を出している年だけを古い順に並べ、店は新しい年の多い順に8件まで。
 * @param {Ledger} L @param {Tx[]} txs @param {ReturnType<typeof seasonCosts>} Z @param {number} i  季節の番号
 */
export function seasonDetail(L, txs, Z, i) {
  const [, a, b] = SEASONS[i];
  const last = lastDay(lastFullMonth(L));
  const cols = Z.years.flatMap((year, j) => {
    const v = Z.values[j][i];
    if (!v) return [];
    const r = span(year, a, b);
    const to = r.to > last ? last : r.to;
    return [{ year, total: v.value, from: r.from, to, list: txs.filter((t) => isCashflow(t) && Z.cost.match(t) && t.date >= r.from && t.date <= to && expenseOf(t) !== 0) }];
  });
  const newest = cols[cols.length - 1];
  /** @param {(t: Tx) => string} key */
  const group = (key) => {
    /** @type {Map<string, number[]>} */
    const m = new Map();
    cols.forEach((c, j) => c.list.forEach((t) => {
      const k = key(t);
      const v = m.get(k) ?? cols.map(() => 0);
      v[j] += expenseOf(t);
      m.set(k, v);
    }));
    const n = cols.length - 1;
    return [...m].map(([name, values]) => ({ name, values })).sort((x, y) => y.values[n] - x.values[n]);
  };
  const months = [];
  for (let k = a; k <= b; k++) {
    months.push({ name: `${k}月`, values: cols.map((c) => (`${c.year}-${pad(k)}-01` > c.to ? null : c.list.reduce((x, t) => (Number(t.date.slice(5, 7)) === k ? x + expenseOf(t) : x), 0))) });
  }
  const subs = group((t) => t.subcategory || '未分類');
  const one = new Set(cols.flatMap((c) => c.list.map((t) => t.category)));
  return {
    years: cols.map((c) => c.year),
    totals: cols.map((c) => c.total),
    months,
    subs,
    stores: group((t) => chainName(t.merchant || t.description)).filter((x) => x.values[cols.length - 1] > 0).slice(0, 8),
    range: { from: newest?.from ?? '', to: newest?.to ?? '' },
    category: one.size === 1 ? [...one][0] : '',
    subcategory: subs.length === 1 ? subs[0].name : '',
  };
}

/** 季節の見出し（途中の季節は比べない）。 @param {ReturnType<typeof seasonCosts>} s */
export function seasonHeadline(s) {
  /** @type {{label: string, d: number, r: number}[]} */
  const ds = [];
  SEASONS.forEach(([label], i) => {
    const a = s.values[1][i];
    const b = s.values[2][i];
    if (a && b && !a.partial && !b.partial && a.value > 0) ds.push({ label, d: b.value - a.value, r: (b.value - a.value) / a.value });
  });
  if (!ds.length) return `${s.cost.noun}は、まだ去年と比べられない`;
  if (ds.length > 1 && ds.every((x) => x.r > 0.03)) return `${s.cost.noun}は、どの季節も去年より高い`;
  if (ds.length > 1 && ds.every((x) => x.r < -0.03)) return `${s.cost.noun}は、どの季節も去年より安い`;
  const top = ds.reduce((x, y) => (Math.abs(y.d) > Math.abs(x.d) ? y : x));
  if (Math.abs(top.r) <= 0.03) return `${s.cost.noun}は、去年とほぼ同じ`;
  return `${s.cost.noun}は、${top.label}が去年より${(Math.abs(top.d) / 10000).toFixed(1)}万円${top.d > 0 ? '高い' : '安い'}`;
}

/**
 * その年の途中以降に記録が始まった口座（出入りの大きいものだけ）。
 * 新しく作った口座か、連携が遅かっただけかは区別できないので、本人が新しく作ったと答えた口座（known）は除く。
 * @param {Tx[]} txs @param {string} year @param {Set<string>} [known] @returns {{account: string, since: string}[]}
 */
export function lateAccounts(txs, year, known = new Set()) {
  /** @type {Map<string, {first: string, flow: Map<string, number>}>} */
  const m = new Map();
  for (const t of txs) {
    // カードは、記録がなくても引き落とし側の口座で見えるので数えない
    if (t.source !== 'mf' || !isCashflow(t) || /カード/.test(t.account)) continue;
    const d = t.bookedFrom ?? t.date;
    const a = m.get(t.account) ?? { first: d, flow: new Map() };
    if (d < a.first) a.first = d;
    a.flow.set(d.slice(0, 4), (a.flow.get(d.slice(0, 4)) ?? 0) + incomeOf(t) + expenseOf(t));
    m.set(t.account, a);
  }
  return [...m].filter(([name, a]) => !known.has(name) && a.first >= year + LATE_AFTER && Math.max(...a.flow.values()) >= ACCOUNT_MIN).map(([account, a]) => ({ account, since: monthOf(a.first) })).sort((a, b) => (a.since < b.since ? -1 : 1));
}

/**
 * 1年の収支（一度きりを除く）。途中の年は明細がそろっている月まで。
 * @param {Ledger} L @param {Tx[]} txs @param {string} year @param {number} [months]
 */
export function yearNet(L, txs, year, months = monthsIn(L, year)) {
  const r = span(year, 1, months);
  let raw = 0;
  for (const t of txs) if (isCashflow(t) && within(t, r)) raw += incomeOf(t) - expenseOf(t);
  const o = oneOffTotals(txs, r);
  return { year, months, raw, net: raw - o.net, oneOffs: o.count };
}

/** 収支のまとめの文。 @param {Ledger} L @param {Tx[]} txs @param {string} year */
export function yearSummary(L, txs, year) {
  const cur = yearNet(L, txs, year);
  const prevYear = String(Number(year) - 1);
  const hasPrev = txs.some((t) => t.date.startsWith(prevYear));
  // 去年の時点で記録がなかった口座が今年はあると、良くなったように見えてしまう
  const late = lateAccounts(txs, prevYear, L.newAccounts).filter((a) => a.since <= `${year}-${pad(cur.months)}`);
  const man = (/** @type {number} */ v) => `${(Math.abs(v) / 10000).toFixed(1)}万円`;
  const left = 12 - cur.months;
  const goal =
    cur.net >= 0
      ? left ? `ここまで${man(cur.net)}の黒字です。` : '年間で黒字でした。'
      : left === 1
        ? `12月に${man(cur.net)}残せば、年間で黒字です。`
        : left
          ? `残り${left}か月で月${man(cur.net / left)}ずつ残せば、年間で黒字です。`
          : `月あたり${man(cur.net / 12)}の改善で黒字でした。`;
  let versus = '';
  if (hasPrev) {
    const names = new Set(late.map((a) => a.account));
    const same = txs.filter((t) => t.source !== 'mf' || !names.has(t.account));
    const d = yearNet(L, same, year).net - yearNet(L, same, prevYear, cur.months).net;
    const than = left ? '去年の同じ時期' : '前の年';
    versus = Math.abs(d) < 1000 ? `${than}とほぼ同じです。` : `${than}より${man(d)}${d > 0 ? '良い' : '悪い'}結果です。`;
  }
  return { ...cur, goal, versus, late: hasPrev ? late : [] };
}

/**
 * 2か月に1回の支払い → その月に払ったかと、前回払った月（3か月より前なら続いていないとみなして外す）。
 * @param {Tx[]} txs @param {{from: string, to: string}} cur @param {{from: string, to: string}} old
 * @returns {Map<string, {paid: boolean, month: string}>}
 */
function bimonthly(txs, cur, old) {
  // その月までの1年で見分け、記録が始まったばかりの月は全体から見分ける
  const keys = new Set([...detectRecurring(txs.filter((t) => t.date <= cur.to)), ...detectRecurring(txs)].filter((x) => x.cadence === 2).map((x) => x.key));
  /** @type {Map<string, {paid: boolean, month: string}>} */
  const out = new Map();
  for (const key of keys) {
    const months = [...new Set(txs.filter((t) => t.kind === 'expense' && t.date <= cur.to && fixedKeyOf(t) === key).map((t) => monthOf(t.date)))].sort();
    const paid = months[months.length - 1] === cur.from.slice(0, 7);
    const month = months[months.length - (paid ? 2 : 1)];
    if (month && month >= addMonths(old.from.slice(0, 7), -2)) out.set(key, { paid, month });
  }
  return out;
}

/**
 * 支出（収入）を、月なら前の月、年なら前の年と比べる。途中の年は、明細がそろっている月までどうしで比べる。
 * 水道のように2か月に1回の支払いは、月では前回の支払いと比べ、支払いのない月は増減に数えない。
 * 途中の月・記録のない期間とは比べない。比べる相手の時点で記録がなかった口座は両方から除く。
 * @param {Ledger} L @param {Tx[]} txs @param {'month'|'year'} scale @param {string} key  YYYY-MM / YYYY
 * @param {'expense'|'income'} mode
 */
export function comparePeriod(L, txs, scale, key, mode) {
  const last = lastFullMonth(L);
  const year = key.slice(0, 4);
  const prevYear = String(Number(year) - 1);
  const months = scale === 'year' ? monthsIn(L, year) : 0;
  const cur = scale === 'year' ? span(year, 1, months) : { from: `${key}-01`, to: lastDay(key) };
  const old = scale === 'year' ? span(prevYear, 1, months) : { from: `${addMonths(key, -1)}-01`, to: lastDay(addMonths(key, -1)) };
  const none = (/** @type {'partial'|'none'} */ reason) => ({ reason, last, than: '', now: 0, prev: 0, late: /** @type {{account: string, since: string}[]} */ ([]), diffs: /** @type {Map<string, number|null>} */ (new Map()), blind: /** @type {string[]} */ ([]), cycles: /** @type {Map<string, {paid: boolean, month: string}>} */ (new Map()) });
  if (!last || cur.from > lastDay(last)) return none('partial');
  if (old.from < monthOf(L.coverage.mf?.from ?? txs[txs.length - 1].date) + '-01') return none('none');
  const late = lateAccounts(txs, old.from.slice(0, 4), L.newAccounts).filter((a) => a.since > old.from.slice(0, 7) && a.since <= cur.to.slice(0, 7));
  const names = new Set(late.map((a) => a.account));
  const value = mode === 'expense' ? expenseOf : incomeOf;
  /** 分類（大分類、大分類::中分類）ごとの [今, 前] @type {Map<string, [number, number]>} */
  const m = new Map();
  let now = 0;
  let prev = 0;
  const bi = scale === 'month' && mode === 'expense' ? bimonthly(txs, cur, old) : new Map();
  /** 隔月の支払いを含む中分類 → 今月払ったかと、前回の月 @type {Map<string, {paid: boolean, month: string}>} */
  const cycles = new Map();
  for (const t of txs) {
    const i = within(t, cur) ? 0 : 1;
    const c = bi.get(fixedKeyOf(t));
    // 隔月の支払いは、払った月なら前回の支払い（記録がなければ比べない）、払わない月なら相手なし
    const other = c ? c.paid && monthOf(t.date) === c.month : within(t, old);
    if (c && (i === 0 || other || within(t, old))) cycles.set(`${t.category}::${t.subcategory || '未分類'}`, c);
    if ((i === 1 && !other) || !isCashflow(t) || (t.source === 'mf' && names.has(t.account))) continue;
    const v = value(t);
    if (!v) continue;
    if (i) prev += v;
    else now += v;
    for (const k of [t.category, `${t.category}::${t.subcategory || '未分類'}`]) {
      const p = m.get(k) ?? [0, 0];
      p[i] += v;
      m.set(k, p);
    }
  }
  // PayPay の内訳がない月が混じるときは、PayPay で払う分類の増減を出さない（合計は引き落とし額で比べられる）
  const lump = lumpMonths(txs);
  const gap = mode === 'expense' && (hasLump(lump, cur) || hasLump(lump, old));
  /** 比べない分類（直近1年に PayPay 払いが一定以上あるか、引き落とし額だけの明細が入っている） @type {Set<string>} */
  const hidden = new Set();
  if (gap) {
    const r = { from: `${Number(last.slice(0, 4)) - 1}${last.slice(4)}-01`, to: lastDay(last) };
    /** @type {Map<string, [number, number]>} 分類ごとの [全体, PayPay] */
    const share = new Map();
    for (const t of txs) {
      if (!isCashflow(t)) continue;
      const keys = [t.category, `${t.category}::${t.subcategory || '未分類'}`];
      if (t.bookedFrom && t.kind === 'expense' && (within(t, cur) || within(t, old))) keys.forEach((k) => hidden.add(k));
      if (!within(t, r)) continue;
      for (const k of keys) {
        const p = share.get(k) ?? [0, 0];
        p[0] += expenseOf(t);
        if (t.source === 'paypay') p[1] += expenseOf(t);
        share.set(k, p);
      }
    }
    for (const [k, [a, b]] of share) if (a > 0 && b / a >= PAYPAY_SHARE) hidden.add(k);
  }
  for (const [k, c] of cycles) if (!c.paid) for (const x of [k, k.split('::')[0]]) if (!m.has(x)) m.set(x, [0, 0]);
  /** @type {Map<string, number|null>} */
  const diffs = new Map([...m].map(([k, [a, b]]) => [k, hidden.has(k) ? null : a - b]));
  const blind = [...m.keys()].filter((k) => !k.includes('::') && hidden.has(k));
  const than = scale === 'month' ? `${Number(old.from.slice(5, 7))}月` : months < 12 ? `去年の同じ時期（${months}月まで）` : '前の年';
  return { reason: /** @type {''|'partial'|'none'} */ (''), last, than, now, prev, late, diffs, blind, cycles };
}

/** もう払わない支出の候補に出す金額の下限 */
const ENDED_MIN = 30000;

/**
 * 黒字までのペース。11月分までそろったら来年の、それまでは今年の黒字を目指す。
 * 比べる元（base）は、今年なら前の年、来年なら直近12か月。1年分の記録がなければ null。
 * @param {Ledger} L @param {Tx[]} txs @param {Record<string, 'yes'>} [ended]  今年は払わない支出（元の年からだけ除く）
 * @param {import('./plans.js').PlanState & import('./subs.js').State & {surplusGoals?: Record<string, number>}} [plans]  大きな支払いの予定（元の年の同じ支払いと入れ替える）とローンの増減
 * @param {number} [amount]  年間でいくら残すか。なければ保存済みの目標、それもなければ 0（赤字にしない）
 */
export function blackPace(L, txs, ended = {}, plans = {}, amount) {
  const last = lastFullMonth(L);
  if (!last || !txs.length) return null;
  const n = Number(last.slice(5));
  const next = n >= 11;
  const target = String(Number(last.slice(0, 4)) + (next ? 1 : 0));
  const prev = String(Number(target) - 1);
  const r = next ? { from: `${addMonths(last, -11)}-01`, to: lastDay(last) } : span(prev, 1, 12);
  if (monthOf(r.from) < monthOf(L.coverage.mf?.from ?? txs[txs.length - 1].date)) return null;
  const net = (/** @type {Tx[]} */ xs, /** @type {{from: string, to: string}} */ p) => xs.reduce((a, t) => (isCashflow(t) && within(t, p) ? a + incomeOf(t) - expenseOf(t) : a), 0) - oneOffTotals(xs, p).net;
  const base = net(txs, r);
  const months = next ? 0 : n;
  const plan = planEffect(plans, txs, r, target, months);
  const loanShift = loanEffect(plans, target, months + 1, 12);
  plan.left -= loanShift;
  const list = txs.filter((t) => !(ended[t.id] === 'yes' && t.date <= r.to) && !plan.replaced(t));
  const left = 12 - months;
  const goal = amount ?? (Number(plans.surplusGoals?.[target]) || 0);
  // 残りの月が比べる元の期間
  const rest = months ? span(prev, months + 1, 12) : r;
  // 残りの月が元の年と同じだった場合の年間収支
  let raw = base;
  let same = net(list, r) - plan.left;
  let forecast = same;
  if (months) {
    const cur = span(target, 1, months);
    raw = net(txs, cur) + net(txs, rest);
    same = net(list, cur) + net(list, rest) - plan.left;
    // 途中から記録が始まった口座は、良くなったように見えるので伸びの計算から除く
    const names = new Set(lateAccounts(txs, prev, L.newAccounts).map((a) => a.account));
    // 予定の支払いは、月ごとのぶれになるので伸びには入れない
    const old = list.filter((t) => (t.source !== 'mf' || !names.has(t.account)) && !plan.lump(t));
    // ローンの増減は残りの月に別に入れてあるので、伸びからは除く（二重に数えない）
    const gain = (net(old, cur) - net(old, span(prev, 1, months)) - loanEffect(plans, target, 1, months)) / months;
    // 1〜2か月分だけで1年を見通すとぶれるので、3か月分そろってから伸びを延ばす
    forecast = months >= 3 ? same + gain * left : same;
  }
  /** @type {Map<string, Set<string>>} */
  const seen = new Map();
  for (const t of txs) if (t.kind === 'expense' && within(t, r)) seen.set(fixedKeyOf(t), (seen.get(fixedKeyOf(t)) ?? new Set()).add(monthOf(t.date)));
  const inBase = txs.filter((t) => t.kind === 'expense' && isCashflow(t) && !t.oneOff && t.category !== '現金・カード' && within(t, r));
  const marked = inBase.filter((t) => ended[t.id] === 'yes');
  return {
    target,
    baseLabel: next && n < 12 ? 'この1年' : `${prev}年`,
    base,
    months,
    left,
    goal,
    same,
    rest,
    restTxs: list.filter((t) => isCashflow(t) && within(t, rest)),
    need: Math.max(0, goal - same) / left,
    forecast,
    progress: forecast >= goal ? 1 : base < goal ? Math.max(0, (forecast - base) / (goal - base)) : 0,
    // 大きな支払いの予定と「今年はない」を反映して、どれだけ変わるか（＋は良くなる）
    shift: same - raw,
    loanShift,
    ended: { count: marked.length, total: marked.reduce((a, t) => a + expenseOf(t), 0) },
    // 毎月のように出ていく支出は候補にしない
    candidates: inBase.filter((t) => ended[t.id] === 'yes' || (expenseOf(t) >= ENDED_MIN && (seen.get(fixedKeyOf(t))?.size ?? 0) <= 3)).sort((a, b) => expenseOf(b) - expenseOf(a)).slice(0, 30),
  };
}

/** ほぼ同じ金額（2%以内） @param {number} a @param {number} b */
const close = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.02;

/**
 * 直近3か月の固定費の変化（月1回・同額の支払いだけを見る）。
 * 金額が毎月変わるもの・食費・光熱費・送金は、買い物や使用量の増減と区別できないので出さない。
 * @param {Ledger} L @param {Record<string, 'include'|'exclude'>} [overrides]
 * @returns {{type: 'started'|'raised'|'stopped', key: string, name: string, amount: number, before: number, month: string}[]}
 */
export function fixedChanges(L, overrides = {}) {
  const last = lastFullMonth(L);
  if (!last) return [];
  const from = addMonths(last, -2);
  const end = L.coverage.mf?.to ?? L.transactions[0].date;
  /** 口座ごとの最初と最後の明細 @type {Map<string, [string, string]>} */
  const active = new Map();
  /** @type {Map<string, Tx[]>} */
  const groups = new Map();
  for (const t of L.transactions) {
    const a = active.get(t.account) ?? [t.date, t.date];
    active.set(t.account, [t.date < a[0] ? t.date : a[0], t.date > a[1] ? t.date : a[1]]);
    if (t.kind !== 'expense' || !isCashflow(t) || t.oneOff) continue;
    // 引き落とし口座を変えただけのものを、始まった・止まったと数えないよう、口座は分けない
    const m = fixedCostKey(t.merchant);
    groups.set(m, [...(groups.get(m) ?? []), t]);
  }
  /** @type {ReturnType<typeof fixedChanges>} */
  const out = [];
  for (const g of groups.values()) {
    const rows = [...g].sort((a, b) => (a.date < b.date ? -1 : 1));
    const newest = rows[rows.length - 1];
    const lastMonth = monthOf(newest.date);
    if (lastMonth < addMonths(last, -3)) continue;
    // 分類は途中で変わることがあるので、いちばん新しい明細で決める
    const key = fixedKeyOf(newest);
    if (overrides[key] === 'exclude') continue;
    if (overrides[key] !== 'include' && (newest.category === '食費' || newest.category === '水道・光熱費' || newest.category === '現金・カード' || newest.subcategory === '個人への送金' || /^ETCカード/.test(newest.merchant))) continue;
    /** @type {Map<string, number[]>} */
    const per = new Map();
    for (const t of rows) per.set(monthOf(t.date), [...(per.get(monthOf(t.date)) ?? []), expenseOf(t)]);
    const ms = [...per].filter(([m]) => m >= addMonths(lastMonth, -12));
    if (ms.filter(([, v]) => v.length === 1).length < ms.length * 0.8) continue;
    const v = ms.map(([month, xs]) => ({ month, amount: xs.reduce((a, b) => a + b, 0) }));
    // いちばん新しい金額が、何か月続いているか
    const run = (/** @type {number} */ i) => {
      let j = i;
      while (j > 0 && v[j - 1].month === addMonths(v[j].month, -1) && close(v[j - 1].amount, v[i].amount)) j--;
      return j;
    };
    const i = v.length - 1;
    const j = run(i);
    const amount = v[i].amount;
    if (amount < FIXED_MIN_AMOUNT) continue;
    const [open, seen] = /** @type {[string, string]} */ (active.get(newest.account));
    const item = { key, name: chainName(newest.merchant), amount, before: 0 };
    const days = (Date.parse(end) - Date.parse(newest.date)) / 86400000;
    if (lastMonth < last && i - j >= 3 && days > 40 && seen > newest.date) out.push({ type: 'stopped', ...item, month: lastMonth });
    else if (lastMonth < last) continue;
    // 記録が始まったばかりの口座の支払いは、新しい固定費とは限らない
    else if (j === 0 && per.size === v.length && i >= 1 && v[0].month >= from && monthOf(open) < v[0].month) out.push({ type: 'started', ...item, month: v[0].month });
    else if (j > 0 && v[j].month >= from && v[j - 1].month === addMonths(v[j].month, -1) && j - 1 - run(j - 1) >= 2) {
      const before = v[j - 1].amount;
      // 1か月だけの大きな増加は、まとめ払いかもしれないので次の月まで待つ
      if (amount - before >= 100 && amount > before && !close(amount, before) && (i > j || amount <= before * 1.5)) out.push({ type: 'raised', ...item, before, month: v[j].month });
    }
  }
  const order = { started: 0, raised: 1, stopped: 2 };
  return out.sort((a, b) => order[a.type] - order[b.type] || b.amount - a.amount);
}
