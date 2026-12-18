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
