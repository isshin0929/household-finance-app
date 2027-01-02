// @ts-check
/** 画面群。すべて ctx（状態と操作）を受け取って DOM を返す純粋な描画関数。 */
import { amazonHint, amazonUncategorized, isAmazonItem } from '../core/amazon.js';
import { h, s, dialog, download, toast } from './dom.js';
import { categoryColor, categoryIcon, categoryIconName, icon } from './icons.js';
import { barChart, donut, hbars, legend, lineChart, meter } from './charts.js';
import { countUp, enteringBySwipe, followSwipe, pullToRefresh, setEnter, sheet } from './motion.js';
import {
  accountChanges, accountGroups, assetBreakdown, assetSeries, budgetKey, budgetUsage, parseBudgetKey, categoryBreakdown, cashBasis, daily, periodKeyOf, periodKeys, periodLabel, periodRange, periodShortLabel, shiftPeriod, staleAccounts, summarizeBy, detectFixedCosts, detectRecurring, expenseOf, incomeOf, filterTx, fixedCostPlan, fixedKeyOf, fixedMonthly, FIXED_MIN_AMOUNT, ONE_OFF_MIN, latestAccounts, monthly, oneOffCandidates, oneOffTotals, paypayAnalysis, pointSummary,
} from '../core/analytics.js';
import { learnKeyFor } from '../core/categorize.js';
import { withCategoryEdit, withStoreCategory } from '../core/ledger.js';
import { toCsv } from '../core/csv.js';
import { aiPeriod, aiReport } from '../core/ai-export.js';
import * as LB from '../core/lookback.js';
import { cutOf, goalPlan, netWith, recoverGoals, savedNet } from '../core/goal.js';
import { houseOf, housePeak, reviewMonths, simulateHouse } from '../core/house.js';
import { loanLeft, loanList, loanRelief, subCandidates, subFrom, subKey, subOf, subStatus, subTotals } from '../core/subs.js';
import { planList, planMonths, planReserve } from '../core/plans.js';
import { storeGenre, storeIndex, storeKey, storeRanking, storeTx } from '../core/stores.js';
import { SELF_WINDOW_DAYS } from '../core/transfers.js';
import { makeBackup } from '../core/backup.js';
import { APP_VERSION, CONFIG } from '../config.js';
import { addMonths, chainName, formatSignedYen, formatYen, localToday, monthOf, monthRange, normText } from '../core/util.js';

/**
 * @typedef {import('../app.js').Ctx} Ctx
 * @typedef {import('../core/ledger.js').Tx} Tx
 */

const KIND_LABEL = { expense: '支出', income: '収入', transfer: '振替', refund: '返金', point: 'ポイント' };
const SOURCE_LABEL = { mf: 'マネフォ', paypay: 'PayPay' };

/** @param {number} n 符号と色で収支を表す */
function money(n, opt = { signed: true }) {
  const cls = n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero';
  return h('span', { class: `money ${cls}` }, opt.signed ? formatSignedYen(n) : formatYen(n));
}

/** @param {number|null} r */
function pct(r) {
  if (r == null || !Number.isFinite(r)) return '—';
  return `${r > 0 ? '+' : ''}${(r * 100).toFixed(1)}%`;
}

/** @param {string} ym */
function monthLabel(ym) {
  const [y, m] = ym.split('-');
  return `${y}年${Number(m)}月`;
}

/** @param {string} label @param {Node|string} value @param {Node|string|null} [sub] */
function tile(label, value, sub) {
  return h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), sub ? h('div', { class: 'tile-sub' }, sub) : null);
}

/** @param {string} title @param {...any} children */
function card(title, ...children) {
  return h('section', { class: 'card' }, title ? h('h2', null, title) : null, ...children);
}

/** @param {Ctx} ctx */
function empty(ctx) {
  return card(
    'はじめに',
    h('p', null, 'まだデータがありません。Drive「家計データ連携」フォルダからダウンロードしたマネーフォワードの JSON と PayPay の取引履歴 CSV を取り込んでください。'),
    h('p', null, h('button', { class: 'primary', onclick: () => ctx.go('data') }, 'データを取り込む')),
  );
}

/** 取り込んだファイルに、数える明細がないとき。 @param {boolean} cash */
function noTx(cash) {
  return card('明細がありません', h('p', null, cash ? 'マネフォ基準では、マネーフォワードの明細だけを数えます。' : '明細のファイル（mf-*-transactions.json、paypay-*.csv）を取り込むと表示されます。'));
}

/** 対象月：データの最新月。 @param {Ctx} ctx */
function latestMonth(ctx) {
  const t = ctx.state.ledger.transactions[0];
  return t ? monthOf(t.date) : localToday().slice(0, 7);
}

/** 月の選択。 @param {string} value @param {string[]} months @param {(m: string) => void} onChange */
function monthPicker(value, months, onChange) {
  const sel = /** @type {HTMLSelectElement} */ (
    h('select', { 'aria-label': '対象月', onchange: () => onChange(sel.value) }, [...months].reverse().map((m) => h('option', { value: m, selected: m === value }, monthLabel(m))))
  );
  const idx = months.indexOf(value);
  return h(
    'div',
    { class: 'month-picker' },
    h('button', { 'aria-label': '前の月', disabled: idx <= 0, onclick: () => onChange(months[idx - 1]) }, '‹'),
    sel,
    h('button', { 'aria-label': '次の月', disabled: idx < 0 || idx >= months.length - 1, onclick: () => onChange(months[idx + 1]) }, '›'),
  );
}

/** データのある月一覧。 @param {Ctx} ctx */
function dataMonths(ctx) {
  const txs = ctx.state.ledger.transactions;
  if (!txs.length) return [];
  return monthRange(monthOf(txs[txs.length - 1].date), monthOf(txs[0].date));
}

/** タブの中の切り替え。 @param {string} label @param {[string, boolean, () => void][]} opts */
function subTabs(label, opts) {
  return h('div', { class: 'seg wide', role: 'group', 'aria-label': label }, opts.map(([text, on, fn]) => h('button', { class: on ? 'on' : null, 'aria-pressed': String(on), onclick: fn }, text)));
}
/** @param {Ctx} ctx @param {'spend'|'fixed'} cur */
const spendTabs = (ctx, cur) => subTabs('収支の表示', [['内訳', cur === 'spend', () => ctx.go('spend')], ['固定費', cur === 'fixed', () => ctx.go('fixed')]]);
/**
 * 上の切り替えと左右のスワイプで移れる画面。
 * @param {Ctx} ctx @param {string} label @param {[string, string, Record<string, string>?][]} pages  名前・行き先・条件
 * @param {number} cur @param {import('./dom.js').Child[]} children @param {import('./dom.js').Child} [head]  動かさない部分（期間バーなど）
 */
function swipePages(ctx, label, pages, cur, children, head = null) {
  const move = (/** @type {number} */ i) => {
    if (i === cur) return;
    setEnter(i > cur ? 1 : -1);
    toTopNext = true;
    ctx.go(pages[i][1], pages[i][2]);
  };
  const body = h('div', { class: 'stack swipe-body' }, children);
  const root = h('div', { class: 'stack swipe-page' }, subTabs(label, pages.map(([text], i) => [text, i === cur, () => move(i)])), head, body);
  followSwipe(root, { move: body, canGo: (dir) => !!pages[cur + dir], onCommit: (dir) => move(cur + dir) });
  return root;
}
/** @param {Ctx} ctx @param {0|1|2} cur @param {import('./dom.js').Child[]} children */
const assetPages = (ctx, cur, children) => swipePages(ctx, '資産の表示', [['推移', 'assets'], ['口座', 'accounts'], ['銘柄', 'assets', { view: 'holdings' }]], cur, children);
/** @param {Ctx} ctx @param {0|1|2} cur @param {import('./dom.js').Child[]} children @param {import('./dom.js').Child} [head] */
const txPages = (ctx, cur, children, head) => swipePages(ctx, '入出金の表示', [['明細', 'tx'], ['カレンダー', 'calendar'], ['お店', 'stores']], cur, children, head);

// ======================= ホーム（これから・ふりかえり） =======================
/** 万円（小数1桁）。 @param {number} v */
const man = (v) => (Math.abs(v) / 10000).toFixed(1);
/** @param {number} v */
const signedMan = (v) => `${v < 0 ? '−' : '+'}${man(v)}`;
/** 季節の比較で選んでいる費目 */
let seasonKey = 'power';
/** 費目ボタンの横スクロール位置（選び直しても左端に戻さない） */
const pillsX = { season: 0, stores: 0 };

/** 過去と比べる画面（最初の画面）。 @param {Ctx} ctx */
function lookback(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const L = ctx.state.ledger;
  const txs = (ctx.state.settings.basis ?? 'use') === 'cash' ? cashBasis(L.transactions) : L.transactions;
  const years = LB.lookbackYears(L);
  if (!years.length) return card('', h('p', null, 'まだ1か月分の明細がそろっていません。月の終わりまで取り込むと表示されます。'));
  const { params } = ctx.route();
  const y = params.get('y') ?? '';
  const pace = LB.blackPace(L, txs, ctx.state.user.endedCosts, ctx.state.user);
  const past = !pace || params.get('v') === 'past';
  const tabs = pace ? subTabs('ホームの表示', [['これから', !past, () => ctx.go('', {})], ['ふりかえり', past, () => ctx.go('', { v: 'past' })]]) : null;
  if (pace && !past) {
    const G = ctx.state.user.surplusGoals?.[pace.target] != null && Object.keys(ctx.state.budgets).length ? goalPlan(L, txs, ctx.state.user, ctx.state.budgets) : null;
    const page = h('div', { class: 'stack lookback' }, tabs, saveNotice(ctx), renewalNotice(ctx), paceCard(pace, G ? savedNet(G) : null), planCard(ctx, txs));
    if (ctx.clientId()) pullToRefresh(page, () => ctx.syncDrive());
    return page;
  }
  const year = years.includes(y) ? y : years[0];
  const c = params.get('c') ?? '';
  if (LB.COSTS.some((x) => x.key === c)) seasonKey = c;
  const months = LB.monthsIn(L, year);
  const until = months < 12 ? `${months}月まで` : '';
  const thisYear = months < 12 ? '今年' : `${year}年`;
  const lastYear = months < 12 ? '去年' : '前の年';

  // 1. 収支
  const S = LB.yearSummary(L, txs, year);
  const cands = S.oneOffs ? 0 : oneOffCandidates(txs, ctx.state.user.oneOffs ?? {}).filter((t) => t.date.startsWith(year)).length;
  // 今年を見ているときだけ、固定費の変化を出す
  const news = year === years[0] ? LB.fixedChanges(L, ctx.state.user.fixedOverrides) : [];
  const netCard = h(
    'section',
    { class: 'card' },
    h('p', { class: 'kicker' }, `${thisYear}の収支${until ? `（${until}）` : ''}`),
    h('p', { class: 'big-number' }, signedMan(S.net), h('small', null, '万円')),
    h('p', { class: 'lead' }, pace && year === years[0] ? null : S.goal, S.versus),
    S.late.length ? h('p', { class: 'hint' }, `${lastYear}の記録がない${S.late.map((a) => a.account).join('、')}は、除いて比べています。`) : null,
    S.oneOffs || cands
      ? h('a', { class: 'row-link', href: `#/oneoff?y=${year}` }, h('span', null, S.oneOffs ? `一度きりの${S.oneOffs}件を除いた額` : `一度きりかもしれない入出金が${cands}件`), h('span', { class: 'row-value' }, S.oneOffs ? `そのままなら ${signedMan(S.raw)}` : '確認する', icon('chevron')))
      : null,
  );

  // 2. 毎月かかる費用
  const costs = LB.monthlyCosts(L, txs, year);
  const blind = costs.filter((x) => x.reason === 'paypay').map((x) => x.label);
  const costRow = (/** @type {(typeof costs)[number]} */ x) => {
    const max = Math.max(x.now, x.prev ?? 0, 1);
    const r = x.prev ? (x.now - x.prev) / x.prev : null;
    const p = r == null ? null : Math.round(r * 100);
    const cls = p == null || p === 0 ? '' : p > 0 ? 'up' : 'down';
    return h(
      'li',
      null,
      h(
        'button',
        { class: 'cost-row', 'aria-label': `${x.label} 月平均${man(x.now)}万円${x.prev != null ? `、${lastYear}は${man(x.prev)}万円` : ''}。${p == null ? `${lastYear}と比べられません` : p === 0 ? `${lastYear}と同じ` : `${lastYear}より${Math.abs(p)}%${p > 0 ? '増' : '減'}`}。季節ごとの比較を見る`, onclick: () => pick(x.key, true) },
        h('span', { class: 'cost-name' }, x.label),
        h('span', { class: 'cost-bars' }, h('i', { class: 'now', style: { width: `${(x.now / max) * 100}%` } }), x.prev != null ? h('i', { class: 'old', style: { width: `${(x.prev / max) * 100}%` } }) : null),
        h('span', { class: 'cost-value' }, man(x.now), h('small', null, '万円'), x.prev != null ? h('span', { class: 'cost-old' }, `${man(x.prev)}万円`) : null),
        h('span', { class: `cost-change ${cls}` }, p == null ? '—' : p === 0 ? '同じ' : `${p > 0 ? '▲' : '▼'} ${Math.abs(p)}%`),
      ),
    );
  };
  const pick = (/** @type {string} */ key, /** @type {boolean} */ jump) => {
    ctx.go('', { v: 'past', y: year, c: key });
    // 費目を押したときは、季節の比較まで送る（描き直しのあとで）
    if (jump) window.setTimeout(() => document.getElementById('season')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), 60);
  };
  const costCard = costs.length
    ? h(
        'section',
        { class: 'card' },
        h('p', { class: 'kicker' }, '毎月かかる費用'),
        h('h2', null, LB.costHeadline(costs)),
        legend([{ name: `${thisYear}の月平均`, color: 'var(--now)' }, { name: months < 12 ? '去年の同じ時期' : '前の年', color: 'var(--old)' }]),
        h('ul', { class: 'cost-list' }, costs.map(costRow)),
        news.length ? h('a', { class: 'row-link', href: '#/fixed' }, h('span', null, '固定費の変化'), h('span', { class: 'row-value' }, `${news.length}件`, icon('chevron'))) : null,
        blind.length ? h('p', { class: 'hint' }, `「—」は、${lastYear}のPayPayの内訳がない費目です。`) : null,
      )
    : null;

  // 3. 同じ季節
  const Z = LB.seasonCosts(L, txs, year, seasonKey);
  const seasonNote = [Z.values[2].some((v) => v?.partial) ? `薄い棒は${months}月まで。` : '', Z.hidden ? '棒がない季節は、PayPayの内訳がありません。' : ''].join('');
  const seasonCard = h(
    'section',
    { class: 'card', id: 'season' },
    h('p', { class: 'kicker' }, '同じ季節で比べる（万円）'),
    h('h2', null, LB.seasonHeadline(Z).replaceAll('去年', lastYear)),
    h('div', { class: 'pills', role: 'group', 'aria-label': '費目', onscroll: (/** @type {Event} */ e) => { pillsX.season = /** @type {HTMLElement} */ (e.currentTarget).scrollLeft; } }, LB.COSTS.filter((x) => x.key === seasonKey || costs.some((k) => k.key === x.key)).map((x) => h('button', { class: x.key === seasonKey ? 'on' : null, 'aria-pressed': String(x.key === seasonKey), onclick: () => pick(x.key, false) }, x.label))),
    legend(Z.years.map((k, i) => ({ name: k, color: `var(--${['older', 'old', 'now'][i]})` })).filter((_, i) => Z.values[i].some(Boolean))),
    seasonChart(Z, (i) => seasonSheet(ctx, txs, Z, i)),
    tableToggle(['季節', ...Z.years], LB.SEASONS.map(([label], i) => [label, ...Z.values.map((v) => { const x = v[i]; return x ? `${man(x.value)}${x.partial ? '（途中）' : ''}` : '—'; })])),
    seasonNote ? h('p', { class: 'hint' }, seasonNote) : null,
  );

  // 4. 年ごと
  const nets = years.filter((k) => k <= year).slice(0, 5).map((k) => ({ ...LB.yearNet(L, txs, k), late: LB.lateAccounts(txs, k, L.newAccounts).length > 0 }));
  const top = Math.max(1, ...nets.map((n) => Math.abs(n.net)));
  // 見出しは、12か月そろっていて記録に不足のない年だけで数える
  const whole = nets.filter((n) => n.months === 12 && !n.late);
  const red = whole.filter((n) => n.net < 0).length;
  const yearsHeadline = whole.length < 2 ? '年ごとの黒字と赤字' : red === 0 ? `記録がそろう${whole.length}年は、すべて黒字` : red === whole.length ? `記録がそろう${whole.length}年は、すべて赤字` : `記録がそろう${whole.length}年のうち、赤字は${red}年`;
  // 途中から記録が始まった口座。新しく作った口座なら、本人の答えで印を消せる
  const begun = LB.lateAccounts(txs, nets[nets.length - 1]?.year ?? year);
  const yearCard = nets.length > 1
    ? h(
        'section',
        { class: 'card' },
        h('p', { class: 'kicker' }, '年ごとの収支（万円）'),
        h('h2', null, yearsHeadline),
        h(
          'ul',
          { class: 'year-list' },
          nets.map((n) =>
            h(
              'li',
              null,
              h('a', { href: `#/spend?scale=year&p=${n.year}`, class: 'year-row' },
                h('span', null, `${n.year}年`, n.months < 12 || n.late ? h('small', null, [n.months < 12 ? `${n.months}月まで` : '', n.late ? '記録に不足あり' : ''].filter(Boolean).join('・')) : null),
                h('span', { class: 'year-axis' }, h('i', { class: n.net < 0 ? 'minus' : 'plus', style: { width: `${(Math.abs(n.net) / top) * 50}%` } })),
                h('span', { class: 'year-value' }, signedMan(n.net)),
              ),
            ),
          ),
        ),
        begun.length ? h('button', { class: 'row-link', onclick: () => accountSheet(ctx, begun) }, h('span', null, '途中から始まった口座'), h('span', { class: 'row-value' }, nets.some((n) => n.late) ? '確認する' : `${begun.length}件`, icon('chevron'))) : null,
      )
    : null;

  const at = years.indexOf(year); // 新しい順
  const move = (/** @type {-1|1} */ dir) => {
    setEnter(dir);
    ctx.go('', { v: 'past', y: years[at - dir] });
  };
  const body = h('div', { class: 'stack lookback swipe-body' }, netCard, costCard, seasonCard, yearCard);
  const root = h(
    'div',
    { class: 'stack lookback' },
    tabs,
    h('div', { class: 'period sticky' }, periodNav({ label: `${year}年`, prev: !!years[at + 1], next: !!years[at - 1], move, pick: () => periodSheet('year', years[years.length - 1], years[0], year, (_, k) => ctx.go('', { v: 'past', y: k })) })),
    pace ? null : saveNotice(ctx),
    body,
  );
  followSwipe(root, { move: body, canGo: (dir) => !!years[at - dir], onCommit: move });
  if (ctx.clientId()) pullToRefresh(root, () => ctx.syncDrive());
  return root;
}

/** 途中から記録が始まった口座が、新しく作ったものかを選ぶ。 @param {Ctx} ctx @param {{account: string, since: string}[]} list */
function accountSheet(ctx, list) {
  const made = { ...(ctx.state.user.newAccounts ?? {}) };
  sheet('途中から始まった口座', (close) => [
    h('p', { class: 'hint' }, '新しく作った口座を選んでください。選ばない口座は、前の記録が抜けているものとして扱います。'),
    h('ul', { class: 'ended-list' }, list.map((a) =>
      h('li', null, h('label', null,
        h('input', { type: 'checkbox', checked: made[a.account] === 'yes', onchange: (/** @type {Event} */ e) => { if (/** @type {HTMLInputElement} */ (e.currentTarget).checked) made[a.account] = 'yes'; else delete made[a.account]; } }),
        h('span', { class: 'ended-name' }, a.account, h('small', null, `${monthLabel(a.since)}から`)))))),
    h('div', { class: 'actions sheet-actions' }, h('button', { class: 'button primary', onclick: async () => { close(); await ctx.saveUser({ ...ctx.state.user, newAccounts: made }); } }, '決定')),
  ]);
}

/** 固定費の変化の呼び名 @type {['started'|'raised'|'stopped', string][]} */
const NEWS = [['started', '新しく'], ['raised', '値上がり'], ['stopped', '止まった']];

/** 年間で残す額の表示。 @param {number} v */
const goalLabel = (v) => (v ? `${v > 0 ? '＋' : '−'}${Math.abs(v / 10000)}万円` : '黒字');

/** 黒字まで、あと月いくらか。棒は元の年の赤字（左端）から黒字（右端）までのどこまで来たか。 @param {NonNullable<ReturnType<typeof LB.blackPace>>} p @param {number|null} plan  設定した目標を守ったときの年間収支（目標を決めていなければ null） */
function paceCard(p, plan) {
  const ok = p.forecast >= p.goal;
  const big = p.shift - p.loanShift;
  const now = p.months >= 3 ? '今のペースなら' : `残りが${p.baseLabel}と同じなら`;
  return h(
    'section',
    { class: 'card pace' },
    h('p', { class: 'kicker' }, p.goal ? `${p.target}年の目標（${goalLabel(p.goal)}）まで` : `${p.target}年の黒字まで`),
    p.need > 0
      ? h('p', { class: 'big-number' }, h('small', null, '月あと'), man(Math.ceil(p.need / 1000) * 1000), h('small', null, '万円'))
      : h('h2', null, `${p.months ? '去年と同じように使えば' : `${p.baseLabel}と同じなら`}${p.goal ? '目標に届く' : '黒字'}`),
    p.base < p.goal
      ? [
          h('div', { class: `pace-bar ${ok ? 'ok' : ''}`, 'aria-hidden': 'true' }, h('i', { style: { width: `${p.progress * 100}%` } })),
          h('div', { class: 'pace-ends' }, h('span', null, `${p.baseLabel} ${signedMan(p.base)}`), h('span', null, goalLabel(p.goal))),
        ]
      : null,
    p.months ? h('p', { class: 'lead' }, ok ? `${now}、${p.goal ? '目標' : '黒字'}に届きます。` : `${now}、年間${signedMan(p.forecast)}万円です。`) : null,
    Math.abs(big) >= 500 ? h('p', { class: 'hint' }, `大きな支払いが${p.baseLabel}より${man(big)}万円${big > 0 ? '少ない' : '多い'}予定を反映しています。`) : null,
    Math.abs(p.loanShift) >= 500 ? h('p', { class: 'hint' }, `ローンの支払いが${man(Math.abs(p.loanShift))}万円${p.loanShift > 0 ? '減る' : '増える'}分を反映しています。`) : null,
    h('a', { class: 'row-link', href: '#/goal' },
      h('span', null, plan == null ? '目標を考える' : plan >= p.goal ? `今の目標を守れば ${signedMan(plan)}万円` : `今の目標では ${signedMan(plan)}万円`),
      h('span', { class: 'row-value' }, plan != null && plan < p.goal ? '立て直す' : null, icon('chevron'))),
  );
}

/** 更新が近い年払いのサブスク。 @param {Ctx} ctx */
function renewalNotice(ctx) {
  const L = ctx.state.ledger;
  const today = localToday();
  const soon = subStatus(ctx.state.user, L.transactions, today, LB.lastFullMonth(L)).filter((x) => x.soon);
  if (!soon.length) return null;
  const when = soon.every((x) => x.next === monthOf(today)) ? '今月' : soon.every((x) => x.next > monthOf(today)) ? '来月' : '今月・来月';
  return h('a', { class: 'notice', href: '#/fixed?v=subs' }, h('span', null, `${when}更新：${soon[0].sub.name}${soon.length > 1 ? `など${soon.length}件` : ''}`), h('span', null, formatYen(soon.reduce((a, x) => a + x.sub.amount, 0))));
}

/** ホームの「大きな支払いの予定」。 @param {Ctx} ctx @param {Tx[]} txs */
function planCard(ctx, txs) {
  const R = planReserve(ctx.state.user, txs, ctx.state.ledger.balances, localToday());
  const link = (/** @type {string} */ text) => h('a', { class: 'row-link', href: '#/plan' }, h('span', null, text), h('span', { class: 'row-value' }, icon('chevron')));
  if (!R.items.length) {
    return h('section', { class: 'card' }, h('p', { class: 'kicker' }, '大きな支払いの予定'), h('p', null, '税金や授業料などを登録すると、用意しておく額がわかります。'), link('登録する'));
  }
  return h(
    'section',
    { class: 'card pace' },
    h('p', { class: 'kicker' }, R.bonus ? `${Number(R.bonus.slice(5))}月の賞与までに用意するお金` : `${R.year}年中に用意するお金`),
    h('p', { class: 'big-number' }, man(R.bonus ? R.toBonus : R.total), h('small', null, '万円')),
    R.bonus ? h('p', { class: 'hint' }, `${R.year}年中では ${man(R.total)}万円`) : null,
    link('予定を見る・登録する'),
  );
}

/** @param {string} ym */
const monthName = (ym) => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;
const REPEAT_LABEL = { once: '1回だけ', year: '毎年', half: '半年ごと' };

/** 去年の大きな支払いのうち、はじめから見せる件数（金額の大きい順） */
const PAST_TOP = 6;
let pastOpen = false;

