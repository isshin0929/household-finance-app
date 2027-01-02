// Service Worker：オフライン起動と、Android の共有メニューからのファイル受け取り（Web Share Target）。
// 家計データはキャッシュしない（キャッシュするのはアプリのコードのみ）。
const VERSION = 'v59';
const CACHE = `kakeibo-shell-${VERSION}`;
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './src/app.js',
  './src/config.js',
  './src/theme.js',
  './src/drive.js',
  './src/drive-save.js',
  './src/core/ai-export.js',
  './src/core/amazon.js',
  './src/core/analytics.js',
  './src/core/backup.js',
  './src/core/categorize.js',
  './src/core/csv.js',
  './src/core/ledger.js',
  './src/core/lookback.js', './src/core/stores.js', './src/core/plans.js', './src/core/subs.js', './src/core/house.js', './src/core/goal.js',
  './src/core/parse.js',
  './src/core/settings-sync.js',
  './src/core/transfers.js',
  './src/core/util.js',
  './src/store/db.js',
  './src/ui/charts.js',
  './src/ui/dom.js',
  './src/ui/icons.js',
  './src/ui/motion.js',
  './src/ui/views.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (c) => {
      for (const url of SHELL) {
        const res = await fetch(url, { cache: 'reload', credentials: 'include' });
        if (isCacheable(res)) await c.put(url, res);
      }
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kakeibo-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** リダイレクトや失敗したレスポンスをキャッシュしない。 */
function isCacheable(res) {
  return res && res.ok && res.type === 'basic' && !res.redirected;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  // ネットワーク優先（最新のコードを使い、オフライン時はキャッシュ）
  event.respondWith(
    // HTTP キャッシュ（GitHub Pages は最大10分）に古いコードが残らないよう、毎回サーバーに確認する
    fetch(req, { cache: 'no-cache' })
      .then(async (res) => {
        if (isCacheable(res)) {
          const c = await caches.open(CACHE);
          await c.put(req.mode === 'navigate' ? './' : req, res.clone());
        }
        return res;
      })
      .catch(async () => {
        const c = await caches.open(CACHE);
        return (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? c.match('./') : undefined) || Response.error();
      }),
  );
});

/** 共有されたファイルを IndexedDB の inbox に置き、アプリ側で取り込む。 */
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('files').filter((f) => typeof f === 'object');
    const items = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() })));
    await putInbox(items);
  } catch (e) {
    console.error('共有ファイルの受け取りに失敗しました', e);
  }
  return Response.redirect('./#/data', 303);
}

function putInbox(items) {
  return new Promise((resolve, reject) => {
    // スキーマは src/store/db.js と同じにすること
    const open = indexedDB.open('kakeibo', 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { autoIncrement: true });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('inbox', 'readwrite');
      for (const it of items) tx.objectStore('inbox').add(it);
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
    };
  });
}
