/** Selecting text: double/triple/quad click, and keyboard movement and selection across wrapped lines. */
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

// A blank page with one text frame: a long paragraph that wraps, a very short one, another long one.
const P1 = 'The quick brown fox jumps over the lazy dog while five boxing wizards jump quickly. Pack my box with five dozen liquor jugs and a sphinx of black quartz will judge my vow.';
const P3 = 'How vexingly quick daft zebras jump, and the job of waxing six smart quiz kids is not easy at all when the five wizards are around to help.';
const frameId = await page.evaluate(async ([P1, P3]) => {
  const { Document } = await import('/src/doc/document.js');
  const a = window.app;
  const d = Document.blank({ paper: 'A4' });
  a.setDocument(d);
  const f = d.makeFrame('text', { x: 72, y: 72, w: 300, h: 420 });
  const ps = d.data.paraStyles[0].id;
  d.story(f.storyId).blocks = [P1, 'Short.', P3].map((t, i) => ({ id: 'b' + i, paraStyle: ps, paraOverrides: {}, runs: [{ id: 'r' + i, text: t, charStyle: null, attrs: {} }], label: null, footnoteRefs: [] }));
  d.addFrame(d.pages[0].id, f);
  a.renderer.invalidate(); a.requestDraw();
  return f.id;
}, [P1, P3]);
await page.waitForTimeout(600);

const geo = () => page.evaluate((id) => {
  const a = window.app, found = a.doc.findFrame(id), pl = a.interaction.pageLayoutOf(found.owner);
  const layout = a.renderer.layoutFor(found.frame, pl);
  const cr = a.canvas.getBoundingClientRect();
  const toScreen = (p) => { const s = a.renderer.worldToScreen({ x: pl.x + p.x, y: pl.y + p.y }); return { x: cr.left + s.x, y: cr.top + s.y }; };
  const lines = layout.lines.map((L, i) => {
    const last = L.items[L.items.length - 1];
    return { i, block: L.blockIndex, lo: L.items[0]?.blockOffset ?? 0, hi: last ? (last.blockOffset ?? 0) + last.text.length : 0, y: L.y };
  });
  return { lines, cr: { left: cr.left, top: cr.top } };
}, frameId);
/** Screen point for a caret offset on a block, at mid x-height of its line. */
const pointAt = (blockIndex, offset) => page.evaluate(([id, blockIndex, offset]) => {
  const a = window.app, found = a.doc.findFrame(id), pl = a.interaction.pageLayoutOf(found.owner);
  const r = a.renderer.caretRect(found.frame, pl, { blockIndex, offset });
  const cr = a.canvas.getBoundingClientRect();
  const s = a.renderer.worldToScreen({ x: pl.x + r.x, y: pl.y + r.y + r.height * 0.55 });
  return { x: cr.left + s.x, y: cr.top + s.y };
}, [frameId, blockIndex, offset]);
const caretXY = () => page.evaluate((id) => {
  const a = window.app, found = a.doc.findFrame(id), pl = a.interaction.pageLayoutOf(found.owner);
  const r = a.renderer.caretRect(found.frame, pl, a.caret);
  return { x: r.x, y: r.y, caret: { ...a.caret }, anchor: { ...a.caretAnchor }, editing: a.editingFrameId };
}, frameId);
const selected = () => page.evaluate(() => {
  const a = window.app, st = a.editingStory; if (!st) return null;
  const A = a.caretAnchor, C = a.caret;
  const lo = (A.blockIndex < C.blockIndex || (A.blockIndex === C.blockIndex && A.offset <= C.offset)) ? A : C, hi = lo === A ? C : A;
  const txt = st.blocks.map(b => b.runs.map(r => r.text).join(''));
  if (lo.blockIndex === hi.blockIndex) return txt[lo.blockIndex].slice(lo.offset, hi.offset);
  let out = txt[lo.blockIndex].slice(lo.offset);
  for (let i = lo.blockIndex + 1; i < hi.blockIndex; i++) out += '\n' + txt[i];
  return out + '\n' + txt[hi.blockIndex].slice(0, hi.offset);
});
const G = await geo();
ok(G.lines.length >= 6 && G.lines.filter(l => l.block === 0).length >= 3, `the test paragraphs wrap onto several lines (${G.lines.length} lines: ${G.lines.map(l => `${l.block}:${l.lo}-${l.hi}`).join(' ')})`);
const line0 = G.lines.find(l => l.block === 0);
// Lines must tile each paragraph: only whitespace between one line's end and the next one's start, and the
// first/last lines reach the paragraph's ends. (Words split at hyphenation points used to report the word's
// start for every piece, so lines ended early and offsets inside such words were wrong.)
{
  const texts = [P1, 'Short.', P3];
  let tiled = true, detail = '';
  for (let b = 0; b < 3; b++) {
    const ls = G.lines.filter(l => l.block === b);
    if (ls[0].lo !== 0 || texts[b].slice(ls[ls.length - 1].hi).trim() !== '') { tiled = false; detail = `block ${b} ends/starts wrongly`; }
    for (let i = 1; i < ls.length; i++) if (texts[b].slice(ls[i - 1].hi, ls[i].lo).trim() !== '') { tiled = false; detail = `gap "${texts[b].slice(ls[i - 1].hi, ls[i].lo)}" in block ${b}`; }
  }
  ok(tiled, `laid-out lines tile every paragraph with nothing lost between them${detail ? ' (' + detail + ')' : ''}`);
}
const wordPt = async (word, block = 0) => { const t = [P1, 'Short.', P3][block], i = t.indexOf(word); return pointAt(block, i + Math.floor(word.length / 2)); };

