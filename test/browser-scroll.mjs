/** Every page of a document is scrollable on one pasteboard, bound (facing pages) or not. */
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';

const URL = APP_URL;
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

for (const facing of [false, true]) {
  const tag = facing ? 'bound (facing pages)' : 'unbound';
  // Grow the sample to 6 pages, bound or not, and rebuild the spreads.
  await page.evaluate((facing) => {
    const a = window.app, d = a.doc;
    d.data.setup.facingPages = facing;
    while (d.pages.length < 6) d.addPage();
    d.rebuildSpreads(); a.renderer.invalidate(); a.view.spreadIndex = 0; a.fitSpread();
  }, facing);
  await page.waitForTimeout(300);

  const L = await page.evaluate(() => {
    const l = window.app.renderer.spreadLayout();
    return { pages: l.pages.length, docPages: window.app.doc.pages.length, spreads: l.spreads.map(s => ({ y: s.y, h: s.h })), totalH: l.totalH };
  });
  ok(L.pages === L.docPages, `${tag}: layout holds all ${L.docPages} pages (got ${L.pages})`);
  let stacked = true;
  for (let i = 1; i < L.spreads.length; i++) if (L.spreads[i].y < L.spreads[i - 1].y + L.spreads[i - 1].h) stacked = false;
  ok(stacked, `${tag}: ${L.spreads.length} spreads stack without overlapping`);

  // Wheel-scroll from the first spread to the last; the active spread must follow.
  const box = await page.evaluate(() => { const r = document.querySelector('canvas:not(.ruler-h):not(.ruler-v)').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.move(box.x, box.y);
  const seen = new Set();
  const start = await page.evaluate(() => window.app.view.spreadIndex);
  for (let i = 0; i < 80; i++) {
    await page.mouse.wheel(0, 120);
    seen.add(await page.evaluate(() => window.app.view.spreadIndex));
  }
  const end = await page.evaluate(() => ({ s: window.app.view.spreadIndex, n: window.app.doc.data.spreads.length, status: window.app.statusLeft.textContent }));
  ok(seen.size === L.spreads.length && start === 0, `${tag}: scrolling passes through every spread (saw ${[...seen].join(',')})`);
  const navVal = await page.evaluate(() => document.querySelector('.page-nav input').value);
  const wantNav = await page.evaluate(() => String(window.app.renderer.spreadLayout().active[0].page.number));
  ok(navVal === wantNav, `${tag}: page box follows the scroll (${navVal})`);
  ok(end.s === end.n - 1, `${tag}: scroll stops at the last spread (${end.s}) — status "${end.status}"`);

  // Scrolling can't lose the document: keep going and the view must stay on it.
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 400);
  const lost = await page.evaluate(() => {
    const a = window.app, l = a.renderer.spreadLayout(), r = a.canvas.getBoundingClientRect();
    const cy = r.height / 2 / a.view.zoom - a.view.panY;
    return cy > l.totalH + 200;
  });
  ok(!lost, `${tag}: scrolling past the end is clamped`);

  // Scroll back up: the first spread comes back.
  for (let i = 0; i < 140; i++) await page.mouse.wheel(0, -400);
  ok(await page.evaluate(() => window.app.view.spreadIndex) === 0, `${tag}: scrolling back up returns to spread 1`);

  // Frames on a later page are hit-testable and selectable where they are scrolled to.
  const hit = await page.evaluate(() => {
    const a = window.app, d = a.doc;
    const target = d.pages[d.pages.length - 1];
    const f = d.makeFrame('rect', { x: 40, y: 40, w: 120, h: 90 }, { layer: a.activeLayer });
    d.transaction('test frame', () => d.addFrame(target.id, f));
    a.view.spreadIndex = d.spreadOfPage(target.id); a.fitSpread();
    const pl = a.renderer.spreadLayout().pages.find(p => p.page.id === target.id);
    const hitf = a.interaction.hitTest({ x: pl.x + 80, y: pl.y + 80 });
    return { found: hitf?.frame?.id === f.id, active: a.view.spreadIndex, last: d.data.spreads.length - 1, pageAtOk: a.interaction.pageAt({ x: pl.x + 5, y: pl.y + 5 })?.page.id === target.id };
  });
  ok(hit.found, `${tag}: frame on the last page is hit-testable in the long scroll`);
  ok(hit.pageAtOk, `${tag}: pageAt resolves the right page`);
  ok(hit.active === hit.last, `${tag}: Fit Spread centres the last spread`);

  // "Current page" commands act on the spread you are looking at, not page 1.
  const cur = await page.evaluate(() => { const a = window.app; return { idx: a.currentPageIndex(), want: a.doc.pageIndex(a.doc.data.spreads[a.view.spreadIndex].pages[0]) }; });
  ok(cur.idx === cur.want, `${tag}: current page is the active spread's first page (${cur.idx})`);

  await page.screenshot({ path: `${SHOTS}/scroll-${facing ? 'bound' : 'unbound'}.png` });
  // Back to the first spread for the next round, and remove the test frame.
  await page.evaluate(() => { const a = window.app, d = a.doc; for (const p of d.pages) p.frames = p.frames.filter(f => f.type !== 'rect' || f.w !== 120 || f.h !== 90); a.view.spreadIndex = 0; a.fitSpread(); });
}

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
