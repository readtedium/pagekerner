/** Polygon frames: resizing by handle and by field, setting sides and star inset, and surviving a code edit. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';

const b = await chromium.launch({ executablePath: EXE, headless: true });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(APP_URL);
await p.waitForFunction(() => window.app?.doc && !document.getElementById('boot'));
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); cond ? pass++ : fail++; };

const drag = async (a, z) => { await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(z.x, z.y, { steps: 6 }); await p.mouse.up(); };
const shape = () => p.evaluate(() => {
  const f = app.doc.findFrame(app.selection[0]).frame;
  const xs = f.points.map(q => q.x), ys = f.points.map(q => q.y);
  return { id: f.id, x: f.x, y: f.y, w: f.w, h: f.h, sides: f.sides, inset: f.inset, n: f.points.length,
    spanX: Math.max(...xs) - Math.min(...xs), spanY: Math.max(...ys) - Math.min(...ys) };
});
const field = async label => p.locator('.optionsbar, .controlbar, body').first().locator(`label:text-is("${label}") + input`).first();
const set = async (label, v) => { const i = await field(label); await i.fill(String(v)); await i.press('Enter'); await p.waitForTimeout(80); };

await p.keyboard.press('p');
const c = await p.evaluate(() => { const r = app.canvas.getBoundingClientRect(); return { x: r.left + r.width / 2 - 100, y: r.top + r.height / 2 - 100 }; });
await drag(c, { x: c.x + 120, y: c.y + 120 });
let s = await shape();
ok(s.n === 5 && s.sides === 5, 'a new polygon is a pentagon', JSON.stringify(s));

await set('Sides', 7); s = await shape();
ok(s.n === 7 && s.sides === 7, 'setting Sides to 7 gives seven vertices', JSON.stringify(s));
await set('Inset', 50); s = await shape();
ok(s.n === 14 && s.inset === 50, 'an inset below 100% gives a seven-point star', JSON.stringify(s));
await set('Inset', 100); await set('Sides', 6); s = await shape();
ok(s.n === 6, 'and back to a hexagon', JSON.stringify(s));
ok(await p.evaluate(() => [...document.querySelectorAll('.panelstack label')].some(l => l.textContent === 'Sides')), 'the properties panel has a Sides field');

await p.keyboard.press('v');
const before = s;
const at = await p.evaluate(() => {
  const h = app.interaction.selectionBounds(), r = app.canvas.getBoundingClientRect();
  const q = app.renderer.worldToScreen({ x: h.x + h.w, y: h.y + h.h });
  return { x: r.left + q.x, y: r.top + q.y };
});
await drag(at, { x: at.x + 90, y: at.y + 40 });
s = await shape();
ok(s.w > before.w + 20 && s.h > before.h + 5, 'dragging the corner handle resizes the frame', JSON.stringify({ before, s }));
ok(Math.abs(s.spanX / s.w - before.spanX / before.w) < 0.01 && Math.abs(s.spanY / s.h - before.spanY / before.h) < 0.01, 'and the vertices stretch with it', JSON.stringify({ before, s }));

await set('W', Number((await (await field('W')).inputValue())) * 2);
let t = await shape();
ok(Math.abs(t.spanX - s.spanX * 2) < 1, 'typing a width scales the vertices too', `${s.spanX} -> ${t.spanX}`);

// round trip through the code view
const rt = await p.evaluate(async () => {
  const E = await import('/src/export/typst.js'), P = await import('/src/edit/typst-parse.js'), D = await import('/src/doc/document.js');
  const src = new E.TypstExporter(app.doc, { mode: 'layout' }).export().source;
  const r = P.parseTypstSource(src.replace(/#set document\(/, '#set document('), { preserved: app.doc.data });
  const d = new D.Document(r.data);
  const id = app.selection[0], a = app.doc.findFrame(id).frame;
  const all = d.data.pages.flatMap(pg => pg.items || pg.frames || []);
  const dist = f => Math.hypot(f.x + f.points[0].x - a.x - a.points[0].x, f.y + f.points[0].y - a.y - a.points[0].y);
  const z = all.filter(f => f.type === 'polygon').sort((m, n) => dist(m) - dist(n))[0];
  return z && { a: { x: a.x, y: a.y, w: a.w, h: a.h, p: a.points[0] }, z: { x: z.x, y: z.y, w: z.w, h: z.h, p: z.points[0], sides: z.sides, inset: z.inset } };
});
ok(rt && Math.abs(rt.z.x + rt.z.p.x - rt.a.x - rt.a.p.x) < 0.1 && Math.abs(rt.z.y + rt.z.p.y - rt.a.y - rt.a.p.y) < 0.1, 'a code round trip keeps the vertices where they were', JSON.stringify(rt));
ok(rt && Math.abs(rt.z.w - rt.a.w) < 0.1 && Math.abs(rt.z.h - rt.a.h) < 0.1, 'and the frame the same size', JSON.stringify(rt));
ok(rt?.z.sides === 6 && rt?.z.inset === 100, 'and it still knows it has six sides', JSON.stringify(rt?.z));
ok(!errors.length, 'no page errors', errors.join('; '));
await b.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
