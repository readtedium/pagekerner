/** Copy, cut and paste of text inside a frame: keyboard shortcuts, the menu route, paragraphs, undo. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';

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

const P = ['The quick brown fox jumps over the lazy dog.', 'Second paragraph here.', 'Third one to finish.'];
const frameId = await page.evaluate(async (P) => {
  const { Document } = await import('/src/doc/document.js');
  const a = window.app, d = Document.blank({ paper: 'A4' });
  a.setDocument(d);
  const f = d.makeFrame('text', { x: 72, y: 72, w: 400, h: 300 });
  const ps = d.data.paraStyles[0].id;
  d.story(f.storyId).blocks = P.map((t, i) => ({ id: 'b' + i, paraStyle: ps, paraOverrides: {}, runs: [{ id: 'r' + i, text: t, charStyle: null, attrs: { weight: i === 1 ? 700 : 400 } }], label: null, footnoteRefs: [] }));
  d.addFrame(d.pages[0].id, f);
  a.renderer.invalidate(); a.requestDraw();
  return f.id;
}, P);
await page.waitForTimeout(500);

const pointAt = (blockIndex, offset) => page.evaluate(([id, blockIndex, offset]) => {
  const a = window.app, found = a.doc.findFrame(id), pl = a.interaction.pageLayoutOf(found.owner);
  const r = a.renderer.caretRect(found.frame, pl, { blockIndex, offset });
  const cr = a.canvas.getBoundingClientRect();
  const s = a.renderer.worldToScreen({ x: pl.x + r.x, y: pl.y + r.y + r.height * 0.55 });
  return { x: cr.left + s.x, y: cr.top + s.y };
}, [frameId, blockIndex, offset]);
const story = () => page.evaluate((id) => window.app.doc.story(window.app.doc.findFrame(id).frame.storyId).blocks.map(b => b.runs.map(r => r.text).join('')), frameId);
const clip = () => page.evaluate(() => navigator.clipboard.readText());
const setClip = (t) => page.evaluate((t) => navigator.clipboard.writeText(t), t);
const caret = () => page.evaluate(() => ({ c: { ...window.app.caret }, a: { ...window.app.caretAnchor }, ed: window.app.editingFrameId }));
const frames = () => page.evaluate(() => window.app.doc.pages[0].frames.length);
const key = (k) => page.keyboard.press(k);
const sleep = (ms) => page.waitForTimeout(ms);

await page.evaluate(() => window.app.setTool('select'));
const orig = await story();

/* --------------------------- copy --------------------------- */
let pt = await pointAt(0, 6);
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
ok((await caret()).ed === frameId, 'frame is open with the word selected');
await setClip('untouched');
await key('Control+c');
ok(await clip() === 'quick', `Ctrl+C copies the selected text (${JSON.stringify(await clip())})`);
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'and leaves the text alone');

await sleep(500);
pt = await pointAt(0, 3);
await page.mouse.click(pt.x, pt.y);              // collapse to a caret
await setClip('keep me');
await key('Control+c');
ok(await clip() === 'keep me', 'Ctrl+C with nothing selected leaves the clipboard alone');

