/**
 * Round-trip suite: export a feature-rich document → parse the emitted source
 * → compare geometry, text and styles against the original; then compile the
 * round-tripped source with the real Typst compiler. Also checks bad-input
 * degradation (errors/warnings instead of crashes).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';

import { ROOT as root, TYPST, work } from './env.mjs';
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => {
  const b = readFileSync(root + u);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()) };
};

const F = await import(pathToFileURL(root + 'src/render/fonts.js')); await F.Fonts.load();
const D = await import(pathToFileURL(root + 'src/doc/document.js'));
const Document0 = D.Document;
const E = await import(pathToFileURL(root + 'src/export/typst.js'));
const P = await import(pathToFileURL(root + 'src/edit/typst-parse.js'));
const COL = await import(pathToFileURL(root + 'src/core/color.js'));

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  PASS ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

// A real, minimal 1x1 PNG so the compile step can decode the asset.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/* ---------------- build a feature-rich document ---------------- */

const doc = new D.Document();
doc.data.meta.title = 'Round-trip Test';
doc.data.meta.author = 'Tester';
const page = doc.pages[0];
const cr = doc.contentRect(page);

doc.transaction('build', () => {
  // Custom paragraph + character styles (lowercase names survive fnName).
  doc.data.paraStyles.push({ id: 'ps_head', name: 'head', basedOn: null,
    attrs: { align: 'justify', leading: 1, leadingMode: 'em', firstIndent: 0, hyphenate: true, charAttrs: { size: 14 } }, nextStyle: null });
  doc.data.charStyles.push({ id: 'cs_bold', name: 'bold', basedOn: null,
    attrs: { size: 12, weight: 700 }, nextStyle: null });

  // Text frame: heading block with label + decorated runs with edge spaces.
  const t1 = doc.makeFrame('text', { x: cr.x, y: cr.y, w: 400, h: 80 });
  const s1 = doc.story(t1.storyId);
  s1.blocks = [
    { id: 'b1', paraStyle: 'ps_head', paraOverrides: { outlineLevel: 1 },
      runs: [{ id: 'r1', text: 'Section One', charStyle: null, attrs: { font: 'Work Sans', size: 14 } }],
      label: 'sec1', footnoteRefs: [] },
    { id: 'b2', paraStyle: doc.data.paraStyles[0].id, paraOverrides: {},
      runs: [
        { id: 'r2', text: 'plain ', charStyle: null, attrs: { font: 'Libertinus Serif', size: 10 } },
        { id: 'r3', text: 'underlined', charStyle: null, attrs: { underline: true } },
        { id: 'r4', text: ' struck', charStyle: 'cs_bold', attrs: {} },
      ], label: null, footnoteRefs: [] },
  ];
  doc.addFrame(page.id, t1);

  // Polygon (extent matches w/h exactly).
  doc.addFrame(page.id, doc.makeFrame('polygon', { x: cr.x + 10, y: cr.y + 120, w: 60, h: 40 },
    { points: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 30, y: 40 }], props: { fill: COL.hexToRgb('#e94f37') } }));

  // Path: all control points inside [0,80]x[0,40] so the bezier extent
  // equals the frame w/h and the comparison is exact.
  doc.addFrame(page.id, doc.makeFrame('path', { x: cr.x + 100, y: cr.y + 120, w: 80, h: 40 },
    { path: { cmds: [
      { op: 'M', x: 0, y: 0 },
      { op: 'L', x: 80, y: 0 },
      { op: 'C', x1: 50, y1: 40, x2: 30, y2: 40, x: 60, y: 40 },
      { op: 'Z' },
    ], closed: true }, props: { stroke: COL.cmyk(0, 0, 0, 100), strokeWeight: 1 } }));

  // Line with dash.
  doc.addFrame(page.id, doc.makeFrame('line', { x: cr.x + 200, y: cr.y + 120, w: 50, h: 30 },
    { line: { x1: 0, y1: 0, x2: 50, y2: 30 }, props: { stroke: COL.cmyk(0, 0, 0, 100), strokeWeight: 0.75, dash: 'dashed' } }));

  // Image with a real asset.
  const aid = 'img-rt01';
  doc.data.assets[aid] = { id: aid, name: 'dot.png', mime: 'image/png', data: PNG, w: 1, h: 1, ppi: 72 };
  doc.addFrame(page.id, doc.makeFrame('image', { x: cr.x + 150, y: cr.y + 200, w: 100, h: 50 },
    { assetId: aid, image: { fit: 'cover', alt: 'Dot' } }));
});

