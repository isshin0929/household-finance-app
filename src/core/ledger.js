// @ts-check
/**
 * 台帳の構築。取り込んだ元ファイル＋手動の修正から、毎回決定的に家計簿を計算し直す。
 * （明細行を直接書き換えないので、同じファイルを何度取り込んでも結果は変わらない＝冪等）
 */
import { cardPayments, selfTransferPairs } from './transfers.js';
import { parseFile, splitPaymentMethod } from './parse.js';
import { amazonUncategorized, matchAmazon } from './amazon.js';
import { POINT_CAT, TRANSFER_CAT, UNCATEGORIZED, dictKeysFor, learnKeyFor, lookupDict, ruleCategory } from './categorize.js';
import { addMonths, chainName, dayDiff, monthOf, normText, settledName } from './util.js';

/**
 * @typedef {import('./parse.js').MfTransaction} MfTransaction
 * @typedef {import('./parse.js').PayPayRow} PayPayRow
 * @typedef {import('./parse.js').MfBalance} MfBalance
 * @typedef {import('./parse.js').MfSummary} MfSummary
 * @typedef {import('./categorize.js').CategoryDict} CategoryDict
 *
 * @typedef {object} StoredFile 取り込んだ元ファイル（IndexedDB にそのまま保存される）
 * @property {string} id        内容の SHA-256
 * @property {string} name
 * @property {string} text
 * @property {string} importedAt ISO 日時
 * @property {number} seq       取り込み順
 *
 * @typedef {object} UserState 手動の修正（これも保存対象）
 * @property {CategoryDict} dict                                 取引先 → カテゴリ
 * @property {Record<string, {category: string, subcategory: string}>} overrides  明細ID → カテゴリ（この行だけ）
 * @property {{mfId: string, ppId: string}[]} links               手動のチャージ対応付け
 * @property {Record<string, 'transfer'|'expense'>} kindOverrides  明細ID → 種別の手動指定（要確認の解消。expense は「振替にせず集計に残す」）
 * @property {Record<string, string>} memos                       明細ID → メモ
 * @property {Record<string, 'include'|'exclude'>} [fixedOverrides]  固定費の手動指定（取引先キー → 含める／外す）
 * @property {Record<string, 'yes'>} [newAccounts]  口座名 → 途中で新しく作った口座（それより前の記録は抜けていない）
 * @property {Record<string, number>} [surplusGoals]  年 → 年間で残したい額（黒字の目標）
 * @property {Record<string, 'yes'>} [endedCosts]  明細ID → もう払わない支出（黒字ペースの計算だけで除く）
 * @property {Record<string, import('./plans.js').Plan>} [plans]  これからの大きな支払い
 * @property {Record<string, import('./subs.js').Sub>} [subs]  サブスク
 * @property {Record<string, import('./subs.js').Loan>} [loans]  ローン
 * @property {Record<string, string>} [planDone]  予定ID|月 → 支払いの明細ID（明細がないときは 'paid'）
 * @property {Record<string, 'yes'|'no'>} [oneOffs]  明細ID → 一度きり（yes）／ふだんの収支（no＝候補から外す）
 * @property {Record<string, string>} [storeAliases]  お店ランキングでまとめる指定（店のキー → まとめ先のキー）
 *
 * @typedef {'expense'|'income'|'transfer'|'refund'|'point'} TxKind
 *
 * @typedef {object} Tx
 * @property {string} id
 * @property {'mf'|'paypay'} source
 * @property {string} date
 * @property {string} [time]
 * @property {number} amount        符号付き（支出・出金は負、収入・入金は正）
 * @property {string} description   内容（PayPay は取引先）
 * @property {string} merchant      辞書・集計用の取引先名
 * @property {string} account
 * @property {string} category
 * @property {string} subcategory
 * @property {{type: 'self'|'card'|'amazon', withId?: string, itemIds?: string[], active: boolean}} [auto]  自動で収支から外す判定（active が false なら本人が集計に戻した）
 * @property {boolean} [oneOff]  一度きりの入出金（手動の印）
 * @property {'mf'|'dict'|'rule'|'override'|'linked'|'system'|'none'} categorySource
 * @property {TxKind} kind
 * @property {string} origType      元の種別（MF: income/expense、PayPay: 取引内容）
 * @property {{credit: number, point: number, balance: number, other: number, labels: string[]}} [payment]
 * @property {string} [linkedId]
 * @property {string} [note]
 * @property {string} [memo]
 * @property {string} [bookedFrom]  元の日付（PayPayカード引き落としを利用月に計上し直した場合）
 * @property {string} fileId        最後にこの行を供給したファイル
 * @property {any} raw
 *
 * @typedef {object} ReviewItem
 * @property {'rtk-unmatched'|'charge-unmatched'|'refund-unlinked'|'unknown-content'|'amazon-charge'|'amazon-category'|'plan-paid'} type
 * @property {string} txId  amazon-category は全件で1つなので空文字
 * @property {string} message
 * @property {string} [planKey]  plan-paid の予定ID|月
 * @property {string} [candidateId]  対応していそうな明細
 * @property {boolean} [covered]  対応する相手側データの期間内か
 *
 * @typedef {object} CardRecon PayPayカード引き落としの照合
 * @property {string} txId
 * @property {string} debitDate
 * @property {number} debitAmount
 * @property {string} usageMonth
 * @property {boolean} covered
 * @property {number} creditPayments  利用月の支払い（クレジット分）
 * @property {number} creditCharges   利用月のクレジットからのチャージ
 * @property {number} creditRefunds   利用月のクレジットへの返金
 * @property {number} expected        creditPayments + creditCharges - creditRefunds
 * @property {number} diff            debitAmount - expected
 *
 * @typedef {object} LogEntry
 * @property {string} at
 * @property {string} message
 *
 * @typedef {object} Ledger
 * @property {Tx[]} transactions        日付降順
 * @property {Map<string, Tx>} byId
 * @property {{date: string, categories: MfBalance['categories'], fileId: string}[]} balances 日付昇順
 * @property {MfSummary[]} summaries
 * @property {any[]} holdings
 * @property {ReviewItem[]} reviews
 * @property {CardRecon[]} cardRecon
 * @property {LogEntry[]} log
 * @property {{mf: {from: string, to: string}|null, paypayMonths: Set<string>}} coverage
 * @property {Set<string>} newAccounts  本人が「新しく作った」と答えた口座
 * @property {{file: StoredFile, kind: string, count: number, error?: string}[]} files
 * @property {Map<string, string>} renamed  表記が変わる前の明細ID → 今の明細ID
 */

