#!/usr/bin/env node
/**
 * 狭い幅で、要素が枠からはみ出す・切られる・潰れるのを測って、見つけたら失敗（exit 1）にする。
 *
 * 使い方（docs: ~/.claude/docs/pre-pr-self-review.md の「型 2」）:
 *
 *   # ペインの幅を変えて測る（コンテナに style の width を当てる）
 *   node measure-overflow.mjs --url http://localhost:3021/projects/5105/quotations/3071/sub-estimate \
 *     --container 'nav[aria-label="見積表一覧"]' --widths 180,240,default
 *
 *   # 幅を localStorage で持つペインは、読み込み前に値を入れる（初期化の経路も通す）
 *   node measure-overflow.mjs --url ... --container 'nav[aria-label="見積表一覧"]' \
 *     --widths 180,240,default --storage-key estimate-tree-pane-width
 *
 *   # 画面の幅を変えて測る（コンテナを省くと body）
 *   node measure-overflow.mjs --url ... --viewports 360,768,1440
 *
 *   # 境界にまたがるのが正しい要素（幅を変える取っ手など）は --ignore <selector> で外す（何度でも）
 *
 *   # 仕組みの自己点検（はみ出す・省略表示・スクロールの 3 つの見本で、判定が合うか）
 *   node measure-overflow.mjs --self-test
 *
 * 判定（許容 0.5px）:
 *   - overflow-container: 要素の矩形がコンテナの矩形の外に出ている（間にスクロールする祖先が無いとき）
 *   - clipped: overflow が hidden・clip の祖先の矩形の外に出ていて、見えない部分がある
 *   - text-cut: 文字が要素の幅に収まらず、省略記号（text-overflow: ellipsis）も無いまま切れている
 *   - collapsed: ボタン・入力欄・リンクの幅が 12px 未満に潰れている
 * 省略記号つきで切れている文字は ellipsis として報告に出すが、失敗にはしない。
 * スクロールする祖先（overflow: auto・scroll）の中は、はみ出しても失敗にしない。
 * 読み上げ専用（1×1px 以下）と、position: fixed の要素は対象外。
 */
import { chromium } from 'playwright';

const TOLERANCE = 0.5;
const MIN_CONTROL_WIDTH = 12;

function parseArgs(argv) {
  const args = { widths: [], viewports: [], viewport: '1440x900', wait: null, storageKey: null, out: null, ignore: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--url') args.url = next();
    else if (a === '--container') args.container = next();
    else if (a === '--widths') args.widths = next().split(',').map((s) => s.trim());
    else if (a === '--viewports') args.viewports = next().split(',').map((s) => Number(s.trim()));
    else if (a === '--viewport') args.viewport = next();
    else if (a === '--wait') args.wait = next();
    else if (a === '--storage-key') args.storageKey = next();
    else if (a === '--out') args.out = next();
    else if (a === '--ignore') args.ignore.push(next());
    else if (a === '--self-test') args.selfTest = true;
    else throw new Error(`知らない引数: ${a}`);
  }
  return args;
}

