/**
 * Font metrics extracted from the real font binaries (sfnt parsing).
 * Gives advance widths, kerning and vertical metrics without a DOM reflow,
 * so canvas layout matches what Typst will typeset with the same fonts.
 */

const FAMILY_ALIAS = {
  'Libertinus Serif': 'LibertinusSerif',
  'Libertinus Sans': 'LibertinusSans',
  'Libertinus Mono': 'LibertinusMono',
  'Libertinus Math': 'LibertinusMath',
  'STIX Two Text': 'STIXTwoText',
};

export const FONT_FILES = [
  { file: 'LibertinusSerif-Regular', ext: 'otf', family: 'Libertinus Serif', weight: 400, style: 'normal' },
  { file: 'LibertinusSerif-Italic', ext: 'otf', family: 'Libertinus Serif', weight: 400, style: 'italic' },
  { file: 'LibertinusSerif-Semibold', ext: 'otf', family: 'Libertinus Serif', weight: 600, style: 'normal' },
  { file: 'LibertinusSerif-Bold', ext: 'otf', family: 'Libertinus Serif', weight: 700, style: 'normal' },
  { file: 'LibertinusSerif-BoldItalic', ext: 'otf', family: 'Libertinus Serif', weight: 700, style: 'italic' },
  { file: 'LibertinusSans-Regular', ext: 'otf', family: 'Libertinus Sans', weight: 400, style: 'normal' },
  { file: 'LibertinusSans-Italic', ext: 'otf', family: 'Libertinus Sans', weight: 400, style: 'italic' },
  { file: 'LibertinusSans-Bold', ext: 'otf', family: 'Libertinus Sans', weight: 700, style: 'normal' },
  { file: 'LibertinusMono-Regular', ext: 'otf', family: 'Libertinus Mono', weight: 400, style: 'normal' },
  { file: 'LibertinusMath-Regular', ext: 'otf', family: 'Libertinus Math', weight: 400, style: 'normal' },
  { file: 'STIXTwoText-Regular', ext: 'otf', family: 'STIX Two Text', weight: 400, style: 'normal' },
  { file: 'STIXTwoText-Italic', ext: 'otf', family: 'STIX Two Text', weight: 400, style: 'italic' },
  { file: 'STIXTwoText-Bold', ext: 'otf', family: 'STIX Two Text', weight: 700, style: 'normal' },
];


/**
 * Faces the Typst command line tool builds in. They are fetched only when a document uses them, so they
 * are marked lazy and left out of the start-up loads. The canvas draws from the same files.
 */
const EXTRA_FACES = [
  ['DejaVuSansMono', 'ttf', 'DejaVu Sans Mono', 400, 'normal'],
  ['DejaVuSansMono-Bold', 'ttf', 'DejaVu Sans Mono', 700, 'normal'],
  ['DejaVuSansMono-Oblique', 'ttf', 'DejaVu Sans Mono', 400, 'italic'],
  ['DejaVuSansMono-BoldOblique', 'ttf', 'DejaVu Sans Mono', 700, 'italic'],
  ['NewCM10-Regular', 'otf', 'New Computer Modern', 400, 'normal'],
  ['NewCM10-Italic', 'otf', 'New Computer Modern', 400, 'italic'],
  ['NewCM10-Bold', 'otf', 'New Computer Modern', 700, 'normal'],
  ['NewCM10-BoldItalic', 'otf', 'New Computer Modern', 700, 'italic'],
].map(([file, ext, family, weight, style]) => ({ file, ext, family, weight, style, lazy: true, dir: 'vendor/fonts-extra' }));

/* ------------------------- sfnt / OTF parser ------------------------- */

class Reader {
  constructor(buf, pos = 0) { this.dv = new DataView(buf); this.pos = pos; }
  u8() { return this.dv.getUint8(this.pos++); }
  i8() { return this.dv.getInt8(this.pos++); }
  u16() { const v = this.dv.getUint16(this.pos); this.pos += 2; return v; }
  i16() { const v = this.dv.getInt16(this.pos); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos); this.pos += 4; return v; }
  i32() { const v = this.dv.getInt32(this.pos); this.pos += 4; return v; }
  fixed() { const v = this.dv.getInt32(this.pos) / 65536; this.pos += 4; return v; }
  tag() { let s = ''; for (let i = 0; i < 4; i++) s += String.fromCharCode(this.u8()); return s; }
  skip(n) { this.pos += n; }
  seek(p) { this.pos = p; return this; }
  bytes(n) { const a = new Uint8Array(this.dv.buffer, this.pos, n); this.pos += n; return a; }
}

/**
 * Single-substitution map (gid -> gid) for one GSUB feature tag, or null if the font has none.
 * Reads SingleSubst (type 1) and one-glyph MultipleSubst (type 2) lookups, also behind Extension
 * type 7; other lookup types are ignored, which is enough for `smcp` in the fonts we ship.
 */
