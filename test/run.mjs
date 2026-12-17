/** Run all node-side checks. Browser checks are separate (test/browser-*.mjs). */
import { spawnSync } from 'child_process';
import { readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const here = dirname(fileURLToPath(import.meta.url));
const suites = [
  ['text surgery (run preservation)', 'textedit.mjs'],
  ['layout parity vs Typst', 'layout-diff.mjs'],
  ['font parity vs Typst', 'font-parity.mjs'],
  ['export compiles', 'export-test.mjs'],
  ['source round-trip (export → parse)', 'typst-parse.mjs'],
  ['color management (ICC)', 'colorcms.mjs'],
  ['color CMS vs lcms fixtures', 'colorcms-fixtures.mjs'],
  ['text paint vs measure', 'text-paint.mjs'],
  ['small caps vs Typst', 'smallcaps-parity.mjs'],
  ['blend modes in PDF', 'blend-pdf.mjs'],
  ['Typst wasm compiler', 'wasm-compiler.mjs'],
  ['save / open package', 'save-package.mjs'],
  ['export as Typst package', 'package-export.mjs'],
  ['starter templates', 'templates.mjs'],
  ['static server', 'server.mjs'],
  ['markdown', 'markdown.mjs'],
  ['generators, knobs and colour', 'generators.mjs'],
];

// Syntax-check every module before running the suites.
{
  const root = join(here, '..');
  const files = [];
  const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) files.push(p); } };
  walk(join(root, 'src')); files.push(join(root, 'vendor/wasm/typst-worker.js'));
  let bad = 0;
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) { bad++; console.log('SYNTAX ' + f + '\n' + r.stderr.split('\n').slice(0, 3).join('\n')); }
  }
  console.log(bad ? `\n${bad} file(s) failed syntax check` : `syntax OK (${files.length} files)`);
  if (bad) process.exit(1);
}

const strict = !!process.env.PK_STRICT;   // CI: a skipped suite is a failure
let failed = 0, skipped = 0;
for (const [name, file] of suites) {
  process.stdout.write(`\n── ${name} ──\n`);
  const r = spawnSync(process.execPath, [join(here, file)], { encoding: 'utf8', timeout: 300000 });
  const out = (r.stdout || '') + (r.stderr || '');
  console.log(out.trim().split('\n').slice(-12).join('\n'));
  if (r.status === 77) { skipped++; if (strict) { failed++; console.log('FAILED (skipped, PK_STRICT is set)'); } else console.log('SKIPPED'); }
  else if (r.status !== 0) { failed++; console.log(`FAILED (${r.status})`); }
}
const ran = suites.length - skipped;
console.log(`\n${ran - (failed - (strict ? skipped : 0))}/${ran} suites passed` + (skipped ? `, ${skipped} skipped (missing tools — see the SKIP lines above)` : ''));
process.exit(failed ? 1 : 0);
