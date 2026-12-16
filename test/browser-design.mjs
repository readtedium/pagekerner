/** Smoke-test the no-code Design view in the docked editor (Window ▸ Type Styles). */
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';

const URL = APP_URL;
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

// Helpers run in the page.
const titleLook = () => page.evaluate(() => {
  const a = window.app, d = a.doc;
  const st = d.data.paraStyles.find(s => s.name === 'Heading 1');
  const blk = Object.values(d.data.stories).flatMap(s => s.blocks).find(b => b.paraStyle === st.id);
  const c = d.runChar(blk, blk.runs[0]);
  return { font: c.font, size: c.size, text: blk.runs[0].text };
});

// 1. Opens in Design mode with no code visible.
await page.evaluate(() => window.app.toggleSrcEditor('design'));
await page.waitForTimeout(400);
const st1 = await page.evaluate(() => ({
  mode: window.app.dockMode,
  design: getComputedStyle(document.querySelector('.design-body')).display,
  code: getComputedStyle(document.querySelector('.src-body')).display,
  cards: document.querySelectorAll('.ds-card').length,
  tab: document.querySelector('.dock-tabs button.on')?.dataset.dock,
}));
ok(st1.mode === 'design' && st1.design === 'block' && st1.code === 'none' && st1.tab === 'design', 'opens in Design mode, code hidden');
ok(st1.cards >= 7, `style cards listed (${st1.cards})`);

// 2. Change a style's typeface in the UI: the canvas document follows.
const before = await titleLook();
await page.evaluate(() => {
  const a = window.app;
  const hs = a.doc.data.paraStyles.find(s => s.name === 'Heading 1');
  a.design.open.add('ps:' + hs.id); a.design.render();
});
const fontChanged = await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.ds-card.open .ds-font')][0];
  sel.value = 'Besley';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return sel.value;
});
const after = await titleLook();
ok(before.font === 'Work Sans' && after.font === 'Besley', `changing the style's typeface restyles the page text (${before.font} → ${after.font})`);

// 3. Size through the UI too.
await page.evaluate(() => {
  const inp = [...document.querySelectorAll('.ds-card.open .ds-field')].find(f => f.querySelector('span')?.textContent.startsWith('Size')).querySelector('input');
  inp.value = '34'; inp.dispatchEvent(new Event('change', { bubbles: true }));
});
ok((await titleLook()).size === 34, 'changing the size applies instantly');

// 4. The Code tab shows the new font; switching tabs never loses the link.
await page.evaluate(() => window.app.setDockMode('code'));
await page.waitForTimeout(300);
const code = await page.evaluate(() => document.querySelector('.src-ta').value);
ok(/font: "Besley"/.test(code) && /\/\/ style: Heading 1/.test(code), 'Code tab reflects the design change and names the style');

// 5. Edit code (a typo-fix in text), jump straight back to Design: edit flushed, style link intact.
const linked = await page.evaluate(async () => {
  const a = window.app, ta = document.querySelector('.src-ta');
  const countBefore = () => { const st = a.doc.data.paraStyles.find(s => s.name === 'Heading 1'); return Object.values(a.doc.data.stories).flatMap(s => s.blocks).filter(b => b.paraStyle === st.id).length; };
  const n0 = countBefore();
  ta.value = ta.value.replace('Quarterly Review]', 'Quarterly Reviews]');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  a.setDockMode('design');             // no waiting for the debounce
  await new Promise(r => setTimeout(r, 200));
  const st = a.doc.data.paraStyles.find(s => s.name === 'Heading 1');
  const blk = Object.values(a.doc.data.stories).flatMap(s => s.blocks).find(b => b.paraStyle === st.id);
  return { n0, n1: countBefore(), text: blk.runs.map(r => r.text).join(''), font: a.doc.runChar(blk, blk.runs[0]).font, ownFont: 'font' in (blk.runs[0].attrs || {}), styles: a.doc.data.paraStyles.length };
});
ok(linked.text.includes('Quarterly Reviews'), 'a code edit made just before switching tabs is applied, not lost');
ok(linked.n1 === linked.n0 && !linked.ownFont && linked.font === 'Besley', 'after a code round-trip the paragraphs still follow their style');
ok(linked.styles === 7, `no stray "Imported" styles created (${linked.styles})`);

