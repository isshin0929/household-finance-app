// @ts-check
/**
 * 画面の色（自動・ライト・ダーク）。最初の表示がちらつかないよう、描画の前に読み込む小さなスクリプト。
 * 選択はこの端末だけのもの（localStorage）で、Drive 保存やバックアップには含めない。
 */
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    let pref = null;
    try {
      pref = localStorage.getItem('theme');
    } catch {
      // 保存領域が使えないときは端末の設定に合わせる
    }
    const dark = pref === 'dark' || (pref !== 'light' && system.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#000000' : '#f2f2f7');
  };
  apply();
  system.addEventListener('change', apply); // 自動のとき、端末の切り替えにその場で合わせる
  window.addEventListener('storage', apply); // 別のタブで変えたとき
  window.addEventListener('themechange', apply); // メニューで選んだとき
})();
