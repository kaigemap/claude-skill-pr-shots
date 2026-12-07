// ブラウザを起動せずに使う関数（Chromium の探し方・計画の検証・既定で隠す物）。test.mjs で単体テストする。
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// ---- Chromium の探し方 ----
// 順番: 環境変数 PR_SHOTS_CHROMIUM（指定したときだけ。明示した物を先に使う）→ Playwright の既定のブラウザ（executablePath を渡さない）
// → Playwright のキャッシュにある別の版（headless shell、Chromium の順に新しい版から）→ macOS の Chrome for Testing・Chromium。
// 普段使いの Google Chrome は起動しない（Dock と新しい窓が自動操作の側に取られるため）。使うときは PR_SHOTS_CHROMIUM に書く。
const CACHE_SUBPATHS = {
  shell: [
    'chrome-headless-shell-mac-arm64/chrome-headless-shell',
    'chrome-headless-shell-mac-x64/chrome-headless-shell',
    'chrome-headless-shell-linux64/chrome-headless-shell',
    'chrome-linux/headless_shell',
  ],
  chromium: [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-linux64/chrome',
    'chrome-linux/chrome',
  ],
};

export function playwrightCacheDir({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'ms-playwright');
  return join(env.XDG_CACHE_HOME ?? join(home, '.cache'), 'ms-playwright');
}

function safeReaddir(dir) {
  try { return readdirSync(dir); } catch { return []; }
}

