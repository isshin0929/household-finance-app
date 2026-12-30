// @ts-check
/**
 * ふりかえり画面の計算（DOM 非依存、純関数）。
 * 記録がそろっていない期間とは比べない：
 * - PayPay の内訳がない月（カードの引き落とし額しか分からない月）を含む費目
 * - 途中から記録が始まった口座がある年の収支
 */
import { expenseOf, incomeOf, isCashflow, oneOffTotals } from './analytics.js';
import { addMonths, chainName, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {import('./ledger.js').Ledger} Ledger */

/** 毎月かかる費用として見る費目 @type {{key: string, label: string, noun: string, match: (t: Tx) => boolean}[]} */
export const COSTS = [
  { key: 'food', label: '食費', noun: '食費', match: (t) => t.category === '食費' },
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
 * その年の途中以降に記録が始まった口座（出入りの大きいものだけ）。新しく作った口座か、連携が遅かっただけかは区別できない。
 * @param {Tx[]} txs @param {string} year @returns {{account: string, since: string}[]}
 */
export function lateAccounts(txs, year) {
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
  return [...m].filter(([, a]) => a.first >= year + LATE_AFTER && Math.max(...a.flow.values()) >= ACCOUNT_MIN).map(([account, a]) => ({ account, since: monthOf(a.first) })).sort((a, b) => (a.since < b.since ? -1 : 1));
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
  const late = lateAccounts(txs, prevYear).filter((a) => a.since <= `${year}-${pad(cur.months)}`);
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
    const than = `${late.length ? '前からある口座だけで比べると、' : ''}${left ? '去年の同じ時期' : '前の年'}`;
    versus = Math.abs(d) < 1000 ? `${than}とほぼ同じです。` : `${than}より${man(d)}${d > 0 ? '良い' : '悪い'}結果です。`;
  }
  return { ...cur, goal, versus, late: hasPrev ? late : [] };
}

/**
 * 支出（収入）を、月なら前の月、年なら前の年と比べる。途中の年は、明細がそろっている月までどうしで比べる。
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
  const none = (/** @type {'partial'|'none'} */ reason) => ({ reason, last, than: '', now: 0, prev: 0, late: /** @type {{account: string, since: string}[]} */ ([]), diffs: /** @type {Map<string, number|null>} */ (new Map()), blind: /** @type {string[]} */ ([]) });
  if (!last || cur.from > lastDay(last)) return none('partial');
  if (old.from < monthOf(L.coverage.mf?.from ?? txs[txs.length - 1].date) + '-01') return none('none');
  const late = lateAccounts(txs, old.from.slice(0, 4)).filter((a) => a.since > old.from.slice(0, 7) && a.since <= cur.to.slice(0, 7));
  const names = new Set(late.map((a) => a.account));
  const value = mode === 'expense' ? expenseOf : incomeOf;
  /** 分類（大分類、大分類::中分類）ごとの [今, 前] @type {Map<string, [number, number]>} */
  const m = new Map();
  let now = 0;
  let prev = 0;
  for (const t of txs) {
    const i = within(t, cur) ? 0 : 1;
    if ((i === 1 && !within(t, old)) || !isCashflow(t) || (t.source === 'mf' && names.has(t.account))) continue;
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
  /** @type {Map<string, number|null>} */
  const diffs = new Map([...m].map(([k, [a, b]]) => [k, hidden.has(k) ? null : a - b]));
  const blind = [...m.keys()].filter((k) => !k.includes('::') && hidden.has(k));
  const than = scale === 'month' ? `${Number(old.from.slice(5, 7))}月` : months < 12 ? `去年の同じ時期（${months}月まで）` : '前の年';
  return { reason: /** @type {''|'partial'|'none'} */ (''), last, than, now, prev, late, diffs, blind };
}