/** 大きな支払いの予定。 @param {Ctx} ctx */
function planPage(ctx) {
  const L = ctx.state.ledger;
  if (!L.transactions.length) return empty(ctx);
  const u = ctx.state.user;
  const today = localToday();
  const txs = (ctx.state.settings.basis ?? 'use') === 'cash' ? cashBasis(L.transactions) : L.transactions;
  const R = planReserve(u, txs, L.balances, today);
  const p = LB.blackPace(L, txs, u.endedCosts, u);
  const asks = ctx.openReviews().filter((r) => r.type === 'plan-paid').length;
  /** @type {Map<string, typeof R.items>} */
  const byMonth = new Map();
  for (const x of R.items) byMonth.set(x.month, [...(byMonth.get(x.month) ?? []), x]);
  const line = (/** @type {string} */ label, /** @type {string} */ v, cls = '', note = '') => h('li', { class: cls }, h('span', { class: 'ended-name' }, label, note ? h('small', null, note) : null), h('span', { class: 'money' }, v));
  const yen = (/** @type {number} */ v) => `${v < 0 ? '−' : ''}${man(v)}万円`;
  // 去年の大きな支払い：今年もあるかを選ぶ
  const taken = new Map(planList(u).filter(([, x]) => x.from).map(([id, x]) => [x.from, id]));
  // 年の途中は、これから払う月の分だけを出す
  const past = p ? p.candidates.filter((t) => Number(t.date.slice(5, 7)) > p.months && !Object.values(u.planDone ?? {}).includes(t.id)) : [];
  const choose = (/** @type {Tx} */ t, /** @type {'yes'|'no'} */ v) => {
    const ended = { ...(u.endedCosts ?? {}) };
    const plans = { ...(u.plans ?? {}) };
    const id = taken.get(t.id);
    const was = ended[t.id] === 'yes' ? 'no' : id ? 'yes' : '';
    delete ended[t.id];
    if (id) delete plans[id];
    if (v !== was) {
      if (v === 'no') ended[t.id] = 'yes';
      else {
        // 去年の月を目標の年に移す
        const month = `${/** @type {NonNullable<typeof p>} */ (p).target}-${t.date.slice(5, 7)}`;
        plans[crypto.randomUUID()] = { name: t.memo || chainName(t.merchant || t.description).slice(0, 30), amount: expenseOf(t), month, repeat: 'year', kind: 'pay', from: t.id };
      }
    }
    return ctx.saveUser({ ...u, endedCosts: ended, plans });
  };
  return h(
    'div',
    { class: 'stack' },
    asks ? h('a', { class: 'notice', href: '#/review' }, `支払い済みかもしれない予定が${asks}件あります`) : null,
    R.items.length
      ? h(
          'section',
          { class: 'card' },
          h('p', { class: 'kicker' }, '用意するお金'),
          h(
            'ul',
            { class: 'plan-sum' },
            R.bonus ? line(`${Number(R.bonus.slice(5))}月の賞与まで`, yen(R.toBonus), 'main') : null,
            line(`${R.year}年中`, yen(R.total), R.bonus ? '' : 'main'),
            R.cash != null ? line('今の預金', yen(R.cash), '', 'カードの未払いを引いた額') : null,
            R.cash != null ? line(R.bonus ? '賞与までの分を除いた残り' : '予定を除いた残り', yen(R.cash - (R.bonus ? R.toBonus : R.total)), R.cash < (R.bonus ? R.toBonus : R.total) ? 'short' : '') : null,
          ),
        )
      : null,
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, 'これからの支払い'), h('button', { class: 'small', onclick: () => planSheet(ctx) }, '追加')),
      R.items.length
        ? [...byMonth].flatMap(([m, xs]) => [
            h('h3', { class: 'plan-month' }, monthName(m)),
            h('ul', { class: 'plan-list' }, xs.map((x) => h('li', null, h('button', { class: 'row-link', onclick: () => (x.sub ? ctx.go('fixed', { v: 'subs' }) : planSheet(ctx, x)) }, h('span', { class: 'ended-name' }, x.plan.name, h('small', { class: x.overdue ? 'error' : null }, x.sub ? 'サブスクの更新' : x.overdue ? '支払い済みですか？' : [x.plan.kind === 'budget' ? '使う予算' : '', REPEAT_LABEL[x.plan.repeat], x.plan.until && x.plan.repeat !== 'once' ? `${monthName(x.plan.until)}まで` : ''].filter(Boolean).join('・'))), h('span', { class: 'row-value' }, formatYen(x.amount), icon('chevron')))))),
          ])
        : h('p', { class: 'hint' }, '下の一覧から選ぶか、「追加」で登録してください。'),
    ),
    past.length && p
      ? h(
          'section',
          { class: 'card' },
          h('h2', null, `${p.baseLabel}の大きな支払い`),
          h('p', { class: 'hint' }, `${p.target}年もあるかを選んでください。選ぶまでは、同じ額がかかるものとして黒字の目標に入ります。`),
          [past.slice(0, PAST_TOP), past.slice(PAST_TOP)].map((part, i) => {
            const ul = h('ul', { class: 'plan-past' }, part.map((t) => {
              const now = (u.endedCosts ?? {})[t.id] === 'yes' ? 'no' : taken.has(t.id) ? 'yes' : '';
              return h(
                'li',
                null,
                h('div', { class: 'plan-past-head' }, h('span', { class: 'ended-name' }, t.memo || chainName(t.merchant || t.description), h('small', null, `${monthName(t.date)}・${t.subcategory || t.category}`)), h('span', { class: 'money' }, formatYen(expenseOf(t)))),
                h('div', { class: 'seg wide', role: 'group', 'aria-label': `${p.target}年もあるか` }, [['yes', 'ある'], ['no', 'ない']].map(([v, label]) => h('button', { class: now === v ? 'on' : null, 'aria-pressed': String(now === v), onclick: () => choose(t, /** @type {'yes'|'no'} */ (v)) }, label))),
              );
            }));
            if (!i) return ul;
            if (!part.length) return null;
            return h('details', { class: 'table-toggle', open: pastOpen, ontoggle: (/** @type {Event} */ e) => { pastOpen = /** @type {HTMLDetailsElement} */ (e.currentTarget).open; } }, h('summary', null, `ほかの${part.length}件を見る`), ul);
          }),
        )
      : null,
  );
}

/** 予定の登録・変更。 @param {Ctx} ctx @param {import('../core/plans.js').PlanItem} [item] */
function planSheet(ctx, item) {
  const u = ctx.state.user;
  /** @type {import('../core/plans.js').Plan} */
  const v = item ? { ...item.plan } : { name: '', amount: 0, month: addMonths(monthOf(localToday()), 1), repeat: 'year', kind: 'pay' };
  const first = [v.month, item?.month ?? v.month, monthOf(localToday())].sort()[0];
  const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: v.name, maxlength: '30', placeholder: '例：固定資産税' }));
  const amount = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: v.amount ? v.amount.toLocaleString('ja-JP') : '', placeholder: '例：110,000' }));
  const month = /** @type {HTMLSelectElement} */ (h('select', null, Array.from({ length: 36 }, (_, i) => addMonths(first, i)).map((m) => h('option', { value: m, selected: m === v.month }, monthName(m)))));
  const cur = `${v.category ?? '趣味・娯楽'}|${v.subcategory ?? '旅行'}`;
  const cat = /** @type {HTMLSelectElement} */ (h('select', null, [...ctx.categoryOptions()].filter(([c]) => c !== '収入').map(([c, subs]) => h('optgroup', { label: c }, [...subs].map((x) => h('option', { value: `${c}|${x}`, selected: `${c}|${x}` === cur }, x))))));
  const error = h('p', { class: 'error', role: 'alert' });
  const catField = h('label', { class: 'field' }, '分類', cat, h('small', { class: 'hint' }, '去年の同じ月の、同じ分類の支出と入れ替えて計算します。'));
  /** @template {string} T @param {string} label @param {[T, string][]} opts @param {T} now @param {(x: T) => void} set */
  const seg = (label, opts, now, set) => {
    const bs = opts.map(([k, text]) => h('button', { type: 'button', class: k === now ? 'on' : null, 'aria-pressed': String(k === now), onclick: () => { bs.forEach((b, i) => { b.classList.toggle('on', opts[i][0] === k); b.setAttribute('aria-pressed', String(opts[i][0] === k)); }); set(k); } }, text));
    return h('div', { class: 'seg wide', role: 'group', 'aria-label': label }, bs);
  };
  const kind = () => { catField.hidden = v.kind !== 'budget'; };
  kind();
  // 繰り返しの終わり。払う月だけを選べるように、月と間隔から作り直す
  const until = /** @type {HTMLSelectElement} */ (h('select', null));
  const untilField = h('label', { class: 'field' }, 'いつまで', until);
  const ends = (/** @type {string} */ keep) => {
    untilField.hidden = v.repeat === 'once';
    if (v.repeat === 'once') return;
    const all = planMonths({ ...v, month: month.value, until: undefined }, month.value, addMonths(month.value, 120));
    until.replaceChildren(h('option', { value: '' }, 'ずっと'), ...all.map((m, i) => h('option', { value: m }, `${monthName(m)}まで（全${i + 1}回）`)));
    until.value = all.includes(keep) ? keep : '';
  };
  ends(v.until ?? '');
  month.addEventListener('change', () => ends(until.value));
  sheet(item ? '予定を変える' : '予定を追加', (close) => {
    const save = (/** @type {Partial<import('../core/ledger.js').UserState>} */ x) => { close(); return ctx.saveUser({ ...u, ...x }); };
    return h(
      'form',
      {
        class: 'plan-form',
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          const yen = Number(amount.value.normalize('NFKC').replace(/[,，円\s]/g, ''));
          if (!name.value.trim()) { error.textContent = '名前を入れてください'; return; }
          if (!Number.isInteger(yen) || yen <= 0) { error.textContent = '金額を円で入れてください'; return; }
          const [category, subcategory] = cat.value.split('|');
          const { from, ...rest } = v;
          const end = rest.repeat === 'once' ? '' : until.value;
          const next = { name: name.value.trim(), amount: yen, month: month.value, repeat: rest.repeat, kind: rest.kind, ...(end ? { until: end } : {}), ...(rest.kind === 'budget' ? { category, subcategory } : from ? { from } : {}) };
          save({ plans: { ...(u.plans ?? {}), [item?.id ?? crypto.randomUUID()]: next } });
        },
      },
      seg('種類', [['pay', '1回の支払い'], ['budget', '使う予算（旅行など）']], v.kind, (k) => { v.kind = k; kind(); }),
      h('label', { class: 'field' }, '名前', name),
      h('label', { class: 'field' }, '金額（円）', amount),
      catField,
      h('label', { class: 'field' }, v.repeat === 'once' || !item ? '払う月' : '最初に払う月', month),
      seg('繰り返し', [['once', '1回だけ'], ['year', '毎年'], ['half', '半年ごと']], v.repeat, (k) => { v.repeat = k; ends(until.value); }),
      untilField,
      error,
      h('div', { class: 'actions sheet-actions' }, h('button', { class: 'button primary', type: 'submit' }, '保存')),
      item
        ? h(
            'div',
            { class: 'plan-more' },
            item.plan.kind === 'pay' && item.month <= addMonths(monthOf(localToday()), 1) ? h('button', { type: 'button', onclick: () => save({ planDone: { ...(u.planDone ?? {}), [`${item.id}|${item.month}`]: 'paid' } }) }, `${Number(item.month.slice(5))}月分は支払い済み`) : null,
            h('button', { type: 'button', class: 'danger', onclick: () => {
              const plans = { ...(u.plans ?? {}) };
              delete plans[item.id];
              save({ plans, planDone: Object.fromEntries(Object.entries(u.planDone ?? {}).filter(([k]) => !k.startsWith(`${item.id}|`))) });
            } }, item.plan.repeat === 'once' ? '削除' : '繰り返しごと削除'),
          )
        : null,
    );
  });
}

/** 季節 × 3年の棒グラフ。 @param {ReturnType<typeof LB.seasonCosts>} Z @param {(i: number) => void} onSelect */
function seasonChart(Z, onSelect) {
  const W = 326;
  const H = 158;
  const base = 134;
  const max = Math.max(1, ...Z.values.flat().map((v) => v?.value ?? 0));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart season-chart', role: 'group', 'aria-label': `${Z.cost.noun}の季節ごとの比較` });
  svg.append(s('line', { x1: 0, x2: W, y1: base, y2: base, class: 'axis' }));
  LB.SEASONS.forEach(([label], i) => {
    const x0 = i * (W / 4) + 6;
    Z.values.forEach((v, j) => {
      const c = v[i];
      if (!c) return;
      const hgt = Math.max(1, (c.value / max) * 112);
      svg.append(s('rect', { x: x0 + j * 23.5, y: base - hgt, width: 21, height: hgt, rx: Math.min(4, hgt / 2), class: `season-bar ${['older', 'old', 'now'][j]}${c.partial ? ' partial' : ''}` }));
      if (j > 0) svg.append(s('text', { x: x0 + j * 23.5 + (j === 1 ? 7.5 : 12), y: base - hgt - 6, 'text-anchor': 'middle', class: `bar-value${j === 1 ? ' old' : ''}` }, man(c.value)));
    });
    svg.append(s('text', { x: x0 + 34, y: H - 6, 'text-anchor': 'middle', class: 'tick' }, label));
    if (!Z.values.some((v) => v[i])) return;
    // 棒は細いので、季節の幅いっぱいを押せるようにする
    const hit = s('rect', { x: i * (W / 4), y: 0, width: W / 4, height: H, class: 'hit clickable', role: 'button', tabindex: 0, 'aria-label': `${label}の内訳を見る` });
    hit.addEventListener('click', () => onSelect(i));
    hit.addEventListener('keydown', (e) => {
      const k = /** @type {KeyboardEvent} */ (e).key;
      if (k !== 'Enter' && k !== ' ') return;
      e.preventDefault();
      onSelect(i);
    });
    svg.append(hit);
  });
  return svg;
}

/** 季節の内訳（月・中分類・店）を年ごとに並べて見せる。 @param {Ctx} ctx @param {Tx[]} txs @param {ReturnType<typeof LB.seasonCosts>} Z @param {number} i */
function seasonSheet(ctx, txs, Z, i) {
  const D = LB.seasonDetail(ctx.state.ledger, txs, Z, i);
  if (!D.years.length) return;
  const newest = D.years[D.years.length - 1];
  // 食料品などと外食は、分類だけでは絞れないので、いちばん多い中分類の明細を開く
  const sub = D.subcategory || (D.category === '食費' ? D.subs[0]?.name : '');
  const table = (/** @type {string} */ title, /** @type {{name: string, values: (number|null)[]}[]} */ rows) =>
    h(
      'table',
      { class: 'season-table' },
      h('thead', null, h('tr', null, h('th', null, title), D.years.map((y) => h('th', null, y)))),
      h('tbody', null, rows.map((x) => h('tr', null, h('td', null, x.name), x.values.map((v) => h('td', { class: 'num' }, v == null ? '—' : formatYen(v)))))),
    );
  sheet(`${LB.SEASONS[i][0]}の${Z.cost.noun}`, (close) => [
    table('月', [...D.months, { name: '合計', values: D.totals }]),
    D.subs.length > 1 ? table('内訳', D.subs) : null,
    D.stores.length > 1 ? table('店・支払先', D.stores) : null,
    D.category
      ? h('div', { class: 'actions sheet-actions' }, h('a', { class: 'button primary', href: `#/tx?${new URLSearchParams({ from: D.range.from, to: D.range.to, category: D.category, ...(sub ? { subcategory: sub } : {}), kind: 'expense', ...((ctx.state.settings.basis ?? 'use') === 'cash' ? { source: 'mf' } : {}) })}`, onclick: () => close() }, `${newest}年の${sub && !D.subcategory ? `${sub}の` : ''}明細を見る`))
      : null,
  ]);
}

// ======================= 期間の切り替え =======================
/** @typedef {import('../core/analytics.js').Scale} Scale */
/** @typedef {import('../core/analytics.js').FixedItem} FixedItem */
const SCALES = /** @type {[Scale, string][]} */ ([['month', '月'], ['year', '年'], ['all', '全期間']]);
/** 最後に見ていた期間（画面を移っても保つ。収支とお店で別々に覚える） @typedef {{scale: Scale, keys: Partial<Record<Scale, string>>}} PeriodMemo */
/** @type {PeriodMemo} */
const spendPeriod = { scale: 'month', keys: {} };
/** @type {PeriodMemo} */
const storePeriod = { scale: 'year', keys: {} };

/** URL から表示する期間を決める。 @param {Ctx} ctx @param {PeriodMemo} [memo] */
function currentPeriod(ctx, memo = spendPeriod) {
  const { params } = ctx.route();
  const txs = ctx.state.ledger.transactions;
  const ps = params.get('scale');
  /** @type {Scale} */
  const scale = ps === 'month' || ps === 'year' || ps === 'all' ? ps : memo.scale;
  memo.scale = scale;
  const lastDate = txs[0]?.date ?? localToday();
  const firstDate = txs[txs.length - 1]?.date ?? lastDate;
  const first = periodKeyOf(scale, firstDate);
  const last = periodKeyOf(scale, lastDate);
  const p = params.get('p') ?? memo.keys[scale];
  const key = p && periodKeyOf(scale, periodRange(scale, p).from) === p && p >= first && p <= last ? p : last;
  memo.keys[scale] = key;
  const range = scale === 'all' ? { from: firstDate, to: lastDate } : periodRange(scale, key);
  return { scale, key, first, last, ...range, label: periodLabel(scale, key) };
}

/**
 * 月・年・全期間の切り替えと、前後の期間への移動。
 * @param {Ctx} ctx @param {string} path @param {ReturnType<typeof currentPeriod>} P
 */
function periodControl(ctx, path, P) {
  // スワイプ以外（矢印・月/年/全期間の切り替え）で期間を移ったときは先頭に戻す
  const go = (/** @type {Scale} */ scale, /** @type {string} */ key) => {
    toTopNext = true;
    ctx.go(path, { scale, p: key });
  };
  return h(
    'div',
    { class: 'period sticky' },
    h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': '集計の単位' },
      SCALES.map(([sc, label]) =>
        h('button', { class: sc === P.scale ? 'on' : null, 'aria-pressed': String(sc === P.scale), onclick: () => go(sc, periodKeyOf(sc, P.to < periodRange(P.scale, P.last).to ? P.to : periodRange(P.scale, P.last).to)) }, label),
      ),
    ),
    P.scale === 'all'
      ? h('div', { class: 'period-nav' }, h('span', { class: 'period-label' }, `${P.from.slice(0, 7).replace('-', '/')}〜${P.to.slice(0, 7).replace('-', '/')}`))
      : periodNav({
          label: P.label,
          prev: P.key > P.first,
          next: P.key < P.last,
          move: (dir) => { setEnter(dir); go(P.scale, shiftPeriod(P.scale, P.key, dir)); },
          pick: () => periodSheet(P.scale === 'year' ? 'year' : 'month', P.first, P.last, P.key, go),
        }),
  );
}

/**
 * 前後の矢印と、押すと一覧から選べる期間の名前。
 * @param {{label: string, prev: boolean, next: boolean, move: (dir: -1|1) => void, pick: () => void}} o
 */
function periodNav(o) {
  return h(
    'div',
    { class: 'period-nav' },
    h('button', { class: 'icon-btn', 'aria-label': '前へ', disabled: !o.prev, onclick: () => o.move(-1) }, icon('chevronLeft')),
    h('button', { class: 'period-label', 'aria-label': `${o.label}。一覧から選ぶ`, onclick: o.pick }, o.label, icon('chevron')),
    h('button', { class: 'icon-btn', 'aria-label': '次へ', disabled: !o.next, onclick: () => o.move(1) }, icon('chevron')),
  );
}

/**
 * 年月（または年）を一覧から選ぶシート。
 * @param {'month'|'year'} scale @param {string} first @param {string} last @param {string} cur @param {(scale: 'month'|'year', key: string) => void} onPick
 */
function periodSheet(scale, first, last, cur, onPick) {
  const years = periodKeys('year', first.slice(0, 4), last.slice(0, 4)).reverse();
  const cell = (/** @type {string} */ key, /** @type {string} */ text, /** @type {() => void} */ close) =>
    h('button', { class: key === cur ? 'on' : null, 'aria-pressed': String(key === cur), disabled: key < first || key > last, onclick: () => { close(); if (key !== cur) onPick(scale, key); } }, text);
  sheet(scale === 'year' ? '年を選ぶ' : '年月を選ぶ', (close) =>
    scale === 'year'
      ? h('div', { class: 'pick-grid years' }, years.map((y) => cell(y, `${y}年`, close)))
      : years.map((y) => h('section', { class: 'pick-year' }, h('h3', null, `${y}年`), h('div', { class: 'pick-grid' }, Array.from({ length: 12 }, (_, i) => cell(`${y}-${String(i + 1).padStart(2, '0')}`, `${i + 1}月`, close))))),
  );
  document.querySelector('dialog.sheet .pick-grid .on')?.scrollIntoView({ block: 'center' });
}

// ======================= ホーム =======================
/** 1か月前に最も近い残高。 @param {ReturnType<typeof assetSeries>} series */
function monthAgo(series) {
  const last = series[series.length - 1];
  if (!last) return undefined;
  const target = `${addMonths(last.date.slice(0, 7), -1)}${last.date.slice(7)}`;
  return [...series].reverse().find((x) => x.date <= target);
}

/** 曜日付きの日付。 @param {string} d YYYY-MM-DD */
function dayLabel(d) {
  const w = '日月火水木金土'[new Date(`${d}T00:00:00Z`).getUTCDay()];
  return `${d.slice(0, 4)}年${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日（${w}）`;
}

/** @param {string} label @param {Node} value */
function stat(label, value) {
  return h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value));
}

// ======================= 口座 =======================
/** 更新が止まっている口座の注意書き。 @param {{since: string, days: number}} [s] */
function staleNote(s) {
  if (!s) return null;
  const [y, m, d] = s.since.split('-').map(Number);
  return h('small', { class: 'stale' }, `▲ ${y}/${m}/${d} から更新なし（${s.days}日）`);
}

/** @param {Ctx} ctx */
function accounts(ctx) {
  const L = ctx.state.ledger;
  if (!ctx.state.files.length) return empty(ctx);
  const groups = accountGroups(L.balances, L.holdings);
  if (!groups.length) return assetPages(ctx, 1, [card('口座', h('p', null, 'マネーフォワードの残高データ（mf-*-balances.json）または保有資産（mf-holdings-*.json）を取り込むと表示されます。'))]);
  const date = L.balances[L.balances.length - 1]?.date;
  const stale = staleAccounts(L.balances);
  const stopped = groups.flatMap((g) => g.institutions).filter((inst) => stale.has(normText(inst.name)));
  return assetPages(ctx, 1, [
    date ? h('p', { class: 'hint' }, `${date.replace(/-/g, '/')} 時点`) : null,
    stopped.length
      ? h('section', { class: 'card acct' }, h('h2', null, `更新が止まっている口座が${stopped.length}件`), h('p', { class: 'hint' }, 'マネーフォワードでの再連携を確認してください。'), h('ul', { class: 'acct-list' }, stopped.map((inst) => h('li', null, h('div', { class: 'acct-row' }, h('span', { class: 'acct-name' }, inst.name, staleNote(stale.get(normText(inst.name)))), h('span', { class: 'money' }, formatYen(inst.total)))))))
      : null,
    ...groups.map((g) =>
      h(
        'section',
        { class: 'card acct' },
        h('div', { class: 'card-head' }, h('h2', null, g.type), h('span', { class: 'money strong' }, formatYen(g.total))),
        h(
          'ul',
          { class: 'acct-list' },
          g.institutions.map((inst) =>
            h(
              'li',
              null,
              h('div', { class: 'acct-row' }, h('span', { class: 'acct-name' }, inst.name, staleNote(stale.get(normText(inst.name)))), h('span', { class: `money ${inst.total < 0 ? 'neg' : ''}` }, formatYen(inst.total))),
              inst.items.length > 1 || inst.items[0]?.name !== inst.name
                ? h('ul', { class: 'acct-items' }, inst.items.map((it) => h('li', null, h('span', null, it.name), h('span', { class: 'money' }, formatYen(it.amount)))))
                : null,
            ),
          ),
        ),
      ),
    ),
  ]);
}

// ======================= 資産 =======================
/** @param {Ctx} ctx */
function assets(ctx) {
  const L = ctx.state.ledger;
  if (!ctx.state.files.length) return empty(ctx);
  const { params } = ctx.route();
  return params.get('view') === 'holdings' ? assetPages(ctx, 2, assetHoldings(L)) : assetPages(ctx, 0, assetTrend(ctx));
}

/** 資産グラフの期間（年数。0 = 全期間） */
let assetSpan = 3;
/**
 * 指定した日付かその直前の残高。40日以上離れていれば、記録なしとみなす。
 * @template {{date: string}} T @param {T[]} series @param {string} target @returns {T|undefined}
 */
function balanceAt(series, target) {
  const x = [...series].reverse().find((b) => b.date <= target);
  return x && (Date.parse(target) - Date.parse(x.date)) / 86400000 <= 40 ? x : undefined;
}

