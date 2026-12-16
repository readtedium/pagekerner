/** End-to-end: Google Fonts must behave like bundled fonts on screen and in export. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';
import { writeFileSync } from 'fs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('ERR ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });

await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForFunction(() => document.querySelector('.statusbar')?.innerText.includes('Typst ready'), null, { timeout: 90000 });

const state = await page.evaluate(() => {
  const F = window.Fonts || (window.app, null);
  return { families: (window.app && null) || null };
});

// 1. Are the vendored families registered?
const fams = await page.evaluate(async () => {
  const { fontFamilies, Fonts } = await import('/src/render/fonts.js');
  return { families: fontFamilies(), faceCount: Fonts.fonts.size, googlePresent: ['Inter', 'Montserrat', 'Roboto'].filter(f => fontFamilies().includes(f)) };
});
console.log('families:', fams.families.length, '| faces loaded:', fams.faceCount, '| google:', fams.googlePresent);

// 2. Do they measure? (This is what keeps line breaking honest.)
const measures = await page.evaluate(async () => {
  const { Fonts } = await import('/src/render/fonts.js');
  const out = {};
  for (const fam of ['Inter', 'Montserrat', 'Roboto', 'Oswald']) {
    out[fam] = {
      regular: Fonts.measure('Handgloves', fam, 20, 400, 'normal').toFixed(2),
      bold: Fonts.measure('Handgloves', fam, 20, 700, 'normal').toFixed(2),
      cap: Fonts.metrics(fam, 20, 400, 'normal').capHeight.toFixed(2),
    };
  }
  return out;
});
console.log('measurements:', JSON.stringify(measures, null, 1));

// 3. Put a Google font into the document and export it.
const exp = await page.evaluate(async () => {
  const a = window.app;
  const { Fonts } = await import('/src/render/fonts.js');
  const doc = a.doc;
  const pl = a.renderer.spreadLayout().pages[0];
  const cr = doc.contentRect(pl.page);
  let fid;
  doc.transaction('test', () => {
    const f = doc.makeFrame('text', { x: cr.x, y: cr.y, w: cr.w, h: 120 }, { layer: doc.activeLayer });
    doc.story(f.storyId).blocks = [{
      id: 'b', paraStyle: doc.data.paraStyles[0].id,
      paraOverrides: { align: 'left' },
      runs: [{ id: 'r', text: 'Montserrat and Inter set together at 24pt.', charStyle: null, attrs: { font: 'Montserrat', size: 24, weight: 700 } }],
    }];
    doc.addFrame(pl.page.id, f);
    fid = f.id;
  });
  a.setSelection([fid]);
  a.renderer.invalidate();
  a.requestDraw();
  const { source, assets } = a.buildExport();
  const Engine = (await import('/src/export/engine.js')).Engine;
  const t0 = performance.now();
  const { pdf, warnings } = await Engine.compile(source, { assets });
  let s = ''; const u = new Uint8Array(pdf);
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
  return { bytes: pdf.length, ms: Math.round(performance.now() - t0), usesMontserrat: source.includes('"Montserrat"'), warnings: (warnings || []).map(w => w.message || w), b64: btoa(s) };
});
console.log('export:', exp.bytes, 'bytes in', exp.ms, 'ms | Montserrat in source:', exp.usesMontserrat);
console.log('compiler warnings:', exp.warnings.length ? exp.warnings : '(none)');
writeFileSync(SHOTS + '/gf-export.pdf', Buffer.from(exp.b64, 'base64'));

await page.screenshot({ path: SHOTS + '/gf-editor.png' });
console.log('errors:', errs.length ? errs.slice(0, 6) : '(none)');
await browser.close();