// A table with header, body and footer so the round-trip covers cell placement.
{
  const page = doc.pages[0], cr = doc.contentRect(page);
  const tb = { ...D.defaultTable(), rows: 4, cols: 3, headerRows: 1, footerRows: 1,
    cells: { '0,0': { text: 'Q' }, '0,1': { text: 'Rev' }, '0,2': { text: 'Gr' }, '1,0': { text: 'Q3' }, '1,1': { text: '1.2' }, '1,2': { text: '8%' },
      '2,0': { text: 'Q4' }, '2,1': { text: '1.4' }, '2,2': { text: '13%' }, '3,0': { text: 'Sum' }, '3,1': { text: '2.6' }, '3,2': { text: '21%' } } };
  const tf = doc.makeFrame('table', { x: cr.x, y: cr.y + 300, w: 200, h: 88 }, {});
  tf.table = tb;
  doc.addFrame(page.id, tf);
}

const ex = new E.TypstExporter(doc);
const { source, warnings: exportWarnings } = ex.export();

/* ---------------- parse and compare ---------------- */

console.log('--- export → parse round-trip');
ok(exportWarnings.length === 0, `export emitted 0 warnings (got ${exportWarnings.length})`);
const res = P.parseTypstSource(source, { preserved: doc.data });
ok(res.errors.length === 0, `parse errors: 0 (got ${res.errors.length}${res.errors.length ? ': ' + res.errors.map(e => e.message).join(' | ') : ''})`);
ok(res.warnings.length === 0, `parse warnings: 0 (got ${res.warnings.length}${res.warnings.length ? ': ' + res.warnings.map(w => w.message).join(' | ') : ''})`);

const d = res.data;
ok(d.pages.length === 1, `pages: 1 (got ${d.pages.length})`);
ok(d.spreads?.length === 1, `spreads rebuilt: 1 (got ${d.spreads?.length ?? 0})`);

const orig = doc.pages[0].frames;
const parsed = d.pages[0].frames;
ok(parsed.length === orig.length, `frames: ${orig.length} (got ${parsed.length})`);

// Match frames by type in emission order.
const byType = new Map();
for (const f of orig) { if (!byType.has(f.type)) byType.set(f.type, []); byType.get(f.type).push(f); }
for (const f of parsed) {
  const pool = byType.get(f.type) || [];
  const match = pool.shift();
  if (!match) { ok(false, `no original ${f.type} frame to match`); continue; }
  ok(near(f.x, match.x) && near(f.y, match.y), `${f.type} position (${f.x},${f.y}) ≈ (${match.x},${match.y})`);
  ok(near(f.w, match.w) && near(f.h, match.h), `${f.type} size (${f.w}x${f.h}) ≈ (${match.w}x${match.h})`);
  if (f.type === 'polygon') {
    ok(JSON.stringify(f.points) === JSON.stringify(match.points), 'polygon points exact');
  }
  if (f.type === 'path') {
    ok(JSON.stringify(f.path.cmds) === JSON.stringify(match.path.cmds), 'path cmds exact');
    ok(f.path.closed === match.path.closed, 'path closed flag');
  }
  if (f.type === 'line') {
    ok(near(f.line.x1, match.line.x1) && near(f.line.y1, match.line.y1) && near(f.line.x2, match.line.x2) && near(f.line.y2, match.line.y2), 'line endpoints exact');
  }
  if (f.type === 'image') {
    ok(f.assetId === match.assetId, `image assetId ${f.assetId} === ${match.assetId}`);
  }
  if (f.type === 'text') {
    const st = d.stories[f.storyId];
    ok(!!st, 'text frame story linked');
    if (st) {
      const os = doc.story(match.storyId);
      ok(st.blocks.length === os.blocks.length, `story blocks: ${os.blocks.length} (got ${st.blocks.length})`);
      for (let bi = 0; bi < Math.min(st.blocks.length, os.blocks.length); bi++) {
        const pb = st.blocks[bi], ob = os.blocks[bi];
        ok(pb.runs.map(r => r.text).join('') === ob.runs.map(r => r.text).join(''), `block ${bi} run text verbatim ("${pb.runs.map(r => r.text).join('|')}" vs "${ob.runs.map(r => r.text).join('|')}")`);
        ok(pb.label === ob.label, `block ${bi} label ${pb.label} === ${ob.label}`);
        ok((pb.paraOverrides.outlineLevel ?? 0) === (ob.paraOverrides.outlineLevel ?? 0), `block ${bi} outline level`);
        const pu = pb.runs.find(r => r.attrs.underline), ou = ob.runs.find(r => r.attrs.underline);
        ok(!!pu === !!ou, `block ${bi} underline run preserved`);
        const ps = pb.runs.find(r => r.attrs.strike), os2 = ob.runs.find(r => r.attrs.strike);
        ok(!!ps === !!os2, `block ${bi} strike run preserved`);
      }
    }
  }
}

// Styles: custom names recoverable (fnName lowercases, so compare lowercase).
const ps = d.paraStyles.find(s => s.name.toLowerCase() === 'head');
ok(!!ps && ps.attrs.align === 'justify', 'para style "head" recovered with justify');
ok(!!ps && near(ps.attrs.leading, 1), 'para style "head" leading 1em');
const cs = d.charStyles.find(s => s.name.toLowerCase() === 'bold');
ok(!!cs && cs.attrs.weight === 700, 'char style "bold" recovered with weight 700');
ok(!!cs && near(cs.attrs.size, 12), 'char style "bold" size 12');
ok(d.charStyles.filter(s => s.name.toLowerCase() === 'bold').length === 1, 'char style "bold" not duplicated');

