/** Reproduce: a text frame whose paragraph mixes two font families. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(6000);

const result = await page.evaluate(async () => {
  const a = window.app;
  const doc = a.doc;
  const pl = a.renderer.spreadLayout().pages[0];
  const cr = doc.contentRect(pl.page);
  let fid;
  doc.transaction('twofont', () => {
    const f = doc.makeFrame('text', { x: cr.x, y: cr.y + 300, w: cr.w, h: 160 },
      { layer: doc.activeLayer, text: { columns: 1, gutter: 12, inset: { top: 0, right: 0, bottom: 0, left: 0 } } });
    // One paragraph, two families, mixed sizes.
    const sid = f.storyId;
    doc.story(sid).blocks = [{
      id: 'b1', paraStyle: doc.data.paraStyles[0].id,
      paraOverrides: { align: 'justify' },
      runs: [
        { id: 'r1', text: 'Work Sans heading run. ', charStyle: null, attrs: { font: 'Work Sans', size: 14, weight: 700 } },
        { id: 'r2', text: 'Then Libertinus Serif body text continues at a smaller size on the same line, which is the mixed-font case. ', charStyle: null, attrs: { font: 'Libertinus Serif', size: 10 } },
      ],
    }];
    doc.addFrame(pl.page.id, f);
    fid = f.id;
  });
  a.setSelection([fid]);
  a.renderer.invalidate();
  a.requestDraw();
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  const found = doc.findFrame(fid);
  const layout = a.renderer.layoutFor(found.frame, pl);
  return {
    frame: { w: found.frame.w, h: found.frame.h },
    regions: layout.regions.map(r => ({ x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.w.toFixed(1), h: +r.h.toFixed(1) })),
    lineCount: layout.lines.length,
    lines: layout.lines.map(L => ({
      y: +L.y.toFixed(2), leading: +L.leading.toFixed(2), cap: +(L.capHeight ?? 0).toFixed(2),
      maxSize: L.maxSize, text: L.items.map(i => i.text).join(''),
    })),
  };
});

console.log('regions:', JSON.stringify(result.regions));
console.log('lines:', result.lineCount);
for (const L of result.lines) {
  console.log(`  y=${String(L.y).padStart(7)} lead=${String(L.leading).padStart(5)} cap=${String(L.cap).padStart(5)} maxSize=${L.maxSize}  |${L.text.slice(0, 60)}|`);
}
// Overlap check: do any two lines share a baseline band?
const bands = result.lines.map(L => L.y);
let overlaps = 0;
for (let i = 1; i < bands.length; i++) if (bands[i] - bands[i - 1] < 1) overlaps++;
console.log('adjacent-line overlaps (<1pt apart):', overlaps);
console.log('errors:', errs.length ? errs : '(none)');
await page.screenshot({ path: SHOTS + '/twofont.png' });
await browser.close();