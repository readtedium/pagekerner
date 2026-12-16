/** Colour-management unit checks: sRGB ICC round-trip, press soft proof, gamut. */
import { readFileSync } from 'fs';
import { ROOT as root } from './env.mjs';
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => { const b = readFileSync(root + u); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; };

const C = await import(root + 'src/core/colorcms.js');
C.initColorCms(readFileSync(root + 'vendor/icc/srgb-v4.icc'));
C.initPressCms(readFileSync(root + 'vendor/icc/jc2011coated.icc'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };
const near = (a, b, t) => Math.abs(a - b) <= t;

// sRGB white round-trips through XYZ (profile is D50-adapted).
const w = C.rgbToXyz({ r: 255, g: 255, b: 255 });
ok(near(w.x, 0.9642, 0.02) && near(w.y, 1.0, 0.02) && near(w.z, 0.8249, 0.03), 'white -> D50 XYZ');
const back = C.xyzToRgb(w);
ok(back.r === 255 && back.g === 255 && back.b === 255, 'XYZ -> white round-trip');

// Known-ish Lab for saturated red.
const lab = C.rgbToLab({ r: 255, g: 0, b: 0 });
ok(lab.L > 40 && lab.L < 65 && lab.a > 60 && lab.b > 40, `red Lab sane (${lab.L.toFixed(0)},${lab.a.toFixed(0)},${lab.b.toFixed(0)})`);

// Soft proof: pure cyan must NOT stay neon on the press.
const cyanProof = C.softProof({ space: 'cmyk', c: 100, m: 0, y: 0, k: 0 }, 'coated');
ok(cyanProof.r < 120 && cyanProof.g > 100 && cyanProof.b > 100, `cyan soft-proofs to teal (${cyanProof.r},${cyanProof.g},${cyanProof.b})`);

// Bright blue is out of the coated gamut; a muted navy is not.
ok(C.outOfGamut({ space: 'rgb', r: 0, g: 0, b: 255 }, 'coated') === true, 'pure blue out of gamut');
ok(C.outOfGamut({ space: 'cmyk', c: 76, m: 44, y: 0, k: 57 }, 'coated') === false, 'navy inside gamut');

// Blue soft-proofs to a muted press blue.
const blueProof = C.softProof({ space: 'rgb', r: 0, g: 0, b: 255 }, 'coated');
ok(blueProof.b < 200 && blueProof.r < 120, `blue soft-proofs muted (${blueProof.r},${blueProof.g},${blueProof.b})`);

// TAC respected by export conversion (CMYK channels are percent 0..100).
const cm = C.rgbToPressCmyk({ r: 0, g: 0, b: 255 }, 'coated');
ok(cm.c + cm.m + cm.y + cm.k <= 350 + 1e-6, `TAC respected (${(cm.c + cm.m + cm.y + cm.k).toFixed(2)}%)`);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
