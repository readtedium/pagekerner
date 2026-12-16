import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(5000);

// --- rotation geometry check on a clean square ---
const rot = await page.evaluate(() => {
  const a = window.app;
  const pl = a.renderer.spreadLayout().pages[0];
  let id;
  a.doc.transaction('t', () => {
    const f = a.doc.makeFrame('rect', { x: 200, y: 300, w: 100, h: 100 }, { layer: a.activeLayer });
    f.props.rotation = 30;
    a.doc.addFrame(pl.page.id, f);
    id = f.id;
  });
  a.setSelection([id]);
  const b = a.interaction.selectionBounds();
  const f = a.doc.findFrame(id).frame;
  // expected: centre (250,350), rotated bbox of 100x100 at 30deg
  const rad = 30 * Math.PI / 180;
  const half = (100 * Math.cos(rad) + 100 * Math.sin(rad)) / 2;
  return {
    frame: { x: f.x, y: f.y, w: f.w, h: f.h, rot: f.props.rotation },
    bounds: b ? { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.w.toFixed(2), h: +b.h.toFixed(2) } : null,
    expected: { x: +(250 - half).toFixed(2), y: +(350 - half).toFixed(2), w: +(2 * half).toFixed(2), h: +(2 * half).toFixed(2) },
    pageLayout: { x: pl.x, y: pl.y },
  };
});
console.log('ROTATION', JSON.stringify(rot, null, 1));

// Does clicking a rotated shape's visible area select it?
const hit = await page.evaluate(() => {
  const a = window.app;
  const pl = a.renderer.spreadLayout().pages[0];
  const f = a.doc.allFrames().map(x => x.frame).find(f => f.type === 'rect' && f.w === 100 && f.props.rotation === 30);
  a.setSelection([]);
  // centre should hit; a corner of the unrotated box should NOT
  const centre = a.interaction.hitTest({ x: pl.x + f.x + 50, y: pl.y + f.y + 50 });
  const oldCorner = a.interaction.hitTest({ x: pl.x + f.x + 2, y: pl.y + f.y + 2 });
  return { centreHit: centre?.frame.id === f.id, cornerHit: oldCorner?.frame.id === f.id };
});
console.log('HIT-TEST', JSON.stringify(hit));

// --- colour dialog structure ---
await page.evaluate(() => {
  const a = window.app;
  const f = a.doc.allFrames().map(x => x.frame).find(f => f.type === 'rect' && f.w === 100);
  a.setSelection([f.id]);
});
await page.waitForTimeout(300);
await page.locator('.panel-body .panel-section', { hasText: 'Appearance' }).locator('button').first().click();
await page.waitForTimeout(300);
await page.locator('.dropdown .mi', { hasText: 'Custom colour' }).click();
await page.waitForTimeout(400);
const dlg = await page.evaluate(() => {
  const m = document.querySelector('.modal');
  const content = m.querySelector('.content');
  return {
    contentChildren: [...content.children].map(c => ({ tag: c.tagName, cls: c.className, h: c.style.height, kids: c.children.length })),
    numberInputs: [...m.querySelectorAll('input[type=number]')].map(i => ({ v: i.value, label: i.parentElement.querySelector('label')?.innerText })),
  };
});
console.log('DIALOG', JSON.stringify(dlg, null, 1));

// change G via typing then Enter, check preview + apply
const gField = page.locator('.modal input[type=number]').nth(1);
await gField.fill('200');
await gField.press('Enter');
await page.waitForTimeout(250);
const afterG = await page.evaluate(() => {
  const m = document.querySelector('.modal');
  const pv = [...m.querySelectorAll('.content div')].find(d => d.style.height === '46px');
  return { preview: pv?.style.background, inputs: [...m.querySelectorAll('input[type=number]')].map(i => i.value) };
});
console.log('AFTER G=200', JSON.stringify(afterG));
console.log('ERRORS', errs);
await browser.close();