export const RTK_PATTERN = /RTK\s*ペイペイ/i;
export const PAYPAY_CARD_PATTERN = /(PAYPAY|ペイペイ)\s*カ[-ー‐－]?ド/i;
/** 銀行振替日と PayPay チャージ日の許容差（日）。 */
export const CHARGE_WINDOW = { before: 1, after: 3 };
/** 返金を元の支払いに紐付ける探索範囲（日）。 */
export const REFUND_WINDOW_DAYS = 120;

/** @returns {UserState} */
export function emptyUserState() {
  return { dict: {}, overrides: {}, links: [], kindOverrides: {}, memos: {}, fixedOverrides: {}, oneOffs: {}, endedCosts: {}, newAccounts: {}, storeAliases: {}, plans: {}, planDone: {}, subs: {}, loans: {}, surplusGoals: {} };
}

/**
 * 毎朝の自動取得ファイル（mf-transactions-YYYY-MM-DD.json など）の日付。それ以外のファイルは空文字。
 * @param {string} name
 */
export function dailyFileDate(name) {
  return /^mf-(?:transactions|balances|holdings|summaries)-(\d{4}-\d{2}-\d{2})(?!\d)/i.exec(name)?.[1] ?? '';
}

/**
 * 計算に使う順番。日付のないファイルを取り込み順に並べ、そのあとに日次ファイルを名前の日付順に並べる。
 * 取り込んだ順番（Drive が返す順など）に関係なく、新しい日付の内容が正になる。
 * @param {StoredFile[]} files
 */
export function applyOrder(files) {
  return files
    .map((f) => ({ f, d: dailyFileDate(f.name) }))
    .sort((a, b) => (a.d === b.d ? a.f.seq - b.f.seq : a.d < b.d ? -1 : 1))
    .map((x) => x.f);
}

/**
 * 複数ファイルにまたがるレコードを「キーごとの件数はファイル内件数の最大値」で統合する（多重集合の和）。
 * 同じ日・同じ店・同じ金額の正当な複数件は残し、重なったファイル同士の重複だけを消す。
 * 同じキーのレコードは後から取り込んだファイルの内容を正とする。
 *
 * snapshot のファイル（日次の自動取得）は、その期間の明細の全部とみなす。期間内にあるのにそのファイルにない行は、
 * 元データで消えた（削除・振替への変更など）と判断して外し、ログに残す。ただし次の行は外さない。
 * - そのファイルにも、同じ日の残高（liveGroups）にも出てこない口座の行（口座の連携が切れただけの可能性がある）
 * - 日次ファイルより後に取り込んだ、日付のないファイルにある行（keepKeys）
 * @template T
 * @param {{fileId: string, records: T[], snapshot?: boolean, keepKeys?: Map<string, number>, liveGroups?: Set<string>}[]} files 適用順
 * @param {(r: T) => string} keyOf
 * @param {object} [opt]
 * @param {(r: T) => string} [opt.looseKeyOf] 内容の表記ゆれ検出用（キーより粗い）
 * @param {(r: T) => string} [opt.dateOf]
 * @param {(r: T) => string} [opt.groupOf] 口座（snapshot で消えた行の判定用）
 * @param {(r: T) => string} [opt.describe]
 * @param {(r: T) => string} [opt.nameOf] 粗いキーが同じ行が複数あるとき、どれとどれが同じ行かを決める名前
 * @param {(oldKey: string, newKey: string, count: number) => void} [opt.onRename] 置き換えたキーと、引き継げる件数
 * @param {(a: T, b: T) => boolean} [opt.same]
 * @param {LogEntry[]} [opt.log]
 * @returns {{key: string, index: number, record: T, fileId: string}[]}
 */