/* ---------------- compile the round-tripped source ---------------- */

console.log('--- compile round-tripped source');
const dir = work('verify/rt-parse');
mkdirSync(dir + '/assets', { recursive: true });
writeFileSync(dir + '/doc.typ', source);
for (const a of Object.values(doc.data.assets)) {
  const ext = (a.mime || '').includes('png') ? 'png' : 'bin';
  writeFileSync(`${dir}/assets/${a.id}.${ext}`, Buffer.from(a.data, 'base64'));
}
if (!TYPST) console.log('  SKIP compile check — native Typst CLI not found (set TYPST_BIN or put typst on PATH)');
else try {
  execFileSync(TYPST, ['compile', '--font-path', root + 'vendor/fonts', dir + '/doc.typ', dir + '/doc.pdf'], { stdio: 'pipe' });
  ok(existsSync(dir + '/doc.pdf'), 'round-tripped source compiles with native typst');
} catch (e) {
  ok(false, 'round-tripped source compiles: ' + (e.stderr?.toString() || e.message).slice(0, 400));
}

/* ---------------- bad-input degradation ---------------- */

console.log('--- bad inputs degrade, never throw');
{
  const r1 = P.parseTypstSource('#place(top + left, dx: 10pt)[#box(width: 50pt');
  ok(typeof r1 === 'object' && r1.data && Array.isArray(r1.errors), 'unbalanced bracket returns diagnostics, does not throw');
}
{
  const r2 = P.parseTypstSource('');
  ok(r2.errors.length === 0, 'empty source: no errors');
  ok(r2.warnings.some(w => /flow-mode/i.test(w.message)), 'empty source: flow-mode warning');
  ok(r2.data.pages.length === doc.pages.length, 'empty source: pages preserved from blank data');
}
{
  const r3 = P.parseTypstSource('#let myhelper(x) = { 1 + x }\n#set page(width: 100pt, height: 100pt, margin: 0pt)\n#block(width: 100pt, height: 100pt, inset: 0pt, above: 0pt, below: 0pt)[#place(top + left, dx: 5pt, dy: 5pt)[#rect(width: 20pt, height: 20pt)]]');
  ok(r3.errors.length === 0 && r3.warnings.length === 0, 'plain helper function skipped silently');
  ok(r3.data.pages.length === 1, 'helper + valid container parses to 1 page');
}
{
  const r4 = P.parseTypstSource('#let ps-broken-12ab(body) = { set par(justify: ');
  ok(r4.warnings.some(w => /could not be parsed/.test(w.message)), 'broken style-prefixed #let warns');
}
{
  const r5 = P.parseTypstSource('just some prose with no constructs at all');
  ok(r5.errors.length === 0, 'stray prose: no errors');
  ok(r5.warnings.length > 0, 'stray prose: warned');
}

/* ---------------- table shape survives repeated edits ---------------- */

console.log('--- table round-trip keeps its exact shape');
{
  const origT = orig.find(f => f.type === 'table')?.table;
  const parsedT = parsed.find(f => f.type === 'table')?.table;
  if (origT && parsedT) {
    ok(parsedT.rows === origT.rows && parsedT.cols === origT.cols, `table shape ${parsedT.rows}x${parsedT.cols} === ${origT.rows}x${origT.cols}`);
    ok(parsedT.headerRows === origT.headerRows, `header rows ${parsedT.headerRows} === ${origT.headerRows}`);
    const keys = k => Object.keys(k.cells || {}).filter(x => (k.cells[x].text ?? '') !== '').sort().join('|');
    ok(keys(parsedT) === keys(origT), 'non-empty cells land in the same positions');
    // Re-export the parsed doc and parse again: must be a fixed point.
    const doc2 = new D.Document(res.data);
    const again = P.parseTypstSource(new E.TypstExporter(doc2).export().source, { preserved: doc2.data });
    const t3 = again.data.pages[0].frames.find(f => f.type === 'table')?.table;
    ok(t3 && t3.rows === origT.rows && keys(t3) === keys(origT), 'second round-trip is unchanged (no growth)');
  } else ok(false, 'sample document has a table');
}
{
  // Hand-written source: named args, header(repeat: true), body, footer.
  const src = '#set page(width: 200pt, height: 200pt, margin: 0pt)\n#block(width: 200pt, height: 200pt, inset: 0pt, above: 0pt, below: 0pt)[#place(top + left, dx: 0pt, dy: 0pt)[#box(width: 180pt)[#table(columns: (50%, 50%), stroke: 0.5pt + black, inset: 4pt,\n  table.header(repeat: true, [A], [B]),\n  [1], [2],\n  [3], [4],\n  table.footer(repeat: true, [x], [y])\n)]]]';
  const r = P.parseTypstSource(src);
  const t = r.data.pages[0]?.frames.find(f => f.type === 'table')?.table;
  ok(t && t.cols === 2 && t.rows === 4 && t.headerRows === 1 && t.footerRows === 1, `header+2 body+footer = 4 rows (got ${t?.rows}x${t?.cols}, header ${t?.headerRows}, footer ${t?.footerRows})`);
  ok(t?.cells['0,0']?.text === 'A' && t?.cells['1,1']?.text === '2' && t?.cells['3,1']?.text === 'y', 'cells hold their own text (nothing shifted)');
  const src2 = src.replace('[3], [4],', '[3], [4],\n  [5], [6],');
  const t2 = P.parseTypstSource(src2).data.pages[0]?.frames.find(f => f.type === 'table')?.table;
  ok(t2?.rows === 5, `adding one body row adds exactly one row (got ${t2?.rows})`);
}

