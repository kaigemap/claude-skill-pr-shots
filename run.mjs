// 撮影内容の JSON から、変更前・変更後・注釈つきのスクリーンショットを撮影し、別々の画像ファイルとして出力する。
// ファイル名順に次の 4 枚が並ぶ:
//   01-<名前>-before.png            変更前（枠なし。PR には貼らず、決めごとページなどで使う）
//   02-<名前>-before-annotated.png  変更前に、変わった所の枠を同じ番号で描いたもの
//   03-<名前>-after.png             変更後（枠なし）
//   04-<名前>-annotated.png         変更後に番号つきの赤い枠を描いたもの
// 変更前の枠は、既定では notes と同じ指定で描く。変更前に無いもの（足した部品など）は、その note に "before": false を、
// 変更前では別の要素を囲むときは "before": { 枠の指定 } を書く。shot に beforeNotes を書くと、それで全部を置き換える。
// note の "say" に変更点の説明を書くと、body.mjs が PR 本文の箇条書きに使う。
// 出力先に manifest.json（画面ごとのファイル名と枠の番号）を書く。lint-body.mjs は、これで箇条書きと枠の番号の一致を確かめる。
// 使い方: node run.mjs <plan.json> --before <変更前のURL> --after <変更後のURL> [--label <略称-番号>] [--out <dir>] [--only <名前の一部>...]
// 出力先のデフォルトは ~/Downloads/<label>/ 。label を省略すると plan の name を使う。
// 撮影前に同じ画面の古い画像を削除する。撮り直してもフォルダには最新の 1 セットだけが残る。
// 撮影の前に計画を検証し（lib.mjs の validatePlan）、誤りがあればブラウザを起動せずに終了コード 1 で終える。--check は検証だけをする。
// 変更後で見つからない枠があるとき、手順が失敗した画面があるときは、ほかの画面を撮り終えてから終了コード 1 で終える。
import { shoot, launch, storybookUrl } from './annotate-shot.mjs';
import { validatePlan } from './lib.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const a = process.argv.slice(2);
const planFile = a.shift();
const opt = { only: [] };
for (let i = 0; i < a.length; i++) {
  if (a[i] === '--before') opt.before = a[++i];
  else if (a[i] === '--after') opt.after = a[++i];
  else if (a[i] === '--label') opt.label = a[++i];
  else if (a[i] === '--out') opt.out = a[++i];
  else if (a[i] === '--check') opt.check = true;
  else if (a[i] === '--only') { while (a[i + 1] && !a[i + 1].startsWith('--')) opt.only.push(a[++i]); }
  else { console.error('不明な引数', a[i]); process.exit(2); }
}
const usage = '使い方: node run.mjs <plan.json> --before <URL> --after <URL> [--label X-1] [--out dir] [--only 名前...]\n計画の検証だけ: node run.mjs <plan.json> --check';
if (!planFile || (!opt.check && (!opt.before || !opt.after))) { console.error(usage); process.exit(2); }
let plan;
try { plan = JSON.parse(readFileSync(planFile, 'utf8')); } catch (e) { console.error(`計画を読めません: ${planFile}: ${e.message}`); process.exit(2); }
// ブラウザを起動する前に計画を検証する
const { errors, warnings } = validatePlan(plan, { only: opt.only });
for (const w of warnings) console.log('警告', w);
if (errors.length) { console.error(`計画に誤りがあります（${errors.length} 件）:\n${errors.map(e => `- ${e}`).join('\n')}`); process.exit(1); }
if (opt.check) { console.log(`計画に誤りはありません（${plan.shots.length} 画面）`); process.exit(0); }
const label = opt.label ?? plan.name ?? 'pr-shots';
const outDir = resolve((opt.out ?? join(homedir(), 'Downloads', label)).replace(/^~/, homedir()));
mkdirSync(outDir, { recursive: true });
const D = plan.defaults ?? {};

const targets = plan.shots.filter(shot => !opt.only.length || opt.only.some(s => shot.name.includes(s)));
if (!targets.length) { console.error(`--only ${opt.only.join(' ')} に一致する shot がありません`); process.exit(1); }