/** @param {Ctx} ctx */
function assetTrend(ctx) {
  const L = ctx.state.ledger;
  const all = assetSeries(L.balances);
  const last = all[all.length - 1];
  if (!last) return [card('資産', h('p', null, '残高データ（mf-*-balances.json）を取り込むと表示されます。'))];
  const sp = ctx.route().params.get('span');
  if (sp && ['1', '3', '0'].includes(sp)) assetSpan = Number(sp);
  const y = Number(last.date.slice(0, 4));
  const yearAgo = `${y - 1}${last.date.slice(4)}`;
  const since = assetSpan ? `${y - assetSpan}${last.date.slice(4)}` : '';
  const series = all.filter((x) => x.date >= since);
  const month = monthAgo(all);
  const bases = /** @type {[string, (typeof all)[number]|undefined][]} */ ([['年初から', balanceAt(all, `${y - 1}-12-31`)], ['1年前から', balanceAt(all, yearAgo)], ['1か月前から', month]]);
  const parts = assetBreakdown(L.balances);
  const allChanges = accountChanges(L.balances);
  const changes = allChanges.filter((c) => c.date >= since);
  const moved = allChanges.filter((c) => c.date > yearAgo).length;
  const changeDates = [...new Set(changes.map((c) => c.date))];
  const marks = changeDates.map((d, i) => ({ index: series.findIndex((x) => x.date === d), label: String(i + 1) })).filter((m) => m.index >= 0);
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return [
    h(
      'section',
      { class: 'card' },
      h('p', { class: 'kicker' }, `純資産（${last.date.replace(/-/g, '/')}）`),
      h('p', { class: 'big-number' }, formatYen(last.net)),
      h('div', { class: 'pair three' }, bases.map(([label, b]) => h('div', null, h('small', null, label), b ? money(last.net - b.net) : h('span', { class: 'money zero' }, '記録なし')))),
      moved ? h('p', { class: 'hint' }, `増減には、連携が付いた・外れた口座${moved}件を含みます。`) : null,
      h('p', { class: 'hint' }, `資産 ${formatYen(last.assets)} ／ 負債 ${formatYen(last.liabilities)}`),
    ),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, '推移'), h('div', { class: 'seg', role: 'group', 'aria-label': '期間' }, [[1, '1年'], [3, '3年'], [0, '全期間']].map(([n, text]) => h('button', { class: assetSpan === n ? 'on' : null, 'aria-pressed': String(assetSpan === n), onclick: () => ctx.go('assets', { span: String(n) }) }, text)))),
      series.length > 1
        ? h('div', { class: 'no-swipe' }, lineChart({
            title: '資産総額・純資産の推移',
            width: 340,
            height: 180,
            labels: series.map((x) => x.date.slice(2, 7).replace(/-/g, '/')),
            dates: series.map((x) => x.date),
            series: [
              { name: '資産総額', color: 'var(--series-1)', values: series.map((x) => x.assets) },
              { name: '純資産', color: 'var(--series-2)', values: series.map((x) => x.net) },
            ],
            marks,
          }))
        : null,
      changes.length
        ? h(
            'details',
            { class: 'table-toggle changes' },
            h('summary', null, `グラフの番号：連携が付いた・外れた口座（${changes.length}件）`),
            h(
              'ol',
              { class: 'change-list' },
              changeDates.map((d, i) =>
                h(
                  'li',
                  null,
                  h('span', { class: 'change-no' }, String(i + 1)),
                  h(
                    'div',
                    null,
                    h('div', { class: 'change-date' }, d.replace(/-/g, '/')),
                    changes
                      .filter((c) => c.date === d)
                      .map((c) => h('div', { class: 'change-row' }, h('span', null, `${c.type === 'appeared' ? '出現' : '消失'}：${c.category}／${c.name}`), h('span', { class: 'money' }, formatYen(c.amount)))),
                  ),
                ),
              ),
            ),
          )
        : null,
      tableToggle(['日付', '資産総額', '負債', '純資産'], [...series].reverse().map((x) => [x.date, formatYen(x.assets), formatYen(x.liabilities), formatYen(x.net)])),
    ),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, '資産の内訳'), h('span', { class: 'hint' }, last.date.replace(/-/g, '/'))),
      donut({ title: '資産の内訳', items: parts, legend: false, labels: true }),
      h(
        'ul',
        { class: 'cat-list' },
        parts.map((p, i) =>
          h(
            'li',
            null,
            h('div', { class: 'cat-row main plain' }, h('span', { class: 'cat-name' }, p.name), h('span', { class: 'money' }, formatYen(p.value)), h('span', { class: 'cat-bar' }, h('i', { style: { width: `${(p.value / Math.max(1, parts[0].value)) * 100}%`, background: i < 7 ? `var(--series-${i + 1})` : 'var(--other)' } })), h('span', { class: 'cat-diff' }, `${((p.value / total) * 100).toFixed(1)}%`)),
          ),
        ),
      ),
    ),
  ];
}

/** @param {Ctx['state']['ledger']} L */
function assetHoldings(L) {
  const rows = (L.holdings ?? []).filter((x) => Number.isFinite(Number(x.current_value)));
  if (!rows.length) return [card('銘柄一覧', h('p', null, '保有資産（mf-holdings-*.json）を取り込むと表示されます。'))];
  /** @type {Map<string, any[]>} */
  const byCat = new Map();
  for (const x of rows) {
    const c = String(x.asset_category || 'その他');
    if (!byCat.has(c)) byCat.set(c, []);
    /** @type {any[]} */ (byCat.get(c)).push(x);
  }
  const groups = [...byCat.entries()]
    .map(([name, list]) => ({ name, list: list.sort((a, b) => Number(b.current_value) - Number(a.current_value)), total: list.reduce((s, x) => s + Number(x.current_value), 0) }))
    .sort((a, b) => b.total - a.total);
  return groups.map((g) =>
    h(
      'section',
      { class: 'card acct' },
      h('div', { class: 'card-head' }, h('h2', null, g.name), h('span', { class: `money strong ${g.total < 0 ? 'neg' : ''}` }, formatYen(g.total))),
      h(
        'ul',
        { class: 'acct-list' },
        g.list.map((x) =>
          h('li', null, h('div', { class: 'acct-row' }, h('span', { class: 'acct-name' }, String(x.name ?? ''), h('small', null, String(x.institution_name ?? ''))), h('span', { class: 'money' }, formatYen(Number(x.current_value))))),
        ),
      ),
    ),
  );
}

// ======================= メニュー =======================
/** AI に渡すデータの期間（年数。0 = 全期間） */
let aiYears = 3;
/** AI に渡すデータを作る画面。端末の中で作り、自動では送信しない。 @param {Ctx} ctx */
function aiPage(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const s = ctx.state;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const range = { cash: (s.settings.basis ?? 'use') === 'cash', years: aiYears };
  const text = aiReport(s.ledger, { ...range, today, budgets: s.budgets, fixedOverrides: s.user.fixedOverrides });
  const period = aiPeriod(s.ledger, range);
  const name = `kakeibo-ai-${period ? `${period.from}_${period.to}` : today}.md`;
  const copy = async (/** @type {string} */ v, /** @type {string} */ done) => {
    try {
      await navigator.clipboard.writeText(v);
      toast(done);
    } catch {
      toast('コピーできませんでした', 'error');
    }
  };
  const file = new File([text], name.replace(/md$/, 'txt'), { type: 'text/plain' });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const share = async () => {
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (/** @type {Error} */ (e).name !== 'AbortError') toast('共有できませんでした。ファイルに保存してください', 'error');
    }
  };
  const asks = ['去年より増えた費用を、大きい順に教えて。季節の影響と分けて説明して。', '電気・ガス・水道と食料品は、同じ季節どうしで比べるとどう変わった？', '来年、年間で黒字にするには月いくら改善が必要？ 見直す候補を3つ挙げて。', '今年1年のまとめを、良かった点・気になる点・来年の目標の順で書いて。'];
  return h(
    'div',
    { class: 'stack' },
    h(
      'section',
      { class: 'card' },
      h('h2', null, '集計した数字を1つのファイルにします'),
      h('p', { class: 'hint' }, '入るもの：月・年ごとの収支、費目ごとの支出、収入、固定費、一度きり、資産の推移、目標、記録が足りない期間の注意書き。'),
      h('p', { class: 'hint' }, '入らないもの：口座名、店名、1件ごとの明細、メモ。一度きりの印を付けたものだけは、月・分類・金額が1件ずつ入ります。'),
      h('div', { class: 'seg wide', role: 'group', 'aria-label': '期間' }, [[2, '2年'], [3, '3年'], [0, '全期間']].map(([n, label]) => h('button', { class: aiYears === n ? 'on' : null, 'aria-pressed': String(aiYears === n), onclick: () => { aiYears = Number(n); ctx.render(); } }, String(label)))),
      h(
        'div',
        { class: 'actions left' },
        canShare ? h('button', { class: 'primary', onclick: share }, 'AIアプリに共有') : null,
        h('button', { class: canShare ? null : 'primary', onclick: () => download(name, text, 'text/markdown') }, 'ファイルに保存'),
        h('button', { onclick: () => copy(text, '全文をコピーしました') }, '全文をコピー'),
      ),
      h('p', { class: 'hint' }, `約${(text.length / 10000).toFixed(1)}万文字。このアプリからは送信しません。収入や資産の額が入るので、渡す相手のAIサービスはご自身で選んでください。`),
      h('details', { class: 'table-toggle' }, h('summary', null, '中身を確かめる'), h('pre', { class: 'ai-text', tabindex: '0' }, text)),
    ),
    h(
      'section',
      { class: 'card' },
      h('h2', null, '質問の例'),
      h('p', { class: 'hint' }, '押すとコピーします。データを渡したあとに貼り付けてください。'),
      h('ul', { class: 'ask-list' }, asks.map((q) => h('li', null, h('button', { onclick: () => copy(q, '質問をコピーしました') }, q)))),
    ),
  );
}

/** 画面の色の切り替え。適用は src/theme.js が行う。 */
function themeCard() {
  let cur = 'auto';
  try {
    cur = localStorage.getItem('theme') ?? 'auto';
  } catch {
    // 保存領域が使えないときは自動のまま
  }
  /** @type {[string, string][]} */
  const opts = [['auto', '自動'], ['light', 'ライト'], ['dark', 'ダーク']];
  const buttons = opts.map(([v, label]) => h('button', { onclick: () => choose(v) }, label));
  const mark = () => buttons.forEach((b, i) => { const on = opts[i][0] === cur; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const choose = (/** @type {string} */ v) => {
    try {
      if (v === 'auto') localStorage.removeItem('theme');
      else localStorage.setItem('theme', v);
    } catch {
      return toast('この端末では設定を保存できません', 'error');
    }
    cur = v;
    mark();
    window.dispatchEvent(new Event('themechange'));
  };
  mark();
  return h('section', { class: 'card basis' }, h('h2', null, '画面の色'), h('div', { class: 'seg wide', role: 'group', 'aria-label': '画面の色' }, buttons), h('p', { class: 'hint' }, '自動は、端末のダークモード設定に合わせます。選んだ色はこの端末だけに保存します。'));
}

/** @param {Ctx} ctx */
function more(ctx) {
  const n = ctx.openReviews().length;
  const txs = ctx.state.ledger.transactions;
  const latest = txs[0]?.date ?? '';
  const from = latest ? `${addMonths(latest.slice(0, 7), -2)}-01` : '';
  const un = txs.filter((t) => t.date >= from && t.category === '未分類' && t.kind === 'expense').length;
  const one = oneOffCandidates(txs, ctx.state.user.oneOffs ?? {}).filter((t) => t.date.startsWith(latest.slice(0, 4))).length;
  /** 見出し付きの一覧。 @param {string} title @param {[string, string, string, string, string?][]} items  行き先・名前・アイコン・説明・右の件数 */
  const group = (title, items) =>
    h(
      'section',
      { class: 'menu-group' },
      h('h2', null, title),
      h('ul', { class: 'menu' }, items.map(([p, label, ic, sub, count]) => h('li', null, h('a', { href: `#/${p}` }, h('span', { class: 'menu-icon' }, icon(ic)), h('span', { class: 'menu-label' }, label, h('small', null, sub)), count ? (p === 'review' ? h('span', { class: 'badge' }, count) : h('span', { class: 'menu-count' }, `${count}件`)) : null, icon('chevron'))))),
    );
  const basis = ctx.state.settings.basis ?? 'use';
  const setBasis = (/** @type {'cash'|'use'} */ b) => ctx.saveSettings({ ...ctx.state.settings, basis: b });
  return h(
    'div',
    { class: 'stack' },
    group('整理する', [
      ['review', '要確認', 'alert', '対応付けできなかった明細', n ? String(n) : undefined],
      ['uncat', '未分類の整理', 'list', '取引先ごとにまとめて分類（直近3か月）', un ? String(un) : undefined],
      ['oneoff', '一度きりの入出金', 'gift', '今年の候補を確かめて印を付ける', one ? String(one) : undefined],
      ['excluded', '集計から外した明細', 'repeat', '口座間の移動・カードへの支払い・Amazonの請求'],
    ]),
    group('見る', [
      ['plan', '大きな支払いの予定', 'calendar', '用意しておくお金と、黒字の目標への反映'],
      ['goal', '黒字の目標', 'target', '年間で残す額から、費目ごとの目標を決める'],
      ['budget', '費目ごとの目標', 'chart', '大分類・中分類ごとの月の目標金額'],
      ['ai', 'AI用のデータ', 'question', '集計した数字をAIに渡して質問する'],
    ]),
    group('設定', [['data', 'データ', 'database', '取り込み・Drive・バックアップ']]),
    h(
      'section',
      { class: 'card basis' },
      h('h2', null, '集計の基準'),
      h(
        'div',
        { class: 'seg wide', role: 'group', 'aria-label': '集計の基準' },
        h('button', { class: basis === 'use' ? 'on' : null, 'aria-pressed': String(basis === 'use'), onclick: () => setBasis('use') }, '使った日'),
        h('button', { class: basis === 'cash' ? 'on' : null, 'aria-pressed': String(basis === 'cash'), onclick: () => setBasis('cash') }, 'マネフォ基準'),
      ),
      h(
        'p',
        { class: 'hint' },
        basis === 'cash'
          ? 'マネーフォワードと同じ数え方です。カード代は引き落とされた日、PayPay はチャージ・カード引き落としの金額で数えます（店別の内訳は出ません）。'
          : 'お金を使った日で数えます。PayPay は店ごとの支払いで数え、チャージやカード引き落としは二重にならないよう除きます。',
      ),
    ),
    themeCard(),
    h('p', { class: 'hint app-version' }, `アプリの版：${APP_VERSION}`),
  );
}

/** グラフの数値を表でも見られるようにする（アクセシビリティ）。 @param {string[]} head @param {(string|Node)[][]} rows */
function tableToggle(head, rows) {
  return h(
    'details',
    { class: 'table-toggle' },
    h('summary', null, '表で見る'),
    h('div', { class: 'table-scroll' }, h('table', null, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c))))))),
  );
}

// ======================= 明細 =======================
/** @param {Ctx} ctx */
function transactions(ctx) {
  const { params } = ctx.route();
  const L = ctx.state.ledger;
  if (!ctx.state.files.length) return empty(ctx);
  const f = {
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    account: params.get('account') ?? '',
    category: params.get('category') ?? '',
    subcategory: params.get('subcategory') ?? '',
    keyword: params.get('q') ?? '',
    minAmount: params.get('min') ? Number(params.get('min')) : undefined,
    maxAmount: params.get('max') ? Number(params.get('max')) : undefined,
    kind: params.get('kind') ?? '',
    source: params.get('source') ?? '',
  };
  const month = params.get('month');
  if (month) {
    f.from = `${month}-01`;
    f.to = `${month}-31`;
  }
  const list = filterTx(L.transactions, f);
  const limit = Number(params.get('limit') ?? 200);
  const accounts = [...new Set(L.transactions.map((t) => t.account))].sort();
  const cats = ctx.categoryOptions();

  const apply = (/** @type {Record<string, string>} */ patch) => {
    const cur = Object.fromEntries(params.entries());
    delete cur.limit;
    if (('from' in patch || 'to' in patch) && cur.month) {
      // 月で開いた一覧の片方の日付だけを変えても、もう片方は残す
      const r = periodRange('month', cur.month);
      delete cur.month;
      Object.assign(cur, r);
    }
    ctx.go('tx', { ...cur, ...patch });
  };
  const input = (/** @type {string} */ key, /** @type {Record<string, any>} */ attrs) =>
    h('input', { ...attrs, value: params.get(key) ?? (key === 'from' ? f.from : key === 'to' ? f.to : ''), onchange: (/** @type {Event} */ e) => apply({ [key]: /** @type {HTMLInputElement} */ (e.target).value }) });
  const select = (/** @type {string} */ key, /** @type {string} */ label, /** @type {[string, string][]} */ opts) =>
    h(
      'select',
      { 'aria-label': label, onchange: (/** @type {Event} */ e) => apply({ [key]: /** @type {HTMLSelectElement} */ (e.target).value, ...(key === 'category' ? { subcategory: '' } : {}) }) },
      h('option', { value: '' }, `${label}：すべて`),
      opts.map(([v, l]) => h('option', { value: v, selected: params.get(key) === v }, l)),
    );

  const activeFilters = ['from', 'to', 'month', 'account', 'category', 'kind', 'source', 'min', 'max'].filter((k) => params.get(k)).length;
  const totalIn = list.reduce((s, t) => s + (t.kind === 'income' ? t.amount : 0), 0);
  const totalOut = list.reduce((s, t) => s + expenseOf(t), 0);
  return txPages(ctx, 0, [
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'search' }, input('q', { type: 'search', placeholder: '店名・内容・メモで検索', 'aria-label': 'キーワード' })),
      h(
        'details',
        { class: 'filter-box', open: activeFilters > 0 },
        h('summary', null, activeFilters ? `絞り込み（${activeFilters}）` : '絞り込み'),
        h(
          'div',
          { class: 'filters' },
          h('label', null, '開始', input('from', { type: 'date' })),
          h('label', null, '終了', input('to', { type: 'date' })),
          select('account', '口座', accounts.map((a) => /** @type {[string, string]} */ ([a, a]))),
          select('category', 'カテゴリ', [...cats.keys(), '振替', 'ポイント'].map((c) => /** @type {[string, string]} */ ([c, c]))),
          f.category && cats.get(f.category) ? select('subcategory', '中項目', [.../** @type {Set<string>} */ (cats.get(f.category))].map((c) => [c, c])) : null,
          select('kind', '種別', [['cashflow', '収支のみ（振替・ポイント除く）'], ...Object.entries(KIND_LABEL)]),
          select('source', '取得元', Object.entries(SOURCE_LABEL)),
          h('label', null, '金額（以上）', input('min', { type: 'number', min: 0, inputmode: 'numeric' })),
          h('label', null, '金額（以下）', input('max', { type: 'number', min: 0, inputmode: 'numeric' })),
        ),
        h('div', { class: 'actions left' }, h('button', { onclick: () => ctx.go('tx') }, '条件をクリア'), h('button', { onclick: () => exportCsv(list) }, 'CSV 書き出し')),
      ),
      h('div', { class: 'filter-summary' }, h('span', null, `${list.length}件`), h('span', null, '収入 ', money(totalIn)), h('span', null, '支出 ', money(-totalOut))),
    ),
    h('section', { class: 'card tx-card' }, txGroups(ctx, list.slice(0, limit)), list.length > limit ? h('button', { class: 'more-btn', onclick: () => apply({ limit: String(limit + 300) }) }, `さらに表示（残り ${list.length - limit}件）`) : null),
  ]);
}

/** 日付ごとにまとめた明細リスト。 @param {Ctx} ctx @param {Tx[]} list */
function txGroups(ctx, list) {
  /** @type {[string, Tx[]][]} */
  const groups = [];
  for (const t of list) {
    const g = groups[groups.length - 1];
    if (g && g[0] === t.date) g[1].push(t);
    else groups.push([t.date, [t]]);
  }
  return groups.map(([d, rows]) => h('div', { class: 'tx-day' }, h('h3', { class: 'tx-day-head' }, dayLabel(d)), h('ul', { class: 'tx-list' }, rows.map((t) => txRow(ctx, t)))));
}

/** @param {Ctx} ctx @param {Tx} t @param {boolean} [withDate] */
function txRow(ctx, t, withDate = false) {
  const muted = t.kind === 'transfer' || t.kind === 'point';
  const pay = t.payment && (t.kind === 'expense' || t.kind === 'refund') ? paymentText(t.payment) : '';
  return h(
    'li',
    { class: `tx ${muted ? 'muted' : ''}` },
    h(
      'button',
      { class: 'tx-btn', onclick: () => editTx(ctx, t), 'aria-label': `${t.date} ${t.description} の詳細・カテゴリ編集` },
      (() => {
        const c = t.kind === 'transfer' ? '振替' : t.kind === 'point' ? 'ポイント' : t.category;
        return h('span', { class: `tx-glyph kind-${t.kind} cat-${categoryIconName(c)}`, 'aria-hidden': 'true' }, categoryIcon(c));
      })(),
      h(
        'div',
        { class: 'tx-main' },
        h('div', { class: 'tx-desc' }, t.description),
        h(
          'div',
          { class: 'tx-meta' },
          withDate ? h('span', null, t.date.slice(5).replace('-', '/')) : null,
          h('span', null, muted ? KIND_LABEL[t.kind] : `${t.category}／${t.subcategory}`),
          t.kind === 'refund' ? h('span', { class: 'chip kind-refund' }, '返金') : null,
          h('span', null, t.account),
          pay ? h('span', null, pay) : null,
        ),
        t.note ? h('div', { class: 'tx-note' }, t.note) : null,
        t.memo ? h('div', { class: 'tx-note' }, `メモ: ${t.memo}`) : null,
      ),
      h('div', { class: 'tx-amount' }, muted ? h('span', { class: 'money zero' }, formatSignedYen(t.amount)) : money(t.amount)),
    ),
  );
}

/** @param {{credit: number, point: number, balance: number, other: number}} p */
function paymentText(p) {
  const parts = [];
  if (p.credit) parts.push(`クレジット ${formatYen(p.credit)}`);
  if (p.balance) parts.push(`残高 ${formatYen(p.balance)}`);
  if (p.point) parts.push(`ポイント ${formatYen(p.point)}`);
  if (p.other) parts.push(`その他 ${formatYen(p.other)}`);
  return parts.length > 1 || p.point ? parts.join(' + ') : parts[0] ?? '';
}

/** @param {Tx[]} list */
function exportCsv(list) {
  /** @type {(string|number)[][]} */
  const rows = [['日付', '時刻', '内容', '金額', '種別', '大項目', '中項目', '口座', '取得元', '支払い内訳', 'メモ', '備考']];
  for (const t of list) {
    rows.push([t.date, t.time ?? '', t.description, t.amount, KIND_LABEL[t.kind], t.category, t.subcategory, t.account, SOURCE_LABEL[t.source], t.payment ? paymentText(t.payment) : '', t.memo ?? '', t.note ?? '']);
  }
  download(`kakeibo-${localToday()}.csv`, toCsv(rows), 'text/csv;charset=utf-8');
  toast('CSV を書き出しました（家計データを含むため取り扱いに注意してください）');
}

/** 明細の詳細・カテゴリ編集。 @param {Ctx} ctx @param {Tx} t */
function editTx(ctx, t) {
  const cats = ctx.categoryOptions();
  dialog(t.description, (close) => {
    const catSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '大項目' }, [...cats.keys()].map((c) => h('option', { value: c, selected: c === t.category }, c))));
    const subSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '中項目' }));
    const fillSub = () => {
      const subs = [...(cats.get(catSel.value) ?? [])];
      subSel.replaceChildren(...subs.map((x) => h('option', { value: x, selected: x === t.subcategory }, x)));
    };
    catSel.addEventListener('change', fillSub);
    fillSub();
    const scopeAll = /** @type {HTMLInputElement} */ (h('input', { type: 'radio', name: 'scope', value: 'merchant', checked: true }));
    const scopeRow = /** @type {HTMLInputElement} */ (h('input', { type: 'radio', name: 'scope', value: 'row' }));
    const memo = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: t.memo ?? '', maxlength: 200 }));
    const fKey = fixedKeyOf(t);
    const fo0 = ctx.state.user.fixedOverrides ?? {};
    const autoFixed = fixedCostPlan(ctx.state.ledger.transactions, {}).items.some((x) => x.key === fKey);
    const isFixed = fo0[fKey] === 'include' || (autoFixed && fo0[fKey] !== 'exclude');
    const fixedChk = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: isFixed }));
    const oneOffChk = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: !!t.oneOff }));
    const editable = t.kind !== 'transfer' && t.kind !== 'point';
    const linked = t.linkedId ? ctx.state.ledger.byId.get(t.linkedId) : null;
    const sub = t.kind === 'expense' && expenseOf(t) > 0 ? subOf(ctx.state.user, t, ctx.state.ledger.transactions) : null;
    const save = async () => {
      let u = ctx.state.user;
      if (editable && (catSel.value !== t.category || subSel.value !== t.subcategory || scopeRow.checked)) {
        u = withCategoryEdit(u, t, { category: catSel.value, subcategory: subSel.value }, scopeRow.checked ? 'row' : 'merchant', learnKeyFor);
      }
      if (t.kind === 'expense' && fixedChk.checked !== isFixed) {
        const fo = { ...(u.fixedOverrides ?? {}) };
        if (fixedChk.checked) {
          if (autoFixed) delete fo[fKey];
          else fo[fKey] = 'include';
        } else if (autoFixed) fo[fKey] = 'exclude';
        else delete fo[fKey];
        u = { ...u, fixedOverrides: fo };
      }
      if (oneOffChk.checked !== !!t.oneOff) u = withOneOff(u, t.id, oneOffChk.checked ? 'yes' : 'no');
      const memos = { ...u.memos };
      if (memo.value.trim()) memos[t.id] = memo.value.trim();
      else delete memos[t.id];
      close();
      await ctx.saveUser({ ...u, memos });
    };
    return h(
      'form',
      { onsubmit: (/** @type {Event} */ e) => { e.preventDefault(); return save(); } },
      h(
        'dl',
        { class: 'detail' },
        h('dt', null, '日時'), h('dd', null, `${t.date} ${t.time ?? ''}`),
        h('dt', null, '金額'), h('dd', null, money(t.amount)),
        h('dt', null, '種別'), h('dd', null, KIND_LABEL[t.kind], t.origType && t.source === 'paypay' ? `（${t.origType}）` : ''),
        h('dt', null, '口座'), h('dd', null, t.account),
        h('dt', null, '取得元'), h('dd', null, SOURCE_LABEL[t.source]),
        t.payment ? [h('dt', null, '支払い'), h('dd', null, paymentText(t.payment) || '—')] : null,
        t.note ? [h('dt', null, '備考'), h('dd', null, t.note)] : null,
        linked ? [h('dt', null, '対応する明細'), h('dd', null, `${linked.date} ${linked.description} ${formatSignedYen(linked.amount)}`)] : null,
      ),
      editable
        ? h(
            'fieldset',
            null,
            h('legend', null, 'カテゴリ'),
            h('div', { class: 'row2' }, catSel, subSel),
            h('label', { class: 'radio' }, scopeAll, `同じ取引先（${chainName(t.merchant)}）のすべての明細に適用して学習`),
            h('label', { class: 'radio' }, scopeRow, 'この明細だけ変更'),
          )
        : h('p', { class: 'hint' }, t.auto?.active ? '収支から自動で外しています。集計に戻すには「メニュー」→「集計から外した明細」を開いてください。' : '振替・ポイント調整は収支に含めないため、カテゴリはありません。'),
      t.kind === 'expense'
        ? h(
            'label',
            { class: 'radio' },
            fixedChk,
            '固定費に含める（同じ取引先・同じ口座の支出）',
          )
        : null,
      editable ? h('label', { class: 'radio' }, oneOffChk, '一度きりの入出金（「一度きりを除く収支」に含めない）') : null,
      // 書きかけの変更を失わないよう、保存してから登録の画面を開く
      t.kind === 'expense' && expenseOf(t) > 0
        ? h('button', { type: 'button', class: 'sub-add', onclick: async () => { await save(); if (sub) subSheet(ctx, sub[0], sub[1]); else subSheet(ctx, undefined, subFrom(t, ctx.state.ledger.transactions)); } }, sub ? `サブスクに登録済み（${sub[1].name}）` : 'サブスクに追加')
        : null,
      h('label', null, 'メモ', memo),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, '閉じる'), h('button', { type: 'submit', class: 'primary' }, '保存')),
    );
  });
}

