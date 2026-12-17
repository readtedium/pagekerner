/**
 * Starter templates (invoice, zine, calendar, flyer): each builds a sound document that exports,
 * compiles without warnings, round-trips through the code editor and Save/Open, and the calendar's
 * dates are right. Also the paragraph-spacing export fix the templates exposed.
 */
import { readFileSync, writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import { ROOT as root, TYPST, work } from './env.mjs';

globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => {
  const b = readFileSync(root + u);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()), text: async () => b.toString() };
};
const F = await import(pathToFileURL(root + 'src/render/fonts.js')); await F.Fonts.load();
const D = await import(pathToFileURL(root + 'src/doc/document.js'));
const E = await import(pathToFileURL(root + 'src/export/typst.js'));
const P = await import(pathToFileURL(root + 'src/edit/typst-parse.js'));
const T = await import(pathToFileURL(root + 'src/templates/templates.js'));
const Z = await import(pathToFileURL(root + 'src/doc/package.js'));
const K = await import(pathToFileURL(root + 'src/export/package.js'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const exportSrc = (d) => new E.TypstExporter(d, {}).export().source;
const stable = (t) => t.replace(/\/\/ Generated[^\n]*\n/, '').replace(/#set document\([^\n]*\)/, '');

const EXPECT = {
  invoice: { pages: 1, w: 595.28, h: 841.89 }, zine: { pages: 8, w: 297.64, h: 419.53 },
  calendar: { pages: 12, w: 841.89, h: 595.28 }, flyer: { pages: 1, w: 595.28, h: 841.89 },
};
const dir = work('templates-' + process.pid);
const BUNDLED = new Set(Object.keys(JSON.parse(readFileSync(root + 'vendor/fonts/manifest.json', 'utf8'))));

for (const t of T.TEMPLATES) {
  console.log(`--- ${t.id}`);
  const d = T.buildTemplate(t.id, { year: 2027 });
  const ex = EXPECT[t.id];
  const sz = d.pageSize(d.pages[0]);
  ok(d.pages.length === ex.pages && Math.abs(sz.w - ex.w) < 0.01 && Math.abs(sz.h - ex.h) < 0.01, `${ex.pages} page(s) of ${sz.w.toFixed(2)} × ${sz.h.toFixed(2)} pt`);

  // Text stays on its page (shapes may bleed off the edge on purpose).
  let stray = 0, rgb = 0, tiny = 0, missing = 0, frames = 0;
  const colours = [];
  for (const pg of d.pages) {
    const s = d.pageSize(pg);
    for (const f of pg.frames) {
      frames++;
      if (f.type === 'text' && (f.x < -0.01 || f.y < -0.01 || f.x + f.w > s.w + 0.01 || f.y + f.h > s.h + 0.01)) stray++;
      colours.push(f.props.fill, f.props.stroke);
    }
  }
  for (const st of d.data.paraStyles) {
    const c = d.resolveParaStyle(st.id).charAttrs || {};
    if (c.fill) colours.push(c.fill);
    if (c.size && c.size < 7) tiny++;
    if (c.font && !BUNDLED.has(c.font)) missing++;
  }
  for (const c of colours) if (c && c.space === 'rgb' && !(c.r === 255 && c.g === 255 && c.b === 255)) rgb++;
  ok(stray === 0, `every text frame sits inside its page (${frames} frames)`);
  ok(rgb === 0, 'colours are CMYK (nothing set in RGB)');
  ok(tiny === 0 && missing === 0, 'no type under 7 pt, and every font is one we bundle');
  ok(d.data.swatches.length > 8 && d.data.swatches.some(s => s.name === 'Ink'), 'the palette is added to the swatches panel');
  const named = d.pages.every(pg => pg.frames.every(f => f.props.name));
  ok(named, 'every frame has a readable name (shows in the layers panel)');

  const src = exportSrc(d);
  ok(!/\n\s*#\[\n\s*\/\/ style:/.test(src), 'every paragraph carries explicit spacing (no fall-back to Typst default spacing)');
  if (TYPST) {
    writeFileSync(`${dir}/${t.id}.typ`, src);
    try {
      const r = execFileSync(TYPST, ['compile', '--ignore-system-fonts', '--font-path', root + 'vendor/fonts', '--format', 'pdf', `${dir}/${t.id}.typ`, `${dir}/${t.id}.pdf`], { stdio: ['ignore', 'pipe', 'pipe'] });
      ok(true, 'compiles with the real Typst');
    } catch (e) { ok(false, 'compile: ' + String(e.stderr).slice(0, 200)); }
    // Warnings (e.g. a missing font) are written to stderr on success; run again capturing them.
    const warn = execFileSync('sh', ['-c', `"${TYPST}" compile --ignore-system-fonts --font-path "${root}vendor/fonts" "${dir}/${t.id}.typ" "${dir}/w.pdf" 2>&1 >/dev/null || true`]).toString();
    ok(!/warning/i.test(warn), `compiles without warnings${warn.trim() ? ' (' + warn.trim().split('\n')[0] + ')' : ''}`);
  }

  // The code editor round trip keeps the document, and re-exporting is a fixed point.
  const back = P.parseTypstSource(src, { preserved: d.toJSON() });
  ok(back.errors.length === 0, `parses cleanly (${back.warnings.length} warnings)`);
  ok(!back.lossy && !P.parseTypstSource(src).lossy, 'is read as a layout, not as code to be compiled');
  const d2 = new D.Document(JSON.parse(JSON.stringify(back.data)));
  ok(d2.pages.length === d.pages.length && d2.pages.every((pg, i) => pg.frames.length === d.pages[i].frames.length), 'code round trip keeps every page and frame');
  const sz2 = d2.pageSize(d2.pages[0]);
  ok(Math.abs(sz2.w - sz.w) < 0.01 && Math.abs(sz2.h - sz.h) < 0.01 && d2.data.setup.orientation === d.data.setup.orientation, `code round trip keeps the page size and orientation (${d2.data.setup.orientation})`);
  const cold = new D.Document(JSON.parse(JSON.stringify(P.parseTypstSource(src).data)));
  const szc = cold.pageSize(cold.pages[0]);
  ok(Math.abs(szc.w - sz.w) < 0.01 && Math.abs(szc.h - sz.h) < 0.01, `a cold parse (no saved model) also reads the page as ${szc.w.toFixed(0)} × ${szc.h.toFixed(0)}`);
  ok(stable(exportSrc(d2)) === stable(src), 'export → parse → export is a fixed point');

  // Save and open.
  const bytes = await Z.packDocument(d.toJSON(), src);
  const opened = await Z.openPackage(bytes);
  ok(opened.how === 'model' && opened.warnings.length === 0, 'saves and reopens losslessly');

  // And it can become a Typst package of its own styles.
  const pkg = K.buildTypstPackage(d, { name: 'tpl-kit', version: '0.1.0', license: 'MIT', authors: ['T'] });
  ok(pkg.styles.length >= d.data.paraStyles.length, `exports as a Typst package (${pkg.styles.length} styles, ${pkg.swatches.length} swatches)`);
}

console.log('--- calendar dates');
{
  const jan = T.monthShape(2027, 0);
  ok(jan.first === 5 && jan.days === 31, '1 January 2027 is a Friday, 31 days');
  ok(T.monthShape(2028, 1).days === 29 && T.monthShape(2027, 1).days === 28 && T.monthShape(2100, 1).days === 28, 'leap years: 2028 has 29 February days, 2027 and 2100 have 28');
  for (const weekStart of ['mon', 'sun']) {
    const d = T.buildTemplate('calendar', { year: 2028, weekStart });
    const counts = d.pages.map(pg => pg.frames.filter(f => /^Day \d+$/.test(f.props.name)).length);
    const want = [...Array(12).keys()].map(m => T.monthShape(2028, m).days);
    ok(counts.join() === want.join(), `${weekStart}: each page has one frame per day (${counts.join(' ')})`);
    // 1 March 2028 is a Wednesday: column 2 when weeks start on Monday, column 3 on Sunday.
    const mar1 = d.pages[2].frames.find(f => f.props.name === 'Day 1');
    const col = Math.round((mar1.x - 280) / 75);
    ok(col === (weekStart === 'mon' ? 2 : 3), `${weekStart}: 1 March 2028 (a Wednesday) lands in column ${col}`);
    const title = d.data.meta.title;
    ok(title === 'Calendar 2028', `title follows the year (${title})`);
    const heads = d.pages[0].frames.filter(f => f.props.name === 'Weekday').map(f => d.story(f.storyId).blocks[0].runs[0].text);
    ok(heads[0] === (weekStart === 'mon' ? 'Mon' : 'Sun') && heads.length === 7, `${weekStart}: the first weekday label is ${heads[0]}`);
  }
  const bad = T.buildTemplate('calendar', { year: 'soon' });
  ok(/^Calendar \d{4}$/.test(bad.data.meta.title), `a nonsense year falls back to a real one (${bad.data.meta.title})`);
  let threw = false; try { T.buildTemplate('nope'); } catch (e) { threw = true; }
  ok(threw, 'asking for an unknown template throws');
}

console.log('--- thumbnails');
{
  for (const t of T.TEMPLATES) {
    const d = T.buildTemplate(t.id, {});
    const svg = T.templateThumbnail(d, 0);
    const sz = d.pageSize(d.pages[0]);
    ok(svg.startsWith('<svg') && svg.includes(`viewBox="0 0 ${sz.w} ${sz.h}"`) && /<(rect|ellipse|polygon)/.test(svg), `${t.id}: wireframe is drawn at the page's own proportions`);
  }
}

console.log('--- paragraph spacing of zero is exported explicitly');
{
  const d = new D.Document();
  const st = d.data.paraStyles[0];
  st.attrs = { ...st.attrs, spaceBefore: 0, spaceAfter: 0 };
  const cr = d.contentRect(d.pages[0]);
  const f = d.makeFrame('text', { x: cr.x, y: cr.y, w: 200, h: 100 });
  d.story(f.storyId).blocks = ['one', 'two'].map((t, i) => ({ id: 'b' + i, paraStyle: st.id, paraOverrides: {}, runs: [{ id: 'r' + i, text: t, charStyle: null, attrs: {} }], label: null, footnoteRefs: [] }));
  d.addFrame(d.pages[0].id, f);
  const src = exportSrc(d);
  ok((src.match(/#block\((inset: \(bottom: [\d.]+pt\), )?above: 0pt, below: 0pt, width: 100%\)/g) || []).length === 2, 'two zero-spacing paragraphs are each wrapped with above/below 0pt');
  const back = new D.Document(JSON.parse(JSON.stringify(P.parseTypstSource(src, { preserved: d.toJSON() }).data)));
  const para = back.resolveParaStyle(back.story(back.pages[0].frames[0].storyId).blocks[0].paraStyle);
  ok((para.spaceAfter || 0) === 0 && stable(exportSrc(back)) === stable(src), 'zero spacing survives the code round trip');
}

console.log('--- a filled text frame stays one frame through a code edit');
{
  const d = new D.Document();
  const cr = d.contentRect(d.pages[0]);
  const f = d.makeFrame('text', { x: cr.x, y: cr.y, w: 120, h: 60 });
  f.props.fill = { space: 'cmyk', c: 0, m: 0, y: 100, k: 0 };
  f.props.stroke = { space: 'cmyk', c: 0, m: 0, y: 0, k: 100 }; f.props.strokeWeight = 1;
  f.text = { ...(f.text || {}), inset: { top: 6, right: 9, bottom: 4, left: 8 } };
  d.story(f.storyId).blocks = [{ id: 'b0', paraStyle: d.data.paraStyles[0].id, paraOverrides: {}, runs: [{ id: 'r0', text: 'Hello', charStyle: null, attrs: {} }], label: null, footnoteRefs: [] }];
  d.addFrame(d.pages[0].id, f);
  const src = exportSrc(d);
  ok(/\/\/ pk: bg\n\s*#place/.test(src), 'the exporter marks the background rect');
  const back = new D.Document(JSON.parse(JSON.stringify(P.parseTypstSource(src, { preserved: d.toJSON() }).data)));
  const fr = back.pages[0].frames;
  ok(fr.length === 1 && fr[0].type === 'text', 'the background rect folds back into its text frame');
  const g = fr[0];
  ok(Math.abs(g.x - f.x) < 0.05 && Math.abs(g.w - 120) < 0.05 && Math.abs(g.h - 60) < 0.05, 'the frame keeps its own geometry');
  const ins = g.text.inset;
  const near = (a, b) => Math.abs(a - b) < 0.01;   // coordinates are written in mm to 4 places
  ok(near(ins.top, 6) && near(ins.right, 9) && near(ins.bottom, 4) && near(ins.left, 8), `and its inset (${[ins.top, ins.right, ins.bottom, ins.left].map(v => v.toFixed(2)).join('/')})`);
  ok(g.props.fill?.y === 100 && g.props.stroke?.k === 100, 'and its fill and stroke');
  // A rect the designer drew behind a text frame is a different thing and must stay two frames.
  const plain = src.replace('// pk: bg\n', '');
  const back2 = P.parseTypstSource(plain, { preserved: d.toJSON() }).data;
  ok(back2.pages[0].frames.length === 2, 'an unmarked rect behind a text frame is left as a separate shape');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
