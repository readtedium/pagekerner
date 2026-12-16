/** Run every browser test (test/browser-*.mjs), each against its own app server. See test/browser-env.mjs. */
import { spawnSync } from 'child_process';
import { readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter(f => /^browser-(?!env|run).*\.mjs$/.test(f)).sort();
const strict = !!process.env.PK_STRICT;
let failed = 0, skipped = 0;
for (const f of files) {
  process.stdout.write(`\n── ${f.replace(/^browser-|\.mjs$/g, '')} ──\n`);
  const r = spawnSync(process.execPath, [join(here, f)], { encoding: 'utf8', timeout: 300000 });
  const out = ((r.stdout || '') + (r.stderr || '')).trim().split('\n');
  console.log(out.filter(l => /^(FAIL|SKIP)|passed,|Error/.test(l)).join('\n') || out.slice(-4).join('\n'));
  if (r.status === 77) { skipped++; if (strict) failed++; }
  else if (r.status !== 0) { failed++; console.log(`FAILED (${r.status})`); }
}
const ran = files.length - skipped;
console.log(`\n${ran - (failed - (strict ? skipped : 0))}/${ran} browser suites passed` + (skipped ? `, ${skipped} skipped (no Playwright/Chrome — see SKIP lines)` : ''));
process.exit(failed ? 1 : 0);
