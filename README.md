# pr-shots

PR に貼るスクリーンショットを撮るための Claude Code スキルです。変更前・変更後・注釈つきの画像を、別々のファイルとして出力します。headless の Playwright を使うので、ブラウザのウィンドウは開きません。

## インストール

```sh
git clone https://github.com/kaigemap/claude-skill-pr-shots.git ~/.claude/skills/pr-shots
cd ~/.claude/skills/pr-shots && npm install && npx playwright install chromium-headless-shell
```

Chromium は自動で探します。順番は、環境変数 `PR_SHOTS_CHROMIUM`（指定したときだけ）、Playwright の既定のブラウザ、Playwright のキャッシュ（`~/Library/Caches/ms-playwright`）にある別の版（新しい版から）、`~/.cache/cft/current.app` の Chrome for Testing、`/Applications/Chromium.app` です。普段使いの Google Chrome は起動しません（使うときは `PR_SHOTS_CHROMIUM` に書きます）。どれも起動できないときは、試した場所とエラー、インストールのコマンドを出して終了コード 1 で終わります。

## 使い方

変更前（base）と変更後（PR）のアプリを別々のポートで起動し、2 つの URL を指定します。出力先のデフォルトは `~/Downloads/<label>/` です。

```
node ~/.claude/skills/pr-shots/run.mjs plan.json --before http://localhost:6071 --after http://localhost:6061 --label 12-list-filter
node ~/.claude/skills/pr-shots/run.mjs plan.json --before ... --after ... --only detail   # 名前が一致する shot だけ撮影
node ~/.claude/skills/pr-shots/annotate-shot.mjs --url http://localhost:3000/list --out a.png --notes notes.json --full   # 1 枚だけ撮影
node ~/.claude/skills/pr-shots/run.mjs plan.json --check   # ブラウザを起動せずに計画だけを検証
```

画面ごとに 4 枚の画像を出力し、ファイル名順に並びます。PR に貼るのは 02〜04 の 3 枚です。

- `01-<shot名>-before.png`（変更前、枠なし。PR には貼らず、確認用に使います）
- `02-<shot名>-before-annotated.png`（変更前に、変わった所の枠を同じ番号で描いたもの）
- `03-<shot名>-after.png`（変更後、枠なし）
- `04-<shot名>-annotated.png`（変更後に枠を描いたもの）

画像は 1 枚に結合しません。撮影の前に同じ画面の古い画像（`NN-<shot名>-*.png`）を削除するので、撮り直してもフォルダには最新の 1 セットだけが残ります。出力先に `manifest.json`（画面ごとのファイル名と、描けた枠の番号）を書きます。撮影の前に計画を検証し、誤り（notes の無い shot、枠の番号の重なり、手順の書き方の誤りなど）があれば、ブラウザを起動せずに終了コード 1 で終わります。知らない項目は警告だけを出します。手順が失敗した shot と、変更後で枠の要素が見つからない shot があると、ほかの shot を撮り終えてから終了コード 1 で終わります。

## PR 本文の画像の節を作る・検査する

```
node ~/.claude/skills/pr-shots/body.mjs ~/Downloads/12-list-filter      # pr-images.md と attach-args.txt を作る
cd ~/Downloads/12-list-filter
node ~/.claude/skills/pr-shots/lint-body.mjs pr-images.md $(cat attach-args.txt)
gh pr comment 12 --body-file pr-images.md $(cat attach-args.txt)
gh api repos/<owner>/<repo>/issues/comments/<id> --jq .body | node ~/.claude/skills/pr-shots/lint-body.mjs - --verify   # 送った直後
```

`body.mjs` は、画面ごとに見出し・説明の 1 文・「変更前 | 変更後 | 注釈つき」の表・枠と同じ番号の箇条書きを作ります。箇条書きは note の `say` を使い、無い番号には仮の文を入れます。

`lint-body.mjs` は、変更前・変更後の画像を並べた本文と動画のある本文を検査します。注釈つきの列が無い、枠なしの変更後が無い、変更前に枠が無い、枠と同じ番号の箇条書きが無い・番号が欠けている、`manifest.json` の枠の番号と箇条書きが合わない、変更前・変更後の画像が表の外にある、動画に注釈が無い、仮の文が残っている、画像・動画の参照が https の URL ではない（相対パス・絶対パス・`file:`・`http:`・`localhost`・`127.0.0.1`）、のどれかがあれば終了コード 1 で知らせます。相対パスは、`--attach` に同じ文字列で渡したものだけを通します（gh がアップロード先の URL に書き換えるため）。1 つの表で同じ画像が複数の列にあるときは、警告だけを出します。`--verify` を付けると、画像・動画の URL を curl で取得し、200 と `image/`（動画は `video/`）の content-type が返らないものを失敗にします。github.com の URL には `gh auth token` のトークンを付けます。ネットワークを使うので既定では流しません。`-` で標準入力から読むので、CI では `gh pr view <番号> --json body --jq .body | node lint-body.mjs -` の形で使えます。

