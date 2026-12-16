/** Smoke-test the docked Typst source editor (View ▸ Typst Source Editor). */
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';

const URL = APP_URL;

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(2000);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

// 1. Toggle the editor open.
await page.evaluate(() => window.app.toggleSrcEditor('code'));
await page.waitForTimeout(400);
const st = await page.evaluate(() => ({
  open: window.app.srcOpen,
  display: getComputedStyle(document.querySelector('.src-editor')).display,
  len: document.querySelector('.src-ta').value.length,
}));
ok(st.open && st.display === 'flex', 'editor opens (display flex)');
ok(st.len > 100, `source synced from document (${st.len} chars)`);

// 2. Edit the source: move the first placed frame to dx: 200pt (the page wrapper's dx is negative, so skip it).
const edit = await page.evaluate(() => {
  const ta = document.querySelector('.src-ta');
  const m = /dx:\s*(\d[\d.]*)(pt|mm)/.exec(ta.value);
  if (!m) return null;
  ta.value = ta.value.replace(/dx:\s*\d[\d.]*(pt|mm)/, 'dx: 200pt');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return m[0];
});
ok(!!edit, `found a dx in source to edit (${edit})`);
await page.waitForTimeout(900); // debounce 400ms + apply
const after = await page.evaluate(() => ({
  x0: window.app.doc.pages[0].frames[0]?.x,
  frames: window.app.doc.pages[0].frames.length,
  diag: document.querySelector('.src-diag').textContent,
}));
ok(after.x0 != null && Math.abs(after.x0 - 200) < 0.5, `canvas followed the source edit (x=${after.x0})`);
ok(/parsed cleanly/.test(after.diag), 'diagnostics report a clean parse');

