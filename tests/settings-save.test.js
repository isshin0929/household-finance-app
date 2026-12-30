// 一度きりの印と、設定の Drive 保存のテスト（すべて架空の値。通信は偽の Drive に置き換える）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildLedger, emptyUserState } from '../src/core/ledger.js';
import { oneOffCandidates, oneOffTotals } from '../src/core/analytics.js';
import { countSettings, diffSettings, makeSettingsFile, parseSettingsFile, pickSettings } from '../src/core/settings-sync.js';
import * as drive from '../src/drive.js';
import * as save from '../src/drive-save.js';

const tx = (date, amount, description, type, subcategory = 'その他') => ({ account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount, category: type === 'income' ? '収入' : 'その他', date, description, subcategory, type });
const ledger = (transactions, user = emptyUserState()) => buildLedger([{ id: 'f', name: 'mf.json', text: JSON.stringify({ currency: 'JPY', transactions }), importedAt: '2030-03-01T00:00:00Z', seq: 0 }], user);

test('一度きり：毎年ある大口は候補にせず、印を付けた分だけ期間の合計に入る', () => {
  const rows = [
    tx('2029-06-20', 400000, 'ショウヨ テスト商事', 'income', '賞与'),
    tx('2030-06-20', 420000, 'ショウヨ テスト商事', 'income', '賞与'),
    tx('2030-05-01', 1500000, 'テスト保険 満期', 'income'),
    tx('2030-07-01', 200000, 'テスト工務店', 'expense'),
    tx('2030-07-02', 90000, 'テスト家具', 'expense'),
    tx('2030-07-27', 180000, 'テストカード', 'expense', 'カード引き落とし'),
  ];
  const L = ledger(rows);
  const cands = oneOffCandidates(L.transactions);
  assert.deepEqual(cands.map((t) => t.description), ['テスト工務店', 'テスト保険 満期']);
  assert.equal(oneOffTotals(L.transactions, { from: '2030-01-01', to: '2030-12-31' }).count, 0);

  const [work, ins] = cands;
  const oneOffs = { [ins.id]: 'yes', [work.id]: 'no' };
  const M = ledger(rows, { ...emptyUserState(), oneOffs });
  assert.deepEqual(oneOffCandidates(M.transactions, oneOffs), []);
  assert.deepEqual(oneOffTotals(M.transactions, { from: '2030-01-01', to: '2030-12-31' }), { income: 1500000, expense: 0, net: 1500000, count: 1 });
  assert.equal(oneOffTotals(M.transactions, { from: '2029-01-01', to: '2029-12-31' }).count, 0);
});

const sample = () => pickSettings({ ...emptyUserState(), memos: { a: 'メモ' }, oneOffs: { b: 'yes' }, links: [{ mfId: 'm', ppId: 'p' }], dismissed: { c: true } }, { 食費: 50000 });

test('設定の保存形式：往復で同じ内容になり、余分な項目と壊れたファイルを受け付けない', () => {
  const d = sample();
  assert.equal(countSettings(d), 5);
  const f = parseSettingsFile(makeSettingsFile(d, 'PC', '2030-01-01T00:00:00Z'));
  assert.deepEqual(f.data, d);
  assert.equal(diffSettings(d, f.data), 0);
  const e = pickSettings({ ...d.user, memos: { a: '変更', z: '追加' }, links: [] }, d.budgets);
  assert.equal(diffSettings(d, e), 3);
  const odd = pickSettings({ files: ['明細'], memos: [], links: [{ mfId: 1 }, null] }, { x: 'abc' });
  assert.equal(countSettings(odd), 0);
  assert.ok(!('files' in odd.user));
  assert.throws(() => parseSettingsFile('{'), /JSON/);
  assert.throws(() => parseSettingsFile('{"format":"other"}'), /保存データではありません/);
});

