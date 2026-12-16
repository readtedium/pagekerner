/** Hunt for the "page disappears on click" bug across interaction paths. */
import { chromium, EXE, APP_URL, SHOTS } from '../browser-env.mjs';

const URL = APP_URL;
const OUT = SHOTS;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: EXE, headless: true });

async function session(name, viewport, steps) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message + ' @ ' + (e.stack || '').split('\n')[1]));
  page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
  await page.waitForTimeout(5000);

  const probe = async () => page.evaluate(() => {
    const a = window.app;
    const l = a.renderer.spreadLayout();
    const cv = a.canvas;
    // Is anything actually painted? Sample the centre pixel region.
    const ctx = a.renderer.ctx;
    let nonBg = 0;
    try {
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 0; i < d.length; i += 4 * 997) {
        // pasteboard is #1b1d21
        if (!(d[i] === 27 && d[i + 1] === 29 && d[i + 2] === 33)) nonBg++;
      }
    } catch (e) { return { err: String(e) }; }
    return {
      zoom: +a.view.zoom.toFixed(3), panX: Math.round(a.view.panX), panY: Math.round(a.view.panY),
      spreadIdx: a.view.spreadIndex, spreads: a.doc.data.spreads.length,
      layoutPages: l.pages.length, spreadW: Math.round(l.width), spreadH: Math.round(l.height),
      cw: cv.width, ch: cv.height, nonBgSamples: nonBg, sel: a.selection.length,
    };
  });

  console.log(`\n=== ${name} (${viewport.width}x${viewport.height}) ===`);
  console.log('  start', JSON.stringify(await probe()));
  await page.screenshot({ path: `${OUT}/${name}-0-start.png` });
  let i = 1;
  for (const step of steps) {
    try { await step(page); } catch (e) { console.log('  step failed:', e.message.split('\n')[0]); }
    await page.waitForTimeout(500);
    const p = await probe();
    console.log(`  after step ${i}`, JSON.stringify(p));
    await page.screenshot({ path: `${OUT}/${name}-${i}.png` });
    if (p.nonBgSamples !== undefined && p.nonBgSamples < 5) console.log('  *** CANVAS LOOKS EMPTY ***');
    i++;
  }
  if (errors.length) console.log('  ERRORS:\n   ' + errors.slice(0, 6).join('\n   '));
  await page.close();
}

const centreClick = async (page) => {
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
};
const emptyClick = async (page) => {
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.click(b.x + 30, b.y + 30);
};
const dragOnPage = async (page) => {
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
};
const dblClick = async (page) => {
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height * 0.4);
};
const wheelZoom = async (page) => {
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
};
const nextPage = async (page) => { await page.click('[data-p="next"]'); };
const resizeSmall = async (page) => { await page.setViewportSize({ width: 900, height: 600 }); };

await session('A-normal', { width: 1600, height: 1000 }, [centreClick, emptyClick, dragOnPage, dblClick]);
await session('B-small', { width: 1024, height: 700 }, [centreClick, emptyClick, resizeSmall, centreClick]);
await session('C-nav', { width: 1600, height: 1000 }, [nextPage, centreClick, nextPage, centreClick]);
await session('D-zoom', { width: 1600, height: 1000 }, [wheelZoom, centreClick, dragOnPage]);

await browser.close();