## 撮影内容の JSON

`example-plan.json` を参照してください。

- `defaults` と各 shot に共通の項目: `width`、`height`、`scale`（デフォルト 2）、`full`（スクロールする領域が全部収まるまでウィンドウの高さを広げる）、`ready`（表示を待つセレクタ）、`hideCss`（撮影前に追加する CSS）、`hideDefaults`（既定で隠す物を隠すか。デフォルト true）、`preClick`（撮影前にクリックする要素のセレクタ。無ければ飛ばす）、`scrollTo`、`waitMs`、`keepFocus`
- shot ごとの項目: `name`、`title`（body.mjs の見出し）、`path`（URL の origin の後ろに付けるパス）または `storybook`（story の ID。`/iframe.html?id=...` に変換されます）、`steps`、`hover`、`notes`、`beforeNotes`。変更後だけ別の画面を撮る場合は `afterPath` / `afterStorybook`
- デフォルトで隠す物: Next.js の開発用の表示（左下の丸い N のバッジ `nextjs-portal`、`[data-nextjs-dev-tools-button]`、`[data-next-badge-root]` など）と、開発中の画面に差し込む agentation の注釈のツールバー（`agentation-toolbar`、`#agentation-local-root` など）。一覧は `lib.mjs` の `DEFAULT_HIDE_SELECTORS` です。shadow DOM の中の物には CSS が届かないので、JS で要素の display を none にし、あとから差し込まれた物にもかけ直します。Next のエラーの表示があったときは、隠したうえでコンソールに注意を出します。隠さないときは `"hideDefaults": false`、1 枚だけ撮るときは `--no-hide-defaults`
- それ以外に、クリックする・表示を待つといった処理は何もしません（Storybook の場合だけ、story の描画を待ちます）

## steps

`click`（画面上のテキスト。`exact` のデフォルトは true）、`css`、`role` + `name`、`scroll`（テキスト、または `__bottom__`）、`fill: [placeholder, 値]`、`waitFor`（画面上のテキスト。表示されるまで待つだけ）、`eval`（JS の式。結果をコンソールに出力）のどれか 1 つを書きます。どれにも次を指定できます。

- `nth`: 一致した要素の何番目か（デフォルト 0）
- `timeout`: 対象の要素が表示されるまで待つ時間（ミリ秒、デフォルト 10000）。表示が遅い画面では大きくします
- `optional`: true にすると、`timeout` のあいだに見つからない・押せないときに失敗にせず、飛ばして次の手順へ進みます。ツアーの「ツアーを終了」のように、出たり出なかったりする物に使います
- `wait`: 手順のあとに待つ時間（ミリ秒、デフォルト 600）

`optional` の無い手順が失敗すると、その shot を失敗にして、ほかの shot の撮影を続けます。

```json
"steps": [
  { "role": "button", "name": "ツアーを終了", "optional": true, "timeout": 5000 },
  { "waitFor": "総括表", "timeout": 20000 }
]
```

## 検査

`npm test` で、ブラウザを起動せずに Chromium の探し方・計画の検証・既定で隠す物を確かめます。`npm run check` で、各スクリプトの構文と `example-plan.json` の検証を流します。

## 枠の指定（notes）

どの指定も `n`（番号）が必須で、`pad`（デフォルト 4px）と `to` を追加で指定できます。

- `say`: この番号の変更点の説明。body.mjs が箇条書きに使います
- `before`: 変更前の枠の描き方。既定では変更後と同じ指定で変更前にも枠を描きます。変更前に無いものは `false`、変更前では別の要素を囲むときは枠の指定（`{ "text": "…" }` など）。shot に `beforeNotes` を書くと、変更前の枠をそれで全部置き換えます

- `css`: セレクタ。表示されている要素のうち `nth` 番目（デフォルト 0）
- `text`: 画面上のテキスト（`exact` で完全一致）。表示されている要素だけを対象にします
- `box`: `[x, y, 幅, 高さ]`
- `column`: 表の見出しのテキスト。見出しから表の下端までを囲みます
- `row`: セルのテキスト。その行を囲みます
- `up`: `css` / `text` と一緒に指定し、一致した要素の n 階層上の親要素を囲みます
- `all`: `css` / `text` と一緒に指定し、一致した要素すべてを 1 つの枠で囲みます
- `to`: 別の指定（上のどれでも可）までを含めて 1 つの枠にします

## English

A Claude Code skill and headless Playwright script for PR screenshots: from one plan JSON it takes before, after and annotated (numbered red boxes) images of each changed screen as separate files. Install with `git clone https://github.com/kaigemap/claude-skill-pr-shots.git ~/.claude/skills/pr-shots`, then `npm install && npx playwright install chromium-headless-shell` in that folder. The skill text is in Japanese.

## License

MIT
