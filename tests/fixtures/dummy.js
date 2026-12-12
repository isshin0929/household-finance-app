// テスト用ダミーデータ（すべて架空の値。実データは置かないこと）

export const MF_DEC = {
  currency: 'JPY',
  transactions: [
    { account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount: 5000, category: '日用品', date: '2030-02-03', description: '口座振替 RTK ペイペイ', subcategory: '日用品', type: 'expense' },
    { account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount: 2222, category: '日用品', date: '2030-02-20', description: '口座振替 RTK ペイペイ', subcategory: '日用品', type: 'expense' },
    { account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount: 31000, category: '食費', date: '2030-02-27', description: '口座振替 PAYPAYカ-ド', subcategory: '食料品', type: 'expense' },
    { account: { institution_name: 'テストカード', name: 'テストカード' }, amount: 1200, category: '交通費', date: '2030-02-10', description: 'テスト鉄道', subcategory: '電車', type: 'expense' },
    { account: { institution_name: 'テストカード', name: 'テストカード' }, amount: 1200, category: '交通費', date: '2030-02-10', description: 'テスト鉄道', subcategory: '電車', type: 'expense' },
    { account: { institution_name: 'サンプル銀行', name: 'サンプル銀行' }, amount: 300000, category: '収入', date: '2030-02-25', description: '給与 テスト商事', subcategory: '給与', type: 'income' },
  ],
};

/** MCP 応答形式（structuredContent）の日次ファイル。上の明細と一部重なる。 */
export const MF_DAILY = {
  _meta: {},
  content: [],
  structuredContent: {
    currency: 'JPY',
    transactions: [
      { account: { institution_name: 'テストカード', name: 'テストカード' }, amount: 1200, category: '交通費', date: '2030-02-10', description: 'テスト鉄道', subcategory: '電車', type: 'expense' },
      { account: { institution_name: 'テストカード', name: 'テストカード' }, amount: 1200, category: '交通費', date: '2030-02-10', description: 'テスト鉄道', subcategory: '電車', type: 'expense' },
      { account: { institution_name: 'テストカード', name: 'テストカード' }, amount: 980, category: '通信費', date: '2030-02-28', description: 'テストモバイル', subcategory: '携帯電話', type: 'expense' },
    ],
  },
};

export const MF_BALANCES = {
  currency: 'JPY',
  balances: [
    { date: '2030-01-31', categories: [{ name: '普通預金', amount: 500000, accounts: [{ name: 'サンプル銀行', amount: 500000 }] }, { name: 'クレジットカード利用残高', amount: -20000, accounts: [{ name: 'テストカード', amount: -20000 }] }] },
    { date: '2030-02-28', categories: [{ name: '普通預金', amount: 600000, accounts: [{ name: 'サンプル銀行', amount: 600000 }] }, { name: 'クレジットカード利用残高', amount: -25000, accounts: [{ name: 'テストカード', amount: -25000 }] }] },
  ],
};

const H = '﻿取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号';

/** 2030年1月と2月の PayPay CSV（架空） */
export const PAYPAY_CSV = [
  H,
  '2030/01/15 12:00:00,"20,000",-,-,-,-,-,支払い,テストマート - 本店,クレジット VISA 0000,ー回払い,本人,90000000000000000001',
  '2030/01/20 12:00:00,"11,000",-,-,-,-,-,支払い,テストマート - 駅前店,"PayPayポイント (1,000円), クレジット VISA 0000 (10,000円)",-,-,90000000000000000002',
  '2030/02/02 09:00:00,-,"5,000",-,-,-,-,チャージ,PayPay,サンプル銀行 *****00,-,-,90000000000000000003',
  '2030/02/05 12:30:00,"1,500",-,-,-,-,-,支払い,ファミリーマート - テスト店,PayPay残高,-,-,90000000000000000004',
  '2030/02/05 12:30:01,-,15,-,-,-,-,ポイント、残高の獲得,ファミリーマート - テスト店,PayPayポイント,-,-,90000000000000000004',
  '2030/02/06 18:00:00,"3,000",-,-,-,-,-,支払い,ファミリーマート - 別店,クレジット VISA 0000,-,-,90000000000000000005',
  '2030/02/07 10:00:00,-,"3,000",-,-,-,-,返金,ファミリーマート - 別店,クレジット VISA 0000,-,-,90000000000000000006',
  '2030/02/08 10:00:00,"2,000",-,-,-,-,-,送った金額,テスト太郎,PayPay残高,-,-,90000000000000000007',
  '2030/02/09 10:00:00,-,"1,000",-,-,-,JP,受け取った金額,テスト花子,PayPay残高,-,-,90000000000000000008',
  '2030/02/10 10:00:00,"8,000",-,-,-,-,-,請求書払い,テスト市,クレジット VISA 0000,ー回払い,-,90000000000000000009',
  '2030/02/11 10:00:00,"3,000",-,-,-,-,-,投資,PayPayポイント運用,PayPayポイント,-,-,90000000000000000010',
  '2030/02/12 03:00:00,100,-,-,-,-,-,期間限定ポイントの期限切れ,-,PayPayポイント,-,-,90000000000000000011',
  '2030/02/13 10:00:00,"1,000",-,-,-,-,-,謎の取引,テスト,PayPay残高,-,-,90000000000000000012',
  '2030/02/14 10:00:00,-,"2,000",-,-,-,-,チャージ,PayPay,ギフトカード,-,-,90000000000000000013',
  '',
].join('\r\n');
