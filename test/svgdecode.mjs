/** Decode typst SVG output into text lines with positions, for layout diffing. */
import { readFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';

import { ROOT, TYPST, work, skipAll, NEED_TYPST } from './env.mjs';
if (!TYPST) skipAll(NEED_TYPST);
const FONTS = ROOT + 'vendor/fonts';
const DIR = work('verify');

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,;:!?\u2019\u2018\u201c\u201d()-\u2014\u2013/\'"&%\u00a0 ';

// Words that force common ligatures, so contextual glyph ids get mapped too.
// Words that exercise contextual ligatures. Each maps to the characters its
// glyphs stand for, so a single glyph id can decode to more than one letter.
// Only single-glyph ligatures: these collapse N characters into ONE glyph id,
// so they are unambiguous to map. Multi-glyph runs are left to per-character
// decoding (they reuse the individual glyph ids and still decode correctly).
const LIG_WORDS = [
  ['fi', 'fi'], ['fl', 'fl'], ['ff', 'ff'], ['ft', 'ft'], ['fj', 'fj'],
  ['ffi', 'ffi'], ['ffl', 'ffl'], ['TT', 'TT'],
];

let gidMap = null;
let gidMapKey = '';
export function glyphMap(font = 'Libertinus Serif', size = 12) {
  const key = `${font}|${size}`;
  if (gidMap && gidMapKey === key) return gidMap;
  gidMapKey = key;
  /**
   * Typst derives each glyph id from the placed outline, so ids are stable for
   * a given (font, size) but differ across them. We therefore probe one
   * character per line at the *document's* size and associate each id with the
   * character whose rendered group it is.
   */
  const chars = [...ALPHABET].filter(c => c !== ' ');
  const esc = c => (c === '#' ? '\\#' : c === '"' ? '\\"' : c === '@' ? '\\@' : c === '$' ? '\\$' : c);
  const tokens = chars.map(c => ({ text: esc(c), out: c }))
    .concat(LIG_WORDS.map(([w, out]) => ({ text: w, out })));
  const src = `#set page(width:60mm,height:${tokens.length * 20 + 40}mm,margin:5mm)\n` +
    `#set text(font:"${font}",size:${size}pt)\n` +
    tokens.map(t => `#box[${t.text}]#linebreak()`).join('\n');
  writeFileSync(`${DIR}/_map.typ`, src);
  execFileSync(TYPST, ['compile', '--font-path', FONTS, '--format', 'svg', `${DIR}/_map.typ`, `${DIR}/_map.svg`]);
  const m = readFileSync(`${DIR}/_map.svg`, 'utf8');
  const mi = m.indexOf('<defs');
  gidMap = {};
  const groups = [...m.slice(0, mi).matchAll(/<g transform="translate\(([\d.\-]+) ([\d.\-]+)\)"><g transform="matrix\(1 0 0 -1 [\d.\-]+ [\d.\-]+\)">(.*?)<\/g><\/g>/gs)];
  const sorted = groups.map(g => ({ y: parseFloat(g[2]), body: g[3] })).sort((a, b) => a.y - b.y);
  sorted.forEach((g, k) => {
    const uses = [...g.body.matchAll(/xlink:href="#(\w+)"/g)];
    if (!uses.length || k >= tokens.length) return;
    // Single-glyph tokens map directly; multi-glyph ones (ligatures) are skipped
    // so they never pollute the single-character mapping.
    if (uses.length === 1) gidMap[uses[0][1]] = tokens[k].out;
  });
  // Contextual ligatures (fi, fl, ffi…) have their own glyph ids. Decode them
  // by re-rendering each ligature word alone and reading its sequence.
  for (const [word, out] of LIG_WORDS) {
    const lsrc = `#set page(width:60mm,height:60mm,margin:5mm)\n#set text(font:"${font}",size:${size}pt)\n#box[${word}]`;
    writeFileSync(`${DIR}/_lig.typ`, lsrc);
    try {
      execFileSync(TYPST, ['compile', '--font-path', FONTS, '--format', 'svg', `${DIR}/_lig.typ`, `${DIR}/_lig.svg`]);
      const lm = readFileSync(`${DIR}/_lig.svg`, 'utf8');
      const ids = [...lm.slice(0, lm.indexOf('<defs')).matchAll(/xlink:href="#(\w+)"/g)].map(x => x[1]);
      // A ligature is exactly one glyph covering the whole word; map that id
      // to the full character sequence it represents.
      if (ids.length === 1 && out.length > 1) gidMap[ids[0]] = out;
    } catch { /* ligature probe failed; character stays unknown */ }
  }
  return gidMap;
}

/** Compile source and return [{y, x, text, width}] lines in points. */
export function typstLines(src, name = '_t', font = null, size = null) {
  // Probe glyph ids at the same size the document uses: Typst's ids encode
  // placed geometry, so a mismatched probe size silently decodes to '?'.
  font = font || (src.match(/font:\s*"([^"]+)"/) || [])[1] || 'Libertinus Serif';
  size = size || (src.match(/size:\s*([\d.]+)pt/) || [])[1] || 12;
  writeFileSync(`${DIR}/${name}.typ`, src);
  execFileSync(TYPST, ['compile', '--font-path', FONTS, '--format', 'svg', `${DIR}/${name}.typ`, `${DIR}/${name}.svg`]);
  const s = readFileSync(`${DIR}/${name}.svg`, 'utf8');
  const i = s.indexOf('<defs');
  const pre = s.slice(0, i);
  const map = glyphMap(font, parseFloat(size));
  // Track outer translate to recover absolute x/y.
  const rows = new Map();
  const outerRe = /<g transform="translate\(([\d.\-]+) ([\d.\-]+)\)">|<g transform="matrix\(1 0 0 -1 ([\d.\-]+) ([\d.\-]+)\)">|<use xlink:href="#(\w+)" x="([\d.\-]+)" y="([\d.\-]+)"/g;
  let ox = 0, oy = 0, mx = 0, my = 0;
  let match;
  while ((match = outerRe.exec(pre))) {
    if (match[1] !== undefined) { ox = parseFloat(match[1]); oy = parseFloat(match[2]); }
    else if (match[3] !== undefined) { mx = parseFloat(match[3]); my = parseFloat(match[4]); }
    else {
      const gid = match[5], gx = parseFloat(match[6]);
      const absY = Math.round((oy + my) * 1000) / 1000;
      const absX = ox + mx + gx;
      if (!rows.has(absY)) rows.set(absY, []);
      rows.get(absY).push({ x: absX, ch: map[gid] ?? '?' });
    }
  }
  const out = [];
  const fontMod = globalThis.__fontMetrics;
  for (const [y, glyphs] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    glyphs.sort((a, b) => a.x - b.x);
    let text = '', prevX = null, prevCh = null;
    for (const g of glyphs) {
      if (prevX != null) {
        // Compare the gap against the previous glyph's real advance width.
        const adv = fontMod && prevCh ? fontMod.adv(prevCh) : null;
        const gap = g.x - prevX;
        const threshold = adv != null ? adv + 1.0 : 3.4;
        if (gap > threshold && !text.endsWith(' ')) text += ' ';
      }
      text += g.ch;
      prevX = g.x; prevCh = g.ch;
    }
    out.push({ y, x: glyphs[0].x, text: text.trim(), lastX: glyphs[glyphs.length - 1].x, n: glyphs.length });
  }
  return out;
}