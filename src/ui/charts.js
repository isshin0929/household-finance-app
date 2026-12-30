// @ts-check
/**
 * 自前 SVG グラフ（外部ライブラリなし）。色は CSS 変数（--series-N 等）で指定し、ライト/ダークを CSS 側で切り替える。
 */
import { h, s } from './dom.js';
import { formatYen } from '../core/util.js';

/** @param {number} n */
function compactYen(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e8) return `${sign}${(a / 1e8).toFixed(a >= 1e9 ? 0 : 1)}億`;
  if (a >= 1e4) return `${sign}${Math.round(a / 1e4).toLocaleString('ja-JP')}万`;
  return `${sign}${Math.round(a).toLocaleString('ja-JP')}`;
}

/** きりのよい目盛り。 @param {number} min @param {number} max @param {number} count */
function niceTicks(min, max, count = 4) {
  if (min === max) max = min + 1;
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= step0) ?? step0;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v));
  return ticks;
}

/** 共通ツールチップ。 */
function tooltipLayer() {
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  /** @param {number} x @param {number} y @param {(string|Node)[]} lines */
  const show = (x, y, lines) => {
    tip.replaceChildren(...lines.map((l) => (typeof l === 'string' ? h('div', null, l) : l)));
    tip.hidden = false;
    const host = /** @type {HTMLElement} */ (tip.parentElement);
    const w = host.clientWidth;
    tip.style.left = `${Math.min(Math.max(x + 12, 4), Math.max(4, w - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.max(y - tip.offsetHeight - 8, 0)}px`;
  };
  const hide = () => {
    tip.hidden = true;
  };
  return { tip, show, hide };
}

/** @param {string} color @param {string} label */
function swatchLine(color, label) {
  return h('div', { class: 'tip-row' }, h('span', { class: 'sw', style: { background: color } }), label);
}

/**
 * 折れ線の各点の横位置（0〜1）。日付があれば実際の間隔、なければ等間隔。
 * @param {number} n @param {string[]} [dates] YYYY-MM-DD（昇順）
 * @returns {number[]}
 */
export function linePositions(n, dates) {
  if (n <= 1) return Array(n).fill(0.5);
  if (dates) {
    const t = dates.map((d) => Date.parse(`${d}T00:00:00Z`));
    const span = t[n - 1] - t[0];
    if (span > 0) return t.map((x) => (x - t[0]) / span);
  }
  return Array.from({ length: n }, (_, i) => i / (n - 1));
}

/** 横位置に最も近い点の番号。 @param {number[]} pos @param {number} x 0〜1 */
export function nearestIndex(pos, x) {
  let best = 0;
  for (let i = 1; i < pos.length; i++) if (Math.abs(pos[i] - x) < Math.abs(pos[best] - x)) best = i;
  return best;
}

/**
 * 軸ラベルを付ける点を、重ならないように選ぶ（最後の点は必ず含め、同じ文字のラベルは1つだけ）。
 * @param {number[]} pos @param {string[]} labels @param {number} [count] 最大の数
 * @returns {number[]}
 */
export function spacedTicks(pos, labels, count = 6) {
  /** @type {number[]} */
  const out = [];
  const gap = 1 / count;
  for (let i = pos.length - 1; i >= 0; i--) {
    const prev = out[out.length - 1];
    if (prev === undefined || (pos[prev] - pos[i] >= gap - 1e-9 && labels[i] !== labels[prev])) out.push(i);
  }
  return out.reverse();
}

/**
 * 折れ線グラフ（時系列）。
 * @param {object} o
 * @param {string[]} o.labels       x 軸ラベル（日付など）
 * @param {string[]} [o.dates]      各点の日付 YYYY-MM-DD（昇順）。指定すると、横の位置を実際の日付の間隔にする
 * @param {{name: string, color: string, values: (number|null)[]}[]} o.series
 * @param {string} o.title          スクリーンリーダー向け
 * @param {number} [o.height]
 * @param {number} [o.width]       viewBox の幅（小さくすると文字が相対的に大きくなる）
 * @param {boolean} [o.area]       線の下を塗る
 * @param {{index: number, label: string}[]} [o.marks]  縦の点線で印を付ける位置（口座の連携の変化など）
 */