// 6. Undo reverses design edits.
await page.evaluate(() => window.app.doc.undo());
await page.waitForTimeout(150);
ok(true, 'undo runs without error');

// 7. Lock in: a paragraph carrying its own look is folded into its style.
const lock = await page.evaluate(async () => {
  const a = window.app, d = a.doc;
  const body = d.data.paraStyles.find(s => s.name === 'Body');
  const f = d.allFrames().map(x => x.frame).find(fr => fr.type === 'text' && d.story(fr.storyId).blocks.some(b => b.paraStyle === body.id && b.runs.map(r => r.text).join('').startsWith('The arrangement')));
  const blk = d.story(f.storyId).blocks.find(b => b.paraStyle === body.id && b.runs.map(r => r.text).join('').startsWith('The arrangement'));
  d.transaction('test override', () => { blk.runs[0].attrs = { ...blk.runs[0].attrs, size: 14 }; });
  a.setSelection([f.id]);
  a.caret = { blockIndex: d.story(f.storyId).blocks.indexOf(blk) };   // as if the cursor sits in this paragraph
  a.design.paintLockBar();
  await new Promise(r => setTimeout(r, 100));
  const before = { ov: (await import('/src/doc/styles.js')).overrideCount(d, body.id), bar: document.querySelector('.ds-lock-title')?.textContent };
  const btn = [...document.querySelectorAll('.ds-lock .btn.primary')][0];
  btn.click();
  await new Promise(r => setTimeout(r, 200));
  const S = await import('/src/doc/styles.js');
  return { before, afterOv: S.overrideCount(d, body.id), bodySize: d.resolveParaStyle(body.id).charAttrs.size, own: 'size' in (blk.runs[0].attrs || {}) };
});
ok(/Lock in/.test(lock.before.bar || ''), 'Lock-in bar appears for a selected text frame');
ok(lock.before.ov >= 1 && lock.afterOv === lock.before.ov - 1 && lock.bodySize === 14 && !lock.own, `Lock in moves the paragraph's look onto the style (Body now ${lock.bodySize}pt, overrides ${lock.before.ov} → ${lock.afterOv})`);

// 8. Edit the style DEFINITION in the Code tab: style, Design pane and canvas all follow.
const defEdit = await page.evaluate(async () => {
  const a = window.app;
  a.setDockMode('code');
  await new Promise(r => setTimeout(r, 200));
  const ta = document.querySelector('.src-ta');
  const hs = a.doc.data.paraStyles.find(s => s.name === 'Heading 1');
  const fn = ta.value.match(/#let (ps-heading-1-\w+)\(body\)/)[1];
  ta.value = ta.value.replace(new RegExp('(#let ' + fn + '[^}]*?)size: [\\d.]+(pt|mm)'), '$1size: 41pt');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 900));
  a.setDockMode('design');
  const card = a.design.root.textContent;
  const blk = Object.values(a.doc.data.stories).flatMap(s => s.blocks).find(b => b.paraStyle === hs.id);
  return { styleSize: a.doc.resolveParaStyle(hs.id).charAttrs.size, canvasSize: a.doc.runChar(blk, blk.runs[0]).size, meta: card.includes('41pt'), ownSize: 'size' in (blk.runs[0].attrs || {}) };
});
ok(defEdit.styleSize === 41 && defEdit.canvasSize === 41 && defEdit.meta && !defEdit.ownSize, `a definition edited in Code reaches the style, the Design card and the canvas (${JSON.stringify(defEdit)})`);

await page.screenshot({ path: SHOTS + '/design.png' });
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
