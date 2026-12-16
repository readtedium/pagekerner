import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message + ' | ' + (e.stack||'').split('\n')[1]));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(5000);

// select the big cyan rect
const id = await page.evaluate(() => {
  const f = window.app.doc.pages[0].frames.find(f => f.type === 'rect' && f.w > 100);
  window.app.setSelection([f.id]); return f.id;
});
const fillOf = () => page.evaluate(i => JSON.stringify(window.app.doc.findFrame(i).frame.props.fill), id);
console.log('initial fill', await fillOf());

// 1) click a swatch in the Fill dropdown
await page.locator('.panel-body .panel-section', { hasText: 'Appearance' }).locator('button').first().click();
await page.waitForTimeout(250);
await page.locator('.dropdown .mi', { hasText: /^Magenta$/ }).click();
await page.waitForTimeout(400);
console.log('after Magenta swatch:', await fillOf());

// 2) Swatches panel click
await page.locator('.panel-tab', { hasText: 'Swatches' }).click();
await page.waitForTimeout(300);
const swCount = await page.locator('.swatch-grid .swatch').count();
console.log('swatch count', swCount);
await page.locator('.swatch-grid .swatch').nth(6).click();  // Yellow
await page.waitForTimeout(400);
console.log('after swatch panel click:', await fillOf());

// 3) native colour input inside dialog
await page.locator('.panel-tab', { hasText: 'Properties' }).click();
await page.waitForTimeout(300);
await page.locator('.panel-body .panel-section', { hasText: 'Appearance' }).locator('button').first().click();
await page.waitForTimeout(250);
await page.locator('.dropdown .mi', { hasText: 'Custom colour' }).click();
await page.waitForTimeout(400);
const colorInput = page.locator('.modal input[type=color]');
console.log('color input present:', await colorInput.count());
await colorInput.evaluate(el => { el.value = '#ff8800'; el.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(250);
const nums = await page.locator('.modal input[type=number]').evaluateAll(els => els.map(e => e.value));
console.log('RGB fields after hex #ff8800:', JSON.stringify(nums));
await page.locator('.modal footer button', { hasText: 'Apply' }).click();
await page.waitForTimeout(400);
console.log('after colour-input apply:', await fillOf());

// 3b) hex text entry in CMYK mode (the previously broken path)
await page.locator('.panel-body .panel-section', { hasText: 'Appearance' }).locator('button').first().click();
await page.waitForTimeout(250);
await page.locator('.dropdown .mi', { hasText: 'Custom colour' }).click();
await page.waitForTimeout(400);
const modeInfo = await page.evaluate(() => {
  const m = document.querySelector('.modal');
  return {
    activeTab: [...m.querySelectorAll('.seg button')].find(b => b.classList.contains('on'))?.innerText,
    hasPicker: !!m.querySelector('input[type=color]'),
    hasHex: !!m.querySelector('input[type=text]'),
  };
});
console.log('dialog in CMYK mode:', JSON.stringify(modeInfo));
const hexField = page.locator('.modal input[type=text]').first();
await hexField.fill('#3a7');
await hexField.press('Enter');
await page.waitForTimeout(300);
const hexNums = await page.locator('.modal input[type=number]').evaluateAll(els => els.map(e => e.value));
console.log('fields after hex #3a7:', JSON.stringify(hexNums));
await page.locator('.modal footer button', { hasText: 'Apply' }).click();
await page.waitForTimeout(400);
console.log('after shorthand hex apply:', await fillOf());

// 4) rotation via drag on the rotation handle
await page.evaluate(i => window.app.setSelection([i]), id);
await page.waitForTimeout(300);
const geo = await page.evaluate(i => {
  const a = window.app;
  const b = a.interaction.selectionBounds();
  const top = { x: b.x + b.w / 2, y: b.y - 18 / a.view.zoom };
  const s = a.renderer.worldToScreen(top);
  const r = a.canvas.getBoundingClientRect();
  return { sx: s.x + r.left, sy: s.y + r.top, bounds: b, zoom: a.view.zoom };
}, id);
console.log('rotate handle screen pos', JSON.stringify(geo));
await page.mouse.move(geo.sx, geo.sy);
await page.waitForTimeout(150);
const cursor = await page.evaluate(() => window.app.canvas.style.cursor);
console.log('cursor over rotate handle:', cursor);
await page.mouse.down();
await page.mouse.move(geo.sx + 90, geo.sy + 60, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
const rotAfter = await page.evaluate(i => window.app.doc.findFrame(i).frame.props.rotation, id);
console.log('rotation after drag:', rotAfter);

console.log('ERRORS', errs.length ? errs : '(none)');
await browser.close();