export function lineChart(o) {
  const W = o.width ?? 640;
  const H = o.height ?? 240;
  const pad = { l: 52, r: 12, t: 12, b: 28 };
  const all = o.series.flatMap((x) => x.values.filter((v) => v != null)).map(Number);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(...all, 1));
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const n = o.labels.length;
  const pos = linePositions(n, o.dates); // 0〜1
  const X = (/** @type {number} */ i) => pad.l + pos[i] * (W - pad.l - pad.r);
  const Y = (/** @type {number} */ v) => pad.t + ((y1 - v) * (H - pad.t - pad.b)) / (y1 - y0);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': o.title });
  for (const t of ticks) {
    svg.append(s('line', { x1: pad.l, x2: W - pad.r, y1: Y(t), y2: Y(t), class: t === 0 ? 'axis' : 'grid' }));
    svg.append(s('text', { x: pad.l - 6, y: Y(t) + 4, class: 'tick', 'text-anchor': 'end' }, compactYen(t)));
  }
  const every = Math.max(1, Math.ceil(n / 7));
  const ticksAt = o.dates ? new Set(spacedTicks(pos, o.labels)) : null;
  o.labels.forEach((l, i) => {
    if (ticksAt ? ticksAt.has(i) : i % every === 0 || i === n - 1) svg.append(s('text', { x: X(i), y: H - 8, class: 'tick', 'text-anchor': 'middle' }, l));
  });
  for (const sr of o.series) {
    let d = '';
    sr.values.forEach((v, i) => {
      if (v == null) return;
      d += `${d ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
    });
    if (o.area && d) {
      const id = `g${Math.random().toString(36).slice(2, 9)}`;
      svg.append(
        s('defs', null, s('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' }, s('stop', { offset: '0', style: { stopColor: sr.color, stopOpacity: '0.28' } }), s('stop', { offset: '1', style: { stopColor: sr.color, stopOpacity: '0' } }))),
      );
      const xs = sr.values.map((v, i) => (v == null ? null : X(i))).filter((x) => x != null);
      svg.append(s('path', { d: `${d}L${Number(xs[xs.length - 1]).toFixed(1)},${Y(y0).toFixed(1)}L${Number(xs[0]).toFixed(1)},${Y(y0).toFixed(1)}Z`, class: 'area', style: { fill: `url(#${id})` } }));
    }
    svg.append(s('path', { d, class: 'line', style: { stroke: sr.color } }));
    sr.values.forEach((v, i) => {
      if (v != null && n <= 40 && (!o.area || i === n - 1)) svg.append(s('circle', { cx: X(i), cy: Y(v), r: o.area ? 4 : 3, class: 'dot', style: { fill: sr.color } }));
    });
  }
  for (const m of o.marks ?? []) {
    const x = X(m.index);
    svg.append(s('line', { x1: x, x2: x, y1: pad.t, y2: H - pad.b, class: 'mark-line' }));
    svg.append(s('path', { d: `M${(x - 5).toFixed(1)},${pad.t - 2}L${(x + 5).toFixed(1)},${pad.t - 2}L${x.toFixed(1)},${pad.t + 6}Z`, class: 'mark-head' }));
    svg.append(s('text', { x: x + 4, y: pad.t + 16, class: 'mark-label' }, m.label));
  }
  const cross = s('line', { y1: pad.t, y2: H - pad.b, class: 'crosshair', visibility: 'hidden' });
  svg.append(cross);
  const wrap = h('div', { class: 'chart-wrap' }, svg);
  const { tip, show, hide } = tooltipLayer();
  wrap.append(tip);
  const hit = s('rect', { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: H - pad.t - pad.b, class: 'hit' });
  svg.append(hit);
  const move = (/** @type {PointerEvent} */ e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = nearestIndex(pos, (px - pad.l) / (W - pad.l - pad.r));
    cross.setAttribute('x1', String(X(i)));
    cross.setAttribute('x2', String(X(i)));
    cross.setAttribute('visibility', 'visible');
    show((X(i) / W) * r.width, e.clientY - r.top, [
      h('strong', null, o.dates ? o.dates[i].replace(/-/g, '/') : o.labels[i]),
      ...o.series.map((sr) => swatchLine(sr.color, `${sr.name} ${sr.values[i] == null ? '—' : formatYen(/** @type {number} */ (sr.values[i]))}`)),
    ]);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    hide();
  });
  return h('figure', { class: 'figure' }, o.series.length > 1 ? legend(o.series) : null, wrap);
}

