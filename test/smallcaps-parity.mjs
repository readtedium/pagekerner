/**
 * Small caps against the real Typst compiler. For fonts with true small-cap glyphs the export uses
 * #smallcaps; for the rest it uses the #sc-synth helper. In both cases our shaper (which paints the
 * canvas and reserves line widths) must report the same word widths Typst measures.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';

import { ROOT as root, TYPST, work, skipAll, NEED_TYPST } from './env.mjs';
if (!TYPST) skipAll(NEED_TYPST);
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => {
  const b = readFileSync(root + u); const buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  return { ok: true, arrayBuffer: async () => buf, json: async () => JSON.parse(Buffer.from(buf).toString('utf8')), text: async () => Buffer.from(buf).toString('utf8') };
};
const { Fonts } = await import(pathToFileURL(root + 'src/render/fonts.js'));
const { loadFontManifest } = await import(pathToFileURL(root + 'src/export/engine.js'));
const { SC_SYNTH_DEF } = await import(pathToFileURL(root + 'src/export/typst.js'));
const { SMALLCAPS_SCALE } = await import(pathToFileURL(root + 'src/render/compose.js'));
await loadFontManifest();
await Fonts.load('vendor/fonts');

const DIR = work('verify-sc');
const SIZE = 20, TRACK = 0.8;
const WORDS = ['Volume', 'December', 'Issue', 'Quarterly', 'Typography'];
// [family, weight, expectation]
const CASES = [
  ['Libertinus Sans', 400, 'smcp'], ['Libertinus Serif', 400, 'smcp'], ['STIX Two Text', 400, 'smcp'],
  ['Montserrat', 400, 'smcp'], ['Manrope', 400, 'synth'], ['Besley', 400, 'synth'],
];

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

for (const [family, weight, kind] of CASES) {
  const has = Fonts.hasSmallCaps(family, weight, 'normal');
  ok(has === (kind === 'smcp'), `${family}: small-cap glyphs ${has ? 'found' : 'absent'} (expected ${kind === 'smcp' ? 'present' : 'absent'})`);
  const wrap = has ? 'smallcaps' : 'sc-synth';
  const body = WORDS.map((w, i) => `#context [#metadata(measure[#box[#${wrap}[${w}]]].width.pt()) <w${i}>]`).join('\n');
  writeFileSync(`${DIR}/t.typ`, `${SC_SYNTH_DEF}\n#set page(width: 400mm, height: 60mm)\n#set text(font: "${family}", size: ${SIZE}pt, weight: ${weight}, tracking: ${TRACK}pt)\n${body}\n`);
  const widths = WORDS.map((_, i) => JSON.parse(execFileSync(TYPST, ['eval', `query(<w${i}>).first().value`, '--in', `${DIR}/t.typ`, '--font-path', root + 'vendor/fonts'], { stdio: ['pipe', 'pipe', 'ignore'] }).toString()));
  const worst = WORDS.map((w, i) => {
    // Typst puts no tracking after the last glyph of a run; inside a paragraph every inter-word glyph
    // keeps its tracking, which is why the shaper counts it per glyph. Compare like with like.
    const mine = Fonts.shapeCaps(w, family, SIZE, weight, 'normal', { kerning: true, tracking: TRACK, scale: SMALLCAPS_SCALE }).width - (has ? TRACK : 0);
    return { w, mine, typst: widths[i], d: Math.abs(mine - widths[i]) };
  });
  const max = Math.max(...worst.map(x => x.d));
  ok(max < 0.05, `${family} (${kind}): widths match Typst, worst Δ ${max.toFixed(3)}pt  [${worst.map(x => `${x.w} ${x.mine.toFixed(2)}/${x.typst.toFixed(2)}`).join(', ')}]`);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