// 3. Bad input → error diagnostic, document untouched (compare vs post-apply state).
await page.evaluate(() => {
  const ta = document.querySelector('.src-ta');
  ta.value = '#place(top + left, dx: 10pt)[#box(width: 50pt';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(900);
const bad = await page.evaluate(() => ({
  diag: document.querySelector('.src-diag').textContent,
  frames: window.app.doc.pages[0].frames.length,
  x0: window.app.doc.pages[0].frames[0]?.x,
}));
ok(/line \d+/.test(bad.diag), 'error diagnostic shown for bad source');
ok(bad.frames === after.frames && Math.abs(bad.x0 - after.x0) < 0.5, 'bad source not applied to the document');

// 4. Regenerate restores the canonical source.
await page.evaluate(() => document.querySelector('[data-src="regen"]').click());
await page.waitForTimeout(400);
const regen = await page.evaluate(() => ({
  len: document.querySelector('.src-ta').value.length,
  diagKids: document.querySelector('.src-diag').children.length,
  x0: window.app.doc.pages[0].frames[0]?.x,
}));
ok(regen.len > 100 && regen.diagKids === 0, 'Regenerate restores canonical source, diagnostics cleared');
ok(Math.abs(regen.x0 - 200) < 0.5, 'document still holds the edited position');

// 5. Canvas edit resyncs the source (exporter emits mm; doc stores pt).
await page.evaluate(() => {
  const f = window.app.doc.pages[0].frames[0];
  window.app.doc.transaction('Test move', () => { f.x += 30; });
});
await page.waitForTimeout(400);
const sync = await page.evaluate(() => {
  const m = /dx:\s*(\d[\d.]*)(pt|mm)/.exec(document.querySelector('.src-ta').value);
  return m ? parseFloat(m[1]) : null;
});
const expectedMm = 230 * 0.3527778; // 230pt in mm
ok(sync != null && Math.abs(sync - expectedMm) < 0.05, `canvas edit resynced source (dx=${sync}mm ≈ ${expectedMm.toFixed(4)}mm)`);

// 6. Syntax-highlight overlay: tokens paint behind the transparent text,
//    overlay metrics match the textarea, text is complete, scroll stays synced.
const hl = await page.evaluate(() => {
  const ta = document.querySelector('.src-ta'), h = document.querySelector('.src-hl');
  const cs = getComputedStyle(ta), ch = getComputedStyle(h);
  const sc = document.querySelector('.src-scroll'); sc.scrollTop = 200;
  const r1 = ta.getBoundingClientRect(), r2 = h.getBoundingClientRect();
  return {
    fnSpans: h.querySelectorAll('.fn').length,
    textMatch: h.textContent === ta.value + '\n',
    hlScroll: sc.scrollTop,
    sameBox: r1.top === r2.top && r1.left === r2.left && r1.height === r2.height && r1.width === r2.width,
    sameFont: cs.fontFamily === ch.fontFamily && cs.fontSize === ch.fontSize && cs.lineHeight === ch.lineHeight,
    samePad: cs.paddingTop === ch.paddingTop && cs.paddingLeft === ch.paddingLeft,
    sameWrap: cs.whiteSpace === ch.whiteSpace && cs.overflowWrap === ch.overflowWrap && cs.wordBreak === ch.wordBreak,
  };
});
ok(hl.fnSpans > 0, `syntax highlighting renders (${hl.fnSpans} call spans)`);
ok(hl.textMatch, 'highlight overlay text matches the editor exactly');
ok(hl.sameFont && hl.samePad && hl.sameWrap, 'highlight overlay metrics and wrapping rules match the textarea');
ok(hl.hlScroll === 200 && hl.sameBox, `highlight and textarea share one scroller and stay pixel-aligned (scrollTop=${hl.hlScroll})`);

// 7. Repeated manual edits must not grow tables (regression: empty rows appeared per edit).
const tbl = await page.evaluate(async () => {
  const app = window.app, ta = document.querySelector('.src-ta');
  const tableOf = () => { for (const p of app.doc.pages) for (const f of p.frames) if (f.type === 'table') return f.table; };
  const t0 = tableOf(); if (!t0) return null;
  const before = { rows: t0.rows, cols: t0.cols };
  for (let i = 0; i < 3; i++) {
    ta.value = ta.value.replace(/dy: (-?[\d.]+)mm/, (m, n) => `dy: ${(parseFloat(n) + 0.1).toFixed(4)}mm`);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
  }
  const t1 = tableOf();
  return { before, after: { rows: t1.rows, cols: t1.cols }, header: t1.headerRows };
});
ok(tbl && tbl.before.rows === tbl.after.rows && tbl.before.cols === tbl.after.cols, `table keeps its shape across 3 live edits (${JSON.stringify(tbl)})`);

// 7. Docked on the left: the canvas gives up exactly the pane's width — nothing overlaps.
const dock = await page.evaluate(() => {
  const ed = document.querySelector('.src-editor').getBoundingClientRect();
  const cv = document.querySelector('.canvas-wrap').getBoundingClientRect();
  const stage = document.querySelector('#stage').getBoundingClientRect();
  const rail = document.querySelector('.toolrail').getBoundingClientRect();
  return { edRight: ed.right, cvLeft: cv.left, edLeft: ed.left, railRight: rail.right, stageW: stage.width, cvW: cv.width, canvasPx: document.querySelector('#stage').width };
});
ok(dock.edLeft >= dock.railRight - 1 && dock.edRight <= dock.cvLeft + 1, `editor sits left of the canvas, no overlap (editor ${dock.edLeft}-${dock.edRight}, canvas from ${dock.cvLeft})`);
ok(dock.cvW < 1600 - 100 - 480 + 1 && dock.canvasPx > 0, `canvas narrowed to the remaining width (${dock.cvW}px)`);

// 8. Resize handle sets the pane width against the canvas (clamped).
const resized = await page.evaluate(() => {
  const wrap = document.querySelector('.stage-area');
  const r = wrap.getBoundingClientRect();
  const target = 600;
  const expected = Math.min(Math.max(target, 320), Math.round(r.width * 0.72));
  const h = document.querySelector('.src-resize');
  h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.left + target }));
  window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.left + target }));
  window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  return { got: parseFloat(getComputedStyle(document.querySelector('.src-editor')).width), expected };
});
ok(Math.abs(resized.got - resized.expected) < 2, `resize handle sets pane width (${resized.got}px, expected ${resized.expected}px)`);

// 9. Wrapping: on by default, both layers break lines identically, no sideways scrolling.
const lineOf = (n) => 'word '.repeat(n);
const wrapOn = await page.evaluate((long) => {
  const ed = document.querySelector('.src-editor'), ta = document.querySelector('.src-ta'), h = document.querySelector('.src-hl'), sc = document.querySelector('.src-scroll');
  ta.value = '#let longline = "' + long + '"\n' + ta.value;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  const lh = parseFloat(getComputedStyle(ta).lineHeight);
  const a = ta.getBoundingClientRect(), b = h.getBoundingClientRect();
  const cs = getComputedStyle(ta);
  return {
    cls: ed.classList.contains('wrap'), ws: cs.whiteSpace, wrapAttr: ta.getAttribute('wrap'),
    sameBox: a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height,
    visualLines: Math.round(b.height / lh), noSideScroll: sc.scrollWidth <= sc.clientWidth + 1,
    btnOn: document.querySelector('[data-src="wrap"]').classList.contains('on'),
  };
}, lineOf(1500));
ok(wrapOn.cls && wrapOn.ws === 'pre-wrap' && wrapOn.wrapAttr === 'soft' && wrapOn.btnOn, 'wrapping is on by default (pre-wrap, Wrap button lit)');
ok(wrapOn.visualLines > 100, `a very long line wraps onto many screen lines (${wrapOn.visualLines})`);
ok(wrapOn.sameBox && wrapOn.noSideScroll, 'wrapped overlay and textarea share one box; no horizontal scrolling');

