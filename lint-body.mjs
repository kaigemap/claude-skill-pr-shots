// PR の本文・コメントの、変更前・変更後の画像の並べ方を検査する。
// 検査するのは、変更前・変更後の画像を並べた本文と、動画のある本文だけです。画像の無い本文や、変更前・変更後と関係の無い画像だけの本文は通します。
//
// 使い方: node lint-body.mjs <body.md | -> [--base <画像の相対パスの基準のフォルダ>] [--attach '<パス>#<alt>' ...]
//   問題が無ければ終了コード 0、あれば 1 で、行番号つきで書き出します。`-` は標準入力から読みます。
//   CI で PR の本文を検査する例: gh pr view <番号> --json body --jq .body | node lint-body.mjs -
//
// 検査すること:
//   1. 変更前・変更後の画像を並べた表に「注釈つき」の列がある
//   2. 画像のある行に、枠なしの変更後と注釈つきの両方がある
//   3. 変更前の画像に枠が描いてある（alt かファイル名に「枠」「注釈」「annotated」がある）
//   4. 表と同じ節に、①②… の番号の箇条書きがあり、番号が ① から欠けずに続いている
//   5. 画像がローカルのパスで、同じフォルダに run.mjs の manifest.json があるときは、箇条書きの番号が枠の番号と一致する
//   6. 変更前・変更後の画像を表の外に置いていない（--attach だけで本文に参照が無いものも含む）
//   7. 動画のある節に、①② の箇条書きと、枠・注釈の説明がある
//   8. body.mjs が入れた仮の文（PLACEHOLDER）が残っていない
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIDEO_EXT = /\.(mp4|mov|webm|m4v)(?:[?#].*)?$/i;
const BEFORE = /変更前|before/i;
const AFTER = /変更後|after/i;
const ANNOT = /注釈|annotat/i;
const FRAMED = /枠|注釈|annotat/i;
const CIRCLED = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?([①-⑳])/u;
export const PLACEHOLDER = 'TODO: 変更点の説明';
const VIDEO_MSG = '動画のある節に、変わった所を示す注釈がありません。動画の中で変わった所を番号つきの赤い枠で囲み、同じ節に「- ① …」の箇条書きと、枠の説明を置いてください。';

// コードブロックと HTML のコメントを、行数を保ったまま空にする
function blank(text) {
  const keepLines = s => s.replace(/[^\n]/g, '');
  return text
    .replace(/<!--[\s\S]*?-->/g, keepLines)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, keepLines);
}

export function mediaIn(s) {
  const found = [];
  for (const m of s.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) found.push({ alt: m[1], src: m[2] });
  for (const m of s.matchAll(/<(img|video|source)\b[^>]*>/gi)) {
    const src = m[0].match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
    const alt = m[0].match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] ?? '';
    found.push({ alt, src, tag: m[1].toLowerCase() });
  }
  return found.map(x => ({ ...x, video: x.tag === 'video' || x.tag === 'source' || VIDEO_EXT.test(x.src) }));
}

function cells(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map(c => c.trim());
}

