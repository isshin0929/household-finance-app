// @ts-check
import { buildLedger, emptyUserState } from './core/ledger.js';
import { parseFile } from './core/parse.js';
import { BASE_CATEGORIES } from './core/categorize.js';
import { sha256Hex } from './core/util.js';
import { isBackup, isEncryptedBackup, readBackup } from './core/backup.js';
import * as db from './store/db.js';
import { dialog, h, replace, toast } from './ui/dom.js';
import { views } from './ui/views.js';
import { icon } from './ui/icons.js';
import { busyLine, closeSheet, haptic, playEnter, setHaptics } from './ui/motion.js';
import { CONFIG } from './config.js';
import * as drive from './drive.js';

/**
 * @typedef {import('./core/ledger.js').StoredFile} StoredFile
 * @typedef {import('./core/ledger.js').UserState & {dismissed?: Record<string, true>}} AppUser
 *
 * @typedef {object} AppState
 * @property {StoredFile[]} files
 * @property {AppUser} user
 * @property {Record<string, number>} budgets
 * @property {import('./core/ledger.js').Ledger} ledger
 * @property {Settings} settings
 *
 * @typedef {object} Settings
 * @property {string} [googleClientId]  CONFIG.googleClientId が空のときに使う
 * @property {string} [driveFolderId]   空ならフォルダ名で探す
 * @property {Record<string, string>} [driveSeen]  Drive ファイル ID → 取り込んだ版（md5）
 * @property {string} [driveSyncedAt]
 * @property {'cash'|'use'} [basis]  家計簿の集計基準（既定は使った日 = use）
 * @property {boolean} [haptics]  触ったときの振動（既定はオン）
 */

/** @type {AppState} */
const state = {
  files: [],
  user: { ...emptyUserState(), dismissed: {} },
  budgets: {},
  ledger: buildLedger([], emptyUserState()),
  settings: {},
};

/** 使うクライアント ID（コードの定数が優先、なければ設定画面の値）。 */
function clientId() {
  return CONFIG.googleClientId || state.settings.googleClientId || '';
}

/** @param {Settings} s */
async function saveSettings(s) {
  state.settings = s;
  setHaptics(s.haptics !== false);
  await db.setKV('settings', s);
  if (clientId()) drive.loadGis().catch(() => {});
  render();
}

