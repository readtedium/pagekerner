/** Reproduce against the real sample document's 2-column body frame. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(6000);

const result = await page.evaluate(() => {
  const a = window.app;
  const doc = a.doc;
  const pl = a.renderer.spreadLayout().pages[0];
  // The 2-column body frame from the sample document.
  const f = pl.page.frames.find(f => f.type === 'text' && (f.text?.columns || 1) > 1);
  if (!f) return { error: 'no multi-column frame' };
  const layout = a.renderer.layoutFor(f, pl);
  const st = doc.story(f.storyId);
  return {
    frame: { x: f.x, y: f.y, w: f.w, h: f.h, cols: f.text.columns },
    blockFonts: st.blocks.map(b => [...new Set(b.runs.map(r => doc.runChar(b, r).font))]),
    regions: layout.regions.map(r => ({ x: +r.x.toFixed(1), w: +r.w.toFixed(1), h: +r.h.toFixed(1) })),
    lineCount: layout.lines.length,
    byRegion: layout.regions.map((r, i) => ({
      region: i,
      count: layout.lines.filter(L => L.region === r).length,
      text: layout.lines.filter(L => L.region === r).map(L => L.items.map(x => x.text).join('')).join(' ⏎ '),
    })),
    lines: layout.lines.map(L => ({ y: +L.y.toFixed(2), reg: layout.regions.indexOf(L.region), text: L.items.map(i => i.text).join('') })),
  };
});

if (result.error) { console.log(result.error); process.exit(1); }
console.log('frame:', JSON.stringify(result.frame));
console.log('fonts per block:', JSON.stringify(result.blockFonts));
console.log('regions:', JSON.stringify(result.regions));
console.log('total lines:', result.lineCount);
for (const r of result.byRegion) console.log(`  region ${r.region}: ${r.count} lines`);
console.log('\nlines by y (looking for duplicates):');
const seen = new Map();
for (const L of result.lines) {
  const key = L.text.slice(0, 40);
  if (seen.has(key)) console.log(`  DUPLICATE at y=${L.y} (also at ${seen.get(key)}): |${L.text.slice(0,50)}|`);
  else seen.set(key, L.y);
}
let overlaps = 0;
const sorted = [...result.lines].sort((a, b) => a.y - b.y);
for (let i = 1; i < sorted.length; i++) if (sorted[i].y - sorted[i - 1].y < 1) overlaps++;
console.log('adjacent overlaps:', overlaps);
console.log('errors:', errs.length ? errs : '(none)');
await browser.close();