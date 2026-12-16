/** Enter, Shift+Enter and Backspace in a text frame: paragraphs split and join, blank lines work, and both survive the code view. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';

const b = await chromium.launch({ executablePath: EXE, headless: true });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(APP_URL);
await p.waitForFunction(() => window.app?.doc && !document.getElementById('boot'));
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); cond ? pass++ : fail++; };

// a fresh frame holding one Heading 1 paragraph
await p.evaluate(async () => {
  await app.fontsReady();
  const d = app.doc, head = d.data.paraStyles.find(s => s.name === 'Heading 1');
  window.head = head.id;
  d.transaction('setup', () => {
    const f = d.makeFrame('text', { x: 100, y: 120, w: 360, h: 420 }, { layer: app.activeLayer, props: {} });
    d.pages[0].frames.push(f);
    if (!d.story(f.storyId)) throw new Error('no story');
    const bl = d.story(f.storyId).blocks[0];
    bl.paraStyle = head.id; bl.runs = [{ id: 'r1', text: 'Alpha Beta', charStyle: null, attrs: {} }];
    window.fid = f.id;
  });
  app.renderer.invalidate(); app.requestDraw();
  app.enterTextEdit(window.fid);
  app.caret = { blockIndex: 0, offset: 5 }; app.caretAnchor = { ...app.caret };
});
const state = () => p.evaluate(() => {
  const s = app.doc.story(app.doc.findFrame(window.fid).frame.storyId);
  return {
    blocks: s.blocks.map(bl => ({ style: app.doc.paraStyle(bl.paraStyle)?.name, text: bl.runs.map(r => r.text).join(''), runs: bl.runs.map(r => [r.text, r.attrs]) })),
    caret: app.caret && { ...app.caret },
  };
});
const rect = () => p.evaluate(() => {
  const f = app.doc.findFrame(window.fid).frame;
  const r = app.renderer.caretRect(f, app.editingPageLayout, app.caret);
  return r && { x: r.x, y: r.y };
});
const press = async k => { await p.keyboard.press(k); await p.waitForTimeout(60); };

await press('Enter'); let s = await state();
ok(s.blocks.length === 2 && s.blocks[0].text === 'Alpha' && s.blocks[1].text === ' Beta', 'Enter in the middle splits the paragraph', JSON.stringify(s.blocks.map(x => x.text)));
ok(s.blocks[1].style === 'Heading 1' && s.caret.blockIndex === 1 && s.caret.offset === 0, 'both halves keep the style; caret starts the second');
await press('Backspace'); s = await state();
ok(s.blocks.length === 1 && s.blocks[0].text === 'Alpha Beta' && s.caret.offset === 5, 'Backspace joins them again', JSON.stringify(s));

await press('End'); await press('Enter'); s = await state();
ok(s.blocks.length === 2 && s.blocks[1].text === '' && s.blocks[1].style === 'Body', 'Enter at the end of a heading starts a body paragraph', JSON.stringify(s.blocks));
const r1 = await rect();
ok(!!r1, 'the caret shows on the empty paragraph');
await press('Enter'); const r2 = await rect();
ok(r2 && r1 && r2.y > r1.y + 5, 'a second Enter leaves a blank line and moves down', JSON.stringify([r1, r2]));
await p.keyboard.type('Gamma'); s = await state();
ok(s.blocks.length === 3 && s.blocks[2].text === 'Gamma' && s.blocks[1].text === '', 'typing goes into the new paragraph', JSON.stringify(s.blocks.map(x => x.text)));
await press('ArrowUp'); s = await state();
ok(s.caret.blockIndex === 1, 'Up lands on the blank line', JSON.stringify(s.caret));
await press('ArrowUp'); s = await state();
ok(s.caret.blockIndex === 0, 'and Up again reaches the heading', JSON.stringify(s.caret));

// click the blank line
const at = await p.evaluate(() => {
  app.caret = { blockIndex: 1, offset: 0 };
  const f = app.doc.findFrame(window.fid).frame, pl = app.editingPageLayout;
  const r = app.renderer.caretRect(f, pl, app.caret), c = app.canvas.getBoundingClientRect();
  const q = app.renderer.worldToScreen({ x: pl.x + r.x + 60, y: pl.y + r.y + r.height / 2 });
  app.caret = { blockIndex: 0, offset: 0 }; app.caretAnchor = { ...app.caret };
  return { x: c.left + q.x, y: c.top + q.y };
});
await p.mouse.click(at.x, at.y); s = await state();
ok(s.caret.blockIndex === 1, 'clicking the blank line puts the caret there', JSON.stringify(s.caret));

// Shift+Enter
await p.evaluate(() => { app.caret = { blockIndex: 2, offset: 3 }; app.caretAnchor = { ...app.caret }; });
await press('Shift+Enter'); s = await state();
ok(s.blocks.length === 3 && s.blocks[2].text === 'Gam\nma' && s.caret.offset === 4, 'Shift+Enter breaks the line inside the paragraph', JSON.stringify(s));
const r3 = await rect(); await press('ArrowUp'); const r4 = await rect();
ok(r3 && r4 && r3.y > r4.y + 5, 'the text after the break is on its own line', JSON.stringify([r3, r4]));
await p.evaluate(() => { app.caret = { blockIndex: 2, offset: 6 }; app.caretAnchor = { ...app.caret }; });
await press('Shift+Enter'); await press('Shift+Enter'); s = await state();
ok(s.blocks[2].text === 'Gam\nma\n\n' && !!(await rect()), 'trailing line breaks leave a caret on the new line', JSON.stringify(s.blocks[2].text));

// formatting survives a split and a join
await p.evaluate(() => {
  const s = app.doc.story(app.doc.findFrame(window.fid).frame.storyId);
  app.doc.transaction('fmt', () => { s.blocks[2].runs = [{ id: 'a', text: 'plain ', charStyle: null, attrs: {} }, { id: 'b', text: 'bold', charStyle: null, attrs: { weight: 700 } }]; });
  app.caret = { blockIndex: 2, offset: 3 }; app.caretAnchor = { ...app.caret };
  app.renderer.invalidate();
});
await press('Enter'); s = await state();
const bold = () => s.blocks.some(x => x.runs.some(([t, a]) => t === 'bold' && a.weight === 700));
ok(s.blocks.length === 4 && bold(), 'splitting keeps the bold run bold', JSON.stringify(s.blocks[3]));
await press('Backspace'); s = await state();
ok(s.blocks.length === 3 && bold(), 'joining keeps it too', JSON.stringify(s.blocks[2]));
await press('Enter'); await press('Control+z'); s = await state();
ok(s.blocks.length === 3 && s.blocks[2].text === 'plain bold', 'Enter is a single undo step', JSON.stringify(s.blocks.map(x => x.text)));

// code round trip and the compiled Typst
await p.evaluate(() => {
  const s = app.doc.story(app.doc.findFrame(window.fid).frame.storyId);
  app.doc.transaction('breaks', () => { s.blocks[2].runs = [{ id: 'c', text: 'one\n(two)\n', charStyle: null, attrs: {} }]; });
});
const rt = await p.evaluate(async () => {
  const E = await import('/src/export/typst.js'), P = await import('/src/edit/typst-parse.js'), D = await import('/src/doc/document.js');
  const exp = d => new E.TypstExporter(d, { mode: 'layout' }).export().source;
  const src = exp(app.doc);
  const d = new D.Document(P.parseTypstSource(src, { preserved: app.doc.data }).data);
  const st = Object.values(d.data.stories).find(x => x.blocks.some(bl => bl.runs.some(r => r.text.startsWith('one'))));
  let compiled = 'ok';
  try { await app.compilePdf({ mode: 'layout' }); } catch (e) { compiled = JSON.stringify(e.errors || e.message); }
  const lines = t => t.split('\n').filter(l => l.includes('linebreak')).join('\n');
  return { texts: st?.blocks.map(bl => bl.runs.map(r => r.text).join('')), same: lines(src) === lines(exp(d)), compiled };
});
ok(rt.texts?.length === 3 && rt.texts[1] === '' && rt.texts[2] === 'one\n(two)\n', 'blank paragraphs and line breaks survive the code view', JSON.stringify(rt.texts));
ok(rt.same, 'and are written out the same way again');
ok(rt.compiled === 'ok', 'Typst compiles it', rt.compiled);
ok(!errors.length, 'no page errors', errors.join('; '));
await b.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
