/** File > Export as Typst Package…: validation in the dialog, and a real download with the expected files. */
import { readFileSync } from 'fs';
import { chromium, EXE, APP_URL } from './browser-env.mjs';
import { work } from './env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app && window.app.renderer, null, { timeout: 30000 });
await page.waitForTimeout(1500);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };

await page.click('.menubar >> text=File');
await page.click('text=Export as Typst Package…');
await page.waitForSelector('.modal');
const defaults = await page.evaluate(() => ({
  title: document.querySelector('.modal header').textContent.trim(),
  name: document.querySelector('.modal input[type=text]').value,
  version: document.querySelectorAll('.modal input[type=text]')[1].value,
}));
ok(/Typst Package/.test(defaults.title) && defaults.name === 'quarterly-review' && defaults.version === '0.1.0', `dialog opens with sensible defaults (${defaults.name} ${defaults.version})`);

// An invalid name is explained, and nothing downloads.
const nameInput = page.locator('.modal input[type=text]').first();
await nameInput.fill('Bad Name'); await nameInput.dispatchEvent('change');
let downloaded = false;
page.once('download', () => { downloaded = true; });
await page.click('text=Export package');
await page.waitForTimeout(400);
const msg = await page.evaluate(() => [...document.querySelectorAll('.modal .diag')].map(x => x.textContent).join(' | '));
ok(/lowercase/.test(msg) && !downloaded, `a bad name is explained and nothing is exported (${msg.slice(0, 70)}…)`);

// A good one downloads.
await nameInput.fill('quarterly-kit'); await nameInput.dispatchEvent('change');
await page.evaluate(() => { const n = document.querySelector('.modal .diag'); n && n.remove(); });
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Export package')]);
const path = work('browser-package') + '/' + dl.suggestedFilename();
await dl.saveAs(path);
ok(dl.suggestedFilename() === 'quarterly-kit-0.1.0.zip', `downloads <name>-<version>.zip (${dl.suggestedFilename()})`);
const b64 = readFileSync(path).toString('base64');
const listing = await page.evaluate(async (b64) => {
  const P = await import('/src/doc/package.js');
  const files = await P.readZip(Uint8Array.from(atob(b64), c => c.charCodeAt(0)), { lookThroughFolder: false });
  return { names: [...files.keys()].sort(), lib: new TextDecoder().decode(files.get('quarterly-kit/0.1.0/lib.typ')) };
}, b64);
ok(listing.names.join() === 'quarterly-kit/0.1.0/LICENSE,quarterly-kit/0.1.0/README.md,quarterly-kit/0.1.0/lib.typ,quarterly-kit/0.1.0/template/main.typ,quarterly-kit/0.1.0/typst.toml', `the zip is laid out as <name>/<version>/… (${listing.names.length} files)`);
const styleCount = (listing.lib.match(/^#let ps-/gm) || []).length;
ok(styleCount >= 7, `every paragraph style of the sample is a function (${styleCount})`);
const report = await page.evaluate(() => [...document.querySelectorAll('.modal .diag')].map(x => x.textContent).join(' | '));
ok(/Exported quarterly-kit-0\.1\.0\.zip/.test(report) && /packages\/local/.test(report), 'the dialog says what was exported and where to put it');

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors[0] : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
