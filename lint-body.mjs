// PR の本文・コメントの、変更前・変更後の画像の並べ方を検査する。
// 検査するのは、変更前・変更後の画像を並べた本文と、動画のある本文だけです。画像の無い本文や、変更前・変更後と関係の無い画像だけの本文は通します。
//
// 使い方: node lint-body.mjs <body.md | -> [--base <画像の相対パスの基準のフォルダ>] [--attach '<パス>#<alt>' ...] [--verify]
//   問題が無ければ終了コード 0、あれば 1 で、行番号つきで書き出します。`-` は標準入力から読みます。警告は終了コードに含めません。
//   CI で PR の本文を検査する例: gh pr view <番号> --json body --jq .body | node lint-body.mjs -
//   --verify: 画像の URL を curl で取得し、200 と image/・video/ の content-type が返らない物を失敗にします（ネットワークを使うので既定では流しません。
//             github.com の URL には `gh auth token` のトークンを付けます）。本文を送った直後に、送った本文で流します。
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
//   9. 画像・動画の参照が https の URL である（相対パス・絶対パス・file:・http:・localhost・127.0.0.1 は GitHub で表示されない）。
//      --attach に同じ文字列で渡したパスは、gh がアップロード先の URL に書き換えるので通す
//   警告: 1 つの表の中で、同じ画像が複数のセル（変更前・変更後・注釈つきの列）に重なっている
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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

const LOCAL_HOST = /^[a-z]+:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?:[:/?#]|$)/i;

// 画像の参照が、GitHub で表示できる URL かどうか。表示できなければ理由を返す
export function unservableReason(src) {
  if (LOCAL_HOST.test(src)) return '手元のサーバーの URL';
  if (/^https:\/\//i.test(src)) return null;
  if (/^file:/i.test(src)) return 'file: のパス';
  if (/^http:\/\//i.test(src)) return 'https ではない URL';
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return 'https ではない URL';
  if (src.startsWith('/') || src.startsWith('~')) return '絶対パス';
  return '相対パス';
}

const attachPath = a => { const h = a.lastIndexOf('#'); return h >= 0 ? a.slice(0, h) : a; };

export function lintBody(text, opts = {}) {
  return lintBodyAll(text, opts).errors;
}

// attachUnknown: --attach の値を読み取れなかった（$VAR などで渡した）ときに true。相対パスの検査（9）を飛ばす
export function lintBodyAll(text, { base = process.cwd(), attach = [], attachUnknown = false } = {}) {
  const errors = [];
  const warnings = [];
  const add = (i, message) => errors.push({ line: i + 1, message });
  const attached = new Set(attach.map(attachPath));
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
    const cellsOf = new Map();
    for (const row of rows) {
      const b = media(row, col.before), a = media(row, col.after), n = media(row, col.annot);
      if (!b.length && !a.length && !n.length) continue;
      for (const [k, list] of [[col.before, b], [col.after, a], [col.annot, n]])
        for (const x of new Set(list.map(m => m.src))) {
          if (!cellsOf.has(x)) cellsOf.set(x, []);
          cellsOf.get(x).push({ r: row.r, name: head[k] });
        }
      srcs.push(...[...b, ...a, ...n].map(x => x.src));
      if (col.annot >= 0 && a.length && !n.length) add(row.r, '注釈つきの画像がありません。');
      if (col.after >= 0 && n.length && !a.length) add(row.r, '枠の無い変更後の画像がありません。注釈つきとは別に、枠なしの変更後も置いてください。');
      if (b.length && !b.some(x => FRAMED.test(x.alt) || FRAMED.test(x.src)))
        add(row.r, '変更前の画像に枠がありません。変わった所に、注釈つきと同じ番号の赤い枠を描いた変更前を置き、alt に「枠つき」と入れてください（pr-shots の run.mjs は 02-<名前>-before-annotated.png を出します）。');
    }
    for (const [src, where] of cellsOf) if (where.length > 1)
      warnings.push({ line: where[0].r + 1, message: `同じ画像（${src}）が ${where.map(w => `${w.r + 1} 行目の「${w.name}」`).join('、')} に重なっています。変更前・変更後・注釈つきは、それぞれ別の画像を置いてください。` });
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
      const why = attached.has(m.src) || (attachUnknown && !/^[a-z]+:/i.test(m.src)) ? null : unservableReason(m.src);
      if (why) add(i, `${m.video ? '動画' : '画像'}の参照（${m.src}）が${why}のままで、GitHub では表示されません。--attach に同じ文字列のパスで渡す（gh がアップロード先の URL に書き換えます）か、アップロード済みの https://github.com/user-attachments/assets/… の URL に置き換えてください。`);
      if (m.video) { if (videoNeedsNotes(i)) add(i, VIDEO_MSG); }
      else if (!inTable.has(i) && (BEFORE.test(m.alt) || AFTER.test(m.alt)))
        add(i, `変更前・変更後の画像が表の外にあります（${m.alt}）。「変更前 | 変更後 | 注釈つき」の表に並べてください。`);
    }
    // 動画は、アップロード済みの URL だけの行でもプレーヤーになる
    if (!inTable.has(i) && /^\s*https:\/\/github\.com\/user-attachments\/assets\/[\w-]+\s*$/.test(l) && videoNeedsNotes(i)) add(i, VIDEO_MSG);
    if (l.includes(PLACEHOLDER)) add(i, `「${PLACEHOLDER}」が残っています。枠の番号ごとに、何をどう変えたかを入れてください。`);
  });
  for (const a of attach) {
    const path = attachPath(a);
    const alt = a.slice(path.length + 1);
    if (referenced.has(path)) continue;
    const name = basename(path);
    if (BEFORE.test(alt) || AFTER.test(alt) || BEFORE.test(name) || AFTER.test(name) || ANNOT.test(name))
      errors.push({ line: 0, message: `--attach の ${path} は本文から参照されていないので、本文の末尾に足されます。本文の表に、同じパスの文字列で置いてください。` });
  }
  const byLine = (x, y) => x.line - y.line;
  return { errors: errors.sort(byLine), warnings: warnings.sort(byLine) };
}

