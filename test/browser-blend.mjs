/** Blend modes in the live app: panel control, canvas preview, code view round trip, and the PDF export. */
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';
const URL = APP_URL;
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text().slice(0, 160)); });
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

// Two overlapping rectangles on an empty spot of page 2 (page 1 is busy): cyan below, magenta above.
const ids = await page.evaluate(() => {
  const a = window.app, d = a.doc, pg = d.pages[1];
  const col = (c, m, y, k) => ({ space: 'cmyk', c, m, y, k });
  const cyan = d.makeFrame('rect', { x: 60, y: 300, w: 200, h: 140 }, { layer: a.activeLayer });
  const mag = d.makeFrame('rect', { x: 160, y: 360, w: 200, h: 140 }, { layer: a.activeLayer });
  cyan.props.fill = col(100, 0, 0, 0); cyan.props.stroke = { space: 'none' };
  mag.props.fill = col(0, 100, 0, 0); mag.props.stroke = { space: 'none' };
  d.transaction('blend test', () => { d.addFrame(pg.id, cyan); d.addFrame(pg.id, mag); });
  a.view.spreadIndex = d.spreadOfPage(pg.id); a.fitSpread();
  a.setSelection([mag.id]);
  return { cyan: cyan.id, mag: mag.id };
});
await page.waitForTimeout(500);

const sample = (frameId, u, v) => page.evaluate(({ frameId, u, v }) => {
  const a = window.app; a.renderer.draw({});
  const pg = a.doc.pages[1]; const f = pg.frames.find(x => x.id === frameId) || pg.frames[pg.frames.length - 1];
  const pl = a.renderer.spreadLayout().pages.find(p => p.page.id === pg.id);
  const s = a.renderer.worldToScreen({ x: pl.x + f.x + f.w * u, y: pl.y + f.y + f.h * v });
  const d = a.renderer.dpr;
  const px = a.renderer.ctx.getImageData(Math.round(s.x * d), Math.round(s.y * d), 1, 1).data;
  return [px[0], px[1], px[2]];
}, { frameId, u, v });
// The overlap sits at the magenta frame's top-left corner region.
const overlap = () => sample(ids.mag, 0.2, 0.2);

const normalOverlap = await overlap();
ok(normalOverlap[0] > 150 && normalOverlap[1] < 80, `normal: overlap shows magenta on top ${normalOverlap}`);

// 1. The Blend control is in the Properties panel and drives the frame.
const sel = await page.$('option[value="multiply"]');
ok(!!sel, 'Properties panel offers a Blend select with Multiply');
await page.evaluate(() => { const o = document.querySelector('option[value="multiply"]'); const s = o.parentElement; s.value = 'multiply'; s.dispatchEvent(new Event('change', { bubbles: true })); });
await page.waitForTimeout(300);
const bm = await page.evaluate((id) => window.app.doc.pages[1].frames.find(f => f.id === id).props.blendMode, ids.mag);
ok(bm === 'multiply', 'choosing Multiply sets props.blendMode');

// 2. Canvas preview blends.
const mult = await overlap();
ok(mult[0] < 90 && mult[2] > 70 && mult[1] < 90, `multiply preview: overlap is deep blue ${mult}`);
const magOnly = await sample(ids.mag, 0.9, 0.9);
ok(magOnly[0] > 150 && magOnly[1] < 80, `multiply preview: magenta-only region unchanged ${magOnly}`);
await page.screenshot({ path: SHOTS + '/blend.png' });

// 3. Code view keeps it: marker in the source, survives a live edit.
await page.evaluate(() => window.app.toggleSrcEditor('code'));
await page.waitForTimeout(700);
const src = await page.evaluate(() => document.querySelector('.src-ta').value);
ok(/\/\/ pk: blend=multiply opacity=100/.test(src), 'source view shows the "// pk: blend=multiply" marker');
ok(!/cmyk\(0\.\d{3,}%/.test(src), 'no sentinel colours leak into the visible source');
const snap = () => page.evaluate(() => ({ n: window.app.doc.pages[1].frames.length, master: window.app.doc.data.masters.reduce((t, m) => t + m.frames.length, 0) }));
const n0 = (await snap()).n, m0 = (await snap()).master;
await page.evaluate(() => { const ta = document.querySelector('.src-ta'); ta.value += '\n'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(1200);
const after = await page.evaluate(() => ({ master: window.app.doc.data.masters.reduce((t, m) => t + m.frames.length, 0), n: window.app.doc.pages[1].frames.length, modes: window.app.doc.pages[1].frames.map(f => f.props.blendMode).filter(m => m && m !== 'normal') }));
ok(after.n === n0 && after.master === m0 && after.modes.join() === 'multiply', `the first live code edit keeps the blend mode (${after.modes}), frame count (${n0}->${after.n}) and master items (${m0}->${after.master})`);
await page.evaluate(() => window.app.toggleSrcEditor('code'));   // close

// 4. The real export: compile in the browser (Typst wasm) and check the PDF was patched.
const pdf = await page.evaluate(async () => {
  const a = window.app;
  const { Engine } = await import('/src/export/engine.js');
  if (Engine.state !== 'ready') await Engine.boot();
  const r = await a.compilePdf({ cmyk: false });
  const txt = new TextDecoder('latin1').decode(r.pdf);
  return { size: r.pdf.length, hasBM: /\/BM\/Multiply/.test(txt), startxrefs: (txt.match(/startxref/g) || []).length, notes: r.notes, head: txt.slice(0, 8), warn: r.warnings.filter(w => /blend/.test(w)).length };
});
ok(pdf.head.startsWith('%PDF'), `compilePdf returns a PDF (${pdf.size} bytes)`);
ok(pdf.hasBM, 'PDF carries /BM /Multiply');
ok(pdf.startxrefs === 2, 'PDF was patched as an incremental update (2 xref sections)');
ok(pdf.notes.length === 0, 'no patch notes/failures' + (pdf.notes.length ? ': ' + pdf.notes.join(' | ') : ''));
ok(pdf.warn >= 1, 'export report mentions the blend workaround');

// 5. Without any blend the PDF is left exactly as compiled.
await page.evaluate((id) => { const f = window.app.doc.pages[1].frames.find(x => x.props.blendMode === 'multiply'); window.app.doc.transaction('off', () => { f.props.blendMode = 'normal'; }); }, ids.mag);
const plain = await page.evaluate(async () => { const r = await window.app.compilePdf({ cmyk: false }); const t = new TextDecoder('latin1').decode(r.pdf); return { bm: /\/BM\//.test(t), xrefs: (t.match(/startxref/g) || []).length }; });
ok(!plain.bm && plain.xrefs === 1, 'a document without blends compiles to an untouched PDF');

const fatal = errors.filter(e => !/Paint failed/.test(e));
ok(fatal.length === 0, 'no page errors' + (fatal.length ? ': ' + fatal.slice(0, 3).join(' | ') : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