function parseGSUBFeature(r, base, wanted) {
  r.seek(base + 6); // after version(2+2) and the script-list offset
  const featureListOff = r.u16(), lookupListOff = r.u16();
  const featBase = base + featureListOff, lookBase = base + lookupListOff;
  r.seek(featBase);
  const featCount = r.u16();
  const lookups = new Set();
  const feats = [];
  for (let i = 0; i < featCount; i++) feats.push({ tag: r.tag(), off: r.u16() });
  for (const f of feats) {
    if (f.tag !== wanted) continue;
    r.seek(featBase + f.off + 2);
    const n = r.u16();
    for (let i = 0; i < n; i++) lookups.add(r.u16());
  }
  if (!lookups.size) return null;
  const map = new Map();
  const readCoverage = (off) => {
    const save = r.pos; r.seek(off);
    const fmt = r.u16(); const out = [];
    if (fmt === 1) { const n = r.u16(); for (let i = 0; i < n; i++) out.push(r.u16()); }
    else { const n = r.u16(); for (let i = 0; i < n; i++) { const a = r.u16(), b = r.u16(); r.u16(); for (let g = a; g <= b; g++) out.push(g); } }
    r.seek(save); return out;
  };
  for (const li of lookups) {
    r.seek(lookBase + 2 + li * 2); const lookupOff = lookBase + r.u16();
    r.seek(lookupOff); let type = r.u16(); r.u16(); const nSub = r.u16();
    const subs = []; for (let i = 0; i < nSub; i++) subs.push(r.u16());
    for (const so of subs) {
      let sub = lookupOff + so;
      let t = type;
      if (t === 7) { r.seek(sub); r.u16(); t = r.u16(); sub += r.u32(); }
      if (t !== 1 && t !== 2) continue;
      r.seek(sub); const fmt = r.u16(); const covOff = sub + r.u16();
      const cov = readCoverage(covOff);
      if (t === 2) {
        // MultipleSubst: some fonts (Libertinus) store 1:1 small caps as one-glyph sequences.
        const n = r.u16(); const seqOffs = []; for (let i = 0; i < n; i++) seqOffs.push(r.u16());
        for (let i = 0; i < n && i < cov.length; i++) {
          r.seek(sub + seqOffs[i]); const len = r.u16();
          if (len === 1) map.set(cov[i], r.u16());
        }
        continue;
      }
      if (fmt === 1) { const delta = r.i16(); for (const g of cov) map.set(g, (g + delta) & 0xffff); }
      else { const n = r.u16(); for (let i = 0; i < n && i < cov.length; i++) map.set(cov[i], r.u16()); }
    }
  }
  return map.size ? map : null;
}

