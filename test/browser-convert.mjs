/** Code -> editable layout: knobs, conversion, generators, text effects, undo, and the kept source. */
import { writeFileSync } from 'fs';
import { join } from 'path';
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.setDefaultTimeout(60000);
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(2000);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

const code = `#set page(width: 300pt, height: 300pt, margin: 0pt)
#let dots(cols: 20) = for r in range(cols) { for c in range(cols) {
  let rad = 0.5pt + 2pt * c / cols
  place(dx: 30pt + c * 6pt - rad, dy: 30pt + r * 6pt - rad, circle(radius: rad, fill: black))
} }
#place(dx: 20pt, dy: 20pt, rotate(-4deg, box(width: 160pt, height: 160pt, dots())))
#place(dx: 40pt, dy: 220pt, rotate(10deg, text(font: "DejaVu Sans Mono", size: 20pt, fill: luma(100))[DON'T COPY]))
`;
const file = join(SHOTS, 'procedural.typ');
writeFileSync(file, code);
const chooser = page.waitForEvent('filechooser');
await page.evaluate(() => { window.app.openDoc(); });
await (await chooser).setFiles(file);
await page.waitForFunction(() => window.app.code);

await page.click('.knob-toggle');
ok(await page.locator('.knobs input').count() === 1, 'the function setting is offered as a knob');
await page.fill('.knobs input', '24');
await page.press('.knobs input', 'Tab');
await page.waitForFunction(() => window.app.code.source.includes('cols: 24'));
ok(true, 'turning it edits the code');
await page.waitForTimeout(1500);

await page.click('.compiled .convert');
await page.click('.modal .btn.primary');
await page.waitForFunction(() => !window.app.code);
const made = await page.evaluate(() => {
  const all = [];
  const walk = fs => { for (const f of fs) { all.push(f); walk(f.children || []); } };
  walk(window.app.doc.data.pages[0].frames);
  const h = all.find(f => f.gen), t = all.find(f => f.type === 'text');
  return { cols: h?.gen.params.cols, tilt: h?.props.rotation, text: t && window.app.doc.story(t.storyId).blocks[0].runs[0].text, turn: t?.props.rotation };
});
ok(made.cols === 24 && Math.abs(made.tilt + 4) < 0.1, `a tilted dot screen becomes a tilted halftone (${made.cols} across, ${made.tilt}°)`);
ok(made.text === "DON’T COPY" && Math.abs(made.turn - 10) < 0.1, 'text keeps its words and angle');
const exported = await page.evaluate(() => window.app.buildExport().source);
ok(exported.includes('luma(100)') && exported.includes("DON’T"), 'greys and curly quotes survive export');
ok(await page.evaluate(async () => (await window.app.compileCode(window.app.buildExport().source, new Map())).warnings.length === 0), 'the exported layout compiles without warnings');

// A screen of thousands of dots must not make every redraw or edit heavy (it once took 250 ms a draw, 1.3 s an edit).
const speed = await page.evaluate(async () => {
  const a = window.app, r = a.renderer, t = (f, n) => { const s = performance.now(); for (let i = 0; i < n; i++) f(); return (performance.now() - s) / n; };
  await a.insertGenerator('halftone'); a.setGenerator('cols', 150);
  a.fitSpread(); r.draw({});
  const draw = t(() => r.draw({}), 5);
  const f = a.doc.pages[0].frames.flatMap(x => x.children || [x]).find(x => x.type === 'text');
  const edit = t(() => a.doc.transaction('nudge', () => { f.x += 1; }), 3);
  const undo = t(() => a.undo(), 3);
  a.undo(); a.undo();                                    // the setting and the insert, leaving the document as it was
  const pts = (() => { let n = 0; const w = fs => { for (const x of fs) { n += x.path?.cmds.length || 0; w(x.children || []); } }; w(a.doc.pages[0].frames); return n; })();
  return { draw, edit, undo, pts, w: r.canvas.width };
});
ok(speed.draw < 60 && speed.edit < 150 && speed.undo < 150, `drawing, editing and undo stay quick with thousands of dots (${Math.round(speed.draw)} / ${Math.round(speed.edit)} / ${Math.round(speed.undo)} ms)`);
await page.evaluate(() => window.app.undo());
ok(await page.evaluate(() => !window.app.doc.data.sourceCode), 'Undo brings back the document that was there before');
await page.evaluate(() => window.app.redo());
await page.evaluate(() => window.app.showOriginalCode());
await page.waitForFunction(() => window.app.code);
ok(await page.evaluate(() => window.app.code.source.includes('#let dots(cols: 24)')), 'the original code is one step away');

