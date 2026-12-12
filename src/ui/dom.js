// @ts-check
/**
 * DOM ヘルパー。外部由来の文字列はすべて textContent / 属性として設定し、innerHTML は使わない（XSS 対策）。
 */

/**
 * @typedef {string|number|Node|null|undefined|false} Child
 * @typedef {Record<string, any>} Attrs
 */

/**
 * @param {string} tag
 * @param {Attrs|null} [attrs]
 * @param {...(Child|Child[])} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * @param {string} tag
 * @param {Attrs|null} [attrs]
 * @param {...(Child|Child[])} children
 * @returns {SVGElement}
 */
export function s(tag, attrs, ...children) {
  const el = /** @type {SVGElement} */ (document.createElementNS(SVG_NS, tag));
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

/** @param {Element} el @param {Attrs|null|undefined} attrs */
function applyAttrs(el, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'class') {
      el.setAttribute('class', String(v));
    } else if (k === 'style' && typeof v === 'object') {
      Object.assign(/** @type {HTMLElement} */ (el).style, v);
    } else if (k === 'dataset' && typeof v === 'object') {
      Object.assign(/** @type {HTMLElement} */ (el).dataset, v);
    } else if (k in el && !(el instanceof SVGElement) && typeof v !== 'string') {
      /** @type {any} */ (el)[k] = v;
    } else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') {
      /** @type {any} */ (el)[k] = v;
      if (v === true) el.setAttribute(k, '');
    } else {
      if (/^(href|src|action|formaction|xlink:href)$/i.test(k) && /^\s*javascript:/i.test(String(v))) continue;
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
}

/** @param {Node} el @param {(Child|Child[])[]} children */
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** @param {Element} el @param {...(Child|Child[])} children */
export function replace(el, ...children) {
  el.replaceChildren();
  append(el, children);
}

/**
 * 一時的な通知。
 * @param {string} message
 * @param {'info'|'error'} [type]
 */
export function toast(message, type = 'info') {
  const host = document.getElementById('toasts');
  if (!host) return;
  const t = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' }, message);
  host.appendChild(t);
  setTimeout(() => t.remove(), type === 'error' ? 8000 : 4000);
}

/**
 * ブラウザでファイルとして保存する。
 * @param {string} name
 * @param {string} text
 * @param {string} type
 */
export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * モーダルダイアログ（<dialog>）。
 * @param {string} title
 * @param {(close: (v?: any) => void) => Node} body
 * @returns {Promise<any>}
 */
export function dialog(title, body) {
  return new Promise((resolve) => {
    const d = /** @type {HTMLDialogElement} */ (h('dialog', { class: 'dlg' }));
    const close = (/** @type {any} */ v) => {
      d.close();
      d.remove();
      resolve(v);
    };
    d.append(h('h2', null, title), body(close));
    d.addEventListener('cancel', () => close(undefined));
    document.body.appendChild(d);
    d.showModal();
  });
}
