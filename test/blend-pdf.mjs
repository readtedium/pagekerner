/**
 * Blend modes through the real Typst compiler: export (PDF flavour) -> compile -> patch the PDF ->
 * render with poppler -> check pixels. Also checks the clean source and the code round trip.
 * The render checks need the native Typst CLI and poppler's pdftoppm; without them they are skipped
 * (loudly) and only the source / round-trip / sentinel checks run.
 */
import { readFileSync, writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';

import { ROOT as root, TYPST, PDFTOPPM, GS, work, readPPM } from './env.mjs';
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => { const b = readFileSync(root + u); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()) }; };
const F = await import(pathToFileURL(root + 'src/render/fonts.js')); await F.Fonts.load();
const D = await import(pathToFileURL(root + 'src/doc/document.js'));
const E = await import(pathToFileURL(root + 'src/export/typst.js'));
const P = await import(pathToFileURL(root + 'src/edit/typst-parse.js'));
const B = await import(pathToFileURL(root + 'src/export/pdf-blend.js'));
const C = await import(pathToFileURL(root + 'src/core/color.js'));

const DIR = work('verify-blend');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

/** Page 1: cyan rect, then a magenta rect over it with `mode`; a yellow-text frame; and a 50% black rect. */
function build(mode, extra = {}) {
  const doc = new D.Document();
  doc.data.meta.title = 'Blend';
  doc.data.setup.width = 200; doc.data.setup.height = 120;
  const page = doc.pages[0];
  doc.transaction('build', () => {
    const cyan = doc.makeFrame('rect', { x: 10, y: 10, w: 90, h: 70 });
    cyan.props.fill = C.cmyk(100, 0, 0, 0); cyan.props.stroke = C.NONE;
    const mag = doc.makeFrame('rect', { x: 60, y: 30, w: 90, h: 70 });
    mag.props.fill = C.cmyk(0, 100, 0, 0); mag.props.stroke = C.NONE; mag.props.blendMode = mode;
    if (extra.opacity != null) mag.props.opacity = extra.opacity;
    doc.addFrame(page.id, cyan); doc.addFrame(page.id, mag);
    if (extra.third) {
      const k = doc.makeFrame('rect', { x: 120, y: 5, w: 70, h: 30 });
      k.props.fill = C.cmyk(0, 0, 0, 100); k.props.stroke = C.NONE; k.props.opacity = 0.5;
      doc.addFrame(page.id, k);
    }
  });
  return doc;
}

// 1. Clean source: real colours, no sentinels, a marker for the round trip, a warning that says why.
{
  const doc = build('multiply', { third: true });
  const clean = new E.TypstExporter(doc, { cmyk: false }).export();
  ok(/\/\/ pk: blend=multiply opacity=100/.test(clean.source), 'clean source carries a "// pk: blend=multiply" marker');
  ok(/\/\/ pk: blend=normal opacity=50/.test(clean.source), 'clean source carries the 50% opacity marker');
  ok(/cmyk\(0%, 100%, 0%, 0%\)/.test(clean.source), 'clean source keeps the real magenta (no sentinel leaks)');
  ok(clean.warnings.some(w => /blend mode multiply/.test(w)) && clean.warnings.some(w => /opacity 50%/.test(w)), 'export report explains both workarounds');

  // 2. Round trip through the code editor path keeps blend mode and opacity.
  const back = P.parseTypstSource(clean.source, { preserved: doc.data });
  const fr = back.data.pages[0].frames;
  ok(fr.length === 3, `re-import keeps 3 frames (${fr.length})`);
  ok(fr[1].props.blendMode === 'multiply' && fr[0].props.blendMode !== 'multiply', 're-import restores blendMode on the right frame');
  ok(fr[2].props.opacity === 0.5, 're-import restores opacity 0.5');
  ok(back.warnings.length === 0 && back.errors.length === 0, `no parse diagnostics (${back.warnings.map(w => w.message).join('; ')})`);
}