let syncing = false;
/** Drive の「家計データ連携」フォルダから新しいファイルを取り込む（ボタンのクリックから呼ぶ）。 */
async function syncDrive() {
  const id = clientId();
  if (!id) {
    toast('Google の OAuth クライアント ID が未設定です（「データ」画面で設定）', 'error');
    return;
  }
  if (syncing) return;
  syncing = true;
  busyLine(true);
  try {
    await drive.getToken(id); // ポップアップを開くため最初に呼ぶ
    toast('Drive を確認しています…');
    const r = await drive.fetchNewFiles({ folderId: state.settings.driveFolderId, folderName: CONFIG.driveFolderName, seen: state.settings.driveSeen ?? {} });
    if (r.items.length) {
      await importTexts(r.items);
      haptic('success');
    }
    else toast(`新しいファイルはありません（フォルダ内 ${r.total}ファイル）`);
    await saveSettings({ ...state.settings, driveSeen: r.seen, driveSyncedAt: new Date().toISOString() });
  } catch (e) {
    if (!drive.gisReady()) drive.loadGis().catch(() => {});
    toast(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    syncing = false;
    busyLine(false);
  }
}

function signOutDrive() {
  drive.signOut();
  toast('Google からログアウトし、Drive の読み取り許可を取り消しました');
  render();
}

/** 下部タブ。家計簿が最初の画面。PayPay・予算などはメニューから開く。 */
const TABS = /** @type {const} */ ([
  ['', '家計簿', 'pie'],
  ['tx', '入出金', 'list'],
  ['accounts', '口座', 'bank'],
  ['assets', '資産', 'trend'],
  ['more', 'メニュー', 'menu'],
]);
/** メニューから開く画面（タブはメニューを光らせる） */
const MENU_PAGES = ['paypay', 'calendar', 'budget', 'fixed', 'review', 'data'];
/** 画面の見出し */
const TITLES = /** @type {Record<string, string>} */ ({
  '': '家計簿', analysis: '家計簿', tx: '入出金', accounts: '口座', assets: '資産', more: 'メニュー',
  paypay: 'PayPay', calendar: 'カレンダー', budget: '目標', fixed: '固定費', review: '要確認', data: 'データ',
});

function rebuild() {
  state.ledger = buildLedger(state.files, state.user);
}

/** 未対応の要確認件数（確認済みにしたものを除く）。 */
function openReviews() {
  const d = state.user.dismissed ?? {};
  return state.ledger.reviews.filter((r) => !d[`${r.type}:${r.txId}`]);
}

/** カテゴリ選択肢（MF の体系 + 取り込んだ明細に現れたもの）。 */
function categoryOptions() {
  /** @type {Map<string, Set<string>>} */
  const m = new Map(Object.entries(BASE_CATEGORIES).map(([k, v]) => [k, new Set(v)]));
  for (const t of state.ledger.transactions) {
    if (t.kind === 'transfer' || t.kind === 'point') continue;
    if (!m.has(t.category)) m.set(t.category, new Set());
    /** @type {Set<string>} */ (m.get(t.category)).add(t.subcategory);
  }
  return m;
}

/**
 * ファイルを取り込む（同じ内容のファイルは1度だけ保存）。
 * @param {{name: string, text: string}[]} items
 */
async function importTexts(items) {
  let added = 0;
  let dup = 0;
  /** @type {string[]} */
  const errors = [];
  let seq = state.files.reduce((m, f) => Math.max(m, f.seq), -1) + 1;
  for (const it of items) {
    if (isBackup(it.text)) {
      await restoreBackup(it.text);
      continue;
    }
    try {
      parseFile(it.name, it.text); // 形式チェック
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    const id = await sha256Hex(it.text);
    if (state.files.some((f) => f.id === id)) {
      dup++;
      continue;
    }
    /** @type {StoredFile} */
    const f = { id, name: it.name, text: it.text, importedAt: new Date().toISOString(), seq: seq++ };
    await db.putFile(f);
    state.files.push(f);
    added++;
  }
  const before = state.ledger.transactions.length;
  rebuild();
  const after = state.ledger.transactions.length;
  if (added || dup) toast(`${added}ファイルを取り込みました${dup ? `（${dup}ファイルは取り込み済み）` : ''}。明細 ${before}件 → ${after}件`);
  for (const e of errors) toast(e, 'error');
  render();
}

/** @param {string} text */
async function restoreBackup(text) {
  let password;
  if (isEncryptedBackup(text)) {
    password = await dialog('暗号化バックアップの復元', (close) => {
      const input = /** @type {HTMLInputElement} */ (h('input', { type: 'password', autocomplete: 'current-password', required: true }));
      return h(
        'form',
        { method: 'dialog', onsubmit: (/** @type {Event} */ e) => (e.preventDefault(), close(input.value)) },
        h('label', null, 'パスワード', input),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close(undefined) }, 'やめる'), h('button', { type: 'submit', class: 'primary' }, '復元')),
      );
    });
    if (!password) return;
  }
  try {
    const b = await readBackup(text, password);
    const ok = await confirmDialog('バックアップから復元', `この端末のデータを、バックアップ（${b.exportedAt.slice(0, 10)} 作成・${b.files.length}ファイル）の内容で置き換えます。`, '置き換える');
    if (!ok) return;
    await db.clearAll();
    for (const f of b.files) await db.putFile(f);
    for (const [k, v] of Object.entries(b.kv)) await db.setKV(k, v);
    await load();
    toast('バックアップから復元しました');
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

/**
 * @param {string} title
 * @param {string} message
 * @param {string} okLabel
 * @returns {Promise<boolean>}
 */
export function confirmDialog(title, message, okLabel) {
  return dialog(title, (close) =>
    h('div', null, h('p', null, message), h('div', { class: 'actions' }, h('button', { onclick: () => close(false) }, 'やめる'), h('button', { class: 'primary', onclick: () => close(true) }, okLabel))),
  ).then(Boolean);
}

/** @param {AppUser} u */
async function saveUser(u) {
  state.user = u;
  await db.setKV('user', u);
  rebuild();
  render();
}

/** @param {Record<string, number>} b */
async function saveBudgets(b) {
  state.budgets = b;
  await db.setKV('budgets', b);
  render();
}

/** @param {string} id */
async function removeFile(id) {
  await db.deleteFile(id);
  state.files = state.files.filter((f) => f.id !== id);
  rebuild();
  render();
}

async function clearEverything() {
  await db.clearAll();
  await load();
}

async function load() {
  state.files = await db.listFiles();
  state.user = { ...emptyUserState(), dismissed: {}, ...((await db.getKV('user')) ?? {}) };
  state.budgets = (await db.getKV('budgets')) ?? {};
  state.settings = (await db.getKV('settings')) ?? {};
  setHaptics(state.settings.haptics !== false);
  rebuild();
  render();
}

/** 現在のルートとクエリ。 */
function route() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return { path: path || '', params: new URLSearchParams(qs ?? '') };
}