// 起動を試す順に { path, from } を返す。path が undefined のものは Playwright の既定のブラウザ。
export function chromiumCandidates({ env = process.env, home = homedir(), platform = process.platform, exists = existsSync, readdir = safeReaddir } = {}) {
  const list = [];
  if (env.PR_SHOTS_CHROMIUM) list.push({ path: env.PR_SHOTS_CHROMIUM, from: '環境変数 PR_SHOTS_CHROMIUM' });
  list.push({ path: undefined, from: 'Playwright の既定のブラウザ' });
  const cache = playwrightCacheDir({ env, home, platform });
  const rev = name => Number(name.split('-').pop()) || 0;
  const entries = readdir(cache);
  for (const [prefix, kind] of [['chromium_headless_shell-', 'shell'], ['chromium-', 'chromium']]) {
    const dirs = entries.filter(d => d.startsWith(prefix) && /-\d+$/.test(d)).sort((x, y) => rev(y) - rev(x));
    for (const d of dirs) {
      for (const sub of CACHE_SUBPATHS[kind]) {
        const p = join(cache, d, sub);
        if (exists(p)) { list.push({ path: p, from: `Playwright のキャッシュ（${d}）` }); break; }
      }
    }
  }
  if (platform === 'darwin') {
    const apps = [
      [join(home, '.cache', 'cft', 'current.app', 'Contents', 'MacOS', 'Google Chrome for Testing'), 'Chrome for Testing（~/.cache/cft）'],
      ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'Chromium'],
      [join(home, 'Applications', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'), 'Chromium'],
    ];
    for (const [p, name] of apps) if (exists(p)) list.push({ path: p, from: name });
  }
  const seen = new Set();
  return list.filter(c => { const k = c.path ?? '(default)'; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function launchHelp(tried) {
  const lines = ['Chromium を起動できませんでした。試した物:'];
  for (const t of tried) lines.push(`- ${t.from}${t.path ? `（${t.path}）` : ''}: ${t.error}`);
  lines.push('', '次のどれかで起動できるようになります。',
    '- このスキルのフォルダで Playwright のブラウザを入れる: cd ~/.claude/skills/pr-shots && npm install && npx playwright install chromium-headless-shell',
    '- 手元の Chromium 系のブラウザを使う: PR_SHOTS_CHROMIUM=<実行ファイルのパス> node run.mjs ...',
    '- サンドボックスの中で動かしている場合は、ブラウザの起動が止められていることがあります。上のエラーに sandbox・Permission・mach のような語があれば、サンドボックスの外で流してください');
  return lines.join('\n');
}

// ---- 既定で隠す物 ----
// 開発サーバーだけに出る物を、計画に書かなくても隠す。shadow DOM の中の物は CSS が届かないので、JS で要素の display を none にする。
// 隠したくないときは、計画の defaults か shot に "hideDefaults": false を書く。
export const DEFAULT_HIDE_SELECTORS = [
  // Next.js の開発用の表示（左下の丸い N のバッジ、エラーの通知）。nextjs-portal は shadow DOM の入れ物
  'nextjs-portal',
  '[data-nextjs-dev-tools-button]',
  '[data-next-badge-root]',
  '[data-nextjs-toast]',
  '[data-next-mark]',
  // 開発中の画面に差し込む agentation の注釈のツールバー
  'agentation-toolbar',
  '#agentation-local-root',
  '[data-agentation-root]',
  '[data-agentation-portal]',
  '#agentation-cursor',
];
export const DEFAULT_HIDE_CSS = `${DEFAULT_HIDE_SELECTORS.join(',\n')} { display: none !important; }`;

// ページの中で実行する。document と、開いている shadow root をたどって、selectors に一致する要素の display を none にする。
// あとから差し込まれる物にも効くよう、MutationObserver で描画のたびにかけ直す。戻り値は隠した数と、Next のエラーの表示があったか
export function hideInPage(selectors) {
  let count = 0, nextError = false;
  const hide = el => {
    if (el.style.getPropertyValue('display') !== 'none' || el.style.getPropertyPriority('display') !== 'important') {
      el.style.setProperty('display', 'none', 'important'); count++;
    }
  };
  const sweep = root => {
    for (const s of selectors) for (const el of root.querySelectorAll(s)) hide(el);
    for (const el of root.querySelectorAll('*')) {
      if (!el.shadowRoot) continue;
      if (el.shadowRoot.querySelector('[data-next-badge][data-error="true"], [data-nextjs-dialog]')) nextError = true;
      sweep(el.shadowRoot);
    }
  };
  sweep(document);
  if (!window.__prShotsHide) {
    let queued = false;
    window.__prShotsHide = new MutationObserver(() => {
      if (queued) return; queued = true;
      requestAnimationFrame(() => { queued = false; sweep(document); });
    });
    window.__prShotsHide.observe(document.documentElement, { childList: true, subtree: true });
  }
  return { count, nextError };
}

// ---- 計画の検証 ----
export const STEP_ACTIONS = ['click', 'css', 'role', 'scroll', 'fill', 'eval', 'waitFor'];
const STEP_KEYS = new Set([...STEP_ACTIONS, 'name', 'exact', 'nth', 'wait', 'optional', 'timeout']);
const NOTE_TARGETS = ['css', 'text', 'box', 'column', 'row'];
const NOTE_KEYS = new Set([...NOTE_TARGETS, 'n', 'exact', 'nth', 'up', 'all', 'to', 'pad', 'say', 'before']);
const COMMON_KEYS = ['width', 'height', 'scale', 'full', 'ready', 'waitMs', 'hideCss', 'hideDefaults', 'preClick', 'scrollTo', 'keepFocus'];
const DEFAULT_KEYS = new Set(COMMON_KEYS);
const SHOT_KEYS = new Set([...COMMON_KEYS, 'name', 'title', 'path', 'storybook', 'afterPath', 'afterStorybook', 'steps', 'hover', 'notes', 'beforeNotes']);
export const DEFAULT_STEP_TIMEOUT = 10000;

function checkTarget(where, n, errors, { needN }) {
  if (!n || typeof n !== 'object') { errors.push(`${where}: 枠の指定がオブジェクトではありません`); return; }
  if (needN && !Number.isInteger(n.n)) errors.push(`${where}: n（枠の番号）が整数ではありません`);
  const targets = NOTE_TARGETS.filter(k => n[k] !== undefined);
  if (targets.length !== 1) errors.push(`${where}: ${NOTE_TARGETS.join('・')} のどれか 1 つを指定してください（いま ${targets.join('・') || 'なし'}）`);
  if (n.box !== undefined && !(Array.isArray(n.box) && n.box.length === 4 && n.box.every(Number.isFinite))) errors.push(`${where}: box は [x, y, 幅, 高さ] の数 4 つです`);
  for (const k of Object.keys(n)) if (!NOTE_KEYS.has(k)) (errors.warnings ?? errors).push(`${where}: 知らない項目 ${k}`);
  if (n.to !== undefined) checkTarget(`${where}.to`, n.to, errors, { needN: false });
  if (n.before !== undefined && n.before !== false) {
    if (typeof n.before === 'object') checkTarget(`${where}.before`, n.before, errors, { needN: false });
    else errors.push(`${where}: before は false か枠の指定です`);
  }
}

export function validateSteps(where, steps, errors) {
  if (!Array.isArray(steps)) { errors.push(`${where}: steps は配列です`); return; }
  steps.forEach((s, i) => {
    const w = `${where}.steps[${i}]`;
    if (!s || typeof s !== 'object') { errors.push(`${w}: オブジェクトではありません`); return; }
    const acts = STEP_ACTIONS.filter(k => s[k] !== undefined);
    if (acts.length !== 1) errors.push(`${w}: ${STEP_ACTIONS.join('・')} のどれか 1 つを指定してください（いま ${acts.join('・') || 'なし'}）`);
    for (const k of Object.keys(s)) if (!STEP_KEYS.has(k)) (errors.warnings ?? errors).push(`${w}: 知らない項目 ${k}`);
    if (s.role !== undefined && typeof s.name !== 'string') errors.push(`${w}: role には name（ボタンなどの名前）が要ります`);
    if (s.fill !== undefined && !(Array.isArray(s.fill) && s.fill.length === 2)) errors.push(`${w}: fill は [placeholder, 値] です`);
    if (s.optional !== undefined && typeof s.optional !== 'boolean') errors.push(`${w}: optional は true か false です`);
    for (const k of ['timeout', 'wait', 'nth']) if (s[k] !== undefined && !(Number.isFinite(s[k]) && s[k] >= 0)) errors.push(`${w}: ${k} は 0 以上の数です`);
  });
}

// 計画の誤りを { errors, warnings } で返す。errors があれば撮影しない
export function validatePlan(plan, { only = [] } = {}) {
  const errors = [], warnings = [];
  errors.warnings = warnings; // 知らない項目は撮影を止めず、警告にする
  if (!plan || typeof plan !== 'object') return { errors: ['計画が JSON のオブジェクトではありません'], warnings };
  const D = plan.defaults ?? {};
  for (const k of Object.keys(D)) if (!DEFAULT_KEYS.has(k)) warnings.push(`defaults: 知らない項目 ${k}`);
  if (D.hideDefaults !== undefined && typeof D.hideDefaults !== 'boolean') errors.push('defaults: hideDefaults は true か false です');
  if (!Array.isArray(plan.shots) || !plan.shots.length) { errors.push('shots が空です'); delete errors.warnings; return { errors, warnings }; }
  const names = new Set();
  plan.shots.forEach((shot, i) => {
    const w = `shots[${i}]${shot?.name ? `（${shot.name}）` : ''}`;
    if (!shot || typeof shot !== 'object') { errors.push(`${w}: オブジェクトではありません`); return; }
    if (typeof shot.name !== 'string' || !shot.name) errors.push(`${w}: name がありません`);
    else if (!/^[\w.-]+$/.test(shot.name)) errors.push(`${w}: name はファイル名に使うので、英数字・-・_・. だけにしてください`);
    else if (names.has(shot.name)) errors.push(`${w}: name が重なっています`);
    names.add(shot.name);
    if (shot.path === undefined && shot.storybook === undefined) errors.push(`${w}: path か storybook を指定してください`);
    for (const k of Object.keys(shot)) if (!SHOT_KEYS.has(k)) warnings.push(`${w}: 知らない項目 ${k}`);
    if (shot.hideDefaults !== undefined && typeof shot.hideDefaults !== 'boolean') errors.push(`${w}: hideDefaults は true か false です`);
    if (shot.steps !== undefined) validateSteps(w, shot.steps, errors);
    const selected = !only.length || only.some(s => String(shot.name).includes(s));
    if (!Array.isArray(shot.notes) || !shot.notes.length) {
      if (selected) errors.push(`${w}: notes がありません。変えた所ごとに番号つきの枠を指定してください。枠の無い変更前・変更後だけでは、見る人が違いを探すことになります`);
    } else {
      shot.notes.forEach((n, j) => checkTarget(`${w}.notes[${j}]`, n, errors, { needN: true }));
      const nums = shot.notes.map(n => n?.n);
      const dup = nums.filter((n, j) => nums.indexOf(n) !== j);
      if (dup.length) errors.push(`${w}: 枠の番号 ${[...new Set(dup)].join(',')} が重なっています`);
    }
    if (shot.beforeNotes !== undefined) {
      if (!Array.isArray(shot.beforeNotes)) errors.push(`${w}: beforeNotes は配列です`);
      else shot.beforeNotes.forEach((n, j) => checkTarget(`${w}.beforeNotes[${j}]`, n, errors, { needN: true }));
    }
  });
  delete errors.warnings;
  return { errors, warnings };
}
