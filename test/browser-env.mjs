/**
 * Setup shared by the browser tests: Playwright, a Chrome/Chromium, and the app server.
 *
 *   PK_PLAYWRIGHT  path to playwright-core's index.mjs     (default: `npm i -D playwright-core`)
 *   PK_CHROME      Chrome/Chromium executable              (default: found automatically, else Playwright's own)
 *   APP_URL        test an already-running server          (default: this file starts one on a free port)
 *
 * Importing this file skips the whole test (exit 77) when no browser can be found.
 */
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import { pathToFileURL } from 'url';
import { ROOT, LOCAL, work, which, skipAll } from './env.mjs';

export const SHOTS = work('shots');

async function loadPlaywright() {
  const explicit = process.env.PK_PLAYWRIGHT || LOCAL.playwright;
  const tries = explicit ? [pathToFileURL(explicit).href] : [];
  tries.push('playwright-core', 'playwright');
  for (const t of tries) { try { return await import(t); } catch { /* try the next */ } }
  return null;
}

/** Highest-versioned Chromium in Playwright's cache, or a system Chrome. */
function findChrome() {
  const explicit = process.env.PK_CHROME || process.env.CHROME_BIN || LOCAL.chrome;
  if (explicit && existsSync(explicit)) return explicit;
  const caches = [join(homedir(), '.cache/ms-playwright'), join(homedir(), 'Library/Caches/ms-playwright'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'ms-playwright')].filter(Boolean);
  const rel = ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe', 'chrome-win64/chrome.exe'];
  for (const dir of caches) {
    if (!existsSync(dir)) continue;
    const builds = readdirSync(dir).filter(n => /^chromium-\d+$/.test(n)).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]);
    for (const b of builds) for (const r of rel) if (existsSync(join(dir, b, r))) return join(dir, b, r);
  }
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'chrome']) { const p = which(name); if (p) return p; }
  return null;
}

async function startServer() {
  if (process.env.APP_URL) return process.env.APP_URL;
  const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  process.on('exit', () => child.kill());
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('app server did not start')), 10000);
    child.stdout.on('data', d => { const m = /http:\/\/localhost:(\d+)/.exec(String(d)); if (m) { clearTimeout(timer); resolve(`http://localhost:${m[1]}/`); } });
    child.on('exit', code => reject(new Error('app server exited with ' + code)));
  });
}

const pw = await loadPlaywright();
if (!pw) skipAll('Playwright not found — run `npm install` (installs playwright-core) or set PK_PLAYWRIGHT');
export const chromium = pw.chromium;
export const EXE = findChrome() || (() => { try { const p = chromium.executablePath(); return existsSync(p) ? p : null; } catch { return null; } })();
if (!EXE) skipAll('no Chrome/Chromium found — install one, run `npx playwright install chromium`, or set PK_CHROME');
export const APP_URL = await startServer();
