/**
 * Where the tests find things, so they run from any checkout on any machine.
 *
 * Tools are looked up in this order: environment variable, optional `test/local.json` (git-ignored),
 * then PATH. A test that needs a tool that isn't there SKIPS with an explanation (exit code 77); it
 * never fails because of the machine it runs on. Set PK_STRICT=1 to make skips count as failures (CI).
 *
 *   TYPST_BIN   native Typst CLI, version 0.15.x        (typst-parity tests)   https://typst.app/open-source
 *   PK_TMP      scratch directory for generated files    (default: <os tmpdir>/pagekerner-test)
 *
 * test/local.json example:  { "typst": "/opt/typst/typst", "chrome": "/usr/bin/chromium", "playwright": "/path/playwright-core/index.mjs" }
 */
import { existsSync, readFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname, delimiter } from 'path';
import { fileURLToPath } from 'url';

/** Repository root, with a trailing slash. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..') + '/';

export const LOCAL = (() => { try { return JSON.parse(readFileSync(join(ROOT, 'test/local.json'), 'utf8')); } catch { return {}; } })();

/** A scratch directory for generated files (created on demand). */
export function work(name = '') {
  const dir = join(process.env.PK_TMP || join(tmpdir(), 'pagekerner-test'), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Absolute path of an executable on PATH, or null. */
export function which(cmd) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, cmd + ext);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

const pick = (...candidates) => candidates.find(c => c && existsSync(c)) || null;

/** Native Typst compiler (null when not installed). */
export const TYPST = pick(process.env.TYPST_BIN, LOCAL.typst, which('typst'));
/** poppler's pdftoppm, used to render PDFs for pixel checks (null when not installed). */
export const PDFTOPPM = pick(process.env.PDFTOPPM, LOCAL.pdftoppm, which('pdftoppm'));
/** Ghostscript, used only to validate patched PDFs (null when not installed). */
export const GS = pick(process.env.GS_BIN, LOCAL.gs, which('gs'));

/** Stop this test as "skipped" (exit 77) with a reason. */
export function skipAll(reason) {
  console.log(`SKIP ${reason}`);
  process.exit(77);
}

export const NEED_TYPST = 'native Typst CLI not found — install Typst 0.15.x (https://typst.app/open-source) and put it on PATH, or set TYPST_BIN';

/** Decode a binary PPM (P6), as written by `pdftoppm` without -png: { w, h, px(x, y) -> [r, g, b] }. */
export function readPPM(buf) {
  let i = 0;
  const token = () => { while (/\s/.test(String.fromCharCode(buf[i]))) i++; let t = ''; while (!/\s/.test(String.fromCharCode(buf[i]))) t += String.fromCharCode(buf[i++]); return t; };
  if (token() !== 'P6') throw new Error('not a P6 ppm');
  const w = +token(), h = +token(); token(); i++;      // maxval, then one whitespace byte
  return { w, h, px: (x, y) => [buf[i + (y * w + x) * 3], buf[i + (y * w + x) * 3 + 1], buf[i + (y * w + x) * 3 + 2]] };
}