/** ページの中で動く測定。コンテナの子孫をすべて見る。 */
function measureInPage({ containerSelector, tolerance, minControlWidth, ignore }) {
  const container = document.querySelector(containerSelector);
  if (!container) return { error: `コンテナが見つかりません: ${containerSelector}` };
  const cRect = container.getBoundingClientRect();
  const describe = (el) => {
    const parts = [];
    let node = el;
    while (node && node !== container && parts.length < 4) {
      let p = node.tagName.toLowerCase();
      const label = node.getAttribute('aria-label') || node.getAttribute('data-testid');
      if (label) p += `[${node.getAttribute('aria-label') ? 'aria-label' : 'data-testid'}="${label}"]`;
      parts.unshift(p);
      node = node.parentElement;
    }
    return parts.join(' > ');
  };
  const rectOf = (r) => ({ left: +r.left.toFixed(1), right: +r.right.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1) });
  const isHiddenForUser = (el, style, r) => {
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true;
    if (r.width <= 1 && r.height <= 1) return true;
    if (style.position === 'fixed') return true;
    if (style.clip && style.clip !== 'auto') return true;
    return false;
  };
  const findings = [];
  const ellipsis = [];
  const reported = new Set();
  const ignored = (el) => ignore.some((sel) => el.closest(sel));
  for (const el of container.querySelectorAll('*')) {
    // はみ出した要素の子孫は、同じはみ出しなので数えない
    let parentReported = false;
    for (let a = el.parentElement; a && a !== container; a = a.parentElement) if (reported.has(a)) { parentReported = true; break; }
    if (parentReported) { reported.add(el); continue; }
    if (ignored(el)) continue;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (isHiddenForUser(el, style, r)) continue;
    if (r.width === 0 && r.height === 0) continue;
    const controls = [...el.querySelectorAll('[aria-label]')].map((c) => c.getAttribute('aria-label'));
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || controls.join('・') || '').trim().slice(0, 60);

    // 祖先をたどる。スクロールする祖先があれば、その中は見ない。
    let scrolled = false;
    let clipper = null;
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      const ox = s.overflowX;
      const oy = s.overflowY;
      if ([ox, oy].some((v) => v === 'auto' || v === 'scroll')) { scrolled = true; break; }
      if (!clipper && [ox, oy].some((v) => v === 'hidden' || v === 'clip')) clipper = a;
      if (a === container) break;
    }
    if (scrolled) continue;

    const outside = (box) => ({
      left: box.left - r.left,
      right: r.right - box.right,
      top: box.top - r.top,
      bottom: r.bottom - box.bottom,
    });
    const over = (o) => Object.entries(o).filter(([, v]) => v > tolerance).map(([k, v]) => `${k} ${v.toFixed(1)}px`);

    const cOver = over(outside(cRect));
    if (cOver.length) {
      reported.add(el);
      findings.push({ kind: 'overflow-container', element: describe(el), text, rect: rectOf(r), box: rectOf(cRect), by: cOver.join(', ') });
      continue;
    }
    if (clipper) {
      const kRect = clipper.getBoundingClientRect();
      const kOver = over(outside(kRect));
      if (kOver.length) {
        reported.add(el);
        findings.push({ kind: 'clipped', element: describe(el), text, rect: rectOf(r), box: rectOf(kRect), clipper: describe(clipper), by: kOver.join(', ') });
        continue;
      }
    }
    const isControl = el.matches('button, input, select, textarea, a[href], [role="button"], [role="combobox"], [role="searchbox"]');
    if (isControl && r.width < minControlWidth) {
      findings.push({ kind: 'collapsed', element: describe(el), text, rect: rectOf(r), by: `width ${r.width.toFixed(1)}px < ${minControlWidth}px` });
      continue;
    }
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && style.overflowX !== 'visible') {
      const entry = { element: describe(el), text, rect: rectOf(r), by: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}` };
      if (style.textOverflow === 'ellipsis') ellipsis.push(entry);
      else findings.push({ kind: 'text-cut', ...entry });
    }
  }
  return { container: rectOf(cRect), findings, ellipsis };
}

async function measureOnce(browser, { url, container, viewport, wait, storageKey, width, html, ignore }) {
  const [vw, vh] = viewport.split('x').map(Number);
  const context = await browser.newContext({ viewport: { width: vw, height: vh } });
  if (storageKey && width !== 'default') {
    await context.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch {} }, [storageKey, String(width)]);
  }
  const page = await context.newPage();
  if (html) await page.setContent(html);
  else await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
  const sel = container ?? 'body';
  await page.waitForSelector(wait ?? sel, { timeout: 30_000 });
  if (!storageKey && width !== 'default' && container) {
    await page.$eval(container, (el, w) => {
      el.style.width = `${w}px`;
      el.style.minWidth = `${w}px`;
      el.style.maxWidth = `${w}px`;
    }, Number(width));
  }
  await page.waitForTimeout(300);
  const result = await page.evaluate(measureInPage, { containerSelector: sel, tolerance: TOLERANCE, minControlWidth: MIN_CONTROL_WIDTH, ignore: ignore ?? [] });
  await context.close();
  return result;
}

const SELF_TEST_HTML = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;font:14px sans-serif} .pane{width:180px;border:1px solid #999}
  .row{display:flex;align-items:center;gap:4px;height:32px}
  .title{flex-shrink:0;white-space:nowrap} .title-ok{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  button{flex-shrink:0;width:28px;height:28px}
  .scroll{overflow:auto;height:40px} .wide{width:400px;height:20px}
</style>
<div class="pane" id="bad"><div class="row"><span class="title">見積表一覧の長い見出しです</span><button aria-label="検索">S</button><button aria-label="その他">M</button><button aria-label="畳む">F</button></div></div>
<div class="pane" id="good"><div class="row"><span class="title-ok">見積表一覧の長い見出しです</span><button aria-label="検索">S</button><button aria-label="その他">M</button><button aria-label="畳む">F</button></div><div class="scroll"><div class="wide">横に長い行</div></div></div>`;

async function selfTest(browser) {
  const base = { viewport: '1440x900', width: 'default', html: SELF_TEST_HTML };
  const bad = await measureOnce(browser, { ...base, container: '#bad' });
  const good = await measureOnce(browser, { ...base, container: '#good' });
  const ok = bad.findings.some((f) => f.kind === 'overflow-container' && f.element.includes('畳む'))
    && good.findings.length === 0 && good.ellipsis.length === 1;
  console.log(JSON.stringify({ bad: bad.findings.map((f) => `${f.kind} ${f.element}`), good: good.findings, goodEllipsis: good.ellipsis.length }, null, 2));
  console.log(ok ? 'self-test: OK' : 'self-test: NG');
  return ok;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browser = await chromium.launch();
  try {
    if (args.selfTest) process.exitCode = (await selfTest(browser)) ? 0 : 1;
    else {
      if (!args.url) throw new Error('--url が要ります');
      const runs = [];
      if (args.viewports.length) {
        for (const vw of args.viewports) {
          const viewport = `${vw}x${args.viewport.split('x')[1]}`;
          runs.push({ label: `viewport ${vw}px`, ...(await measureOnce(browser, { ...args, viewport, width: 'default' })) });
        }
      } else {
        const widths = args.widths.length ? args.widths : ['default'];
        for (const width of widths) {
          runs.push({ label: `container ${width}${width === 'default' ? '' : 'px'}`, ...(await measureOnce(browser, { ...args, width })) });
        }
      }
      let failed = 0;
      for (const run of runs) {
        if (run.error) { console.log(`[${run.label}] エラー: ${run.error}`); failed += 1; continue; }
        console.log(`[${run.label}] コンテナ ${run.container.width}px: 失敗 ${run.findings.length} 件、省略表示 ${run.ellipsis.length} 件`);
        for (const f of run.findings) console.log(`  ${f.kind}: ${f.element} 「${f.text}」 ${f.by}`);
        for (const e of run.ellipsis) console.log(`  (ellipsis) ${e.element} 「${e.text}」`);
        failed += run.findings.length;
      }
      if (args.out) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(args.out, JSON.stringify(runs, null, 2));
      }
      process.exitCode = failed ? 1 : 0;
    }
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 2; });
