/**
 * Zero-dependency static server with the compression the WASM compiler needs.
 * Serves .wasm/.woff2 precompressed when a sibling .br/.gz exists.
 *
 *   node server.mjs          production-style static server
 *   node server.mjs --dev    + live reload: the page refreshes when anything in src/, vendor/icc
 *                            or index.html changes (npm run dev)
 *
 * PORT=n pins the port (fails if taken); otherwise it starts at 8080 and takes the next free one.
 */
import zlib from 'zlib';
import { createHash } from 'crypto';
import { readdir } from 'fs/promises';
import { promisify } from 'util';
import { createServer } from 'http';
import { readFile, stat } from 'fs/promises';
import { watch } from 'fs';
import { extname, join, normalize, resolve, sep } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PINNED = process.env.PORT != null && process.env.PORT !== '';
const START_PORT = Number(process.env.PORT || 8080);
const DEV = process.argv.includes('--dev');

// Live reload (dev only): browsers hold an SSE connection; any file change pings them to reload.
const clients = new Set();
const RELOAD_SNIPPET = `<script>new EventSource('/__reload').onmessage = () => location.reload();</script>`;
if (DEV) {
  let timer = null;
  const ping = () => { clearTimeout(timer); timer = setTimeout(() => { for (const c of clients) c.write('data: reload\n\n'); }, 80); };
  for (const dir of ['src', 'vendor/icc']) {
    try { watch(join(ROOT, dir), { recursive: true }, ping); } catch { /* unsupported platform: manual refresh */ }
  }
  try { watch(join(ROOT, 'index.html'), ping); } catch { /* ignore */ }
}

const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);

const LONG_CACHE = new Set(['.woff2', '.otf', '.ttf', '.icc']);

// Text and uncompressed fonts shrink by half or more. Each is compressed once, on first request, and
// kept in memory, so there are no .br files lying around to go stale. (woff2 is already compressed.)
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.otf', '.ttf', '.icc']);
const packedCache = new Map();
function compressed(file, st, accept) {
  const enc = /\bbr\b/.test(accept) ? 'br' : 'gzip';
  const key = `${enc}:${file}`, stamp = `${st.size}-${st.mtimeMs}`;
  let hit = packedCache.get(key);
  if (hit?.stamp !== stamp) {
    const job = readFile(file).then(raw => enc === 'br'
      ? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
      : gzip(raw, { level: 6 }));
    hit = { stamp, job: job.then(data => ({ data, enc })) };
    packedCache.set(key, hit);
    job.catch(() => packedCache.delete(key));
  }
  return hit.job;
}

// The modules import each other by relative path and their names never change, so anything that holds
// on to old copies (a CDN, a proxy, a browser) could pair a new page with last week's code. The page
// therefore asks for them under /v/<fingerprint of the code>/, which changes whenever the code does.
async function fingerprint(dir, hash) {
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, e.name);
    if (e.isDirectory()) await fingerprint(full, hash);
    else hash.update(e.name).update(await readFile(full));
  }
  return hash;
}
const BUILD = DEV ? '' : await (async () => {
  const hash = createHash('sha256');
  for (const dir of ['src', 'vendor/wasm']) await fingerprint(join(ROOT, dir), hash);
  return hash.digest('hex').slice(0, 12);
})();
const versioned = html => html.replace(/(href="|from ')(\.\/)?src\//g, (m, lead, dot) => `${lead}${dot || ''}v/${BUILD}/src/`);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.otf': 'font/otf', '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (DEV && path === '/__reload') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 1000\n\n');
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    path = path.replace(/^\/v\/[0-9a-f]+\//, '/');
    if (path === '/') path = '/index.html';
    const file = join(ROOT, normalize(path).replace(/^(\.\.[/\\])+/, ''));
    if (file !== ROOT && !file.startsWith(ROOT + sep)) { res.writeHead(403).end('Forbidden'); return; }

    // Find the file (or the SPA fallback for an unknown extensionless route).
    let target = file, st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) {
      if (extname(path)) { res.writeHead(404).end('Not found'); return; }
      target = join(ROOT, 'index.html'); st = await stat(target);
    }

    const type = MIME[extname(target)] || 'application/octet-stream';
    const accept = req.headers['accept-encoding'] || '';
    // Prefer a precompressed sibling for large binaries.
    let send = target, enc = '', sst = st;
    for (const [ext, e] of [['.br', 'br'], ['.gz', 'gzip']]) {
      if (!accept.includes(e)) continue;
      const packed = await stat(target + ext).catch(() => null);
      if (packed?.isFile()) { send = target + ext; enc = e; sst = packed; break; }
    }

    const headers = { 'Content-Type': type, Vary: 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff' };
    if (DEV) headers['Cache-Control'] = 'no-cache';
    else {
      // Fonts and the ICC profile never change under the same name: cache them for a week. Everything
      // else (pages, modules, the wasm and its glue, which must stay in step) is revalidated: the ETag
      // makes that a 304 with no body unless the file really changed.
      headers['Cache-Control'] = LONG_CACHE.has(extname(target)) ? 'public, max-age=604800' : 'no-cache';
      const page = target.endsWith('index.html') ? `-${BUILD}` : '';
      headers.ETag = `W/"${sst.size.toString(16)}-${Math.floor(sst.mtimeMs).toString(16)}${page}${enc ? '-' + enc : ''}"`;
      const inm = req.headers['if-none-match'];
      if (inm && inm.split(',').some(t => t.trim() === headers.ETag || t.trim() === '*')) { res.writeHead(304, headers).end(); return; }
    }

    let data;
    if (!DEV && target.endsWith('index.html')) {
      data = Buffer.from(versioned(await readFile(target, 'utf8')));
      enc = '';
    } else if (!DEV && !enc && COMPRESSIBLE.has(extname(target)) && /\bgzip\b|\bbr\b/.test(accept)) {
      ({ data, enc } = await compressed(target, st, accept));
      headers.ETag = headers.ETag.replace(/"$/, `-${enc}"`);
      const inm = req.headers['if-none-match'];
      if (inm && inm.split(',').some(t => t.trim() === headers.ETag)) { res.writeHead(304, headers).end(); return; }
    } else data = await readFile(send);
    if (DEV && target.endsWith('index.html')) data = Buffer.from(data.toString('utf8').replace('</body>', RELOAD_SNIPPET + '</body>'));
    if (enc) headers['Content-Encoding'] = enc;
    headers['Content-Length'] = data.length;
    res.writeHead(200, headers);
    res.end(data);
  } catch (e) {
    res.writeHead(500).end('Server error: ' + e.message);
  }
});

function listen(port, triesLeft = 20) {
  const onError = e => {
    server.off('listening', onListening);
    if (e.code === 'EADDRINUSE' && !PINNED && triesLeft > 0) { listen(port + 1, triesLeft - 1); return; }
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use (PORT was set explicitly).` : e.message);
    process.exit(1);
  };
  const onListening = () => {
    server.off('error', onError);
    console.log(`PageKerner${DEV ? ' (dev, live reload)' : ''} → http://localhost:${server.address().port}`);   // port 0 = pick one
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port);
}
listen(START_PORT);
