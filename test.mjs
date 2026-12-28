// ブラウザを起動しない検査。node --test test.mjs（npm test）で流す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lintBody, lintBodyAll, unservableReason, verifyMedia } from './lint-body.mjs';
import { chromiumCandidates, playwrightCacheDir, launchHelp, validatePlan, DEFAULT_HIDE_CSS, DEFAULT_HIDE_SELECTORS } from './lib.mjs';

const fakeFs = files => ({ exists: p => files.includes(p), readdir: dir => [...new Set(files.filter(f => f.startsWith(dir + '/')).map(f => f.slice(dir.length + 1).split('/')[0]))] });
const home = '/Users/u';
const cache = `${home}/Library/Caches/ms-playwright`;

test('Chromium の候補: 環境変数、Playwright の既定、キャッシュの新しい版、Chrome for Testing の順', () => {
  const files = [
    `${cache}/chromium_headless_shell-1208/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
    `${cache}/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
    `${cache}/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
    `${cache}/ffmpeg-1011/ffmpeg-mac`,
    `${home}/.cache/cft/current.app/Contents/MacOS/Google Chrome for Testing`,
  ];
  const c = chromiumCandidates({ env: { PR_SHOTS_CHROMIUM: '/x/chrome' }, home, platform: 'darwin', ...fakeFs(files) });
  assert.deepEqual(c.map(x => x.path), [
    '/x/chrome',
    undefined,
    files[1],
    files[0],
    files[2],
    files[4],
  ]);
});

test('Chromium の候補: 環境変数が無ければ Playwright の既定から。/Applications の Chromium も候補にする', () => {
  const files = ['/Applications/Chromium.app/Contents/MacOS/Chromium'];
  const c = chromiumCandidates({ env: {}, home, platform: 'darwin', ...fakeFs(files) });
  assert.deepEqual(c.map(x => x.path), [undefined, files[0]]);
});

test('Playwright のキャッシュの場所は PLAYWRIGHT_BROWSERS_PATH を優先する', () => {
  assert.equal(playwrightCacheDir({ env: { PLAYWRIGHT_BROWSERS_PATH: '/pw' }, home, platform: 'darwin' }), '/pw');
  assert.equal(playwrightCacheDir({ env: {}, home, platform: 'darwin' }), cache);
  assert.equal(playwrightCacheDir({ env: {}, home, platform: 'linux' }), `${home}/.cache/ms-playwright`);
});

test('起動に失敗したときの案内文に、試した場所とインストールのコマンドを書く', () => {
  const t = launchHelp([{ from: 'Playwright の既定のブラウザ', error: "Executable doesn't exist" }]);
  assert.match(t, /Executable doesn't exist/);
  assert.match(t, /npx playwright install chromium-headless-shell/);
  assert.match(t, /PR_SHOTS_CHROMIUM/);
});

test('既定で隠すセレクタに Next の開発用バッジと agentation が入る', () => {
  for (const s of ['nextjs-portal', '[data-nextjs-dev-tools-button]', '[data-next-badge-root]', 'agentation-toolbar', '#agentation-local-root']) {
    assert.ok(DEFAULT_HIDE_SELECTORS.includes(s), s);
    assert.ok(DEFAULT_HIDE_CSS.includes(s), s);
  }
  assert.match(DEFAULT_HIDE_CSS, /display: none !important/);
});

test('example-plan.json は検証を通る', () => {
  const plan = JSON.parse(readFileSync(new URL('./example-plan.json', import.meta.url), 'utf8'));
  const r = validatePlan(plan);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

const shot = extra => ({ name: 'a', path: '/', notes: [{ n: 1, text: 'x' }], ...extra });

test('手順の optional と timeout を受け付ける', () => {
  const r = validatePlan({ shots: [shot({ steps: [{ click: 'ツアーを終了', optional: true, timeout: 5000 }, { waitFor: '総括表', timeout: 20000 }] })] });
  assert.deepEqual(r.errors, []);
});

test('手順の誤りを見つける', () => {
  const r = validatePlan({ shots: [shot({ steps: [{ click: 'a', css: 'b' }, { optional: 'yes', click: 'c' }, { click: 'd', timeout: -1 }, { role: 'button' }] })] });
  assert.equal(r.errors.length, 4, r.errors.join('\n'));
});

test('notes の無い shot、番号の重なり、name の重なり、path の無い shot を誤りにする', () => {
  const r = validatePlan({ shots: [
    { name: 'a', path: '/' },
    shot({ name: 'b', notes: [{ n: 1, text: 'x' }, { n: 1, css: 'y' }] }),
    shot({ name: 'b' }),
    { name: 'c', notes: [{ n: 1, text: 'x' }] },
  ] });
  assert.equal(r.errors.length, 4, r.errors.join('\n'));
});

test('--only で選ばない shot は notes が無くても誤りにしない', () => {
  const r = validatePlan({ shots: [{ name: 'a', path: '/' }, shot({ name: 'b' })] }, { only: ['b'] });
  assert.deepEqual(r.errors, []);
});

test('枠の指定が 2 つ以上・0 個のものを誤りにし、知らない項目は警告にする', () => {
  const r = validatePlan({ defaults: { hideCSS: 'x' }, shots: [shot({ notes: [{ n: 1, text: 'x', css: 'y' }, { n: 2 }, { n: 3, text: 'z', colour: 'red' }] })] });
  assert.equal(r.errors.length, 2, r.errors.join('\n'));
  assert.equal(r.warnings.length, 2, r.warnings.join('\n'));
});

test('hideDefaults は真偽値だけ', () => {
  assert.deepEqual(validatePlan({ defaults: { hideDefaults: false }, shots: [shot()] }).errors, []);
  assert.equal(validatePlan({ shots: [shot({ hideDefaults: 'no' })] }).errors.length, 1);
});

const TABLE = (b, a, n) => `### 一覧\n\n| 変更前 | 変更後 | 注釈つき |\n|---|---|---|\n| ![変更前（枠つき）](${b}) | ![変更後](${a}) | ![注釈つき](${n}) |\n\n- ① 検索\n`;
const U = id => `https://github.com/user-attachments/assets/${id}`;

test('画像の参照: https だけを通し、相対・絶対・file:・http・localhost を理由つきで返す', () => {
  assert.equal(unservableReason(U('a')), null);
  assert.equal(unservableReason('https://example.com/a.png'), null);
  assert.equal(unservableReason('./shots/out/04-modal-duplicate-annotated.png'), '相対パス');
  assert.equal(unservableReason('a.png'), '相対パス');
  assert.equal(unservableReason('/Users/u/a.png'), '絶対パス');
  assert.equal(unservableReason('~/a.png'), '絶対パス');
  assert.equal(unservableReason('file:///Users/u/a.png'), 'file: のパス');
  assert.equal(unservableReason('http://example.com/a.png'), 'https ではない URL');
  assert.equal(unservableReason('data:image/png;base64,xx'), 'https ではない URL');
  assert.equal(unservableReason('http://localhost:3000/a.png'), '手元のサーバーの URL');
  assert.equal(unservableReason('https://127.0.0.1/a.png'), '手元のサーバーの URL');
  assert.equal(unservableReason('https://localhost.example.com/a.png'), null);
});

test('lintBody: 相対パスの画像は --attach に同じ文字列があるときだけ通す', () => {
  const md = TABLE('./b.png', './a.png', './n.png');
  assert.equal(lintBody(md, { attach: ['./b.png#変更前（枠つき）', './a.png#変更後', './n.png'] }).length, 0);
  const e = lintBody(md, { attach: ['./b.png#変更前（枠つき）', './a.png#変更後'] });
  assert.equal(e.length, 1);
  assert.match(e[0].message, /\.\/n\.png）が相対パス/);
  assert.equal(e[0].line, 5);
  assert.equal(lintBody(md, { attach: ['/abs/b.png', '/abs/a.png', '/abs/n.png'] }).length, 3);
  assert.equal(lintBody(md, { attachUnknown: true }).length, 0);
});

test('lintBody: 表の外の画像と <img src> も検査し、コードブロックの中は見ない', () => {
  assert.equal(lintBody('説明\n\n<img src="./a.png" width="400">\n').length, 1);
  assert.equal(lintBody('説明\n\n![図](http://127.0.0.1:3000/x.png)\n').length, 1);
  assert.equal(lintBody('説明\n\n![図](https://github.com/user-attachments/assets/x)\n').length, 0);
  assert.equal(lintBody('```md\n![図](./a.png)\n```\n').length, 0);
});

test('lintBodyAll: 同じ画像が複数の列にあれば警告にし、誤りにはしない', () => {
  const r = lintBodyAll(TABLE(U('b'), U('a'), U('a')));
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message, /「変更後」、.*「注釈つき」/);
  assert.deepEqual(lintBodyAll(TABLE(U('b'), U('a'), U('n'))).warnings, []);
});

test('verifyMedia: 200 と image/ 以外を失敗にし、github.com にだけトークンを付ける', () => {
  const calls = [];
  const replies = { [U('ok')]: { status: 200, type: 'image/png' }, [U('gone')]: { status: 404, type: 'text/html' }, 'https://example.com/a.png': { status: 200, type: 'text/html; charset=utf-8' } };
  const get = (url, headers) => { calls.push({ url, headers }); return replies[url] ?? { status: 0, type: '' }; };
  const md = `${TABLE(U('ok'), U('gone'), 'https://example.com/a.png')}\n![再掲](${U('ok')})\n`;
  const e = verifyMedia(md, { get, token: 'T' });
  assert.equal(e.length, 2);
  assert.match(e[0].message, /gone を取得すると 404/);
  assert.match(e[1].message, /example\.com\/a\.png を取得すると 200（text\/html/);
  assert.equal(calls.length, 3, '同じ URL は 1 回だけ取得する');
  assert.equal(calls.find(c => c.url === U('ok')).headers.Authorization, 'Bearer T');
  assert.equal(calls.find(c => c.url.includes('example.com')).headers.Authorization, undefined);
});

test('verifyMedia: URL だけの行の動画は video/ を通す', () => {
  const get = () => ({ status: 200, type: 'video/mp4' });
  assert.deepEqual(verifyMedia(`### 操作\n\n${U('v')}\n`, { get }), []);
});

test('board.mjs: 本文の節から画像の組と箇条書きを読む', async () => {
  const { parseImagesMd } = await import('./board.mjs');
  const md = ['### 一覧（1440px）', '', '画像は左から…', '', '| 変更前 | 変更後 | 注釈つき |', '|---|---|---|',
    '| ![変更前（枠つき）](./02-a-before-annotated.png) | ![変更後](./03-a-after.png) | ![注釈つき](./04-a-annotated.png) |', '',
    '- ① 列を替えました', '', '### 画像の無い節', '- 無視される'].join('\n');
  const g = parseImagesMd(md);
  assert.equal(g.length, 1);
  assert.equal(g[0].label, '一覧（1440px）');
  assert.deepEqual(g[0].items.map(i => i.caption), ['変更前（枠つき）', '変更後', '注釈つき']);
  assert.equal(g[0].items[1].path, './03-a-after.png');
  assert.deepEqual(g[0].notes, ['① 列を替えました']);
});

test('board.mjs: PNG の幅と高さを頭から読む', async () => {
  const { imageSize } = await import('./board.mjs');
  const b = Buffer.alloc(24); b.write('\x89PNG', 0, 'latin1'); b.writeUInt32BE(1440, 16); b.writeUInt32BE(900, 20);
  assert.deepEqual(imageSize(b), { w: 1440, h: 900 });
});