/** Parse just what we need: cmap, hmtx, head, hhea, OS/2, post, kern/GPOS-lite. */
export function parseFont(buffer) {
  const r = new Reader(buffer);
  const version = r.u32();
  let numTables;
  if (version === 0x74746366) { // ttcf
    r.seek(8); const off = r.u32(); r.seek(off); r.u32(); numTables = r.u16();
  } else { numTables = r.u16(); }
  r.skip(6);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const tag = r.tag(); const checksum = r.u32(); const offset = r.u32(); const length = r.u32();
    tables[tag] = { offset, length };
  }
  const out = { unitsPerEm: 1000, ascent: 800, descent: -200, lineGap: 0, capHeight: 0, xHeight: 0, italicAngle: 0, isFixedPitch: false, glyphs: new Map(), kern: new Map(), numGlyphs: 0 };

  if (tables.head) {
    r.seek(tables.head.offset + 18); out.unitsPerEm = r.u16();
  }
  if (tables.hhea) {
    r.seek(tables.hhea.offset);
    out.ascent = r.i16(); out.descent = r.i16(); out.lineGap = r.i16();
    r.seek(tables.hhea.offset + 34); out.numGlyphs = r.u16();    // of hmtx entries, if there is no maxp
  }
  // Monospaced fonts list only a few widths and repeat the last, so the glyph count is maxp's.
  if (tables.maxp) { r.seek(tables.maxp.offset + 4); out.numGlyphs = r.u16(); }
  if (tables['OS/2']) {
    const o = tables['OS/2'].offset;
    const len = tables['OS/2'].length;
    r.seek(o); const osVersion = r.u16();
    // OS/2 field offsets (OpenType spec):
    //  68 sTypoAscender, 70 sTypoDescender, 72 sTypoLineGap,
    //  74 usWinAscent,   76 usWinDescent,
    //  86 sxHeight,      88 sCapHeight  (version >= 2)
    r.seek(o + 68);
    out.typoAscender = r.i16(); out.typoDescender = r.i16(); out.typoLineGap = r.i16();
    out.winAscent = r.u16(); out.winDescent = r.u16();
    if (osVersion >= 2 && len >= 90) {
      r.seek(o + 86); out.xHeight = r.i16(); out.capHeight = r.i16();
    } else if (osVersion >= 1 && len >= 86) {
      // Version 1 has no explicit x/cap heights; leave undefined for fallback.
    }
  }
  // Older fonts state no cap height; Typst then uses the ascender, so the canvas must too.
  if (!(out.capHeight > 0)) out.capHeight = out.typoAscender || out.ascent;
  if (!(out.xHeight > 0)) out.xHeight = Math.round(out.unitsPerEm * 0.5);
  if (tables.post) {
    r.seek(tables.post.offset + 4); out.italicAngle = r.fixed();
    r.seek(tables.post.offset + 12); out.isFixedPitch = r.u32() !== 0;
  }

  // cmap: prefer format 12 (full unicode) then format 4 (BMP)
  const cmap = new Map();
  if (tables.cmap) {
    r.seek(tables.cmap.offset); r.u16(); const n = r.u16();
    let best = null, bestScore = -1;
    for (let i = 0; i < n; i++) {
      const platform = r.u16(), encoding = r.u16(), offset = r.u32();
      let score = 0;
      if (platform === 3 && encoding === 10) score = 5;
      else if (platform === 0 && encoding >= 4) score = 5;
      else if (platform === 3 && encoding === 1) score = 4;
      else if (platform === 0) score = 3;
      if (score > bestScore) { bestScore = score; best = tables.cmap.offset + offset; }
    }
    if (best != null) {
      r.seek(best); const format = r.u16();
      if (format === 4) {
        r.skip(4); const segX2 = r.u16(); r.skip(6);
        const segCount = segX2 / 2;
        const endCodes = []; for (let i = 0; i < segCount; i++) endCodes.push(r.u16());
        r.skip(2);
        const startCodes = []; for (let i = 0; i < segCount; i++) startCodes.push(r.u16());
        const idDelta = []; for (let i = 0; i < segCount; i++) idDelta.push(r.i16());
        const idRangeOffsetPos = r.pos;
        const idRangeOffset = []; for (let i = 0; i < segCount; i++) idRangeOffset.push(r.u16());
        for (let s = 0; s < segCount; s++) {
          const start = startCodes[s], end = endCodes[s];
          if (start === 0xffff) continue;
          for (let c = start; c <= end && c < 0xffff; c++) {
            let gid;
            if (idRangeOffset[s] === 0) gid = (c + idDelta[s]) & 0xffff;
            else {
              const gi = idRangeOffsetPos + s * 2 + idRangeOffset[s] + (c - start) * 2;
              if (gi + 2 > buffer.byteLength) continue;
              const save = r.pos; r.seek(gi); gid = r.u16(); r.seek(save);
              if (gid === 0) continue;
              gid = (gid + idDelta[s]) & 0xffff;
            }
            if (gid) cmap.set(c, gid);
          }
        }
      } else if (format === 12) {
        r.skip(10); const nGroups = r.u32();
        for (let i = 0; i < nGroups; i++) {
          const sc = r.u32(), ec = r.u32(), sg = r.u32();
          const lim = Math.min(ec, sc + 0x2000);
          for (let c = sc; c <= lim; c++) cmap.set(c, sg + (c - sc));
        }
      } else if (format === 6) {
        r.skip(4); const first = r.u16(), count = r.u16();
        for (let i = 0; i < count; i++) cmap.set(first + i, r.u16());
      } else if (format === 0) {
        for (let c = 0; c < 256; c++) cmap.set(c, r.u8());
      }
    }
  }

  // hmtx
  const advances = [];
  if (tables.hmtx && out.numGlyphs) {
    r.seek(tables.hhea.offset + 34); const numberOfHMetrics = r.u16();
    r.seek(tables.hmtx.offset);
    let lastAdv = 0;
    for (let i = 0; i < numberOfHMetrics; i++) { lastAdv = r.u16(); r.i16(); advances.push(lastAdv); }
    for (let i = numberOfHMetrics; i < out.numGlyphs; i++) advances.push(lastAdv);
  }

  for (const [cp, gid] of cmap) {
    out.glyphs.set(cp, { gid, adv: advances[gid] ?? out.unitsPerEm / 2 });
  }
  out.advances = advances;

  // GSUB `smcp`: true small-cap glyphs (lowercase gid -> small-cap gid). null when the font has none.
  out.smcp = null;
  if (tables.GSUB) {
    try { out.smcp = parseGSUBFeature(r, tables.GSUB.offset, 'smcp'); }
    catch (e) { if (globalThis.__fontDebug) console.warn("GSUB", e.message); }
  }

  // kern table (format 0) — GPOS kerning is approximated by pair adjustments below
  if (tables.kern) {
    r.seek(tables.kern.offset); r.u16(); const nTables = r.u16();
    for (let t = 0; t < nTables; t++) {
      const start = r.pos;
      r.u16(); const len = r.u16(); const coverage = r.u16();
      const fmt = coverage >> 8;
      if (fmt === 0 && (coverage & 1)) {
        const nPairs = r.u16(); r.skip(6);
        for (let i = 0; i < nPairs; i++) {
          const left = r.u16(), right = r.u16(), value = r.i16();
          out.kern.set((left << 16) | right, value);
        }
      }
      r.seek(start + len);
    }
  }

  // GPOS PairPos (lookup type 2) — modern fonts put kerning here, not in `kern`.
  if (tables.GPOS) {
    try { parseGPOSKern(r, tables.GPOS.offset, buffer.byteLength, out); }
    catch (e) { /* malformed GPOS: fall back to unkerned advances */ }
  }

  // Identity: the `name` table carries the family, and OS/2 the weight class.
  // Both are needed when a user installs an arbitrary OTF/TTF.
  out.familyName = null;
  out.subfamilyName = null;
  out.weightClass = 400;
  out.weightClassMin = 100;
  out.weightClassMax = 900;
  if (tables['OS/2']) {
    // OS/2 v1: version@0, xAvgCharWidth@2, usWeightClass@4, usWidthClass@6.
    r.seek(tables['OS/2'].offset + 4); out.weightClass = r.u16();
    out.weightClassMin = out.weightClass;
    out.weightClassMax = out.weightClass;
  }
  if (tables.name) {
    try { out.familyName = readNameTable(r, tables.name.offset, [16, 1]); out.subfamilyName = readNameTable(r, tables.name.offset, [17, 2]); }
    catch (e) { /* name table unreadable: fall back to the file name */ }
  }
  // Variable fonts report the default instance; prefer the fvar default.
  out.isVariable = false;
  if (tables.fvar) {
    const wght = readFvarWeight(r, tables.fvar.offset, tables.fvar.length);
    if (wght) {
      out.weightClass = Math.round(wght.default);
      out.weightClassMin = Math.round(wght.min);
      out.weightClassMax = Math.round(wght.max);
      out.isVariable = wght.min !== wght.max;
    }
  }

  out.cmap = cmap;
  out.advances = advances;
  return out;
}

