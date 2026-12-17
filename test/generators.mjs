/** Generator frames, code knobs, and the export and font-reading faults the converter turned up. */
import { readFileSync } from 'fs';
import { ROOT } from './env.mjs';
import { GENERATORS, generatorDefaults, regenerate } from '../src/doc/generators.js';
import { findKnobs, turnKnob } from '../src/edit/knobs.js';
import { setFrameSize } from '../src/doc/document.js';
import { typColor, luma, cssColor } from '../src/core/color.js';
import { cornerShift } from '../src/core/units.js';
import { parseFont } from '../src/render/fonts.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m); } };

console.log('--- generators');
for (const [type, g] of Object.entries(GENERATORS)) {
  const f = { w: g.size.w, h: g.size.h, gen: { type, seed: 3, params: generatorDefaults(type) } };
  regenerate(f);
  const nums = f.path.cmds.flatMap(c => Object.values(c).filter(v => typeof v === 'number'));
  const again = regenerate(structuredClone(f));
  ok(f.path.cmds.length > 3 && nums.every(Number.isFinite) && JSON.stringify(again.path) === JSON.stringify(f.path), `${g.label} draws a path, the same one every time (${f.path.cmds.length} commands)`);
}
{
  const f = { w: 100, h: 100, gen: { type: 'halftone', seed: 1, params: { ...generatorDefaults('halftone'), cols: 10 } } };
  regenerate(f);
  const before = f.path.cmds.length;
  setFrameSize(f, 200, 100);
  ok(f.path.cmds.length !== before, 'resizing redraws a halftone instead of stretching its dots');
  f.gen.params.cols = 1e9;
  regenerate(f);
  ok(f.gen.params.cols === 200, 'a wild setting is held to its limit');
}

console.log('--- knobs');
{
  const code = '#let W = 148mm\n#let ink = luma(9)\n// #let ghost = 3\n#let dots(n: 20, r: 1.5pt) = { n }\n#dots(n: 95, r: 2pt)\n#text(size: 9pt)[a]\n';
  const knobs = findKnobs(code);
  ok(knobs.map(k => `${k.name}=${k.value}${k.unit}`).join(' ') === 'W=148mm ink=9 n=20 r=1.5pt n=95 r=2pt', 'finds constants, defaults and calls of the document\u2019s own functions, not comments or built-ins');
  ok(turnKnob(code, knobs[4], 40).includes('#dots(n: 40, r: 2pt)'), 'turning a knob changes just that number');
}

console.log('--- faults found along the way');
ok(typColor(luma(40)) === 'luma(102)' && typColor(luma(15.69)) === 'luma(40)' && typColor(luma(15.9)) === 'luma(15.9%)', 'a grey is never written as a decimal, which Typst reads as white');
ok(typColor({ ...luma(0), a: 0.05 }) === 'luma(0).transparentize(95%)' && cssColor({ ...luma(0), a: 0.5 }).endsWith(',0.5)'), 'see-through colours stay see-through');
{
  const { dx, dy } = cornerShift(40, 10, 90);
  ok(Math.abs(dx - 25) < 1e-9 && Math.abs(dy + 15) < 1e-9, 'a turned frame is placed so it turns about its centre');
}
{
  const read = (f) => { const b = readFileSync(ROOT + 'vendor/' + f); return parseFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const mono = read('fonts-extra/DejaVuSansMono.ttf');
  ok(mono.glyphs.get(83).adv === mono.glyphs.get(77).adv && mono.glyphs.get(83).adv !== mono.unitsPerEm / 2, 'every letter of a monospaced TrueType font has its real width');
  ok(mono.capHeight > mono.unitsPerEm * 0.7, 'a font with no stated cap height gets one in its own units');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
