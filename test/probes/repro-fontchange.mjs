/** The reported flow: change a font inside a frame that already has another. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(6000);

const out = await page.evaluate(async () => {
  const a = window.app;
  const doc = a.doc;
  const { Fonts } = await import('/src/render/fonts.js');
  const pl = a.renderer.spreadLayout().pages[0];
  const f = pl.page.frames.find(f => f.type === 'text' && (f.text?.columns || 1) > 1);
  const st = doc.story(f.storyId);

  // Is the font actually drawable on the canvas? That is what keeps measured
  // width equal to painted width.
  const fontCheck = (fam) => {
    const known = Fonts.hasFamily(fam);
    let loaded = false;
    for (const ff of document.fonts) if (ff.family.replace(/["']/g, '') === fam && ff.status === 'loaded') loaded = true;
    return { known, loaded };
  };

  const before = {
    lines: a.renderer.layoutFor(f, pl).lines.length,
  };

  // Change the second block's font to one with very different metrics.
  doc.transaction('change font', () => {
    for (const b of st.blocks) for (const r of b.runs) { r.attrs ||= {}; r.attrs.font = 'Montserrat'; }
  });
  a.renderer.invalidate();
  a.requestDraw();
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  const layout = a.renderer.layoutFor(f, pl);
  const sorted = [...layout.lines].sort((p, q) => p.y - q.y);
  let overlaps = 0;
  const pairs = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].y - sorted[i - 1].y;
    if (gap < 1) { overlaps++; pairs.push({ gap: +gap.toFixed(2), a: sorted[i - 1].y, b: sorted[i].y }); }
  }
  return {
    fonts: { LibertinusSerif: fontCheck('Libertinus Serif'), Montserrat: fontCheck('Montserrat'), WorkSans: fontCheck('Work Sans') },
    before, after: layout.lines.length,
    overset: layout.overset,
    overlaps, pairs: pairs.slice(0, 5),
    firstLines: layout.lines.slice(0, 4).map(L => ({ y: +L.y.toFixed(2), lead: +L.leading.toFixed(2), t: L.items.map(i => i.text).join('').slice(0, 40) })),
  };
});

console.log('font availability:', JSON.stringify(out.fonts, null, 1));
console.log('lines before:', out.before.lines, '→ after:', out.after, '| overset:', out.overset);
console.log('overlapping line pairs:', out.overlaps, JSON.stringify(out.pairs));
console.log('first lines:', JSON.stringify(out.firstLines, null, 1));
console.log('errors:', errs.length ? errs : '(none)');
await page.screenshot({ path: SHOTS + '/fontchange.png' });
await browser.close();