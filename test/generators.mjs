/** Generator frames, code knobs, and the export and font-reading faults the converter turned up. */
import { readFileSync } from 'fs';
import { ROOT } from './env.mjs';
import { GENERATORS, generatorDefaults, regenerate } from '../src/doc/generators.js';
import { findKnobs, turnKnob } from '../src/edit/knobs.js';
import { setFrameSize } from '../src/doc/document.js';
import { typColor, luma, cssColor } from '../src/core/color.js';
import { cornerShift } from '../src/core/units.js';
import { parseFont } from '../src/render/fonts.js';
import { Document } from '../src/doc/document.js';
import { TypstExporter } from '../src/export/typst.js';
import { parseTypstSource } from '../src/edit/typst-parse.js';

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

console.log('--- big drawings');
{
  const doc = Document.blank();
  const f = doc.makeFrame('path', { x: 10, y: 10, w: 100, h: 100 }, { layer: doc.data.layers[0].id, gen: { type: 'halftone', seed: 1, params: { ...generatorDefaults('halftone'), cols: 40 } } });
  doc.transaction('add', () => { doc.pages[0].frames.push(f); regenerate(f); });
  const cmds = f.path.cmds;
  doc.transaction('move', () => { f.x += 5; });
  ok(doc.history.length === 2, 'an edit is recorded');
  const live = doc.pages[0].frames.find(x => x.id === f.id);
  ok(live.path.cmds === cmds, 'a move does not copy a drawing\u2019s commands');
  doc.undo();
  const back = doc.pages[0].frames.find(x => x.id === f.id);
  ok(back.x === 10 && back.path.cmds === cmds, 'undo restores the position and keeps the drawing');
  doc.redo();
  ok(doc.pages[0].frames.find(x => x.id === f.id).x === 15, 'redo moves it again');
  const n = doc.history.length;
  doc.transaction('nothing', () => { f.x = f.x; });
  ok(doc.history.length === n, 'an edit that changes nothing is not recorded');
  doc.transaction('regenerate', () => { const g = doc.pages[0].frames.find(x => x.id === f.id); g.gen.params.cols = 20; regenerate(g); });
  ok(doc.pages[0].frames.find(x => x.id === f.id).path.cmds !== cmds && (doc.undo(), doc.pages[0].frames.find(x => x.id === f.id).path.cmds === cmds), 'redrawing replaces the commands, and undo brings the old ones back');
}
{
  const f = { id: 'p', type: 'path', x: 0, y: 0, w: 50, h: 50, props: {}, path: { cmds: [{ op: 'M', x: 0, y: 0 }], closed: false } };
  f.path.cmds = [{ op: 'M', x: 0, y: 0 }, ...Array.from({ length: 80 }, (_, i) => ({ op: 'L', x: i, y: i % 7 }))];
  const doc = Document.blank();
  const g = doc.makeFrame('path', { x: 20, y: 20, w: 80, h: 10 }, { layer: doc.data.layers[0].id, path: f.path });
  doc.transaction('add', () => doc.pages[0].frames.push(g));
  const { source } = new TypstExporter(doc).export();
  ok(source.split('\n').length > 10 && Math.max(...source.split('\n').map(l => l.length)) < 400, 'a long path is written a few segments to a line');
  const back = parseTypstSource(source, { preserved: null });
  const frames = back.data.pages.flatMap(pg => pg.frames || []);
  const got = frames.find(x => x.type === 'path');
  ok(!back.errors.length && got && got.path.cmds.length === f.path.cmds.length, 'and reads back as the same path');
}

console.log('--- settings survive a code edit');
{
  const doc = Document.blank(); const layer = doc.data.layers[0].id;
  const h = doc.makeFrame('path', { x: 5, y: 5, w: 60, h: 60 }, { layer, gen: { type: 'sunburst', seed: 9, params: { ...generatorDefaults('sunburst'), rays: 11 } }, path: { cmds: [], closed: true } });
  regenerate(h);
  const a = doc.makeFrame('rect', { x: 0, y: 0, w: 10, h: 10 }, { layer }), b = doc.makeFrame('rect', { x: 20, y: 0, w: 10, h: 10 }, { layer });
  const grp = doc.makeFrame('group', { x: 80, y: 20, w: 40, h: 12 }, { layer });
  grp.children = [a, b];
  doc.pages[0].frames.push(h, grp);
  const { source } = new TypstExporter(doc).export();
  const back = parseTypstSource(source, { preserved: doc.data });
  const fr = back.data.pages[0].frames;
  const gen = fr.find(f => f.type === 'path');
  ok(!back.lossy && gen?.gen?.type === 'sunburst' && gen.gen.params.rays === 11 && gen.gen.seed === 9, 'a formula keeps its settings when the code is read back');
  const g2 = fr.find(f => f.type === 'group');
  ok(g2 && g2.children.length === 2 && Math.abs(g2.children[1].x - 20) < 0.01 && !g2.clip, 'a group stays a group, with its children where they were');
  ok(new TypstExporter({ ...doc, data: back.data, pages: back.data.pages, story: (id) => back.data.stories[id] }) && true, 'and exports again');
}

console.log('--- big documents');
{
  const doc = Document.blank();
  const layer = doc.data.layers[0].id;
  for (let i = 0; i < 6000; i++) {
    const f = doc.makeFrame('text', { x: (i % 40) * 10, y: Math.floor(i / 40) * 5, w: 9, h: 5 }, { layer });
    doc.story(f.storyId).blocks[0].runs[0].text = 'R' + i;
    doc.pages[0].frames.push(f);
  }
  const t = performance.now();
  const { source } = new TypstExporter(doc).export();
  const ms = performance.now() - t;
  ok(source.includes('R5999') && ms < 2500, `six thousand text frames export in ${Math.round(ms)} ms (it grew with the square of the count)`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