/**
 * Read a string from the `name` table, trying each nameID in order.
 * nameRecord layout (both formats): platformID, encodingID, languageID,
 * nameID, length, offset — 12 bytes each. Windows records are UTF-16BE.
 */
function readNameTable(r, base, ids) {
  const save = r.pos;
  r.seek(base);
  const format = r.u16();
  const count = r.u16();
  const stringOffset = r.u16();
  if (count > 512 || format > 1) { r.seek(save); return null; }
  const records = [];
  for (let i = 0; i < count; i++) {
    const platformID = r.u16(), encodingID = r.u16(), languageID = r.u16();
    const nameID = r.u16(), length = r.u16(), offset = r.u16();
    records.push({ platformID, encodingID, languageID, nameID, length, offset });
  }
  const storage = base + stringOffset;
  for (const id of ids) {
    // Prefer Windows (platform 3) records, then Mac (1), then anything.
    const ordered = [...records].sort((a, b) => {
      const rank = x => (x.platformID === 3 ? 0 : x.platformID === 1 ? 1 : 2);
      return rank(a) - rank(b);
    });
    for (const rec of ordered.filter(x => x.nameID === id)) {
      if (rec.offset + rec.length > r.dv.byteLength) continue;
      r.seek(storage + rec.offset);
      const bytes = r.bytes(rec.length);
      let text = '';
      const utf16 = rec.platformID === 3 || rec.platformID === 0 || rec.platformID === 1 && rec.encodingID === 0;
      if (utf16 && rec.length % 2 === 0) {
        for (let i = 0; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      } else {
        for (const b of bytes) text += String.fromCharCode(b);
      }
      text = text.replace(/\u0000/g, '').trim();
      if (text) { r.seek(save); return text; }
    }
  }
  r.seek(save);
  return null;
}

/**
 * Find the `wght` axis inside an fvar table.
 *
 * Header field order is not consistent across builds, and guessing it produced
 * silently wrong ranges. AxisRecord is a fixed 16 bytes — tag plus three Fixed
 * values — so locating the literal "wght" tag and reading the three values that
 * follow it is unambiguous regardless of where the header ends.
 */
function readFvarWeight(r, base, length) {
  const save = r.pos;
  const limit = Math.min(length - 16, r.dv.byteLength - base - 16);
  for (let off = 0; off <= limit; off++) {
    if (r.dv.getUint8(base + off) !== 0x77) continue;   // 'w' of "wght"
    const tag = String.fromCharCode(
      r.dv.getUint8(base + off), r.dv.getUint8(base + off + 1),
      r.dv.getUint8(base + off + 2), r.dv.getUint8(base + off + 3));
    if (tag !== 'wght') continue;
    const min = r.dv.getInt32(base + off + 4) / 65536;
    const def = r.dv.getInt32(base + off + 8) / 65536;
    const max = r.dv.getInt32(base + off + 12) / 65536;
    if (min <= def && def <= max && min >= 1 && max <= 1000) { r.seek(save); return { min, default: def, max }; }
  }
  r.seek(save);
  return null;
}

/** Read ValueRecord XAdvance for a given valueFormat. */
function readValueXAdvance(r, format) {
  let xAdv = 0;
  if (format & 0x0001) r.i16();            // XPlacement
  if (format & 0x0002) r.i16();            // YPlacement
  if (format & 0x0004) { xAdv = r.i16(); } // XAdvance
  if (format & 0x0008) r.i16();            // YAdvance
  if (format & 0x0010) r.i16();            // XPlaDevice
  if (format & 0x0020) r.i16();            // YPlaDevice
  if (format & 0x0040) r.i16();            // XAdvDevice
  if (format & 0x0080) r.i16();            // YAdvDevice
  return xAdv;
}

function coverageGlyphs(r, offset, limit) {
  if (!offset || offset >= limit) return [];
  const save = r.pos; r.seek(offset);
  const fmt = r.u16(); const out = [];
  if (fmt === 1) {
    const n = r.u16();
    for (let i = 0; i < n && r.pos + 2 <= limit; i++) out.push(r.u16());
  } else if (fmt === 2) {
    const n = r.u16();
    for (let i = 0; i < n && r.pos + 6 <= limit; i++) {
      const start = r.u16(), end = r.u16(); r.u16();
      for (let g = start; g <= end && g - start < 4096; g++) out.push(g);
    }
  }
  r.seek(save);
  return out;
}

function parsePairPos(r, subOffset, limit, out) {
  if (!subOffset || subOffset >= limit) return;
  const save = r.pos; r.seek(subOffset);
  const format = r.u16();
  const covOff = r.u16();
  const vf1 = r.u16(), vf2 = r.u16();
  const firstGlyphs = coverageGlyphs(r, subOffset + covOff, limit);
  const size1 = valueFormatSize(vf1), size2 = valueFormatSize(vf2);

  if (format === 1) {
    const pairSetCount = r.u16();
    const offsets = [];
    for (let i = 0; i < pairSetCount; i++) offsets.push(r.u16());
    for (let i = 0; i < Math.min(pairSetCount, firstGlyphs.length); i++) {
      if (!offsets[i]) continue;
      const psOff = subOffset + offsets[i];
      if (psOff >= limit) continue;
      r.seek(psOff);
      const count = r.u16();
      const g1 = firstGlyphs[i];
      for (let p = 0; p < count && r.pos + 2 + size1 + size2 <= limit; p++) {
        const g2 = r.u16();
        const v1 = readValueXAdvance(r, vf1);
        readValueXAdvance(r, vf2);
        if (v1) out.kern.set((g1 << 16) | g2, (out.kern.get((g1 << 16) | g2) || 0) + v1);
      }
    }
  } else if (format === 2) {
    const classDef1 = r.u16(), classDef2 = r.u16();
    const class1Count = r.u16(), class2Count = r.u16();
    const c1 = parseClassDef(r, subOffset + classDef1, limit);
    const c2 = parseClassDef(r, subOffset + classDef2, limit);
    const matrixPos = r.pos;
    const rowSize = class2Count * (size1 + size2);
    if (rowSize <= 0 || class1Count > 512 || class2Count > 512) { r.seek(save); return; }
    // Build per-class-pair adjustments, then expand to glyph pairs lazily via class map.
    const adj = new Map();
    for (let i = 0; i < class1Count; i++) {
      for (let j = 0; j < class2Count; j++) {
        const p = matrixPos + i * rowSize + j * (size1 + size2);
        if (p + size1 + size2 > limit) continue;
        r.seek(p);
        const v1 = readValueXAdvance(r, vf1);
        if (v1) adj.set((i << 16) | j, v1);
      }
    }
    if (adj.size) {
      out.classKern = out.classKern || [];
      // Coverage restricts which glyphs the first class applies to; a glyph
      // outside coverage must not fall into class 0 and inherit its kerning.
      out.classKern.push({ c1, c2, adj, cov1: new Set(firstGlyphs) });
    }
  }
  r.seek(save);
}

function valueFormatSize(vf) {
  let n = 0;
  for (let b = 0; b < 8; b++) if (vf & (1 << b)) n += 2;
  return n;
}

function parseClassDef(r, offset, limit) {
  const map = new Map();
  if (!offset || offset >= limit) return map;
  const save = r.pos; r.seek(offset);
  const fmt = r.u16();
  if (fmt === 1) {
    const start = r.u16(), n = r.u16();
    for (let i = 0; i < n && r.pos + 2 <= limit; i++) { const c = r.u16(); if (c) map.set(start + i, c); }
  } else if (fmt === 2) {
    const n = r.u16();
    for (let i = 0; i < n && r.pos + 6 <= limit; i++) {
      const s = r.u16(), e = r.u16(), c = r.u16();
      if (c) for (let g = s; g <= e && g - s < 4096; g++) map.set(g, c);
    }
  }
  r.seek(save);
  return map;
}

function parseGPOSKern(r, base, limit, out) {
  const save = r.pos;
  r.seek(base);
  r.u32(); // version
  const scriptListOff = r.u16(), featureListOff = r.u16(), lookupListOff = r.u16();
  if (!lookupListOff) { r.seek(save); return; }

  // Collect lookup indices reachable from the 'kern' feature (any script).
  const kernLookups = new Set();
  if (featureListOff) {
    r.seek(base + featureListOff);
    const featCount = r.u16();
    const recs = [];
    for (let i = 0; i < featCount; i++) { const tag = r.tag(); const off = r.u16(); recs.push([tag, off]); }
    for (const [tag, off] of recs) {
      if (tag !== 'kern') continue;
      r.seek(base + featureListOff + off);
      r.u16(); const n = r.u16();
      for (let i = 0; i < n; i++) kernLookups.add(r.u16());
    }
  }

  r.seek(base + lookupListOff);
  const lookupCount = r.u16();
  const lookupOffsets = [];
  for (let i = 0; i < lookupCount; i++) lookupOffsets.push(r.u16());

  for (let li = 0; li < lookupCount; li++) {
    if (kernLookups.size && !kernLookups.has(li)) continue;
    const lOff = base + lookupListOff + lookupOffsets[li];
    if (lOff >= limit) continue;
    r.seek(lOff);
    const type = r.u16(); r.u16(); const subCount = r.u16();
    const subOffsets = [];
    for (let i = 0; i < subCount; i++) subOffsets.push(r.u16());
    if (type === 2) {
      for (const so of subOffsets) parsePairPos(r, lOff + so, limit, out);
    } else if (type === 9 && subOffsets.length) {
      // Extension: real type + offset to the actual subtable
      for (const so of subOffsets) {
        const eOff = lOff + so;
        if (eOff >= limit) continue;
        const s2 = r.pos; r.seek(eOff);
        const extFmt = r.u16(); const realType = r.u16(); const extOff = r.u32();
        if (realType === 2) parsePairPos(r, eOff + extOff, limit, out);
        r.seek(s2);
      }
    }
  }
  r.seek(save);
}

/** Resolve kerning for a glyph pair, consulting both pair and class tables. */
export function kernPair(font, g1, g2) {
  if (!font) return 0;
  const direct = font.kern.get((g1 << 16) | g2);
  if (direct) return direct;
  if (font.classKern) {
    for (const { c1, c2, adj, cov1 } of font.classKern) {
      if (cov1 && !cov1.has(g1)) continue;
      const k1 = c1.get(g1) || 0, k2 = c2.get(g2) || 0;
      const v = adj.get((k1 << 16) | k2);
      if (v) return v;
    }
  }
  return 0;
}

/* --------------------------- font registry --------------------------- */

/** Built-in manifest is the floor; user fonts merge in at runtime. */
class FontRegistry {
  constructor() {
    this.fonts = new Map();     // file stem -> parsed sfnt
    this.blobs = new Map();     // file stem -> Uint8Array (for the WASM compiler)
    this.faces = [...FONT_FILES, ...EXTRA_FACES]; // {file, ext, family, weight, style, origin}
    this.listeners = new Set();
    this.loadListeners = new Set();
    this.pending = new Map();     // file stem -> in-flight binary request
    this.css = new Map();         // file stem -> @font-face request
    this.failed = new Set();
    this.loaded = false;
    this.base = 'vendor/fonts';
    this.webBase = 'vendor/fonts-web';
  }

  /* ------------------------- manifest & discovery ------------------------- */

  /** All families currently available to the editor and the compiler. */
  get families() {
    const set = new Set(this.faces.map(f => f.family));
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Faces for one family, so the UI can offer exact weights/styles. */
  faceList(family) {
    return this.faces.filter(f => f.family === family)
      .sort((a, b) => a.weight - b.weight || a.style.localeCompare(b.style));
  }

  /**
   * Merge in faces declared by a manifest. Weights come from the manifest so
   * resolution works before any binary is fetched; the parsed font confirms
   * them afterwards.
   */
  addManifest(entries) {
    let added = 0;
    for (const [family, info] of Object.entries(entries || {})) {
      const files = info.files;
      if (!files) continue;
      // Accept {stem: {weight,style}} or a bare list of stems.
      const list = Array.isArray(files)
        ? files.map(f => [f, { weight: 400, style: 'normal' }])
        : Object.entries(files);
      for (const [file, meta] of list) {
        if (this.faces.some(f => f.file === file)) continue;
        this.faces.push({
          file, ext: info.ext || 'otf', family,
          weight: meta.weight ?? 400, style: meta.style || 'normal',
          origin: info.origin || 'bundled',
        });
        added++;
      }
    }
    if (added) this.emit();
    return added;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) { try { fn(); } catch (e) { console.error(e); } } }

  /* ------------------------------ resolution ------------------------------ */

  key(family, weight, style) {
    const list = this.faces.filter(f => f.family === family);
    if (!list.length) return null;
    const wantItalic = style === 'italic' || style === 'oblique';
    let best = null, bestScore = Infinity;
    for (const f of list) {
      const isIt = f.style === 'italic';
      const score = Math.abs((f.weight ?? 400) - weight) + (isIt !== wantItalic ? 1000 : 0);
      if (score < bestScore) { bestScore = score; best = f; }
    }
    return best?.file || null;
  }

  get(family, weight = 400, style = 'normal') {
    const k = this.key(family, weight, style);
    if (!k) return null;
    const font = this.fonts.get(k);
    // Not here yet: fetch it now. Listeners redraw when it arrives.
    if (!font && !this.pending.has(k) && !this.failed.has(k)) {
      const face = this.faces.find(f => f.file === k);
      this.loadFace(face); this.loadFaceCSS(face);
    }
    return font || null;
  }

  hasFamily(family) { return this.faces.some(f => f.family === family); }

  glyphFor(family, ch, weight, style) {
    return this.get(family, weight, style)?.glyphs.get(ch.codePointAt(0)) || null;
  }

  /* -------------------------------- loading -------------------------------- */

  /** Fetch and parse one face's binary. Concurrent callers share the request. */
  loadFace(f) {
    if (this.fonts.has(f.file)) return Promise.resolve();
    let pending = this.pending.get(f.file);
    if (!pending) {
      pending = (async () => {
        try {
          const res = await fetch(`${f.dir || this.base}/${f.file}.${f.ext || 'otf'}`);
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const buf = await res.arrayBuffer();
          this.blobs.set(f.file, new Uint8Array(buf));
          this.fonts.set(f.file, parseFont(buf));
          this.failed.delete(f.file);
          for (const fn of this.loadListeners) fn(f);
        } catch (e) {
          this.failed.add(f.file);
          console.warn('[fonts]', f.file, e.message);
        } finally {
          this.pending.delete(f.file);
        }
      })();
      this.pending.set(f.file, pending);
    }
    return pending;
  }

  /** Every face the registry knows (what the Typst compiler is given). */
  async load(base = this.base, onProgress) {
    this.base = base;
    await this.loadFaces(this.faces.filter(f => !f.lazy), onProgress);
    this.loaded = true;
    return this.fonts.size;
  }

  async loadFaces(faces, onProgress) {
    let done = 0;
    await Promise.all(faces.map(async f => {
      await this.loadFace(f);
      onProgress?.(++done / faces.length, f.file);
    }));
  }

  /** What is needed to lay out and paint these families: metrics and the face the canvas draws with. */
  async ensure(families, onProgress) {
    const wanted = new Set(families);
    const faces = this.faces.filter(f => wanted.has(f.family));
    await Promise.all([this.loadFaces(faces, onProgress), ...faces.map(f => this.loadFaceCSS(f))]);
  }

  /** Fetch everything else quietly, a few at a time, so the person working is not held up. */
  async loadRest(parallel = 3) {
    const queue = this.faces.filter(f => !f.lazy);
    await Promise.all(Array.from({ length: parallel }, async () => {
      for (let f; (f = queue.shift());) await Promise.all([this.loadFace(f), this.loadFaceCSS(f)]);
    }));
    this.loaded = true;
  }

  /** Called after any face's metrics arrive, so layouts made without them can be redone. */
  onLoad(fn) { this.loadListeners.add(fn); return () => this.loadListeners.delete(fn); }

  /** The @font-face the UI and canvas draw with. */
  loadFaceCSS(f, base = this.webBase) {
    if (f.origin === 'user') return Promise.resolve();   // registered as object URLs instead
    let pending = this.css.get(f.file);
    if (!pending) {
      pending = (async () => {
        try {
          const ff = new FontFace(f.family, f.dir ? `url(${f.dir}/${f.file}.${f.ext})` : `url(${base}/${f.file}.woff2)`, {
            weight: String(f.weight ?? 400), style: f.style || 'normal', display: 'block',
          });
          await ff.load();
          document.fonts.add(ff);
          for (const fn of this.loadListeners) fn(f);
        } catch (e) { this.css.delete(f.file); /* fall back to a system font for the UI only */ }
      })();
      this.css.set(f.file, pending);
    }
    return pending;
  }

  /**
   * Register a user-supplied font binary end-to-end: metric parser, browser
   * FontFace (so the canvas can draw it), and the WASM compiler (so export
   * renders it). Without all three the editor and the export disagree.
   */
  async register(bytes, { family, weight = 400, style = 'normal', ext = 'otf', css = false } = {}) {
    const stem = `${family.replace(/\s+/g, '')}-${styleSuffix(weight, style)}`;
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const parsed = parseFont(buf);
    this.blobs.set(stem, new Uint8Array(buf));
    this.fonts.set(stem, parsed);
    if (!this.faces.some(f => f.file === stem && f.family === family)) {
      this.faces.push({ file: stem, ext, family, weight, style, origin: 'user' });
    }
    // Make it drawable on the canvas immediately.
    if (css) {
      try {
        const blob = new Blob([bytes], { type: 'font/opentype' });
        const ff = new FontFace(family, `url(${URL.createObjectURL(blob)})`, {
          weight: String(weight), style, display: 'block',
        });
        await ff.load();
        document.fonts.add(ff);
      } catch (e) { /* canvas falls back to a system face; metrics still work */ }
    }
    this.emit();
    return { stem, families: this.families };
  }

  /* ------------------------------- measuring ------------------------------- */

  /** Advance width of a string in points at a given size, with kerning.
   *  Kern adjusts the gap *between* two glyphs (HarfBuzz semantics), so it is
   *  added when advancing past the earlier glyph — never to the final one.
   *  Verified glyph-for-glyph against typst's SVG output. */
  measure(text, family, size, weight = 400, style = 'normal', { kerning = true, tracking = 0 } = {}) {
    const font = this.get(family, weight, style);
    if (!font) return text.length * size * 0.5 + tracking * text.length;
    const scale = size / font.unitsPerEm;
    const chars = [...text];
    let total = 0;
    for (let i = 0; i < chars.length; i++) {
      const g = font.glyphs.get(chars[i].codePointAt(0));
      total += (g ? g.adv : font.unitsPerEm * 0.5) * scale + tracking;
      if (kerning && i + 1 < chars.length) {
        const g2 = font.glyphs.get(chars[i + 1].codePointAt(0));
        if (g && g2) total += kernPair(font, g.gid, g2.gid) * scale;
      }
    }
    return total;
  }

  /** Per-character x offsets and advances, for caret placement and painting. */
  /** True when the font carries real small-cap glyphs (OpenType `smcp`), as Typst's #smallcaps needs. */
  hasSmallCaps(family, weight = 400, style = 'normal') {
    return !!this.get(family, weight, style)?.smcp;
  }

  /**
   * Shape small-caps text the way Typst sets it. Lowercase letters become small caps; real
   * capitals, digits and punctuation keep full size.
   *  - font has `smcp`: lowercase -> its true small-cap glyph (own advance width), same size.
   *  - otherwise: lowercase -> capital at `scale` of the size (synthesised, like InDesign).
   * Each glyph reports its drawn size, whether it is a true `smcp` glyph, and the character to
   * draw, so painting, measuring and caret placement all use the same numbers.
   */
  shapeCaps(text, family, size, weight = 400, style = 'normal', { kerning = true, tracking = 0, scale = 0.78 } = {}) {
    const font = this.get(family, weight, style);
    const chars = [...text];
    const out = [];
    let x = 0, prev = null;
    for (const ch of chars) {
      const cp = ch.codePointAt(0);
      const up = ch.toUpperCase();
      const isLower = up !== ch && [...up].length === 1;
      let mode = 'normal', gsz = size, draw = ch, gid = 0, adv;
      const g = font?.glyphs.get(cp);
      if (font) {
        if (isLower) {
          const sm = g && font.smcp?.get(g.gid);
          if (sm != null) { mode = 'smcp'; gid = sm; adv = (font.advances[sm] ?? g.adv) * size / font.unitsPerEm; }
          else {
            mode = 'synth'; draw = up; gsz = size * scale;
            const ug = font.glyphs.get(up.codePointAt(0));
            gid = ug ? ug.gid : 0; adv = (ug ? ug.adv : font.unitsPerEm * 0.5) * gsz / font.unitsPerEm;
          }
        } else { gid = g ? g.gid : 0; adv = (g ? g.adv : font.unitsPerEm * 0.5) * size / font.unitsPerEm; }
      } else { adv = size * 0.5; }
      // Typst sets true small caps (OpenType `smcp`) inside one text item, so kerning carries across
      // them. Synthesised small caps go through the exporter's show rule, which splits the text
      // into separate items: no kerning between them, and each item loses its trailing tracking.
      const group = mode === 'synth' ? 'synth' : 'flow';
      if (prev && prev.group !== group) {
        x -= tracking; out[out.length - 1].adv -= tracking;
      } else if (kerning && font && prev && prev.gid && gid) {
        x += kernPair(font, prev.gid, gid) * gsz / font.unitsPerEm;
      }
      out.push({ ch, cp, x, adv: adv + tracking, gid, size: gsz, smcp: mode === 'smcp', draw });
      x += adv + tracking;
      prev = { group, gid };
    }
    if (prev?.group === 'synth' && out.length) { x -= tracking; out[out.length - 1].adv -= tracking; }
    return { glyphs: out, width: x };
  }

  shape(text, family, size, weight = 400, style = 'normal', { kerning = true, tracking = 0 } = {}) {
    const font = this.get(family, weight, style);
    const scale = font ? size / font.unitsPerEm : 0;
    const chars = [...text];
    const out = [];
    let x = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const cp = ch.codePointAt(0);
      const g = font?.glyphs.get(cp);
      const adv = font ? (g ? g.adv : font.unitsPerEm * 0.5) * scale : size * 0.5;
      out.push({ ch, cp, x, adv: adv + tracking, gid: g ? g.gid : 0 });
      x += adv + tracking;
      if (kerning && font && i + 1 < chars.length) {
        const g2 = font.glyphs.get(chars[i + 1].codePointAt(0));
        if (g && g2) x += kernPair(font, g.gid, g2.gid) * scale;
      }
    }
    return { glyphs: out, width: x };
  }

  /** Vertical metrics in points for a size. */
  metrics(family, size, weight = 400, style = 'normal') {
    const font = this.get(family, weight, style);
    if (!font) return { ascent: size * 0.8, descent: size * 0.2, capHeight: size * 0.7, xHeight: size * 0.5, lineGap: 0, upem: 1000 };
    const s = size / font.unitsPerEm;
    return {
      ascent: (font.typoAscender ?? font.ascent) * s,
      descent: (font.typoDescender ?? font.descent) * s,
      winAscent: (font.winAscent ?? font.ascent) * s,
      winDescent: (font.winDescent ?? font.descent) * s,
      capHeight: font.capHeight * s,
      xHeight: font.xHeight * s,
      lineGap: (font.typoLineGap ?? font.lineGap) * s,
      italicAngle: font.italicAngle,
      upem: font.unitsPerEm,
    };
  }
}

