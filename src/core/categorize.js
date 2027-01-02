// @ts-check
import { chainName, dictKey, settledName } from './util.js';

/**
 * @typedef {{category: string, subcategory: string}} Cat
 * @typedef {Record<string, Cat & {updatedAt?: string}>} CategoryDict 取引先キー → カテゴリ（手動修正で学習）
 */

export const UNCATEGORIZED = { category: '未分類', subcategory: '未分類' };
export const TRANSFER_CAT = { category: '振替', subcategory: '振替' };
export const POINT_CAT = { category: 'ポイント', subcategory: 'ポイント調整' };

/** MF のカテゴリ体系（大項目 → 中項目）。取り込んだ MF 明細のカテゴリもこれに追加される。 */
export const BASE_CATEGORIES = {
  食費: ['食料品', '外食', 'カフェ', '朝ご飯', '昼ご飯', '夜ご飯', 'その他食費'],
  日用品: ['日用品', 'ドラッグストア', '子育て用品', 'ペット用品', 'おこづかい', 'その他日用品'],
  趣味・娯楽: ['映画・音楽・ゲーム', '本', '旅行', 'スポーツ', 'アウトドア', 'その他趣味・娯楽'],
  交際費: ['交際費', '飲み会', 'プレゼント代', '冠婚葬祭', 'その他交際費'],
  交通費: ['電車', 'バス', 'タクシー', '飛行機', 'その他交通費'],
  衣服・美容: ['衣服', 'クリーニング', '美容院・理髪', '化粧品', 'アクセサリー', 'その他衣服・美容'],
  健康・医療: ['医療費', '薬', 'ボディケア', 'フィットネス', 'その他健康・医療'],
  自動車: ['自動車ローン', 'ガソリン', '駐車場', '車両', '車検・整備', '道路料金', '自動車保険', 'その他自動車'],
  教養・教育: ['書籍', '新聞・雑誌', '習いごと', '学費', '塾', 'その他教養・教育'],
  特別な支出: ['家具・家電', '住宅・リフォーム', 'その他特別な支出'],
  現金・カード: ['ATM引き出し', 'カード引き落とし', '電子マネー', 'その他現金・カード'],
  水道・光熱費: ['電気代', 'ガス・灯油代', '水道代', 'その他水道・光熱費'],
  通信費: ['携帯電話', '固定電話', 'インターネット', '放送視聴料', '情報サービス', '宅配便・運送', 'その他通信費'],
  住宅: ['家賃・地代', 'ローン返済', '管理費・積立金', '住宅', 'その他住宅'],
  税・社会保障: ['所得税・住民税', '年金保険料', '健康保険', 'その他税・社会保障'],
  保険: ['生命保険', '医療保険', 'その他保険'],
  その他: ['仕送り', '個人への送金', '事業経費', '事業投資', '寄付金', '雑費'],
  収入: ['給与', '一時所得', '事業・副業', '年金', '配当所得', 'その他入金'],
  未分類: ['未分類'],
};

/**
 * PayPay 取引先の初期分類ルール（チェーン名の部分一致）。手動修正（辞書）が常に優先される。
 * @type {[RegExp, Cat][]}
 */
