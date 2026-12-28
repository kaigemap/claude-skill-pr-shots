---
name: pr-shots
description: UI を変更した PR に、変更前・変更後・注釈つきのスクリーンショットを貼るときに使います。PR 用のスクリーンショットを撮るときにも使います。
---

# PR 用のスクリーンショット

## PR に貼る画像のルール

- PR に貼るのは、変更した画面ごとに、画面全体の変更前と変更後だけです（切り抜いた画像だけにはしません）。変更前は PR のマージ先（base）、変更後は見た目が確定した最終の状態で撮ります。レビュアーが見るのは変更した画面なので、変更していない画面は貼りません
- 変更していない画面の確認や、狭い画面幅でレイアウトが崩れていないかの確認は、PR には貼らず、ユーザーに別途見せます（決めごとページなど）
- 修正のたびの比較（1 つ前のコミットとの比較）は PR に貼りません。draft の間は、修正のたびにコメントを追加しません。画像を貼るのは、ユーザーに draft を見てもらう直前の 1 回だけで、コメント 1 つにまとめます。その後に見た目を修正したら、同じコメントの画像を差し替えます
- 変更前のスクリーンショットが撮れない場合（すでに修正済みなど）は、変更を一時的に元に戻してでも撮ります
- ローカルのパスを書いて「必要なら貼ってください」とはしません。レビュアーはそのパスを開けません
- 画像は結合せず 1 枚ずつアップロードし、本文の表で「変更前 | 変更後 | 注釈つき」の列に並べます。新しく追加した画面・部品は「変更後 | 注釈つき」の 2 列にします
- 注釈つきの画像は、変更後と同じ画面に番号付きの赤い枠を描いたものです。枠のない変更後の画像も必ず貼ります
- 変更前の画像にも、変わった所に同じ番号の枠を描きます（alt は「変更前（枠つき）」）。変更前に無いもの（追加した部品）には枠を描かず、箇条書きに「（変更前には無い）」と書きます
- 表のすぐ下に変更点の箇条書きを置き、枠と同じ番号（①②）を付けます。1 つの画像に収まらない項目は、その画像の節に移します
- 画像の説明は次の 1 文にします:「画像は左から変更前・変更後・注釈つきで、赤い枠の番号は下の箇条書きの番号です。」
- 動画を貼るときは、動画の中で変わった所を番号付きの赤い枠で囲み、同じ節に同じ番号の箇条書きと枠の説明を置きます。録画の台本からは `annotate-shot.mjs` の `drawNotes(page, notes)` で枠を描けます
- 本文は送る前に `node ~/.claude/skills/pr-shots/lint-body.mjs <本文.md> $(cat attach-args.txt)` で検査します。相対パスの画像は、`--attach` に同じ文字列で渡したものだけを通します。送った直後に、送った本文を `gh api … --jq .body | node ~/.claude/skills/pr-shots/lint-body.mjs - --verify` で検査し、画像が取得できることを確かめます。上のルールを外した本文と、`body.mjs` が入れた仮の文が残った本文を、行番号つきで知らせます

## gh で画像を貼る

`gh pr comment --attach` と `gh issue comment --attach` で、画像や動画を直接アップロードできます（gh 2.100.0 以降。`gh pr comment --help | grep -i attach` で対応しているか確認できます）。alt テキストは `パス#alt` の形式で指定します。

```bash
gh pr comment 123 --body-file body.md \
  --attach './01-list-before.png#変更前' \
  --attach './02-list-after.png#変更後'
```

本文の画像のパスと `--attach` のパスは、同じ文字列にしてください。本文に `![alt](./a.png)` があり、`--attach './a.png#alt'` を指定すると、本文のパスがアップロード先の URL に置き換わります。パスの書き方が違うと、画像は本文の末尾に追加され、本文には壊れた相対リンクが残ります。

## 撮影方法

撮影内容を JSON ファイルに書くと、変更前・変更後・注釈つきを別々の画像として出力します。JSON の項目と枠の指定方法は [README.md](README.md) を参照してください。変更前（base）と変更後（PR）のアプリを別々のポートで起動してから実行します。

```bash
node ~/.claude/skills/pr-shots/run.mjs plan.json --before http://localhost:6071 --after http://localhost:6061 --label 12-list-filter
```

撮影の前に `--check` で計画だけを検証できます（ブラウザを起動しません）。Chromium は自動で探し、Next の開発用のバッジとagentation の注釈のツールバーは計画に書かなくても隠します。出たり出なかったりするボタン（ツアーの「ツアーを終了」など）を押す手順には `"optional": true` と `"timeout"` を付けます。

出力先は `~/Downloads/<label>/` です。label は `<PR番号-短い説明>` にします。撮り直すときは、その画面の古い画像を削除してから撮影するので、フォルダには常に最新の 1 セットだけが残ります。計画に誤りがあるとき、手順が失敗した画面と、変更後で枠の要素が見つからない画面があるときは、終了コード 1 で終わります。

撮影のあと、本文の画像の節を作ります。

```bash
node ~/.claude/skills/pr-shots/body.mjs ~/Downloads/12-list-filter
cd ~/Downloads/12-list-filter && gh pr comment 12 --body-file pr-images.md $(cat attach-args.txt)
```

`pr-images.md` の箇条書きは、計画の note の `say` から作ります。`say` の無い番号には仮の文が入るので、書き換えてから送ります。

## 確認用のページに載せる

見た目の PR は、画像を PR に貼る前に確認用のページで見せます。`board.mjs` が `pr-images.md` を読み、組ごとの `board.json`（`[{ label, items: [{ src, caption, w, h }], notes }]`）と画像を書き出します。画像は lossless の WebP にし、`magick compare` で元の PNG と画素が 1 つも違わないことを確認します。違うとき・WebP のほうが大きいときは PNG のまま写します。ページは画像を等倍で拡大するので、`w`・`h` は元の画素数です。

```sh
node ~/.claude/skills/pr-shots/board.mjs ~/Downloads/12-list-filter --out <ページの img/ce2904> --prefix ce2904-
```

## 狭い幅のはみ出しを測る

撮る前に、変えた部品の枠を最小幅・240px・既定幅で測ります。要素が枠の外に出る・`overflow: hidden` の祖先に切られる・省略記号なしで文字が切れる・ボタンが潰れると exit 1 です。使い方は `measure-overflow.mjs` の先頭と `~/.claude/docs/pre-pr-self-review.md` の型 2 にあります。

```sh
node ~/.claude/skills/pr-shots/measure-overflow.mjs --url <画面の URL> --container '<枠のセレクタ>' --widths <最小幅>,240,default
```

## 初回のセットアップ

```bash
cd ~/.claude/skills/pr-shots && npm install && npx playwright install chromium-headless-shell
```
