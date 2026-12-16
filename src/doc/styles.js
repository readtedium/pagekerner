/**
 * Style helpers shared by the no-code Design pane, the exporter round-trip and
 * the sample document. A paragraph style carries its type settings in
 * `attrs.charAttrs` (font, size, weight, colour…); runs only store what
 * *differs*. "Locking in" a look means moving it from run overrides onto the
 * style so that editing the style restyles every paragraph that uses it.
 */
import { defaultChar, defaultPara } from './document.js';

/** Run-level keys a paragraph style can own. */
export const CHAR_KEYS = ['font', 'size', 'weight', 'style', 'fill', 'tracking', 'case'];
/** Keys that are "the typeface decision"; inline emphasis (weight/style) is left alone when making text follow a style. */
export const FACE_KEYS = ['font', 'size', 'fill', 'tracking', 'case'];
/** Paragraph-level keys a style can own. */
export const PARA_KEYS = ['align', 'leading', 'leadingMode', 'firstIndent', 'spaceBefore', 'spaceAfter', 'hyphenate', 'leftIndent', 'rightIndent', 'outlineLevel'];

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function allBlocks(doc) {
  const out = [];
  for (const s of Object.values(doc.data.stories || {})) for (const b of s.blocks || []) out.push(b);
  return out;
}
export const blocksUsing = (doc, styleId) => allBlocks(doc).filter(b => b.paraStyle === styleId);

/** Everything a paragraph style resolves to for display: type settings + paragraph settings. */
export function resolvedStyle(doc, styleId) {
  const p = doc.resolveParaStyle(styleId);
  return { ...defaultChar(), ...(p.charAttrs || {}), _para: p };
}

/** Runs' value per key relative to the block's style (what the page actually shows). */
function runBase(doc, block) {
  return { ...defaultChar(), ...(doc.blockPara(block).charAttrs || {}) };
}

/** Delete run overrides that merely repeat what the style already says. */
export function stripRunOverrides(doc, block, keys = CHAR_KEYS) {
  const base = runBase(doc, block);
  for (const run of block.runs || []) {
    if (!run.attrs) continue;
    const cs = run.charStyle ? doc.resolveCharStyle(run.charStyle) : {};
    for (const k of keys) if (k in run.attrs && !(k in cs) && eq(run.attrs[k], base[k])) delete run.attrs[k];
  }
}

/** The look most of a paragraph's text actually has (weighted by characters). */
export function dominantChar(doc, block) {
  const tally = {};
  for (const run of block.runs || []) {
    const len = (run.text || '').length; if (!len) continue;
    const c = doc.runChar(block, run);
    for (const k of CHAR_KEYS) {
      const key = JSON.stringify(c[k]);
      (tally[k] ||= new Map()).set(key, (tally[k].get(key) || { n: 0, v: c[k] }));
      tally[k].get(key).n += len;
    }
  }
  const out = {};
  for (const k of CHAR_KEYS) {
    if (!tally[k]) continue;
    out[k] = [...tally[k].values()].sort((a, b) => b.n - a.n)[0].v;
  }
  return out;
}

/**
 * Lock a paragraph's current look into a style: the style adopts the dominant
 * type settings and paragraph settings, and the paragraph's now-redundant
 * overrides are removed. Call inside a transaction.
 */
export function lockIn(doc, block, style) {
  const dom = dominantChar(doc, block);
  const bp = doc.blockPara(block);
  style.attrs ||= {};
  style.attrs.charAttrs = { ...(style.attrs.charAttrs || {}), ...dom };
  for (const k of PARA_KEYS) if (bp[k] !== undefined) style.attrs[k] = bp[k];
  block.paraStyle = style.id;
  if (block.paraOverrides) {
    for (const k of PARA_KEYS) delete block.paraOverrides[k];
    delete block.paraOverrides.charAttrs;
  }
  stripRunOverrides(doc, block);
}

/** Face keys where a paragraph's main look (not a stray emphasised word) departs from its style. */
function departingKeys(doc, block) {
  const dom = dominantChar(doc, block);
  const base = runBase(doc, block);
  return FACE_KEYS.filter(k => k in dom && !eq(dom[k], base[k]));
}

function paraDeparts(doc, block, styleId) {
  const sp = doc.resolveParaStyle(styleId);
  return !!block.paraOverrides && PARA_KEYS.some(k => k in block.paraOverrides && !eq(block.paraOverrides[k], sp[k]));
}

/**
 * Make every paragraph using the style follow it. Only the paragraph's *main*
 * look is reset; a bold or coloured word inside it keeps its emphasis.
 * Returns the number of paragraphs touched.
 */
export function followStyle(doc, styleId) {
  let n = 0;
  for (const b of blocksUsing(doc, styleId)) {
    let touched = false;
    const dom = dominantChar(doc, b);
    for (const k of departingKeys(doc, b)) {
      for (const run of b.runs || []) {
        if (run.attrs && k in run.attrs && eq(run.attrs[k], dom[k])) { delete run.attrs[k]; touched = true; }
        else if (run.attrs && k in run.attrs && !(run.text || '').length) { delete run.attrs[k]; touched = true; }
      }
    }
    if (b.paraOverrides) {
      for (const k of [...PARA_KEYS, 'charAttrs']) if (k in b.paraOverrides) { delete b.paraOverrides[k]; touched = true; }
    }
    if (touched) n++;
  }
  return n;
}

/** Paragraphs using the style whose main look departs from it (they will not follow style edits). */
export function overrideCount(doc, styleId) {
  let n = 0;
  for (const b of blocksUsing(doc, styleId)) if (departingKeys(doc, b).length || paraDeparts(doc, b, styleId)) n++;
  return n;
}

/** Remove paragraph overrides that equal the style's own value (used by the parser). */
export function dropRedundantOverrides(doc, block) {
  const sp = doc.resolveParaStyle(block.paraStyle);
  for (const k of PARA_KEYS) if (block.paraOverrides && k in block.paraOverrides && eq(block.paraOverrides[k], sp[k] ?? defaultPara()[k])) delete block.paraOverrides[k];
}

/** Function name a style is exported under: `ps-heading-1-04f5` (kind, slug, last 4 of id). */
export function fnName(prefix, name, id) {
  const clean = String(name || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
  return `${prefix}-${clean || 'style'}-${String(id).slice(-4)}`;
}

/** Value equality tolerant of float noise from unit round-trips (pt -> mm -> pt). */
export function sameValue(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-3;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => sameValue(a[k], b[k]));
  }
  return a === b;
}

/** Short stable hash of an item's code (whitespace-insensitive), used to detect hand edits on re-import. */
export function codeHash(code) {
  const text = String(code).replace(/^(\/\/ pk:[^\n]*\n)+/, '').replace(/\s+/g, ' ').trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