// ======================= 一度きりの入出金 =======================
/** @param {Ctx['state']['user']} u @param {string} id @param {'yes'|'no'|null} mark */
function withOneOff(u, id, mark) {
  const oneOffs = { ...(u.oneOffs ?? {}) };
  if (mark) oneOffs[id] = mark;
  else delete oneOffs[id];
  return { ...u, oneOffs };
}

/** 大口で毎年は出てこない入出金に印を付け、年間の収支を「そのまま」と「一度きりを除く」で見る。 @param {Ctx} ctx */
function oneoff(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const cash = (ctx.state.settings.basis ?? 'use') === 'cash';
  const txs = cash ? cashBasis(ctx.state.ledger.transactions) : ctx.state.ledger.transactions;
  const sums = summarizeBy(txs, 'year');
  const years = [...sums.keys()].reverse();
  const y = ctx.route().params.get('y') ?? '';
  const year = years.includes(y) ? y : years[0];
  const R = periodRange('year', year);
  const inYear = (/** @type {Tx} */ t) => t.date >= R.from && t.date <= R.to;
  // ふりかえりと同じく、明細がそろっている月までで数える
  const Y = LB.yearNet(ctx.state.ledger, txs, year);
  const oo = oneOffTotals(txs, { from: R.from, to: Y.months < 12 ? `${year}-${String(Y.months).padStart(2, '0')}-31` : R.to });
  const rest = Y.months < 12 ? (sums.get(year)?.net ?? 0) - oneOffTotals(txs, R).net - Y.net : 0;
  const marked = txs.filter((t) => t.oneOff && inYear(t));
  const cands = oneOffCandidates(txs, ctx.state.user.oneOffs ?? {}).filter(inYear);
  const mark = (/** @type {Tx} */ t, /** @type {'yes'|'no'|null} */ m) => ctx.saveUser(withOneOff(ctx.state.user, t.id, m));
  const row = (/** @type {Tx} */ t, /** @type {Node[]} */ actions) =>
    h('li', null, h('div', { class: 'review-head' }, h('span', null, `${t.date.slice(5).replace('-', '/')} ${t.description}`), money(t.amount)), h('div', { class: 'hint' }, `${t.category}／${t.subcategory}・${t.account}`), h('div', { class: 'actions left' }, actions));
  return h(
    'div',
    { class: 'stack' },
    card(
      `年間の収支${Y.months < 12 ? `（${Y.months}月まで）` : ''}`,
      h('label', null, '年', h('select', { onchange: (/** @type {Event} */ e) => ctx.go('oneoff', { y: /** @type {HTMLSelectElement} */ (e.target).value }) }, years.map((k) => h('option', { value: k, selected: k === year }, `${k}年`)))),
      h(
        'dl',
        { class: 'summary oneoff-sum' },
        h('dt', null, 'そのままの収支'), h('dd', null, money(Y.raw)),
        h('dt', null, '一度きりの収入'), h('dd', null, h('span', { class: 'money' }, formatYen(oo.income))),
        h('dt', null, '一度きりの支出'), h('dd', null, h('span', { class: 'money' }, formatYen(oo.expense))),
        h('dt', { class: 'total' }, '一度きりを除く収支'), h('dd', { class: 'total' }, money(Y.net)),
      ),
      rest ? h('p', { class: 'hint' }, `まだ途中の${Y.months + 1}月以降（${formatSignedYen(rest)}）は含めていません。`) : null,
      h('p', { class: 'hint' }, '候補以外の明細も、入出金から開いて「一度きり」にできます。'),
    ),
    card(
      `候補（${cands.length}件）`,
      h('p', { class: 'hint' }, `${formatYen(ONE_OFF_MIN)}以上で、同じ相手の同じくらいの金額がほかの月にないものです。選ぶまで収支は変わりません。`),
      cands.length
        ? h('ul', { class: 'review-list' }, cands.map((t) => row(t, [h('button', { onclick: () => mark(t, 'yes') }, '一度きり'), h('button', { onclick: () => mark(t, 'no') }, 'ふだんの収支')])))
        : h('p', null, 'この年の候補はありません。'),
    ),
    marked.length ? card(`一度きりにした明細（${marked.length}件）`, h('ul', { class: 'review-list' }, marked.map((t) => row(t, [h('button', { onclick: () => mark(t, null) }, '印を外す')])))) : null,
  );
}

// ======================= 集計から外した明細 =======================
/** 自動で収支から外した明細（口座間の移動・カードへの支払い）を見て、1件ずつ集計に戻す。 @param {Ctx} ctx */
function excluded(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const L = ctx.state.ledger;
  // 対は出金側の1行にまとめる
  const all = L.transactions.filter((t) => t.auto && (t.auto.type !== 'self' || t.amount < 0));
  const years = [...new Set(all.map((t) => t.date.slice(0, 4)))].sort().reverse();
  const y = ctx.route().params.get('y') ?? '';
  const year = years.includes(y) ? y : years[0];
  const rows = all.filter((t) => t.date.startsWith(year));
  const set = (/** @type {Tx} */ t, /** @type {boolean} */ keep) => {
    const kindOverrides = { ...ctx.state.user.kindOverrides };
    for (const id of [t.id, t.auto?.withId]) {
      if (!id) continue;
      if (keep) kindOverrides[id] = 'expense';
      else if (t.auto?.type === 'amazon' && !t.auto.itemIds?.length) kindOverrides[id] = 'transfer'; // 本人が外すと決めたもの
      else delete kindOverrides[id];
    }
    return ctx.saveUser({ ...ctx.state.user, kindOverrides });
  };
  const list = (/** @type {Tx[]} */ ts) =>
    h('ul', { class: 'review-list' }, ts.map((t) => {
      const i = t.auto?.withId ? L.byId.get(t.auto.withId) : null;
      const goods = (t.auto?.itemIds ?? []).map((id) => L.byId.get(id)).filter((x) => x && x.amount < 0);
      const from = t.auto?.type === 'amazon' ? (goods[0] ? `商品：${itemName(goods[0])}${goods.length > 1 ? ` ほか${goods.length - 1}点` : ''}` : '自分で外した請求') : `${t.account}から支払い`;
      return h(
        'li',
        null,
        h('div', { class: 'review-head' }, h('span', null, `${t.date.slice(5).replace('-', '/')} ${t.description}`), h('span', { class: 'money' }, formatYen(-t.amount))),
        h('div', { class: 'hint' }, i ? `${t.account} → ${i.account}（${i.date.slice(5).replace('-', '/')} ${i.description}）` : from),
        h('div', { class: 'actions left' }, h('button', { onclick: () => set(t, !!t.auto?.active) }, t.auto?.active ? '集計に戻す' : 'もう一度外す')),
      );
    }));
  const sum = (/** @type {Tx[]} */ ts) => formatYen(ts.reduce((s, t) => s - t.amount, 0));
  const self = rows.filter((t) => t.auto?.active && t.auto.type === 'self');
  const cards = rows.filter((t) => t.auto?.active && t.auto.type === 'card');
  const amazon = rows.filter((t) => t.auto?.active && t.auto.type === 'amazon');
  const back = rows.filter((t) => !t.auto?.active);
  return h(
    'div',
    { class: 'stack' },
    card(
      '集計から外した明細',
      h('p', null, '使ったお金ではないため、収入と支出に数えていない明細です。違うものがあれば集計に戻せます。'),
      years.length ? h('label', null, '年', h('select', { onchange: (/** @type {Event} */ e) => ctx.go('excluded', { y: /** @type {HTMLSelectElement} */ (e.target).value }) }, years.map((k) => h('option', { value: k, selected: k === year }, `${k}年`)))) : h('p', null, '外した明細はありません。'),
    ),
    self.length ? card(`口座間の移動（${self.length}件・${sum(self)}）`, h('p', { class: 'hint' }, `収入と支出の両方から外しています。金額が同じで日付が${SELF_WINDOW_DAYS}日以内、同じ名前が両方の明細に出るものです。`), list(self)) : null,
    cards.length ? card(`カードへの支払い（${cards.length}件・${sum(cards)}）`, h('p', { class: 'hint' }, '買い物はカードの明細で数えているため、二重にならないよう支出から外しています。'), list(cards)) : null,
    amazon.length ? card(`Amazonの請求（${amazon.length}件・${sum(amazon)}）`, h('p', { class: 'hint' }, '買い物は商品ごとの明細で数えています。'), list(amazon)) : null,
    back.length ? card(`集計に戻した明細（${back.length}件）`, list(back)) : null,
  );
}

// ======================= 家計簿 =======================
/** 家計簿画面の 支出/収入 @type {'expense'|'income'} */
let lastMode = 'expense';
/** 開いているカテゴリ（期間を移っても保つ） @type {Set<string>} */
const openCats = new Set();
/** 一覧の並び順 @type {'amount'|'change'} */
let catSort = 'amount';

/**
 * 期間を切り替えたとき、見ていたカテゴリを同じ画面位置に保つための記録。
 * center = 指を置いていたカテゴリを画面の中央に出す
 * @type {{key: string, top: number, parentTop: number|null, center?: boolean} | null}
 */
let keepCat = null;
/** 次の描画で先頭に戻すか（スワイプ以外で期間を移ったとき） */
let toTopNext = false;

/**
 * スワイプで指を置いていたカテゴリ行を覚える（切り替え後に画面中央へ出す）。行でなければ従来どおり。
 * @param {Element} touched
 */
function rememberTouchedCategory(touched) {
  const row = /** @type {HTMLElement|null} */ (touched.closest('.cat-row[data-cat]'));
  if (!row) {
    rememberVisibleCategory();
    return;
  }
  const r = row.getBoundingClientRect();
  keepCat = { key: /** @type {string} */ (row.dataset.cat), top: r.top, parentTop: null, center: true };
}

/** いま画面上部に見えているカテゴリ行を覚える。 */
function rememberVisibleCategory() {
  keepCat = null;
  const bar = document.querySelector('.period.sticky');
  const limit = bar ? bar.getBoundingClientRect().bottom : 0;
  // 一覧を読んでいるとき（一覧の見出しが期間バーの下に隠れたとき）だけ合わせる。上のほうを見ているときは位置を動かさない
  const head = document.querySelector('.cat-head');
  if (!head || head.getBoundingClientRect().bottom > limit) return;
  for (const el of document.querySelectorAll('.cat-row[data-cat]')) {
    const r = el.getBoundingClientRect();
    if (r.bottom > limit + 4) {
      if (r.top >= window.innerHeight) return;
      const key = /** @type {string} */ (/** @type {HTMLElement} */ (el).dataset.cat);
      const parent = document.querySelector(`.cat-row[data-cat="${CSS.escape(key.split('::')[0])}"]`);
      keepCat = { key, top: r.top, parentTop: parent ? parent.getBoundingClientRect().top : null };
      return;
    }
  }
}

/**
 * 描画直後（画面に出る前）に、覚えたカテゴリ行（なければその大分類）を同じ位置へスクロールする。
 * 一度ずれた位置が見えてから直すと画面が震えて見えるため、app.js の描画処理から同期で呼ぶ。
 */
export function afterRender() {
  const pills = /** @type {HTMLElement|null} */ (document.querySelector('.pills'));
  if (pills) {
    pills.scrollLeft = pillsX[pills.classList.contains('store-pills') ? 'stores' : 'season'];
    // 選んだ費目が隠れていれば見えるところまで動かす
    const on = /** @type {HTMLElement|null} */ (pills.querySelector('.on'));
    if (on) {
      const a = pills.getBoundingClientRect();
      const b = on.getBoundingClientRect();
      if (b.left < a.left + 18) pills.scrollLeft += b.left - a.left - 18;
      else if (b.right > a.right - 18) pills.scrollLeft += b.right - a.right + 18;
    }
  }
  if (toTopNext) {
    toTopNext = false;
    keepCat = null;
    window.scrollTo(0, 0);
    return;
  }
  const k = keepCat;
  keepCat = null;
  if (!k) return;
  {
    const rows = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.cat-row[data-cat]')]);
    const parent = k.key.split('::')[0];
    const same = rows.find((x) => x.dataset.cat === k.key);
    const up = rows.find((x) => x.dataset.cat === parent);
    // 同じ中分類がなければ、その大分類を元の大分類の位置へ
    const el = same ?? up;
    if (!el) return;
    let y;
    if (k.center) {
      // 期間バーの下端とタブバーの上端のあいだの中央に、行の中心を合わせる
      const barBottom = document.querySelector('.period.sticky')?.getBoundingClientRect().bottom ?? 0;
      const tabTop = document.querySelector('.tabbar')?.getBoundingClientRect().top ?? window.innerHeight;
      const r = el.getBoundingClientRect();
      y = Math.max(0, window.scrollY + r.top + r.height / 2 - (barBottom + tabTop) / 2);
    } else {
      y = window.scrollY + el.getBoundingClientRect().top - (same ? k.top : k.parentTop ?? k.top);
    }
    // 下端近くのカテゴリでも同じ位置に置けるよう、足りない分だけ下に余白を足す
    const lack = y - (document.documentElement.scrollHeight - window.innerHeight);
    const root = /** @type {HTMLElement|null} */ (el.closest('.stack'));
    if (lack > 0 && root) root.style.paddingBottom = `${Math.ceil(lack)}px`;
    window.scrollTo(0, y);
    // スマホでは指を離した直後のスクロールの惰性などで位置が流されることがあるため、少しのあいだ位置を保つ
    const until = performance.now() + 350;
    let touched = false; // 利用者が触ったら、その操作を優先する
    window.addEventListener('touchstart', () => (touched = true), { once: true, passive: true });
    const hold = () => {
      if (!el.isConnected || touched) return;
      if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
      if (performance.now() < until) requestAnimationFrame(hold);
    };
    requestAnimationFrame(hold);
  }
}

/** @param {Ctx} ctx */
function analysis(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const P = currentPeriod(ctx);
  const { params } = ctx.route();
  const pm = params.get('mode');
  if (pm === 'expense' || pm === 'income') lastMode = pm;
  const cash = (ctx.state.settings.basis ?? 'use') === 'cash';
  const mode = lastMode;
  const txs = cash ? cashBasis(ctx.state.ledger.transactions) : ctx.state.ledger.transactions;
  if (!txs.length) return h('div', { class: 'stack' }, spendTabs(ctx, 'spend'), noTx(cash));
  const sums = summarizeBy(txs, P.scale);
  const cur = sums.get(P.key);
  // 推移グラフ：月は直近13か月、年・全期間は年ごと
  const trendScale = P.scale === 'month' ? 'month' : 'year';
  const trendSums = trendScale === P.scale ? sums : summarizeBy(txs, trendScale);
  const tAll = periodKeys(trendScale, periodKeyOf(trendScale, txs[txs.length - 1]?.date ?? P.from), periodKeyOf(trendScale, txs[0]?.date ?? P.to));
  const endKey = P.scale === 'all' ? tAll[tAll.length - 1] : P.key;
  const end = tAll.indexOf(endKey);
  const recent = tAll.slice(Math.max(0, end - (trendScale === 'month' ? 12 : 100)), end + 1);
  const cats = categoryBreakdown(txs, P, mode);
  const total = cats.reduce((s, c) => s + c.value, 0);
  // 前の月（年なら前の年）との比較
  const cmp = P.scale === 'month' || P.scale === 'year' ? LB.comparePeriod(ctx.state.ledger, txs, P.scale, P.key, mode) : null;
  const canCompare = !!cmp && !cmp.reason;
  /** 増減額。支出が増えた・収入が減ったときは注意の色。 @param {string} key */
  const diffOf = (key) => {
    if (!cmp || cmp.reason) return null;
    const d = cmp.diffs.get(key);
    if (d == null) return h('span', { class: 'cat-diff' }, '—');
    if (Math.abs(d) < 100) return h('span', { class: 'cat-diff' }, '同じ');
    return h('span', { class: `cat-diff ${d > 0 === (mode === 'expense') ? 'up' : 'down'}` }, `${d > 0 ? '▲' : '▼'} ${formatYen(Math.abs(d))}`);
  };
  const byChange = canCompare && catSort === 'change';
  /** 2か月に1回の支払いで、この月は払っていない中分類（差の表示だけに出す） @param {{name: string, subs: {name: string}[]}} c */
  const unpaid = (c) => (byChange ? [...cmp.cycles].filter(([k, x]) => !x.paid && k.startsWith(`${c.name}::`)).map(([k]) => k.slice(c.name.length + 2)).filter((n) => !c.subs.some((x) => x.name === n)) : []);
  // 差の表示では、前の期間だけあった分類（今は0円）も減った側に出す
  const gone = byChange ? [...cmp.diffs].filter(([k, d]) => !k.includes('::') && (d ?? 0) < 0 && !cats.some((c) => c.name === k)).map(([name]) => ({ name, value: 0, subs: /** @type {{name: string, value: number}[]} */ ([]) })) : [];
  const rows = byChange ? [...cats, ...gone].sort((a, b) => (cmp.diffs.get(b.name) ?? -Infinity) - (cmp.diffs.get(a.name) ?? -Infinity)) : cats;
  const topValue = Math.max(1, ...cats.map((c) => c.value));
  // 目標（月予算）：月はそのまま、年は12倍。全期間と収入では出さない
  const factor = P.scale === 'month' ? 1 : P.scale === 'year' ? 12 : 0;
  const budgets = ctx.state.budgets;
  const target = (/** @type {string} */ key) => (mode === 'expense' && factor && budgets[key] > 0 ? budgets[key] * factor : 0);
  /** 棒（長さ＝金額。目標を超えた分だけ赤）と、超えた額。 @param {number} value @param {number} goal @param {number} [inner]  中の費目で超えた額の合計（自分の目標がないとき） */
  const amountBar = (value, goal, inner = 0) => {
    const over = goal ? Math.max(0, value - goal) : Math.min(value, inner);
    return [
      h('span', { class: 'cat-bar' }, h('i', { style: { width: `${(Math.max(0, value - over) / topValue) * 100}%` } }), over ? h('i', { class: 'over', style: { width: `${(over / topValue) * 100}%` } }) : null),
      goal ? h('span', { class: 'visually-hidden' }, `目標 ${formatYen(goal)}`) : null,
      over ? h('span', { class: 'cat-over' }, `${formatYen(over)} 超過`) : inner ? h('span', { class: 'cat-over' }, '内訳に超過あり') : null,
    ];
  };
  /** 中の費目で目標を超えた額の合計。閉じていても超過がわかるようにする。 @param {(typeof cats)[number]} c */
  const innerOver = (c) => c.subs.reduce((a, x) => { const g = target(budgetKey(c.name, x.name)); return a + (g ? Math.max(0, x.value - g) : 0); }, 0);
  /** @type {Record<string, string>} */
  const range = cash ? { from: P.from, to: P.to, source: 'mf' } : { from: P.from, to: P.to };
  const nav = (/** @type {Record<string, string>} */ q) => ctx.go('spend', { scale: P.scale, p: P.key, ...q });
  const seg = (/** @type {string} */ label, /** @type {[string, string, boolean, () => void][]} */ opts, cls = '') =>
    h('div', { class: `seg ${cls}`, role: 'group', 'aria-label': label }, opts.map(([, text, on, fn]) => h('button', { class: on ? 'on' : null, 'aria-pressed': String(on), onclick: fn }, text)));
  const kind = mode === 'expense' ? 'expense' : 'income';

  /** カテゴリの明細を下からのシートで見せる。 @param {string} category @param {string} [sub] @param {HTMLElement} [row] */
  const openCategory = (category, sub, row) => {
    const list = txs.filter(
      (t) => t.date >= P.from && t.date <= P.to && t.category === category && (!sub || (t.subcategory || '未分類') === sub) && (mode === 'expense' ? expenseOf(t) : incomeOf(t)) !== 0,
    );
    const sum = list.reduce((a, t) => a + (mode === 'expense' ? expenseOf(t) : incomeOf(t)), 0);
    document.querySelectorAll('.cat-row.selected').forEach((e) => e.classList.remove('selected'));
    row?.classList.add('selected');
    sheet(`${P.label}・${sub ? `${category}／${sub}` : category}`, (close) => [
      h('p', { class: 'sheet-sum' }, `${list.length}件 `, h('strong', { class: 'money' }, formatYen(sum))),
      txGroups(ctx, list.slice(0, 200)),
      list.length > 200 ? h('p', { class: 'hint' }, `ほか${list.length - 200}件`) : null,
      h(
        'div',
        { class: 'actions sheet-actions' },
        category === '未分類' ? h('a', { class: 'button', href: '#/uncat', onclick: () => close() }, 'まとめて分類') : null,
        h('a', { class: 'button primary', href: `#/tx?${new URLSearchParams({ ...range, category, ...(sub ? { subcategory: sub } : {}), kind })}`, onclick: () => close() }, '入出金ですべて見る'),
      ),
    ]);
    // 閉じたら選択の寸法線を少し残してから消す
    document.querySelector('dialog.sheet')?.addEventListener('close', () => window.setTimeout(() => row?.classList.remove('selected'), 500));
  };
  const catLink = (/** @type {string} */ category, /** @type {string|undefined} */ sub) => ({
    href: `#/tx?${new URLSearchParams({ ...range, category, ...(sub ? { subcategory: sub } : {}), kind })}`,
    onclick: (/** @type {MouseEvent} */ e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      openCategory(category, sub, /** @type {HTMLElement} */ (e.currentTarget));
    },
  });
  // 一度きりを除く収支（印を付けた明細が期間内にあるときだけ）
  const oo = oneOffTotals(txs, P);
  const ooNet = (cur?.net ?? 0) - oo.net;
  const oneOffLine = oo.count
    ? h('a', { class: 'fixed-line oneoff-line', href: `#/oneoff${P.scale === 'all' ? '' : `?y=${P.key.slice(0, 4)}`}` }, h('span', null, '一度きりを除く収支'), h('span', { class: `money ${ooNet < 0 ? 'neg' : 'pos'}` }, formatSignedYen(ooNet)))
    : null;
  // うち固定費（全期間では出さない）
  let fixedLine = null;
  if (P.scale !== 'all' && (cur?.expense ?? 0) > 0) {
    const plan = fixedCostPlan(ctx.state.ledger.transactions, ctx.state.user.fixedOverrides ?? {});
    const fm = fixedMonthly(txs.filter((t) => t.date >= P.from && t.date <= P.to), plan.items);
    const f = [...fm.values()].reduce((a, m) => a + m.total, 0);
    fixedLine = h('a', { class: 'fixed-line oneoff-line', href: '#/fixed' }, h('span', null, 'うち固定費'), h('span', { class: 'money' }, formatYen(f)));
  }
  const sumIncome = h('span', { class: 'money' });
  const sumExpense = h('span', { class: 'money' });
  const sumNet = h('span', { class: `money ${(cur?.net ?? 0) < 0 ? 'neg' : ''}` });
  countUp(sumIncome, 'income', cur?.income ?? 0, formatYen);
  countUp(sumExpense, 'expense', cur?.expense ?? 0, formatYen);
  countUp(sumNet, 'net', cur?.net ?? 0, formatSignedYen);
  // 途中の期間は、どの日までの数字かを添える
  const dataEnd = ctx.state.ledger.coverage.mf?.to ?? txs[0].date;
  const until = P.scale !== 'all' && dataEnd >= P.from && dataEnd < P.to ? `（${Number(dataEnd.slice(5, 7))}/${Number(dataEnd.slice(8))}まで）` : '';
  const title = P.scale === 'month' ? `${Number(P.key.slice(5))}月の収支` : P.scale === 'year' ? `${P.key}年の収支` : '全期間の収支';
  const animateDonut = !enteringBySwipe();
  const listEl = h('ul', { class: 'cat-list' });
  const allBtn = h('button', { class: 'text-btn', onclick: () => { const open = !rows.every((c) => !c.subs.length || openCats.has(c.name)); for (const c of rows) open ? openCats.add(c.name) : openCats.delete(c.name); drawRows(); } });
  /** 一覧を描く（開閉はこの一覧だけ描き直す）。 */
  const drawRows = () => {
    allBtn.textContent = rows.every((c) => !c.subs.length || openCats.has(c.name)) ? 'すべて閉じる' : 'すべて開く';
    listEl.replaceChildren(...rows.map((c) => {
      const g = target(c.name);
      const open = openCats.has(c.name) && c.subs.length > 0;
      return h(
        'li',
        null,
        h(
          'button',
          { class: `cat-row main ${byChange ? 'change' : ''}`, 'data-cat': c.name, 'aria-expanded': String(open), disabled: !c.subs.length, onclick: () => { open ? openCats.delete(c.name) : openCats.add(c.name); drawRows(); /** @type {HTMLElement|null} */ (listEl.querySelector(`[data-cat="${CSS.escape(c.name)}"]`))?.focus({ preventScroll: true }); } },
          h('span', { class: 'cat-name' }, c.name),
          // 並び順に合わせて、金額か増減のどちらかだけを大きく出す
          byChange ? diffOf(c.name) : null,
          h('span', { class: 'money' }, formatYen(c.value)),
          byChange ? null : amountBar(c.value, g, innerOver(c)),
          icon('chevron'),
        ),
        open
          ? h(
              'ul',
              { class: 'sub-list' },
              c.subs.map((s) => {
                const key = budgetKey(c.name, s.name);
                const sg = target(key);
                return h('li', null, h('a', { class: 'cat-row', 'data-cat': key, ...catLink(c.name, s.name) }, h('span', { class: 'cat-name' }, s.name, byChange && cmp.cycles.get(key)?.paid ? h('small', null, `前回${Number(cmp.cycles.get(key)?.month.slice(5))}月`) : null), byChange ? diffOf(key) : [h('span', { class: 'money' }, formatYen(s.value)), ...amountBar(s.value, sg)]));
              }),
              unpaid(c).map((n) => h('li', null, h('div', { class: 'cat-row' }, h('span', { class: 'cat-name' }, n), h('span', { class: 'cat-diff' }, '支払いなし')))),
              h('li', null, h('a', { class: 'cat-all', ...catLink(c.name, undefined) }, `${c.name}の明細をすべて見る`)),
            )
          : null,
      );
    }));
  };
  drawRows();
  const body = h(
    'div',
    { class: 'stack swipe-body' },
    h(
      'section',
      { class: 'card' },
      h('p', { class: 'kicker' }, title, until),
      h('p', { class: 'big-number' }, sumNet),
      h('div', { class: 'two-col' }, h('div', null, h('small', null, '収入'), sumIncome), h('div', null, h('small', null, '支出'), sumExpense)),
      oneOffLine,
      fixedLine,
    ),
    h(
      'section',
      { class: 'card' },
      seg('支出と収入', [
        ['expense', '支出', mode === 'expense', () => nav({ mode: 'expense' })],
        ['income', '収入', mode === 'income', () => nav({ mode: 'income' })],
      ], 'wide'),
      cats.length
        ? [
            h(
              'div',
              { class: animateDonut ? 'donut-anim' : null },
              donut({ title: `${P.label}の${mode === 'expense' ? '支出' : '収入'}`, items: cats.map((c) => ({ ...c, color: categoryColor(c.name) })), legend: false, labels: true, onSelect: (name) => openCategory(name, undefined, /** @type {HTMLElement|undefined} */ (document.querySelector(`.cat-row[data-cat="${CSS.escape(name)}"]`) ?? undefined)) }),
            ),
            h(
              'div',
              { class: 'cat-head' },
              canCompare
                ? h('div', { class: 'seg', role: 'group', 'aria-label': '表示' }, /** @type {['amount'|'change', string][]} */ ([['amount', '金額'], ['change', P.scale === 'month' ? '前月との差' : '前年との差']]).map(([k, text]) => h('button', { class: catSort === k ? 'on' : null, 'aria-pressed': String(catSort === k), onclick: () => { catSort = k; ctx.render(); } }, text)))
                : h('span', null),
              mode === 'expense' ? h('a', { class: 'goal-link', href: '#/budget' }, '目標') : null,
              allBtn,
            ),
            byChange && (P.scale === 'year' || cmp.blind.length) ? h('p', { class: 'hint' }, [P.scale === 'year' ? `${cmp.than}との差` : '', cmp.blind.length ? '— は比較できない費目' : ''].filter(Boolean).join('　')) : null,
            listEl,
          ]
        : h('p', { class: 'hint' }, `${P.label}の${mode === 'expense' ? '支出' : '収入'}はありません。`),
    ),
    card(
      '推移',
      barChart({
        title: '期間ごとの収入と支出',
        width: 360,
        height: 200,
        labels: recent.map((x) => periodShortLabel(trendScale, x)),
        series: [
          { name: '収入', color: 'var(--series-1)', values: recent.map((x) => trendSums.get(x)?.income ?? 0) },
          { name: '支出', color: 'var(--series-2)', values: recent.map((x) => trendSums.get(x)?.expense ?? 0) },
        ],
        onSelect: (i) => {
          toTopNext = true;
          ctx.go('spend', { scale: trendScale, p: recent[i] });
        },
      }),
      tableToggle(
        ['期間', '収入', '支出', '収支'],
        recent.map((x) => [periodLabel(trendScale, x), formatYen(trendSums.get(x)?.income ?? 0), formatYen(trendSums.get(x)?.expense ?? 0), formatSignedYen(trendSums.get(x)?.net ?? 0)]),
      ),
    ),
  );
  const root = h('div', { class: 'stack' }, spendTabs(ctx, 'spend'), periodControl(ctx, 'spend', P), saveNotice(ctx), body);
  const canGo = (/** @type {-1|1} */ dir) => {
    if (P.scale === 'all') return false;
    const k = shiftPeriod(P.scale, P.key, dir);
    return k >= P.first && k <= P.last;
  };
  followSwipe(root, {
    move: body,
    canGo,
    onCommit: (dir, touched) => {
      rememberTouchedCategory(touched);
      setEnter(dir);
      ctx.go('spend', { scale: P.scale, p: shiftPeriod(P.scale, P.key, dir) });
    },
  });
  if (ctx.clientId()) pullToRefresh(root, () => ctx.syncDrive());
  return root;
}