/** @param {{name: string, color: string}[]} items */
export function legend(items) {
  return h('div', { class: 'legend' }, items.map((i) => h('span', { class: 'legend-item' }, h('span', { class: 'sw', style: { background: i.color } }), i.name)));
}

/**
 * 縦棒グラフ（グループ）。
 * @param {object} o
 * @param {string[]} o.labels
 * @param {{name: string, color: string, values: number[]}[]} o.series
 * @param {string} o.title
 * @param {number} [o.height]
 * @param {(i: number) => void} [o.onSelect]
 * @param {number} [o.width]
 * @param {boolean} [o.stacked]  系列を積み上げる（値は0以上）
 */
export function barChart(o) {
  const W = o.width ?? 640;
  const H = o.height ?? 240;
  const pad = { l: 52, r: 8, t: 12, b: 28 };
  const all = o.stacked ? o.labels.map((_, i) => o.series.reduce((a, sr) => a + Math.max(0, sr.values[i] ?? 0), 0)) : o.series.flatMap((x) => x.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(...all, 1));
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const n = o.labels.length;
  const band = (W - pad.l - pad.r) / Math.max(1, n);
  const gap = 2;
  const lanes = o.stacked ? 1 : o.series.length;
  const barW = Math.max(2, Math.min(28, (band * 0.72 - gap * (lanes - 1)) / lanes));
  const Y = (/** @type {number} */ v) => pad.t + ((y1 - v) * (H - pad.t - pad.b)) / (y1 - y0);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': o.title });
  for (const t of ticks) {
    svg.append(s('line', { x1: pad.l, x2: W - pad.r, y1: Y(t), y2: Y(t), class: t === 0 ? 'axis' : 'grid' }));
    svg.append(s('text', { x: pad.l - 6, y: Y(t) + 4, class: 'tick', 'text-anchor': 'end' }, compactYen(t)));
  }
  const wrap = h('div', { class: 'chart-wrap' }, svg);
  const { tip, show, hide } = tooltipLayer();
  wrap.append(tip);
  const fit = Math.max(1, Math.floor((W - pad.l - pad.r) / (Math.max(...o.labels.map((l) => l.length)) * 7 + 10)));
  const every = Math.max(1, Math.ceil(n / fit));
  o.labels.forEach((l, i) => {
    const groupW = barW * lanes + gap * (lanes - 1);
    const gx = pad.l + band * i + (band - groupW) / 2;
    if (o.stacked) {
      let acc = 0;
      const vis = o.series.filter((sr) => (sr.values[i] ?? 0) > 0);
      vis.forEach((sr, j) => {
        const v = sr.values[i] ?? 0;
        const top = Y(acc + v);
        const bot = Y(acc);
        acc += v;
        const isTop = j === vis.length - 1;
        svg.append(s('path', { d: isTop ? roundedBar(gx, top, barW, Math.max(0.5, bot - top), true) : `M${gx},${top}H${gx + barW}V${bot}H${gx}Z`, class: 'bar', style: { fill: sr.color } }));
      });
    } else o.series.forEach((sr, j) => {
      const v = sr.values[i] ?? 0;
      const top = Y(Math.max(0, v));
      const bot = Y(Math.min(0, v));
      svg.append(s('path', { d: roundedBar(gx + j * (barW + gap), top, barW, Math.max(0.5, bot - top), v >= 0), class: 'bar', style: { fill: sr.color } }));
    });
    if (i % every === 0) svg.append(s('text', { x: pad.l + band * i + band / 2, y: H - 8, class: 'tick', 'text-anchor': 'middle' }, l));
    const hit = s('rect', { x: pad.l + band * i, y: pad.t, width: band, height: H - pad.t - pad.b, class: 'hit' + (o.onSelect ? ' clickable' : '') });
    const move = (/** @type {PointerEvent} */ e) => {
      const r = svg.getBoundingClientRect();
      show(((pad.l + band * i + band / 2) / W) * r.width, e.clientY - r.top, [h('strong', null, l), ...o.series.filter((sr) => !o.stacked || (sr.values[i] ?? 0) > 0).map((sr) => swatchLine(sr.color, `${sr.name} ${formatYen(sr.values[i] ?? 0)}`))]);
    };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerleave', hide);
    if (o.onSelect) hit.addEventListener('click', () => o.onSelect?.(i));
    svg.append(hit);
  });
  return h('figure', { class: 'figure' }, o.series.length > 1 ? legend(o.series) : null, wrap);
}

