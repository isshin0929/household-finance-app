// @ts-check
import { buildLedger, emptyUserState } from './core/ledger.js';
import { parseFile } from './core/parse.js';
import { BASE_CATEGORIES } from './core/categorize.js';
import { formatYen, localToday, sha256Hex } from './core/util.js';
import { planMatches } from './core/plans.js';
import { isBackup, isEncryptedBackup, readBackup } from './core/backup.js';
import * as db from './store/db.js';
import { dialog, h, replace, toast } from './ui/dom.js';
import { afterRender, views } from './ui/views.js';
import { icon } from './ui/icons.js';
import { busyLine, closeSheet, playEnter } from './ui/motion.js';
import { CONFIG } from './config.js';
import * as drive from './drive.js';
import * as driveSave from './drive-save.js';
import { countSettings, diffSettings, makeSettingsFile, parseSettingsFile, pickSettings } from './core/settings-sync.js';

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
 * @property {SaveState} save
 *
 * @typedef {object} SaveState  Drive への自動保存の状況（この端末だけに覚えておく）
 * @property {import('./core/settings-sync.js').SettingsData} [data]  最後に保存（または復元）した内容
 * @property {string} [md5]         そのときの最新版の md5
 * @property {string} [at]          最後に保存した日時
 * @property {string} [dirtySince]  保存していない変更ができた日時
 * @property {boolean} [conflict]   Drive に別の保存がある
 * @property {import('./drive-save.js').KnownIds} [known]
 *
 * @typedef {object} Settings
 * @property {string} [googleClientId]  CONFIG.googleClientId が空のときに使う
 * @property {string} [driveFolderId]   空ならフォルダ名で探す
 * @property {Record<string, string>} [driveSeen]  Drive ファイル ID → 取り込んだ版（md5）
 * @property {string} [driveSyncedAt]
 * @property {boolean} [driveSave]  分類などを Drive に自動保存する
 * @property {'cash'|'use'} [basis]  家計簿の集計基準（既定は使った日 = use）
 */

/** @type {AppState} */
const state = {
  files: [],
  user: { ...emptyUserState(), dismissed: {} },
  budgets: {},
  ledger: buildLedger([], emptyUserState()),
  settings: {},
  save: {},
};

/** 使うクライアント ID（コードの定数が優先、なければ設定画面の値）。 */
function clientId() {
  return CONFIG.googleClientId || state.settings.googleClientId || '';
}

/** @param {Settings} s */
async function saveSettings(s) {
  state.settings = s;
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
    await drive.getToken(id, { save: !!state.settings.driveSave }); // ポップアップを開くため最初に呼ぶ
    toast('Drive を確認しています…');
    const r = await drive.fetchNewFiles({ folderId: state.settings.driveFolderId, folderName: CONFIG.driveFolderName, seen: state.settings.driveSeen ?? {} });
    if (r.items.length) await importTexts(r.items);
    else toast(`新しいファイルはありません（フォルダ内 ${r.total}ファイル）`);
    await saveSettings({ ...state.settings, driveSeen: r.seen, driveSyncedAt: new Date().toISOString() });
    if (state.settings.driveSave) await saveToDrive(true);
  } catch (e) {
    if (!drive.gisReady()) drive.loadGis().catch(() => {});
    toast(e instanceof Error ? e.message : String(e), 'error');
  } finally {
    syncing = false;
    busyLine(false);
  }
}

/** いまの設定（保存対象だけ）。 */
const currentSettings = () => pickSettings(state.user, state.budgets);
const NO_SETTINGS = pickSettings({}, {});
/** まだ Drive に保存していない変更の件数。 */
function unsavedCount() {
  return diffSettings(currentSettings(), state.save.data ?? NO_SETTINGS);
}
/** 保存していない変更が7日以上たっている、または別の端末の保存とぶつかっている。 */
function saveNeedsAttention() {
  if (!state.settings.driveSave) return false;
  if (state.save.conflict) return true;
  return !!state.save.dirtySince && Date.now() - Date.parse(state.save.dirtySince) >= 7 * 86400000 && unsavedCount() > 0;
}
const deviceName = () => (/Android/.test(navigator.userAgent) ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone／iPad' : 'PC');

/** @param {SaveState} s */
async function setSave(s) {
  state.save = s;
  await db.setKV('driveSave', s);
}

/** 復元した設定を使う。 @param {import('./core/settings-sync.js').SettingsData} d */
async function applySettings(d) {
  state.user = { ...emptyUserState(), dismissed: {}, ...d.user };
  state.budgets = d.budgets;
  await db.setKV('user', state.user);
  await db.setKV('budgets', state.budgets);
  rebuild();
}

let saving = false;
let saveTimer = 0;
/** 変更のあと少し待って自動で保存する（ログインが有効な間だけ）。 */
async function settingsChanged() {
  if (!state.settings.driveSave) return;
  if (!state.save.dirtySince && unsavedCount()) await setSave({ ...state.save, dirtySince: new Date().toISOString() });
  if (!drive.canSave() || state.save.conflict) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveToDrive(false), 5000);
}