// ======================= 未分類の整理 =======================
/** 対象期間の選択肢（キー・表示・月数。0 = 全期間） */
const UNCAT_RANGES = /** @type {[string, string, number][]} */ ([['1m', '今月', 1], ['3m', '3か月', 3], ['1y', '1年', 12], ['all', '全期間', 0]]);
/** 最後に選んだ対象期間（既定は直近3か月） */
let uncatRange = '3m';
/** よく使う分類（ワンタップで決める） */
const QUICK_CATS = /** @type {[string, string][]} */ ([
  ['食費', '食料品'], ['食費', '外食'], ['食費', 'カフェ'], ['日用品', '日用品'], ['日用品', 'ドラッグストア'],
  ['趣味・娯楽', 'その他趣味・娯楽'], ['衣服・美容', '衣服'], ['交通費', 'その他交通費'], ['その他', '雑費'],
]);

/**
 * 未分類の支出を取引先ごとにまとめ、上から順に1回ずつ分類する。分類は取引先の辞書に学習され、同じ取引先のすべての明細に効く。
 * @param {Ctx} ctx
 */
function uncat(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const { params } = ctx.route();
  const pr = params.get('range');
  if (pr && UNCAT_RANGES.some(([k]) => k === pr)) uncatRange = pr;
  const txs = ctx.state.ledger.transactions;
  // 対象期間：最新の明細の日付から数えて直近◯か月
  const latest = txs[0]?.date ?? localToday();
  const months = UNCAT_RANGES.find(([k]) => k === uncatRange)?.[2] ?? 0;
  const from = months ? `${addMonths(latest.slice(0, 7), -(months - 1))}-01` : '';
  /** @type {Map<string, {name: string, rows: Tx[], total: number, last: string}>} */
  const groups = new Map();
  for (const t of txs) {
    if (t.category !== '未分類' || (t.kind !== 'expense' && t.kind !== 'refund')) continue;
    if (from && t.date < from) continue;
    const key = learnKeyFor(t.merchant);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { name: chainName(t.merchant), rows: [], total: 0, last: t.date }));
    g.rows.push(t);
    g.total += expenseOf(t);
    if (t.date > g.last) g.last = t.date;
  }
  const list = [...groups.values()].sort((a, b) => b.total - a.total);
  const sum = list.reduce((a, g) => a + g.total, 0);
  const cats = ctx.categoryOptions();
  /** 自分の口座への振込などを振替にする（この取引先の未分類の明細すべて）。 @param {{name: string, rows: Tx[]}} g */
  const toTransferAll = async (g) => {
    const kindOverrides = { ...ctx.state.user.kindOverrides };
    for (const t of g.rows) kindOverrides[t.id] = 'transfer';
    await ctx.saveUser({ ...ctx.state.user, kindOverrides });
    toast(`「${g.name}」の${g.rows.length}件を振替にしました（収支に含めません）`);
  };
  /** @param {Tx} t @param {string} category @param {string} sub */
  const apply = async (t, category, sub) => {
    await ctx.saveUser(withCategoryEdit(ctx.state.user, t, { category, subcategory: sub }, 'merchant', learnKeyFor));
    toast(`「${chainName(t.merchant)}」を ${category}／${sub} にしました`);
  };
  return h(
    'div',
    { class: 'stack' },
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'seg wide', role: 'group', 'aria-label': '対象期間' },
        UNCAT_RANGES.map(([k, label]) => h('button', { class: k === uncatRange ? 'on' : null, 'aria-pressed': String(k === uncatRange), onclick: () => ctx.go('uncat', { range: k }) }, label)),
      ),
      h('dl', { class: 'summary' }, h('dt', null, '未分類の取引先'), h('dd', null, `${list.length}件`), h('dt', null, `未分類の支出（${from ? `${from.slice(0, 7).replace('-', '/')}〜` : '全期間'}）`), h('dd', null, h('span', { class: 'money neg' }, formatYen(sum)))),
      h('p', { class: 'hint' }, '選んだ期間の未分類を、金額の大きい取引先から並べています。分類すると、その取引先の期間外の支出やこれから取り込む分にも適用されます。自分の口座への振込などは「振替にする」で収支から外せます。'),
    ),
    list.length
      ? h(
          'ul',
          { class: 'uncat-list' },
          list.map((g) => {
            const t = g.rows[0];
            const catSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': `${g.name}の大項目` }, h('option', { value: '' }, '大項目…'), [...cats.keys()].filter((c) => c !== '未分類' && c !== '収入').map((c) => h('option', { value: c }, c))));
            const subSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': `${g.name}の中項目`, disabled: true }));
            catSel.addEventListener('change', () => {
              const subs = [...(cats.get(catSel.value) ?? [])];
              subSel.replaceChildren(...subs.map((x) => h('option', { value: x }, x)));
              subSel.disabled = !subs.length;
            });
            return h(
              'li',
              { class: 'card uncat-item' },
              h('div', { class: 'uncat-head' }, h('strong', { class: 'uncat-name' }, g.name), h('span', { class: 'money neg' }, formatYen(g.total))),
              h('p', { class: 'hint' }, `${g.rows.length}件・最終 ${g.last}`),
              h(
                'div',
                { class: 'chips' },
                QUICK_CATS.filter(([c, sub]) => cats.get(c)?.has(sub)).map(([c, sub]) =>
                  h('button', { type: 'button', class: 'chip', onclick: () => apply(t, c, sub) }, h('span', { class: 'sw', style: { background: categoryColor(c) } }), sub === c ? c : sub),
                ),
                h('button', { type: 'button', class: 'chip chip-transfer', title: '自分の口座への振込・投資口座への入金など', onclick: () => toTransferAll(g) }, '振替にする'),
              ),
              h(
                'div',
                { class: 'row2 uncat-pick' },
                catSel,
                subSel,
                h('button', { type: 'button', class: 'primary', onclick: () => (catSel.value && subSel.value ? apply(t, catSel.value, subSel.value) : toast('大項目と中項目を選んでください', 'error')) }, '決定'),
              ),
              h('details', { class: 'table-toggle' }, h('summary', null, '明細を見る'), txGroups(ctx, g.rows.slice(0, 50))),
            );
          }),
        )
      : card('未分類はありません', h('p', { class: 'hint' }, from ? 'この期間の支出はすべて分類されています。期間を広げると、さらに前の未分類を整理できます。' : 'すべての支出が分類されています。')),
  );
}

// ======================= カレンダー =======================
/** @param {Ctx} ctx */
function calendar(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const { params } = ctx.route();
  const keys = dataMonths(ctx);
  const m = params.get('month') && keys.includes(/** @type {string} */ (params.get('month'))) ? /** @type {string} */ (params.get('month')) : latestMonth(ctx);
  const d = daily(ctx.state.ledger.transactions, m);
  const [y, mo] = m.split('-').map(Number);
  const first = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(h('div', { class: 'cal-cell blank', 'aria-hidden': 'true' }));
  for (let day = 1; day <= days; day++) {
    const date = `${m}-${String(day).padStart(2, '0')}`;
    const v = d.get(date);
    const wd = (first + day - 1) % 7;
    cells.push(
      h(
        'button',
        { class: `cal-cell ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''} ${v ? 'has' : ''}`, onclick: () => ctx.go('tx', { from: date, to: date }), 'aria-label': `${mo}月${day}日 ${v ? `収入${v.income}円 支出${v.expense}円` : '取引なし'}` },
        h('span', { class: 'cal-day' }, String(day)),
        v?.income ? h('span', { class: 'money pos small' }, `+${v.income.toLocaleString('ja-JP')}`) : null,
        v?.expense ? h('span', { class: 'money neg small' }, `-${v.expense.toLocaleString('ja-JP')}`) : null,
      ),
    );
  }
  const sum = [...d.values()].reduce((a, b) => ({ income: a.income + b.income, expense: a.expense + b.expense }), { income: 0, expense: 0 });
  // カレンダーの上のスワイプは前後の月、その外は明細・お店への切り替え
  const cal = card(
    `${monthLabel(m)}`,
    h('div', { class: 'filter-summary' }, h('span', null, '収入 ', money(sum.income)), h('span', null, '支出 ', money(-sum.expense)), h('span', null, '収支 ', money(sum.income - sum.expense))),
    h('div', { class: 'cal-head' }, ['日', '月', '火', '水', '木', '金', '土'].map((w) => h('div', null, w))),
    h('div', { class: 'cal-grid' }, cells),
  );
  followSwipe(cal, {
    move: cal,
    inner: true,
    canGo: (dir) => !!keys[keys.indexOf(m) + dir],
    onCommit: (dir) => {
      setEnter(dir);
      ctx.go('calendar', { month: keys[keys.indexOf(m) + dir] });
    },
  });
  return txPages(ctx, 1, [
    h('div', { class: 'toolbar' }, monthPicker(m, keys, (x) => ctx.go('calendar', { month: x }))),
    cal,
  ]);
}

// ======================= お店 =======================
/** お店ランキングの選択（画面を移っても保つ） @type {{source: ''|'paypay'|'mf', by: 'total'|'count', genre: string, bills: boolean, limit: number}} */
const storeView = { source: '', by: 'total', genre: '', bills: false, limit: 20 };

/** お店ごとの使った額・行った回数。 @param {Ctx} ctx */
function stores(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const V = storeView;
  const P = currentPeriod(ctx, storePeriod);
  const txs = ctx.state.ledger.transactions;
  const index = storeIndex(txs, ctx.state.user.storeAliases ?? {});
  const base = storeTx(txs, { from: P.from, to: P.to, source: V.source, bills: V.bills, fixedOverrides: ctx.state.user.fixedOverrides });
  /** @type {Map<string, number>} */
  const genres = new Map();
  for (const t of base) genres.set(storeGenre(t), (genres.get(storeGenre(t)) ?? 0) + expenseOf(t));
  const top = [...genres].filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k]) => k);
  // 期間を変えて選んだ種類がなくなったときも、選択は残して見せる
  if (V.genre && !top.includes(V.genre)) top.push(V.genre);
  const list = V.genre ? base.filter((t) => storeGenre(t) === V.genre) : base;
  const rank = storeRanking(list, index, V.by);
  const max = Math.max(1, ...rank.map((x) => x[V.by]));
  const set = (/** @type {Partial<typeof storeView>} */ patch) => {
    Object.assign(V, { limit: 20 }, patch);
    ctx.render();
  };
  const seg = (/** @type {string} */ label, /** @type {[string, boolean, () => void][]} */ opts, cls = '') =>
    h('div', { class: `seg ${cls}`, role: 'group', 'aria-label': label }, opts.map(([text, on, fn]) => h('button', { class: on ? 'on' : null, 'aria-pressed': String(on), onclick: fn }, text)));
  const lump = V.source !== 'mf' && [...LB.lumpMonths(txs)].some((m) => m >= P.from.slice(0, 7) && m <= P.to.slice(0, 7));
  return txPages(
    ctx,
    2,
    [
      h(
        'section',
        { class: 'card' },
        seg('支払い方法', [['すべて', V.source === '', () => set({ source: '' })], ['PayPay', V.source === 'paypay', () => set({ source: 'paypay' })], ['カード・銀行', V.source === 'mf', () => set({ source: 'mf' })]], 'wide'),
        h('div', { class: 'pills store-pills', role: 'group', 'aria-label': '種類', onscroll: (/** @type {Event} */ e) => { pillsX.stores = /** @type {HTMLElement} */ (e.currentTarget).scrollLeft; } }, ['', ...top].map((g) => h('button', { class: g === V.genre ? 'on' : null, 'aria-pressed': String(g === V.genre), onclick: () => set({ genre: g }) }, g || 'すべて'))),
        h(
          'div',
          { class: 'cat-head' },
          seg('並び順', [['金額', V.by === 'total', () => set({ by: 'total' })], ['回数', V.by === 'count', () => set({ by: 'count' })]]),
          h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: V.bills, onchange: () => set({ bills: !V.bills }) }), '固定費も含める'),
        ),
        rank.length
          ? h(
              'ol',
              { class: 'store-list' },
              rank.slice(0, V.limit).map((x, i) =>
                h(
                  'li',
                  null,
                  h(
                    'button',
                    { class: 'store-row', onclick: () => storeSheet(ctx, index, x, P) },
                    h('span', { class: `store-no ${i < 3 ? 'top' : ''}` }, String(i + 1)),
                    h('span', { class: 'store-name' }, h('span', null, x.name), x.rows.some((t) => t.category === '未分類') ? h('small', { class: 'store-tag' }, '未分類') : null),
                    h('span', { class: 'store-value' }, V.by === 'total' ? [formatYen(x.total), h('small', null, `（${x.count}回）`)] : `${x.count}回`),
                    h('span', { class: 'cat-bar' }, h('i', { style: { width: `${(x[V.by] / max) * 100}%` } })),
                  ),
                ),
              ),
            )
          : h('p', { class: 'hint' }, 'この期間のお店はありません。'),
        rank.length > V.limit ? h('button', { class: 'more-btn', onclick: () => { V.limit += 30; ctx.render(); } }, `さらに表示（残り ${rank.length - V.limit}件）`) : null,
        lump ? h('p', { class: 'hint' }, 'PayPayの明細がない月を含むため、一部のお店が出ていません。') : null,
      ),
      ...(V.source === 'paypay' ? paypayCards(ctx, P) : []),
    ],
    periodControl(ctx, 'stores', P),
  );
}

/** お店の詳細：合計・回数・平均、月ごとの推移、明細、店をまとめる操作。 @param {Ctx} ctx @param {ReturnType<typeof storeIndex>} index @param {import('../core/stores.js').Store} x @param {ReturnType<typeof currentPeriod>} P */
function storeSheet(ctx, index, x, P) {
  const txs = ctx.state.ledger.transactions;
  // 推移は、選んだ期間の終わりまでの12か月（すべての支払い方法）
  const lastMonth = monthOf(P.to < txs[0].date ? P.to : txs[0].date);
  const months = periodKeys('month', addMonths(lastMonth, -11), lastMonth);
  /** @type {Map<string, number>} */
  const per = new Map(months.map((m) => [m, 0]));
  for (const t of txs) {
    const m = monthOf(t.date);
    if (per.has(m) && (t.kind === 'expense' || t.kind === 'refund') && index.keyOf(t) === x.key) per.set(m, (per.get(m) ?? 0) + expenseOf(t));
  }
  const aliases = ctx.state.user.storeAliases ?? {};
  const joined = Object.keys(aliases).filter((k) => index.resolve(k) === x.key);
  const save = async (/** @type {Record<string, string>} */ next, /** @type {string} */ msg) => {
    await ctx.saveUser({ ...ctx.state.user, storeAliases: next });
    toast(msg);
  };
  // 分類は、選んだ期間に限らず、このお店のすべての明細をまとめて変える
  const every = txs.filter((t) => (t.kind === 'expense' || t.kind === 'refund') && index.has(t) && index.keyOf(t) === x.key);
  /** @type {Map<string, number>} */
  const kinds = new Map();
  for (const t of every) { const k = `${t.category}／${t.subcategory}`; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const names = [...kinds].sort((a, b) => b[1] - a[1]).map(([k]) => (k === '未分類／未分類' ? '未分類' : k));
  sheet(x.name, (close) => [
    h('div', { class: 'pair three store-sum' }, h('div', null, h('small', null, '合計'), formatYen(x.total)), h('div', null, h('small', null, '回数'), `${x.count}回`), h('div', null, h('small', null, '1回あたり'), formatYen(Math.round(x.total / x.count)))),
    barChart({ title: `${x.name}の月ごとの支出`, width: 360, height: 160, labels: months.map((m) => `${Number(m.slice(5))}月`), series: [{ name: '支出', color: 'var(--now)', values: months.map((m) => Math.max(0, per.get(m) ?? 0)) }] }),
    // Amazon は商品ごとに分類が違うので、店としてまとめて変えない
    every.some(isAmazonItem) ? null : h('button', { class: 'row-link', onclick: () => storeCategory(ctx, x.name, every, close) }, h('span', null, '分類'), h('span', { class: 'row-value' }, h('span', { class: 'row-text' }, `${names[0]}${names.length > 1 ? ` ほか${names.length - 1}` : ''}`), icon('chevron'))),
    txGroups(ctx, x.rows.slice(0, 100)),
    x.rows.length > 100 ? h('p', { class: 'hint' }, `ほか${x.rows.length - 100}件`) : null,
    h(
      'div',
      { class: 'actions sheet-actions' },
      joined.length ? h('button', { class: 'button', onclick: () => save(Object.fromEntries(Object.entries(aliases).filter(([k]) => !joined.includes(k))), `「${x.name}」のまとめを解除しました`) }, 'まとめを解除') : null,
      h('button', { class: 'button', onclick: () => mergeStore(ctx, index, x, (to) => save({ ...aliases, [x.key]: to }, `「${x.name}」を「${index.nameOf(to)}」にまとめました`)) }, '同じお店にまとめる'),
    ),
  ]);
}

/** お店の分類をまとめて変える。 @param {Ctx} ctx @param {string} name @param {Tx[]} rows  そのお店の全期間の明細 @param {() => void} closeSheet */
async function storeCategory(ctx, name, rows, closeSheet) {
  const cats = ctx.categoryOptions();
  const u = ctx.state.user;
  const learned = rows.some((t) => t.categorySource === 'dict');
  const kept = rows.filter((t) => u.overrides[t.id]).length;
  const cur = rows.find((t) => t.category !== '未分類' && !u.overrides[t.id]);
  /** @type {{category: string, subcategory: string}|null|undefined} */
  const pick = await dialog(`「${name}」の分類`, (close) => {
    const catSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '大項目', required: true }, h('option', { value: '' }, '大項目…'), [...cats.keys()].filter((c) => c !== '未分類' && c !== '収入').map((c) => h('option', { value: c, selected: c === cur?.category }, c))));
    const subSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '中項目' }));
    const fill = () => {
      subSel.replaceChildren(...[...(cats.get(catSel.value) ?? [])].map((x) => h('option', { value: x, selected: x === cur?.subcategory }, x)));
      subSel.disabled = !catSel.value;
    };
    catSel.addEventListener('change', fill);
    fill();
    return h(
      'form',
      { onsubmit: (/** @type {Event} */ e) => { e.preventDefault(); close({ category: catSel.value, subcategory: subSel.value }); } },
      h('div', { class: 'row2' }, catSel, subSel),
      h('p', { class: 'hint' }, `全期間の${rows.length - kept}件と、これからの分に使います。${kept ? `1件ずつ直した${kept}件はそのままです。` : ''}`),
      h('div', { class: 'actions' }, learned ? h('button', { type: 'button', onclick: () => close(null) }, '自動に戻す') : null, h('button', { type: 'button', onclick: () => close() }, 'やめる'), h('button', { type: 'submit', class: 'primary' }, '変える')),
    );
  });
  if (pick === undefined) return;
  closeSheet();
  await ctx.saveUser(withStoreCategory(ctx.state.user, rows, pick));
  toast(pick ? `「${name}」を ${pick.category}／${pick.subcategory} にしました` : `「${name}」の分類を自動に戻しました`);
}