/* ------------------------------ mouse ------------------------------ */
await page.evaluate(() => window.app.setTool('select'));
let pt = await wordPt('brown');
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
let c = await caretXY();
ok(c.editing === frameId && await selected() === 'brown', `Selection tool: double-click on an unopened frame opens it and selects the word (${JSON.stringify(await selected())})`);
pt = await wordPt('jumps');
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
ok(await selected() === 'jumps', `double-click on another word selects that word (${JSON.stringify(await selected())})`);
await page.mouse.click(pt.x, pt.y, { clickCount: 3 });
const lineText = (l) => [P1, 'Short.', P3][l.block].slice(l.lo, l.hi);
const sel3 = await selected();
const wantLine = G.lines.find(l => l.block === 0 && P1.indexOf('jumps') >= l.lo && P1.indexOf('jumps') < l.hi);
ok(sel3 === lineText(wantLine), `triple-click selects the whole line, not the paragraph (${JSON.stringify(sel3)})`);
ok(sel3.length < P1.length, 'and it is shorter than the paragraph');
await page.mouse.click(pt.x, pt.y, { clickCount: 4 });
ok(await selected() === P1, 'four clicks select the paragraph');
// A plain click afterwards places the caret and clears the selection.
await page.mouse.click(pt.x, pt.y);
ok(await selected() === '', 'a single click collapses the selection to a caret');
// Wait out the double-click interval so the next click is a fresh sequence.
await page.waitForTimeout(600);
// A word on a later line, to be sure it is the line under the pointer that is chosen.
const later = G.lines.find(l => l.block === 0 && l.i >= 2);
const laterWord = lineText(later).split(' ').filter(w => /^[a-z]{4,}$/.test(w))[1];
pt = await pointAt(0, later.lo + lineText(later).indexOf(laterWord) + 2);
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
ok(await selected() === laterWord, `a word on a later line (${laterWord}) is selected, not one from line 1`);
await page.mouse.click(pt.x, pt.y, { clickCount: 3 });
ok(await selected() === lineText(later), 'and triple-click selects that line');

// Text tool: first click opens the frame, second selects the word.
await page.keyboard.press('Escape');
await page.evaluate(() => { window.app.exitTextEdit(); window.app.setSelection([]); window.app.setTool('text'); });
await page.waitForTimeout(600);
pt = await wordPt('boxing');
await page.mouse.click(pt.x, pt.y, { clickCount: 1 });
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
ok(await selected() === 'boxing', `Text tool: click then double-click selects the word (${JSON.stringify(await selected())})`);
// Dragging after a double-click must not shrink the selection (the pointer jitters).
await page.mouse.click(pt.x, pt.y, { clickCount: 2 });
await page.mouse.move(pt.x + 1, pt.y + 1);
ok(await selected() === 'boxing', 'pointer jitter after a double-click leaves the word selected');