/* ---------------- styles: link survives the code round-trip ---------------- */

console.log('--- style linkage round-trip + lock-in');
{
  const S = await import(pathToFileURL(root + 'src/doc/styles.js'));
  const d0 = new D.Document(); // blank doc
  const accent = COL.cmyk(76, 44, 0, 57);
  const st = { id: 'ps_head', name: 'Head', basedOn: null, nextStyle: null,
    attrs: { align: 'left', leading: 0.4, spaceAfter: 8, charAttrs: { font: 'Work Sans', size: 26, weight: 700, fill: accent } } };
  d0.data.paraStyles.push(st);
  const mk = (runs) => ({ id: 'b' + Math.random(), paraStyle: 'ps_head', paraOverrides: {}, runs: runs.map((r, i) => ({ id: 'r' + i, charStyle: null, attrs: {}, ...r })) });
  const page = d0.pages[0], cr = d0.contentRect(page);
  const f = d0.makeFrame('text', { x: cr.x, y: cr.y, w: 300, h: 100 }, {});
  d0.story(f.storyId).blocks = [mk([{ text: 'Plain heading' }]), mk([{ text: 'Big ', attrs: {} }, { text: 'italic', attrs: { style: 'italic' } }])];
  d0.addFrame(page.id, f);

  const resolved = (doc, b, i = 0) => doc.runChar(b, b.runs[i]);
  ok(resolved(d0, d0.story(f.storyId).blocks[0]).font === 'Work Sans' && resolved(d0, d0.story(f.storyId).blocks[0]).size === 26, 'style charAttrs drive the run (font Lato, 26pt)');

  const src = new E.TypstExporter(d0).export().source;
  ok(/\/\/ style: Head/.test(src), 'exported source marks paragraphs with their style');
  const r1 = P.parseTypstSource(src, { preserved: d0.data });
  const d1 = new D.Document(r1.data);
  const tf = r1.data.pages[0].frames.find(x => x.type === 'text');
  const bl = d1.story(tf.storyId).blocks;
  ok(bl.every(b => b.paraStyle === 'ps_head'), 'paragraphs keep their style after re-import');
  ok(bl[0].runs.every(r => !('font' in (r.attrs || {})) && !('size' in (r.attrs || {}))), 'runs inherit font/size (no per-run copies)');
  ok(bl[1].runs[1].attrs.style === 'italic' && resolved(d1, bl[1], 1).font === 'Work Sans', 'real inline emphasis survives; font still from style');
  ok(Object.keys(bl[0].paraOverrides).length === 0, `no spurious paragraph overrides (${JSON.stringify(bl[0].paraOverrides)})`);

  // Editing the style now restyles the page — the point of a no-code mode.
  d1.data.paraStyles.find(x => x.id === 'ps_head').attrs.charAttrs.font = 'Libertinus Serif';
  ok(resolved(d1, bl[0]).font === 'Libertinus Serif' && resolved(d1, bl[1], 1).font === 'Libertinus Serif', 'editing the style restyles every paragraph using it');

  // An edit made in the code (one run overridden) stays an override.
  const edited = src.replace(/size: [\d.]+(mm|pt)/g, 'size: 30pt');
  const r2 = P.parseTypstSource(edited, { preserved: d0.data });
  const d2 = new D.Document(r2.data);
  const b2 = d2.story(r2.data.pages[0].frames.find(x => x.type === 'text').storyId).blocks;
  ok(b2.every(b => resolved(d2, b).size === 30), 'a size typed in the code is honoured');

  // The style's *definition* in the source is the single place its look lives.
  ok(/#let ps-head-head\(body\) = \{[^}]*font: "Work Sans"[^}]*size: [\d.]+(pt|mm)/.test(src), 'the style function carries the full look (font + size)');
  ok(/#ps-head-head\[/.test(src) && !/#text\(font: "Work Sans"/.test(src), 'paragraphs call the style; runs do not repeat its font');
  const defEdited = src.replace(/(#let ps-head-head[^}]*?)font: "Work Sans"/, '$1font: "Besley"').replace(/(#let ps-head-head[^}]*?)size: [\d.]+(pt|mm)/, '$1size: 40pt');
  const rd = P.parseTypstSource(defEdited, { preserved: d0.data });
  const dd = new D.Document(rd.data);
  const bd = dd.story(rd.data.pages[0].frames.find(x => x.type === 'text').storyId).blocks;
  const sd = rd.data.paraStyles.find(x => x.id === 'ps_head');
  ok(sd.attrs.charAttrs.font === 'Besley' && sd.attrs.charAttrs.size === 40, `editing the style definition in the code updates the style (${sd.attrs.charAttrs.font} ${sd.attrs.charAttrs.size}pt)`);
  ok(bd.every(b => resolved(dd, b).font === 'Besley' && resolved(dd, b).size === 40), 'every paragraph using that style follows the edit');
  ok(rd.data.paraStyles.length === d0.data.paraStyles.length, 'editing a definition creates no duplicate styles');
  ok(bd[1].runs[1].attrs.style === 'italic', 'inline emphasis is untouched by a definition edit');

  // Fixed point: export -> parse -> export reproduces the source exactly (nothing drifts between views).
  const d1b = new D.Document(P.parseTypstSource(src, { preserved: d0.data }).data);
  const src1b = new E.TypstExporter(d1b).export().source;
  // (Page numbering is a separate, known re-import gap: `numbering: "1"` returns as `none`.)
  const norm = t => t;   // strict: page numbering round-trips now, so no line is exempt
  ok(norm(src1b) === norm(src), 'export -> parse -> export is a fixed point (styles, runs, paragraphs unchanged)');
  if (norm(src1b) !== norm(src)) { const a = norm(src).split('\n'), b2 = norm(src1b).split('\n'); const i = a.findIndex((l, k) => l !== b2[k]); console.log('    first difference at line', i + 1, '\n      was:', a[i], '\n      now:', b2[i]); }

  // lockIn: a paragraph that overrides everything is folded into a style.
  const d3 = new D.Document();
  const st3 = { id: 'ps_new', name: 'New', basedOn: null, nextStyle: null, attrs: {} };
  d3.data.paraStyles.push(st3);
  const f3 = d3.makeFrame('text', { x: 0, y: 0, w: 200, h: 50 }, {});
  const blk3 = { id: 'b3', paraStyle: d3.data.paraStyles[0].id, paraOverrides: { align: 'center', spaceAfter: 9 }, runs: [
    { id: 'a', text: 'Hello big world ', charStyle: null, attrs: { font: 'Work Sans', size: 14, weight: 400 } },
    { id: 'b', text: 'bold', charStyle: null, attrs: { font: 'Work Sans', size: 14, weight: 700 } }] };
  d3.story(f3.storyId).blocks = [blk3];
  S.lockIn(d3, blk3, st3);
  ok(st3.attrs.charAttrs.font === 'Work Sans' && st3.attrs.charAttrs.size === 14 && st3.attrs.charAttrs.weight === 400, 'lockIn adopts the dominant look (Lato 14, regular)');
  ok(st3.attrs.align === 'center' && st3.attrs.spaceAfter === 9 && blk3.paraStyle === 'ps_new', 'lockIn adopts paragraph settings and relinks the block');
  ok(!('font' in blk3.runs[0].attrs) && blk3.runs[1].attrs.weight === 700 && !('size' in blk3.runs[1].attrs), 'redundant overrides removed; the bold run keeps only its emphasis');
  ok(S.overrideCount(d3, 'ps_new') === 0, 'no overrides remain after lock-in');
  d3.story(f3.storyId).blocks[0].runs[0].attrs.size = 20;
  ok(S.overrideCount(d3, 'ps_new') === 1, 'a departing run is counted as an override');
  ok(S.followStyle(d3, 'ps_new') === 1 && d3.runChar(blk3, blk3.runs[0]).size === 14, 'followStyle pulls overrides back to the style');
}

/* ---------------- gradients survive a re-import ---------------- */
{
  console.log('── gradients ──');
  const head = '#set page(width: 200pt, height: 200pt, margin: 0pt)\n#block(width: 200pt, height: 200pt, inset: 0pt, above: 0pt, below: 0pt)[';
  const mk = (fill) => head + `#place(top + left, dx: 10pt, dy: 10pt)[#rect(width: 80pt, height: 50pt, fill: ${fill}, stroke: none)]]`;
  const g = (type, extra = '') => `gradient.${type}(${extra}(rgb(255, 0, 0), 0%), (rgb(0, 0, 255), 100%))`;
  for (const [type, extra] of [['linear', 'angle: 45deg, '], ['radial', ''], ['conic', 'angle: 90deg, ']]) {
    const r = P.parseTypstSource(mk(g(type, extra)));
    const f = r.data.pages[0].frames.find(x => x.type === 'rect');
    ok(f?.props.gradient?.type === type && f.props.gradient.stops.length === 2 && f.props.fill.space === 'none',
      `${type} gradient fill becomes props.gradient (fill none), not a bogus fill`);
  }
  const plain = P.parseTypstSource(mk('rgb(10, 20, 30)')).data.pages[0].frames.find(x => x.type === 'rect');
  ok(!plain.props.gradient && plain.props.fill.space === 'rgb', 'a plain colour leaves no gradient behind');
  // A gradient where only a colour makes sense (a style's text fill) must not corrupt the style.
  const gradFill = 'gradient.linear(angle: 0deg, (rgb(255, 0, 0), 0%), (rgb(0, 0, 255), 100%))';
  const bodyDef = /(#let ps-[^\n]*\n(?:[^\n]*\n)*?\s*set text\([^\n]*?fill: )(?:cmyk|rgb|luma)\([^)]*\)/.exec(source);
  ok(!!bodyDef, "found a style definition with a text fill in the exported source");
  if (bodyDef) {
    const t = P.parseTypstSource(source.replace(bodyDef[0], bodyDef[1] + gradFill), { preserved: doc.data });
    const bad = t.data.paraStyles.filter(st => st.attrs?.charAttrs?.fill && !st.attrs.charAttrs.fill.space);
    ok(bad.length === 0, 'gradient in a style text fill never becomes a colour object without a space');
  }
}

/* ---------------- master pages survive a code round trip ---------------- */
{
  console.log('── master pages ──');
  const md = new D.Document();
  const m1 = md.data.masters[0];
  md.data.masters.push({ id: 'm_b', name: 'B-Master', prefix: 'B', basedOn: null, frames: [], showMasterItems: true, overrides: [] });
  const mb = md.data.masters[1];
  md.transaction('masters', () => {
    const rule = md.makeFrame('line', { x: 56, y: 40, w: 480, h: 0 }); rule.id = 'mf_rule';
    const head = md.makeFrame('rect', { x: 56, y: 20, w: 120, h: 12 }); head.id = 'mf_head';
    head.props.fill = COL.cmyk(0, 100, 100, 0); head.props.stroke = COL.NONE;
    m1.frames.push(rule, head);
    const foot = md.makeFrame('rect', { x: 56, y: 800, w: 480, h: 6 }); foot.id = 'mf_foot';
    foot.props.fill = COL.cmyk(100, 0, 0, 0); foot.props.stroke = COL.NONE;
    mb.frames.push(foot);
    md.addPage(); md.addPage();
    md.pages[1].master = 'm_b';                       // page 2 uses the B master
    md.pages[2].guides.push({ orientation: 'h', at: 100 });
    md.pages[0].guides.push({ orientation: 'v', at: 200 });
    const body = md.makeFrame('rect', { x: 100, y: 100, w: 50, h: 50 }); body.props.fill = COL.cmyk(0, 0, 100, 0);
    md.addFrame(md.pages[0].id, body);
  });
  const pageIds = md.pages.map(p => p.id);
  const exp = () => new E.TypstExporter(md, {}).export().source;
  const src = exp();
  ok(/\/\/ pk: master-links/.test(src), 'export carries the master-links header marker');
  ok((src.match(/\/\/ pk: master=/g) || []).length === 5, `master items are marked on each page that shows them (${(src.match(/\/\/ pk: master=/g) || []).length}: 2 + 1 + 2 + ...)`.replace('2 + 1 + 2 + ...', 'page1: 2, page2: 1, page3: 2'));

  const r1 = P.parseTypstSource(src, { preserved: md.data });
  const d1 = r1.data;
  ok(r1.errors.length === 0 && r1.warnings.length === 0, `no diagnostics (${r1.warnings.map(w => w.message).join('; ')})`);
  ok(d1.masters[0].frames.length === 2 && d1.masters[1].frames.length === 1, 'masters keep their items (not emptied)');
  ok(d1.pages.map(p => p.frames.length).join() === '1,0,0', `pages hold only their own content, no flattened master copies (${d1.pages.map(p => p.frames.length)})`);
  ok(d1.pages.map(p => p.master).join() === ['m_b'].reduce((a) => `${m1.id},m_b,${m1.id}`, ''), `each page keeps its own master (${d1.pages.map(p => p.master === m1.id ? 'A' : p.master)})`);
  ok(d1.pages.map(p => p.id).join() === pageIds.join(), 'page ids are stable');
  ok(d1.pages[2].guides.length === 1 && d1.pages[0].guides.length === 1 && d1.pages[1].guides.length === 0, 'page guides survive');

  // Fixed point: export of the re-imported document is the same source.
  const md2 = new D.Document(JSON.parse(JSON.stringify(d1)));
  const src2 = new E.TypstExporter(md2, {}).export().source;
  const strip = (t) => t.replace(/\/\/ Generated[^\n]*\n/, '').replace(/#set document\([^\n]*\)/, '').replace(/(date: datetime\([^)]*\))/, '');
  if (strip(src2) !== strip(src)) {
    const a = strip(src).split('\n'), b = strip(src2).split('\n');
    const k = a.findIndex((l, n) => l !== b[n]);
    console.log('    first difference at line', k, '\n    was:', (a[k] || '').slice(0, 160), '\n    now:', (b[k] || '').slice(0, 160));
  }
  ok(strip(src2) === strip(src), 'export -> parse -> export is a fixed point with masters in play');

  // Changing the master after a code edit still reaches the pages (they are still linked).
  d1.masters[0].frames.find(f => f.id === 'mf_head').w = 200;
  const md3 = new D.Document(JSON.parse(JSON.stringify(d1)));
  ok(md3.framesOn(md3.pages[0]).find(f => f.id === 'mf_head').w === 200, 'editing the master after a code edit still updates the pages');

  // Hand-editing one master item in the code detaches just that item, on just that page.
  const edited = src.replace(/(\/\/ pk: master=mf_head h=[0-9a-f]+\n\s*#place\([^\n]*?dx: )[\d.]+/, '$1999');
  ok(edited !== src, 'test edit applied to the master item\'s code');
  const r2 = P.parseTypstSource(edited, { preserved: md.data }).data;
  const ov = r2.pages[0].frames.filter(f => f.id === 'mf_head');
  ok(ov.length === 1, 'edited master item becomes a per-page override keeping the master item id');
  ok(r2.pages[2].frames.length === 0 && r2.masters[0].frames.find(f => f.id === 'mf_head').w === 120, 'other pages and the master itself are untouched');
  const md4 = new D.Document(JSON.parse(JSON.stringify(r2)));
  ok(md4.framesOn(md4.pages[0]).filter(f => f.id === 'mf_head').length === 1, 'canvas shows the override once, not the master item twice');

  // Deleting a master item's line from one page hides it on that page only.
  const lines = src.split('\n');
  const pageStart = lines.findIndex(l => /pk:page=/.test(l) && l.includes(pageIds[2]));
  const delIdx = lines.findIndex((l, k) => k > pageStart && /pk: master=mf_rule/.test(l));
  lines.splice(delIdx, 2);                              // marker line + the #place line
  const r3 = P.parseTypstSource(lines.join('\n'), { preserved: md.data }).data;
  ok(r3.pages[2].overrideMasterIds.includes('mf_rule') && !r3.pages[0].overrideMasterIds.includes('mf_rule'), 'deleting a master item from one page\'s code hides it on that page only');
  const md5 = new D.Document(JSON.parse(JSON.stringify(r3)));
  ok(!md5.framesOn(md5.pages[2]).some(f => f.id === 'mf_rule') && md5.framesOn(md5.pages[0]).some(f => f.id === 'mf_rule'), 'the hidden item is gone from page 3 but still on page 1');

  // Sources without master links (hand-written / older) keep the old, duplicate-free behaviour.
  const legacy = src.replace(/\/\/ pk: master-links\n?/, '').replace(/\/\/ pk: (master|override)=[^\n]*\n/g, '');
  const r4 = P.parseTypstSource(legacy, { preserved: md.data }).data;
  ok(r4.masters.every(m => m.frames.length === 0), 'legacy source: masters emptied so items are not painted twice');
  ok(r4.pages[0].frames.length === 3, `legacy source: master items stay as plain page frames (${r4.pages[0].frames.length})`);
}

/* ---------------- page numbering round trip ---------------- */
{
  console.log('── page numbering ──');
  for (const mode of ['1', 'i', 'A', 'none']) {
    const nd = new D.Document();
    nd.data.setup.pageNumbering = mode;
    nd.transaction('pages', () => { nd.addPage(); nd.addPage(); });
    const nsrc = new E.TypstExporter(nd, {}).export().source;
    const back = P.parseTypstSource(nsrc, { preserved: nd.data }).data;
    ok(back.setup.pageNumbering === mode, `numbering "${mode}" survives export -> parse (got "${back.setup.pageNumbering}")`);
    const again = new E.TypstExporter(new D.Document(JSON.parse(JSON.stringify(back))), {}).export().source;
    const stable = (t) => t.replace(/\/\/ Generated[^\n]*\n/, '').replace(/#set document\([^\n]*\)/, '');
    ok(stable(again) === stable(nsrc), `numbering "${mode}": source is a fixed point`);
  }
  // Sources exported before this fix said `none` globally and the real value per page.
  const old = '#set page(width: 100pt, height: 100pt, margin: 0pt, numbering: none)\n// ── Page 1 ──\n#set page(width: 100pt, height: 100pt, margin: 0pt, numbering: "1")\n#block(width: 100pt, height: 100pt, inset: 0pt, above: 0pt, below: 0pt)[#place(top + left)[#rect(width: 10pt, height: 10pt)]]';
  ok(P.parseTypstSource(old).data.setup.pageNumbering === '1', 'an older export (global none, per-page "1") still loads as numbered');
  const hand = '#set page(width: 100pt, height: 100pt, margin: 0pt)\n#block(width: 100pt, height: 100pt, inset: 0pt, above: 0pt, below: 0pt)[#place(top + left)[#rect(width: 10pt, height: 10pt)]]';
  const handNum = P.parseTypstSource(hand).data.setup.pageNumbering;
  ok(handNum === Document0.blankData().setup.pageNumbering, `hand-written source with no numbering rule leaves the default alone (${handNum})`);
}

/* ---------------- margins are real Typst page margins and survive a cold re-import ---------------- */

console.log('--- native page margins');
{
  const build = (facing) => {
    const d = new D.Document(D.Document.blankData({ facingPages: facing }));
    d.data.setup.margin = { top: 20, bottom: 25, inside: 30, outside: 15 };
    d.addPage();
    const cr = d.contentRect(d.pages[0]);
    d.addFrame(d.pages[0].id, d.makeFrame('rect', { x: cr.x, y: cr.y, w: 50, h: 40 }, {}));
    return d;
  };
  for (const facing of [true, false]) {
    const d = build(facing);
    const src = new E.TypstExporter(d, {}).export().source;
    const rule = /#set page\([^\n]*\)/.exec(src)[0];
    ok(/margin: \(top: 7\.05\d*mm, bottom: 8\.8\d*mm/.test(rule), `${facing ? 'facing' : 'single'}: margins are written natively, not as 0pt`);
    ok(facing ? /inside: 10\.5\d*mm, outside: 5\.2\d*mm/.test(rule) && !/left:/.test(rule.split('bleed')[0]) : /left: 10\.5\d*mm, right: 5\.2\d*mm/.test(rule) && !/inside:/.test(rule.split('bleed')[0]),
      facing ? 'facing pages use inside/outside (Typst alternates them)' : 'single pages use left/right (inside/outside would alternate)');
    ok(/#place\(top \+ left, dx: -\d/.test(src), 'page body is shifted back to the page origin inside the margin box');
    const cold = P.parseTypstSource(src);
    const m = cold.data.setup.margin;
    ok(Math.abs(m.top - 20) < 0.01 && Math.abs(m.bottom - 25) < 0.01 && Math.abs(m.inside - 30) < 0.01 && Math.abs(m.outside - 15) < 0.01,
      `${facing ? 'facing' : 'single'}: margins come back from a cold parse (${JSON.stringify(m)})`);
    ok(cold.data.pages.length === 2 && cold.data.pages.every(pg => pg.frames.length === d.pages[cold.data.pages.indexOf(pg)].frames.length),
      'the place wrapper is looked through: same pages and frames, no stray-text warnings');
    ok(!cold.warnings.some(w => /Stray|ignored/.test(w.message)), `no "stray text" or "ignored" warnings (${cold.warnings.map(w => w.message).join('; ') || 'none'})`);
    const f0 = cold.data.pages[0].frames[0];
    const o0 = d.pages[0].frames[0];
    ok(f0 && Math.abs(f0.x - o0.x) < 0.1 && Math.abs(f0.y - o0.y) < 0.1, 'frame positions are unchanged by the margin shift');
  }
  // A page with its own margins keeps them; the rest follow the document.
  {
    const d = build(false);
    d.pages[1].marginOverride = { top: 5, bottom: 6, inside: 7, outside: 8 };
    const src = new E.TypstExporter(d, {}).export().source;
    const cold = P.parseTypstSource(src).data;
    ok(cold.pages[0].marginOverride == null, 'a page that matches the document has no override');
    const mo = cold.pages[1].marginOverride;
    const near = (a, b) => Math.abs(a - b) < 0.01;
    ok(mo && near(mo.top, 5) && near(mo.bottom, 6) && near(mo.inside, 7) && near(mo.outside, 8), `a page with its own margins keeps them (${JSON.stringify(mo)})`);
  }
  // Real compiler: moving the margins into page() must not move a single pixel.
  if (TYPST) {
    const d = build(true);
    const src = new E.TypstExporter(d, {}).export().source;
    const flat = src.replace(/margin: \([^)]*\)/g, 'margin: 0pt').replace(/#place\(top \+ left, dx: -[^\n]*\)\[\n([\s\S]*?)\n\]\n(?=\n|$)/g, (_, inner) => inner.replace(/^  /gm, ''));
    const dir = work('margins');
    writeFileSync(dir + '/a.typ', src); writeFileSync(dir + '/b.typ', flat);
    const run = (n) => execFileSync(TYPST, ['compile', '--ignore-system-fonts', '--font-path', root + 'vendor/fonts', `${dir}/${n}.typ`, `${dir}/${n}-{p}.png`, '--ppi', '50'], { stdio: 'pipe' });
    try {
      run('a'); run('b');
      let same = true;
      for (const pg of [1, 2]) same = same && readFileSync(`${dir}/a-${pg}.png`).equals(readFileSync(`${dir}/b-${pg}.png`));
      ok(same, 'compiled pages are pixel-identical to the old margin-0 export');
    } catch (e) { ok(false, 'margin compile comparison ran: ' + String(e.stderr || e.message).slice(0, 160)); }
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
