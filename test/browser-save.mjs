/** The real Save and Open buttons: a download that is a Typst zip, and a file chooser that reopens it. */
import { writeFileSync, readFileSync } from 'fs';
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

// The File menu saves a zip.
const menu = await page.evaluate(() => window.app.fileMenu().map(m => m.label).filter(Boolean));
ok(menu.includes('Save (.zip)'), `File menu offers Save (.zip) (${menu.filter(l => /Save|Open/.test(l)).join(', ')})`);

// Something distinctive to look for after reopening.
const before = await page.evaluate(() => {
  const d = window.app.doc;
  d.data.meta.title = 'Round Trip Check';
  const m = d.data.setup.margin;
  return { styles: d.data.paraStyles.map(s => s.name), margin: { ...m }, pages: d.pages.length, frames: d.pages.map(p => p.frames.length), swatches: d.data.swatches.length };
});

// Save through the real button path and capture the download.
const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.app.saveDoc())]);
const path = work('browser-save') + '/' + dl.suggestedFilename();
await dl.saveAs(path);
ok(/^Round_Trip_Check\.zip$/.test(dl.suggestedFilename()), `downloads <title>.zip (${dl.suggestedFilename()})`);
const bytes = readFileSync(path);
ok(bytes[0] === 0x50 && bytes[1] === 0x4b, 'the download is a zip archive');

// Ruin the live document, then open the saved file through the real file chooser.
await page.evaluate(() => {
  const d = window.app.doc;
  d.data.meta.title = 'Something Else';
  d.data.paraStyles.length = 0; d.data.setup.margin.top = 1;
  d.pages[0].frames.length = 0;
});
const openViaMenu = async () => {            // a real click: browsers ignore a script's input.click()
  await page.click('.menubar >> text=File');
  const chooserP = page.waitForEvent('filechooser');
  await page.click('text=Open…');
  return chooserP;
};
const chooser = await openViaMenu();
await chooser.setFiles(path);
await page.waitForFunction(() => window.app.doc.data.meta.title === 'Round Trip Check', null, { timeout: 15000 });
const after = await page.evaluate(() => {
  const d = window.app.doc;
  return { styles: d.data.paraStyles.map(s => s.name), margin: { ...d.data.setup.margin }, pages: d.pages.length, frames: d.pages.map(p => p.frames.length), swatches: d.data.swatches.length,
    toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ') };
});
ok(JSON.stringify(after.styles) === JSON.stringify(before.styles), `style names come back (${after.styles.length} styles)`);
ok(JSON.stringify(after.margin) === JSON.stringify(before.margin), 'margins come back exactly');
ok(after.pages === before.pages && JSON.stringify(after.frames) === JSON.stringify(before.frames), `pages and frames come back (${after.pages} pages, ${after.frames.join('/')} frames)`);
ok(after.swatches === before.swatches, 'swatches come back');
ok(/Document opened/.test(after.toast) && !/errors|damaged/.test(after.toast), `opens cleanly (${after.toast})`);

// The canvas shows it, and the dock source matches.
await page.waitForTimeout(500);
await page.evaluate(() => window.app.toggleSrcEditor('code'));
await page.waitForTimeout(500);
const src = await page.evaluate(() => document.querySelector('.src-ta').value);
ok(/title: "Round Trip Check"/.test(src) && !/pk-model/.test(src), 'the code pane shows the document without the embedded model block');

// Hand-edit main.typ in the saved zip's source form: open a bare .typ with a change.
const typ = await page.evaluate(async () => {
  const P = await import('/src/doc/package.js');
  const { source } = window.app.buildExport();
  const bytes = await P.packDocument(window.app.doc.toJSON(), source);
  const files = await P.readZip(bytes);
  return new TextDecoder().decode(files.get('main.typ'));
});
const edited = typ.replace(/title: "Round Trip Check"/, 'title: "Edited Elsewhere"');
const typPath = work('browser-save') + '/main.typ';
writeFileSync(typPath, edited);
const chooser2 = await openViaMenu();
await chooser2.setFiles(typPath);
await page.waitForFunction(() => window.app.doc.data.meta.title === 'Edited Elsewhere', null, { timeout: 15000 });
const merged = await page.evaluate(() => window.app.doc.data.paraStyles.map(s => s.name));
ok(JSON.stringify(merged) === JSON.stringify(before.styles), 'a hand-edited .typ opens with the edit applied and style names kept');

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors[0] : ''}`);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
