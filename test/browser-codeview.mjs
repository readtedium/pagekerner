/** Code the layout editor can't model: compiled view, Save / reopen, and no loss of the layout's own data. */
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { chromium, EXE, APP_URL, SHOTS } from './browser-env.mjs';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
page.setDefaultTimeout(60000);
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.app?.renderer, null, { timeout: 30000 });
await page.waitForTimeout(2000);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; console.log('FAIL ' + m); } };
const inCode = (name) => page.waitForFunction(n => window.app.code && (!n || window.app.code.name === n), name, { timeout: 90000 });
const data = () => page.evaluate(() => { const d = window.app.doc.data; return JSON.stringify([d.paraStyles, d.masters, d.swatches, d.pages]); });
const open = async (path) => {
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => { window.app.openDoc(); });
  await (await chooser).setFiles(path);
};
const save = async (name) => {
  const got = page.waitForEvent('download');
  await page.evaluate(() => { window.app.saveDoc(); });
  const path = join(SHOTS, name);
  await (await got).saveAs(path);
  return path;
};

ok(await page.evaluate(async () => {
  const { parseTypstSource } = await import(new URL('src/edit/typst-parse.js', document.baseURI).href);
  return !parseTypstSource(window.app.buildExport().source, { preserved: window.app.doc.data }).lossy;
}), "the app's own export of the sample is not mistaken for code it can't model");

await page.evaluate(() => window.app.toggleSrcEditor('code'));
const before = await data();
const code = await page.evaluate(() => window.app.buildExport().source + '\n#for i in range(3) [ loop #i ]\n');
await page.fill('.src-ta', code);
await inCode();
ok(await page.$('.compiled iframe') !== null, 'a loop in the code switches to the compiled view');
ok(await data() === before, 'the layout underneath is untouched');
await page.evaluate(() => { document.activeElement.blur(); });
await page.keyboard.press('Delete');
const zip = await save('codeview.zip');

await page.evaluate(() => window.app.loadSample());
await open(zip);
await inCode('codeview');
ok(await page.evaluate(() => window.app.code.source.includes('#for i in range(3)')), 'the saved file reopens as code');
ok(await data() === before, 'with its styles, masters, swatches and guides');

const bare = join(SHOTS, 'bare.typ');
writeFileSync(bare, '#set text(font: "DejaVu Sans Mono")\n#for i in range(3) [ line #i ]\n');
await open(bare);
await inCode('bare');
ok(await page.evaluate(() => window.app.code.warnings.length === 0), 'the typewriter face the Typst CLI builds in is available');
ok(!readFileSync(await save('bare.zip')).includes('pk-model'), "a plain .typ is saved without another document's layout data");

const title = await page.evaluate(() => window.app.titleEl.textContent);
writeFileSync(join(SHOTS, 'broken.typ'), '#for i in');
await open(join(SHOTS, 'broken.typ'));
await page.waitForSelector('text=Could not open');
ok(await page.evaluate(() => window.app.titleEl.textContent) === title, 'a file that neither compiles nor parses is refused, leaving things as they were');

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors[0] : ''));
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