/* ------------------------------ keyboard ------------------------------ */
await page.waitForTimeout(600);
await page.evaluate(() => window.app.setTool('select'));
const key = (k) => page.keyboard.press(k);
pt = await pointAt(0, line0.lo + 12);
await page.mouse.click(pt.x, pt.y);
let base = await caretXY();
const lineOf = (y) => G.lines.reduce((best, l) => Math.abs(l.y - (y + 8)) < Math.abs(best.y - (y + 8)) ? l : best, G.lines[0]);
ok(base.caret.blockIndex === 0 && base.caret.offset === line0.lo + 12, 'clicked on line 1 of paragraph 1');

await key('ArrowDown');
let d1 = await caretXY();
ok(d1.caret.blockIndex === 0 && d1.caret.offset >= G.lines[1].lo && d1.caret.offset <= G.lines[1].hi, `ArrowDown moves to the next line of the same paragraph (offset ${d1.caret.offset}, line 2 is ${G.lines[1].lo}-${G.lines[1].hi})`);
ok(Math.abs(d1.x - base.x) < 6, `and keeps its column (x ${base.x.toFixed(1)} → ${d1.x.toFixed(1)})`);
ok(d1.y > base.y + 5, 'the caret is drawn lower down');
await key('ArrowDown');
const d2 = await caretXY();
ok(d2.caret.offset >= G.lines[2].lo && d2.caret.offset <= G.lines[2].hi && d2.y > d1.y, 'a second ArrowDown goes down a further line (not back to line 2, not to a paragraph start)');
await key('ArrowUp'); await key('ArrowUp');
const u2 = await caretXY();
ok(u2.caret.blockIndex === 0 && u2.caret.offset >= line0.lo && u2.caret.offset <= line0.hi && Math.abs(u2.x - base.x) < 6, `ArrowUp twice returns to line 1 in the same column (x ${u2.x.toFixed(1)})`);
await key('ArrowUp');
ok((await caretXY()).caret.offset === 0, 'ArrowUp on the first line goes to the start of the text');

// Down through the whole text, crossing the short paragraph, then off the end.
await page.mouse.click(pt.x, pt.y);
base = await caretXY();
const seen = [];
for (let i = 0; i < G.lines.length - 1; i++) { await key('ArrowDown'); seen.push((await caretXY()).caret); }
const shortLine = G.lines.findIndex(l => l.block === 1);
ok(seen[shortLine - 1].blockIndex === 1, 'passes through the one-line paragraph');
ok(seen[seen.length - 1].blockIndex === 2 && seen.every((s, i) => i === 0 || s.blockIndex > seen[i - 1].blockIndex || s.offset >= 0), 'reaches the last paragraph one line at a time');
const afterShort = await caretXY();
ok(Math.abs(afterShort.x - base.x) < 40, `through a short line the original column is remembered (x ${base.x.toFixed(1)} → ${afterShort.x.toFixed(1)})`);
await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown');
const endC = await caretXY();
ok(endC.caret.blockIndex === 2 && endC.caret.offset === P3.length, 'ArrowDown past the last line goes to the end of the text');

// Shift+arrows select across lines.
pt = await pointAt(0, line0.lo + 12);
await page.mouse.click(pt.x, pt.y);
await key('Shift+ArrowDown');
let s1 = await selected();
let sc = await caretXY();
ok(sc.anchor.offset === line0.lo + 12 && sc.caret.offset > G.lines[1].lo - 1 && s1.length > 0 && s1 === P1.slice(sc.anchor.offset, sc.caret.offset), `Shift+ArrowDown selects from the caret to the same column on the next line (${s1.length} chars)`);
await key('Shift+ArrowDown');
const s2 = await selected();
ok(s2.length > s1.length && (await caretXY()).anchor.offset === line0.lo + 12, 'Shift+ArrowDown again extends it by another line, anchor unchanged');
await key('Shift+ArrowUp'); await key('Shift+ArrowUp'); await key('Shift+ArrowUp');
ok((await caretXY()).caret.offset < line0.lo + 12 && (await selected()).length > 0, 'and Shift+ArrowUp walks back past the anchor, selecting the other way');
// Plain arrow collapses a selection to its edge.
await key('ArrowDown');
await page.mouse.click(pt.x, pt.y);
await key('Shift+ArrowRight'); await key('Shift+ArrowRight'); await key('Shift+ArrowRight');
const selR = await caretXY();
await key('ArrowLeft');
ok((await caretXY()).caret.offset === selR.anchor.offset && (await selected()) === '', 'ArrowLeft with a selection collapses to its start');
await key('Shift+ArrowRight'); await key('Shift+ArrowRight');
await key('ArrowRight');
ok((await caretXY()).caret.offset === selR.anchor.offset + 2 && (await selected()) === '', 'ArrowRight with a selection collapses to its end');

