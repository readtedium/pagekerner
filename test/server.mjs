/** The static server: conditional requests, cache lifetimes, precompressed wasm, path safety, dev reload. */
import { spawn } from 'child_process';
import { ROOT } from './env.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m); } };

function start(args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ROOT + 'server.mjs', ...args], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.on('data', (d) => { const m = /localhost:(\d+)/.exec(String(d)); if (m) resolve({ child, base: `http://127.0.0.1:${m[1]}` }); });
    child.once('error', reject);
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
}
const get = (url, headers = {}) => fetch(url, { headers, redirect: 'manual' });

const { child, base } = await start();
try {
  console.log('--- production mode');
  let r = await get(base + '/');
  const etag = r.headers.get('etag');
  ok(r.status === 200 && !!etag && r.headers.get('cache-control') === 'no-cache', `page is served with an ETag and no-cache (${etag})`);
  ok(r.headers.get('x-content-type-options') === 'nosniff', 'responses carry X-Content-Type-Options: nosniff');
  r = await get(base + '/', { 'If-None-Match': etag });
  ok(r.status === 304 && (await r.text()) === '', 'a matching If-None-Match gets 304 with no body');
  r = await get(base + '/', { 'If-None-Match': 'W/"stale"' });
  ok(r.status === 200, 'a stale validator gets the full page');

  // the page asks for modules under a fingerprint of the code, so stale copies cannot be mixed in
  const html = await (await get(base + '/')).text();
  const v = /from '\.\/(v\/[0-9a-f]{12})\/src\/app\.js'/.exec(html)?.[1];
  ok(!!v && !/(from '\.\/|href=")src\//.test(html), `the page loads its code from a versioned path (${v})`);
  r = await get(`${base}/${v}/src/render/fonts.js`);
  ok(r.status === 200 && (await r.text()).includes('class FontRegistry'), 'the versioned path serves the module');
  ok((await get(`${base}/${v}/vendor/wasm/typst-worker.js`)).status === 200, 'and what the modules reach by relative path');
  ok((await get(`${base}/${v}/%2e%2e/%2e%2e/etc/passwd`)).status !== 200 || !(await (await get(`${base}/${v}/%2e%2e/%2e%2e/etc/passwd`)).text()).includes('root:'), 'the prefix opens nothing outside the app');

  const fonts = await (await get(base + '/vendor/fonts/manifest.json')).json();
  const fam = Object.values(fonts)[0];
  const anyFont = JSON.stringify(fam).match(/[\w./-]+\.(?:otf|ttf|woff2)/)?.[0];
  if (anyFont) {
    r = await get(base + '/vendor/fonts/' + anyFont.replace(/^.*vendor\/fonts\//, ''));
    ok(r.status === 200 && /max-age=604800/.test(r.headers.get('cache-control') || ''), `font files are cached for a week (${anyFont})`);
  } else ok(true, 'font manifest has no direct file names (skipped)');
  r = await get(base + '/vendor/icc/jc2011coated.icc');
  ok(/max-age=604800/.test(r.headers.get('cache-control') || ''), 'the ICC profile is cached for a week');
  r = await get(base + '/src/app.js');
  ok(r.headers.get('cache-control') === 'no-cache' && !!r.headers.get('etag'), 'modules are revalidated, not cached blindly');
  r = await get(base + '/vendor/wasm/typst_bg.wasm', { 'Accept-Encoding': 'br' });
  const brTag = r.headers.get('etag');
  ok(r.headers.get('content-encoding') === 'br' && r.headers.get('cache-control') === 'no-cache', 'the wasm is served brotli-compressed and revalidated');
  await r.arrayBuffer();
  r = await get(base + '/vendor/wasm/typst_bg.wasm', { 'Accept-Encoding': 'br', 'If-None-Match': brTag });
  ok(r.status === 304, 'a returning browser gets 304 instead of the 6 MB download');
  r = await get(base + '/vendor/wasm/typst_bg.wasm', { 'If-None-Match': brTag, 'Accept-Encoding': 'identity' });
  ok(r.status === 200 && r.headers.get('etag') !== brTag && !r.headers.get('content-encoding'), 'the uncompressed form has its own ETag, so a br validator cannot match it');
  await r.arrayBuffer();

  console.log('--- paths');
  const code = async (p) => (await get(base + p)).status;
  ok(await code('/nope.js') === 404, 'a missing file with an extension is 404');
  ok(await code('/some/route') === 200, 'an unknown extensionless route falls back to the app page');
  ok(await code('/src') === 200 && (await (await get(base + '/src')).text()).includes('<html'), 'a directory is not listed; it falls back to the app page');
  for (const p of ['/%2e%2e/etc/ssl/openssl.cnf', '/..%2fetc/ssl/openssl.cnf', '/src/%2e%2e/%2e%2e/etc/hosts.conf']) {
    const s = await code(p);
    ok(s === 404 || s === 403, `${p} does not escape the app folder (${s})`);
  }
  r = await get(base + '/%2e%2e/etc/ssl/openssl.cnf');
  ok(!(await r.text()).includes('openssl'), 'and no file contents come back');
} finally { child.kill(); }

console.log('--- dev mode');
{
  const dev = await start(['--dev']);
  try {
    let r = await get(dev.base + '/');
    const html = await r.text();
    ok(html.includes('/__reload') && !r.headers.get('etag') && r.headers.get('cache-control') === 'no-cache', 'dev mode injects live reload and sends no ETag');
    const ctl = new AbortController();
    r = await fetch(dev.base + '/__reload', { signal: ctl.signal });
    ok(r.status === 200 && /event-stream/.test(r.headers.get('content-type')), 'the reload channel is an event stream');
    ctl.abort();
  } finally { dev.child.kill(); }
}
{
  const { child: c2, base: b2 } = await start();
  try { const r = await get(b2 + '/__reload'); ok(!(r.headers.get('content-type') || '').includes('event-stream'), 'production mode has no reload channel'); }
  finally { c2.kill(); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
