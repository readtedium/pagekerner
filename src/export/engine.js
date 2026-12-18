/**
 * Main-thread client for the Typst worker. Lazily boots the compiler, ships
 * the font binaries once, and exposes promise-based compile calls.
 */
import { Fonts } from '../render/fonts.js';

/**
 * Merge vendor/fonts/manifest.json into the registry so Google Fonts and other
 * instanced families are known to the editor before the first compile.
 */
export async function loadFontManifest() {
  try {
    const res = await fetch('vendor/fonts/manifest.json', { cache: 'no-cache' });
    if (!res.ok) return 0;
    const data = await res.json();
    return Fonts.addManifest(data);
  } catch {
    return 0;   // no manifest: the bundled faces are still available
  }
}

/**
 * Faces the Typst command line tool has built in and the editor does not offer in its font menus. The
 * compiler in the browser has none of its own, so they are fetched the first time a source asks for them.
 */
const EXTRA_FONTS = [
  { when: /dejavu sans mono|\braw\b|`/i, files: ['DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf', 'DejaVuSansMono-Oblique.ttf', 'DejaVuSansMono-BoldOblique.ttf'] },
  { when: /new computer modern(?! math)/i, files: ['NewCM10-Regular.otf', 'NewCM10-Italic.otf', 'NewCM10-Bold.otf', 'NewCM10-BoldItalic.otf'] },
  { when: /new computer modern math|\$|\bmath\b|\bequation\b/i, files: ['NewCMMath-Regular.otf', 'NewCMMath-Book.otf'] },
];

class TypstEngine {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.state = 'idle';       // idle | loading | ready | error
    this.families = [];
    this.error = null;
    this.onstate = null;
    this._bootPromise = null;
    this._extra = new Map();   // file name -> promise of it being registered
  }

  _setState(s, err = null) {
    this.state = s; this.error = err;
    this.onstate?.(s, err);
  }

  async boot(onProgress) {
    if (this._bootPromise) return this._bootPromise;
    this._setState('loading');
    this._bootPromise = (async () => {
      // Load font binaries for the compiler (raw OTF/TTF — WASM rejects woff2).
      await loadFontManifest();
      await Fonts.load('vendor/fonts', onProgress);
      const fonts = {};
      for (const [name, bytes] of Fonts.blobs) {
        fonts[name] = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
      this.worker = new Worker(new URL('../../vendor/wasm/typst-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => {
        const { id, ok, result, errors, warnings } = ev.data;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        ok ? p.resolve(result) : p.reject(Object.assign(new Error('compile failed'), { errors, warnings }));
      };
      this.worker.onerror = (e) => {
        this._setState('error', e.message || 'worker error');
        for (const [, p] of this.pending) p.reject(new Error(e.message || 'worker error'));
        this.pending.clear();
      };
      const info = await this._call('init', { fonts }, Object.values(fonts));
      this.families = info.families;
      this._setState('ready');
      return info;
    })().catch(e => { this._setState('error', e.message); throw e; });
    return this._bootPromise;
  }

  _call(type, payload, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload }, transfer);
    });
  }

  /** Compile Typst source to PDF bytes. assets: Map<path, Uint8Array>. */
  async compile(source, { assets = new Map(), pdfStandard = null, tagged = true, timestamp } = {}) {
    await this.boot();
    await this._addExtraFonts(source);
    const plain = {};
    const transfer = [];
    for (const [k, v] of assets) {
      const buf = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
      plain[k] = buf; transfer.push(buf);
    }
    const r = await this._call('compile', { source, assets: plain, pdfStandard, tagged, timestamp }, transfer);
    return { pdf: new Uint8Array(r.pdf), warnings: r.warnings || [] };
  }

  /** Compile and report where everything landed (see tools/typst-wasm/src/layout.rs). */
  async layout(source, { assets = new Map() } = {}) {
    await this.boot();
    await this._addExtraFonts(source);
    const plain = {};
    const transfer = [];
    for (const [k, v] of assets) {
      const buf = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
      plain[k] = buf; transfer.push(buf);
    }
    const r = await this._call('layout', { source, assets: plain }, transfer);
    return { ...JSON.parse(r.layout), warnings: r.warnings };
  }

  _addExtraFonts(source) {
    const wanted = EXTRA_FONTS.filter(f => f.when.test(source)).flatMap(f => f.files);
    return Promise.all(wanted.map(file => {
      if (!this._extra.has(file)) {
        this._extra.set(file, (async () => {
          const res = await fetch(`vendor/fonts-extra/${file}`);
          if (!res.ok) throw new Error(`could not load the font ${file} (${res.status})`);
          await this.addFont(new Uint8Array(await res.arrayBuffer()));
        })().catch(e => { this._extra.delete(file); throw e; }));
      }
      return this._extra.get(file);
    }));
  }

  async addFont(bytes) {
    await this.boot();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return this._call('addFont', { data: buf }, [buf]);
  }

  get ready() { return this.state === 'ready'; }
}

export const Engine = new TypstEngine();