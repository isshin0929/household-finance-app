// @ts-check
/** 線画アイコン（装飾なので読み上げない）。 */
import { s } from './dom.js';

/** @type {Record<string, string[]>} */
const PATHS = {
  history: ['M4 12a8 8 0 1 0 2.5-5.8', 'M4 4v4h4', 'M12 8v4l3 2'],
  home: ['M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  list: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
  chart: ['M5 20V10', 'M12 20V4', 'M19 20v-7'],
  card: ['M5 6h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M3 10h18'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
  chevron: ['M9 6l6 6-6 6'],
  chevronLeft: ['M15 6l-6 6 6 6'],
  wallet: ['M4 7h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12', 'M16 13h.01'],
  calendar: ['M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  target: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  repeat: ['M17 2l4 4-4 4', 'M3 11V9a3 3 0 0 1 3-3h15', 'M7 22l-4-4 4-4', 'M21 13v2a3 3 0 0 1-3 3H3'],
  alert: ['M12 3l9 16H3z', 'M12 10v4', 'M12 17h.01'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  pie: ['M12 3a9 9 0 1 0 9 9h-9z', 'M15 3.5A9 9 0 0 1 20.5 9H15z'],
  bank: ['M3 10l9-6 9 6', 'M5 10v8', 'M10 10v8', 'M14 10v8', 'M19 10v8', 'M3 21h18'],
  trend: ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
  // カテゴリ
  food: ['M7 3v8', 'M4 3v5a3 3 0 0 0 6 0V3', 'M7 11v10', 'M17 3c-2 0-3 2.5-3 6s1 4 3 4v8', 'M17 3v18'],
  basket: ['M3 9h18l-2 11H5z', 'M8 9l4-6 4 6', 'M9 13v4', 'M15 13v4'],
  hobby: ['M9 18V5l11-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'],
  social: ['M8 3h8l-1 7a3 3 0 0 1-6 0z', 'M12 13v7', 'M8 21h8'],
  train: ['M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2z', 'M4 11h16', 'M8 15h.01', 'M16 15h.01', 'M8 18l-2 3', 'M16 18l2 3'],
  shirt: ['M8 3l4 3 4-3 5 4-3 4-2-1v11H8V10l-2 1-3-4z'],
  medical: ['M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z'],
  car: ['M5 16l1.5-6A2 2 0 0 1 8.4 8.5h7.2a2 2 0 0 1 1.9 1.5L19 16', 'M3 16h18v3H3z', 'M7 19v2', 'M17 19v2'],
  book: ['M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z', 'M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z'],
  gift: ['M3 9h18v4H3z', 'M5 13v8h14v-8', 'M12 9v12', 'M12 9c-2-4-6-4-6-1s6 1 6 1c0 0 6 2 6-1s-4-3-6 1'],
  cash: ['M3 7h18v10H3z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 10v4', 'M18 10v4'],
  bolt: ['M13 2L4 14h7l-1 8 9-12h-7z'],
  phone: ['M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M11 18h2'],
  house: ['M3 11l9-7 9 7', 'M5 9.5V20h14V9.5', 'M10 20v-6h4v6'],
  tax: ['M6 2h9l4 4v16H6z', 'M14 2v5h5', 'M9 12h7', 'M9 16h7'],
  shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', 'M9 12l2 2 4-4'],
  dots: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  income: ['M12 3v12', 'M7 10l5 5 5-5', 'M4 21h16'],
  question: ['M9 9a3 3 0 1 1 4.5 2.6c-.9.5-1.5 1.2-1.5 2.4', 'M12 18h.01'],
  transfer: ['M4 8h14', 'M14 4l4 4-4 4', 'M20 16H6', 'M10 12l-4 4 4 4'],
  point: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M10 16V8h3a2.5 2.5 0 0 1 0 5h-3'],
  database: ['M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3z', 'M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
};

/** @param {string} name */
export function icon(name) {
  return s(
    'svg',
    { class: 'icon', viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' || name === 'dots' ? '3' : '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    (PATHS[name] ?? []).map((d) => s('path', { d })),
  );
}

/** 大項目 → アイコン名 */
const CATEGORY_ICON = /** @type {Record<string, string>} */ ({
  食費: 'food', 日用品: 'basket', '趣味・娯楽': 'hobby', 交際費: 'social', 交通費: 'train', '衣服・美容': 'shirt',
  '健康・医療': 'medical', 自動車: 'car', '教養・教育': 'book', 特別な支出: 'gift', '現金・カード': 'cash',
  '水道・光熱費': 'bolt', 通信費: 'phone', 住宅: 'house', '税・社会保障': 'tax', 保険: 'shield', その他: 'dots',
  収入: 'income', 未分類: 'question', 振替: 'transfer', ポイント: 'point',
});

/** カテゴリのアイコン名（色分けの class 名にも使う）。 @param {string} category */
export function categoryIconName(category) {
  return CATEGORY_ICON[category] ?? 'dots';
}

/** カテゴリの固定色（CSS 変数。styles.css の --cat-*）。 @param {string} category */
export function categoryColor(category) {
  return `var(--cat-${categoryIconName(category)})`;
}

/** カテゴリのアイコン。 @param {string} category */
export function categoryIcon(category) {
  return icon(categoryIconName(category));
}
