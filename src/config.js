// @ts-check
/**
 * アプリの設定。秘密情報は置かないこと（このファイルは公開される）。
 */
/** アプリの版。sw.js の VERSION と同じ値にそろえる（メニューに表示して、どの版が動いているか確かめられるように） */
export const APP_VERSION = 'v42';

export const CONFIG = {
  /**
   * Google Cloud で作成した OAuth クライアント ID（ウェブアプリ、〜.apps.googleusercontent.com）。
   * 公開前提の識別子で、秘密ではない（テストユーザー制限と承認済み JavaScript 生成元の制限で保護する）。
   * 空の場合は「データ」画面で入力した値を使う。
   */
  googleClientId: '560041464843-j71v8rkp0un35ssh33dutktkd67tolmk.apps.googleusercontent.com',
  /** 取り込み元の Drive フォルダ名（フォルダ ID は「データ」画面で指定も可） */
  driveFolderName: '家計データ連携',
  /** 最小権限：読み取りのみ。読むのは上記フォルダ内の mf-*.json / paypay-*.csv だけ */
  driveScope: 'https://www.googleapis.com/auth/drive.readonly',
  /** 自動保存を使うときだけ追加で求める権限：このアプリが作ったファイルだけを読み書きできる */
  driveSaveScope: 'https://www.googleapis.com/auth/drive.file',
  /** 分類などの保存先（アプリがマイドライブ直下に作る専用フォルダ） */
  driveSaveFolderName: '家計アプリ_保存データ',
};