// 3. PDF flavour + real compile + patch + render.
if (!TYPST || !PDFTOPPM) { console.log('SKIP render checks — need ' + [!TYPST && 'native Typst CLI (TYPST_BIN)', !PDFTOPPM && 'pdftoppm (poppler)'].filter(Boolean).join(' and ')); }
else {
  const render = async (name, doc) => {
    const res = E.TypstExporter.forPdf(doc, { cmyk: false });
    writeFileSync(`${DIR}/${name}.typ`, res.source);
    execFileSync(TYPST, ['compile', '--font-path', root + 'vendor/fonts', `${DIR}/${name}.typ`, `${DIR}/${name}-raw.pdf`], { stdio: 'pipe' });
    const raw = new Uint8Array(readFileSync(`${DIR}/${name}-raw.pdf`));
    const out = await B.applyBlends(raw, res.blendTable);
    writeFileSync(`${DIR}/${name}.pdf`, out.pdf);
    return { res, out };
  };
  /** Render a PDF at 72 dpi (1 px = 1 pt) and read pixels from poppler's PPM output. */
  const rasterize = (pdfPath, name) => { execFileSync(PDFTOPPM, ['-r', '72', '-singlefile', pdfPath, `${DIR}/${name}`]); return readPPM(readFileSync(`${DIR}/${name}.ppm`)); };
  const pix = (name, pts, pdf = `${DIR}/${name}.pdf`) => {
    const img = rasterize(pdf, name);
    return Object.fromEntries(pts.map(([x, y]) => [`${x},${y}`, img.px(x, y)]));
  };
  // Cyan-only (30,50), overlap (80,60), magenta-only (130,90), paper (5,5).
  const pts = [[30, 50], [80, 60], [130, 90], [5, 5]];

  const normal = await render('normal', build('normal'));
  const nPx = pix('normal', pts);
  ok(normal.out.patched === 0 && normal.res.blendTable.length === 0, 'a plain document needs no PDF patch');
  ok(nPx['80,60'][0] > 200 && nPx['80,60'][1] < 60, `normal: overlap shows the top (magenta) colour ${nPx['80,60']}`);

  const mult = await render('multiply', build('multiply'));
  const mPx = pix('multiply', pts);
  ok(mult.out.patched > 0 && mult.res.blendTable.length >= 1, `multiply: PDF patched (${mult.out.patched} operator, ${mult.out.objects} objects written)`);
  ok(mPx['80,60'][0] < 60 && mPx['80,60'][2] > 80, `multiply: overlap is cyan x magenta = deep blue ${mPx['80,60']}`);
  ok(mPx['130,90'][0] > 200 && mPx['130,90'][1] < 60, `multiply: magenta-only area stays magenta ${mPx['130,90']}`);
  ok(mPx['30,50'][0] < 60 && mPx['30,50'][2] > 200, `multiply: cyan-only area untouched ${mPx['30,50']}`);

  const scr = await render('screen', build('screen'));
  const sPx = pix('screen', pts);
  ok(sPx['80,60'][0] > 150 && sPx['80,60'][2] > 200, `screen: overlap lightens ${sPx['80,60']}`);

  const op = await render('opacity', build('normal', { opacity: 0.5 }));
  const oPx = pix('opacity', pts);
  ok(op.out.patched > 0, 'opacity < 1 alone (normal blend) is applied through the same patch');
  ok(oPx['130,90'][0] > 200 && oPx['130,90'][1] > 90 && oPx['130,90'][1] < 180, `50% magenta over paper is a light pink ${oPx['130,90']}`);

  // Fallback look: with the patch skipped the sentinels must still look (almost) like the real colours.
  const rm = pix('multiply-raw', [[130, 90]], `${DIR}/multiply-raw.pdf`)['130,90'];
  ok(rm[0] > 200 && rm[1] < 60, `unpatched PDF still looks right (magenta ${rm})`);

  // Structure: still a valid PDF with a readable page count after the incremental update.
  if (GS) {
    const gs = execFileSync(GS, ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${DIR}/multiply.pdf) (r) file runpdfbegin pdfpagecount = quit`]).toString().trim();
    ok(gs === '1', `patched PDF is valid for Ghostscript (pages: ${gs})`);
  } else console.log('SKIP Ghostscript validity check — gs not installed');
}

// 4. Sentinels can't collide with real colours, whatever the document holds.
{
  const doc = build('multiply');
  const res = E.TypstExporter.forPdf(doc, { cmyk: false });
  const bytes = res.blendTable.map(e => e.bytes.join(','));
  ok(new Set(bytes).size === bytes.length, 'every sentinel is unique');
  ok(res.blendTable.every(e => { const real = e.real; const b = [real.c, real.m, real.y, real.k].map(v => Math.round(v * 255 / 100)); return Math.abs(b[2] - e.bytes[2]) <= 4 && Math.abs(b[3] - e.bytes[3]) <= 4 && b[0] === e.bytes[0] && b[1] === e.bytes[1]; }), 'sentinels sit within 4/255 of the real colour');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