// Clipping groups, images and justified text must come through conversion and the Code pane.
const fx = `#set page(width: 300pt, height: 200pt, margin: 0pt)
#set text(font: "Libertinus Serif", size: 10pt)
#place(dx: 20pt, dy: 20pt, box(width: 100pt, height: 30pt, clip: true, place(dx: -20pt, dy: -5pt, circle(radius: 40pt, fill: rgb("#e63946")))))
#place(dx: 150pt, dy: 20pt, image(bytes("<svg xmlns='http://www.w3.org/2000/svg' width='60' height='40'><rect width='60' height='40' fill='#3a86ff'/></svg>"), format: "svg", width: 60pt))
#place(dx: 20pt, dy: 100pt, block(width: 200pt, par(justify: true)[Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.]))
#place(dx: 20pt, dy: 170pt, text(size: 14pt, stroke: 0.4pt + black, fill: gradient.linear(red, blue))[GRADIENT])
#place(dx: 150pt, dy: 80pt, line(length: 100pt, stroke: (thickness: 2pt, paint: black, dash: (6pt, 2pt, 1pt, 2pt))))
`;
writeFileSync(join(SHOTS, 'effects.typ'), fx);
const ch2 = page.waitForEvent('filechooser');
await page.evaluate(() => { window.app.openDoc(); });
await (await ch2).setFiles(join(SHOTS, 'effects.typ'));
await page.waitForFunction(() => window.app.code?.source.includes('GRADIENT'));
await page.evaluate(() => window.app.convertToLayout());
await page.waitForTimeout(1500);
const conv = await page.evaluate(async () => {
  const a = window.app, all = [];
  const walk = fs => { for (const f of fs) { all.push(f); walk(f.children || []); } };
  walk(a.doc.data.pages[0].frames);
  const { parseTypstSource } = await import(new URL('src/edit/typst-parse.js', document.baseURI).href);
  const re = parseTypstSource(a.buildExport().source, { preserved: a.doc.data });
  const reAll = []; const walk2 = fs => { for (const f of fs) { reAll.push(f); walk2(f.children || []); } }; walk2(re.data.pages[0].frames);
  const clip = all.find(f => f.type === 'group' && f.clip), img = all.find(f => f.type === 'image');
  const text = all.find(f => f.type === 'text' && /Lorem/.test(a.doc.story(f.storyId).blocks[0].runs[0].text));
  return {
    clip: clip && [Math.round(clip.w), Math.round(clip.h), clip.children.length], img: img && a.doc.asset(img.assetId)?.mime,
    spacing: text && a.doc.story(text.storyId).blocks[0].runs[0].attrs.wordSpacing,
    outlines: all.filter(f => f.props.name === 'Outlined text').length,
    dash: all.find(f => Array.isArray(f.props.dash))?.props.dash,
    lossy: re.lossy, reClip: reAll.some(f => f.type === 'group' && f.clip),
  };
});
ok(conv.clip && conv.clip[0] === 100 && conv.clip[1] === 30 && conv.clip[2] === 1, `a clipping box becomes a clipping group of the same size (${JSON.stringify(conv.clip)})`);
ok(conv.img === 'image/svg+xml', 'an inline SVG becomes an image frame holding the SVG');
ok(conv.spacing > 1, `justified lines keep their stretched spaces (${conv.spacing})`);
ok(conv.outlines >= 1, 'gradient-filled text becomes outlines instead of turning black');
ok(JSON.stringify(conv.dash) === '[6,2,1,2]', 'a custom dash pattern is kept exactly');
ok(!conv.lossy && conv.reClip, 'the exported layout, clipping group included, reads back without loss');
const pdfOk = await page.evaluate(async () => { const r = await window.app.compilePdf(); return r.pdf.length > 1000; });
ok(pdfOk, 'and compiles');