function urlFor(origin, shot) {
  if (shot.storybook) return storybookUrl(origin, shot.storybook);
  return origin.replace(/\/$/, '') + (shot.path ?? '');
}
const merged = (shot, k) => shot[k] ?? D[k];
const opts = (shot, origin, out, notes) => ({
  url: urlFor(origin, shot), out, notes,
  width: merged(shot, 'width'), height: merged(shot, 'height'), scale: merged(shot, 'scale'),
  full: merged(shot, 'full'),
  ready: merged(shot, 'ready') ?? (shot.storybook ? '#storybook-root > *, #root > *' : undefined),
  waitMs: merged(shot, 'waitMs'), hideCss: merged(shot, 'hideCss'), hideDefaults: merged(shot, 'hideDefaults'), preClick: merged(shot, 'preClick'),
  scrollTo: merged(shot, 'scrollTo'), keepFocus: merged(shot, 'keepFocus'), browser,
});

// 変更前の枠: beforeNotes があればそれ、無ければ notes から before: false を除き、before の指定があれば置き換える
function beforeNotesOf(shot) {
  if (shot.beforeNotes) return shot.beforeNotes;
  return shot.notes.filter(n => n.before !== false)
    .map(n => (n.before && typeof n.before === 'object' ? { n: n.n, ...n.before } : n));
}

const manifestFile = join(outDir, 'manifest.json');
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : { label, shots: {} };
const problems = [];

async function shootOne(shot) {
  const steps = shot.steps ? [{ steps: shot.steps }] : [];
  const hover = shot.hover ? [{ hover: shot.hover }] : [];
  const base = [...steps, ...hover];
  const notes = shot.notes;
  const beforeNotes = beforeNotesOf(shot);
  const old = new RegExp(`^\\d{2}-${shot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(before|before-annotated|after|annotated)\\.png$`);
  for (const f of readdirSync(outDir)) if (old.test(f)) rmSync(join(outDir, f));
  const file = (no, k) => `${no}-${shot.name}-${k}.png`;
  const files = { before: file('01', 'before'), beforeAnnotated: file('02', 'before-annotated'), after: file('03', 'after'), annotated: file('04', 'annotated') };
  // 変更後が別の story の場合は afterStorybook / afterPath で上書きする
  const afterShot = { ...shot, storybook: shot.afterStorybook ?? shot.storybook, path: shot.afterPath ?? shot.path };
  await shoot(opts(shot, opt.before, join(outDir, files.before), base));
  const b = await shoot(opts(shot, opt.before, join(outDir, files.beforeAnnotated), [...base, ...beforeNotes]));
  await shoot(opts(afterShot, opt.after, join(outDir, files.after), base));
  const r = await shoot(opts(afterShot, opt.after, join(outDir, files.annotated), [...base, ...notes]));
  if (r.missing.length) problems.push(`${shot.name}: 変更後で枠 ${r.missing.join(',')} の要素が見つかりません`);
  const noBefore = notes.filter(n => n.before === false).map(n => n.n);
  if (b.missing.length) console.log(`${shot.name}: 変更前で枠 ${b.missing.join(',')} の要素が見つかりません。変更前に無いものなら note に "before": false を、別の要素を囲むなら "before": {…} を指定してください`);
  manifest.shots[shot.name] = {
    title: shot.title ?? shot.name,
    files,
    numbers: r.found.sort((x, y) => x - y),
    beforeNumbers: b.found.sort((x, y) => x - y),
    notInBefore: [...new Set([...noBefore, ...b.missing])].sort((x, y) => x - y),
    say: Object.fromEntries(notes.filter(n => n.say).map(n => [n.n, n.say])),
  };
}

let browser;
try { browser = await launch(); } catch (e) { console.error(e.message); process.exit(1); }
try {
  for (const shot of targets) {
    // 1 画面で失敗しても、ほかの画面は撮る。失敗した画面は終了コード 1 で知らせる
    try { await shootOne(shot); } catch (e) { problems.push(`${shot.name}: ${String(e.message ?? e).split('\n')[0]}`); }
  }
} finally {
  await browser.close();
}
manifest.updated = new Date().toISOString();
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
console.log('manifest', manifestFile);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
