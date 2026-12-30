// @ts-check
/**
 * 収支から外す明細を見つける（DOM 非依存）。
 * - self：自分・家族の口座どうしの移動（出た側と入った側の両方が明細にあるもの）
 * - card：明細を取り込んでいるカードへの支払い（買い物の明細と二重になる）
 */
import { addMonths, dayDiff, monthOf } from './util.js';

/** @typedef {import('./ledger.js').Tx} Tx */

/** 出金と入金の日付のずれとして認める日数 */
export const SELF_WINDOW_DAYS = 3;

/** 口座名 → 銀行の明細に出る表記（foldKana 後）。 @type {[RegExp, RegExp][]} */
const CARD_ISSUERS = [
  [/楽天カ-ド/, /ラクテンカ-ド|楽天カ-ド/],
  [/三井住友カ-ド/, /ミツイスミトモカ-ド|三井住友カ-ド/],
  [/イオン(カ-ド|フイナンシヤル)/, /イオンフイナンシヤル|イオンカ-ド/],
  [/エポスカ-ド/, /エポスカ-ド/],
  [/セゾンカ-ド|クレデイセゾン/, /クレデイセゾン|セゾンカ-ド/],
  [/JCB/i, /JCB|ジエ-シ-ビ-/i],
];

const SMALL = 'ァィゥェォャュョッ';
const LARGE = 'アイウエオヤユヨツ';
/** 銀行の表記ゆれをそろえる（小さいカナ → 大きいカナ、長音・ハイフン → 「-」）。 @param {string} s */
export function foldKana(s) {
  return s
    .normalize('NFKC')
    .replace(/[ァィゥェォャュョッ]/g, (c) => LARGE[SMALL.indexOf(c)])
    .replace(/[ー‐‑–—−－]/g, '-');
}

/** 名前ではない、銀行の明細によく出るカナ */
const GENERIC = /^(フリコミ|フリカエ|カ-ド|テスウリヨウ|フリコミテスウリヨウ|フリコミリヨウ|ギンコウ|シテン|リソク|オリソク|ニユウキン|シユツキン|キユウヨ|カブシキガイシヤ|インタ-ネツト|モバイル)$/;

/** 明細に出るカナの名前（3文字以上）。 @param {string} description @returns {Set<string>} */
function names(description) {
  return new Set((foldKana(description).match(/[ァ-ヶ-]{3,}/g) ?? []).filter((w) => /[ァ-ヶ]{3}/.test(w) && !GENERIC.test(w)));
}

/** 振込・口座あての移動と分かる表記か。 @param {string} d */
const looksTransfer = (d) => /振込|振替|送金|普通預金|依頼人|フリコミ/.test(d);

/**
 * 自分・家族の口座どうしの移動の対。
 * 別々の明細で、金額が同じ・向きが逆・日付が近く、同じ名前が両方に出るものだけを対にする。
 * @param {Tx[]} txs
 * @param {(t: Tx) => boolean} isCard カードの口座か（カードの購入と返品を対にしないため）
 * @returns {[Tx, Tx][]} [出金, 入金]
 */
export function selfTransferPairs(txs, isCard) {
  const mf = txs.filter((t) => t.source === 'mf' && !t.linkedId && !isCard(t));
  /** @type {Map<number, Tx[]>} */
  const ins = new Map();
  for (const t of mf) if (t.kind === 'income') ins.set(t.amount, [...(ins.get(t.amount) ?? []), t]);
  /** @type {{o: Tx, i: Tx, d: number, same: boolean}[]} */
  const cand = [];
  for (const o of mf) {
    if (o.kind !== 'expense') continue;
    for (const i of ins.get(-o.amount) ?? []) {
      const d = Math.abs(dayDiff(o.date, i.date));
      if (d > SELF_WINDOW_DAYS || !(looksTransfer(o.description) || looksTransfer(i.description))) continue;
      const n = names(i.description);
      if ([...names(o.description)].some((w) => n.has(w))) cand.push({ o, i, d, same: o.account === i.account });
    }
  }
  // 日付が近いもの、口座名が違うものから決める（同じ銀行に2口座あると口座名が同じになるため、同名も認める）
  cand.sort((a, b) => a.d - b.d || Number(a.same) - Number(b.same) || (a.o.id < b.o.id ? -1 : 1));
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {[Tx, Tx][]} */
  const out = [];
  for (const { o, i } of cand) {
    if (used.has(o.id) || used.has(i.id)) continue;
    used.add(o.id);
    used.add(i.id);
    out.push([o, i]);
  }
  return out;
}

/**
 * 明細を取り込んでいるカードへの支払い。
 * 支払いの前月か前々月に、そのカードの明細があるときだけ対象にする（明細のないカードは支出に残す）。
 * @param {Tx[]} txs
 * @param {(t: Tx) => boolean} isCard
 * @returns {{tx: Tx, account: string}[]}
 */
export function cardPayments(txs, isCard) {
  /** @type {Map<string, Set<string>>} */
  const months = new Map();
  for (const t of txs) {
    if (t.source !== 'mf' || !isCard(t)) continue;
    if (!months.has(t.account)) months.set(t.account, new Set());
    months.get(t.account)?.add(monthOf(t.date));
  }
  /** @type {{tx: Tx, account: string}[]} */
  const out = [];
  for (const t of txs) {
    if (t.source !== 'mf' || t.kind !== 'expense' || isCard(t)) continue;
    const d = foldKana(t.description);
    for (const [account, ms] of months) {
      const issuer = CARD_ISSUERS.find(([name]) => name.test(foldKana(account)));
      if (!issuer?.[1].test(d)) continue;
      const m = monthOf(t.date);
      if (!ms.has(addMonths(m, -1)) && !ms.has(addMonths(m, -2))) continue;
      out.push({ tx: t, account });
      break;
    }
  }
  return out;
}
