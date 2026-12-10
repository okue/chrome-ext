const MENU_ID = 'copy-svg-as-image';
const SCALE = 2; // 2 倍の解像度で描く

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'SVG を画像としてコピー',
      contexts: ['page', 'selection', 'link', 'image'],
      // ページそのものが SVG ファイルのときだけ出す (*:// は http と https)
      documentUrlPatterns: ['*://*/*.svg*', '*://*/*.SVG*', 'file:///*.svg', 'file:///*.SVG'],
    });
  });
});

async function onMenuClick(info, tab) {
  if (info.menuItemId !== MENU_ID || tab?.id == null) return;
  const url = info.frameUrl ?? info.pageUrl ?? '';
  // file:// は「ファイルの URL へのアクセスを許可する」が OFF だと注入できないので、その設定画面を開く
  if (url.startsWith('file:') && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}`, index: tab.index + 1 });
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
      func: copySvgAsPng,
      args: [SCALE],
    });
  } catch (e) {
    console.error('svg-copy:', e);
  }
}
chrome.contextMenus.onClicked.addListener(onMenuClick);

// ---- 以下はページ内 (isolated world) で実行される。外側の変数は参照できない ----

async function copySvgAsPng(scale) {
  const TOAST_ID = '__svg-copy-toast';
  const root = document.documentElement;
  document.getElementById(TOAST_ID)?.remove(); // トーストを重ねない

  // popover で最前面の層に出す (SVG のルートは自分の枠の外を描かないため、ふつうに置くと切れる)
  const toast = (msg, ok) => {
    const box = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
    box.id = TOAST_ID;
    box.textContent = msg;
    box.setAttribute('popover', 'manual');
    box.style.cssText = `inset:auto 16px 16px auto;margin:0;border:0;max-width:480px;padding:8px 14px;border-radius:8px;
      font:14px/1.5 system-ui,sans-serif;color:#fff;background:${ok ? '#2e7d32' : '#c62828'};box-shadow:0 2px 8px #0004`;
    root.append(box);
    box.showPopover();
    setTimeout(() => box.remove(), 3000);
  };

  if (!(root instanceof SVGSVGElement)) {
    toast('このページは SVG ファイルではありません', false);
    return;
  }

  // 大きさ: width / height (% は除く)、無ければ viewBox、それも無ければ見えている大きさ
  const len = ({ baseVal: l }) => (l.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? 0 : l.value); // 属性が無いと 100%
  const vb = root.viewBox.baseVal; // 属性が無い・壊れているときは 0 0 0 0
  const hasViewBox = vb.width > 0 && vb.height > 0;
  let w = len(root.width);
  let h = len(root.height);
  if (hasViewBox) {
    if (!w && !h) [w, h] = [vb.width, vb.height];
    else if (!w) w = (h * vb.width) / vb.height;
    else if (!h) h = (w * vb.height) / vb.width;
  }
  if (!w || !h) {
    const rect = root.getBoundingClientRect();
    w ||= rect.width;
    h ||= rect.height;
  }
  // canvas の上限 (1 辺 32767px、面積 16384² px) を超えるときは倍率を下げる
  const s = Math.min(scale, 32767 / Math.max(w, h), 16384 / Math.sqrt(w * h));
  const W = Math.round(w * s);
  const H = Math.round(h * s);

  const render = async () => {
    // width / height を出力の大きさに書き換えて、ベクターのまま拡大して描かせる
    const clone = root.cloneNode(true);
    clone.setAttribute('width', W);
    clone.setAttribute('height', H);
    if (!hasViewBox) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const xml = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
    try {
      const img = new Image(); // SVG 文書では createElement('img') が HTML の要素にならないので Image() を使う
      img.src = url;
      await img.decode();
      const canvas = new OffscreenCanvas(W, H);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; // Chrome で開いたときと同じ白背景 (Slack のダークモードでも読めるように)
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(img, 0, 0, W, H);
      return await canvas.convertToBlob({ type: 'image/png' });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  try {
    if (navigator.clipboard) {
      // フォーカスがあるうちに write を呼ぶため、PNG は Promise のまま渡す
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': render() })]);
      toast(`画像としてコピーしました (${W}×${H}px)`, true);
    } else {
      // http (localhost 以外) のページには navigator.clipboard が無いので、PNG を保存する
      const a = document.createElementNS('http://www.w3.org/1999/xhtml', 'a');
      a.href = URL.createObjectURL(await render());
      a.download = (decodeURIComponent(location.pathname.split('/').pop()) || 'image').replace(/\.svgz?$/i, '') + '.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast(`http のページはクリップボードに書けないため、PNG を保存しました (${W}×${H}px)`, true);
    }
  } catch (e) {
    toast(`コピーできませんでした: ${e.message}`, false);
  }
}
