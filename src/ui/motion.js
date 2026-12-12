// @ts-check
/**
 * 手触りのための小さな動き：振動、数字のカウントアップ、画面の入り方、指についてくるスワイプ、引いて更新。
 * 端末で「視差効果を減らす」が設定されていれば、動きは出さない（操作はそのまま使える）。
 */
import { h } from './dom.js';

/** 動きを減らす設定か */
export function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

let hapticsOn = true;
/** 振動の有無（設定）。 @param {boolean} on */
export function setHaptics(on) {
  hapticsOn = on;
}
/**
 * 短い振動（対応端末のみ。iPhone の Safari は非対応のため何も起きない）。
 * @param {'tick'|'success'|'warn'} [kind]
 */
export function haptic(kind = 'tick') {
  if (!hapticsOn || !('vibrate' in navigator)) return;
  try {
    navigator.vibrate(kind === 'success' ? [12, 40, 12] : kind === 'warn' ? [30] : 8);
  } catch {
    // 端末が拒否したときは何もしない
  }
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
 * 指についてくる横スワイプ。離したときに十分動いていれば onCommit(dir) を呼ぶ。
 * 端の期間ではゴムのように少しだけ動いて戻る。
 * @param {HTMLElement} el 指の動きを受け取る要素
 * @param {{move: HTMLElement, canGo: (dir: -1|1) => boolean, peek: (dir: -1|1) => string, onCommit: (dir: -1|1) => void}} o move = 実際に動かす要素（固定表示の期間バーは含めない）
 */
export function followSwipe(el, o) {
  el.classList.add('swipeable');
  const mv = o.move;
  /** @type {{x: number, y: number, t: number, lock: ''|'x'|'y'}|null} */
  let st = null;
  let dx = 0;
  const peekEl = h('div', { class: 'swipe-peek', 'aria-hidden': 'true' });
  const setX = (/** @type {number} */ x, anim = false) => {
    mv.style.transition = anim ? 'transform 0.18s ease-out, opacity 0.18s ease-out' : '';
    mv.style.transform = x ? `translateX(${x}px)` : '';
    mv.style.opacity = x ? String(Math.max(0.35, 1 - Math.abs(x) / window.innerWidth)) : '';
  };
  const showPeek = (/** @type {-1|1} */ dir, /** @type {number} */ amount) => {
    if (!peekEl.isConnected) document.body.append(peekEl);
    peekEl.textContent = dir < 0 ? `‹ ${o.peek(dir)}` : `${o.peek(dir)} ›`;
    peekEl.className = `swipe-peek ${dir < 0 ? 'left' : 'right'}${amount > 0.99 ? ' ready' : ''}`;
    peekEl.style.opacity = String(Math.min(1, amount));
  };
  const hidePeek = () => peekEl.remove();
  el.addEventListener('touchstart', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (e.touches.length !== 1 || target.closest('.table-scroll, input, select, textarea, .sheet')) {
      st = null;
      return;
    }
    st = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), lock: '' };
    dx = 0;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!st) return;
    const mx = e.touches[0].clientX - st.x;
    const my = e.touches[0].clientY - st.y;
    if (!st.lock) {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
      st.lock = Math.abs(mx) > Math.abs(my) * 1.2 ? 'x' : 'y';
    }
    if (st.lock !== 'x') return;
    const dir = mx > 0 ? -1 : 1;
    dx = o.canGo(dir) ? mx : mx * 0.25; // 端ではゴムのように
    setX(dx);
    if (o.canGo(dir)) showPeek(dir, Math.abs(mx) / 90);
    else hidePeek();
  }, { passive: true });
  const end = () => {
    if (!st) return;
    const fast = Date.now() - st.t < 250 && Math.abs(dx) > 40;
    const locked = st.lock === 'x';
    st = null;
    hidePeek();
    if (!locked) return;
    const dir = dx > 0 ? -1 : 1;
    if ((Math.abs(dx) > 90 || fast) && o.canGo(dir)) {
      if (reducedMotion()) {
        setX(0);
        o.onCommit(dir);
        return;
      }
      setX(-dir * window.innerWidth * 0.6, true);
      window.setTimeout(() => o.onCommit(dir), 120);
    } else {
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
    if (ready && !ind.classList.contains('ready')) haptic();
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
