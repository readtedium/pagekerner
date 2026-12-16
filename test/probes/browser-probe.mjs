/** Drive the app in a real browser, save screenshots, and probe internal state. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const URL = APP_URL;
const OUT = SHOTS;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 4).join('\n')));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(6000);

const state = async (label) => {
  const s = await page.evaluate(() => {
    const a = window.app;
    const l = a.renderer.spreadLayout();
    return {
      zoom: a.view.zoom, panX: a.view.panX, panY: a.view.panY, spreadIndex: a.view.spreadIndex,
      pages: l.pages.map(p => ({ x: p.x, y: p.y, w: p.w, h: p.h, num: p.page.number })),
      spreadW: l.width, spreadH: l.height,
      canvasW: a.canvas.width, canvasH: a.canvas.height,
      cssW: a.canvas.getBoundingClientRect().width, cssH: a.canvas.getBoundingClientRect().height,
      selection: a.selection.length, tool: a.tool,
      frameCount: a.doc.pages.reduce((n, p) => n + p.frames.length, 0),
    };
  });
  console.log(label, JSON.stringify(s));
  return s;
};

await page.screenshot({ path: `${OUT}/01-initial.png` });
await state('INITIAL');

// Click the middle of the canvas (should be on the page).
const box = await page.locator('#stage').boundingBox();
console.log('canvas box', JSON.stringify(box));
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/02-after-click.png` });
await state('AFTER-CLICK');

// Click again elsewhere.
await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.3);
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/03-after-click2.png` });
await state('AFTER-CLICK2');

console.log('\nERRORS:', errors.length ? errors.join('\n---\n') : '(none)');
await browser.close();