/** 偽の Google ログインと Drive。 */
function fakeDrive() {
  /** @type {Map<string, any>} */
  const files = new Map();
  let n = 0;
  const calls = [];
  const put = (id, meta, text) => {
    const f = { ...(files.get(id) ?? { id }), ...meta, modifiedTime: new Date(Date.UTC(2030, 0, 1) + ++n * 1000).toISOString() };
    if (text !== undefined) Object.assign(f, { text, md5Checksum: createHash('md5').update(text).digest('hex') });
    files.set(id, f);
    return f;
  };
  const state = { files, calls, put, fail: /** @type {null | ((m: string, u: URL) => boolean)} */ (null) };
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status });
  globalThis.google = {
    accounts: { oauth2: { initTokenClient: (o) => ({ requestAccessToken: () => o.callback({ access_token: 't', expires_in: 3600, scope: o.scope }) }), hasGrantedAllScopes: (r, s) => r.scope.split(' ').includes(s), revoke() {} } },
  };
  globalThis.fetch = async (url, o = {}) => {
    const u = new URL(url);
    const method = o.method ?? 'GET';
    calls.push(`${method} ${u.pathname}`);
    if (state.fail?.(method, u)) return json({}, 500);
    const id = decodeURIComponent(u.pathname.split('/files/')[1] ?? '');
    if (method === 'GET' && id) {
      const f = files.get(id);
      if (!f) return json({}, 404);
      return u.searchParams.get('alt') === 'media' ? new Response(f.text) : json(f);
    }
    if (method === 'GET') {
      const s = u.searchParams.get('q') ?? '';
      const role = /value='(\w+)'/.exec(s)?.[1];
      const parent = /and '([^']+)' in parents/.exec(s)?.[1];
      const hit = [...files.values()].filter((f) => !f.trashed && f.appProperties?.kakeibo === role && (!parent || f.parents?.includes(parent)));
      return json({ files: hit.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1)) });
    }
    if (method === 'POST' && u.searchParams.get('uploadType') === 'multipart') {
      const b = /boundary=(.+)$/.exec(o.headers['Content-Type'])?.[1];
      const parts = o.body.split(`--${b}`).slice(1, 3).map((p) => p.slice(p.indexOf('\r\n\r\n') + 4, -2));
      return json(put(`id${n}`, JSON.parse(parts[0]), parts[1]));
    }
    if (method === 'POST') return json(put(`id${n}`, JSON.parse(o.body)));
    if (u.searchParams.get('uploadType') === 'media') return json(put(id, {}, o.body));
    return json(put(id, JSON.parse(o.body)));
  };
  return state;
}
const role = (d, r) => [...d.files.values()].filter((f) => f.appProperties?.kakeibo === r && !f.trashed);

test('Drive 保存：初回作成・更新・別の端末との衝突・控えの整理', async () => {
  const oldFetch = globalThis.fetch;
  const d = fakeDrive();
  try {
    // 取り込みだけのログインでは保存できない
    await drive.getToken('client');
    assert.equal(drive.canSave(), false);
    await drive.getToken('client', { save: true });
    assert.equal(drive.canSave(), true);
    assert.deepEqual(await save.listSaved({}), []);
    assert.equal(d.files.size, 0);

    const now = new Date(2030, 0, 15);
    const a = await save.saveSettingsFile({ known: {}, text: 'A「あ」', now });
    assert.equal(a.status, 'saved');
    assert.equal(role(d, 'folder').length, 1);
    assert.equal(role(d, 'latest')[0].text, 'A「あ」');
    assert.equal(role(d, 'monthly')[0].name, '家計アプリ設定_2030-01.json');

    const b = await save.saveSettingsFile({ known: a.known, text: 'B', expectedMd5: a.md5, now });
    assert.equal(b.status, 'saved');
    assert.equal(role(d, 'latest').length, 1);
    assert.equal(role(d, 'monthly').length, 1);
    assert.equal(role(d, 'monthly')[0].text, 'B');

    // 別の端末（まだ何も見ていない）からは上書きできない
    const c = await save.saveSettingsFile({ known: {}, text: 'C', now });
    assert.equal(c.status, 'conflict');
    assert.equal(await save.readSaved(c.remote.id), 'B');
    assert.equal(role(d, 'latest')[0].text, 'B');

    // 控えの書き込みに失敗したら最新版は変わらず、やり直せる
    const monthlyId = role(d, 'monthly')[0].id;
    d.fail = (m, u) => m === 'PATCH' && u.pathname.endsWith(monthlyId);
    await assert.rejects(save.saveSettingsFile({ known: b.known, text: 'X', expectedMd5: b.md5, now }), /500/);
    d.fail = null;
    assert.equal(role(d, 'latest')[0].text, 'B');

    // 控えは今月を含む12か月分。日時付きの控えは消さない
    await save.saveCopy(b.known, '控え', now);
    let prev = b;
    for (let m = 1; m <= 13; m++) prev = await save.saveSettingsFile({ known: prev.known, text: `M${m}`, expectedMd5: prev.md5, now: new Date(2030, m, 15) });
    const months = role(d, 'monthly').map((f) => f.appProperties.month).sort();
    assert.equal(months.length, save.KEEP_MONTHS);
    assert.equal(months[0], '2030-03');
    assert.equal(role(d, 'copy').length, 1);
    const list = await save.listSaved(prev.known);
    assert.equal(list[0].name, save.LATEST_NAME);
    assert.equal(list.length, 14);
    assert.ok(!d.calls.some((x) => x.startsWith('DELETE')));
  } finally {
    drive.signOut();
    globalThis.fetch = oldFetch;
    delete globalThis.google;
  }
});