/* --------------------------- paste --------------------------- */
await setClip('quick');
await key('Control+v');
let t = await story();
ok(t[0] === 'The' .slice(0, 3) + 'quick' + orig[0].slice(3) && t.length === 3, `Ctrl+V pastes at the caret (${JSON.stringify(t[0].slice(0, 20))})`);
await key('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'and one undo removes it');

// Paste over a selection replaces it as one step.
await sleep(500);
pt = await pointAt(0, 6);
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
await setClip('slow');
await key('Control+v');
t = await story();
ok(t[0] === 'The slow brown fox jumps over the lazy dog.' && await frames() === 1, 'pasting over a selected word replaces it, and the frame stays');
await key('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'one undo restores the word');

/* --------------------------- cut --------------------------- */
await sleep(500);
pt = await pointAt(0, 6);
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
await key('Control+x');
t = await story();
ok(await clip() === 'quick' && t[0] === 'The  brown fox jumps over the lazy dog.' && await frames() === 1, `Ctrl+X puts the text on the clipboard and removes it (${JSON.stringify(t[0].slice(0, 16))})`);
await key('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'cut is one undo step');

/* ------------------- across paragraphs ------------------- */
await sleep(500);
pt = await pointAt(0, 30);
await page.mouse.click(pt.x, pt.y);
await key('Control+Home');
await key('Shift+ArrowDown'); await key('Shift+ArrowDown');           // a couple of lines down: into later paragraphs
const sel = await page.evaluate(() => window.app.selectedText());
ok(sel.includes('\n') && sel.startsWith('The quick'), `a selection over several paragraphs reads back with newlines (${sel.split('\n').length} paragraphs)`);
await key('Control+c');
ok(await clip() === sel, 'and copies the same text');
// Paste it at the very end: new paragraphs appear, in the style of the one pasted into.
await key('Control+End');
const n0 = (await story()).length;
await key('Control+v');
t = await story();
const nl = sel.split('\n').length - 1;
ok(t.length === n0 + nl, `pasting it adds ${nl} paragraph(s), not stray line-break characters (${n0} → ${t.length})`);
ok(t.every(x => !x.includes('\n')), 'no raw newline characters inside any paragraph');
ok(t[n0 - 1].startsWith('Third one to finish.The quick'), 'the first line joins the paragraph at the caret');
const styles = await page.evaluate((id) => window.app.doc.story(window.app.doc.findFrame(id).frame.storyId).blocks.map(b => b.paraStyle), frameId);
ok(styles.every(s => s === styles[0]), 'new paragraphs take the paragraph style of the one pasted into');
const cc = await caret();
ok(cc.c.blockIndex === t.length - 1 && cc.c.offset === (sel.split('\n').pop()).length, 'the caret ends after the pasted text');
await key('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'a multi-paragraph paste is one undo step');

// Foreign text: CRLF, blank lines, trailing newline.
await key('Control+Home');
await setClip('A\r\nB\n\nC\n');
await key('Control+v');
t = await story();
ok(JSON.stringify(t.slice(0, 5)) === JSON.stringify(['A', 'B', '', 'C', 'The quick brown fox jumps over the lazy dog.']), `CRLF and blank lines become paragraphs (${JSON.stringify(t.slice(0, 5))})`);
await key('Control+z');

// A selection spanning paragraphs is replaced by a single-line paste.
await key('Control+Home');
await key('Shift+ArrowDown'); await key('Shift+ArrowDown');
await setClip('REPLACED');
await key('Control+v');
t = await story();
ok(t.length < 3 && t.some(x => x.includes('REPLACED')) && await frames() === 1, 'a paste over a multi-paragraph selection collapses it');
await key('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(orig), 'and undoes in one step');

/* --------------------------- menu route --------------------------- */
await key('Control+Home');
await key('Shift+End');
const firstLine = await page.evaluate(() => window.app.selectedText());
await page.evaluate(() => window.app.copy());
await sleep(300);
ok(await clip() === firstLine && firstLine.length > 5, `Edit ▸ Copy while editing copies the selected text (${firstLine.length} chars)`);
await page.evaluate(() => window.app.cut());
await sleep(300);
t = await story();
ok(t[0] === orig[0].slice(firstLine.length) && await frames() === 1, 'Edit ▸ Cut removes it');
await key('Control+End');
await page.evaluate(() => window.app.paste());
await sleep(400);
t = await story();
ok(t[t.length - 1].endsWith(firstLine), 'Edit ▸ Paste inserts it at the caret');
const menu = await page.evaluate(() => window.app.editMenu?.().find(m => m.label === 'Paste')?.disabled ?? 'n/a');
ok(menu === false || menu === 'n/a', 'the Paste menu item is enabled while editing text');

/* ----------------- object copy and paste are unchanged ----------------- */
await key('Escape');
await page.evaluate(() => { window.app.exitTextEdit(); });
await page.evaluate((id) => window.app.setSelection([id]), frameId);
await page.evaluate(() => window.app.copy());
await page.evaluate(() => window.app.paste());
ok(await frames() === 2, 'with a frame selected (not editing), copy and paste still duplicate the frame');

ok(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
