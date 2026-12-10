# SVG Copy

Chrome で開いた SVG ファイル (`file://` や `https://…/*.svg`) を、右クリックメニューから PNG 画像としてクリップボードにコピーする Chrome 拡張。SVG ファイルを直接開いたタブはページそのものが SVG になり、右クリックに「画像をコピー」が出ないので、その代わりに使う。Slack や Notion に `⌘V` で画像として貼れる。

- 外部通信なし (開いているタブの中で描くだけ)
- 依存ライブラリなし
- 権限は `contextMenus` / `scripting` / `activeTab` / `clipboardWrite` のみ。メニューを押したタブにしかアクセスしない

## インストール

[ルートの README](../README.md#インストール-共通) の手順で、このディレクトリ (`svg-copy/`) を読み込む。

`file://` の SVG (手元のファイル) で使うときは、`chrome://extensions` の SVG Copy の「詳細」で「ファイルの URL へのアクセスを許可する」を ON にする。OFF のままメニューを押すと、この設定画面が開く。

## 使い方

1. SVG ファイルを Chrome で開く (ファイルをウィンドウにドラッグ&ドロップ、または URL を開く)
2. ページの上で右クリック →「SVG を画像としてコピー」
3. 右下に結果が 3 秒出る。Slack などで `⌘V`

| 表示 | 意味 |
|---|---|
| 緑「画像としてコピーしました (幅×高さpx)」 | 成功 |
| 緑「http のページはクリップボードに書けないため、PNG を保存しました」 | `http://` のページ (localhost 以外)。ダウンロードフォルダに `<元の名前>.png` を保存した |
| 赤「このページは SVG ファイルではありません」 | URL は `.svg` だが中身が HTML (GitHub のファイル表示画面など) |
| 赤「コピーできませんでした: …」 | 失敗。理由は Chrome のエラーメッセージ (英語) |
| この拡張の設定画面が開く | `file://` で「ファイルの URL へのアクセスを許可する」が OFF |

- 大きさは SVG の `width` / `height` の 2 倍。無ければ `viewBox` の大きさの 2 倍 (`width="100%"` のような % 指定は無いものとみなす)。どちらも無ければ画面に見えている大きさ
- 背景は白で塗る。Chrome で開いたときと同じ見た目にするためと、透明のままだと Slack のダークモードで黒い文字が読めないため
- メニューが出るのは URL に `.svg` を含むタブだけ (`https://…/a.svg?v=1` も対象)

## 仕組み

```
background.js   右クリックメニューの登録と、タブの中で動かす処理 (copySvgAsPng)
icons/          拡張アイコン (icon.svg が元。PNG は 16/32/48/128)
```

```
右クリック →「SVG を画像としてコピー」
  │  background.js (service worker)
  │    file:// でファイルアクセスが OFF → chrome://extensions/?id=… を開いて終わり
  ▼  chrome.scripting.executeScript (activeTab により、押したタブにだけ注入できる)
タブの中 (copySvgAsPng)
  1. ルートの <svg> を複製し、width / height を出力の大きさに書き換える (viewBox が無ければ足す)
  2. XMLSerializer → Blob → Image (blob: URL) → OffscreenCanvas に描く → PNG
  3. navigator.clipboard.write([new ClipboardItem({ 'image/png': … })])
  4. 結果をトーストで出す
```

- ベクターのまま拡大してから描くので、2 倍にしてもぼやけない
- `clipboardWrite` 権限が要る理由: 権限が無くてもタブの中から `navigator.clipboard.write` は呼べるが、Chrome は直前のユーザー操作 (右クリックの押下から約 5 秒) がある間しか書き込みを許さない。メニューを選ぶのに 5 秒以上かかると `Write permission denied` で失敗するので、拡張の権限として許可してもらう
- offscreen document (`reasons: ['CLIPBOARD']`) では画像を書けない。offscreen document はフォーカスを持てず `Document is not focused` になる (`execCommand('copy')` はテキストしか書けない)
- `http://` のページ (localhost 以外) は安全なコンテキストではないので `navigator.clipboard` 自体が無い。この場合はクリップボードをあきらめて PNG を保存する
- トーストは popover で最前面の層に出す。SVG のルート要素は自分の枠の外を描かないので、ふつうに要素を足すと小さい SVG では切れて見えない

## 制限

- 外部のファイルを参照する部分は描かれない。SVG を画像として描くとき、Chrome は外から何も読み込まないため
  - 相対パスや URL で参照した画像 (`<image href="a.png">`) は抜ける。data URI で埋め込んだ画像は描ける
  - `@import` や `<?xml-stylesheet?>` で読む外部 CSS は効かない (ページで見た色などと変わる)
  - Web フォント (`@font-face` の `url()`) も読まれないはず (確かめていない)。Mac に入っているフォント (ヒラギノなど) は使える
- 大きい SVG は canvas の上限 (1 辺 32,767px、面積 約 2.7 億 px) に収まるよう、倍率を 2 倍より下げる (例: 幅 20,000px → 32,767px で約 1.6 倍)
- `http://` のページ (localhost 以外) はクリップボードに書けず、PNG の保存になる
- 対象は SVG ファイルを直接開いたタブだけ。HTML ページの中の SVG は対象外 (`<img>` で載っているなら Chrome 標準の「画像をコピー」が使える)
- URL が `.svg` でも中身が HTML のページ (GitHub のファイル表示など) にもメニューは出る。押しても「SVG ファイルではありません」と出るだけ
- タブにフォーカスが無いと書けない (`Document is not focused`)。右クリックから使うなら、ふつうはフォーカスがある
