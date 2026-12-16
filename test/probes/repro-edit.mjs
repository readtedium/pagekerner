/** Does entering the text editor and committing corrupt a mixed-run frame? */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(6000);

const before = await page.evaluate(() => {
  const a = window.app;
  const pl = a.renderer.spreadLayout().pages[0];
  const f = pl.page.frames.find(f => f.type === 'text' && (f.text?.columns || 1) > 1);
  const st = a.doc.story(f.storyId);
  return {
    frameId: f.id,
    runsPerBlock: st.blocks.map(b => b.runs.length),
    fonts: st.blocks.map(b => [...new Set(b.runs.map(r => a.doc.runChar(b, r).font))]),
    lines: a.renderer.layoutFor(f, pl).lines.length,
  };
});
console.log('BEFORE:', JSON.stringify(before));

// Double-click to enter the editor, then type a character and blur.
const box = await page.locator('#stage').boundingBox();
const pos = await page.evaluate((fid) => {
  const a = window.app;
  const pl = a.renderer.spreadLayout().pages[0];
  const f = a.doc.findFrame(fid).frame;
  const s = a.renderer.worldToScreen({ x: pl.x + f.x + 40, y: pl.y + f.y + 30 });
  const r = a.canvas.getBoundingClientRect();
  return { x: s.x + r.left, y: s.y + r.top };
}, before.frameId);

await page.mouse.dblclick(pos.x, pos.y);
await page.waitForTimeout(600);
const editorState = await page.evaluate(() => {
  const ta = document.querySelector('.text-editor');
  return ta ? { present: true, font: ta.style.font, color: getComputedStyle(ta).color, value: ta.value.slice(0, 60) } : { present: false };
});
console.log('EDITOR:', JSON.stringify(editorState));

await page.keyboard.type('X');
await page.waitForTimeout(700);
await page.keyboard.press('Escape');
await page.waitForTimeout(700);

const after = await page.evaluate((fid) => {
  const a = window.app;
  const pl = a.renderer.spreadLayout().pages[0];
  const f = a.doc.findFrame(fid).frame;
  const st = a.doc.story(f.storyId);
  const layout = a.renderer.layoutFor(f, pl);
  const sorted = [...layout.lines].sort((p, q) => p.y - q.y);
  let overlaps = 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i].y - sorted[i - 1].y < 1) overlaps++;
  return {
    runsPerBlock: st.blocks.map(b => b.runs.length),
    fonts: st.blocks.map(b => [...new Set(b.runs.map(r => a.doc.runChar(b, r).font))]),
    lines: layout.lines.length, overlaps,
  };
}, before.frameId);
console.log('AFTER: ', JSON.stringify(after));
console.log('runs collapsed?', before.runsPerBlock.join(',') , '->', after.runsPerBlock.join(','));
const fmt = await page.evaluate((fid) => {
  const a = window.app;
  const f = a.doc.findFrame(fid).frame;
  const st = a.doc.story(f.storyId);
  const b = st.blocks[2];
  return {
    text: b.runs.map(r => r.text).join(''),
    styles: b.runs.map(r => { const c = a.doc.runChar(b, r); return `${c.weight===700?'B':''}${c.style==='italic'?'I':''}${c.case==='smallcaps'?'SC':''}${c.fill&&c.fill.space!=='none'?'C':''}`.padEnd(3,'.'); }),
    hasTypedX: st.blocks.some(bl => bl.runs.some(r => /X/.test(r.text))),
    lastBlock: st.blocks[st.blocks.length-1].runs.map(r=>r.text).join('').slice(-30),
  };
}, before.frameId);
console.log('mixed block after edit:', JSON.stringify(fmt));
console.log('errors:', errs.length ? errs : '(none)');
await page.screenshot({ path: SHOTS + '/afteredit.png' });
await browser.close();