// Home / End / word movement.
await page.mouse.click(pt.x, pt.y);
await key('ArrowDown');
const mid = await caretXY();
const midLine = G.lines.find(l => l.block === 0 && mid.caret.offset >= l.lo && mid.caret.offset <= l.hi);
await key('End');
let e1 = await caretXY();
ok(e1.caret.offset === midLine.hi && Math.abs(e1.y - mid.y) < 2, `End goes to the end of the line it is on, not the paragraph (${e1.caret.offset})`);
await key('Home');
let h1 = await caretXY();
ok(h1.caret.offset === midLine.lo && Math.abs(h1.y - mid.y) < 2, `Home goes to the start of that line (${h1.caret.offset})`);
await key('Shift+End');
ok((await selected()) === P1.slice(midLine.lo, midLine.hi), 'Shift+End selects to the end of the line');
await key('Control+End');
ok((await caretXY()).caret.blockIndex === 2 && (await caretXY()).caret.offset === P3.length, 'Ctrl+End goes to the end of the text');
await key('Control+Home');
ok((await caretXY()).caret.offset === 0 && (await caretXY()).caret.blockIndex === 0, 'Ctrl+Home goes to the start');
await key('Control+ArrowRight');
ok((await caretXY()).caret.offset === 'The'.length, 'Ctrl+Right jumps to the end of the word');
await key('Control+ArrowRight');
ok((await caretXY()).caret.offset === 'The quick'.length, 'and again to the end of the next');
await key('Control+Shift+ArrowRight');
ok((await selected()) === ' brown', `Ctrl+Shift+Right selects by word (${JSON.stringify(await selected())})`);
await key('Control+ArrowLeft');
ok((await caretXY()).caret.offset === 'The quick '.length, 'Ctrl+Left jumps back to the start of the word');

// Editing over a selection: it must change the text and never remove the frame.
const story = () => page.evaluate((id) => { const f = window.app.doc.findFrame(id); return f ? f.frame && window.app.doc.story(f.frame.storyId).blocks.map(b => b.runs.map(r => r.text).join('')) : null; }, frameId);
const frames = () => page.evaluate(() => window.app.doc.pages[0].frames.length);
const reset = async () => { await page.keyboard.press('Control+z').catch(() => {}); };
const t0 = await story();
const selectAcross = async () => { await page.mouse.click(pt.x, pt.y); await key('Shift+ArrowDown'); };

await selectAcross();
await page.keyboard.type('Z');
let after = await story();
ok(after && after.length === 3 && after[0].includes('Z') && after[0].length < P1.length && after[1] === 'Short.' && await frames() === 1, 'typing over a selection that spans lines replaces it; the frame and other paragraphs stay');
await page.keyboard.press('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(t0), 'and undo restores the original text');

await selectAcross();
await key('Backspace');
after = await story();
ok(after && after[0].length < P1.length && !after[0].includes('Z') && await frames() === 1, `Backspace over a selection deletes just the selected text (${P1.length - after[0].length} chars), not the frame`);
await page.keyboard.press('Control+z');

await selectAcross();
await key('Delete');
after = await story();
ok(after && after[0].length < P1.length && await frames() === 1, 'Delete over a selection does the same');
await page.keyboard.press('Control+z');

await selectAcross();
await page.evaluate(() => window.app.onPaste('PASTED'));
after = await story();
ok(after && after[0].includes('PASTED') && await frames() === 1, 'pasting over a selection replaces it');
await page.keyboard.press('Control+z');
ok(JSON.stringify(await story()) === JSON.stringify(t0), 'text is back to the original after the undos');

// With nothing selected inside text, the frame-level Delete still removes a selected frame.
await key('Escape');
await page.evaluate(() => { window.app.exitTextEdit(); window.app.setSelection([]); });
await page.evaluate((id) => window.app.setSelection([id]), frameId);
await page.evaluate(() => window.app.deleteSelection());
ok(await frames() === 0, 'Delete on a selected frame (not editing text) still removes the frame');

ok(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