/** まとめ先の店を選ぶ。 @param {Ctx} ctx @param {ReturnType<typeof storeIndex>} index @param {import('../core/stores.js').Store} x @param {(to: string) => void} onPick */
async function mergeStore(ctx, index, x, onPick) {
  const all = storeRanking(ctx.state.ledger.transactions.filter((t) => (t.kind === 'expense' || t.kind === 'refund') && index.has(t)), index, 'count').filter((o) => o.key !== x.key);
  const to = await dialog(`「${x.name}」と同じお店を選ぶ`, (close) => {
    const ul = h('ul', { class: 'pick-list' });
    const draw = (/** @type {string} */ q) => {
      const k = storeKey(normText(q));
      ul.replaceChildren(...all.filter((o) => !q || o.key.includes(k) || o.name.includes(q)).slice(0, 40).map((o) => h('li', null, h('button', { onclick: () => close(o.key) }, h('span', null, o.name), h('small', null, `${o.count}回`)))));
    };
    draw('');
    return h(
      'div',
      { class: 'merge-pick' },
      h('input', { type: 'search', placeholder: '店名で探す', 'aria-label': '店名で探す', oninput: (/** @type {Event} */ e) => draw(/** @type {HTMLInputElement} */ (e.target).value.trim()) }),
      ul,
      h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'やめる')),
    );
  });
  if (to) onPick(to);
}

/** PayPay だけの内容（支払い方法・ポイント・カード照合）。 @param {Ctx} ctx @param {ReturnType<typeof currentPeriod>} P */
function paypayCards(ctx, P) {
  const L = ctx.state.ledger;
  if (!L.coverage.paypayMonths.size) return [card('PayPay', h('p', null, 'PayPay の取引履歴 CSV（paypay-*.csv）を取り込むと、店別・支払い方法別の分析が表示されます。'), h('button', { class: 'primary', onclick: () => ctx.go('data') }, '取り込む'))];
  const a = paypayAnalysis(L.transactions, P);
  const all = paypayAnalysis(L.transactions);
  const pts = pointSummary(L.transactions);
  const trendMonths = [...all.months.keys()];
  const pt = [...pts].filter(([m]) => m >= P.from.slice(0, 7) && m <= P.to.slice(0, 7)).reduce((s, [, v]) => ({ earned: s.earned + v.earned, used: s.used + v.used, expired: s.expired + v.expired, cancelled: s.cancelled + v.cancelled }), { earned: 0, used: 0, expired: 0, cancelled: 0 });
  return [
    card(
      'PayPay 支払い',
      h(
        'div',
        { class: 'tiles' },
        tile('支払い合計', formatYen(a.total), `${a.payments.length}件`),
        tile('クレジット', formatYen(a.methods.credit)),
        tile('残高', formatYen(a.methods.balance)),
        tile('ポイント', formatYen(a.methods.point)),
      ),
      h('p', { class: 'hint' }, '送金は含みません。請求書払いは含みます。'),
    ),
    card(
      '月別の PayPay 利用額（支払い方法別）',
      barChart({
        title: '月別の PayPay 利用額',
        labels: trendMonths.map((x) => `${x.slice(2, 4)}/${x.slice(5)}`),
        series: [
          { name: 'クレジット', color: 'var(--series-1)', values: trendMonths.map((x) => all.months.get(x)?.credit ?? 0) },
          { name: '残高', color: 'var(--series-2)', values: trendMonths.map((x) => all.months.get(x)?.balance ?? 0) },
          { name: 'ポイント', color: 'var(--series-3)', values: trendMonths.map((x) => all.months.get(x)?.point ?? 0) },
        ],
        onSelect: (i) => ctx.go('stores', { scale: 'month', p: trendMonths[i] }),
      }),
      tableToggle(
        ['月', '合計', 'クレジット', '残高', 'ポイント', '件数'],
        trendMonths.map((x) => {
          const v = /** @type {any} */ (all.months.get(x));
          return [monthLabel(x), formatYen(v.total), formatYen(v.credit), formatYen(v.balance), formatYen(v.point), String(v.count)];
        }),
      ),
    ),
    card(
      'ポイント（収支には含めません）',
      h('div', { class: 'tiles' }, tile('獲得', formatYen(pt.earned)), tile('利用（支払いに充当）', formatYen(pt.used)), tile('失効', formatYen(pt.expired)), tile('取消', formatYen(pt.cancelled))),
    ),
    card(
      'PayPayカード引き落としの照合',
      h('p', { class: 'hint' }, '引き落とし額と、利用月（前月）の PayPay CSV のクレジット分（支払い＋チャージ−返金）を比べます。CSV に含まれないカード利用や返金・ポイント充当があるため、差額は異常ではありません。'),
      h(
        'div',
        { class: 'table-scroll' },
        h(
          'table',
          null,
          h('thead', null, h('tr', null, ['引き落とし日', '利用月', '引き落とし額', 'CSV クレジット分', '差額'].map((x) => h('th', null, x)))),
          h(
            'tbody',
            null,
            L.cardRecon.map((r) =>
              h('tr', null, h('td', null, r.debitDate), h('td', null, r.usageMonth.replace('-', '/')), h('td', { class: 'num' }, formatYen(r.debitAmount)), h('td', { class: 'num' }, r.covered ? formatYen(r.expected) : '未取込（利用月に計上）'), h('td', { class: 'num' }, r.covered ? formatSignedYen(r.diff) : '—')),
            ),
          ),
        ),
      ),
    ),
  ];
}

// ======================= 予算 =======================
/** @param {Ctx} ctx */
function budget(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const { params } = ctx.route();
  const keys = dataMonths(ctx);
  const m = params.get('month') && keys.includes(/** @type {string} */ (params.get('month'))) ? /** @type {string} */ (params.get('month')) : latestMonth(ctx);
  const cash = (ctx.state.settings.basis ?? 'use') === 'cash';
  const txs = cash ? cashBasis(ctx.state.ledger.transactions) : ctx.state.ledger.transactions;
  const usage = budgetUsage(txs, periodRange('month', m), ctx.state.budgets);
  const options = ctx.categoryOptions();
  // 目標だけが残っている分類も出す（出さないと、保存したときに目標が消える）
  for (const key of Object.keys(ctx.state.budgets)) {
    const { category, sub } = parseBudgetKey(key);
    if (!options.has(category)) options.set(category, new Set());
    if (sub) options.get(category)?.add(sub);
  }
  const has = (/** @type {string} */ c, /** @type {string} */ x) => ctx.state.budgets[x ? budgetKey(c, x) : c] > 0;
  const cats = [...options.keys()].filter((c) => (c !== '収入' && c !== '未分類') || Object.keys(ctx.state.budgets).some((k) => parseBudgetKey(k).category === c));
  // 過去3か月平均（目標の目安）
  const past = [1, 2, 3].map((i) => categoryBreakdown(txs, periodRange('month', addMonths(m, -i)), 'expense'));
  const avg = (/** @type {string} */ c, /** @type {string} */ sub = '') =>
    Math.round(past.reduce((a, list) => { const x = list.find((y) => y.name === c); return a + ((sub ? x?.subs.find((y) => y.name === sub)?.value : x?.value) ?? 0); }, 0) / 3);
  /** @type {{key: string, el: HTMLInputElement}[]} */
  const inputs = [];
  const input = (/** @type {string} */ key, /** @type {string} */ label, /** @type {number} */ hint) => {
    const el = /** @type {HTMLInputElement} */ (h('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: ctx.state.budgets[key] ? String(ctx.state.budgets[key]) : '', placeholder: `目安 ${hint.toLocaleString('ja-JP')}`, 'aria-label': `${label}の月の目標` }));
    inputs.push({ key, el });
    return el;
  };
  const groups = cats.map((c) => {
    const subs = [...(options.get(c) ?? [])].filter((x) => x && (x !== '未分類' || has(c, x))).sort();
    const set = subs.filter((x) => ctx.state.budgets[budgetKey(c, x)] > 0).length;
    return h(
      'div',
      { class: 'goal-group' },
      h('label', { class: 'goal-main' }, h('span', null, c), input(c, c, avg(c))),
      subs.length
        ? h(
            'details',
            { class: 'goal-subs', open: set > 0 ? true : null },
            h('summary', null, `中分類ごとに設定${set ? `（${set}件設定中）` : ''}`),
            subs.map((x) => h('label', null, h('span', null, x), input(budgetKey(c, x), `${c}・${x}`, avg(c, x)))),
          )
        : null,
    );
  });
  const mains = usage.filter((u) => !u.sub);
  const total = mains.reduce((s, u) => ({ budget: s.budget + u.budget, spent: s.spent + u.spent }), { budget: 0, spent: 0 });
  return h(
    'div',
    { class: 'stack' },
    h('div', { class: 'toolbar' }, monthPicker(m, keys, (x) => ctx.go('budget', { month: x }))),
    usage.length
      ? card(
          `${monthLabel(m)}の目標と実績`,
          mains.length ? h('div', { class: 'budget-total' }, h('span', null, `大分類の合計 ${formatYen(total.spent)} ／ ${formatYen(total.budget)}`), meter(total.budget ? total.spent / total.budget : 0)) : null,
          h(
            'ul',
            { class: 'budget-list' },
            usage.map((u) =>
              h(
                'li',
                { class: u.remaining < 0 ? 'over' : null },
                h('div', { class: 'hbar-head' }, h('a', { href: `#/tx?${new URLSearchParams({ month: m, category: u.category, ...(u.sub ? { subcategory: u.sub } : {}), kind: 'cashflow' })}` }, u.sub ? `${u.category}・${u.sub}` : u.category), h('span', { class: 'num' }, `${formatYen(u.spent)} ／ ${formatYen(u.budget)}`)),
                meter(u.rate),
                h('div', { class: 'hbar-sub' }, u.remaining >= 0 ? `残り ${formatYen(u.remaining)}` : `${formatYen(-u.remaining)} 超過`),
              ),
            ),
          ),
        )
      : null,
    card(
      '月の目標金額',
      h('p', { class: 'hint' }, `大分類・中分類のどちらにも設定できます。収支の一覧で、目標を超えたカテゴリは赤く表示されます（年表示では12か月分で比較）。集計は${cash ? '引き落とし日（マネフォ基準）' : '使った日'}です。`),
      h(
        'form',
        {
          class: 'goal-form',
          onsubmit: async (/** @type {Event} */ e) => {
            e.preventDefault();
            /** @type {Record<string, number>} */
            const b = {};
            for (const { key, el } of inputs) if (Number(el.value) > 0) b[key] = Math.round(Number(el.value));
            await ctx.saveBudgets(b);
            toast('目標を保存しました');
          },
        },
        groups,
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, '保存')),
      ),
    ),
  );
}

// ======================= 黒字の目標 =======================
const GOAL_LEVELS = [0, 100000, 300000];
/** 年間で残す額を選び、どの費目をいくらにするかを決める。保存するまで何も変えない。 @param {Ctx} ctx */
function goalPage(ctx) {
  const L = ctx.state.ledger;
  if (!L.transactions.length) return empty(ctx);
  const u = ctx.state.user;
  const budgets = ctx.state.budgets;
  const txs = (ctx.state.settings.basis ?? 'use') === 'cash' ? cashBasis(L.transactions) : L.transactions;
  const first = goalPlan(L, txs, u, budgets);
  if (!first) return card('黒字の目標', h('p', null, '1年分の明細がそろうと、目標を考えられます。'));
  const hasSaved = first.rows.some((r) => r.saved != null);
  let p = first;
  // 目標を決めたあとで届かなくなったときは、立て直し方を選ぶ
  const kept = savedNet(first);
  const behind = u.surplusGoals?.[first.target] != null && hasSaved && kept < first.goal;
  const lower = Math.floor(kept / 10000) * 10000;
  /** @type {'app'|'saved'|'recover'} */
  let from = u.surplusGoals?.[p.target] != null && hasSaved ? 'saved' : 'app';
  let custom = !GOAL_LEVELS.includes(p.goal);
  /** @type {Map<string, number|null>} */
  let goals = new Map();
  const load = () => { const again = from === 'recover' ? recoverGoals(p.rows, p.need) : []; goals = new Map(p.rows.map((r, i) => [r.key, from === 'app' ? r.plan : from === 'recover' ? again[i] : r.saved])); };
  load();
  const yen = (/** @type {number} */ v) => `${man(v)}万円`;
  const box = h('div', { class: 'stack' });
  const setAmount = (/** @type {number} */ v) => {
    p = /** @type {NonNullable<typeof p>} */ (goalPlan(L, txs, u, budgets, v));
    if (from !== 'saved') load();
    draw();
  };
  const step = (/** @type {(typeof p.rows)[number]} */ r, /** @type {number} */ d) => {
    const v = goals.get(r.key) ?? null;
    const next = v == null ? (d < 0 ? Math.ceil(r.base / 1000 - 1) * 1000 : null) : v + d;
    goals.set(r.key, next == null || next >= Math.max(r.base, v != null && d < 0 ? Infinity : 0) ? null : Math.max(1000, next));
    draw(`${r.key}|${d}`);
  };
  const save = async () => {
    const b = { ...budgets };
    for (const [k, v] of goals) {
      if (v == null) delete b[k];
      else b[k] = v;
    }
    await ctx.saveBudgets(b);
    await ctx.saveUser({ ...ctx.state.user, surplusGoals: { ...(ctx.state.user.surplusGoals ?? {}), [p.target]: p.goal } });
    toast('目標を保存しました');
    ctx.go('', {});
  };
  /** @param {string} [focus] */
  const draw = (focus) => {
    const cut = p.rows.reduce((a, r) => a + cutOf(r, goals.get(r.key) ?? null), 0);
    const net = netWith(p, cut);
    const ok = net >= p.goal;
    const row = (/** @type {(typeof p.rows)[number]} */ r) => {
      const v = goals.get(r.key) ?? null;
      const btn = (/** @type {number} */ d) => h('button', { 'data-step': `${r.key}|${d}`, 'aria-label': `${r.name}の目標を1,000円${d < 0 ? '下げる' : '上げる'}`, disabled: (d > 0 && v == null) || (d < 0 && v != null && v <= 1000) ? true : null, onclick: () => step(r, d) }, d < 0 ? '−' : '＋');
      return h(
        'li',
        null,
        h('span', { class: 'ended-name' }, r.name, h('small', null, `${p.months ? '去年' : '今'} ${yen(r.base)}`)),
        h('span', { class: 'goal-step' }, btn(-1000), h('span', { class: v == null ? 'keep' : 'money' }, v == null ? '今のまま' : yen(v)), btn(1000)),
      );
    };
    // 並びは案で決め、押している間は動かさない
    const main = p.rows.filter((r) => cutOf(r, r.plan) > 0 || r.saved != null);
    const rest = p.rows.filter((r) => !main.includes(r));
    const open = /** @type {HTMLDetailsElement|null} */ (box.querySelector('details'))?.open;
    const pill = (/** @type {string} */ label, /** @type {boolean} */ on, /** @type {() => void} */ f) => h('button', { class: on ? 'on' : null, 'aria-pressed': String(on), onclick: f }, label);
    const amount = /** @type {HTMLInputElement} */ (h('input', { type: 'number', step: 1, value: String(Math.round(p.goal / 10000)), onchange: () => setAmount(Math.round(Number(amount.value) || 0) * 10000) }));
    const choice = (/** @type {string} */ label, /** @type {string} */ note, /** @type {boolean} */ on, /** @type {() => void} */ f) => h('button', { class: on ? 'on' : null, 'aria-pressed': String(on), onclick: f }, label, h('small', null, note));
    box.replaceChildren(
      ...(behind
        ? [h(
            'section',
            { class: 'card' },
            h('p', { class: 'kicker' }, `今の目標では、年間${signedMan(kept)}万円`),
            h('h2', null, 'どう立て直す？'),
            h('div', { class: 'goal-choice', role: 'group', 'aria-label': '立て直し方' },
              choice('取り返す', '毎月の目標を下げる', from === 'recover', () => { from = 'recover'; custom = !GOAL_LEVELS.includes(first.goal); setAmount(first.goal); }),
              choice('残す額を下げる', `${goalLabel(first.goal)} → ${goalLabel(lower)}`, from === 'saved' && p.goal === lower, () => { from = 'saved'; load(); custom = !GOAL_LEVELS.includes(lower); setAmount(lower); })),
          )]
        : []),
      h(
        'section',
        { class: 'card pace' },
        h('h2', null, `${p.target}年にいくら残す？`),
        h('div', { class: 'pills wrap', role: 'group', 'aria-label': '年間で残す額' },
          GOAL_LEVELS.map((x) => pill(x ? `＋${x / 10000}万` : '黒字', !custom && p.goal === x, () => { custom = false; setAmount(x); })),
          pill('自分で', custom, () => { custom = true; draw(); })),
        custom ? h('label', { class: 'goal-amount' }, '残す額（万円）', amount) : null,
        p.need > 0
          ? [
              h('p', { class: 'big-number' }, h('small', null, '月あと'), man(Math.ceil(p.need / 1000) * 1000), h('small', null, '万円')),
              h('div', { class: `pace-bar ${ok ? 'ok' : ''}`, 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.min(1, cut / p.need) * 100}%` } })),
              h('p', { class: 'lead', role: 'status' }, ok ? `下の目標で、年間${signedMan(net)}万円になります。` : `あと月${yen(p.need - cut)}足りません。`),
              !ok && from !== 'saved' ? h('p', { class: 'hint' }, '無理のない範囲の案です。固定費の見直しか、残す額を下げることも考えてください。') : null,
            ]
          : h('p', { class: 'lead' }, `${p.months ? '去年' : p.baseLabel}と同じ使い方で届きます。`),
        p.big.count ? h('a', { class: 'row-link', href: '#/plan' }, h('span', null, '大きな支払いを見直す'), h('span', { class: 'row-value' }, yen(p.big.total), icon('chevron'))) : null,
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', null, '毎月の目標'),
        hasSaved && !behind
          ? h('div', { class: 'seg wide', role: 'group', 'aria-label': '目標の決め方' }, [['app', 'アプリの案'], ['saved', '設定中の目標']].map(([k, label]) => pill(label, from === k, () => { from = /** @type {'app'|'saved'} */ (k); load(); draw(); })))
          : null,
        h('ul', { class: 'goal-rows' }, main.map(row)),
        rest.length ? h('details', { class: 'goal-rest', open: open || !main.length ? true : null }, h('summary', null, `ほかの費目（${rest.length}）`), h('ul', { class: 'goal-rows' }, rest.map(row))) : null,
        h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: save }, 'この目標にする')),
      ),
    );
    if (focus) {
      const b = [...box.querySelectorAll('[data-step]')].find((x) => x.getAttribute('data-step') === focus);
      /** @type {HTMLElement|undefined} */ (b)?.focus({ preventScroll: true });
    }
  };
  draw();
  return box;
}

// ======================= 固定費 =======================
/** 直近3か月に始まった・値上がりした・止まった固定費（なければ出さない）。 @param {Ctx} ctx */
function fixedNews(ctx) {
  const list = LB.fixedChanges(ctx.state.ledger, ctx.state.user.fixedOverrides);
  if (!list.length) return null;
  const mon = (/** @type {string} */ ym) => `${Number(ym.slice(5))}月`;
  return h(
    'section',
    { class: 'card' },
    h('h2', null, '最近の変化'),
    h('ul', { class: 'news-list' }, list.map((x) =>
      h('li', null, h('a', { href: `#/tx?q=${encodeURIComponent(x.name.slice(0, 12))}` },
        h('span', { class: `news-tag ${x.type}` }, NEWS.find(([k]) => k === x.type)?.[1]),
        h('span', { class: 'news-name' }, x.name, h('small', null, x.type === 'stopped' ? `${mon(x.month)}が最後` : `${mon(x.month)}から`)),
        h('span', { class: 'money' }, x.type === 'raised' ? [h('small', null, `${formatYen(x.before)} → `), formatYen(x.amount)] : formatYen(x.amount)))))),
  );
}

/** 金額の入力欄の文字を円の整数にする（できなければ NaN）。 @param {string} s */
const yenOf = (s) => { const t = s.normalize('NFKC').replace(/[,，円¥\\\s]/g, ''); return /^\d+$/.test(t) ? Number(t) : NaN; };
/** 押すと切り替わる選択ボタン。 @param {string} label @param {[string, string][]} opts @param {string} now @param {(x: string) => void} set */
function choice(label, opts, now, set) {
  const bs = opts.map(([k, text]) => h('button', { type: 'button', class: k === now ? 'on' : null, 'aria-pressed': String(k === now), onclick: () => { bs.forEach((b, i) => { b.classList.toggle('on', opts[i][0] === k); b.setAttribute('aria-pressed', String(opts[i][0] === k)); }); set(k); } }, text));
  return h('div', { class: 'seg wide', role: 'group', 'aria-label': label }, bs);
}
/** 一覧の1行（押すと変更）。 @param {string} name @param {any} note @param {string} value @param {() => void} onclick */
const entryRow = (name, note, value, onclick) => h('li', null, h('button', { class: 'row-link', onclick }, h('span', { class: 'ended-name' }, name, note), h('span', { class: 'row-value' }, value, icon('chevron'))));

/** サブスク。 @param {Ctx} ctx */
function subsView(ctx) {
  const L = ctx.state.ledger;
  const u = ctx.state.user;
  const today = localToday();
  const list = subStatus(u, L.transactions, today, LB.lastFullMonth(L));
  const sum = subTotals(u);
  const gone = u.dismissed ?? {};
  const cands = subCandidates(u, L.transactions, today, (k) => !!gone[`sub:${k}`]);
  const note = (/** @type {typeof list[number]} */ x) => {
    if (x.missing && x.latest) return h('small', { class: 'error' }, `${monthName(x.latest.date)}のあと、支払いが見当たりません`);
    if (x.price) return h('small', { class: 'error' }, `前回は${formatYen(x.price)}でした`);
    return h('small', null, x.sub.cycle === 'month' ? `年 ${formatYen(x.sub.amount * 12)}` : `次の更新：${monthName(x.next)}`);
  };
  const group = (/** @type {string} */ title, /** @type {typeof list} */ xs) => (xs.length ? [h('h3', { class: 'plan-month' }, title), h('ul', { class: 'plan-list' }, xs.map((x) => entryRow(x.sub.name, note(x), formatYen(x.sub.amount), () => subSheet(ctx, x.id, x.sub, x.price))))] : []);
  return [
    list.length ? h('section', { class: 'card' }, h('p', { class: 'kicker' }, 'サブスクの合計（月あたり）'), h('p', { class: 'big-number' }, formatYen(sum.month)), h('p', { class: 'hint' }, `年 ${formatYen(sum.year)}`)) : null,
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, '登録したサブスク'), h('button', { class: 'small', onclick: () => subSheet(ctx) }, '追加')),
      list.length ? [...group('月払い', list.filter((x) => x.sub.cycle === 'month')), ...group('年払い', list.filter((x) => x.sub.cycle === 'year').sort((a, b) => (a.next < b.next ? -1 : 1)))] : h('p', { class: 'hint' }, cands.length ? '下の候補から選ぶか、「追加」で登録してください。' : '「追加」で登録してください。'),
    ),
    cands.length
      ? h(
          'section',
          { class: 'card' },
          h('h2', null, '明細から見つけた候補'),
          h('ul', { class: 'plan-past' }, cands.map((c) =>
            h('li', null,
              h('div', { class: 'plan-past-head' }, h('span', { class: 'ended-name' }, c.sub.name, h('small', null, c.sub.cycle === 'month' ? '月払い' : `年払い・${Number(c.sub.month)}月`)), h('span', { class: 'money' }, formatYen(c.sub.amount))),
              h('div', { class: 'cand-actions' },
                h('button', { onclick: () => ctx.saveUser({ ...u, subs: { ...(u.subs ?? {}), [crypto.randomUUID()]: c.sub } }) }, 'サブスクに入れる'),
                h('button', { onclick: () => ctx.saveUser({ ...u, dismissed: { ...gone, [`sub:${c.key}`]: true } }) }, '違う'))))),
        )
      : null,
  ];
}

/** サブスクの登録・変更。 @param {Ctx} ctx @param {string} [id] @param {import('../core/subs.js').Sub} [item] @param {number} [price] 前回の支払い額（登録と違うとき） */
function subSheet(ctx, id, item, price) {
  const u = ctx.state.user;
  let cycle = item?.cycle ?? 'month';
  const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: item?.name ?? '', maxlength: '30', placeholder: '例：動画サービス' }));
  const amount = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: item ? item.amount.toLocaleString('ja-JP') : '', placeholder: '例：1,000' }));
  const month = /** @type {HTMLSelectElement} */ (h('select', null, Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => h('option', { value: m, selected: m === (item?.month ?? localToday().slice(5, 7)) }, `${Number(m)}月`))));
  const monthField = h('label', { class: 'field' }, '更新する月', month);
  const show = () => { monthField.hidden = cycle !== 'year'; };
  show();
  const error = h('p', { class: 'error', role: 'alert' });
  sheet(id ? 'サブスクを変える' : 'サブスクを追加', (close) => {
    const save = (/** @type {Record<string, any>} */ subs) => { close(); return ctx.saveUser({ ...u, subs }); };
    return h(
      'form',
      {
        class: 'plan-form',
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          const yen = yenOf(amount.value);
          if (!name.value.trim()) { error.textContent = '名前を入れてください'; return; }
          if (!(yen > 0)) { error.textContent = '金額を円で入れてください'; return; }
          save({ ...(u.subs ?? {}), [id ?? crypto.randomUUID()]: { name: name.value.trim(), amount: yen, cycle, ...(cycle === 'year' ? { month: month.value } : {}), match: item?.match ?? subKey(name.value) } });
          if (!id) toast('サブスクに追加しました');
        },
      },
      choice('払い方', [['month', '月払い'], ['year', '年払い']], cycle, (k) => { cycle = /** @type {'month'|'year'} */ (k); show(); }),
      h('label', { class: 'field' }, '名前', name),
      h('label', { class: 'field' }, '1回の金額（円）', amount),
      price ? h('button', { type: 'button', onclick: () => { amount.value = price.toLocaleString('ja-JP'); } }, `前回の${formatYen(price)}に直す`) : null,
      monthField,
      error,
      h('div', { class: 'actions sheet-actions' }, h('button', { class: 'button primary', type: 'submit' }, '保存')),
      id ? h('div', { class: 'plan-more' }, h('button', { type: 'button', class: 'danger', onclick: () => { const subs = { ...(u.subs ?? {}) }; delete subs[id]; save(subs); } }, '削除')) : null,
    );
  });
}