/**
 * 設定を Drive に保存する。
 * @param {boolean} interactive ボタン操作から呼ばれたか（別の端末の保存とぶつかったときに確認を出す）
 */
async function saveToDrive(interactive) {
  if (saving) return;
  if (!drive.canSave()) {
    if (interactive) toast('Drive への保存が許可されていないため、分類などは保存していません（取り込みはできます）', 'error');
    return;
  }
  clearTimeout(saveTimer);
  saving = true;
  let ok = false;
  try {
    const data = currentSettings();
    if (state.save.md5 && !state.save.conflict && !unsavedCount()) {
      // 変更がなくても、別の端末の新しい保存があれば知らせる
      const latest = interactive ? await driveSave.findLatest(state.save.known ?? {}) : null;
      if (!latest || latest.md5Checksum === state.save.md5) return;
      await resolveConflict(latest);
      return;
    }
    const r = await driveSave.saveSettingsFile({ known: state.save.known ?? {}, text: makeSettingsFile(data, deviceName()), expectedMd5: state.save.md5 });
    if (r.status === 'conflict') {
      await setSave({ ...state.save, conflict: true });
      if (interactive) await resolveConflict(r.remote);
      return;
    }
    await setSave({ data, md5: r.md5, at: new Date().toISOString(), known: r.known });
    ok = true;
    if (interactive) toast('分類などを Drive に保存しました');
  } catch (e) {
    if (interactive) toast(`Drive に保存できませんでした：${e instanceof Error ? e.message : String(e)}`, 'error');
  } finally {
    saving = false;
    if (interactive) render();
  }
  // 保存している間に変更があれば、もう一度保存する（失敗したときは、次の変更か取り込みのときにやり直す）
  if (ok && unsavedCount()) await settingsChanged();
}

/** Drive に別の保存があるとき、どちらを使うかを本人が選ぶ。使わない方は控えとして Drive に残す。 @param {import('./drive-save.js').SavedFile} remote */
async function resolveConflict(remote) {
  const text = await driveSave.readSaved(remote.id);
  const file = parseSettingsFile(text);
  const mine = currentSettings();
  const known = { ...(state.save.known ?? {}), latestId: remote.id };
  const now = new Date().toISOString();
  const done = (/** @type {import('./core/settings-sync.js').SettingsData} */ d) => setSave({ data: d, md5: remote.md5Checksum, at: file.savedAt || now, known });
  if (!diffSettings(mine, file.data)) return done(file.data);
  if (!countSettings(mine)) {
    await applySettings(file.data);
    await done(file.data);
    toast('Drive に保存してあった分類などを読み込みました');
    return;
  }
  const pick = await dialog('Drive に別の保存があります', (close) =>
    h(
      'div',
      null,
      h('p', null, `Drive：${file.savedAt ? new Date(file.savedAt).toLocaleString('ja-JP') : '日時不明'}に${file.device || '別の端末'}で保存（${countSettings(file.data)}件）`),
      h('p', null, `この端末：${countSettings(mine)}件（違い ${diffSettings(mine, file.data)}件）`),
      h('p', { class: 'hint' }, '使わなかった方も、控えとして Drive に残します。'),
      h(
        'div',
        { class: 'actions' },
        h('button', { onclick: () => close() }, 'あとで'),
        h('button', { onclick: () => close('mine') }, 'この端末の内容を使う'),
        h('button', { class: 'primary', onclick: () => close('drive') }, 'Drive の内容を使う'),
      ),
    ),
  );
  if (!pick) {
    await setSave({ ...state.save, conflict: true });
    return;
  }
  const folderId = await driveSave.saveCopy(known, pick === 'drive' ? makeSettingsFile(mine, deviceName()) : text);
  known.folderId = folderId;
  if (pick === 'drive') {
    await applySettings(file.data);
    await done(file.data);
    toast('Drive の内容に置き換えました');
    return;
  }
  const r = await driveSave.saveSettingsFile({ known, text: makeSettingsFile(mine, deviceName()), expectedMd5: remote.md5Checksum });
  if (r.status === 'conflict') throw new Error('Drive の保存がもう一度変わりました。やり直してください');
  await setSave({ data: mine, md5: r.md5, at: now, known: r.known });
  toast('この端末の内容を Drive に保存しました');
}