// 送ったあとの本文の画像・動画を取得し、表示できない物を返す。get(url, headers) は { status, type } を返す
export function curlGet(url, headers = {}) {
  const args = ['-sL', '-o', '/dev/null', '-w', '%{http_code} %{content_type}', '--max-time', '30'];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  args.push(url);
  try {
    const [code, ...type] = execFileSync('curl', args, { encoding: 'utf8' }).trim().split(' ');
    return { status: Number(code), type: type.join(' ') };
  } catch (e) {
    return { status: 0, type: '', error: e.message };
  }
}

const isGitHub = url => { try { return /(^|\.)github\.com$|(^|\.)githubusercontent\.com$/i.test(new URL(url).hostname); } catch { return false; } };

export function verifyMedia(text, { get = curlGet, token = null } = {}) {
  const errors = [];
  const seen = new Set();
  blank(text).split('\n').forEach((l, i) => {
    const urls = mediaIn(l).map(m => ({ src: m.src, video: m.video }));
    if (/^\s*https:\/\/github\.com\/user-attachments\/assets\/[\w-]+\s*$/.test(l)) urls.push({ src: l.trim(), video: true });
    for (const { src, video } of urls) {
      if (seen.has(src) || !/^https:\/\//i.test(src)) continue;
      seen.add(src);
      const r = get(src, token && isGitHub(src) ? { Authorization: `Bearer ${token}` } : {});
      const okType = video ? /^(image|video)\//i : /^image\//i;
      if (r.status !== 200 || !okType.test(r.type))
        errors.push({ line: i + 1, message: `${src} を取得すると ${r.status || '接続できない'}${r.type ? `（${r.type}）` : ''} が返り、${video ? '動画' : '画像'}として表示されません。` });
    }
  });
  return errors;
}

// ---- CLI ----
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  let file, base, verify = false;
  const attach = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--base') base = a[++i];
    else if (a[i] === '--attach') attach.push(a[++i]);
    else if (a[i] === '--verify') verify = true;
    else file = a[i];
  }
  if (!file) { console.error('使い方: node lint-body.mjs <body.md | -> [--base dir] [--attach path#alt ...] [--verify]'); process.exit(2); }
  const text = readFileSync(file === '-' ? 0 : file, 'utf8');
  const { errors, warnings } = lintBodyAll(text, { base: base ?? (file === '-' ? process.cwd() : dirname(resolve(file))), attach });
  if (verify) {
    let token = null;
    try { token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() || null; } catch {}
    errors.push(...verifyMedia(text, { token }));
  }
  const at = e => (e.line ? `${e.line} 行目: ` : '');
  for (const e of errors) console.log(`${at(e)}${e.message}`);
  for (const w of warnings) console.log(`警告: ${at(w)}${w.message}`);
  process.exit(errors.length ? 1 : 0);
}