const WEIGHT_NAMES = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
function styleSuffix(weight, style) {
  const w = WEIGHT_NAMES[weight] || String(weight);
  const it = style === 'italic' ? 'Italic' : '';
  return w + it;
}

export const Fonts = new FontRegistry();

/**
 * Families available to the editor. This is a live getter: fonts registered at
 * runtime (user installs, Google Fonts) appear here without a reload.
 */
export const FONT_FAMILIES = new Proxy({}, {
  get: (_t, prop) => {
    if (prop === 'length') return Fonts.faces.length ? [...new Set(Fonts.faces.map(f => f.family))].length : 0;
    const list = [...new Set(Fonts.faces.map(f => f.family))];
    if (typeof prop === 'string' && /^\d+$/.test(prop)) return list[Number(prop)];
    return list[prop];
  },
  has: (_t, prop) => [...new Set(Fonts.faces.map(f => f.family))].includes(prop),
  ownKeys: () => [...new Set(Fonts.faces.map(f => f.family))],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
});

/** Plain array snapshot for consumers that need to spread it. */
export function fontFamilies() {
  return [...new Set(Fonts.faces.map(f => f.family))].sort((a, b) => a.localeCompare(b));
}

/** CSS font shorthand for canvas. */
export function cssFont(char) {
  const style = char.style === 'italic' ? 'italic ' : '';
  const weight = `${char.weight || 400} `;
  const fam = Fonts.hasFamily(char.font) ? `"${char.font}"` : `"${char.font}", serif`;
  return `${style}${weight}${char.size}px ${fam}`;
}
/** Every font family a document (or any part of one) asks for. */
export function familiesIn(value, into = new Set()) {
  if (Array.isArray(value)) for (const v of value) familiesIn(v, into);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'font' && typeof v === 'string') into.add(v);
      else familiesIn(v, into);
    }
  }
  return into;
}