/** 先端だけ角丸（4px）の棒。 @param {number} x @param {number} y @param {number} w @param {number} hgt @param {boolean} up */
function roundedBar(x, y, w, hgt, up) {
  const r = Math.min(4, w / 2, hgt);
  if (up) return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  return `M${x},${y}V${y + hgt - r}Q${x},${y + hgt} ${x + r},${y + hgt}H${x + w - r}Q${x + w},${y + hgt} ${x + w},${y + hgt - r}V${y}Z`;
}

/**
 * ドーナツ（構成比）。8色を超える分は「その他」にまとめる。
 * @param {object} o
 * @param {{name: string, value: number, color?: string}[]} o.items  大きい順（color を指定すればその色）
 * @param {string} o.title
 * @param {(name: string) => void} [o.onSelect]
 * @param {boolean} [o.legend]  false で凡例を出さない（別に一覧を出すとき）
 * @param {boolean} [o.labels]  円の外側にカテゴリ名と割合を書く
 */
export function donut(o) {
  const MAX = 7;
  const items = o.items.filter((i) => i.value > 0);
  const top = items.slice(0, MAX);
  const restItems = items.slice(MAX);
  const rest = restItems.reduce((a, b) => a + b.value, 0);
  /** @type {{name: string, value: number, color: string, isRest: boolean}[]} */
  const parts = top.map((p, i) => ({ ...p, color: p.color ?? `var(--series-${(i % 8) + 1})`, isRest: false }));
  if (rest > 0) parts.push({ name: o.labels ? `ほか${restItems.length}件` : 'その他', value: rest, color: 'var(--other)', isRest: true });
  const total = parts.reduce((a, b) => a + b.value, 0);
  const R = o.labels ? 72 : 80;
  const r0 = o.labels ? 46 : 52;
  const svg = s('svg', { viewBox: o.labels ? '-180 -125 360 250' : '-100 -100 200 200', class: `chart donut${o.labels ? ' labeled' : ''}`, role: 'img', 'aria-label': o.title });
  const wrap = h('div', { class: 'chart-wrap donut-wrap' }, svg);
  const { tip, show, hide } = tooltipLayer();
  wrap.append(tip);
  /** @type {{side: number, y: number, ax: number, ay: number, p: typeof parts[number], frac: number}[]} */
  const labels = [];
  let a = -Math.PI / 2;
  parts.forEach((p) => {
    const frac = p.value / total;
    const a2 = a + frac * Math.PI * 2;
    const clickable = o.onSelect && !p.isRest;
    const path = s('path', { d: arc(R, r0, a, a2), class: 'slice' + (clickable ? ' clickable' : ''), style: { fill: p.color } });
    path.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      show(e.clientX - r.left, e.clientY - r.top, [h('strong', null, p.name), `${formatYen(p.value)}（${(frac * 100).toFixed(1)}%）`]);
    });
    path.addEventListener('pointerleave', hide);
    if (clickable) path.addEventListener('click', () => o.onSelect?.(p.name));
    svg.append(path);
    if (o.labels && frac >= 0.025) {
      const mid = (a + a2) / 2;
      const ax = Math.cos(mid) * (R + 3);
      const ay = Math.sin(mid) * (R + 3);
      labels.push({ side: ax >= 0 ? 1 : -1, y: Math.sin(mid) * (R + 18), ax, ay, p, frac });
    }
    a = a2;
  });
  // 左右それぞれ、ラベルが重ならないよう縦に並べ直す
  const GAP = 29;
  for (const side of [1, -1]) {
    const col = labels.filter((l) => l.side === side).sort((x, y) => x.y - y.y);
    for (let i = 1; i < col.length; i++) col[i].y = Math.max(col[i].y, col[i - 1].y + GAP);
    const over = col.length ? col[col.length - 1].y - 108 : 0;
    if (over > 0) for (const l of col) l.y -= over;
    for (let i = col.length - 2; i >= 0; i--) col[i].y = Math.min(col[i].y, col[i + 1].y - GAP);
  }
  for (const l of labels) {
    const ex = l.side * (R + 14);
    const tx = l.side * (R + 20);
    svg.append(s('polyline', { points: `${l.ax.toFixed(1)},${l.ay.toFixed(1)} ${ex},${l.y.toFixed(1)} ${tx - l.side * 2},${l.y.toFixed(1)}`, class: 'donut-leader', style: { stroke: l.p.color } }));
    const anchor = l.side > 0 ? 'start' : 'end';
    svg.append(s('text', { x: tx, y: l.y - 1, 'text-anchor': anchor, class: 'donut-name' }, l.p.name));
    svg.append(s('text', { x: tx, y: l.y + 12, 'text-anchor': anchor, class: 'donut-pct' }, `${(l.frac * 100).toFixed(l.frac < 0.1 ? 1 : 0)}%`));
  }
  svg.append(s('text', { x: 0, y: -4, 'text-anchor': 'middle', class: 'donut-label' }, '合計'));
  svg.append(s('text', { x: 0, y: 16, 'text-anchor': 'middle', class: 'donut-value' }, compactYen(total)));
  const list = h(
    'ul',
    { class: 'donut-legend' },
    parts.map((p) =>
      h(
        'li',
        null,
        h('span', { class: 'sw', style: { background: p.color } }),
        h('span', { class: 'name' }, p.name),
        h('span', { class: 'num' }, formatYen(p.value)),
        h('span', { class: 'pct' }, `${((p.value / total) * 100).toFixed(1)}%`),
      ),
    ),
  );
  return h('figure', { class: `figure donut-fig${o.legend === false ? ' solo' : ''}` }, wrap, o.legend === false ? null : list);
}