/**
 * @param {string} path
 * @param {Record<string, string|number|undefined|null>} [params]
 */
function go(path, params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v != null && v !== '') q.set(k, String(v));
  const qs = q.toString();
  location.hash = `#/${path}${qs ? `?${qs}` : ''}`;
}

const ctx = { state, clientId, saveSettings, syncDrive, signOutDrive, driveSignedIn: drive.signedIn, saveUser, saveBudgets, importTexts, removeFile, clearEverything, categoryOptions, openReviews, go, route, render, confirmDialog };
/** @typedef {typeof ctx} Ctx */

/** 直前に表示した画面 */
let lastPath = /** @type {string|null} */ (null);

function render() {
  const { path } = route();
  const nav = /** @type {HTMLElement} */ (document.getElementById('nav'));
  const n = openReviews().length;
  const tab = path === 'analysis' ? '' : MENU_PAGES.includes(path) ? 'more' : path;
  replace(
    nav,
    TABS.map(([p, label, ic]) =>
      h(
        'a',
        { href: `#/${p}`, class: p === tab ? 'active' : null, 'aria-current': p === tab ? 'page' : null },
        icon(ic),
        h('span', null, label),
        p === 'more' && n ? h('span', { class: 'badge', 'aria-label': `要確認${n}件` }, String(n)) : null,
      ),
    ),
  );
  const title = TITLES[path] ?? 'ホーム';
  /** @type {HTMLElement} */ (document.getElementById('page-title')).textContent = title;
  document.title = `${title} - 家計簿`;
  replace(
    /** @type {HTMLElement} */ (document.getElementById('header-actions')),
    (path === '' || path === 'analysis') && clientId() ? h('button', { class: 'icon-btn', 'aria-label': 'Drive から更新', title: 'Drive から更新', onclick: () => syncDrive() }, icon('refresh')) : null,
  );
  const main = /** @type {HTMLElement} */ (document.getElementById('main'));
  const view = views[path] ?? views[''];
  const keepY = window.scrollY;
  closeSheet();
  try {
    replace(main, view(ctx));
  } catch (e) {
    console.error(e);
    replace(main, h('p', { class: 'error' }, `表示中にエラーが発生しました: ${e instanceof Error ? e.message : String(e)}`));
  }
  // 同じ画面内の切り替え（支出⇔収入など）は位置を保つ。「戻る」で来たときは前に見ていた位置へ戻す
  const saved = history.state && typeof history.state.y === 'number' ? history.state.y : 0;
  window.scrollTo(0, path === lastPath ? keepY : saved);
  playEnter(main, path === lastPath);
  lastPath = path;
}

/** ファイルのドラッグ＆ドロップ（どの画面でも受け付ける）。 */
function setupDrop() {
  const overlay = /** @type {HTMLElement} */ (document.getElementById('drop'));
  let depth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      overlay.hidden = true;
    }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) await importTexts(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
  });
}

async function main() {
  // 他サイトへの埋め込み（クリックジャッキング）を拒否する。GitHub Pages ではヘッダーで frame-ancestors を指定できないため
  if (window.top !== window.self) {
    document.body.textContent = 'このアプリは埋め込み表示できません。';
    return;
  }
  // 画面ごとのスクロール位置を履歴に覚えておき、「戻る」で元の位置に戻れるようにする
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let pending = 0;
  window.addEventListener('scroll', () => {
    if (pending) return;
    pending = window.setTimeout(() => {
      pending = 0;
      history.replaceState({ ...(history.state ?? {}), y: window.scrollY }, '');
    }, 150);
  }, { passive: true });
  window.addEventListener('hashchange', render);
  // 期間の表示をヘッダーの直下に固定するため、ヘッダーの高さを CSS 変数に渡す
  const header = document.querySelector('.app-header');
  if (header) {
    const setH = () => document.documentElement.style.setProperty('--header-h', `${Math.round(header.getBoundingClientRect().height)}px`);
    setH();
    new ResizeObserver(setH).observe(header);
  }
  setupDrop();
  try {
    await navigator.storage?.persist?.(); // 端末のストレージ逼迫時に自動削除されにくくする
  } catch {
    /* 対応していない環境では無視 */
  }
  await load();
  if (clientId()) drive.loadGis().catch(() => {}); // クリック時にすぐポップアップを開けるよう先に読み込む
  const shared = await db.drainInbox();
  if (shared.length) {
    await importTexts(shared);
    go('data');
  }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service Worker を登録できません', e));
  }
}

main().catch((e) => {
  console.error(e);
  toast(`起動に失敗しました: ${e instanceof Error ? e.message : String(e)}`, 'error');
});
