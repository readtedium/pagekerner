/**
 * Typst compiler worker: loads the WASM module, registers fonts, and compiles
 * documents off the main thread. Also produces SVG for pixel-accurate proofing.
 */
import init, { TypstCompiler } from './typst-glue.js';

let compiler = null;
let ready = null;
const fontBytes = new Map();

async function ensure(fonts) {
  if (ready) return ready;
  ready = (async () => {
    const res = await fetch(new URL('./typst_bg.wasm', import.meta.url));
    const bytes = await res.arrayBuffer();
    await init({ module_or_path: bytes });
    compiler = new TypstCompiler();
    let faces = 0;
    for (const [name, data] of Object.entries(fonts || {})) {
      try { faces += compiler.add_font(new Uint8Array(data)); } catch (e) { /* skip bad font */ }
    }
    return { families: compiler.font_families(), faces };
  })();
  return ready;
}

self.onmessage = async (ev) => {
  const { id, type, payload } = ev.data;
  try {
    if (type === 'init') {
      const info = await ensure(payload.fonts);
      self.postMessage({ id, ok: true, result: info });
      return;
    }
    if (type === 'addFont') {
      await ensure({});
      const n = compiler.add_font(new Uint8Array(payload.data));
      self.postMessage({ id, ok: true, result: { faces: n, families: compiler.font_families() } });
      return;
    }
    if (type === 'compile') {
      await ensure(payload.fonts);
      const paths = [...(payload.assets?.keys?.() ?? Object.keys(payload.assets || {}))];
      const data = paths.map(p => new Uint8Array(payload.assets instanceof Map ? payload.assets.get(p) : payload.assets[p]));
      const r = compiler.compile_pdf(payload.source, paths, data, {
        pdfStandard: payload.pdfStandard || undefined,
        tagged: payload.tagged !== false,
        creationTimestamp: payload.timestamp,
      });
      if (r.pdf) {
        const buf = r.pdf.buffer.slice(r.pdf.byteOffset, r.pdf.byteOffset + r.pdf.byteLength);
        self.postMessage({ id, ok: true, result: { pdf: buf, warnings: r.compileWarnings || [] } }, [buf]);
      } else {
        self.postMessage({ id, ok: false, errors: r.compileErrors || [], warnings: r.compileWarnings || [] });
      }
      return;
    }
    if (type === 'layout') {
      await ensure({});
      const paths = Object.keys(payload.assets || {});
      const r = compiler.layout_json(payload.source, paths, paths.map(p => new Uint8Array(payload.assets[p])));
      if (r.layout) self.postMessage({ id, ok: true, result: { layout: r.layout, warnings: r.compileWarnings || [] } });
      else self.postMessage({ id, ok: false, errors: r.compileErrors || [], warnings: r.compileWarnings || [] });
      return;
    }
    self.postMessage({ id, ok: false, errors: [{ message: 'unknown message type ' + type }] });
  } catch (e) {
    self.postMessage({ id, ok: false, errors: [{ message: String(e && e.message || e) }] });
  }
};