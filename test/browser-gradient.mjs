/** Gradient fills: canvas paint, Typst export, live source edits, and fault isolation. */
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';
const URL = APP_URL;
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text().slice(0, 160)); });
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

// The big colour swatch rectangle on page 1.
const target = await page.evaluate(() => {
  const f = window.app.doc.pages[0].frames.filter(f => f.type === 'rect').sort((a, b) => b.w * b.h - a.w * a.h)[0];
  return { id: f.id, w: f.w, h: f.h };
});
await page.evaluate(() => window.app.toggleSrcEditor('code'));
await page.waitForTimeout(400);

const setGradient = (type, angle) => page.evaluate(({ id, type, angle }) => {
  const a = window.app; const f = a.doc.pages[0].frames.find(x => x.id === id);
  const g = { type, angle, stops: [{ at: 0, color: { space: 'rgb', r: 255, g: 0, b: 0 } }, { at: 1, color: { space: 'rgb', r: 0, g: 0, b: 255 } }] };
  a.doc.transaction('Gradient', () => { f.props.gradient = g; f.props.fill = { space: 'none' }; });
}, { id: target.id, type, angle });

/** RGB of the canvas at a fraction (u,v) inside the target frame (found by size: ids regenerate on re-import). */
const sample = (u, v) => page.evaluate(({ id, u, v }) => {
  const a = window.app; a.renderer.draw({}); // synchronous repaint
  const f = a.doc.pages[0].frames.filter(x => x.type === 'rect').sort((p, q) => q.w * q.h - p.w * p.h)[0];
  const pl = a.renderer.spreadLayout().pages[0];
  const s = a.renderer.worldToScreen({ x: pl.x + f.x + f.w * u, y: pl.y + f.y + f.h * v });
  const d = a.renderer.dpr;
  const px = a.renderer.ctx.getImageData(Math.round(s.x * d), Math.round(s.y * d), 1, 1).data;
  return [px[0], px[1], px[2]];
}, { id: target.id, u, v });

// 1. Linear: red on the left drifting to blue on the right.
await setGradient('linear', 0);
await page.waitForTimeout(300);
const l = await sample(0.06, 0.5), r = await sample(0.94, 0.5);
ok(l[0] > 200 && l[2] < 60 && r[2] > 200 && r[0] < 60, `linear paints left red ${l} → right blue ${r}`);
ok(errors.length === 0, 'applying a gradient raises no page errors' + (errors.length ? ': ' + errors[0] : ''));

// 2. Radial and conic paint without error and differ across the frame.
for (const type of ['radial', 'conic']) {
  await setGradient(type, 0);
  await page.waitForTimeout(200);
  const a = await sample(0.5, 0.5), b = await sample(0.95, 0.5);
  ok(a.join() !== b.join(), `${type}: centre ${a} differs from edge ${b}`);
}

// 3. Source shows the gradient, and editing it in the code view updates the document live.
await setGradient('linear', 0);
await page.waitForTimeout(900);
const src = await page.evaluate(() => document.querySelector('.src-ta').value);
ok(/fill: gradient\.linear\(angle: 0deg, \(rgb\(255, 0, 0\), 0%\), \(rgb\(0, 0, 255\), 100%\)\)/.test(src), 'source carries the gradient fill');
// A plain code edit must change nothing: no new frames (master items stay on their master), gradient kept.
const snap = () => page.evaluate(() => ({ num: window.app.doc.data.setup.pageNumbering, n: window.app.doc.pages[0].frames.length, g: window.app.doc.pages[0].frames.filter(f => f.props.gradient).length,
  master: window.app.doc.data.masters.reduce((t, m) => t + m.frames.length, 0), shown: window.app.doc.framesOn(window.app.doc.pages[0]).length }));
