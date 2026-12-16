/** Copy as Typst: a standalone document for selected frames, markup for selected text. */
import { writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { chromium, EXE, APP_URL } from './browser-env.mjs';
import { ROOT, TYPST, work } from './env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };
const dir = work('copy-typst-' + process.pid);
const clip = () => page.evaluate(() => navigator.clipboard.readText());
const compile = (src, name) => {
  if (!TYPST) return null;
  writeFileSync(`${dir}/${name}.typ`, src);
  try { execFileSync(TYPST, ['compile', '--ignore-system-fonts', '--font-path', ROOT + 'vendor/fonts', `${dir}/${name}.typ`, `${dir}/${name}.pdf`], { stdio: ['ignore', 'pipe', 'pipe'] }); return ''; }
  catch (e) { return String(e.stderr).slice(0, 300); }
};

/* ------------------------------ menu / shortcut ------------------------------ */
const items = await page.evaluate(() => window.app.editMenu().filter(m => m.label === 'Copy as Typst').map(m => ({ shortcut: m.shortcut, disabled: m.disabled })));
ok(items.length === 1 && items[0].disabled === true, 'Edit ▸ Copy as Typst exists, and is disabled with nothing selected');
ok(await page.evaluate(() => window.app.copyAsTypst()) == null, 'with nothing selected the command copies nothing');

/* ------------------------------ frames ------------------------------ */
// The sample document: pick two text frames and a shape from different places.
const ids = await page.evaluate(() => {
  const d = window.app.doc, p = d.pages[0];
  const text = p.frames.filter(f => f.type === 'text').slice(0, 2).map(f => f.id);
  const shape = p.frames.find(f => f.type === 'rect' || f.type === 'ellipse')?.id;
  return { text, shape, total: p.frames.length, pageCount: d.pages.length };
});
ok(ids.text.length === 2, 'sample has text frames to copy');
await page.evaluate((ids) => window.app.setSelection(ids), ids.text);
const menu2 = await page.evaluate(() => window.app.editMenu().find(m => m.label === 'Copy as Typst').disabled);
ok(menu2 === false, 'the menu item is enabled once frames are selected');
const r = await page.evaluate(() => { const r = window.app.copyAsTypst(); return { kind: r.kind, frames: r.frames, pages: r.pages }; });
await page.waitForTimeout(300);
const src = await clip();
ok(r.kind === 'frames' && r.frames === 2 && r.pages === 1, `two frames copy as one page (${JSON.stringify(r)})`);
ok(/#set page\(/.test(src) && /#let ps-/.test(src) && /#place\(/.test(src), 'the clipboard holds a Typst document with page setup, style functions and placed frames');
const texts = await page.evaluate((ids) => ids.map(id => { const f = window.app.doc.findFrame(id).frame; return window.app.doc.story(f.storyId).blocks[0].runs[0].text.slice(0, 20); }), ids.text);
ok(texts.every(t => src.includes(t.replace(/[#*_$@\\]/g, '\\$&'))), `it contains the selected frames' text (${JSON.stringify(texts)})`);
const other = await page.evaluate((ids) => { const p = window.app.doc.pages[0]; const f = p.frames.find(f => f.type === 'text' && !ids.includes(f.id)); return f ? window.app.doc.story(f.storyId).blocks[0].runs[0].text.slice(0, 24) : null; }, ids.text);
ok(!other || !src.includes(other), `and nothing from the frames that were not selected${other ? ` (${JSON.stringify(other)})` : ''}`);
ok(!/pk: master-links/.test(src), 'without the editor-only master-links marker');
const err = compile(src, 'frames');
ok(err === null || err === '', err === null ? 'compile skipped (no Typst CLI)' : `it compiles with the real Typst${err ? ': ' + err : ''}`);

// Frames on two pages become two pages.
const two = await page.evaluate(() => {
  const d = window.app.doc;
  if (d.pages.length < 2) return null;
  const pick = (p) => p.frames.find(f => f.type === 'text')?.id;
  return [pick(d.pages[0]), pick(d.pages[1])];
});
if (two && two[0] && two[1]) {
  await page.evaluate((ids) => window.app.setSelection(ids), two);
  const r2 = await page.evaluate(() => { const r = window.app.copyAsTypst(); return { pages: r.pages, frames: r.frames }; });
  ok(r2.pages === 2, `frames from two pages copy as two pages (${JSON.stringify(r2)})`);
  const e2 = compile(await (async () => { await page.waitForTimeout(200); return clip(); })(), 'twopages');
  ok(e2 === null || e2 === '', 'and that compiles too');
} else ok(true, 'sample has one page (multi-page copy skipped)');
// The document itself is untouched by copying.
const after = await page.evaluate(() => ({ pages: window.app.doc.pages.length, frames: window.app.doc.pages[0].frames.length }));
ok(after.pages === ids.pageCount && after.frames === ids.total, 'copying leaves the document exactly as it was');

/* ------------------------------ text ------------------------------ */
const frameId = await page.evaluate(async () => {
  const { Document } = await import('/src/doc/document.js');
  const a = window.app, d = Document.blank({ paper: 'A4' });
  a.setDocument(d);
  const f = d.makeFrame('text', { x: 72, y: 72, w: 400, h: 200 });
  const ps = d.data.paraStyles[0].id;
  const run = (id, text, attrs = {}) => ({ id, text, charStyle: null, attrs });
  d.story(f.storyId).blocks = [
    { id: 'b0', paraStyle: ps, paraOverrides: {}, runs: [run('r0', 'Plain and '), run('r1', 'bold', { weight: 700 }), run('r2', ' then plain, with #hash and *star*.')], label: null, footnoteRefs: [] },
    { id: 'b1', paraStyle: ps, paraOverrides: {}, runs: [run('r3', 'Second paragraph.')], label: null, footnoteRefs: [] },
  ];
  d.addFrame(d.pages[0].id, f);
  a.renderer.invalidate(); a.requestDraw();
  a.enterTextEdit(f.id);
  return f.id;
});
const setSel = (a, c) => page.evaluate(([a, c]) => { window.app.caretAnchor = a; window.app.caret = c; }, [a, c]);

await setSel({ blockIndex: 0, offset: 0 }, { blockIndex: 0, offset: 'Plain and bold'.length });
const t1 = await page.evaluate(() => { const r = window.app.copyAsTypst(); return { kind: r.kind, source: r.source }; });
await page.waitForTimeout(200);
ok(t1.kind === 'text' && await clip() === t1.source, 'with text selected, the clipboard gets the selected text as markup');
ok(/Plain and /.test(t1.source) && /weight: 700/.test(t1.source) && !/ then plain/.test(t1.source), `it keeps the bold run's formatting and stops at the selection (${JSON.stringify(t1.source)})`);

await setSel({ blockIndex: 0, offset: 'Plain and bold then plain, with '.length }, { blockIndex: 0, offset: 'Plain and bold then plain, with #hash and *star*'.length });
const t2 = await page.evaluate(() => window.app.copyAsTypst().source);
ok(t2.includes('\\#hash') && t2.includes('\\*star\\*'), `markup characters are escaped so they stay literal (${JSON.stringify(t2)})`);

await setSel({ blockIndex: 0, offset: 'Plain and bold then plain, with #hash and *star*.'.length - 5 }, { blockIndex: 1, offset: 6 });
const t3 = await page.evaluate(() => { const r = window.app.copyAsTypst(); return { source: r.source, n: r.paragraphs }; });
ok(t3.n === 2 && t3.source.includes('\n\n') && t3.source.includes('Second'), 'a selection across paragraphs keeps the paragraph break');
const e3 = compile(`#set page(width: 300pt, height: auto, margin: 10pt)\n#set text(font: "Libertinus Serif")\n${t1.source}\n\n${t3.source}\n`, 'textmarkup');
ok(e3 === null || e3 === '', `the markup compiles when dropped into a document${e3 ? ': ' + e3 : ''}`);

// Keyboard shortcut from inside the editor.
await setSel({ blockIndex: 1, offset: 0 }, { blockIndex: 1, offset: 6 });
await page.evaluate(() => navigator.clipboard.writeText('before'));
await page.keyboard.press('Control+Alt+c');
await page.waitForTimeout(250);
ok(await clip() === 'Second', `Ctrl+Alt+C copies the selection as Typst from inside the editor (${JSON.stringify(await clip())})`);
// And ordinary copy is still plain text.
await page.evaluate(() => navigator.clipboard.writeText('before'));
await setSel({ blockIndex: 0, offset: 'Plain and '.length }, { blockIndex: 0, offset: 'Plain and bold'.length });
await page.keyboard.press('Control+c');
ok(await clip() === 'bold', 'ordinary Ctrl+C still copies plain text');

// Editing with nothing selected falls back to the selected frame.
await setSel({ blockIndex: 0, offset: 3 }, { blockIndex: 0, offset: 3 });
const t4 = await page.evaluate(() => window.app.copyAsTypst()?.kind);
ok(t4 === 'frames', 'inside text with no selection, the command copies the selected frame instead');

ok(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