// 9b. The caret scrolls into view inside a wrapped line (this used to assume one screen line per source line).
const follow = await page.evaluate(async () => {
  const ta = document.querySelector('.src-ta'), sc = document.querySelector('.src-scroll');
  sc.scrollTop = 0; ta.focus();
  const end = ta.value.indexOf('"\n');          // the end of the long line, thousands of pixels down
  ta.setSelectionRange(end, end);
  ta.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const c = window.app.srcCaretBox();
  return { scrollTop: sc.scrollTop, top: c?.top, bottom: c?.bottom, view: sc.clientHeight };
});
ok(follow.scrollTop > 1000 && follow.top >= follow.scrollTop - 1 && follow.bottom <= follow.scrollTop + follow.view + 1,
  `caret inside a wrapped line stays in view (scrollTop ${Math.round(follow.scrollTop)}, caret ${Math.round(follow.top)}–${Math.round(follow.bottom)})`);

// 9c. Wrap button and Alt+Z toggle it; the choice is remembered; unwrapped text scrolls sideways again.
await page.click('[data-src="wrap"]');
const wrapOff = await page.evaluate(() => {
  const sc = document.querySelector('.src-scroll'), cs = getComputedStyle(document.querySelector('.src-ta'));
  return { cls: document.querySelector('.src-editor').classList.contains('wrap'), ws: cs.whiteSpace, side: sc.scrollWidth > sc.clientWidth + 50, saved: localStorage.getItem('pk.srcWrap') };
});
ok(!wrapOff.cls && wrapOff.ws === 'pre' && wrapOff.side && wrapOff.saved === '0', 'Wrap button turns wrapping off (long line scrolls sideways) and remembers it');
await page.focus('.src-ta');
await page.keyboard.press('Alt+KeyZ');
const wrapBack = await page.evaluate(() => ({ cls: document.querySelector('.src-editor').classList.contains('wrap'), saved: localStorage.getItem('pk.srcWrap') }));
ok(wrapBack.cls && wrapBack.saved === '1', 'Alt+Z inside the editor turns wrapping back on');

// 10. Quick access without a menu: the top-bar Design | Code switch and ⌘/.
const sw = await page.evaluate(() => ({
  modes: [...document.querySelectorAll('.dock-switch button')].map(b => b.dataset.dock),
  codeOn: document.querySelector('.dock-switch [data-dock="code"]').classList.contains('on'),
  designOn: document.querySelector('.dock-switch [data-dock="design"]').classList.contains('on'),
}));
ok(sw.modes.join() === 'design,code' && sw.codeOn && !sw.designOn, 'top-bar switch shows the open Code mode');
const state = () => page.evaluate(() => ({ open: window.app.srcOpen, mode: window.app.dockMode,
  on: [...document.querySelectorAll('.dock-switch button.on')].map(b => b.dataset.dock).join() }));
await page.click('.dock-switch [data-dock="code"]');
let st1 = await state();
ok(!st1.open && st1.on === '', 'clicking the lit Code button closes the dock');
await page.click('.dock-switch [data-dock="design"]');
st1 = await state();
ok(st1.open && st1.mode === 'design' && st1.on === 'design', 'clicking Design opens the Design view');
await page.click('.dock-switch [data-dock="code"]');
st1 = await state();
ok(st1.open && st1.mode === 'code' && st1.on === 'code', 'clicking Code switches to the Code view');
await page.evaluate(() => document.activeElement && document.activeElement.blur());
await page.keyboard.press('Control+/');
st1 = await state();
ok(!st1.open, '⌘/ (Ctrl+/) hides the dock from the canvas');
await page.keyboard.press('Control+/');
st1 = await state();
ok(st1.open && st1.mode === 'code', '⌘/ shows it again in the last-used mode');
await page.focus('.src-ta');
await page.keyboard.press('Control+/');
st1 = await state();
ok(!st1.open, '⌘/ also works while typing in the code editor');
await page.click('.dock-switch [data-dock="code"]');   // leave the editor open for the screenshot below

await page.screenshot({ path: SHOTS + '/editor.png' });
ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors[0] : ''}`);

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);

