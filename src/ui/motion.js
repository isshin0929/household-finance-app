// @ts-check
/**
 * 手触りのための小さな動き：数字のカウントアップ、画面の入り方、指についてくるスワイプ、引いて更新。
 * 端末で「視差効果を減らす」が設定されていれば、動きは出さない（操作はそのまま使える）。
 */
import { h } from './dom.js';

/** 動きを減らす設定か */
export function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** 前回表示した数値（カウントアップの起点） @type {Map<string, number>} */
const lastValues = new Map();
/**
 * 数字を前回の値から新しい値へ動かして表示する。
 * @param {HTMLElement} el 表示先（textContent を書き換える）
 * @param {string} key 前回値を覚えるキー
 * @param {number} to
 * @param {(n: number) => string} fmt
 */
export function countUp(el, key, to, fmt) {
  const from = lastValues.get(key);
  lastValues.set(key, to);
  el.textContent = fmt(to);
  if (from == null || from === to || reducedMotion()) return;
  const t0 = performance.now();
  const dur = 280;
  el.textContent = fmt(from);
  const step = (/** @type {number} */ now) => {
    const k = Math.min(1, (now - t0) / dur);
    const e = 1 - (1 - k) ** 3;
    el.textContent = fmt(Math.round(from + (to - from) * e));
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** 次の描画で使う入り方：-1 = 左から（前の期間）、1 = 右から（次の期間）、0 = フェード @type {-1|0|1|null} */
let nextEnter = null;
/** @param {-1|0|1} dir */
export function setEnter(dir) {
  nextEnter = dir;
}
/**
 * 画面の入り方を付ける。同じ画面の再描画（保存・切り替え）では、指定がなければ動かさない。
 * @param {HTMLElement} main @param {boolean} samePath
 */
export function playEnter(main, samePath) {
  const dir = nextEnter ?? (samePath ? null : 0);
  nextEnter = null;
  if (dir == null || reducedMotion()) return;
  // 期間の移動は中身だけを横から、画面の移動は全体を薄くフェード
  const el = dir === 0 ? main : /** @type {HTMLElement} */ (main.querySelector('.swipe-body') ?? main);
  el.classList.remove('enter-fade', 'enter-left', 'enter-right');
  void el.offsetWidth; // アニメーションを最初から
  el.classList.add(dir === 0 ? 'enter-fade' : dir < 0 ? 'enter-left' : 'enter-right');
}
/** 期間を移った直後の描画か（円グラフの伸びる演出を出さないため） */
export function enteringBySwipe() {
  return nextEnter === -1 || nextEnter === 1;
}

/**
 * 横スワイプで前後の期間へ。指の動きには少しだけ（抵抗をつけて）ついてきて、
 * 移れる距離まで引くと、上の期間表示が移り先の名前に変わる。離すと新しい期間が短く入ってくる。
 * 端の期間ではほとんど動かない。
 * @param {HTMLElement} el 指の動きを受け取る要素
 * @param {{move: HTMLElement, label: HTMLElement|null, canGo: (dir: -1|1) => boolean, peek: (dir: -1|1) => string, onCommit: (dir: -1|1) => void}} o
 *   move = 動かす要素（固定表示の期間バーは含めない）、label = 期間名の表示
 */
export function followSwipe(el, o) {
  el.classList.add('swipeable');
  const mv = o.move;
  const original = o.label?.textContent ?? '';
  const TH = 64; // 移ると判断する指の移動量
  /** @type {{x: number, y: number, t: number, lock: ''|'x'|'y'}|null} */
  let st = null;
  let mx = 0;
  /** @type {-1|1|0} */
  let ready = 0;
  const setX = (/** @type {number} */ x, anim = false) => {
    mv.style.transition = anim ? 'transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)' : '';
    mv.style.transform = x ? `translateX(${x}px)` : '';
  };
  const setReady = (/** @type {-1|1|0} */ dir) => {
    if (dir === ready || !o.label) return;
    ready = dir;
    o.label.textContent = dir ? o.peek(dir) : original;
    o.label.classList.toggle('peeking', !!dir);
  };
  el.addEventListener('touchstart', (e) => {
    const target = /** @type {Element} */ (e.target);
    st = e.touches.length === 1 && !target.closest('.table-scroll, input, select, textarea, .sheet, .period') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), lock: '' } : null;
    mx = 0;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!st) return;
    const dx = e.touches[0].clientX - st.x;
    const dy = e.touches[0].clientY - st.y;
    if (!st.lock) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      st.lock = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
    }
    if (st.lock !== 'x') return;
    mx = dx;
    const dir = dx > 0 ? -1 : 1;
    const can = o.canGo(dir);
    // 抵抗をつけて最大 56px まで（端の期間では 12px まで）
    const max = can ? 56 : 12;
    const d = Math.sign(dx) * max * (1 - Math.exp(-Math.abs(dx) / (max * 2.2)));
    setX(d);
    setReady(can && Math.abs(dx) >= TH ? dir : 0);
  }, { passive: true });
  const end = () => {
    if (!st) return;
    const fast = Date.now() - st.t < 220 && Math.abs(mx) > 45;
    const locked = st.lock === 'x';
    st = null;
    if (!locked) return;
    const dir = mx > 0 ? -1 : 1;
    if ((Math.abs(mx) >= TH || fast) && o.canGo(dir)) {
      mv.style.transition = '';
      mv.style.transform = '';
      o.onCommit(dir); // 新しい期間はすぐ描画し、入り方の動きだけで見せる
    } else {
      setReady(0);
      setX(0, true);
    }
  };
  el.addEventListener('touchend', end, { passive: true });
  el.addEventListener('touchcancel', end, { passive: true });
}

