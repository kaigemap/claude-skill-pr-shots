// body.mjs が作った pr-images.md（または同じ形の本文）から、確認用のページに載せる
// 画像の組を JSON で書き出す。画像は lossless の WebP に変えて軽くする（画素は変えない）。
// 使い方: node board.mjs <出力先のフォルダ> [--md <本文.md>] [--out <書き出すフォルダ>] [--prefix <ファイル名の頭>] [--no-webp]
//   --md      読む本文（既定は <フォルダ>/pr-images.md）
//   --out     WebP と board.json を書くフォルダ（既定は <フォルダ>/board）
//   --prefix  書き出す画像のファイル名の頭（ページの img/ に並べたとき、ほかの PR と重ならないようにする）
//   --no-webp PNG のまま写す
// board.json は [{ label, items: [{ src, caption, w, h }], notes: [文] }]。src は --out からの相対のファイル名。
// WebP は cwebp -lossless で作り、magick compare で元の PNG と画素が 1 つも違わないことを確認する。
// 違ったとき・WebP のほうが大きいときは PNG を写す。cwebp・magick が無いときも PNG を写す。
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 本文から節を読む。見出し（###）・表の画像（![alt](path)）・箇条書き（- ）を拾う */
export function parseImagesMd(md) {
  const groups = [];
  let g = null;
  for (const line of md.split('\n')) {
    const h = line.match(/^#{2,4}\s+(.+?)\s*$/);
    if (h) { g = { label: h[1], items: [], notes: [] }; groups.push(g); continue; }
    if (!g) continue;
    if (line.startsWith('|')) {
      for (const m of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) g.items.push({ caption: m[1], path: m[2] });
      continue;
    }
    const b = line.match(/^[-*]\s+(.+)$/);
    if (b) g.notes.push(b[1].trim());
  }
  return groups.filter(x => x.items.length);
}

/** PNG・WebP の幅と高さをファイルの頭から読む */
export function imageSize(buf) {
  if (buf.slice(1, 4).toString() === 'PNG') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') {
    const kind = buf.slice(12, 16).toString();
    if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8X') return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
    if (kind === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG の SOF を探す
    let i = 2;
    while (i < buf.length) {
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return { w: null, h: null };
}

const has = cmd => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };

/** PNG を lossless の WebP にする。画素が同じで小さくなったときだけ WebP の名前を返す */
export function toWebp(src, outDir, name) {
  const webp = join(outDir, name.replace(/\.png$/i, '.webp'));
  if (!/\.png$/i.test(src) || !has('cwebp') || !has('magick')) { copyFileSync(src, join(outDir, name)); return { file: name, webp: false }; }
  execFileSync('cwebp', ['-quiet', '-lossless', '-z', '6', '-metadata', 'none', src, '-o', webp]);
  // magick compare は違う画素の数を stderr に書く（同じなら 0、違えば終了コード 1）
  const cmp = spawnSync('magick', ['compare', '-metric', 'AE', src, webp, 'null:'], { encoding: 'utf8' });
  const same = cmp.status === 0 && parseFloat(`${cmp.stderr}${cmp.stdout}`.trim()) === 0;
  if (!same || statSync(webp).size >= statSync(src).size) { copyFileSync(src, join(outDir, name)); return { file: name, webp: false, reason: same ? 'larger' : 'pixels differ' }; }
  return { file: basename(webp), webp: true };
}

function main() {
  const a = process.argv.slice(2);
  const dir = resolve((a.shift() ?? '').replace(/^~/, homedir()));
  const opt = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
  const md = resolve(opt('--md') ?? join(dir, 'pr-images.md'));
  const out = resolve((opt('--out') ?? join(dir, 'board')).replace(/^~/, homedir()));
  const prefix = opt('--prefix') ?? '';
  const webp = !a.includes('--no-webp');
  mkdirSync(out, { recursive: true });
  let before = 0, after = 0;
  const groups = parseImagesMd(readFileSync(md, 'utf8')).map(g => ({
    label: g.label,
    notes: g.notes,
    items: g.items.map(it => {
      const src = resolve(dirname(md), it.path);
      if (!existsSync(src)) throw new Error(`画像がありません: ${src}`);
      const name = prefix + basename(src);
      const r = webp ? toWebp(src, out, name) : (copyFileSync(src, join(out, name)), { file: name });
      before += statSync(src).size;
      after += statSync(join(out, r.file)).size;
      if (r.reason) console.error(`PNG のまま: ${name}（${r.reason === 'larger' ? 'WebP のほうが大きい' : '画素が変わった'}）`);
      return { src: r.file, caption: it.caption, ...imageSize(readFileSync(join(out, r.file))) };
    }),
  }));
  writeFileSync(join(out, 'board.json'), JSON.stringify(groups, null, 2) + '\n');
  console.log(join(out, 'board.json'));
  console.log(`画像 ${groups.reduce((n, g) => n + g.items.length, 0)} 枚: ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
