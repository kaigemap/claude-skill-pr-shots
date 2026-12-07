// ブラウザを起動しない検査。node --test test.mjs（npm test）で流す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
