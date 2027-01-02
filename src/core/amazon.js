// @ts-check
/**
 * Amazon の商品明細と、カード・PayPay に出る Amazon の請求を突き合わせる（DOM 非依存）。
 * 同じ買い物が両方にあると二重になるため、商品明細で説明できる請求を見つける。
 * 日付や年は決め打ちせず、どの期間の明細でも同じ規則で判定する。
 */
import { dayDiff } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */
/** @typedef {'same'|'discount'|'bundle'|'split'} AmazonHow 同額／割引後の金額／合算／分割請求 */
/**
 * @typedef {object} AmazonResult
 * @property {Map<string, {itemIds: string[], how: AmazonHow}>} matched 商品明細で説明できる請求
 * @property {Map<string, string>} unsure 説明しきれない請求 → 候補の商品明細（なければ空文字）
 */

/** 請求日は注文日の前日〜この日数後まで（定期便・予約は発送時の請求になる） */
export const AMAZON_WINDOW = { before: 1, single: 40, combo: 21, split: 7 };
/** 1日の組み合わせを調べる上限（これを超える日は、全部の合計だけを見る） */
const MAX_ITEMS = 18;
const MAX_INCOMES = 8;

/** Amazon 連携の商品明細か。 @param {Tx} t */
export const isAmazonItem = (t) => t.source === 'mf' && /^amazon/i.test(t.account);

/** Amazon の買い物の請求か（プライム会費や、ほかの店での Amazon Pay は商品明細に出ないので含めない）。 @param {Tx} t */
export function isAmazonCharge(t) {
  if (t.kind !== 'expense' || isAmazonItem(t)) return false;
  return /(^|\s)(AMAZON\.CO\.JP|AMAZON ?DOWNLOADS|AUDIBLE ?\/ ?AMZN)/i.test(t.merchant.normalize('NFKC'));
}

/**
 * 合計が target になる選び方（個数の少ないもの優先）。
 * @param {Tx[]} items 支出の商品
 * @param {Tx[]} incomes ポイント・割引
 * @param {number} target
 * @param {number} maxItems
 * @returns {Tx[] | null}
 */
function pick(items, incomes, target, maxItems) {
  // ポイント・割引の組み合わせ（合計 → 一番少ない組）
  /** @type {Map<number, Tx[]>} */
  const off = new Map([[0, /** @type {Tx[]} */ ([])]]);
  for (const t of incomes) {
    for (const [s, ts] of [...off]) {
      const k = s + t.amount;
      if (!off.has(k) || /** @type {Tx[]} */ (off.get(k)).length > ts.length + 1) off.set(k, [...ts, t]);
    }
  }
  const max = Math.max(...off.keys());
  const sorted = [...items].sort((a, b) => a.amount - b.amount);
  for (let n = 1; n <= Math.min(maxItems, sorted.length); n++) {
    /** @type {Tx[] | null} */
    let best = null;
    /** @param {number} from @param {number} sum @param {Tx[]} got */
    const walk = (from, sum, got) => {
      if (got.length === n) {
        const o = off.get(sum - target);
        if (o && (!best || got.length + o.length < best.length)) best = [...got, ...o];
        return;
      }
      for (let i = from; i < sorted.length; i++) {
        const s = sum - sorted[i].amount;
        if (s > target + max) continue;
        walk(i + 1, s, [...got, sorted[i]]);
      }
    };
    walk(0, 0, []);
    if (best) return best;
  }
  return null;
}

/**
 * @param {Tx[]} txs
 * @returns {AmazonResult}
 */
