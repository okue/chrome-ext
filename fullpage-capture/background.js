import { putCapture, pruneCaptures, KEEP_CAPTURES } from './db.js';

// chrome.tabs.captureVisibleTab は 1 秒 2 回まで (MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND)
const MIN_CAPTURE_INTERVAL_MS = 550;
// スクロール後、遅延読み込みや再描画が落ち着くまでの待ち
const SETTLE_MS = 150;
// Chrome の canvas 上限 (1 辺 32767px)
const MAX_CANVAS_DIM = 32767;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = false;

// ---- 編集画面だけを開く (クリップボードの画像を貼り付けて編集する用) ----
const openEditor = () => chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'open-editor',
    title: 'クリップボードの画像を編集 (⌘⇧E)',
    contexts: ['action'], // 拡張アイコンの右クリックメニュー
  });
});
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'open-editor') openEditor();
});
chrome.commands.onCommand.addListener((command) => {
  if (command === 'open-editor') openEditor();
});

chrome.action.onClicked.addListener(async (tab) => {
  if (busy) return;
  busy = true;
  try {
    await capture(tab);
    await setBadge('');
  } catch (e) {
    console.error(e);
    await setBadge('ERR', '#d93025');
    await chrome.action.setTitle({ tabId: tab.id, title: `キャプチャ失敗: ${e.message}` });
    setTimeout(() => setBadge(''), 5000);
  } finally {
    busy = false;
  }
});

