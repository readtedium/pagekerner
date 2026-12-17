/**
 * Save / open: a PageKerner document is a Typst project.
 *
 *   <title>.zip
 *     main.typ          the document as Typst source (compiles anywhere, hand-editable)
 *     assets/<id>.<ext> every placed image
 *
 * main.typ ends with a comment block holding the full document model (compressed). Typst source
 * cannot express everything the app knows (style names, guides, masters, swatches, …), so:
 *
 *   - body unchanged since it was saved  -> the embedded model is loaded as is (lossless)
 *   - body edited elsewhere              -> the edited body is parsed, with the model as the reference
 *                                           for everything the source cannot say (as the live editor does)
 *   - no model (hand-written / other tool) -> the source is parsed on its own
 *
 * Pure module (no DOM): it only needs CompressionStream / Blob / Response, which browsers and Node 18+ have.
 */
import { zip } from '../export/zip.js';
import { base64ToBytes, bytesToBase64 } from '../export/typst.js';
import { codeHash } from './styles.js';
import { parseTypstSource } from '../edit/typst-parse.js';

export const MAIN_FILE = 'main.typ';
const MARK = '// ── PageKerner model ──';
const END = '// pk-model-end';
const CODE = 'code';     // stands in for the body hash when the body is not the model's own export

const MIME_EXT = [['png', 'png'], ['jpeg', 'jpg'], ['jpg', 'jpg'], ['svg', 'svg'], ['gif', 'gif'], ['webp', 'webp']];
export const assetExt = (mime = '') => (MIME_EXT.find(([k]) => mime.includes(k)) || [, 'bin'])[1];
export const assetPath = (a) => `assets/${a.id}.${assetExt(a.mime)}`;

/* ------------------------------ compression ------------------------------ */

async function pump(bytes, transform) {
  const out = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
const deflate = (b) => pump(b, new CompressionStream('deflate-raw'));
const inflate = (b) => pump(b, new DecompressionStream('deflate-raw'));

/* --------------------------------- zip reader -------------------------------- */

/** Read every file of a zip (stored or deflated) into a Map(name -> Uint8Array). */
export async function readZip(u8, { lookThroughFolder = true } = {}) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let e = u8.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip archive');
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const dec = new TextDecoder();
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    const raw = u8.subarray(start, start + csize);
    if (method === 0) files.set(name, raw.slice());
    else if (method === 8) files.set(name, await inflate(raw));
    else throw new Error(`unsupported zip compression (method ${method})`);
  }
  // A zip made by zipping a folder nests everything under one directory: look through it.
  const tops = new Set([...files.keys()].map(n => n.split('/')[0]));
  if (lookThroughFolder && tops.size === 1 && [...files.keys()].every(n => n.includes('/'))) {
    const pre = [...tops][0] + '/';
    return new Map([...files].map(([n, d]) => [n.slice(pre.length), d]));
  }
  return files;
}

/* ---------------------------------- saving ---------------------------------- */

/** The model as saved: everything, with image bytes moved out to assets/ files. */
function slimModel(data) {
  const m = JSON.parse(JSON.stringify(data));
  for (const a of Object.values(m.assets || {})) { a.file = assetPath(a); delete a.data; }
  return m;
}

async function modelBlock(data, bodyHash) {
  const b64 = bytesToBase64(await deflate(new TextEncoder().encode(JSON.stringify(slimModel(data)))));
  const lines = b64.match(/.{1,100}/g) || [];
  return [MARK + ' lossless reopen data; if you edit the code above, your edits are merged on open',
    `// pk-model: v1 hash=${bodyHash}`, ...lines.map(l => '// ' + l), END].join('\n');
}

/**
 * Build the saved file. `source` is the exported Typst for `data`. Returns the zip as a Uint8Array.
 *
 * With `code`, the source is code the editor cannot model and `data` is the layout behind it. It is
 * marked so that reopening shows the code again, never the layout in its place. `files` are any other
 * files the code reads.
 */
export async function packDocument(data, source, { code = false, files = new Map() } = {}) {
  const body = source.replace(/\s+$/, '');
  const text = `${body}\n\n${await modelBlock(data, code ? CODE : codeHash(body))}\n`;
  const entries = [{ name: MAIN_FILE, data: text }];
  for (const a of Object.values(data.assets || {})) {
    if (a.data) entries.push({ name: assetPath(a), data: base64ToBytes(a.data) });
  }
  // The program a converted layout came from travels with it, readable without the app.
  if (data.sourceCode) entries.push({ name: 'original.typ', data: data.sourceCode.text });
  for (const [name, bytes] of files) if (!entries.some(e => e.name === name)) entries.push({ name, data: bytes });
  return zip(entries);
}