const RULES = [
  // 先に判定したい紛らわしいもの（「まんが喫茶」は喫茶店ではない、など）
  [/まんが喫茶|漫画喫茶|ネットカフェ|カラオケ|第一興商|ビッグエコー|まねきねこ/i, { category: '趣味・娯楽', subcategory: 'その他趣味・娯楽' }],
  [/自動車学校|教習所/, { category: '教養・教育', subcategory: 'その他教養・教育' }],
  [/駐車場|パーキング|リパーク|akippa|タイムズ|Times/i, { category: '自動車', subcategory: '駐車場' }],
  // 食費
  [/ファミリーマート|セブン-?イレブン|ローソン|ミニストップ|デイリーヤマザキ|ヤマザキショップ|NewDays|ポプラ|セイコーマート/i, { category: '食費', subcategory: '食料品' }],
  [/スーパー|ユニー|アピタ|ピアゴ|イオン|バロー|マックスバリュ|業務スーパー|西友|ライフ|オークワ|フィール|FEEL|ドン・?キホーテ|ゲンキー|ヤマナカ|平和堂|ヨシヅヤ|アオキスーパー|カネスエ|生鮮|食品館|フレッシュマーケット|道の駅/i, { category: '食費', subcategory: '食料品' }],
  [/マクドナルド|すき家|吉野家|松屋|ガスト|サイゼリヤ|スシロー|くら寿司|はま寿司|丸亀製麺|来来亭|ラーメン|らーめん|らぁめん|タンメン|麺|ちゃんぽん|KFC|ケンタッキー|モスバーガー|コメダ|ココイチ|CoCo壱|焼肉|ステーキ|ブロンコビリー|さわやか|寿司|すし|鮨|餃子|王将|パスタ|ほっともっと|かまどや|オリジン|ジョイフル|夢庵|デニーズ|ビッグボーイ|やよい軒|はなまる|うどん|そば|蕎麦|鐘庵|きしめん|料理|食堂|レストラン|グリル|唐揚|からあげ|たこ焼|日高屋|ハイデイ日高|キリンシティ|居酒屋|ポチャ|カルビ大将|味噌煮込み|ピザ|カレー|スガキヤ|一刻魁堂|包子|点心/i, { category: '食費', subcategory: '外食' }],
  [/スターバックス|ドトール|タリーズ|カフェ|Café|cafe|珈琲|コーヒー|喫茶|ゴンチャ|コメダ/i, { category: '食費', subcategory: 'カフェ' }],
  [/サーティワン|ミスタードーナツ|クレープ|ジェラート|甘味|洋菓子|菓子|スイーツ|シャトレーゼ|ベーカリー|Bakery|パン|クラブハリエ|りくろー|自販機|伊藤園/i, { category: '食費', subcategory: 'その他食費' }],
  // 日用品
  [/スギ薬局|クスリのアオキ|マツモトキヨシ|ウエルシア|ツルハ|サンドラッグ|ココカラファイン|ドラッグ|薬局|薬品|ファーマ|クリエイトエス・ディー|ゲンキー薬/i, { category: '日用品', subcategory: 'ドラッグストア' }],
  [/ダイソー|セリア|キャンドゥ|ニトリ|カインズ|ホームセンター|コメリ|無印良品|ナフコ|DCM|コーナン|ロフト|ハンズ/i, { category: '日用品', subcategory: '日用品' }],
  // 衣服
  [/ユニクロ|ジーユー|GU$|しまむら|ABC-MART|靴|キモノ|着物|ZARA|H&M|ワークマン/i, { category: '衣服・美容', subcategory: '衣服' }],
  // 家電
  [/エディオン|コジマ|ビックカメラ|ヤマダ電機|ヤマダデンキ|ケーズデンキ|ヨドバシ|ジョーシン/i, { category: '特別な支出', subcategory: '家具・家電' }],
  // 教養・趣味
  [/書店|ブックオフ|BOOKOFF|TSUTAYA|蔦屋|三洋堂|紀伊國屋/i, { category: '教養・教育', subcategory: '書籍' }],
  [/アニメイト|らしんばん|ヴィレッジヴァンガード|GEO|ゲオ|買取王国|ゲーム|アソビュー|遊園|ハーモニーランド|動物園|水族館|温泉|の湯/i, { category: '趣味・娯楽', subcategory: 'その他趣味・娯楽' }],
  [/トラベル|じゃらん|TOURIST|観光|ホテル|旅館/i, { category: '趣味・娯楽', subcategory: '旅行' }],
  [/スポーツデポ|ゼビオ|アルペン|スポーツ/i, { category: '趣味・娯楽', subcategory: 'スポーツ' }],
  [/チケット|EXPO|LEAGUE|ファンクラブ/i, { category: '趣味・娯楽', subcategory: 'その他趣味・娯楽' }],
  [/映画|シネマ|FOD|Netflix|Hulu|U-NEXT/i, { category: '趣味・娯楽', subcategory: '映画・音楽・ゲーム' }],
  // 自動車・交通
  [/ENEOS|出光|apollostation|コスモ石油|シェル|SS$|ガソリン/i, { category: '自動車', subcategory: 'ガソリン' }],
  [/NEXCO|高速|ETC/i, { category: '自動車', subcategory: '道路料金' }],
  [/JR|鉄道|鐵道|メトロ|バス|タクシー|GO$/i, { category: '交通費', subcategory: '電車' }],
  // 通信・サービス
  [/ソフトバンク|ワイモバイル|docomo|ドコモ|au |UQ|楽天モバイル/i, { category: '通信費', subcategory: '携帯電話' }],
  [/^Google|^note\b|note \(/i, { category: '通信費', subcategory: '情報サービス' }],
  [/ヤマト運輸|佐川|日本郵便|郵便局/, { category: '通信費', subcategory: '宅配便・運送' }],
  [/保健会|病院|クリニック|医院|歯科/, { category: '健康・医療', subcategory: '医療費' }],
  // 都道府県・市区町村への支払い（税金・手数料）
  [/^.{2,4}[都道府県]$|^.{2,4}[都道府県].{1,5}[市区町村]$/, { category: '税・社会保障', subcategory: 'その他税・社会保障' }],
];

/**
 * 組み込みルールで PayPay 取引先を分類する。
 * @param {string} merchant
 * @returns {Cat|null}
 */
export function ruleCategory(merchant) {
  const chain = chainName(merchant);
  for (const [re, cat] of RULES) if (re.test(chain)) return cat;
  return null;
}

/** 取引先名 → 辞書の参照キー（明細の数だけ引くので覚えておく） @type {Map<string, string[]>} */
const keyCache = new Map();

/**
 * 辞書の参照キー（完全一致 → チェーン名の順で引く）。
 * @param {string} merchant
 */
export function dictKeysFor(merchant) {
  const hit = keyCache.get(merchant);
  if (hit) return hit;
  const name = settledName(merchant);
  // 後ろの2つは、確定前の名前のまま覚えた以前の分類
  const keys = [...new Set([dictKey(name), dictKey(chainName(name)), dictKey(merchant), dictKey(chainName(merchant))])];
  if (keyCache.size > 20000) keyCache.clear();
  keyCache.set(merchant, keys);
  return keys;
}

/**
 * 手動修正を辞書に学習させるときのキー（チェーン単位で学習し、同じチェーンの全店舗に効かせる）。
 * @param {string} merchant
 */
export function learnKeyFor(merchant) {
  return dictKey(chainName(settledName(merchant)));
}

/**
 * @param {CategoryDict} dict
 * @param {string} merchant
 * @returns {Cat|null}
 */
export function lookupDict(dict, merchant) {
  for (const k of dictKeysFor(merchant)) if (dict[k]) return dict[k];
  return null;
}