// The effect tools build live, adjustable groups.
await page.evaluate(() => { window.app.loadSample(); });
await page.evaluate(async () => { await window.app.insertArcText(); });
const arc1 = await page.evaluate(() => { const g = window.app.doc.findFrame(window.app.selection[0]).frame; return { n: g.children.length, w: g.w, r: g.arc.radius }; });
await page.evaluate(() => window.app.setEffect('arc', 'radius', 150));
const arc2 = await page.evaluate(() => { const a = window.app, g = a.doc.findFrame(a.selection[0]).frame; const r = a.renderer, pl = r.spreadLayout().active[0]; return { n: g.children.length, w: g.w, r: g.arc.radius, fit: g.children.every(c => !r.layoutFor(c, pl).overset) }; });
ok(arc1.n > 20 && arc2.n === arc1.n && arc2.w > arc1.w && arc2.r === 150, 'text on a circle: changing the radius rebuilds the letters around a bigger circle');
ok(arc2.fit, 'and every letter fits its frame');
await page.evaluate(() => { const a = window.app; const t = a.doc.pages[0].frames.find(f => f.type === 'text'); a.setSelection([t.id]); a.insertGlitch(); });
const gl1 = await page.evaluate(() => { const a = window.app, g = a.doc.findFrame(a.selection[0]).frame; return { bands: g.children.length, clip: g.children.every(b => b.clip), kids: g.children.every(b => b.children.length === 1), stories: new Set(g.children.map(b => b.children[0].storyId)).size }; });
await page.evaluate(() => window.app.setEffect('glitch', 'bands', 10));
const gl2 = await page.evaluate(() => { const a = window.app; return a.doc.findFrame(a.selection[0]).frame.children.length; });
ok(gl1.bands === 6 && gl1.clip && gl1.kids && gl1.stories === 6 && gl2 === 10, 'glitch slices: clipped bands, each with its own copy of the text, adjustable');
await page.evaluate(() => window.app.insertMoire());
ok(await page.evaluate(() => { const g = window.app.doc.findFrame(window.app.selection[0]).frame; return g.clip && g.children.length === 2 && g.children.every(c => c.gen); }), 'moiré: two line screens in a clipping box');
ok(await page.evaluate(async () => { const r = await window.app.compilePdf(); return r.pdf.length > 1000 && !r.warnings?.length; }), 'a page with all of them exports without warnings');
const kept = await page.evaluate(async () => {
  const a = window.app;
  await a.insertArcText();
  await a.insertGenerator('halftone');
  const { parseTypstSource } = await import(new URL('src/edit/typst-parse.js', document.baseURI).href);
  const re = parseTypstSource(a.buildExport().source, { preserved: a.doc.data });
  const all = []; const walk = fs => { for (const f of fs) { all.push(f); walk(f.children || []); } }; walk(re.data.pages[0].frames);
  return { lossy: re.lossy, arc: all.find(f => f.arc)?.arc.radius, glitch: all.find(f => f.glitch)?.glitch.bands, gen: all.filter(f => f.gen).length, clips: all.filter(f => f.clip).length };
});
ok(!kept.lossy && kept.arc === 150 && kept.glitch === 10 && kept.gen >= 3 && kept.clips >= 11, `editing the code keeps the circle, glitch and screens adjustable (${JSON.stringify(kept)})`);
await page.evaluate(() => { window.app.loadSample(); });
const count = () => page.evaluate(() => window.app.doc.pages[0].frames.length);
const start = await count();
for (const type of ['halftone', 'linescreen', 'sunburst', 'waves', 'grid', 'marks', 'dust', 'torn', 'barcode']) await page.evaluate(t => window.app.insertGenerator(t), type);
ok(await count() === start + 9, 'every generator inserts an object');
await page.evaluate(() => { const a = window.app; a.setSelection([a.doc.pages[0].frames.find(f => f.type === 'text').id]); a.misprint(); });
ok(await count() === start + 10, 'Misprint adds a ghost behind the text');
await page.evaluate(() => window.app.cutOutLetters());
ok(await page.evaluate(() => window.app.doc.findFrame(window.app.selection[0]).frame.children.length > 4), 'Cut-out Letters makes a group of letters');
ok(await page.evaluate(() => {
  const a = window.app, r = a.renderer, pl = r.spreadLayout().active[0];
  return a.doc.findFrame(a.selection[0]).frame.children.filter(c => c.type === 'text').every(c => !r.layoutFor(c, pl).overset);
}), 'and every letter fits its box');
ok(await page.evaluate(async () => (await window.app.compilePdf()).pdf.length > 1000), 'the page with all of them exports');
await page.waitForTimeout(800);
await page.screenshot({ path: join(SHOTS, 'generators.png') });

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors[0] : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