/** ローンの引き落としに当たる固定費。 @param {Ctx} ctx */
const loanPayers = (ctx) => fixedCostPlan(ctx.state.ledger.transactions, ctx.state.user.fixedOverrides ?? {}).items.filter((x) => /ローン|カード引き落とし/.test(x.subcategory));

/** ローン。 @param {Ctx} ctx */
function loansView(ctx) {
  const u = ctx.state.user;
  const txs = ctx.state.ledger.transactions;
  const today = localToday();
  const list = loanList(u).map(([id, loan]) => ({ id, loan, left: loanLeft(loan, txs, today, fixedKeyOf) })).sort((a, b) => ((a.loan.end ?? '9') < (b.loan.end ?? '9') ? -1 : 1));
  const live = list.filter((x) => !x.left || x.left.count);
  const relief = loanRelief(u, today);
  const payers = loanPayers(ctx);
  // 1本の引き落としに複数のローンが入っていることがあるので、登録した合計と比べる
  const rest = payers.map((x) => ({ x, left: x.monthlyAmount - live.filter((l) => l.loan.payer === x.key).reduce((a, l) => a + l.loan.amount, 0) })).filter((r) => r.left > Math.max(100, r.x.monthlyAmount * 0.02));
  const known = live.filter((x) => x.left);
  return [
    live.length
      ? h(
          'section',
          { class: 'card' },
          h('p', { class: 'kicker' }, 'ローンの合計（月）'),
          h('p', { class: 'big-number' }, formatYen(live.reduce((a, x) => a + x.loan.amount, 0))),
          known.length ? h('p', { class: 'hint' }, `これから払う合計 ${man(known.reduce((a, x) => a + (x.left?.total ?? 0), 0))}万円${known.length < live.length ? '（終わる月がわかるものだけ）' : ''}`) : null,
        )
      : null,
    relief.length
      ? h('section', { class: 'card' }, h('h2', null, '軽くなる時期'), h('ul', { class: 'plan-sum' }, relief.map((x, i) => h('li', null, h('span', { class: 'ended-name' }, `${monthName(x.month)}から`, h('small', null, `${x.names.join('・')}が終わる`)), h('span', { class: 'money' }, `月 −${formatYen(x.amount)}`, i ? h('small', { class: 'sum' }, `あわせて −${formatYen(x.sum)}`) : null)))))
      : null,
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, '登録したローン'), h('button', { class: 'small', onclick: () => loanSheet(ctx) }, '追加')),
      list.length
        ? h('ul', { class: 'plan-list' }, list.map((x) => entryRow(x.loan.name, h('small', null, !x.loan.end ? '終わる月は未登録' : x.left?.count ? `${monthName(x.loan.end)}まで・残り${x.left.count}回・${man(x.left.total)}万円` : `${monthName(x.loan.end)}に終わりました`), formatYen(x.loan.amount), () => (houseOf(x.loan.house) ? ctx.go('fixed', { v: 'loans', id: x.id }) : loanSheet(ctx, x.id, x.loan)))))
        : h('p', { class: 'hint' }, rest.length ? '下の引き落としから選ぶか、「追加」で登録してください。' : '「追加」で登録してください。'),
    ),
    rest.length
      ? h(
          'section',
          { class: 'card' },
          h('h2', null, '登録していない引き落とし'),
          h('p', { class: 'hint' }, '1本に複数のローンが入っているときは、分けて登録できます。'),
          h('ul', { class: 'plan-list' }, rest.map(({ x, left }) => entryRow(chainName(x.merchant), h('small', null, left < x.monthlyAmount ? `${formatYen(x.monthlyAmount)}のうち、残り` : x.account), formatYen(left), () => loanSheet(ctx, undefined, { name: '', amount: left, payer: x.key })))),
        )
      : null,
  ];
}

/** ローンの登録・変更。 @param {Ctx} ctx @param {string} [id] @param {import('../core/subs.js').Loan} [item] */
function loanSheet(ctx, id, item) {
  const u = ctx.state.user;
  const now = monthOf(localToday());
  const payers = loanPayers(ctx);
  const first = item?.end && item.end < now ? item.end : now;
  const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: item?.name ?? '', maxlength: '30', placeholder: '例：太陽光' }));
  const amount = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: item ? item.amount.toLocaleString('ja-JP') : '', placeholder: '例：14,000' }));
  const num = (/** @type {number} */ from, /** @type {number} */ n, /** @type {string} */ unit, /** @type {number} */ cur, /** @type {string} */ label, empty = '') => /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': label }, empty ? h('option', { value: '' }, empty) : null, Array.from({ length: n }, (_, i) => from + i).map((v) => h('option', { value: String(v), selected: v === cur }, `${v}${unit}`))));
  const year = num(Number(first.slice(0, 4)), 41, '年', Number(item?.end?.slice(0, 4) ?? 0), '終わる年', 'わからない');
  const month = num(1, 12, '月', Number(item?.end?.slice(5) ?? 1), '終わる月');
  const showMonth = () => { month.hidden = !year.value; };
  showMonth();
  year.addEventListener('change', showMonth);
  const bonus = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: item?.bonus ? item.bonus.toLocaleString('ja-JP') : '', placeholder: 'なければ空欄' }));
  const b1 = num(1, 12, '月', Number(item?.bonusMonths?.[0] ?? 6), '賞与月（1回目）');
  const b2 = num(1, 12, '月', Number(item?.bonusMonths?.[1] ?? 12), '賞与月（2回目）');
  const payer = /** @type {HTMLSelectElement} */ (h('select', null, h('option', { value: '' }, '選ばない'), payers.map((x) => h('option', { value: x.key, selected: x.key === item?.payer }, `${chainName(x.merchant)}（${formatYen(x.monthlyAmount)}）`)), item?.payer && !payers.some((x) => x.key === item.payer) ? h('option', { value: item.payer, selected: true }, item.payer.split('|')[0]) : null));
  const error = h('p', { class: 'error', role: 'alert' });
  sheet(id ? 'ローンを変える' : 'ローンを追加', (close) => {
    const save = (/** @type {Record<string, any>} */ loans) => { close(); return ctx.saveUser({ ...u, loans }); };
    return h(
      'form',
      {
        class: 'plan-form',
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          const yen = yenOf(amount.value);
          const extra = bonus.value.trim() ? yenOf(bonus.value) : 0;
          if (!name.value.trim()) { error.textContent = '名前を入れてください'; return; }
          if (!(yen > 0) || Number.isNaN(extra)) { error.textContent = '金額を円で入れてください'; return; }
          const two = (/** @type {HTMLSelectElement} */ x) => x.value.padStart(2, '0');
          save({ ...(u.loans ?? {}), [id ?? crypto.randomUUID()]: { name: name.value.trim(), amount: yen, ...(year.value ? { end: `${year.value}-${two(month)}` } : {}), ...(extra ? { bonus: extra, bonusMonths: [...new Set([two(b1), two(b2)])] } : {}), ...(payer.value ? { payer: payer.value } : {}) } });
        },
      },
      h('label', { class: 'field' }, '名前', name),
      h('label', { class: 'field' }, '月々の金額（円）', amount),
      h('div', { class: 'field' }, '終わる月（最後に払う月）', h('div', { class: 'two-col' }, year, month)),
      h('details', { class: 'table-toggle', open: !!item?.bonus }, h('summary', null, '賞与月の加算'), h('div', { class: 'plan-form' }, h('label', { class: 'field' }, '加算する額（円）', bonus), h('div', { class: 'two-col' }, b1, b2))),
      h('label', { class: 'field' }, '引き落としの明細', payer),
      error,
      h('div', { class: 'actions sheet-actions' }, h('button', { class: 'button primary', type: 'submit' }, '保存')),
      id && item
        ? h(
            'div',
            { class: 'plan-more' },
            h('button', { type: 'button', onclick: () => { close(); houseSheet(ctx, id, item); } }, '変動金利の住宅ローンにする'),
            h('button', { type: 'button', class: 'danger', onclick: () => { const loans = { ...(u.loans ?? {}) }; delete loans[id]; save(loans); } }, '削除'),
          )
        : null,
    );
  });
}

/** 住宅ローンの残高・金利・返済額の登録。毎月の額と終わる月は、ここの値から決まる。 @param {Ctx} ctx @param {string} id @param {import('../core/subs.js').Loan} item */
function houseSheet(ctx, id, item) {
  const u = ctx.state.user;
  const old = houseOf(item.house);
  const now = monthOf(localToday());
  const text = (/** @type {number|undefined} */ v, placeholder = '') => /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: v ? v.toLocaleString('ja-JP') : '', placeholder }));
  /** 年と月の選択。 @param {string} label @param {string|undefined} cur @param {number} from @param {number} n */
  const ym = (label, cur, from, n) => {
    const sel = (/** @type {number} */ a, /** @type {number} */ k, /** @type {string} */ unit, /** @type {number} */ v) => /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': `${label}（${unit}）` }, Array.from({ length: k }, (_, i) => a + i).map((x) => h('option', { value: String(x), selected: x === v }, `${x}${unit}`))));
    const c = cur ?? now;
    const first = Math.min(from, Number(c.slice(0, 4)));
    const y = sel(first, n, '年', Number(c.slice(0, 4)));
    const m = sel(1, 12, '月', Number(c.slice(5)));
    return { el: h('div', { class: 'field' }, label, h('div', { class: 'two-col' }, y, m)), get: () => `${y.value}-${m.value.padStart(2, '0')}` };
  };
  const Y = Number(now.slice(0, 4));
  const asOf0 = old?.asOf ?? addMonths(now, -1);
  const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: item.name, maxlength: '30' }));
  const rate = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'decimal', value: old ? String(old.rate) : '', placeholder: '例：1.5' }));
  const asOf = ym('残高はどの月の返済後か', asOf0, Y - 1, 42);
  const review = ym('次に返済額を見直す月', old?.review ?? addMonths(asOf0, 61), Y, 12);
  const parts = [0, 1].map((i) => {
    const p = old?.parts[i];
    const first = !i && !old;
    const f = { balance: text(p?.balance), pay: text(p?.pay ?? (first ? item.amount : undefined)), bonusBalance: text(p?.bonusBalance, 'なければ空欄'), bonus: text(p?.bonus ?? (first ? item.bonus : undefined), 'なければ空欄'), end: ym('満期', p?.end ?? item.end ?? addMonths(now, 240), Y, 51) };
    const body = [h('label', { class: 'field' }, '残高（毎月の分）', f.balance), h('label', { class: 'field' }, '毎月の返済額', f.pay), h('label', { class: 'field' }, '残高（賞与の分）', f.bonusBalance), h('label', { class: 'field' }, '賞与月に足す額', f.bonus), f.end.el];
    return { f, el: h('details', { class: 'table-toggle', open: !i || !!p }, h('summary', null, i ? '2本目（あれば）' : '1本目'), h('div', { class: 'plan-form' }, body)) };
  });
  const before = { from: ym('変わった月', item.change?.from ?? addMonths(asOf0, 1), Y - 1, 12), amount: text(item.change?.amount, '変わっていなければ空欄'), bonus: text(item.change?.bonus, 'なければ空欄') };
  const error = h('p', { class: 'error', role: 'alert' });
  sheet('住宅ローンの登録', (close) => {
    const save = (/** @type {Record<string, any>} */ loans) => { close(); return ctx.saveUser({ ...u, loans }); };
    return h(
      'form',
      {
        class: 'plan-form',
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          const opt = (/** @type {HTMLInputElement} */ x) => (x.value.trim() ? yenOf(x.value) : undefined);
          if (!name.value.trim()) { error.textContent = '名前を入れてください'; return; }
          const used = parts.filter(({ f }, i) => !i || [f.balance, f.pay, f.bonusBalance, f.bonus].some((x) => x.value.trim()));
          const pct = rate.value.normalize('NFKC').replace(/[%\s]/g, '');
          const house = houseOf({
            rate: /^\d+(\.\d+)?$/.test(pct) ? Number(pct) : NaN, asOf: asOf.get(), review: review.get(),
            parts: used.map(({ f }) => ({ balance: opt(f.balance), pay: opt(f.pay), ...(opt(f.bonus) || opt(f.bonusBalance) ? { bonusBalance: opt(f.bonusBalance) ?? NaN, bonus: opt(f.bonus) ?? NaN } : {}), end: f.end.get() })),
          });
          const was = opt(before.amount);
          const wasBonus = opt(before.bonus);
          if (!house || Number.isNaN(was) || Number.isNaN(wasBonus)) { error.textContent = '金利・残高・返済額と、月の順番を確かめてください'; return; }
          const bonus = house.parts.reduce((a, p) => a + (p.bonus ?? 0), 0);
          const { bonus: _b, change: _c, ...rest } = item;
          save({ ...(u.loans ?? {}), [id]: {
            ...rest, name: name.value.trim(), house,
            amount: house.parts.reduce((a, p) => a + p.pay, 0),
            end: house.parts.reduce((a, p) => (p.end > a ? p.end : a), ''),
            ...(bonus || wasBonus ? { bonusMonths: item.bonusMonths ?? ['06', '12'] } : {}),
            ...(bonus ? { bonus } : {}),
            ...(was ? { change: { from: before.from.get(), amount: was, ...(wasBonus ? { bonus: wasBonus } : {}) } } : {}),
          } });
        },
      },
      h('label', { class: 'field' }, '名前', name),
      h('label', { class: 'field' }, '今の金利（年%）', rate),
      asOf.el,
      parts.map((p) => p.el),
      review.el,
      h('details', { class: 'table-toggle', open: !!item.change }, h('summary', null, '返済額が変わったとき'), h('div', { class: 'plan-form' }, before.from.el, h('label', { class: 'field' }, '前の返済額（毎月の合計）', before.amount), h('label', { class: 'field' }, '前の賞与月に足す額', before.bonus))),
      error,
      h('div', { class: 'actions sheet-actions' }, h('button', { class: 'button primary', type: 'submit' }, '保存')),
      old ? h('div', { class: 'plan-more' }, h('button', { type: 'button', class: 'danger', onclick: () => { const loans = { ...(u.loans ?? {}) }; delete loans[id]; save(loans); } }, '削除')) : null,
    );
  });
}

/** 試算の金利（見直しごとに足す%）。画面を開いている間だけ覚える @type {{kind: string, rates: number[]}} */
let houseCase = { kind: 'up', rates: [] };
/** @type {[string, string, (i: number) => number][]} */
const HOUSE_CASES = [['same', '今のまま', () => 0], ['up', '少しずつ', (i) => (i + 1) * 0.5], ['1', '+1%', () => 1], ['2', '+2%', () => 2]];

/** 変動金利の住宅ローンの試算。 @param {Ctx} ctx @param {string} id @param {import('../core/subs.js').Loan} loan @param {import('../core/house.js').House} house */
function houseView(ctx, id, loan, house) {
  const reviews = reviewMonths(house);
  const ratesOf = (/** @type {string} */ kind) => reviews.map((_, i) => Math.round((house.rate + (HOUSE_CASES.find(([k]) => k === kind)?.[2](i) ?? 0)) * 1000) / 1000);
  if (houseCase.kind !== 'own' || houseCase.rates.length !== reviews.length) houseCase = { kind: houseCase.kind === 'own' ? 'up' : houseCase.kind, rates: [] };
  let rates = houseCase.kind === 'own' ? houseCase.rates : ratesOf(houseCase.kind);
  const base = simulateHouse(house, ratesOf('same'), loan.bonusMonths);
  const others = { loans: Object.fromEntries(Object.entries(ctx.state.user.loans ?? {}).filter(([k]) => k !== id)) };
  const relief = loanRelief(others, localToday());
  const year = (/** @type {string} */ m) => `${m.slice(0, 4)}年`;
  const out = h('div', { class: 'stack' });
  const inputs = reviews.map((m, i) => /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'decimal', 'aria-label': `${year(m)}からの金利（%）`, oninput: () => {
    const v = inputs.map((x) => Number(x.value.normalize('NFKC').trim() || NaN));
    if (v.some((x) => !(x >= 0 && x <= 20))) return;
    rates = v;
    houseCase = { kind: 'own', rates };
    draw();
  } })));
  const fill = () => inputs.forEach((x, i) => { x.value = String(rates[i]); });
  const buttons = HOUSE_CASES.map(([k, label]) => h('button', { onclick: () => { houseCase = { kind: k, rates: [] }; rates = ratesOf(k); fill(); draw(); } }, label));
  const draw = () => {
    buttons.forEach((b, i) => { const on = HOUSE_CASES[i][0] === houseCase.kind; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    const s = simulateHouse(house, rates, loan.bonusMonths);
    const peak = housePeak(s);
    const now = s.steps[0];
    const top = Math.max(...s.steps.map((x) => x.pay));
    const up = peak && Math.abs(peak.pay) > 100 ? peak : null;
    const light = up ? (relief.filter((x) => x.month <= up.month).at(-1)?.sum ?? 0) : 0;
    const sign = (/** @type {number} */ v) => `${v < 0 ? '−' : '+'}${formatYen(Math.abs(v))}`;
    const diff = s.interest - base.interest;
    out.replaceChildren(
      h('section', { class: 'card house-result', 'aria-live': 'polite' },
        h('p', { class: 'kicker' }, up ? `${year(up.month)}からの返済` : 'これからの返済'),
        up ? h('p', { class: 'big-number' }, h('small', null, '月'), sign(up.pay)) : h('h2', null, '今とほぼ同じ'),
        up ? h('p', { class: 'hint' }, `年 ${signedMan(up.year)}万円`) : null,
        h('ul', { class: 'house-bars' }, s.steps.map((x) =>
          h('li', null,
            h('span', null, year(x.month), h('small', null, `${x.rate}%`)),
            h('span', { class: 'house-track', 'aria-hidden': 'true' }, h('i', { style: { width: `${(Math.min(x.pay, now.pay) / top) * 100}%` } }), x.pay > now.pay + 100 ? h('i', { class: 'more-part', style: { width: `${((x.pay - now.pay) / top) * 100}%` } }) : null),
            h('span', { class: 'money' }, formatYen(x.pay)))))),
      ...(up && up.pay > 0 && light
        ? [h('section', { class: 'card' }, h('h2', null, 'ほかのローンと合わせると'), h('ul', { class: 'plan-sum' },
            h('li', null, h('span', null, '住宅ローン'), h('span', { class: 'money' }, sign(up.pay))),
            h('li', null, h('span', null, 'それまでに終わるローン'), h('span', { class: 'money' }, sign(-light))),
            h('li', { class: 'main' }, h('span', null, '差し引き（月）'), h('span', { class: 'money' }, sign(up.pay - light)))))]
        : []),
      h('section', { class: 'card' }, h('h2', null, '残りの利息'), h('ul', { class: 'plan-sum' },
        h('li', { class: 'main' }, h('span', null, '合計'), h('span', { class: 'money' }, `${Math.round(s.interest / 1e4)}万円`)),
        Math.abs(diff) >= 5000 ? h('li', null, h('span', null, '今のままと比べて'), h('span', { class: 'money' }, `${diff < 0 ? '−' : '+'}${Math.round(Math.abs(diff) / 1e4)}万円`)) : null)),
    );
  };
  fill();
  draw();
  return [
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, loan.name), h('button', { class: 'small', onclick: () => houseSheet(ctx, id, loan) }, '登録を変える')),
      h('p', { class: 'hint' }, `今は月${formatYen(loan.amount)}・金利${house.rate}%`),
      h('div', { class: 'seg wide', role: 'group', 'aria-label': '金利の上がり方' }, buttons),
      h('details', { class: 'table-toggle' }, h('summary', null, '金利を自分で入れる'), h('div', { class: 'house-rates' }, reviews.map((m, i) => h('label', { class: 'field' }, `${year(m)}から（%）`, inputs[i]))))),
    out,
    h('p', { class: 'hint' }, '返済額は5年ごとに見直し、金利もそのときに変わるものとした目安です。'),
  ];
}

/** 固定費の推移で見る月数 */
let fixedSpan = 12;

/** @param {Ctx} ctx */
function fixed(ctx) {
  if (!ctx.state.files.length) return empty(ctx);
  const { params } = ctx.route();
  const view = params.get('v') ?? '';
  const tabs = h('div', { class: 'seg wide', role: 'group', 'aria-label': '固定費の種類' }, [['', '全体'], ['subs', 'サブスク'], ['loans', 'ローン']].map(([k, label]) => h('button', { class: k === view ? 'on' : null, 'aria-pressed': String(k === view), onclick: () => ctx.go('fixed', k ? { v: k } : {}) }, label)));
  if (view === 'subs') return h('div', { class: 'stack' }, spendTabs(ctx, 'fixed'), tabs, subsView(ctx));
  const homeId = params.get('id') ?? '';
  const home = view === 'loans' ? loanList(ctx.state.user).find(([id]) => id === homeId)?.[1] : undefined;
  const house = houseOf(home?.house);
  if (home && house) return h('div', { class: 'stack' }, spendTabs(ctx, 'fixed'), tabs, houseView(ctx, homeId, home, house));
  if (view === 'loans') return h('div', { class: 'stack' }, spendTabs(ctx, 'fixed'), tabs, loansView(ctx));
  const ps = Number(params.get('span'));
  if (ps === 12 || ps === 24) fixedSpan = ps;
  const txs = ctx.state.ledger.transactions;
  const overrides = ctx.state.user.fixedOverrides ?? {};
  const { items, excluded } = fixedCostPlan(txs, overrides);
  const monthlyFixed = fixedMonthly(txs, items);
  const months = monthly(txs);
  const lastMonth = monthOf(txs[0]?.date ?? localToday());
  const keys = periodKeys('month', addMonths(lastMonth, -(fixedSpan - 1)), lastMonth);
  const total = items.reduce((a, x) => a + x.monthlyAmount, 0);
  const cur = monthlyFixed.get(lastMonth)?.total ?? 0;
  const inProgress = lastMonth === localToday().slice(0, 7);
  // 最新の月（途中）を除く直近12か月。グラフの期間には関わらない
  const firstMonth = monthOf(txs[txs.length - 1]?.date ?? localToday());
  const done = periodKeys('month', addMonths(lastMonth, -12), addMonths(lastMonth, -1)).filter((k) => k >= firstMonth);
  const avg = done.length ? Math.round(done.reduce((a, k) => a + (monthlyFixed.get(k)?.total ?? 0), 0) / done.length) : 0;
  const avgExp = done.length ? done.reduce((a, k) => a + (months.get(k)?.expense ?? 0), 0) / done.length : 0;
  const ratio = avgExp ? avg / avgExp : 0;
  const setOv = (/** @type {string} */ key, /** @type {'include'|'exclude'|null} */ v) => {
    const fo = { ...overrides };
    if (v) fo[key] = v;
    else delete fo[key];
    return ctx.saveUser({ ...ctx.state.user, fixedOverrides: fo });
  };
  // カテゴリごとにまとめる
  /** @type {Map<string, FixedItem[]>} */
  const byCat = new Map();
  for (const x of items) byCat.set(x.category, [...(byCat.get(x.category) ?? []), x]);
  const cats = [...byCat.entries()].map(([c, xs]) => ({ c, xs, sum: xs.reduce((a, x) => a + x.monthlyAmount, 0) })).sort((a, b) => b.sum - a.sum);
  const news = fixedNews(ctx);
  /** @param {FixedItem} x */
  const badges = (x) => [
    x.type === 'recurring' ? h('span', { class: 'badge-soft' }, x.cadence === 2 ? '隔月・金額変動' : '金額変動') : null,
    x.type === 'manual' ? h('span', { class: 'badge-soft' }, '手動で追加') : null,
  ];
  /** @param {FixedItem} x @param {boolean} isExcluded */
  const row = (x, isExcluded) =>
    h(
      'li',
      { class: 'fixed-row' },
      h(
        'details',
        null,
        h(
          'summary',
          null,
          h('span', { class: 'fixed-main' }, h('span', { class: 'fixed-name' }, chainName(x.merchant)), h('span', { class: 'money' }, formatYen(x.monthlyAmount))),
          h('span', { class: 'fixed-sub' }, h('span', null, `${x.subcategory}・${x.typicalDay}日頃`), badges(x)),
        ),
        h('p', { class: 'hint' }, `引き落とし元：${x.account}`),
        h(
          'div',
          { class: 'fixed-actions' },
          h('a', { class: 'button', href: `#/tx?q=${encodeURIComponent(chainName(x.merchant).slice(0, 12))}` }, '明細を見る'),
          isExcluded
            ? h('button', { type: 'button', onclick: () => setOv(x.key, null) }, '固定費に戻す')
            : h('button', { type: 'button', onclick: () => setOv(x.key, x.type === 'manual' ? null : 'exclude') }, '固定費から外す'),
        ),
      ),
    );
  // グラフは大きい3分類と「その他」にまとめる（細かい分類は下の一覧で見る）
  const chartCats = cats.slice(0, cats.length > 4 ? 3 : 4).map((x) => x.c);
  const chartSeries = chartCats.map((c) => ({ name: c, color: categoryColor(c), values: keys.map((k) => monthlyFixed.get(k)?.byCategory.get(c) ?? 0) }));
  if (cats.length > chartCats.length) {
    chartSeries.push({ name: 'その他', color: 'var(--other)', values: keys.map((k, i) => (monthlyFixed.get(k)?.total ?? 0) - chartSeries.reduce((a, x) => a + x.values[i], 0)) });
  }
  return h(
    'div',
    { class: 'stack' },
    spendTabs(ctx, 'fixed'),
    tabs,
    news,
    h(
      'section',
      { class: 'card' },
      h('p', { class: 'kicker' }, '固定費（月あたり）'),
      h('p', { class: 'big-number' }, formatYen(total)),
      h('p', { class: 'lead' }, `支出の${Math.round(ratio * 100)}%、年あたり${formatYen(total * 12)}です。`),
      h('dl', { class: 'summary' }, h('dt', null, `${monthLabel(lastMonth)}の実額${inProgress ? '（途中）' : ''}`), h('dd', null, formatYen(cur)), h('dt', null, '直近12か月の月平均'), h('dd', null, formatYen(avg))),
      h('details', { class: 'table-toggle' }, h('summary', null, '固定費の見つけ方と直し方'), h('p', { class: 'hint' }, `${items.length}件。直近12か月で、毎月ほぼ同額の支出と、毎月・隔月の同じ日ごろに出ていく支出を自動で見つけています（${FIXED_MIN_AMOUNT}円未満は除く）。合わないものは「固定費から外す」、足りないものは明細を開いて「固定費に含める」で直せます。`)),
    ),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, '毎月の固定費'), h('div', { class: 'seg', role: 'group', 'aria-label': '期間' }, [12, 24].map((n) => h('button', { class: n === fixedSpan ? 'on' : null, 'aria-pressed': String(n === fixedSpan), onclick: () => ctx.go('fixed', { span: String(n) }) }, `${n}か月`)))),
      barChart({
        title: '固定費の推移（大きい3分類とその他）',
        width: 360,
        height: 240,
        stacked: true,
        labels: keys.map((k) => periodShortLabel('month', k)),
        series: chartSeries,
      }),
      tableToggle(
        ['月', '固定費', '支出', '割合'],
        keys.map((k) => {
          const f = monthlyFixed.get(k)?.total ?? 0;
          const e = months.get(k)?.expense ?? 0;
          return [monthLabel(k), formatYen(f), formatYen(e), e ? `${((f / e) * 100).toFixed(1)}%` : '—'];
        }),
      ),
    ),
    ...cats.map(({ c, xs, sum }) =>
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'fixed-cat' }, h('span', { class: 'sw', style: { background: categoryColor(c) } }), h('h2', null, c), h('span', { class: 'money' }, `${formatYen(sum)}／月`)),
        h('ul', { class: 'fixed-list' }, xs.map((x) => row(x, false))),
      ),
    ),
    excluded.length
      ? h('details', { class: 'card table-toggle' }, h('summary', null, `固定費から外したもの（${excluded.length}件）`), h('ul', { class: 'fixed-list' }, excluded.map((x) => row(x, true))))
      : null,
  );
}