async function setBadge(text, color = '#1a73e8') {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

async function inPage(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res?.result;
}

async function capture(tab) {
  const page = await inPage(tab.id, preparePage);
  if (!page) throw new Error('このページではキャプチャできません (chrome:// や Web Store など)');

  // clip: スクロールする枠が画面上に見えている範囲 (CSS px)。ページ全体がスクロールするなら画面全体
  const { clip, viewportHeight: vh } = page;
  // 遅延読み込みで高さが変わることがあるので、高さは先読みの後で測り直したものを使う
  await setBadge('…');
  const contentHeight = await inPage(tab.id, preloadPage, [clip.height]);
  const below = vh - (clip.top + clip.height); // 枠より下 (フッター等)。ページ全体スクロールなら 0
  const fullHeight = clip.top + contentHeight + below;
  // 上限を超える長さは切り捨てる (devicePixelRatio で概算)
  const maxCssHeight = Math.floor(MAX_CANVAS_DIM / page.dpr);
  const truncated = fullHeight > maxCssHeight;
  const totalHeight = Math.min(fullHeight, maxCssHeight);

  const positions = [];
  for (let y = 0; y < contentHeight && clip.top + y < totalHeight; y += clip.height) positions.push(y);

  let canvas, ctx, scale;
  let lastCaptureAt = 0;
  try {
    for (let i = 0; i < positions.length; i++) {
      // 2 枚目以降は fixed / sticky 要素 (追従ヘッダー等) を隠して写り込みを防ぐ
      const actualY = await inPage(tab.id, scrollPageTo, [positions[i], i > 0]);
      await sleep(SETTLE_MS);
      const wait = MIN_CAPTURE_INTERVAL_MS - (Date.now() - lastCaptureAt);
      if (wait > 0) await sleep(wait);

      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastCaptureAt = Date.now();
      const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());

      if (!canvas) {
        // 実画像の幅から倍率を決める (ズーム倍率も含めて正確)
        scale = bmp.width / page.viewportWidth;
        canvas = new OffscreenCanvas(
          Math.round(clip.width * scale),
          Math.min(Math.round(totalHeight * scale), MAX_CANVAS_DIM),
        );
        ctx = canvas.getContext('2d');
      }
      // 画面の縦 [sy, sy + sh) の帯 (横は clip の範囲) を、出力画像の dy に描く (単位は CSS px)
      const draw = (sy, sh, dy) => {
        if (sh <= 0) return;
        const sx = Math.round(clip.left * scale);
        const sw = Math.round(clip.width * scale);
        const y0 = Math.round(sy * scale);
        const h = Math.round((sy + sh) * scale) - y0;
        ctx.drawImage(bmp, sx, y0, sw, h, 0, Math.round(dy * scale), sw, h);
      };
      if (i === 0) draw(0, clip.top, 0); // 枠より上 (ヘッダー等)
      // 最後のコマは末尾でスクロールが止まるので、実際の位置に描けば重なりは上書きされる
      draw(clip.top, clip.height, clip.top + actualY);
      if (i === positions.length - 1) draw(clip.top + clip.height, below, clip.top + contentHeight); // 枠より下
      bmp.close();
      await setBadge(`${Math.round(((i + 1) / positions.length) * 100)}%`);
    }
  } finally {
    await inPage(tab.id, restorePage).catch(() => {});
  }

  await setBadge('…');
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const id = String(Date.now());
  await putCapture({
    id, blob, scale, truncated,
    title: page.title, url: page.url, createdAt: new Date().toISOString(),
  });
  await pruneCaptures(KEEP_CAPTURES);
  await chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html?id=${id}`), index: tab.index + 1 });
}

// ---- 以下はページ内 (isolated world) で実行される関数。外側の変数は参照できない ----

function preparePage() {
  const de = document.documentElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // ページ全体ではなく内側の枠がスクロールするサイト (管理画面など) は、その枠をスクロールする。
  // 条件: ページ全体よりスクロール量が多い / 画面内に縦に収まっている / 画面の 1/4 以上を占める。複数あれば一番大きいもの
  const docScroll = (document.scrollingElement ?? de).scrollHeight - vh;
  let scroller = null;
  let bestArea = vw * vh * 0.25;
  for (const el of document.querySelectorAll('body, body *')) {
    if (el.scrollHeight - el.clientHeight <= Math.max(docScroll, 1)) continue;
    if (!/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) continue;
    const r = el.getBoundingClientRect();
    if (r.top < -1 || r.bottom > vh + 1) continue;
    const area = (Math.min(r.right, vw) - Math.max(r.left, 0)) * r.height;
    if (area > bestArea) {
      bestArea = area;
      scroller = el;
    }
  }

  const styles = [];
  const setStyle = (el, prop, value) => {
    styles.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  };
  window.__fpc = {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    scroller,
    scrollerTop: scroller?.scrollTop ?? 0,
    styles,
    setStyle,
    fixedHidden: false,
    // スクロールする中身の高さ (CSS px)
    measureHeight: () => (scroller ? scroller.scrollHeight : Math.max(de.scrollHeight, document.body?.scrollHeight ?? 0)),
  };
  // スクロールバーを写さない。overflow: hidden は使わない: body { overflow: auto } のページ (Grafana 12 など) は
  // html が overflow: visible のときだけ body の overflow がビューポートに引き継がれて window がスクロールするので、
  // html に overflow: hidden を付けると引き継ぎが切れて window.scrollTo が効かなくなる
  setStyle(de, 'scrollbar-width', 'none');
  setStyle(de, 'scroll-behavior', 'auto'); // smooth scroll を無効化
  if (scroller) {
    setStyle(scroller, 'scrollbar-width', 'none');
    setStyle(scroller, 'scroll-behavior', 'auto');
  }

  // スタイル変更でレイアウトが変わり得るので、測るのは最後
  let clip = { left: 0, top: 0, width: vw, height: vh };
  if (scroller) {
    const r = scroller.getBoundingClientRect();
    const left = Math.max(0, r.left + scroller.clientLeft);
    const right = Math.min(vw, r.left + scroller.clientLeft + scroller.clientWidth);
    clip = { left, top: r.top + scroller.clientTop, width: right - left, height: scroller.clientHeight };
  }
  return {
    viewportWidth: vw,
    viewportHeight: vh,
    clip,
    dpr: window.devicePixelRatio,
    title: document.title,
    url: location.href,
  };
}

// 遅延読み込み (Grafana のパネル、loading="lazy" の画像など) を先に起こすため、一度最後までスクロールし、
// 通信が落ち着くのを待ってから先頭に戻す。戻り値は読み込み後の中身の高さ
async function preloadPage(step) {
  const st = window.__fpc;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const scrollTo = (y) => (st.scroller ? (st.scroller.scrollTop = y) : window.scrollTo(0, y));
  // 通信の完了 (fetch / XHR / 画像など) を見張る。完了が QUIET_MS 途切れたら落ち着いたとみなす
  const QUIET_MS = 1000;
  const MAX_WAIT_MS = 8000;
  let lastActivity = performance.now();
  const obs = new PerformanceObserver(() => (lastActivity = performance.now()));
  obs.observe({ type: 'resource' });
  try {
    for (let y = 0; y < st.measureHeight(); y += step) {
      scrollTo(y);
      await sleep(100);
    }
    const start = performance.now();
    while (performance.now() - lastActivity < QUIET_MS && performance.now() - start < MAX_WAIT_MS) await sleep(100);
  } finally {
    obs.disconnect();
  }
  scrollTo(0);
  return st.measureHeight();
}

function scrollPageTo(y, hideFixed) {
  const st = window.__fpc;
  if (hideFixed && !st.fixedHidden) {
    st.fixedHidden = true;
    // 内側の枠をスクロールするときは、枠の中の要素だけ隠す (枠の外は 1 枚目から切り出すので隠さなくてよい。
    // 枠の祖先が fixed だと、隠すと枠ごと消えてしまう)
    // visibility: hidden は子要素が visibility: visible を持つと打ち消される (Grafana のツールバーなど) ので opacity で隠す。
    // fixed / sticky はもともとスタッキングコンテキストを作るので、opacity を付けても重なり順は変わらない
    const root = st.scroller ?? document.body;
    for (const el of root.querySelectorAll('*')) {
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') st.setStyle(el, 'opacity', '0');
    }
  }
  const getY = () => (st.scroller ? st.scroller.scrollTop : window.scrollY);
  if (st.scroller) st.scroller.scrollTop = y;
  else window.scrollTo(0, y);
  // 2 フレーム待って描画を確定させる
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(getY()))));
}

function restorePage() {
  const st = window.__fpc;
  if (!st) return;
  const restore = (el, prop, value, priority) => {
    if (value) el.style.setProperty(prop, value, priority);
    else el.style.removeProperty(prop);
  };
  // scroll-behavior: smooth を戻す前に位置を戻す (後だとアニメーションになり、元の位置に戻りきらないことがある)
  if (st.scroller) st.scroller.scrollTop = st.scrollerTop;
  window.scrollTo(st.scrollX, st.scrollY);
  for (const [el, prop, value, priority] of st.styles) restore(el, prop, value, priority);
  delete window.__fpc;
}
