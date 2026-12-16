/**
 * Paint/measure agreement. The canvas paints tracked or small-caps text glyph by glyph from
 * Fonts.shape(); the composer reserves each word's width with Fonts.measure(). If the two
 * disagree, words paint narrower than their slot and show gaps (regression: "VOL UME").
 */
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
const root = new URL('../', import.meta.url).pathname;
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => { const b = readFileSync(root + u); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()) }; };
const { Fonts } = await import(pathToFileURL(root + 'src/render/fonts.js'));
await Fonts.load();

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

const cases = [
  ['Libertinus Sans', 7.02, 0.8, 'VOLUME'], ['Libertinus Sans', 7.02, 0.8, 'DECEMBER'], ['Libertinus Sans', 7.02, 0.8, 'ISSUE'],
  ['Libertinus Serif', 10, 0, 'AVATAR To'], ['Work Sans', 26, -0.3, 'Quarterly Review'], ['Libertinus Serif', 10, 1.5, 'Typography'],
];
for (const [fam, size, tracking, text] of cases) {
  const opts = { kerning: true, tracking };
  const measured = Fonts.measure(text, fam, size, 400, 'normal', opts);
  const shaped = Fonts.shape(text, fam, size, 400, 'normal', opts);
  ok(Math.abs(shaped.width - measured) < 1e-6, `${fam} ${size}pt tracking ${tracking}: shaped width ${shaped.width.toFixed(3)} = measured ${measured.toFixed(3)}`);
  // The painter places glyph i at g.x; the last glyph must end where the measured width says.
  const last = shaped.glyphs[shaped.glyphs.length - 1];
  ok(Math.abs(last.x + last.adv - measured) < 1e-6, `  glyph positions end at the measured width (${text})`);
  if (tracking) {
    const noTrack = Fonts.shape(text, fam, size, 400, 'normal', { kerning: true, tracking: 0 });
    ok(Math.abs((shaped.width - noTrack.width) - tracking * [...text].length) < 1e-6, `  tracking contributes ${tracking}pt per glyph to positions`);
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