/** 自動保存を始める／今すぐ保存する（ボタンから呼ぶ）。 */
async function startDriveSave() {
  try {
    await drive.getToken(clientId(), { save: true });
    if (!drive.canSave()) throw new Error('Drive への保存が許可されませんでした。ログイン画面で、このアプリが作るファイルへのアクセスにチェックを入れてください');
    if (!state.settings.driveSave) await saveSettings({ ...state.settings, driveSave: true });
    await saveToDrive(true);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

/** Drive の保存データから選んで復元する（ボタンから呼ぶ）。 */
async function restoreFromDrive() {
  if (saving) return;
  try {
    await drive.getToken(clientId(), { save: true });
    if (!drive.canSave()) throw new Error('Drive への保存が許可されていません');
    const list = await driveSave.listSaved(state.save.known ?? {});
    if (!list.length) {
      toast('Drive に保存データがありません');
      return;
    }
    const id = await dialog('Drive から復元', (close) => {
      const sel = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': '保存データ' }, list.map((f) => h('option', { value: f.id }, `${f.name.replace(/^家計アプリ設定_|\.json$/g, '')}（${new Date(f.modifiedTime).toLocaleString('ja-JP')}）`))));
      return h(
        'div',
        null,
        h('p', null, '分類・手直し・メモ・目標などを、選んだ保存データの内容で置き換えます。明細や残高は変わりません。今の内容は控えとして Drive に残します。'),
        h('label', null, '保存データ', sel),
        h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'やめる'), h('button', { class: 'primary', onclick: () => close(sel.value) }, '復元')),
      );
    });
    if (!id) return;
    const file = parseSettingsFile(await driveSave.readSaved(id));
    const mine = currentSettings();
    if (countSettings(mine)) await driveSave.saveCopy(state.save.known ?? {}, makeSettingsFile(mine, deviceName()));
    await applySettings(file.data);
    toast(`復元しました（${countSettings(file.data)}件）`);
    render();
    await settingsChanged();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

function signOutDrive() {
  drive.signOut();
  toast('Google からログアウトし、Drive の読み取り許可を取り消しました');
  render();
}

/** 下部タブ。ふりかえりが最初の画面。固定費は収支、口座は資産、カレンダーとお店は入出金の中で切り替える。 */
const TABS = /** @type {const} */ ([
  ['', 'ふりかえり', 'history'],
  ['spend', '収支', 'pie'],
  ['tx', '入出金', 'list'],
  ['assets', '資産', 'trend'],
  ['more', 'メニュー', 'menu'],
]);
/** メニューから開く画面（タブはメニューを光らせる） */
const MENU_PAGES = ['budget', 'review', 'data', 'uncat', 'oneoff', 'excluded', 'ai', 'plan'];
/** 画面の見出し */
const TITLES = /** @type {Record<string, string>} */ ({
  '': 'ふりかえり', spend: '収支', tx: '入出金', accounts: '資産', assets: '資産', more: 'メニュー',
  stores: '入出金', paypay: '入出金', calendar: '入出金', budget: '目標', fixed: '収支', review: '要確認', data: 'データ', uncat: '未分類の整理', oneoff: '一度きりの入出金', excluded: '集計から外した明細', ai: 'AI用のデータ', plan: '大きな支払いの予定',
});

function rebuild() {
  state.ledger = buildLedger(state.files, state.user);
}

/** 未対応の要確認件数（確認済みにしたものを除く）。 */
function openReviews() {
  const d = state.user.dismissed ?? {};
  const plans = planMatches(state.user, state.ledger.transactions, localToday(), (id) => !!d[`plan-paid:${id}`]).map((m) => /** @type {import('./core/ledger.js').ReviewItem} */ ({ type: 'plan-paid', txId: m.tx.id, planKey: `${m.id}|${m.month}`, message: `予定：${m.name}（${Number(m.month.slice(5))}月・${formatYen(m.amount)}）` }));
  return [...plans, ...state.ledger.reviews.filter((r) => !d[`${r.type}:${r.txId}`])];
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
    await settingsChanged();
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
  await settingsChanged();
  render();
}

/** @param {Record<string, number>} b */
async function saveBudgets(b) {
  state.budgets = b;
  await db.setKV('budgets', b);
  await settingsChanged();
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
  state.save = (await db.getKV('driveSave')) ?? {};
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

const ctx = { state, clientId, saveSettings, syncDrive, startDriveSave, restoreFromDrive, unsavedCount, saveNeedsAttention, signOutDrive, driveSignedIn: drive.signedIn, saveUser, saveBudgets, importTexts, removeFile, clearEverything, categoryOptions, openReviews, go, route, render, confirmDialog };
/** @typedef {typeof ctx} Ctx */

/** 直前に表示した画面 */
let lastPath = /** @type {string|null} */ (null);

function render() {
  const { path } = route();
  const nav = /** @type {HTMLElement} */ (document.getElementById('nav'));
  const n = openReviews().length;
  const tab = path === 'fixed' ? 'spend' : path === 'accounts' ? 'assets' : path === 'calendar' || path === 'stores' || path === 'paypay' ? 'tx' : MENU_PAGES.includes(path) ? 'more' : path;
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
    (path === '' || path === 'spend') && clientId() ? h('button', { class: 'icon-btn', 'aria-label': 'Drive から更新', title: 'Drive から更新', onclick: () => syncDrive() }, icon('refresh')) : null,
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
  afterRender();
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
