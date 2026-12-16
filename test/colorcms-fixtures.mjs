/**
 * Checks the CMS against Little-CMS ground truth (test/fixtures/colorcms-lcms.json).
 * Contract: softProof({space:'cmyk',c,m,y,k} in percent) -> {r,g,b} 0-255
 *           rgbToPressCmyk({r,g,b}) -> {c,m,y,k} in percent
 * Tolerance TOL bytes per channel. Run: node test/colorcms-fixtures.mjs
 */
import { readFileSync } from 'fs';
const root = new URL('../', import.meta.url).pathname;
const TOL = Number(process.env.TOL || 2);
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
const C = await import(root + 'src/core/colorcms.js');
C.initColorCms(readFileSync(root + 'vendor/icc/srgb-v4.icc'));
if (C.initPressCms) C.initPressCms(readFileSync(root + 'vendor/icc/jc2011coated.icc'));
else console.log('(initPressCms not implemented yet — still on the ink-model fallback)');
const fx = JSON.parse(readFileSync(root + 'test/fixtures/colorcms-lcms.json', 'utf8'));
const b = p => Math.round(p * 2.55);

function run(name, rows, fn, keys) {
  let bad = 0, worst = 0, worstRow = null;
  for (const [inp, exp] of rows) {
    const got = fn(inp);
    const err = Math.max(...exp.map((e, i) => Math.abs(e - got[i])));
    if (err > worst) { worst = err; worstRow = { inp, exp, got }; }
    if (err > TOL) bad++;
  }
  console.log(`${bad ? 'FAIL' : 'PASS'} ${name}: ${rows.length - bad}/${rows.length} within ±${TOL}, worst ${worst}`);
  if (bad) console.log('  worst:', JSON.stringify(worstRow));
  return bad === 0;
}

const a = run('CMYK -> sRGB (soft proof)', fx.cmykToRgb, ([c, m, y, k]) => {
  const o = C.softProof({ space: 'cmyk', c: c / 2.55, m: m / 2.55, y: y / 2.55, k: k / 2.55 }, 'coated');
  return [o.r, o.g, o.b];
});
const d = run('sRGB -> press CMYK', fx.rgbToCmyk, ([r, g, bl]) => {
  const o = C.rgbToPressCmyk({ r, g, b: bl }, 'coated');
  return [b(o.c), b(o.m), b(o.y), b(o.k)];
});
process.exit(a && d ? 0 : 1);
