/** Exercise colour selection, rotation and hex entry through the real UI. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';
const OUT = SHOTS;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 3).join('\n')));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(5000);

// Select the cyan rectangle (a shape with a fill).
const rectId = await page.evaluate(() => {
  const p = window.app.doc.pages[0];
  const f = p.frames.find(f => f.type === 'rect' && f.w > 100);
  window.app.setSelection([f.id]);
  return f.id;
});
console.log('selected rect', rectId);
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/01-selected.png` });

// Click the Fill button in the Appearance section.
const fillBtn = page.locator('.panel-body .panel-section', { hasText: 'Appearance' }).locator('button').first();
console.log('fill button text:', await fillBtn.innerText().catch(() => 'n/a'));
await fillBtn.click();
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/02-fill-menu.png` });
const menuItems = await page.locator('.dropdown .mi').allInnerTexts();
console.log('menu items:', JSON.stringify(menuItems));

// Choose "Custom colour…"
const custom = page.locator('.dropdown .mi', { hasText: 'Custom colour' });
if (await custom.count()) {
  await custom.click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/03-color-dialog.png` });
  const dialogInfo = await page.evaluate(() => {
    const m = document.querySelector('.modal');
    if (!m) return { modal: false };
    return {
      modal: true,
      title: m.querySelector('header')?.innerText,
      inputs: [...m.querySelectorAll('input')].map(i => ({ type: i.type, value: i.value })),
      buttons: [...m.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean),
    };
  });
  console.log('dialog:', JSON.stringify(dialogInfo, null, 1));

  // Try typing into the R field.
  const rField = page.locator('.modal input[type=number]').first();
  if (await rField.count()) {
    await rField.fill('250');
    await rField.press('Enter');
    await page.waitForTimeout(300);
    const previewBg = await page.evaluate(() => {
      const divs = [...document.querySelectorAll('.modal .content > div')];
      const pv = divs.find(d => d.style.height === '46px');
      return pv ? pv.style.background : null;
    });
    console.log('preview after R=250:', previewBg);
  }
  // Apply
  const apply = page.locator('.modal footer button', { hasText: 'Apply' });
  if (await apply.count()) {
    await apply.click();
    await page.waitForTimeout(500);
    const fillNow = await page.evaluate((id) => {
      const f = window.app.doc.findFrame(id).frame;
      return JSON.stringify(f.props.fill);
    }, rectId);
    console.log('fill after apply:', fillNow);
  }
  await page.screenshot({ path: `${OUT}/04-after-apply.png` });
}

// Rotation test: set rotation via the options bar and inspect the drawn result.
await page.evaluate((id) => {
  const f = window.app.doc.findFrame(id).frame;
  window.app.doc.transaction('rotate', () => { f.props.rotation = 30; });
  window.app.requestDraw();
}, rectId);
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/05-rotated-30.png` });

// Where does the renderer think the corners are vs. where hit-testing looks?
const rotInfo = await page.evaluate((id) => {
  const a = window.app;
  const f = a.doc.findFrame(id).frame;
  const b = a.interaction.selectionBounds();
  return { frame: { x: f.x, y: f.y, w: f.w, h: f.h, rot: f.props.rotation }, bounds: b };
}, rectId);
console.log('rotation info:', JSON.stringify(rotInfo));

console.log('\nERRORS:', errs.length ? errs.join('\n---\n') : '(none)');
await browser.close();