export function mergeMultiset(files, keyOf, opt = {}) {
  /** @type {Map<string, {records: T[], fileId: string}>} */
  const merged = new Map();
  for (const f of files) {
    /** @type {Map<string, T[]>} */
    const groups = new Map();
    let minDate = '';
    let maxDate = '';
    for (const r of f.records) {
      const k = keyOf(r);
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
      if (opt.dateOf) {
        const d = opt.dateOf(r);
        if (!minDate || d < minDate) minDate = d;
        if (!maxDate || d > maxDate) maxDate = d;
      }
    }

    // 表記ゆれ（内容だけが変わった行）の検出：既存キーがこのファイルの期間内にあるのに現れず、
    // 粗いキーが一致する新しいキーが1対1で存在する場合、新しい方で置き換える。
    if (opt.looseKeyOf && opt.dateOf && minDate) {
      /** @type {Map<string, string[]>} */
      const missingByLoose = new Map();
      for (const [k, v] of merged) {
        const d = opt.dateOf(v.records[0]);
        if (d < minDate || d > maxDate || groups.has(k)) continue;
        const lk = opt.looseKeyOf(v.records[0]);
        missingByLoose.set(lk, [...(missingByLoose.get(lk) ?? []), k]);
      }
      /** @type {Map<string, string[]>} */
      const newByLoose = new Map();
      for (const [k, rs] of groups) {
        if (merged.has(k)) continue;
        const lk = opt.looseKeyOf(rs[0]);
        newByLoose.set(lk, [...(newByLoose.get(lk) ?? []), k]);
      }
      for (const [lk, oldKeys] of missingByLoose) {
        const newKeys = newByLoose.get(lk) ?? [];
        /** @type {[string, string][]} */
        let pairs = [];
        if (oldKeys.length === 1 && newKeys.length === 1) pairs = [[oldKeys[0], newKeys[0]]];
        else if (opt.nameOf) {
          // 同じ日・同じ額の行が複数あるときは、名前から1つに決まるものだけ
          const nameOf = opt.nameOf;
          const olds = oldKeys.map((k) => ({ k, n: nameOf(/** @type {any} */ (merged.get(k)).records[0]) }));
          const news = newKeys.map((k) => ({ k, n: nameOf(/** @type {T[]} */ (groups.get(k))[0]) }));
          for (const o of olds) {
            const hit = news.filter((x) => x.n === o.n);
            if (hit.length === 1 && olds.filter((x) => x.n === o.n).length === 1) pairs.push([o.k, hit[0].k]);
          }
        }
        for (const [oldKey, newKey] of pairs) {
          const old = /** @type {{records: T[]}} */ (merged.get(oldKey));
          const now = /** @type {T[]} */ (groups.get(newKey));
          merged.delete(oldKey);
          opt.onRename?.(oldKey, newKey, Math.min(old.records.length, now.length));
          opt.log?.push({
            at: f.fileId,
            message: `表記の変更を検出し、後から取り込んだ内容で置き換えました: 「${opt.describe?.(old.records[0]) ?? oldKey}」→「${opt.describe?.(now[0]) ?? newKey}」`,
          });
        }
      }
    }

    for (const [k, rs] of groups) {
      const cur = merged.get(k);
      if (!cur) {
        merged.set(k, { records: rs, fileId: f.fileId });
        continue;
      }
      const changed = opt.same ? rs.some((r, i) => cur.records[i] && !opt.same?.(cur.records[i], r)) : false;
      if (changed) {
        opt.log?.push({ at: f.fileId, message: `内容の更新を反映しました: ${opt.describe?.(rs[0]) ?? k}` });
      }
      // 後から取り込んだ方を正とする（件数は多い方を採用）
      const records = rs.length >= cur.records.length ? rs : [...rs, ...cur.records.slice(rs.length)];
      merged.set(k, { records, fileId: f.fileId });
    }

    if (f.snapshot && opt.dateOf && minDate) {
      const seenGroups = new Set([...(f.liveGroups ?? []), ...f.records.map((r) => opt.groupOf?.(r) ?? '')]);
      for (const [k, v] of merged) {
        const r = v.records[0];
        const d = opt.dateOf(r);
        if (d < minDate || d > maxDate || !seenGroups.has(opt.groupOf?.(r) ?? '')) continue;
        const keep = Math.max(groups.get(k)?.length ?? 0, f.keepKeys?.get(k) ?? 0);
        const gone = v.records.length - keep;
        if (gone <= 0) continue;
        if (keep) merged.set(k, { ...v, records: v.records.slice(0, keep) });
        else merged.delete(k);
        opt.log?.push({ at: f.fileId, message: `マネーフォワードの新しい明細にないため集計から外しました: ${opt.describe?.(r) ?? k}${gone > 1 ? `（${gone}件）` : ''}` });
      }
    }
  }
  /** @type {{key: string, index: number, record: T, fileId: string}[]} */
  const out = [];
  for (const [key, v] of merged) v.records.forEach((record, index) => out.push({ key, index, record, fileId: v.fileId }));
  return out;
}

/** @param {MfTransaction} t */
export function mfKey(t) {
  return [t.date, t.type, t.amount, normText(t.description), normText(t.account?.institution_name), normText(t.account?.name)].join('|');
}
/** @param {MfTransaction} t */
function mfLooseKey(t) {
  return [t.date, t.type, t.amount, normText(t.account?.institution_name), normText(t.account?.name)].join('|');
}
/** @param {PayPayRow} r */
export function paypayKey(r) {
  return `${r.txNo}|${r.content}`;
}

