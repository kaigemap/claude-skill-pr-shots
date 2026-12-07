// run.mjs の出力先の manifest.json から、PR 本文の画像の節（表と、枠と同じ番号の箇条書き）を作る。
// 使い方: node body.mjs <出力先のフォルダ> [--only <名前の一部>...]
// 出力先に次の 2 つを書く:
//   pr-images.md     画面ごとの節。見出し・説明の 1 文・「変更前 | 変更後 | 注釈つき」の表・① からの箇条書き
//   attach-args.txt  gh に渡す --attach の引数（1 行に 1 つ）。本文の画像のパスと同じ文字列にしてある。
//                    $(cat …) で渡せるよう引用符を付けないので、shot の name に空白を使わない
// 箇条書きは note の say を使い、無いものは仮の文（lint-body.mjs が残っていると止める）を入れる。
// gh は出力先のフォルダを cwd にして実行する（本文の ./ のパスと --attach のパスをそろえるため）:
//   cd <出力先> && gh pr comment <番号> --body-file pr-images.md $(cat attach-args.txt)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { PLACEHOLDER } from './lint-body.mjs';

const a = process.argv.slice(2);
const dir = resolve((a.shift() ?? '').replace(/^~/, homedir()));
const only = [];
for (let i = 0; i < a.length; i++) if (a[i] === '--only') while (a[i + 1] && !a[i + 1].startsWith('--')) only.push(a[++i]);
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const circled = n => String.fromCodePoint(0x2460 + n - 1);

const out = [];
const attach = [];
for (const [name, s] of Object.entries(manifest.shots)) {
  if (only.length && !only.some(o => name.includes(o))) continue;
  const img = (alt, f) => { attach.push(`--attach ./${f}#${alt}`); return `![${alt}](./${f})`; };
  out.push(`### ${s.title}`, '',
    '画像は左から変更前・変更後・注釈つきで、赤い枠の番号は下の箇条書きの番号です。', '',
    '| 変更前 | 変更後 | 注釈つき |', '|---|---|---|',
    `| ${img('変更前（枠つき）', s.files.beforeAnnotated)} | ${img('変更後', s.files.after)} | ${img('注釈つき', s.files.annotated)} |`, '');
  for (const n of s.numbers) {
    const extra = s.notInBefore?.includes(n) ? '（変更前には無い）' : '';
    out.push(`- ${circled(n)} ${s.say?.[n] ?? PLACEHOLDER}${extra}`);
  }
  out.push('');
}
writeFileSync(join(dir, 'pr-images.md'), out.join('\n'));
writeFileSync(join(dir, 'attach-args.txt'), attach.join('\n') + '\n');
console.log(join(dir, 'pr-images.md'));
console.log(join(dir, 'attach-args.txt'));