/**
 * 画面の一番上で下に引くと onRefresh を呼ぶ。引いている間は寸法線が伸びる。
 * @param {HTMLElement} el @param {() => Promise<void>|void} onRefresh
 */
export function pullToRefresh(el, onRefresh) {
  const ind = h('div', { class: 'ptr', 'aria-hidden': 'true' }, h('span', { class: 'ptr-line' }), h('span', { class: 'ptr-text' }, '下に引いて Drive から更新'));
  el.prepend(ind);
  const TH = 72;
  /** @type {{y: number, x: number}|null} */
  let st = null;
  let dy = 0;
  el.addEventListener('touchstart', (e) => {
    st = window.scrollY <= 0 && e.touches.length === 1 ? { y: e.touches[0].clientY, x: e.touches[0].clientX } : null;
    dy = 0;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!st) return;
    const my = e.touches[0].clientY - st.y;
    const mx = e.touches[0].clientX - st.x;
    if (my <= 0 || Math.abs(mx) > my || window.scrollY > 0) {
      dy = 0;
      ind.style.height = '';
      return;
    }
    dy = Math.min(110, my * 0.5);
    ind.style.height = `${dy}px`;
    ind.style.setProperty('--p', String(Math.min(1, dy / TH)));
    const ready = dy >= TH;
    ind.classList.toggle('ready', ready);
    /** @type {HTMLElement} */ (ind.lastChild).textContent = ready ? '離すと Drive から更新' : '下に引いて Drive から更新';
  }, { passive: true });
  el.addEventListener('touchend', () => {
    const go = st && dy >= TH;
    st = null;
    ind.classList.remove('ready');
    ind.style.height = '';
    if (go) onRefresh();
  }, { passive: true });
}

/**
 * 下から出るシート。下に引くか、外側を押すか、Esc で閉じる。
 * @param {string} title
 * @param {(close: () => void) => import('./dom.js').Child | import('./dom.js').Child[] | (import('./dom.js').Child | import('./dom.js').Child[])[]} body
 */
export function sheet(title, body) {
  closeSheet();
  const d = /** @type {HTMLDialogElement} */ (h('dialog', { class: 'sheet', 'aria-label': title }));
  const close = () => {
    if (!d.open) return;
    if (reducedMotion()) {
      d.close();
      d.remove();
      return;
    }
    d.classList.add('closing');
    window.setTimeout(() => {
      d.close();
      d.remove();
    }, 180);
  };
  const grip = h('div', { class: 'sheet-grip' }, h('span', { class: 'sheet-handle' }), h('h2', null, title), h('button', { class: 'icon-btn sheet-close', 'aria-label': '閉じる', onclick: close }, '×'));
  const content = h('div', { class: 'sheet-body' }, /** @type {any} */ (body(close)));
  d.append(grip, content);
  d.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  d.addEventListener('click', (e) => {
    if (e.target === d) close(); // 外側（背景）
  });
  /** @type {number|null} */
  let y0 = null;
  let dy = 0;
  grip.addEventListener('touchstart', (e) => {
    y0 = e.touches[0].clientY;
    dy = 0;
  }, { passive: true });
  grip.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    d.style.transition = '';
    d.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  grip.addEventListener('touchend', () => {
    y0 = null;
    if (dy > 90) close();
    else {
      d.style.transition = 'transform 0.18s ease-out';
      d.style.transform = '';
    }
  }, { passive: true });
  document.body.append(d);
  d.showModal();
  return close;
}
/** 開いているシートを閉じる（画面の再描画時）。 */
export function closeSheet() {
  for (const d of document.querySelectorAll('dialog.sheet')) {
    /** @type {HTMLDialogElement} */ (d).close();
    d.remove();
  }
}

/** Drive 取り込み中の表示（ヘッダー下で線が描かれていく）。 @param {boolean} on */
export function busyLine(on) {
  let el = document.getElementById('busy-line');
  if (on && !el) {
    el = h('div', { id: 'busy-line', class: 'busy-line', role: 'progressbar', 'aria-label': 'Drive から取り込み中' });
    document.querySelector('.app-header')?.append(el);
  } else if (!on && el) el.remove();
}