/** @param {string} key */
function shortHash(key) {
  // FNV-1a 32bit（ID を短くするだけで、安全性は不要）
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * 資産・残高の表示から除く分類（本人の決定）。
 * 住宅ローン・確定拠出年金はマネーフォワードとの連携が途中で外れ、推移が実態と合わないため。
 */
export const EXCLUDED_ASSET_CATEGORIES = ['住宅ローン', '確定拠出年金'];

/** 前回読んだファイルと結果。分類などを直すたびに全ファイルを読み直さないためのもの @type {{files: StoredFile[], out: ReturnType<typeof mergeFiles>} | null} */
let lastRead = null;
/** ファイルの並びが前回と同じなら、前回の結果を使う。 @param {StoredFile[]} files */
function readFiles(files) {
  if (lastRead && lastRead.files.length === files.length && lastRead.files.every((f, i) => f === files[i])) return lastRead.out;
  const out = mergeFiles(files);
  lastRead = { files: [...files], out };
  return out;
}

/** ファイルを読み、重複を除いた明細・残高にまとめる（手動の修正には関わらない部分。結果は書き換えないこと）。 @param {StoredFile[]} storedFiles */
function mergeFiles(storedFiles) {
  /** @type {LogEntry[]} */
  const log = [];
  const files = applyOrder(storedFiles);

  /** @type {{fileId: string, records: MfTransaction[], daily: string, seq: number}[]} */ const mfTxFiles = [];
  /** @type {Map<string, Set<string>>} 日次の残高ファイルの日付 → 載っている口座（連携が続いている口座） */
  const liveAccounts = new Map();
  /** @type {{fileId: string, records: PayPayRow[]}[]} */ const ppFiles = [];
  /** @type {Map<string, {date: string, categories: MfBalance['categories'], fileId: string}>} */
  const balanceByDate = new Map();
  /** @type {Map<string, MfSummary>} */ const summaryByMonth = new Map();
  /** @type {any[]} */ let holdings = [];
  /** @type {Ledger['files']} */ const fileInfo = [];
  /** @type {Set<string>} */ const paypayMonths = new Set();

  for (const f of files) {
    try {
      const p = parseFile(f.name, f.text);
      fileInfo.push({ file: f, kind: p.kind, count: p.records.length });
      if (p.kind === 'mf-transactions') mfTxFiles.push({ fileId: f.id, records: p.records, daily: dailyFileDate(f.name), seq: f.seq });
      else if (p.kind === 'paypay-csv') {
        ppFiles.push({ fileId: f.id, records: p.records });
        if (p.records.length) {
          const ds = p.records.map((r) => r.date).sort();
          let m = monthOf(ds[0]);
          for (; m <= monthOf(ds[ds.length - 1]); m = addMonths(m, 1)) paypayMonths.add(m);
        }
      } else if (p.kind === 'mf-balances') {
        for (const b of p.records) balanceByDate.set(b.date, { ...b, categories: b.categories.filter((c) => !EXCLUDED_ASSET_CATEGORIES.includes(c.name)), fileId: f.id });
        const latest = p.records.reduce((a, b) => (b.date > a.date ? b : a), p.records[0]);
        const daily = dailyFileDate(f.name);
        if (daily && latest) liveAccounts.set(daily, new Set(latest.categories.flatMap((c) => (c.accounts ?? []).map((a) => normText(a.name)))));
      } else if (p.kind === 'mf-summaries') for (const s of p.records) summaryByMonth.set(s.month, s);
      else if (p.kind === 'mf-holdings') holdings = p.records.filter((x) => !EXCLUDED_ASSET_CATEGORIES.includes(String(/** @type {any} */ (x).asset_category ?? '')));
    } catch (e) {
      fileInfo.push({ file: f, kind: 'error', count: 0, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // ---- MF 明細 ----
  /** @type {Map<string, string>} 表記が変わる前のキー|番号 → 今のキー|番号 */
  const renamedKeys = new Map();
  const undated = mfTxFiles.filter((f) => !f.daily);
  const mfFiles = mfTxFiles.map((f) => {
    if (!f.daily) return f;
    /** @type {Map<string, number>} */
    const keepKeys = new Map();
    for (const u2 of undated) {
      if (u2.seq < f.seq) continue;
      /** @type {Map<string, number>} */
      const n = new Map();
      for (const r of u2.records) n.set(mfKey(r), (n.get(mfKey(r)) ?? 0) + 1);
      for (const [k, c] of n) keepKeys.set(k, Math.max(c, keepKeys.get(k) ?? 0));
    }
    return { ...f, snapshot: true, keepKeys, liveGroups: liveAccounts.get(f.daily) };
  });
  const mfMerged = mergeMultiset(mfFiles, mfKey, {
    looseKeyOf: mfLooseKey,
    dateOf: (t) => t.date,
    groupOf: (t) => normText(t.account?.name || t.account?.institution_name),
    describe: (t) => `${t.date} ${t.description} ¥${t.amount}`,
    nameOf: (t) => settledName(normText(t.description)).toLowerCase(),
    onRename: (a, b, n) => {
      for (let i = 0; i < n; i++) renamedKeys.set(mfId(a, i), mfId(b, i));
    },
    same: (a, b) => a.category === b.category && a.subcategory === b.subcategory,
    log,
  });
  /** @type {Tx[]} */
  const mfTxs = [];
  let mfFrom = '';
  let mfTo = '';
  for (const { key, index, record: t, fileId } of mfMerged) {
    if (!mfFrom || t.date < mfFrom) mfFrom = t.date;
    if (!mfTo || t.date > mfTo) mfTo = t.date;
    const desc = normText(t.description);
    mfTxs.push({
      id: mfId(key, index),
      source: 'mf',
      date: t.date,
      amount: t.type === 'expense' ? -Math.abs(t.amount) : Math.abs(t.amount),
      description: desc,
      merchant: desc,
      account: normText(t.account?.name || t.account?.institution_name) || '不明',
      category: t.category || UNCATEGORIZED.category,
      subcategory: t.subcategory || t.category || UNCATEGORIZED.subcategory,
      categorySource: 'mf',
      kind: t.type,
      origType: t.type,
      fileId,
      raw: t,
    });
  }

  // 月末に明細がなくても取り込みは済んでいることがあるので、終わりの日は毎朝のファイルの日付でも決める
  const fetchedTo = mfTxFiles.reduce((m, f) => (f.daily > m ? f.daily : m), mfTo);

  // ---- PayPay CSV ----
  const ppMerged = mergeMultiset(ppFiles, paypayKey, {
    describe: (r) => `${r.date} ${r.content} ${r.merchant}`,
    same: (a, b) => a.out === b.out && a.in === b.in && a.method === b.method,
    log,
  });
  const ppTxs = ppMerged.map(({ key, index, record: r, fileId }) => paypayTx(r, `pp:${shortHash(key)}:${index}`, fileId));
  // 何度か表記が変わった行は、最後の明細IDまでたどる
  /** @type {Map<string, string>} */
  const renamed = new Map();
  for (const id of renamedKeys.keys()) {
    let to = id;
    for (const seen = new Set(); renamedKeys.has(to) && !seen.has(to); ) {
      seen.add(to);
      to = /** @type {string} */ (renamedKeys.get(to));
    }
    if (to !== id) renamed.set(id, to);
  }
  return { mfTxs, ppTxs, mfFrom, mfTo, fetchedTo, balanceByDate, summaryByMonth, holdings, paypayMonths, fileInfo, log, renamed };
}

/** @param {string} key @param {number} index */
const mfId = (key, index) => `mf:${shortHash(key)}:${index}`;

/** 明細IDで覚えている項目 */
const ID_MAPS = /** @type {const} */ (['overrides', 'kindOverrides', 'memos', 'oneOffs', 'endedCosts']);
/**
 * 表記が変わって明細IDが変わった行へ、メモ・分類・印などを移す（変わるものがなければ同じものを返す）。
 * @template {UserState & {dismissed?: Record<string, true>}} U @param {U} user @param {Map<string, string>} renamed @returns {U}
 */
export function moveRenamed(user, renamed) {
  if (!renamed.size) return user;
  /** @type {any} */
  let next = user;
  /** @param {string} k @param {(key: string) => string|undefined} to */
  const moveKeys = (k, to) => {
    const src = /** @type {any} */ (user)[k] ?? {};
    for (const key of Object.keys(src)) {
      const now = to(key);
      if (!now) continue;
      if (next === user) next = { ...user };
      if (next[k] === src) next[k] = { ...src };
      // 新しい行にもう付いていれば、そちらを残す
      if (!(now in next[k])) next[k][now] = src[key];
      delete next[k][key];
    }
  };
  for (const k of ID_MAPS) moveKeys(k, (id) => renamed.get(id));
  moveKeys('dismissed', (key) => {
    const i = key.indexOf(':');
    const now = renamed.get(key.slice(i + 1));
    return now && `${key.slice(0, i)}:${now}`;
  });
  if ((user.links ?? []).some((l) => renamed.has(l.mfId))) next = { ...next, links: user.links.map((l) => ({ ...l, mfId: renamed.get(l.mfId) ?? l.mfId })) };
  const done = Object.entries(user.planDone ?? {});
  if (done.some(([, id]) => renamed.has(id))) next = { ...next, planDone: Object.fromEntries(done.map(([k, id]) => [k, renamed.get(id) ?? id])) };
  return next;
}

/**
 * 台帳を構築する。
 * @param {StoredFile[]} storedFiles
 * @param {UserState} user
 * @returns {Ledger}
 */
export function buildLedger(storedFiles, user) {
  const R = readFiles(storedFiles);
  const { mfFrom, mfTo, fetchedTo, balanceByDate, summaryByMonth, holdings, paypayMonths, fileInfo, log, renamed } = R;
  const u = { ...emptyUserState(), ...moveRenamed(user, renamed) };
  // 分類や振替の判定で書き換えるので、毎回写しを作る
  const ppTxs = R.ppTxs.map((t) => ({ ...t }));
  const txs = [...R.mfTxs.map((t) => ({ ...t })), ...ppTxs];

  const byId = new Map(txs.map((t) => [t.id, t]));
  /** @type {ReviewItem[]} */
  const reviews = [];

  // ---- ポイント獲得を支払い行に紐付け（同じ取引番号） ----
  /** @type {Map<string, Tx>} */
  const paymentByTxNo = new Map();
  for (const t of ppTxs) if (t.origType === '支払い' || t.origType === '請求書払い') paymentByTxNo.set(t.raw.txNo, t);
  for (const t of ppTxs) {
    if (t.kind === 'point') {
      const p = paymentByTxNo.get(t.raw.txNo);
      if (p) t.linkedId = p.id;
    }
  }

  // ---- 返金を元の支払いに紐付け ----
  for (const t of ppTxs) {
    if (t.kind !== 'refund') continue;
    const chain = chainName(t.merchant);
    const cands = ppTxs
      .filter((p) => p.kind === 'expense' && chainName(p.merchant) === chain && p.date <= t.date && dayDiff(p.date, t.date) <= REFUND_WINDOW_DAYS)
      .sort((a, b) => (b.raw.dateTime > a.raw.dateTime ? 1 : -1));
    const exact = cands.find((p) => -p.amount === t.amount);
    const enough = cands.find((p) => -p.amount >= t.amount);
    const hit = exact ?? enough ?? cands[0];
    if (hit) {
      t.linkedId = hit.id;
      t.note = `「${hit.date} ${hit.description}」の返金（相殺）`;
    } else {
      reviews.push({ type: 'refund-unlinked', txId: t.id, message: '返金の元になった支払いが見つかりません（取引先名でカテゴリを推定しています）' });
    }
  }

  // ---- チャージ：MF「RTK ペイペイ」と PayPay「チャージ」の対応付け ----
  const rtk = txs.filter((t) => t.source === 'mf' && t.kind === 'expense' && RTK_PATTERN.test(t.description));
  const charges = ppTxs.filter((t) => t.origType === 'チャージ');
  /** @type {Map<string, string>} */ const pair = new Map(); // mfId -> ppId
  /** @type {Set<string>} */ const usedPp = new Set();
  for (const l of u.links) {
    if (byId.has(l.mfId) && byId.has(l.ppId) && !pair.has(l.mfId) && !usedPp.has(l.ppId)) {
      pair.set(l.mfId, l.ppId);
      usedPp.add(l.ppId);
    }
  }
  /** @type {{m: Tx, p: Tx, d: number}[]} */
  const cand = [];
  for (const m of rtk) {
    if (pair.has(m.id)) continue;
    for (const p of charges) {
      if (usedPp.has(p.id) || p.amount !== -m.amount) continue;
      const d = dayDiff(p.date, m.date); // 銀行側の日付 - チャージ日
      if (d >= -CHARGE_WINDOW.before && d <= CHARGE_WINDOW.after) cand.push({ m, p, d });
    }
  }
  cand.sort((a, b) => Math.abs(a.d) - Math.abs(b.d) || (a.p.raw.dateTime < b.p.raw.dateTime ? -1 : 1));
  for (const { m, p } of cand) {
    if (pair.has(m.id) || usedPp.has(p.id)) continue;
    pair.set(m.id, p.id);
    usedPp.add(p.id);
  }
  for (const [mfId, ppId] of pair) {
    const m = /** @type {Tx} */ (byId.get(mfId));
    const p = /** @type {Tx} */ (byId.get(ppId));
    toTransfer(m, `PayPayチャージ（${p.date}）と対応付け済み`);
    m.linkedId = p.id;
    p.linkedId = m.id;
    p.note = `銀行の「${m.description}」（${m.date}）と対応付け済み`;
  }
  for (const m of rtk) {
    if (pair.has(m.id)) continue;
    const covered = paypayMonths.has(monthOf(m.date));
    const forced = u.kindOverrides[m.id];
    if (forced === 'transfer') {
      toTransfer(m, '手動で振替に指定');
      continue;
    }
    if (forced === 'expense') {
      m.note = '確認済み：支出として計上';
      continue;
    }
    m.note = '要確認：PayPayのチャージと対応付けできません（支出として計上中）';
    reviews.push({
      type: 'rtk-unmatched',
      txId: m.id,
      covered,
      message: covered
        ? 'PayPay CSV に同額のチャージがありません。支出として計上したままにしています'
        : 'この月の PayPay CSV が未取り込みのため対応付けできません。支出として計上したままにしています',
    });
  }
  for (const p of charges) {
    if (usedPp.has(p.id)) continue;
    const bank = p.payment?.other ? !/PayPay証券|ギフト/.test(p.raw.method) : false;
    if (!bank) continue; // カード・証券・ギフトカードからのチャージは銀行側に現れない
    const covered = !!mfFrom && p.date >= mfFrom && p.date <= mfTo;
    if (covered) {
      reviews.push({ type: 'charge-unmatched', txId: p.id, covered, message: '銀行口座からのチャージですが、MF 側に対応する「RTK ペイペイ」が見つかりません' });
    }
  }

  // ---- PayPayカード引き落とし ----
  /** @type {CardRecon[]} */
  const cardRecon = [];
  for (const m of txs) {
    if (m.source !== 'mf' || m.kind !== 'expense' || !PAYPAY_CARD_PATTERN.test(m.description)) continue;
    const usageMonth = addMonths(monthOf(m.date), -1); // 月末締め・翌27日（休日は翌営業日）払い
    const inMonth = ppTxs.filter((t) => monthOf(t.date) === usageMonth && t.payment);
    const creditPayments = inMonth.filter((t) => t.kind === 'expense').reduce((s, t) => s + (t.payment?.credit ?? 0), 0);
    const creditCharges = inMonth.filter((t) => t.origType === 'チャージ').reduce((s, t) => s + (t.payment?.credit ?? 0), 0);
    const creditRefunds = inMonth.filter((t) => t.kind === 'refund').reduce((s, t) => s + (t.payment?.credit ?? 0), 0);
    const expected = creditPayments + creditCharges - creditRefunds;
    cardRecon.push({ txId: m.id, debitDate: m.date, debitAmount: -m.amount, usageMonth, covered: paypayMonths.has(usageMonth), creditPayments, creditCharges, creditRefunds, expected, diff: -m.amount - expected });
    const forced = u.kindOverrides[m.id];
    if (paypayMonths.has(usageMonth)) {
      toTransfer(m, `PayPayカード引き落とし（${usageMonth} 利用分は PayPay CSV の支払い行で計上）`);
    } else if (forced === 'transfer') {
      toTransfer(m, '手動で振替に指定');
    } else {
      // 利用月の CSV がない：引き落とし額を「利用月の支出」として計上する（店別の内訳なし）。
      // 引き落とし月の支出は（CSV があれば）CSV の支払い行で計上されるので二重計上にならず、
      // 利用月の CSV を後から取り込めば自動で振替に切り替わる。
      m.bookedFrom = m.date;
      m.date = lastDayOf(usageMonth);
      m.category = '現金・カード';
      m.subcategory = 'カード引き落とし';
      m.note = `PayPayカード ${usageMonth} 利用分（${m.bookedFrom} 引き落とし）。PayPay CSV 未取り込みのため店別の内訳なし`;
    }
  }

  // ---- 口座間の移動・明細のあるカードへの支払い（収支から外す） ----
  const cardAccounts = new Set([...balanceByDate.values()].flatMap((b) => b.categories.filter((c) => /クレジットカード/.test(c.name)).flatMap((c) => (c.accounts ?? []).map((a) => normText(a.name)))));
  const isCard = (/** @type {Tx} */ t) => cardAccounts.has(t.account) || /カード/.test(t.account);
  for (const [o, i] of selfTransferPairs(txs, isCard)) {
    const active = u.kindOverrides[o.id] !== 'expense' && u.kindOverrides[i.id] !== 'expense';
    o.auto = { type: 'self', withId: i.id, active };
    i.auto = { type: 'self', withId: o.id, active };
    if (!active) continue;
    o.linkedId = i.id;
    i.linkedId = o.id;
    toTransfer(o, `自分・家族の口座どうしの移動（${i.date} ${i.account}へ）`);
    toTransfer(i, `自分・家族の口座どうしの移動（${o.date} ${o.account}から）`);
  }
  for (const { tx, account } of cardPayments(txs, isCard)) {
    const active = u.kindOverrides[tx.id] !== 'expense';
    tx.auto = { type: 'card', active };
    if (active) toTransfer(tx, `${account}への支払い（買い物は${account}の明細で計上）`);
  }

  // ---- Amazon の請求（商品明細があるものは、買い物が二重にならないよう収支から外す） ----
  const amazon = matchAmazon(txs);
  for (const t of txs) {
    const m = amazon.matched.get(t.id);
    if (!m && !amazon.unsure.has(t.id)) continue;
    const forced = u.kindOverrides[t.id];
    if (!m && !forced) {
      const c = byId.get(amazon.unsure.get(t.id) ?? '');
      reviews.push({ type: 'amazon-charge', txId: t.id, candidateId: c?.id, message: c ? '金額が近い商品明細があります' : '近い商品明細が見つかりません' });
      continue;
    }
    const active = forced !== 'expense';
    t.auto = { type: 'amazon', itemIds: m?.itemIds ?? [], active };
    if (active) toTransfer(t, 'Amazonの請求（買い物は商品明細で計上）');
  }

  // ---- 未知の取引内容 ----
  for (const t of ppTxs) {
    if (t.note?.startsWith('未対応の取引内容')) reviews.push({ type: 'unknown-content', txId: t.id, message: t.note });
  }

  // ---- カテゴリ ----
  // 手動で振替に指定した明細（自分の口座への振込など）
  for (const t of txs) {
    if (u.kindOverrides[t.id] === 'transfer' && (t.kind === 'expense' || t.kind === 'income')) toTransfer(t, '手動で振替に指定');
  }
  for (const t of txs) applyCategory(t, u);
  // 返金は元の支払いのカテゴリに合わせる（カテゴリ別集計で相殺されるように）
  for (const t of txs) {
    if (t.kind === 'refund' && t.linkedId && !u.overrides[t.id]) {
      const p = byId.get(t.linkedId);
      if (p) {
        t.category = p.category;
        t.subcategory = p.subcategory;
        t.categorySource = 'linked';
      }
    }
  }
  const amazonTodo = txs.filter(amazonUncategorized).length;
  if (amazonTodo) reviews.push({ type: 'amazon-category', txId: '', message: `分類していないAmazonの商品が${amazonTodo}件あります` });
  for (const t of txs) if (u.memos[t.id]) t.memo = u.memos[t.id];
  for (const t of txs) if (u.oneOffs?.[t.id] === 'yes') t.oneOff = true;

  txs.sort((a, b) => (a.date === b.date ? ((b.time ?? '') > (a.time ?? '') ? 1 : -1) : b.date > a.date ? 1 : -1));

  return {
    transactions: txs,
    byId,
    balances: [...balanceByDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    summaries: [...summaryByMonth.values()].sort((a, b) => (a.month < b.month ? -1 : 1)),
    holdings,
    reviews,
    cardRecon: cardRecon.sort((a, b) => (a.debitDate < b.debitDate ? 1 : -1)),
    log,
    coverage: { mf: mfFrom ? { from: mfFrom, to: fetchedTo } : null, paypayMonths },
    newAccounts: new Set(Object.keys(u.newAccounts ?? {})),
    files: fileInfo,
    renamed,
  };
}

/** @param {string} ym YYYY-MM */
function lastDayOf(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/**
 * @param {Tx} t
 * @param {string} note
 */
function toTransfer(t, note) {
  t.kind = 'transfer';
  t.note = note;
}

/**
 * @param {Tx} t
 * @param {UserState} u
 */
function applyCategory(t, u) {
  if (t.kind === 'transfer') {
    Object.assign(t, TRANSFER_CAT, { categorySource: 'system' });
    return;
  }
  if (t.kind === 'point') {
    Object.assign(t, POINT_CAT, { categorySource: 'system' });
    return;
  }
  const o = u.overrides[t.id];
  if (o) {
    Object.assign(t, o, { categorySource: 'override' });
    return;
  }
  const d = lookupDict(u.dict, t.merchant);
  // 学習した分類は同じ向きの明細にだけ使う（支出で覚えた取引先を、その相手からの入金に当てない）
  if (d && (d.category === '収入') === (t.kind === 'income')) {
    t.category = d.category;
    t.subcategory = d.subcategory;
    t.categorySource = 'dict';
    return;
  }
  if (t.source === 'mf') return; // MF の既存カテゴリを引き継ぐ
  if (t.kind === 'income' && t.origType === 'チャージ') {
    Object.assign(t, { category: '収入', subcategory: '一時所得', categorySource: 'rule' });
    return;
  }
  // PayPay で個人に送ったお金（割り勘・立替など）。相手ごとに直すと次から自動で分類される
  if (t.kind === 'expense' && t.origType === '送った金額') {
    Object.assign(t, { category: 'その他', subcategory: '個人への送金', categorySource: 'rule' });
    return;
  }
  const r = t.kind === 'expense' || t.kind === 'refund' ? ruleCategory(t.merchant) : null;
  if (r) {
    Object.assign(t, r, { categorySource: 'rule' });
    return;
  }
  Object.assign(t, UNCATEGORIZED, { categorySource: 'none' });
}

/**
 * PayPay の1行を台帳の明細にする。
 * @param {PayPayRow} r
 * @param {string} id
 * @param {string} fileId
 * @returns {Tx}
 */
export function paypayTx(r, id, fileId) {
  const base = {
    id,
    source: /** @type {const} */ ('paypay'),
    date: r.date,
    time: r.dateTime.slice(11),
    description: r.merchant || r.content,
    merchant: r.merchant || r.content,
    account: 'PayPay',
    category: UNCATEGORIZED.category,
    subcategory: UNCATEGORIZED.subcategory,
    categorySource: /** @type {const} */ ('none'),
    origType: r.content,
    fileId,
    raw: r,
  };
  const c = r.content;
  if (c === '支払い' || c === '請求書払い') {
    return { ...base, kind: 'expense', amount: -r.out, payment: splitPaymentMethod(r.method, r.out), note: c === '請求書払い' ? '請求書払い' : undefined };
  }
  if (c === '送った金額') return { ...base, kind: 'expense', amount: -r.out, payment: splitPaymentMethod(r.method, r.out), note: '送金' };
  if (c === '受け取った金額') return { ...base, kind: 'income', amount: r.in, note: '受け取り' };
  if (c === '返金') return { ...base, kind: 'refund', amount: r.in, payment: splitPaymentMethod(r.method, r.in) };
  if (c === 'チャージ' && /ギフト/.test(r.method)) {
    // 受け取ったギフトカード（PayPayギフト等）でのチャージは収入として扱う
    return { ...base, kind: 'income', amount: r.in, description: `ギフトカードからのチャージ（${r.method}）`, note: '受け取ったギフトカード（収入）' };
  }
  if (c === 'チャージ') {
    return { ...base, kind: 'transfer', amount: r.in, description: `チャージ（${r.method}）`, payment: splitPaymentMethod(r.method, r.in), note: 'PayPay残高へのチャージ' };
  }
  if (c === '投資') return { ...base, kind: 'transfer', amount: -r.out, payment: splitPaymentMethod(r.method, r.out), note: '投資（振替）' };
  if (c === '銀行への出金' || c === '出金') return { ...base, kind: 'transfer', amount: -r.out, note: '出金（振替）' };
  if (/ポイント|残高の獲得|残高の取消|期限切れ/.test(c)) {
    const amount = r.in - r.out;
    const what = /期限切れ/.test(c) ? 'ポイント失効' : /取消/.test(c) ? 'ポイント・残高の取消' : 'ポイント・残高の獲得';
    return { ...base, kind: 'point', amount, description: `${what}${r.merchant ? `（${r.merchant}）` : ''}`, note: `${what}（収支には含めずポイント残高として管理）` };
  }
  // 未知の取引内容：金額の向きで支出 / 収入として仮計上し、要確認に出す
  return {
    ...base,
    kind: r.out > 0 ? 'expense' : 'income',
    amount: r.in - r.out,
    note: `未対応の取引内容「${c}」：${r.out > 0 ? '支出' : '収入'}として仮計上しています`,
  };
}

/**
 * カテゴリ修正を反映した新しい UserState を返す（辞書に学習させる）。
 * @param {UserState} u
 * @param {Tx} t
 * @param {{category: string, subcategory: string}} cat
 * @param {'merchant'|'row'} scope 取引先全体に適用 / この行だけ
 * @param {(m: string) => string} learnKeyFor
 * @returns {UserState}
 */
export function withCategoryEdit(u, t, cat, scope, learnKeyFor) {
  const next = { ...u, dict: { ...u.dict }, overrides: { ...u.overrides } };
  if (scope === 'row') {
    next.overrides[t.id] = cat;
  } else {
    next.dict[learnKeyFor(t.merchant)] = { ...cat, updatedAt: new Date().toISOString() };
    // 同じ取引先の個別指定は辞書に揃える
    delete next.overrides[t.id];
  }
  return next;
}

/**
 * お店の明細すべての分類をそろえる（null なら学習した分類を消して自動に戻す）。「この明細だけ変更」した指定は残す。
 * @param {UserState} u @param {Tx[]} rows  そのお店の全期間の明細 @param {{category: string, subcategory: string}|null} cat
 * @returns {UserState}
 */
export function withStoreCategory(u, rows, cat) {
  const dict = { ...u.dict };
  for (const m of new Set(rows.map((t) => t.merchant))) for (const k of dictKeysFor(m)) delete dict[k];
  if (cat) {
    const updatedAt = new Date().toISOString();
    for (const t of rows) dict[learnKeyFor(t.merchant)] = { ...cat, updatedAt };
  }
  return { ...u, dict };
}