const before = await snap();
await page.evaluate(() => { const ta = document.querySelector('.src-ta'); ta.value += '\n'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(1000);
const plainEdit = await snap();
ok(plainEdit.num === before.num && plainEdit.n === before.n && plainEdit.master === before.master && plainEdit.shown === before.shown, `first code edit changes nothing (numbering ${before.num}->${plainEdit.num}): frames ${before.n}->${plainEdit.n}, master items ${before.master}->${plainEdit.master}, visible ${before.shown}->${plainEdit.shown}`);
ok(plainEdit.g === 1, 'gradient survives a plain code edit (re-import keeps props.gradient)');
await page.evaluate(() => {
  const ta = document.querySelector('.src-ta');
  ta.value = ta.value.replace('gradient.linear(angle: 0deg, (rgb(255, 0, 0), 0%)', 'gradient.linear(angle: 90deg, (rgb(0, 160, 0), 0%)');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(1200);
const after = await page.evaluate(() => {
  const gs = window.app.doc.pages[0].frames.filter(f => f.props.gradient);
  return { n: window.app.doc.pages[0].frames.length, g: gs.map(f => ({ angle: f.props.gradient.angle, first: f.props.gradient.stops[0].color, fill: f.props.fill.space })), diag: document.querySelector('.src-diag')?.textContent || '' };
});
ok(after.n === before.n, `frame count stable after the live edit (${after.n})`);
ok(after.g.length === 1 && after.g[0].angle === 90 && after.g[0].first.g === 160 && after.g[0].fill === 'none', `edit became the document: ${JSON.stringify(after.g)}`);
ok(/parsed cleanly/i.test(after.diag), 'diagnostics report a clean parse: ' + after.diag);
const top = await sample(0.5, 0.06), bottom = await sample(0.5, 0.94);
ok(top[1] > 120 && bottom[2] > 200, `canvas follows the code edit: top ${top} → bottom ${bottom}`);

// 4. Round trip is stable: re-export and re-parse changes nothing.
const stable = await page.evaluate(async () => {
  const a = window.app, ta = () => document.querySelector('.src-ta').value;
  a.syncSourceFromDoc(); const s1 = ta();
  ta_edit: { const el = document.querySelector('.src-ta'); el.dispatchEvent(new Event('input', { bubbles: true })); }
  await new Promise(r => setTimeout(r, 1000));   // re-parse the exported text ...
  a.syncSourceFromDoc();                         // ... and export again
  return s1 === ta();
});
ok(stable, 'source is a fixed point after the edit');

// 5. Fault isolation: a frame that cannot paint is reported once and the rest of the canvas stays sane.
const iso = await page.evaluate(() => {
  const a = window.app, ctx = a.renderer.ctx;
  const bad = a.doc.pages[0].frames.find(f => f.props.gradient);
  const saved = bad.props.gradient;
  bad.props.gradient = { type: 'linear', angle: 0, stops: {} };   // not iterable: painting this frame throws
  const t0 = ctx.getTransform();
  a.renderer.draw({}); a.renderer.draw({}); a.renderer.draw({});
  const t1 = ctx.getTransform();
  const same = ['a', 'b', 'c', 'd', 'e', 'f'].every(k => Math.abs(t0[k] - t1[k]) < 1e-9);
  bad.props.gradient = saved;
  return same;
});
ok(iso, 'a frame that throws while painting leaves the canvas transform untouched');
const nErr = errors.filter(e => e.startsWith('CONSOLE: Paint failed')).length;
ok(nErr === 1, `…and its failure is reported once, not every redraw (${nErr})`);

// 6. Removing the gradient restores a plain fill in the source.
await page.evaluate((id) => { const a = window.app; const f = a.doc.pages[0].frames.find(x => x.props.gradient); a.doc.transaction('Remove gradient', () => { delete f.props.gradient; f.props.fill = { space: 'rgb', r: 20, g: 180, b: 160 }; }); }, target.id);
await page.waitForTimeout(900);
ok(!/gradient\./.test(await page.evaluate(() => document.querySelector('.src-ta').value)), 'source drops the gradient when it is removed');

await page.screenshot({ path: SHOTS + '/gradient.png' });
const fatal = errors.filter(e => !e.startsWith('CONSOLE: Paint failed'));
ok(fatal.length === 0, 'no other page errors' + (fatal.length ? ': ' + fatal.slice(0, 3).join(' | ') : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