// ======================= 要確認 =======================
const REVIEW_TITLE = {
  'rtk-unmatched': 'PayPay チャージと対応付けできない「RTK ペイペイ」',
  'charge-unmatched': '銀行側の明細がない PayPay チャージ',
  'refund-unlinked': '元の支払いが見つからない返金',
  'unknown-content': '未対応の取引内容',
  'amazon-charge': '二重かもしれないAmazonの請求',
  'plan-paid': '予定していた支払いですか？',
};

/** @param {Ctx} ctx */
function review(ctx) {
  const L = ctx.state.ledger;
  const { params } = ctx.route();
  const showAll = params.get('all') === '1';
  const open = ctx.openReviews();
  // PayPay CSV 未取り込みの月の RTK は件数が多いので既定では隠す
  const shown = open.filter((r) => showAll || r.type !== 'rtk-unmatched' || r.covered);
  const hiddenCount = open.length - shown.length;
  /** @type {Map<string, typeof open>} */
  const groups = new Map();
  for (const r of shown) groups.set(r.type, [...(groups.get(r.type) ?? []), r]);
  const dismiss = (/** @type {import('../core/ledger.js').ReviewItem} */ r) => ctx.saveUser({ ...ctx.state.user, dismissed: { ...(ctx.state.user.dismissed ?? {}), [`${r.type}:${r.txId}`]: true } });
  const setKind = (/** @type {string} */ id, /** @type {'transfer'|'expense'} */ k) => ctx.saveUser({ ...ctx.state.user, kindOverrides: { ...ctx.state.user.kindOverrides, [id]: k } });

  return h(
    'div',
    { class: 'stack' },
    card(
      '要確認',
      h('p', { class: 'hint' }, '自動で対応付けできなかった明細です。対応付けるまでは支出として計上したままにしています（勝手に振替にはしません）。'),
      open.length === 0 ? h('p', null, '要確認の明細はありません。') : null,
      hiddenCount > 0
        ? h('p', null, `PayPay CSV が未取り込みの月の RTK ペイペイ ${hiddenCount}件を非表示にしています。`, h('a', { href: '#/review?all=1' }, 'すべて表示'))
        : showAll
          ? h('p', null, h('a', { href: '#/review' }, 'CSV 取り込み済みの月だけ表示'))
          : null,
    ),
    groups.has('amazon-category') ? amazonTodo(ctx) : null,
    [...groups.entries()].filter(([type]) => type !== 'amazon-category').map(([type, items]) =>
      card(
        `${REVIEW_TITLE[/** @type {keyof typeof REVIEW_TITLE} */ (type)]}（${items.length}件）`,
        h(
          'ul',
          { class: 'review-list' },
          items.map((r) => {
            const t = /** @type {Tx} */ (L.byId.get(r.txId));
            if (!t) return null;
            const near = L.byId.get(r.candidateId ?? '');
            /** @type {Node[]} */
            const actions = [];
            if (type === 'rtk-unmatched') {
              actions.push(h('button', { onclick: () => linkCharge(ctx, t) }, 'チャージと対応付け'));
              actions.push(h('button', { onclick: () => editTx(ctx, t) }, 'カテゴリを付ける'));
              actions.push(h('button', { onclick: () => setKind(t.id, 'transfer') }, '振替として扱う'));
              actions.push(h('button', { onclick: () => setKind(t.id, 'expense') }, '支出のまま確定'));
            } else if (type === 'amazon-charge') {
              actions.push(h('button', { onclick: () => setKind(t.id, 'transfer') }, '二重なので外す'));
              actions.push(h('button', { onclick: () => setKind(t.id, 'expense') }, '支出に残す'));
            } else if (type === 'plan-paid') {
              actions.push(h('button', { onclick: () => ctx.saveUser({ ...ctx.state.user, planDone: { ...(ctx.state.user.planDone ?? {}), [String(r.planKey)]: t.id } }) }, 'はい'));
              actions.push(h('button', { onclick: () => dismiss(r) }, '違う'));
            } else if (type === 'charge-unmatched') {
              actions.push(h('button', { onclick: () => dismiss(r) }, '確認済みにする'));
            } else {
              actions.push(h('button', { onclick: () => editTx(ctx, t) }, 'カテゴリを確認'));
              actions.push(h('button', { onclick: () => dismiss(r) }, '確認済みにする'));
            }
            return h(
              'li',
              null,
              h('div', { class: 'review-head' }, h('span', null, `${t.date} ${t.description}`), money(t.amount)),
              h('div', { class: 'hint' }, r.message + (near ? `：${near.date.slice(5).replace('-', '/')} ${itemName(near)} ${formatYen(-near.amount)}` : '')),
              t.kind === 'expense' ? h('div', { class: 'hint' }, `現在：支出（${t.category}／${t.subcategory}）`) : null,
              h('div', { class: 'actions left' }, actions),
            );
          }),
        ),
      ),
    ),
  );
}

/** 商品名（販売元の表記を除く）。 @param {Tx} t */
const itemName = (t) => t.merchant.replace(/ 販売: .*$/, '');

/** 候補なしの商品で、チェックを付けた明細ID（画面を描き直しても残す） @type {Set<string>} */
const goodsPicked = new Set();
/** 候補なしの一覧を開いているか（続けて分類できるように、決めた後も開いておく） */
let goodsOpen = false;

/** 候補なしの商品：チェックした分を、選んだ分類にまとめて変える。 @param {Ctx} ctx @param {Tx[]} rows @param {(key: string, cat: import('../core/categorize.js').Cat, rows: Tx[]) => Promise<void>} applyAll */
function goodsPicker(ctx, rows, applyAll) {
  const ids = new Set(rows.map((t) => t.id));
  for (const id of goodsPicked) if (!ids.has(id)) goodsPicked.delete(id);
  const cats = ctx.categoryOptions();
  const catSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '大項目' }, h('option', { value: '' }, '大項目…'), [...cats.keys()].filter((c) => c !== '未分類' && c !== '収入').map((c) => h('option', { value: c }, c))));
  const subSel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '中項目', disabled: true }, h('option', { value: '' }, '中項目…')));
  const go = /** @type {HTMLButtonElement} */ (h('button', { class: 'primary', onclick: () => applyAll(`${catSel.value}／${subSel.value}`, { category: catSel.value, subcategory: subSel.value }, rows.filter((t) => goodsPicked.has(t.id))) }));
  const update = () => {
    go.textContent = goodsPicked.size ? `選んだ${goodsPicked.size}件を分類する` : '商品を選んでください';
    go.disabled = !goodsPicked.size || !catSel.value || !subSel.value;
  };
  catSel.addEventListener('change', () => {
    subSel.replaceChildren(...[...(cats.get(catSel.value) ?? [])].map((x) => h('option', { value: x }, x)));
    subSel.disabled = !catSel.value;
    update();
  });
  update();
  return [
    h('ul', { class: 'ended-list' }, rows.map((t) =>
      h('li', null, h('label', null,
        h('input', { type: 'checkbox', checked: goodsPicked.has(t.id), onchange: (/** @type {Event} */ e) => { if (/** @type {HTMLInputElement} */ (e.currentTarget).checked) goodsPicked.add(t.id); else goodsPicked.delete(t.id); update(); } }),
        h('span', { class: 'ended-name' }, itemName(t)),
        h('span', { class: 'money' }, formatYen(-t.amount)))))),
    h('div', { class: 'goods-bar' }, h('div', { class: 'row2' }, catSel, subSel), go),
  ];
}

/** 未分類のAmazonの商品を、商品名からの候補ごとにまとめて出す。押すまでは何も変えない。 @param {Ctx} ctx */
function amazonTodo(ctx) {
  /** @type {Map<string, {cat: import('../core/categorize.js').Cat | null, rows: Tx[]}>} */
  const groups = new Map();
  const todo = ctx.state.ledger.transactions.filter(amazonUncategorized);
  for (const t of todo) {
    const cat = amazonHint(t.merchant);
    const key = cat ? `${cat.category}／${cat.subcategory}` : '';
    const g = groups.get(key);
    if (g) g.rows.push(t);
    else groups.set(key, { cat, rows: [t] });
  }
  const list = [...groups.entries()].sort((a, b) => Number(!a[0]) - Number(!b[0]) || b[1].rows.length - a[1].rows.length);
  /** @param {string} key @param {import('../core/categorize.js').Cat} cat @param {Tx[]} rows */
  const applyAll = async (key, cat, rows) => {
    let u = ctx.state.user;
    for (const t of rows) u = withCategoryEdit(u, t, cat, 'merchant', learnKeyFor);
    await ctx.saveUser(u);
    toast(`${rows.length}件を ${key} にしました`);
  };
  return card(
    `Amazonの未分類（${todo.length}件）`,
    h('p', { class: 'hint' }, '商品名からの候補です。違うものは、商品を押して直せます。'),
    list.map(([key, { cat, rows }]) =>
      h(
        'details',
        { class: 'table-toggle', open: !cat && goodsOpen, ontoggle: (/** @type {Event} */ e) => { if (!cat) goodsOpen = /** @type {HTMLDetailsElement} */ (e.currentTarget).open; } },
        h('summary', null, `${key || '候補なし'}（${rows.length}件・${formatYen(-rows.reduce((s, t) => s + t.amount, 0))}）`),
        cat
          ? [
              h('div', { class: 'actions left' }, h('button', { class: 'primary', onclick: () => applyAll(key, cat, rows) }, `${rows.length}件をこの分類にする`)),
              h('ul', { class: 'review-list goods' }, rows.map((t) => h('li', null, h('button', { class: 'row-link', onclick: () => editTx(ctx, t) }, h('span', { class: 'row-text' }, itemName(t)), h('span', { class: 'row-value' }, formatYen(-t.amount), icon('chevron')))))),
            ]
          : goodsPicker(ctx, rows, applyAll),
      ),
    ),
  );
}

/** RTK 行を PayPay チャージに手動で対応付ける。 @param {Ctx} ctx @param {Tx} m */
function linkCharge(ctx, m) {
  const L = ctx.state.ledger;
  const usedPp = new Set(L.transactions.filter((t) => t.source === 'mf' && t.kind === 'transfer' && t.linkedId).map((t) => t.linkedId));
  const cands = L.transactions
    .filter((t) => t.source === 'paypay' && t.origType === 'チャージ' && !usedPp.has(t.id))
    .map((t) => ({ t, d: Math.abs(Date.parse(t.date) - Date.parse(m.date)) / 86400000, same: t.amount === -m.amount }))
    .filter((x) => x.d <= 31)
    .sort((a, b) => Number(b.same) - Number(a.same) || a.d - b.d)
    .slice(0, 30);
  dialog(`${m.date} ${m.description} ${formatYen(-m.amount)}`, (close) =>
    h(
      'div',
      null,
      cands.length ? h('p', null, '対応する PayPay チャージを選んでください（前後31日以内、未対応のもの）。') : h('p', null, '前後31日以内に未対応の PayPay チャージがありません。'),
      h(
        'ul',
        { class: 'pick-list' },
        cands.map(({ t, same }) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                onclick: async () => {
                  close();
                  await ctx.saveUser({ ...ctx.state.user, links: [...ctx.state.user.links.filter((l) => l.mfId !== m.id), { mfId: m.id, ppId: t.id }] });
                },
              },
              `${t.date} ${t.time ?? ''} ${t.description} ${formatYen(t.amount)}${same ? '（同額）' : ''}`,
            ),
          ),
        ),
      ),
      h('div', { class: 'actions' }, h('button', { onclick: () => close() }, '閉じる')),
    ),
  );
}

// ======================= データ（取り込み・バックアップ） =======================
/** @param {Ctx} ctx */
function data(ctx) {
  const L = ctx.state.ledger;
  const picker = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'file',
      multiple: true,
      accept: '.json,.csv,application/json,text/csv',
      class: 'visually-hidden',
      id: 'file-input',
      onchange: async () => {
        const files = [...(picker.files ?? [])];
        picker.value = '';
        await ctx.importTexts(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
      },
    })
  );
  const pw = /** @type {HTMLInputElement} */ (h('input', { type: 'password', autocomplete: 'new-password', placeholder: '空欄なら暗号化しない' }));
  const kindLabel = { 'mf-transactions': 'マネフォ明細', 'mf-balances': 'マネフォ残高', 'mf-summaries': 'マネフォ月別集計', 'mf-holdings': 'マネフォ保有資産', 'paypay-csv': 'PayPay 取引履歴', error: '読み込みエラー' };
  const userEdits = Object.keys(ctx.state.user.dict).length + Object.keys(ctx.state.user.overrides).length + ctx.state.user.links.length + Object.keys(ctx.state.user.kindOverrides).length;
  return h(
    'div',
    { class: 'stack' },
    card(
      '取り込み',
      h('p', null, 'マネーフォワードの JSON（mf-*.json）と PayPay の取引履歴 CSV（paypay-*.csv）を選んでください。まとめて選択でき、同じファイルを何度取り込んでも重複しません。'),
      h('label', { class: 'dropzone', for: 'file-input', tabindex: 0, onkeydown: (/** @type {KeyboardEvent} */ e) => (e.key === 'Enter' || e.key === ' ') && picker.click() }, h('strong', null, 'ファイルを選択'), h('span', null, 'またはここにドラッグ＆ドロップ'), picker),
      h('p', { class: 'hint' }, '明細と残高はこの端末のブラウザ内（IndexedDB）にのみ保存され、外部には送信されません。Android ではファイルアプリや PayPay の「共有」からこのアプリを選んで取り込むこともできます（ホーム画面に追加した場合）。'),
    ),
    driveCard(ctx),
    driveSaveCard(ctx),
    card(
      `取り込み済みファイル（${ctx.state.files.length}）`,
      h(
        'p',
        { class: 'hint' },
        `明細 ${L.transactions.length}件`,
        L.coverage.mf ? `／マネフォ ${L.coverage.mf.from}〜${L.coverage.mf.to}` : '',
        L.coverage.paypayMonths.size ? `／PayPay ${[...L.coverage.paypayMonths].sort()[0]}〜${[...L.coverage.paypayMonths].sort().at(-1)}（${L.coverage.paypayMonths.size}か月）` : '',
      ),
      h('details', { class: 'table-toggle' }, h('summary', null, 'ファイル一覧を見る・削除する'),
      h(
        'div',
        { class: 'table-scroll' },
        h(
          'table',
          null,
          h('thead', null, h('tr', null, ['ファイル名', '種類', '件数', '取り込み日時', ''].map((x) => h('th', null, x)))),
          h(
            'tbody',
            null,
            [...L.files]
              .sort((a, b) => a.file.name.localeCompare(b.file.name, 'ja', { numeric: true }) || b.file.seq - a.file.seq)
              .map((f) =>
                h(
                  'tr',
                  null,
                  h('td', null, f.file.name),
                  h('td', null, kindLabel[/** @type {keyof typeof kindLabel} */ (f.kind)] ?? f.kind, f.error ? h('div', { class: 'error' }, f.error) : null),
                  h('td', { class: 'num' }, String(f.count)),
                  h('td', null, new Date(f.file.importedAt).toLocaleString('ja-JP')),
                  h(
                    'td',
                    null,
                    h(
                      'button',
                      {
                        class: 'small',
                        onclick: async () => {
                          if (await ctx.confirmDialog('ファイルの削除', `「${f.file.name}」をこの端末から削除します。明細は他のファイルにも含まれていれば残ります。`, '削除')) await ctx.removeFile(f.file.id);
                        },
                      },
                      '削除',
                    ),
                  ),
                ),
              ),
          ),
        ),
      )),
    ),
    L.log.length ? card('取り込みログ', h('details', { class: 'table-toggle' }, h('summary', null, `${L.log.length}件のログを見る`), h('ul', { class: 'log' }, L.log.map((l) => h('li', null, l.message))))) : null,
    card(
      'バックアップ',
      h('p', { class: 'warn' }, h('span', { 'aria-hidden': 'true' }, '▲ '), 'バックアップファイルには家計データ（明細・残高）がすべて含まれます。保存先と共有に注意してください。パスワードを設定すると暗号化（AES-256-GCM）して書き出します。'),
      h('label', null, 'パスワード（任意）', pw),
      h(
        'div',
        { class: 'actions left' },
        h(
          'button',
          {
            class: 'primary',
            onclick: async () => {
              const text = await makeBackup(
                { files: ctx.state.files, kv: { user: ctx.state.user, budgets: ctx.state.budgets, settings: ctx.state.settings } },
                pw.value || undefined,
              );
              download(`kakeibo-backup-${localToday()}${pw.value ? '-encrypted' : ''}.json`, text, 'application/json');
              pw.value = '';
              toast('バックアップを書き出しました');
            },
          },
          'バックアップを書き出す',
        ),
      ),
      h('p', { class: 'hint' }, `復元はバックアップファイルを「取り込み」で選ぶだけです。手動の修正（カテゴリ辞書・対応付けなど ${userEdits}件）と予算も含まれます。`),
    ),
    card(
      'すべてのデータを削除',
      h('p', null, 'この端末に保存した取り込みファイル・修正・予算をすべて削除します。'),
      h(
        'button',
        {
          class: 'danger',
          onclick: async () => {
            if (await ctx.confirmDialog('すべて削除', 'この端末の家計データをすべて削除します。元に戻せません。', 'すべて削除')) {
              await ctx.clearEverything();
              toast('すべてのデータを削除しました');
            }
          },
        },
        'すべて削除',
      ),
    ),
  );
}

/** 保存していない変更が長く残っているときの知らせ。 @param {Ctx} ctx */
function saveNotice(ctx) {
  if (!ctx.saveNeedsAttention()) return null;
  return h('button', { class: 'notice', onclick: () => ctx.startDriveSave() }, h('span', null, ctx.state.save.conflict ? 'Drive に別の端末の保存があります' : `分類などの未保存の変更 ${ctx.unsavedCount()}件`), h('span', null, ctx.state.save.conflict ? '確認する' : '保存する'));
}

/** 分類などの Drive への自動保存。 @param {Ctx} ctx */
function driveSaveCard(ctx) {
  const on = !!ctx.state.settings.driveSave;
  const s = ctx.state.save;
  const n = on ? ctx.unsavedCount() : 0;
  return card(
    '分類などを Drive に自動保存',
    h('p', null, 'カテゴリの分類、明細ごとの手直し、メモ、対応付け、固定費・一度きりの指定、大きな支払いの予定、サブスク、ローン、目標金額を保存します。明細や残高は含みません。'),
    on
      ? h('p', null, s.conflict ? '▲ Drive に別の端末の保存があります。「今すぐ保存」を押すと、どちらを使うか選べます。' : `前回の保存：${s.at ? new Date(s.at).toLocaleString('ja-JP') : 'まだありません'}${n ? `／未保存の変更 ${n}件` : '／すべて保存済み'}`)
      : null,
    h(
      'div',
      { class: 'actions left' },
      h('button', { class: 'primary', disabled: !ctx.clientId(), onclick: () => ctx.startDriveSave() }, on ? '今すぐ保存' : '自動保存を始める'),
      h('button', { disabled: !ctx.clientId(), onclick: () => ctx.restoreFromDrive() }, 'Drive から復元'),
      on ? h('button', { onclick: () => ctx.saveSettings({ ...ctx.state.settings, driveSave: false }) }, '自動保存をやめる') : null,
    ),
    h('p', { class: 'hint' }, `「Drive から取り込む」を押したときと、その後のログインが有効な間（約1時間）に変更したときに保存します。アプリを閉じている間は保存されません。保存先はマイドライブの「${CONFIG.driveSaveFolderName}」で、最新版と月ごとの控え12か月分を残します。`),
    h('p', { class: 'hint' }, '書き込みの許可（drive.file）は、このアプリが作ったファイルだけに限られます。'),
  );
}

/** Google Drive からの取り込み設定と実行。 @param {Ctx} ctx */
function driveCard(ctx) {
  const st = ctx.state.settings;
  const fromCode = !!CONFIG.googleClientId;
  const idInput = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: st.googleClientId ?? '', placeholder: '〜.apps.googleusercontent.com', autocomplete: 'off', spellcheck: false }));
  const folderInput = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: st.driveFolderId ?? '', placeholder: `空欄ならフォルダ名「${CONFIG.driveFolderName}」で探す`, autocomplete: 'off', spellcheck: false }));
  const seen = Object.keys(st.driveSeen ?? {}).length;
  return card(
    'Google Drive から取り込み',
    h('p', null, `Drive のフォルダ「${CONFIG.driveFolderName}」にある mf-*.json と paypay-*.csv のうち、新しく追加・更新されたものだけを取り込みます。`),
    h(
      'div',
      { class: 'actions left' },
      h('button', { class: 'primary', disabled: !ctx.clientId(), onclick: () => ctx.syncDrive() }, 'Drive から取り込む'),
      ctx.driveSignedIn() ? h('button', { onclick: () => ctx.signOutDrive() }, 'ログアウト（許可を取り消す）') : null,
    ),
    h('p', { class: 'hint' }, st.driveSyncedAt ? `前回: ${new Date(st.driveSyncedAt).toLocaleString('ja-JP')}（取り込み済み ${seen}ファイル）` : 'まだ Drive から取り込んでいません。'),
    h('p', { class: 'hint' }, '取り込みは読み取り専用（drive.readonly）で、許可はこの画面を開いている間だけ有効です（保存しません）。Drive から読み込んだ内容は、手動取り込みと同じくこの端末内にだけ保存されます。'),
    h(
      'details',
      { open: !ctx.clientId() },
      h('summary', null, '設定'),
      h(
        'form',
        {
          class: 'settings-form',
          onsubmit: async (/** @type {Event} */ e) => {
            e.preventDefault();
            const id = idInput.value.trim();
            if (id && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
              toast('クライアント ID の形式が正しくありません（〜.apps.googleusercontent.com）', 'error');
              return;
            }
            const folder = folderInput.value.trim();
            if (folder && !/^[\w-]{10,}$/.test(folder)) {
              toast('フォルダ ID の形式が正しくありません', 'error');
              return;
            }
            const changedFolder = (st.driveFolderId ?? '') !== folder;
            await ctx.saveSettings({ ...st, googleClientId: id || undefined, driveFolderId: folder || undefined, ...(changedFolder ? { driveSeen: {} } : {}) });
            toast('設定を保存しました');
          },
        },
        fromCode
          ? h('p', { class: 'hint' }, 'OAuth クライアント ID はアプリに設定済みです。')
          : h('label', null, 'OAuth クライアント ID（Google Cloud で作成したウェブアプリ用）', idInput),
        h('label', null, 'フォルダ ID（任意）', folderInput),
        h('div', { class: 'actions left' }, h('button', { type: 'submit' }, '保存'), h('button', { type: 'button', disabled: !ctx.clientId(), onclick: () => ctx.syncDrive(true) }, 'すべて読み込み直す')),
        h('p', { class: 'hint' }, 'アプリで削除したファイルも、Drive に残っていればもう一度取り込みます。'),
      ),
    ),
  );
}

/** @type {Record<string, (ctx: Ctx) => Node>} */
export const views = { '': lookback, spend: analysis, tx: transactions, accounts, calendar, stores, paypay: stores, budget, fixed, review, data, assets, more, uncat, oneoff, excluded, ai: aiPage, plan: planPage, goal: goalPage };