export function matchAmazon(txs) {
  /** @type {AmazonResult} */
  const out = { matched: new Map(), unsure: new Map() };
  const all = txs.filter(isAmazonItem);
  if (!all.length) return out;
  const first = all.reduce((m, t) => (t.date < m ? t.date : m), all[0].date);
  const order = (/** @type {Tx} */ a, /** @type {Tx} */ b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1);
  // 商品明細が始まる前の請求は、比べるものがないので対象にしない
  const charges = txs.filter((t) => isAmazonCharge(t) && dayDiff(first, t.date) >= -AMAZON_WINDOW.before).sort(order);

  /** @type {Map<string, Tx[]>} */
  const days = new Map();
  for (const t of [...all].sort(order)) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  /** @type {Set<string>} */
  const used = new Set();
  const left = (/** @type {string} */ d) => (days.get(d) ?? []).filter((t) => !used.has(t.id));
  const open = () => charges.filter((c) => !out.matched.has(c.id));
  /** @param {Tx[]} cs @param {Tx[]} ts @param {AmazonHow} how */
  const take = (cs, ts, how) => {
    for (const t of ts) used.add(t.id);
    for (const c of cs) out.matched.set(c.id, { itemIds: ts.map((t) => t.id), how });
  };
  /** 請求日 → 商品明細の日と日数の差（何度も使うので覚えておく） @type {Map<string, {d: string, gap: number}[]>} */
  const gaps = new Map();
  /** 請求に近い日から順に。 @param {string} date @param {number} max */
  const near = (date, max) => {
    let list = gaps.get(date);
    if (!list) {
      list = [...days.keys()]
        .map((d) => ({ d, gap: dayDiff(d, date) }))
        .filter((x) => x.gap >= -AMAZON_WINDOW.before)
        .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap));
      gaps.set(date, list);
    }
    return list.filter((x) => x.gap <= max).map((x) => x.d);
  };

  // 全額をポイント・ギフト券で払った商品は、請求が来ないので先に除く
  for (const d of days.keys()) {
    for (const i of left(d).filter((t) => t.amount > 0)) {
      const item = left(d).find((t) => t.amount === -i.amount);
      if (item) for (const t of [i, item]) used.add(t.id);
    }
  }

  /** 1つの請求を、近い組み合わせから決める。 @param {number} maxItems @param {boolean} withIncome @param {number} window @param {(ts: Tx[]) => AmazonHow} how */
  const pass = (maxItems, withIncome, window, how) => {
    /** @type {{c: Tx, d: string, gap: number}[]} */
    const cand = [];
    for (const c of open()) for (const d of near(c.date, window)) cand.push({ c, d, gap: Math.abs(dayDiff(d, c.date)) });
    cand.sort((a, b) => a.gap - b.gap || order(a.c, b.c));
    for (const { c, d } of cand) {
      if (out.matched.has(c.id)) continue;
      const rest = left(d);
      const items = rest.filter((t) => t.amount < 0);
      const incomes = withIncome ? rest.filter((t) => t.amount > 0) : [];
      if (!items.length) continue;
      const total = -[...items, ...incomes].reduce((s, t) => s + t.amount, 0);
      const hit = maxItems > 1 && total === -c.amount ? [...items, ...incomes] : items.length > MAX_ITEMS || incomes.length > MAX_INCOMES ? null : pick(items, incomes, -c.amount, maxItems);
      if (hit) take([c], hit, how(hit));
    }
  };
  pass(1, false, AMAZON_WINDOW.single, () => 'same');
  pass(1, true, AMAZON_WINDOW.combo, () => 'discount');
  pass(3, true, AMAZON_WINDOW.combo, () => 'bundle');

  // 分割発送：残った請求2〜3件の合計が、その日の残り全部の合計と同じ
  for (const d of days.keys()) {
    const rest = left(d);
    const total = -rest.reduce((s, t) => s + t.amount, 0);
    if (total <= 0) continue;
    const cs = open().filter((c) => near(c.date, AMAZON_WINDOW.split).includes(d));
    /** @type {Tx[] | null} */
    let hit = null;
    for (let i = 0; i < cs.length && !hit; i++) {
      for (let j = i + 1; j < cs.length && !hit; j++) {
        const s = -(cs[i].amount + cs[j].amount);
        if (s === total) hit = [cs[i], cs[j]];
        else if (s < total) {
          const k = cs.findIndex((c, x) => x > j && s - c.amount === total);
          if (k >= 0) hit = [cs[i], cs[j], cs[k]];
        }
      }
    }
    if (hit) take(hit, rest, 'split');
  }

  // 残りは決めない。金額の近い商品があれば候補として示す
  for (const c of open()) {
    /** @type {{t: Tx, diff: number} | null} */
    let best = null;
    for (const d of near(c.date, AMAZON_WINDOW.combo)) {
      for (const t of left(d)) {
        const diff = Math.abs(t.amount - c.amount);
        if (t.amount < 0 && diff <= -c.amount * 0.3 && (!best || diff < best.diff)) best = { t, diff };
      }
    }
    out.unsure.set(c.id, best?.t.id ?? '');
  }
  return out;
}

/**
 * 商品名からの分類候補（上から順に最初に当たったもの）。候補を出すだけで、確定は本人が行う。
 * @type {[RegExp, import('./categorize.js').Cat][]}
 */
