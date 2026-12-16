/** Clicking into text: the pointer over edited text, and the Text tool entering existing frames. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

// A text frame we can click: topmost at its own top-left corner, with real text, on the first page.
const target = await page.evaluate(() => {
  const a = window.app, d = a.doc;
  const layout = a.renderer.spreadLayout();
  for (const pl of layout.pages) {
    for (const f of d.framesOn(pl.page, { includeHidden: false })) {
      if (f.type !== 'text' || f.props.rotation || f.props.locked || f.w < 120 || f.h < 40) continue;
      const text = d.story(f.storyId).blocks.map(b => b.runs.map(r => r.text).join('')).join('\n');
      if (text.length < 30) continue;
      const pts = [{ x: pl.x + f.x + 14, y: pl.y + f.y + 10 }, { x: pl.x + f.x + 60, y: pl.y + f.y + 10 }];
      if (pts.every(p => a.interaction.hitTest(p)?.frame.id === f.id)) return { id: f.id, pts, len: text.length, textFrames: d.pages.reduce((n, p) => n + p.frames.length, 0) };
    }
  }
  return null;
});
ok(!!target, 'found a clickable text frame in the sample');
const at = async (w) => page.evaluate((w) => {
  const a = window.app, r = a.canvas.getBoundingClientRect(), s = a.renderer.worldToScreen(w);
  return { x: r.left + s.x, y: r.top + s.y };
}, w);
const state = () => page.evaluate(() => ({
  editing: window.app.editingFrameId, sel: window.app.selection.slice(), tool: window.app.tool,
  cursor: window.app.canvas.style.cursor, caret: window.app.caret && { ...window.app.caret }, anchor: window.app.caretAnchor && { ...window.app.caretAnchor },
  frames: window.app.doc.pages.reduce((n, p) => n + p.frames.length, 0),
}));
const textOf = (id) => page.evaluate((id) => window.app.doc.story(window.app.doc.findFrame(id).frame.storyId).blocks.map(b => b.runs.map(r => r.text).join('')).join('\n'), id);

const p1 = await at(target.pts[0]), p2 = await at(target.pts[1]);
const base = await textOf(target.id);

// Selection tool, not editing: a frame can be dragged, so it keeps the move cursor.
await page.evaluate(() => window.app.setTool('select'));
await page.mouse.move(p1.x, p1.y);
ok((await state()).cursor === 'move', 'Selection tool over an unopened frame shows the move cursor');

// Open the frame with a double-click; now the pointer over it is the text cursor.
await page.mouse.dblclick(p1.x, p1.y);
let st = await state();
ok(st.editing === target.id, 'double-click opens the frame for editing');
await page.mouse.move(p2.x, p2.y);
ok((await state()).cursor === 'text', `over the frame being edited the pointer is the text cursor (${(await state()).cursor})`);
const off = await at({ x: -40, y: -30 });   // the pasteboard above-left of the first page
await page.mouse.move(off.x, off.y);
ok((await state()).cursor !== 'text', `and goes back to normal away from it (${(await state()).cursor})`);

// Leave editing, switch to the Text tool, click into the same text.
await page.keyboard.press('Escape');
await page.evaluate(() => { window.app.exitTextEdit(); window.app.setSelection([]); window.app.setTool('text'); });
ok((await state()).editing === null && (await state()).tool === 'text', 'Text tool active with nothing being edited');
await page.mouse.move(p2.x, p2.y);
ok((await state()).cursor === 'text', 'Text tool shows the text cursor');
await page.mouse.click(p2.x, p2.y);
st = await state();
ok(st.editing === target.id && st.sel.length === 1 && st.sel[0] === target.id, 'Text tool: clicking existing text opens that frame for editing');
ok(st.frames === target.textFrames, `and does not create a new frame (${st.frames} frames, was ${target.textFrames})`);
ok(st.caret && st.caret.offset > 0, `the caret lands where it was clicked (offset ${st.caret?.offset})`);

// Typing goes in at the caret.
const caretAt = st.caret;
await page.keyboard.type('Z');
const typed = await textOf(target.id);
ok(typed.length === base.length + 1 && typed.includes('Z'), 'typing inserts text into the existing frame');
ok(typed[caretAt.offset] === 'Z' || typed.split('\n')[caretAt.blockIndex]?.[caretAt.offset] === 'Z', 'at the clicked position, not at the start');
await page.keyboard.press('Control+z');
ok((await textOf(target.id)) === base, 'and undo takes it back');

// Clicking again inside the open frame moves the caret; dragging selects.
await page.mouse.click(p1.x, p1.y);
const c1 = (await state()).caret;
await page.mouse.move(p1.x, p1.y);
await page.mouse.down();
await page.mouse.move((p1.x + p2.x) / 2, p1.y, { steps: 4 });
await page.mouse.move(p2.x + 40, p2.y, { steps: 4 });
await page.mouse.up();
st = await state();
ok(st.editing === target.id && (st.caret.offset !== st.anchor.offset || st.caret.blockIndex !== st.anchor.blockIndex), 'dragging inside the open frame selects text');
ok(st.caret.offset > c1.offset - 1, 'the selection runs in the direction dragged');

// Empty space with the Text tool still draws a new frame; a plain click there does nothing.
const empty = await page.evaluate(() => {
  const a = window.app, layout = a.renderer.spreadLayout(), pl = layout.pages[0];
  for (let y = 40; y < pl.h - 40; y += 6) for (let x = 40; x < pl.w - 40; x += 6) {
    const w = { x: pl.x + x, y: pl.y + y }, w2 = { x: w.x + 90, y: w.y + 40 };
    if (!a.interaction.hitTest(w) && !a.interaction.hitTest(w2) && !a.interaction.hitTest({ x: w.x + 45, y: w.y + 20 })) return { w, w2 };
  }
  return null;
});
ok(!!empty, 'found empty page space');
if (empty) {
  const e1 = await at(empty.w), e2 = await at(empty.w2);
  const before = (await state()).frames;
  await page.mouse.click(e1.x, e1.y);
  ok((await state()).frames === before, 'a plain click in empty space creates nothing');
  await page.mouse.move(e1.x, e1.y); await page.mouse.down(); await page.mouse.move(e2.x, e2.y, { steps: 5 }); await page.mouse.up();
  ok((await state()).frames === before + 1, 'dragging in empty space still draws a new text frame');
}

ok(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