function headings(lines) {
  const list = [];
  lines.forEach((l, i) => { const m = l.match(/^(#{1,6})\s/); if (m) list.push({ i, level: m[1].length }); });
  return list;
}

// 行 i を含む節の範囲（直前の見出しから、同じか上の階層の次の見出しの手前まで）
function sectionOf(i, hs, total) {
  const prev = [...hs].reverse().find(h => h.i <= i);
  const start = prev ? prev.i : 0;
  const next = hs.find(h => h.i > start && (!prev || h.level <= prev.level));
  return [start, next ? next.i : total];
}

function circledIn(lines, [a, b]) {
  const nums = [];
  for (let i = a; i < b; i++) { const m = lines[i].match(CIRCLED); if (m) nums.push(m[1].codePointAt(0) - 0x2460 + 1); }
  return nums;
}

// ローカルの画像から、run.mjs が書いた manifest.json を探し、その画面の枠の番号を集める
function manifestNumbers(srcs, base) {
  let nums = null;
  for (const src of srcs) {
    if (/^[a-z]+:/i.test(src)) continue;
    const file = resolve(base, src);
    const mf = resolve(dirname(file), 'manifest.json');
    if (!existsSync(mf)) continue;
    let m;
    try { m = JSON.parse(readFileSync(mf, 'utf8')); } catch { continue; }
    for (const shot of Object.values(m.shots ?? {})) {
      if (Object.values(shot.files ?? {}).includes(basename(file))) {
        nums ??= new Set();
        for (const n of shot.numbers ?? []) nums.add(n);
      }
    }
  }
  return nums;
}

const circled = n => String.fromCodePoint(0x2460 + n - 1);

export function lintBody(text, { base = process.cwd(), attach = [] } = {}) {
  const errors = [];
  const add = (i, message) => errors.push({ line: i + 1, message });
  const lines = blank(text).split('\n');
  const hs = headings(lines);
  const inTable = new Set();
  const checkedSections = new Set();

  // 表
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith('|') || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) continue;
    const head = cells(lines[i]);
    let end = i + 2;
    while (end < lines.length && lines[end].trim().startsWith('|')) end++;
    for (let k = i; k < end; k++) inTable.add(k);
    const col = { before: -1, after: -1, annot: -1 };
    head.forEach((h, k) => {
      if (ANNOT.test(h)) { if (col.annot < 0) col.annot = k; }
      else if (BEFORE.test(h)) { if (col.before < 0) col.before = k; }
      else if (AFTER.test(h)) { if (col.after < 0) col.after = k; }
    });
    const rows = [];
    for (let r = i + 2; r < end; r++) rows.push({ r, c: cells(lines[r]) });
    const media = (row, k) => (k < 0 ? [] : mediaIn(row.c[k] ?? '').filter(x => !x.video));
    const isComparison = (col.before >= 0 || col.after >= 0 || col.annot >= 0) &&
      rows.some(row => [col.before, col.after, col.annot].some(k => media(row, k).length));
    if (!isComparison) { i = end - 1; continue; }

    // 新しく足した画面・部品は変更前が無いので、「変更後 | 注釈つき」の 2 列を認める
    if (col.after < 0) add(i, '枠の無い変更後の列がありません（列の見出しは「変更前 | 変更後 | 注釈つき」。新しく足した画面は「変更後 | 注釈つき」）。');
    if (col.annot < 0) add(i, '「注釈つき」の列がありません。変更後と同じ画面に番号つきの赤い枠を描いた画像を、変更後の右の列に置いてください。');
    const srcs = [];
    for (const row of rows) {
      const b = media(row, col.before), a = media(row, col.after), n = media(row, col.annot);
      if (!b.length && !a.length && !n.length) continue;
      srcs.push(...[...b, ...a, ...n].map(x => x.src));
      if (col.annot >= 0 && a.length && !n.length) add(row.r, '注釈つきの画像がありません。');
      if (col.after >= 0 && n.length && !a.length) add(row.r, '枠の無い変更後の画像がありません。注釈つきとは別に、枠なしの変更後も置いてください。');
      if (b.length && !b.some(x => FRAMED.test(x.alt) || FRAMED.test(x.src)))
        add(row.r, '変更前の画像に枠がありません。変わった所に、注釈つきと同じ番号の赤い枠を描いた変更前を置き、alt に「枠つき」と入れてください（pr-shots の run.mjs は 02-<名前>-before-annotated.png を出します）。');
    }
    const sec = sectionOf(i, hs, lines.length);
    const key = sec.join('-');
    if (!checkedSections.has(key)) {
      checkedSections.add(key);
      const nums = circledIn(lines, sec);
      if (!nums.length) add(i, '表と同じ節に、赤い枠と同じ番号（①②…）を付けた変更点の箇条書きがありません。表のすぐ下に「- ① …」の形で置いてください。');
      else {
        const max = Math.max(...nums);
        const missing = [];
        for (let n = 1; n <= max; n++) if (!nums.includes(n)) missing.push(circled(n));
        if (missing.length) add(i, `箇条書きの番号が欠けています: ${missing.join('')}。枠の番号と同じく ① から順に並べてください。`);
        const expected = manifestNumbers(srcs, base);
        if (expected) {
          const got = new Set(nums);
          const diff = [...expected].filter(n => !got.has(n)).concat([...got].filter(n => !expected.has(n)));
          const fmt = s => [...s].sort((x, y) => x - y).map(circled).join('');
          if (diff.length) add(i, `箇条書きの番号（${fmt(got)}）が、画像の枠の番号（${fmt(expected)}）と一致しません。`);
        }
      }
    }
    i = end - 1;
  }

  // 表の外の画像と動画
  const referenced = new Set();
  const videoNeedsNotes = i => {
    const sec = sectionOf(i, hs, lines.length);
    return !circledIn(lines, sec).length || !FRAMED.test(lines.slice(...sec).join('\n'));
  };
  lines.forEach((l, i) => {
    for (const m of mediaIn(l)) {
      referenced.add(m.src);
      if (m.video) { if (videoNeedsNotes(i)) add(i, VIDEO_MSG); }
      else if (!inTable.has(i) && (BEFORE.test(m.alt) || AFTER.test(m.alt)))
        add(i, `変更前・変更後の画像が表の外にあります（${m.alt}）。「変更前 | 変更後 | 注釈つき」の表に並べてください。`);
    }
    // 動画は、アップロード済みの URL だけの行でもプレーヤーになる
    if (!inTable.has(i) && /^\s*https:\/\/github\.com\/user-attachments\/assets\/[\w-]+\s*$/.test(l) && videoNeedsNotes(i)) add(i, VIDEO_MSG);
    if (l.includes(PLACEHOLDER)) add(i, `「${PLACEHOLDER}」が残っています。枠の番号ごとに、何をどう変えたかを入れてください。`);
  });
  for (const a of attach) {
    const hash = a.lastIndexOf('#');
    const path = hash >= 0 ? a.slice(0, hash) : a;
    const alt = hash >= 0 ? a.slice(hash + 1) : '';
    if (referenced.has(path)) continue;
    const name = basename(path);
    if (BEFORE.test(alt) || AFTER.test(alt) || BEFORE.test(name) || AFTER.test(name) || ANNOT.test(name))
      errors.push({ line: 0, message: `--attach の ${path} は本文から参照されていないので、本文の末尾に足されます。本文の表に、同じパスの文字列で置いてください。` });
  }
  return errors.sort((x, y) => x.line - y.line);
}

// ---- CLI ----
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  let file, base;
  const attach = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--base') base = a[++i];
    else if (a[i] === '--attach') attach.push(a[++i]);
    else file = a[i];
  }
  if (!file) { console.error('使い方: node lint-body.mjs <body.md | -> [--base dir] [--attach path#alt ...]'); process.exit(2); }
  const text = readFileSync(file === '-' ? 0 : file, 'utf8');
  const errors = lintBody(text, { base: base ?? (file === '-' ? process.cwd() : dirname(resolve(file))), attach });
  for (const e of errors) console.log(`${e.line ? `${e.line} 行目: ` : ''}${e.message}`);
  process.exit(errors.length ? 1 : 0);
}