const HINTS = [
  [/^(配送料|輸入税)|延長保証|長期保証|製品保証/, { category: 'その他', subcategory: '雑費' }],
  [/炊飯器|洗濯機|掃除機|冷蔵庫|電子レンジ/, { category: '特別な支出', subcategory: '家具・家電' }],
  [/ギフトラッピング|ギフト券/, { category: '交際費', subcategory: 'プレゼント代' }],
  [/for Prime Video|アニメチャンネル|amiibo|Nintendo|-Switch|(?<![A-Z])PS[45]\b|ゲームソフト|Blu-?ray|DVD/i, { category: '趣味・娯楽', subcategory: '映画・音楽・ゲーム' }],
  [/コミックス|COMICS|コミック|文庫|新書|ハンドブック|ドリル|入門|教科書|Audible|Kindle\+|ガイドブック|ワーク .*年度/i, { category: '教養・教育', subcategory: '書籍' }],
  [/\d+ ?月号|\d+ 月 ?号|マガジン|Vol\.\d+/i, { category: '教養・教育', subcategory: '新聞・雑誌' }],
  [/第[1-3１-３](類|①)|医薬品】/, { category: '健康・医療', subcategory: '薬' }],
  [/歯間|歯周|歯ブラシ|替えブラシ|デンタル|フロス|マウスウォッシュ|歯[みミ]がき|歯磨|サポーター|体温計|体組成計|筋膜|腰枕/, { category: '健康・医療', subcategory: 'ボディケア' }],
  [/美容液|化粧水|クレンジング|洗顔|マスカラ|ファンデ|プライマー|プロテクトベース|毛穴|(?<!グ)リップ|ヘアブラシ|ヘアクリップ|フィニッシングブラシ|ヘアゴム|ゴムリング|日焼け止め/, { category: '衣服・美容', subcategory: '化粧品' }],
  [/シャンプー|コンディショナー|トリートメント|ボディソープ|ウォッシュ|ソープ|デオドラント|ナプキン|日用\)|昼用\)|洗剤|柔軟剤|消臭|除菌|ティッシュ|トイレ|虫よけ|アースノーマット/, { category: '日用品', subcategory: '日用品' }],
  [/スマホ|iPhone|iPad|Pixel|USB|HDMI|LAN|WiFi|Wi-Fi|ケーブル|充電|イヤホン|イヤフォン|キーボード|マウス|モニター|プリンター|インク|カードリーダー|Fire TV|カーペット|カーテン|電源|ライト|アンテナ|ブースター|Kindle|アラーム/i, { category: '特別な支出', subcategory: '家具・家電' }],
  [/コールマン|Coleman|ロゴス|キャプテンスタッグ|キャンプ|テント|ペグ|アウトドア|BBQ|保冷|ウォータータンク/i, { category: '趣味・娯楽', subcategory: 'アウトドア' }],
  [/ボール用|空気入れ|バスケット(ボール|LIVE)|ランニング|トレーニング/, { category: '趣味・娯楽', subcategory: 'スポーツ' }],
  [/サンシェード 車|車 サンシェード|車用/, { category: '自動車', subcategory: 'その他自動車' }],
  [/ボクサーパンツ|ショーツ|下着|シャツ|靴下|ソックス|スニーカー|靴紐|キャップ .*(メンズ|レディース)|着物|ブラジャー/, { category: '衣服・美容', subcategory: '衣服' }],
  [/学習帳|ノート|鉛筆|ペンケース|ペンスタンド|裁縫セット|リコーダー|上履き/, { category: '日用品', subcategory: '子育て用品' }],
  [/もち麦|お菓子|おやつ|カップヌードル|コーヒー|飲料|サーモン|お米/, { category: '食費', subcategory: '食料品' }],
  [/水切り|ピーラー|シャワーホース|ハンガー|収納|タオル|電池/, { category: '日用品', subcategory: '日用品' }],
  // 電子書籍の販売元。ほかの手がかりがないときだけ使う
  [/販売: Amazon Services International/i, { category: '教養・教育', subcategory: '書籍' }],
];

/** 商品名からの分類候補。 @param {string} name @returns {import('./categorize.js').Cat | null} */
export function amazonHint(name) {
  for (const [re, cat] of HINTS) if (re.test(name)) return cat;
  return null;
}

/** 分類がまだの商品か。 @param {Tx} t */
export const amazonUncategorized = (t) => isAmazonItem(t) && t.kind === 'expense' && t.category === '未分類';