/** @param {number} R @param {number} r0 @param {number} a1 @param {number} a2 */
function arc(R, r0, a1, a2) {
  const gapA = 0.02; // 区切りの隙間
  if (a2 - a1 > gapA * 2) {
    a1 += gapA / 2;
    a2 -= gapA / 2;
  }
  if (a2 - a1 >= Math.PI * 2 - 0.001) a2 = a1 + Math.PI * 2 - 0.001;
  const large = a2 - a1 > Math.PI ? 1 : 0;
  const p = (/** @type {number} */ r, /** @type {number} */ t) => `${(r * Math.cos(t)).toFixed(2)},${(r * Math.sin(t)).toFixed(2)}`;
  return `M${p(R, a1)}A${R},${R} 0 ${large} 1 ${p(R, a2)}L${p(r0, a2)}A${r0},${r0} 0 ${large} 0 ${p(r0, a1)}Z`;
}

/**
 * 横棒ランキング（HTML、値ラベル付き）。
 * @param {{name: string, value: number, sub?: string, onClick?: () => void}[]} items
 * @param {string} [color]
 */
export function hbars(items, color = 'var(--series-1)') {
  const max = Math.max(...items.map((i) => i.value), 1);
  return h(
    'ol',
    { class: 'hbars' },
    items.map((i) =>
      h(
        'li',
        { class: i.onClick ? 'clickable' : null, onclick: i.onClick ?? null, tabindex: i.onClick ? 0 : null },
        h('div', { class: 'hbar-head' }, h('span', { class: 'name' }, i.name), h('span', { class: 'num' }, formatYen(i.value))),
        h('div', { class: 'hbar-track' }, h('div', { class: 'hbar-fill', style: { width: `${(i.value / max) * 100}%`, background: color } })),
        i.sub ? h('div', { class: 'hbar-sub' }, i.sub) : null,
      ),
    ),
  );
}

/**
 * 進捗バー（予算消化率）。状態色はアイコン＋ラベルと併用する。
 * @param {number} rate
 */
export function meter(rate) {
  const state = rate >= 1 ? 'critical' : rate >= 0.8 ? 'warning' : 'good';
  const label = rate >= 1 ? '超過' : rate >= 0.8 ? '注意' : '順調';
  const icon = rate >= 1 ? '!' : rate >= 0.8 ? '▲' : '✓';
  return h(
    'div',
    { class: `meter ${state}` },
    h('div', { class: 'meter-track' }, h('div', { class: 'meter-fill', style: { width: `${Math.min(100, rate * 100)}%` } })),
    h('span', { class: 'meter-label' }, h('span', { class: 'meter-icon', 'aria-hidden': 'true' }, icon), `${label} ${(rate * 100).toFixed(0)}%`),
  );
}