/* ---------------------------------- opening ---------------------------------- */

/** Split a .typ into its Typst body and the embedded model (null when absent or unreadable). */
export async function splitModel(text) {
  const at = text.indexOf('\n\n' + MARK);
  if (at < 0) return { body: text, model: null, hash: null };
  const body = text.slice(0, at);
  const block = text.slice(at).split('\n').map(l => l.trim());
  const head = block.find(l => l.startsWith('// pk-model:'));
  const hash = /hash=(\w+)/.exec(head || '')?.[1] || null;
  const b64 = block.filter(l => l.startsWith('// ') && !l.startsWith(MARK) && !l.startsWith('// pk-model') && l !== END)
    .map(l => l.slice(3)).join('');
  try {
    const model = JSON.parse(new TextDecoder().decode(await inflate(base64ToBytes(b64))));
    return { body, model, hash };
  } catch (e) { return { body, model: null, hash: null, damaged: true }; }
}

function attachAssets(model, files) {
  for (const a of Object.values(model.assets || {})) {
    const bytes = files.get(a.file || assetPath(a)) || [...files].find(([n]) => n.startsWith(`assets/${a.id}.`))?.[1];
    if (bytes) a.data = bytesToBase64(bytes);
    delete a.file;
  }
  return model;
}

/**
 * Open the text of a .typ (plus any asset files). Returns { data, how, warnings } where `how` is
 * 'model' (lossless), 'merged' (edited source, model as reference), 'source' (no model) or 'code'.
 * Throws with a readable message when the source cannot be opened at all.
 *
 * `check(source, assets)` is the caller's compiler: it resolves if the source compiles and throws if not.
 * With it, code the editor cannot turn into frames opens as { how: 'code', source, assets, data }, where
 * `data` is the last saved model, or null for a file that has none.
 */
export async function openTypst(text, files = new Map(), { check } = {}) {
  const { body, model, hash, damaged } = await splitModel(text);
  const warnings = [];
  if (damaged) warnings.push('The saved model in this file is damaged, so it was opened from the Typst code alone.');
  if (model) {
    attachAssets(model, files);
    if (hash === codeHash(body)) return { data: model, how: 'model', warnings };
    if (hash === CODE && check) {
      // Saved from the compiled view. It opens as code even if it no longer compiles.
      try { return await asCode(body, files, check, model, warnings); }
      catch (e) { return { how: 'code', source: body, assets: codeAssets(files), data: model, warnings: [e.message] }; }
    }
    const r = parseTypstSource(body, { preserved: model });
    let failure = null;
    if (r.lossy && check) {
      try { return await asCode(body, files, check, model, warnings); }
      catch (e) { failure = e; }
    }
    if (failure || r.errors.length) {
      const why = failure?.message || `line ${r.errors[0].line}: ${r.errors[0].message}`;
      warnings.push(`The code was edited and has errors (${why}); opened the last saved version instead.`);
      return { data: model, how: 'model', warnings };
    }
    return { data: r.data, how: 'merged', warnings: warnings.concat(r.warnings.map(w => `line ${w.line}: ${w.message}`)) };
  }
  const r = parseTypstSource(body);
  if (r.lossy && check) return asCode(body, files, check, null, warnings);
  if (r.errors.length && !r.data.pages.some(p => p.frames.length)) throw new Error(`line ${r.errors[0].line}: ${r.errors[0].message}`);
  if (/#image\(/.test(body)) warnings.push('This file has no saved model, so its images could not be linked to the document.');
  return { data: r.data, how: 'source', warnings: warnings.concat(r.errors.map(w => `line ${w.line}: ${w.message}`)) };
}

const codeAssets = (files) => new Map([...files].filter(([n]) => n !== MAIN_FILE && !/\.typ$/i.test(n)));

async function asCode(source, files, check, data, warnings) {
  const assets = codeAssets(files);
  await check(source, assets);
  return { how: 'code', source, assets, data, warnings };
}

/** Open a saved zip. */
export async function openPackage(bytes, options) {
  const files = await readZip(bytes);
  const name = files.has(MAIN_FILE) ? MAIN_FILE : [...files.keys()].find(n => !n.includes('/') && /\.typ$/i.test(n));
  if (!name) throw new Error('this zip has no .typ file');
  return openTypst(new TextDecoder().decode(files.get(name)), files, options);
}
