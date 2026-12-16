/** Right-click menus: clipboard commands on frames, on text being edited, and on empty canvas. */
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

const ids = await page.evaluate(async () => {
  const { Document } = await import('/src/doc/document.js');
  const a = window.app, d = Document.blank({ paper: 'A4' });
  a.setDocument(d);
  const t = d.makeFrame('text', { x: 72, y: 72, w: 320, h: 120 });
  const ps = d.data.paraStyles[0].id;
  d.story(t.storyId).blocks = ['The quick brown fox jumps over the lazy dog.', 'Second paragraph here.'].map((x, i) => ({ id: 'b' + i, paraStyle: ps, paraOverrides: {}, runs: [{ id: 'r' + i, text: x, charStyle: null, attrs: {} }], label: null, footnoteRefs: [] }));
  d.addFrame(d.pages[0].id, t);
  const r = d.makeFrame('rect', { x: 72, y: 300, w: 120, h: 80 });
  d.addFrame(d.pages[0].id, r);
  a.renderer.invalidate(); a.requestDraw();
  return { text: t.id, rect: r.id };
});
await page.waitForTimeout(500);

const toScreen = (w) => page.evaluate((w) => { const a = window.app, cr = a.canvas.getBoundingClientRect(), s = a.renderer.worldToScreen(w); return { x: cr.left + s.x, y: cr.top + s.y }; }, w);
const pageXY = (x, y) => page.evaluate(([x, y]) => { const pl = window.app.renderer.spreadLayout().pages[0]; return { x: pl.x + x, y: pl.y + y }; }, [x, y]);
const labels = () => page.evaluate(() => [...document.querySelectorAll('.dropdown .mi')].map(m => ({ label: m.querySelector('span').textContent, disabled: m.classList.contains('disabled') })));
const clickItem = async (label) => {
  const box = await page.evaluate((label) => {
    const m = [...document.querySelectorAll('.dropdown .mi')].find(m => m.querySelector('span').textContent === label);
    if (!m) return null; const r = m.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!box) throw new Error('no menu item ' + label);
  await page.mouse.click(box.x, box.y);
};
const menuOpen = () => page.evaluate(() => !!document.querySelector('.dropdown'));
const frames = () => page.evaluate(() => window.app.doc.pages[0].frames.length);
const clip = () => page.evaluate(() => navigator.clipboard.readText());
const story = () => page.evaluate((id) => window.app.doc.story(window.app.doc.findFrame(id).frame.storyId).blocks.map(b => b.runs.map(r => r.text).join('')), ids.text);
const pointAt = (blockIndex, offset) => page.evaluate(([id, blockIndex, offset]) => {
  const a = window.app, found = a.doc.findFrame(id), pl = a.interaction.pageLayoutOf(found.owner);
  const r = a.renderer.caretRect(found.frame, pl, { blockIndex, offset });
  const cr = a.canvas.getBoundingClientRect();
  const s = a.renderer.worldToScreen({ x: pl.x + r.x, y: pl.y + r.y + r.height * 0.55 });
  return { x: cr.left + s.x, y: cr.top + s.y };
}, [ids.text, blockIndex, offset]);

/* ------------------------- on an object ------------------------- */
await page.evaluate(() => window.app.setTool('select'));
let p = await toScreen(await pageXY(100, 330));
await page.mouse.click(p.x, p.y, { button: 'right' });
let L = await labels();
const names = L.map(x => x.label);
ok(JSON.stringify(names.slice(0, 6)) === JSON.stringify(['Cut', 'Copy', 'Paste', 'Copy as Typst', 'Duplicate', 'Delete']), `right-click on a frame opens with the clipboard commands first (${names.slice(0, 7).join(', ')})`);
ok(names.includes('Group') && names.includes('Bring to Front'), 'followed by the usual object commands');
ok(await page.evaluate((id) => window.app.selection.length === 1 && window.app.selection[0] === id, ids.rect), 'and the frame under the pointer is selected');
ok(L.find(x => x.label === 'Paste').disabled === true && L.find(x => x.label === 'Cut').disabled === false, 'Paste is greyed out until something has been copied');
await clickItem('Copy');
ok(!(await menuOpen()) && await page.evaluate(() => window.app.clipboard?.length) === 1, 'Copy copies the frame and closes the menu');

/* ------------------------- on empty canvas: paste at the pointer ------------------------- */
const target = await pageXY(300, 450);
p = await toScreen(target);
await page.mouse.click(p.x, p.y, { button: 'right' });
L = await labels();
ok(L[0].label === 'Paste' && L[0].disabled === false && L.some(x => x.label === 'Select All'), `right-click on empty space offers Paste, now enabled (${L.map(x => x.label).join(', ')})`);
const before = await frames();
await clickItem('Paste');
const placed = await page.evaluate(() => { const f = window.app.doc.pages[0].frames; const n = f[f.length - 1]; return { x: n.x, y: n.y, type: n.type, sel: window.app.selection.length }; });
ok(await frames() === before + 1 && placed.type === 'rect', 'Paste adds the copied frame');
ok(Math.abs(placed.x - 300) < 1 && Math.abs(placed.y - 450) < 1, `and puts it at the pointer (${placed.x.toFixed(1)}, ${placed.y.toFixed(1)}, wanted 300, 450)`);
ok(placed.sel === 1, 'with the new frame selected');

// A different spot lands somewhere else: it follows the pointer, not a fixed offset.
p = await toScreen(await pageXY(80, 600));
await page.mouse.click(p.x, p.y, { button: 'right' });
await clickItem('Paste');
const placed2 = await page.evaluate(() => { const f = window.app.doc.pages[0].frames; const n = f[f.length - 1]; return { x: n.x, y: n.y }; });
ok(Math.abs(placed2.x - 80) < 1 && Math.abs(placed2.y - 600) < 1, `pasting again at another spot follows the pointer (${placed2.x.toFixed(1)}, ${placed2.y.toFixed(1)})`);
await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
ok(await frames() === before, 'each paste is one undo step');

/* ------------------------- delete and duplicate from the menu ------------------------- */
p = await toScreen(await pageXY(100, 330));
await page.mouse.click(p.x, p.y, { button: 'right' });
await clickItem('Duplicate');
ok(await frames() === before + 1, 'Duplicate from the menu duplicates the frame');
p = await toScreen(await pageXY(100, 330));
await page.mouse.click(p.x, p.y, { button: 'right' });
await clickItem('Delete');
ok(await frames() < before + 1, 'Delete from the menu removes the frame under the pointer');
await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');

/* ------------------------- inside text being edited ------------------------- */
let w = await pointAt(0, 6);
await page.mouse.click(w.x, w.y, { clickCount: 2 });
const sel0 = await page.evaluate(() => ({ s: window.app.selectedText(), c: { ...window.app.caret }, a: { ...window.app.caretAnchor }, ed: window.app.editingFrameId }));
ok(sel0.ed === ids.text && sel0.s === 'quick', 'a word is selected inside the open frame');
await page.mouse.click(w.x, w.y, { button: 'right' });
L = await labels();
ok(JSON.stringify(L.map(x => x.label)) === JSON.stringify(['Cut', 'Copy', 'Paste', 'Copy as Typst', 'Select All']), `right-click in the text shows the text menu (${L.map(x => x.label).join(', ')})`);
ok(!L.find(x => x.label === 'Cut').disabled && !L.find(x => x.label === 'Copy').disabled, 'Cut and Copy are enabled with a selection');
const sel1 = await page.evaluate(() => ({ s: window.app.selectedText(), ed: window.app.editingFrameId }));
ok(sel1.s === 'quick' && sel1.ed === ids.text, 'opening the menu leaves the selection and the open frame alone');
await clickItem('Copy');
await page.waitForTimeout(250);
ok(await clip() === 'quick', 'Copy puts the selected text on the clipboard');
await page.keyboard.type('Q');
ok((await story())[0].includes('Q') && !(await story())[0].includes('quick'), 'and typing still works straight after, replacing the selection (focus returned to the text)');
await page.keyboard.press('Control+z');

await page.mouse.click(w.x, w.y, { clickCount: 2 });
await page.mouse.click(w.x, w.y, { button: 'right' });
await clickItem('Cut');
await page.waitForTimeout(250);
ok(await clip() === 'quick' && (await story())[0] === 'The  brown fox jumps over the lazy dog.', 'Cut removes the selection and puts it on the clipboard');
await page.keyboard.type('X');
ok((await story())[0].startsWith('The X'), 'with the caret ready to keep typing');
await page.keyboard.press('Backspace');
await page.mouse.click(w.x, w.y, { button: 'right' });
await clickItem('Paste');
await page.waitForTimeout(300);
ok((await story())[0].includes('quick') && await frames() === before, 'Paste puts the clipboard text back at the caret');

// Nothing selected: Cut and Copy are greyed out.
await page.mouse.click(w.x + 2, w.y);
await page.mouse.click(w.x + 2, w.y, { button: 'right' });
L = await labels();
ok(L.find(x => x.label === 'Cut').disabled && L.find(x => x.label === 'Copy').disabled && L.find(x => x.label === 'Copy as Typst').disabled, 'with no selection Cut, Copy and Copy as Typst are greyed out');
ok(!L.find(x => x.label === 'Paste').disabled, 'but Paste is available');
await clickItem('Select All');
ok(await page.evaluate(() => window.app.selectedText()) === (await story()).join('\n'), 'Select All selects the whole story');
await page.keyboard.press('Escape');

/* ------------------------- clicking away while editing ------------------------- */
await page.evaluate(() => { window.app.setSelection([]); });
w = await pointAt(0, 6);
await page.mouse.click(w.x, w.y, { clickCount: 2 });
ok(await page.evaluate(() => !!window.app.editingFrameId), 'editing again');
p = await toScreen(await pageXY(400, 600));
await page.mouse.click(p.x, p.y, { button: 'right' });
ok(await page.evaluate(() => !window.app.editingFrameId), 'right-clicking elsewhere leaves text editing');
L = await labels();
ok(L[0].label === 'Paste' || L[0].label === 'Cut', 'and shows the canvas or object menu, not the text one');
await page.keyboard.press('Escape');

ok(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
