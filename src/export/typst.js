/**
 * Typst export.
 *
 * Strategy: the document is a *page-layout* document (absolute frames), while
 * Typst is a *flow* typesetter. We bridge the two by emitting each page as an
 * explicit `#page()` whose body is a zero-size flow anchor plus `#place()`d
 * frames. Text frames still use Typst's real paragraph engine (justification,
 * hyphenation, leading), so the exported text is genuinely typeset — not
 * outlined or pre-broken — and remains selectable, searchable and reflowable.
 *
 * Threaded stories are emitted as a single flowing text block constrained to
 * the union of their frame regions where possible; otherwise each frame gets
 * its slice of the story with `#par` settings preserved.
 */
import { cornerShift } from '../core/units.js';
import { typLen, round, PAPERS } from '../core/units.js';
import { fnName, sameValue, codeHash } from '../doc/styles.js';
import { defaultChar } from '../doc/document.js';
import { typColor, typGradient, toRgb, rgbToHex, withTint } from '../core/color.js';
import { PDF_BLEND, sentinelBytes } from './pdf-blend.js';
import * as cms from '../core/colorcms.js';
import { Fonts } from '../render/fonts.js';
import { frameRegions, buildItems, composeParagraph, leadingPt, listNumber, SMALLCAPS_SCALE } from '../render/compose.js';
import { CODE_FONT } from '../doc/markdown-blocks.js';

/** JSON as a token that fits in a `// pk:` comment. */
function packJson(v) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(v))));
}

/** Escape a string for Typst markup mode. */
export function escMarkup(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/([#$*_`<>@=\-+\/~])/g, '\\$1')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

const clampByte = (v) => Math.max(0, Math.min(255, v));

/** 8-bit CMYK of a colour exactly as Typst will quantise it (percentages rounded to 2 decimals first when `printed`). */
function cmykBytes(c, printed) {
  const q = (v) => Math.round((printed ? Math.round(v * 100) / 100 : v) * 255 / 100);
  return [q(c.c), q(c.m), q(c.y), q(c.k)];
}

/** Rough CMYK for any real colour (only used to pick a sentinel that looks right if the patch were skipped). */
function approxCmyk(real) {
  if (real.space === 'cmyk') return real;
  if (real.space === 'gray') return { space: 'cmyk', c: 0, m: 0, y: 0, k: 100 - real.l };
  const r = real.r / 255, g = real.g / 255, b = real.b / 255, k = 1 - Math.max(r, g, b);
  if (k >= 1) return { space: 'cmyk', c: 0, m: 0, y: 0, k: 100 };
  return { space: 'cmyk', c: (1 - r - k) / (1 - k) * 100, m: (1 - g - k) / (1 - k) * 100, y: (1 - b - k) / (1 - k) * 100, k: k * 100 };
}

/** Escape for a Typst string literal ("..."). */
export function escStr(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

const ALIGN_MAP = { left: 'left', center: 'center', right: 'right', justify: 'left' };
const VALIGN_MAP = { top: 'top', center: 'horizon', bottom: 'bottom', justify: 'top' };

export class TypstExporter {
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.opts = {
      assets: true,           // embed images as files
      comments: true,         // annotate generated source
      mode: 'layout',         // 'layout' (absolute) | 'flow' (semantic reflow)
      pdfStandard: null,      // 'ua-1' | 'a-2b' | 'a-3b'
      cmyk: false,            // convert RGB colours to press CMYK on export
      press: 'coated',        // press ink model used for the conversion
      ...opts,
    };
    this.assetFiles = new Map();   // virtual path -> bytes
    // Blend modes / opacity (PDF compile only; see pdf-blend.js). While exporting a frame that has
    // either, `blendCtx` is set and col() hands out sentinel colours recorded in `blendTable`.
    this.blendCtx = null;
    this.blendTable = [];
    this.blendIndex = new Map();
    this.realBytes = new Set();    // 8-bit CMYK of every ordinary colour, to prove sentinels are unique
    this.nest = 0;                 // > 0 while exporting a group's children
    this.warnings = [];
    this.usedFonts = new Set();
    this.labels = new Map();
  }

  /** Colour expression; converts RGB to press CMYK when opts.cmyk. Inside a blended frame: a sentinel. */
  col(c) {
    const typ = (x) => (this.opts.cmyk && x && x.space === 'rgb') ? typColor(cms.rgbToPressCmyk(x, this.opts.press)) : typColor(x);
    const real = this.realColor(c);
    if (!real) return typ(c);
    if (this.blendCtx) return this.sentinelFor(real);
    if (real.space === 'cmyk') this.realBytes.add(cmykBytes(real, true).join(','));
    return typ(c);
  }

  /** The colour as it will land in the PDF: { space: 'cmyk'|'rgb'|'gray', ... } or null for none. */
  realColor(c) {
    if (!c || c.space === 'none') return null;
    switch (c.space) {
      case 'rgb': return this.opts.cmyk ? cms.rgbToPressCmyk(c, this.opts.press) : { space: 'rgb', r: toRgb(c).r, g: toRgb(c).g, b: toRgb(c).b };
      case 'cmyk': return c;
      case 'gray': return c;
      case 'spot': return this.realColor(withTint(c.alt, c.tint));
      case 'registration': return { space: 'cmyk', c: 100, m: 100, y: 100, k: 100 };
      default: return null;
    }
  }

  /**
   * A unique CMYK colour that stands in for `real` in the Typst source and is swapped back (with a
   * blend-mode graphics state) in the compiled PDF. It is the real colour nudged by a few 1/255 steps
   * in yellow and black — invisible if the patch step were ever skipped, unique among sentinels,
   * and checked against every ordinary colour in the document (see TypstExporter.forPdf).
   */
  sentinelFor(real) {
    const { blend, alpha } = this.blendCtx;
    const key = `${blend}|${alpha}|${JSON.stringify(real)}`;
    let idx = this.blendIndex.get(key);
    if (idx == null) {
      const base = cmykBytes(approxCmyk(real), false);
      const taken = new Set(this.blendTable.map(e => e.bytes.join(',')));
      const deltas = [1, -1, 2, -2, 3, -3, 4, -4];
      const combos = [];
      for (const dk of [0, ...deltas]) for (const dy of [0, ...deltas]) if (dk || dy) combos.push([dy, dk]);
      const rot = ((this.opts.sentinelSalt || 0) * 13) % combos.length;
      let bytes = null;
      for (let n = 0; n < combos.length && !bytes; n++) {
        const [dy, dk] = combos[(n + rot) % combos.length];
        const cand = [base[0], base[1], clampByte(base[2] + dy), clampByte(base[3] + dk)];
        if (cand.join() !== base.join() && !taken.has(cand.join(','))) bytes = cand;
      }
      if (!bytes) { bytes = sentinelBytes(this.blendTable.length, this.opts.sentinelSalt || 0); }  // exhausted: any unique tuple
      idx = this.blendTable.length;
      this.blendTable.push({ bytes, real, blend, alpha });
      this.blendIndex.set(key, idx);
    }
    const [c, m, y, k] = this.blendTable[idx].bytes;
    const pc = (b) => round(b * 100 / 255, 4) + '%';
    return `cmyk(${pc(c)}, ${pc(m)}, ${pc(y)}, ${pc(k)})`;
  }

  /**
   * Export for the PDF compile: blend modes and opacity are carried by sentinel colours, and the
   * result includes the table that `applyBlends` (pdf-blend.js) needs after compiling. Retries with a
   * different sentinel pattern in the (astronomically unlikely) case one equals an ordinary colour.
   */
  static forPdf(doc, opts = {}) {
    let last = null;
    for (let salt = 0; salt < 8; salt++) {
      const ex = new TypstExporter(doc, { ...opts, pdfBlend: true, sentinelSalt: salt });
      const res = ex.export();
      last = { ...res, blendTable: ex.blendTable };
      if (!ex.blendTable.some(e => ex.realBytes.has(e.bytes.join(',')))) return last;
    }
    last.warnings = [...last.warnings, 'Blend/opacity colours could not be made unique against the document colours; they were exported without blending.'];
    last.blendTable = [];
    return last;
  }

  warn(msg) { this.warnings.push(msg); }

  /* ------------------------------ entry ------------------------------ */

  export() {
    const d = this.doc.data;
    const parts = [];
    if (this.opts.comments) {
      parts.push(`// Generated by PageKerner — Typst export`);
      parts.push(`// Document: ${d.meta.title || 'Untitled'}`);
      parts.push(`// Mode: ${this.opts.mode}`);
    }
    if (this.opts.mode !== 'flow') parts.push('// pk: master-links');
    parts.push(this.preamble());
    if (this.opts.mode === 'flow') parts.push(this.flowBody());
    else parts.push(this.layoutBody());
    return { source: parts.filter(Boolean).join('\n\n'), assets: this.assetFiles, warnings: this.warnings, fonts: [...this.usedFonts] };
  }

  /* ---------------------------- preamble ---------------------------- */

  preamble() {
    const d = this.doc.data;
    const s = d.setup;
    const out = [];

    // Document metadata (drives PDF title/author/keywords and PDF/A date).
    const meta = [];
    if (d.meta.title) meta.push(`title: "${escStr(d.meta.title)}"`);
    if (d.meta.author) meta.push(`author: "${escStr(d.meta.author)}"`);
    if (d.meta.keywords?.length) meta.push(`keywords: (${d.meta.keywords.map(k => `"${escStr(k)}"`).join(', ')})`);
    if (d.meta.description) meta.push(`description: "${escStr(d.meta.description)}"`);
    // PDF/A requires a date; always emit one so standards validation can pass.
    const now = new Date();
    meta.push(`date: datetime(year: ${now.getFullYear()}, month: ${now.getMonth() + 1}, day: ${now.getDate()})`);
    out.push(`#set document(${meta.join(', ')})`);

    // Base text defaults.
    out.push(`#set text(font: (${this.fontList().map(f => `"${escStr(f)}"`).join(', ')}), size: 10pt, lang: "${escStr(d.meta.locale || 'en')}")`);
    out.push(`#set par(justify: false, leading: 0.65em)`);
    // Fonts without true small-cap glyphs: Typst's #smallcaps would silently do nothing, so set them
    // the way the canvas does (lowercase -> capitals at a fraction of the size; capitals stay full).
    if (this.needsSynthCaps()) out.push(SC_SYNTH_DEF);

    // Page geometry is applied per page in layout mode; set a global fallback (with the document's
    // page numbering, which is also what a re-import reads back).
    const furniture = this.pageFurniture(null, 0);
    if (furniture.numbering) furniture.numbering = `"${escStr(furniture.numbering)}"`;
    out.push(this.pageSetRule(s, null, furniture));

    // Styles as reusable functions so the source stays readable and editable.
    out.push(this.styleFunctions());
    return out.join('\n\n');
  }

  /** True when some small-caps text uses a font with no `smcp` glyphs (needs the synthesised helper). */
  needsSynthCaps() {
    for (const { frame } of this.doc.allFrames()) {
      if (!frame.storyId) continue;
      for (const b of this.doc.story(frame.storyId)?.blocks || []) for (const r of b.runs || []) {
        const c = this.doc.runChar(b, r);
        if (c.case === 'smallcaps' && !Fonts.hasSmallCaps(c.font, c.weight, c.style)) return true;
      }
    }
    return false;
  }

  fontList() {
    const used = new Set();
    for (const st of this.doc.data.paraStyles) { const f = this.doc.resolveParaStyle(st.id).charAttrs?.font; if (f) used.add(f); }
    for (const st of this.doc.data.charStyles) if (st.attrs?.font) used.add(st.attrs.font);
    for (const { frame } of this.doc.allFrames()) {
      if (frame.storyId) {
        const story = this.doc.story(frame.storyId);
        for (const b of story?.blocks || []) for (const r of b.runs || []) {
          const c = this.doc.runChar(b, r);
          if (c.font) used.add(c.font);
        }
      }
    }
    if (!used.size) used.add('Libertinus Serif');
    // Always keep a serif fallback available.
    used.add('Libertinus Serif');
    // Math needs a font with math tables; ship it whenever any equation exists.
    const hasMath = this.doc.allFrames().some(({ frame }) => frame.type === 'math');
    if (hasMath) used.add('Libertinus Math');
    for (const f of used) this.usedFonts.add(f);
    return [...used];
  }

  pageSetRule(s, page = null, extra = {}) {
    // Landscape documents store the portrait dimensions and swap them, so the document-wide rule must swap too.
    const size = page ? this.doc.pageSize(page) : (s.orientation === 'landscape' ? { w: s.height, h: s.width } : { w: s.width, h: s.height });
    const b = page ? this.doc.pageBleed(page) : { top: s.bleed.top, bottom: s.bleed.bottom, left: s.bleed.inside, right: s.bleed.outside };
    // Ordered map so callers can override without producing duplicate args.
    const args = new Map();
    args.set('width', typLen(size.w, 'mm'));
    args.set('height', typLen(size.h, 'mm'));
    // Margins are the document's real margins. Layout mode positions every frame from the page
    // origin, so each page body is wrapped in one place(dx: -left, dy: -top) that cancels the
    // margin offset (see pageBodyShift); nothing else about the frames changes.
    args.set('margin', this.marginArg(s, page));
    if (b.top || b.bottom || b.left || b.right) {
      args.set('bleed', `(top: ${typLen(b.top, 'mm')}, bottom: ${typLen(b.bottom, 'mm')}, left: ${typLen(b.left, 'mm')}, right: ${typLen(b.right, 'mm')})`);
    }
    if (s.facingPages) args.set('binding', s.binding === 'right' ? 'right' : 'left');
    args.set('header', 'none');
    args.set('footer', 'none');
    args.set('numbering', 'none');
    args.set('fill', 'white');
    for (const [k, v] of Object.entries(extra)) if (v != null) args.set(k, v);
    return `#set page(${[...args].map(([k, v]) => `${k}: ${v}`).join(', ')})`;
  }

  /** Native `margin:` value. Facing pages use inside/outside (Typst alternates them by page parity,
   *  exactly like pageMargins); single pages must use left/right or Typst would still alternate. */
  marginArg(s, page = null) {
    const m = (page && page.marginOverride) || s.margin;
    const L = v => typLen(v, 'mm');
    if (s.facingPages) return `(top: ${L(m.top)}, bottom: ${L(m.bottom)}, inside: ${L(m.inside)}, outside: ${L(m.outside)})`;
    return `(top: ${L(m.top)}, bottom: ${L(m.bottom)}, left: ${L(m.inside)}, right: ${L(m.outside)})`;
  }

  /** Offset that puts the page body back at the true page origin inside the margin box. */
  pageBodyShift(page) {
    const m = this.doc.pageMargins(page);
    return { dx: typLen(-m.left, 'mm'), dy: typLen(-m.top, 'mm'), any: !!(m.left || m.top) };
  }

  styleFunctions() {
    const out = [];
    const d = this.doc.data;
    // Paragraph styles -> functions taking content.
    for (const st of d.paraStyles) {
      const p = this.doc.resolveParaStyle(st.id);
      const name = fnName('ps', st.name, st.id);
      // The function is the single definition of the style: paragraph rules plus the full type settings.
      const sets = this.parSets(p);
      const ta = this.textArgs({ ...defaultChar(), ...(p.charAttrs || {}) });
      if (ta) sets.push(`set text(${ta})`);
      if (p.outlineLevel > 0) sets.push(this.headingShow(p));
      out.push(`#let ${name}(body) = {${sets.length ? '\n  ' + sets.join('\n  ') + '\n' : ''}  body\n}`);
    }
    for (const st of d.charStyles) {
      if (!Object.keys(st.attrs || {}).length) continue;
      const c = this.doc.resolveCharStyle(st.id);
      const name = fnName('cs', st.name, st.id);
      out.push(`#let ${name}(body) = text(${this.textArgs(c)})[#body]`);
    }
    return out.join('\n');
  }

  /**
   * Typst enlarges and emboldens headings on its own (1.4em at level 1). This states the style's size
   * and weight for them, so a heading looks the way it does on the canvas. It follows the style's own
   * `set text`, which is the line to edit.
   */
  headingShow(p, char = p.charAttrs) {
    const c = { ...defaultChar(), ...(char || {}) };
    return `show heading: set text(size: ${typLen(c.size)}, weight: ${c.weight ?? 400})`;
  }

  /** `set` rules expressing a paragraph style. */
  parSets(p, char = null) {
    const sets = [];
    const parArgs = [];
    if (p.align === 'justify') parArgs.push('justify: true');
    else parArgs.push('justify: false');
    if (p.leadingMode === 'pt') parArgs.push(`leading: ${typLen(p.leading)}`);
    else parArgs.push(`leading: ${round(p.leading ?? 0.65, 4)}em`);
    // `all: true` because each paragraph is its own block, and Typst would otherwise skip the first.
    if (p.firstIndent) parArgs.push(`first-line-indent: (amount: ${typLen(p.firstIndent)}, all: true)`);
    sets.push(`set par(${parArgs.join(', ')})`);
    // Hyphenation is a `text` parameter in Typst, not `par`.
    sets.push(`set text(hyphenate: ${p.hyphenate !== false})`);
    if (p.align !== 'justify' && p.align !== 'left') sets.push(`set align(${p.align})`);
    if (char) sets.push(`set text(${this.textArgs(char)})`);
    return sets;
  }

  /**
   * Arguments for `text(...)` from character attributes. With `base` (the style a
   * paragraph already applies) only values that differ are written, and a value that
   * differs is always written explicitly (even weight 400 or tracking 0).
   */
  textArgs(c, base = null) {
    const a = [];
    const d = (k) => !base || !sameValue(c[k], base[k]);
    if (c.font && d('font')) { a.push(`font: "${escStr(c.font)}"`); this.usedFonts.add(c.font); }
    if (c.size && d('size')) a.push(`size: ${typLen(c.size)}`);
    if (base ? d('weight') : (c.weight && c.weight !== 400)) a.push(`weight: ${c.weight || 400}`);
    if (base ? d('style') : (c.style && c.style !== 'normal')) a.push(`style: "${c.style || 'normal'}"`);
    if (c.fill && c.fill.space !== 'none' && d('fill')) a.push(`fill: ${this.col(c.fill)}`);
    if (base ? d('tracking') : c.tracking) a.push(`tracking: ${typLen(c.tracking || 0)}`);
    if (base ? d('wordSpacing') : (c.wordSpacing != null && c.wordSpacing !== 1)) a.push(`spacing: ${round((c.wordSpacing ?? 1) * 100, 2)}%`);
    if (c.lang && d('lang')) a.push(`lang: "${escStr(c.lang)}"`);
    if (c.region && d('region')) a.push(`region: "${escStr(c.region)}"`);
    if (base ? d('hyphenate') : c.hyphenate === false) a.push(`hyphenate: ${c.hyphenate !== false}`);
    if (!base || ['kerning', 'ligatures', 'opentype'].some(d)) {
      const feats = [];
      if (c.kerning === false) feats.push('"kern"');
      if (c.ligatures === false) feats.push('"liga"');
      for (const f of c.opentype || []) feats.push(`"${escStr(f)}"`);
      if (feats.length) {
        // Typst toggles features via `features: (..)`, disabling with a dict.
        const off = {};
        if (c.kerning === false) off.kern = 0;
        if (c.ligatures === false) off.liga = 0;
        const extra = (c.opentype || []).filter(f => !['kern', 'liga'].includes(f));
        if (Object.keys(off).length) {
          a.push(`features: (${Object.entries(off).map(([k, v]) => `${k}: ${v}`).join(', ')})`);
        } else if (extra.length) {
          a.push(`features: (${extra.map(f => `"${escStr(f)}"`).join(', ')})`);
        }
      }
    }
    if (c.stroke && c.stroke.space !== 'none' && (d('stroke') || d('strokeWeight'))) a.push(`stroke: ${typLen(c.strokeWeight || 0.3)} + ${this.col(c.stroke)}`);
    if (c.baselineShift && d('baselineShift')) a.push(`baseline: ${typLen(-c.baselineShift)}`);
    if (c.noBreak && d('noBreak')) a.push(`costs: (hyphenation: 10000, runt: 10000)`);
    return a.join(', ');
  }

  /* --------------------------- layout mode --------------------------- */

  layoutBody() {
    const out = [];
    const d = this.doc.data;
    for (let i = 0; i < d.pages.length; i++) {
      const page = d.pages[i];
      const size = this.doc.pageSize(page);
      const frames = this.doc.framesOn(page, { includeHidden: false });
      const printable = frames.filter(f => f.props.printable !== false);

      // Sort by layer order then z-order within the page.
      const layerIdx = new Map(d.layers.map((l, k) => [l.id, k]));
      const ordered = [...printable].sort((a, b) => (layerIdx.get(a.layer) ?? 0) - (layerIdx.get(b.layer) ?? 0));

      const body = [];
      const masterIds = [];
      // Master-page items are written out as ordinary placed frames (Typst has no masters), but each
      // is tagged so a code round trip can tell it came from the master and keep it linked:
      //   // pk: master=<id> h=<hash>   unchanged unless the code below is edited (hash mismatch)
      //   // pk: override=<id>          this page's own version of a master item
      for (const f of ordered) {
        let code = this.frame(f, page, { x: 0, y: 0 });
        if (!code) continue;
        if (f._fromMaster) {
          masterIds.push(f.id);
          code = f._override
            ? `// pk: override=${f.id}\n${code}`
            : `// pk: master=${f.id} h=${codeHash(code)}\n${code}`;
        }
        body.push(code);
      }
      // Running elements & page numbers from the master become page furniture.
      const furniture = this.pageFurniture(page, i);
      if (furniture.numbering) furniture.numbering = `"${escStr(furniture.numbering)}"`;

      // Page identity travels in the comment so a re-import restores this page's own master,
      // guides and overrides. Always written; the readable part only with `comments`.
      const pk = `pk:page=${page.id}${masterIds.length ? ` masters=${masterIds.join(',')}` : ''}`;
      out.push(this.opts.comments ? `// ── Page ${page.number}${page.label ? ' (' + page.label + ')' : ''} ── ${pk}` : `// ${pk}`);
      // Each page is emitted with its own geometry so mixed sizes work.
      out.push(this.pageSetRule(d.setup, page, furniture));
      const pageBlock = `#block(width: ${typLen(size.w, 'mm')}, height: ${typLen(size.h, 'mm')}, inset: 0pt, above: 0pt, below: 0pt)[\n${body.map(b => indent(b, 2)).join('\n')}\n]`;
      const shift = this.pageBodyShift(page);
      out.push(shift.any ? `#place(top + left, dx: ${shift.dx}, dy: ${shift.dy})[\n${indent(pageBlock, 2)}\n]` : pageBlock);
      if (i < d.pages.length - 1) out.push('#pagebreak(weak: false)');
    }
    return out.join('\n\n');
  }

  /** Page numbers / running heads declared on the document setup. */
  pageFurniture(page, index) {
    const s = this.doc.data.setup;
    const out = {};
    if (s.pageNumbering && s.pageNumbering !== 'none') {
      out.numbering = s.pageNumbering;
    }
    return out;
  }

  /* ----------------------------- frames ----------------------------- */

  frame(f, page, off = { x: 0, y: 0 }) {
    if (f.props.visible === false) return null;
    const op = f.props.opacity ?? 1;
    const bm = f.props.blendMode || 'normal';
    const special = bm !== 'normal' || op < 1;
    const prev = this.blendCtx;
    // Only the PDF compile applies blending, via sentinel colours; the source stays clean.
    if (special && this.opts.pdfBlend) this.blendCtx = { blend: PDF_BLEND[bm] || 'Normal', alpha: round(op, 4) };
    if (special && this.nest === 0) {
      this.warn(`Frame "${f.props.name || f.id}": ${bm !== 'normal' ? `blend mode ${bm}` : ''}${bm !== 'normal' && op < 1 ? ' and ' : ''}${op < 1 ? `opacity ${Math.round(op * 100)}%` : ''} can't be written in Typst source; it is recorded as a "// pk:" comment and applied to the PDF by PageKerner's export.`);
    }
    this.nest++;
    let code;
    try { code = this.frameInner(f, page, off); }
    finally { this.nest--; this.blendCtx = prev; }
    // Vertices do not say how big the frame is (most shapes do not touch all four sides), or that
    // fourteen of them are a seven-point star, so say so.
    if (code && f.type === 'polygon' && this.nest === 0 && this.opts.mode !== 'flow') {
      code = `// pk: polygon=${round(f.w, 2)},${round(f.h, 2)},${f.sides ?? 5},${f.inset ?? 100}\n${code}`;
    }
    // What a formula was told, so editing the code leaves the frame adjustable: a halftone's settings,
    // a text-on-circle's radius, a glitch's bands. The drawn result is in the code; the settings are not.
    if (code && f.gen) code = `// pk: gen=${packJson({ type: f.gen.type, seed: f.gen.seed, params: f.gen.params, map: f.gen.map })}\n${code}`;
    if (code && (f.arc || f.glitch)) code = `// pk: effect=${packJson(f.arc ? { arc: f.arc } : { glitch: f.glitch })}\n${code}`;
    // Clean-source marker so a code round trip keeps the blend mode and opacity.
    if (code && special && this.nest === 0) code = `// pk: blend=${bm} opacity=${round(op * 100, 2)}\n${code}`;
    return code;
  }

  frameInner(f, page, off) {
    switch (f.type) {
      case 'text': return this.textFrame(f, page, off);
      case 'image': return this.imageFrame(f, page, off);
      case 'rect':
      case 'ellipse':
      case 'polygon':
      case 'path': return this.shapeFrame(f, page, off);
      case 'line': return this.lineFrame(f, page, off);
      case 'table': return this.tableFrame(f, page, off);
      case 'math': return this.mathFrame(f, page, off);
      case 'group': return this.groupFrame(f, page, off);
      default: return null;
    }
  }

  /** Wrap content in an absolutely-positioned place() with transforms. */
  placed(f, off, inner, { width = null, height = null } = {}) {
    const p = f.props;
    const turn = p.rotation ? cornerShift(f.w, f.h, p.rotation) : { dx: 0, dy: 0 };
    const x = off.x + f.x + turn.dx, y = off.y + f.y + turn.dy;
    let content = inner;
    // Transforms take their content in brackets: a `#`-prefixed call inside
    // parenthesised code-mode arguments is a compile error, and a bare
    // `rotate(...)` in markup mode would render as literal text.
    if (p.rotation) content = `#rotate(${round(p.rotation, 3)}deg, reflow: false, origin: top + left)[${content}]`;
    if (p.shear) content = `#skew(ax: ${round(-p.shear, 3)}deg, reflow: false)[${content}]`;
    if (p.flipH || p.flipV) content = `#scale(x: ${p.flipH ? '-100%' : '100%'}, y: ${p.flipV ? '-100%' : '100%'}, reflow: false)[${content}]`;
    const dx = typLen(x, 'mm'), dy = typLen(y, 'mm');
    return `#place(top + left, dx: ${dx}, dy: ${dy})[${content}]`;
  }

  shapePaint(f, { width, height }) {
    const p = f.props;
    const args = [];
    if (width != null) args.push(`width: ${typLen(width)}`);
    if (height != null) args.push(`height: ${typLen(height)}`);
    if (p.fill && p.fill.space !== 'none') args.push(`fill: ${this.col(p.fill)}`);
    else if (p.gradient) {
      if (this.blendCtx) this.warn(`Frame "${p.name || f.id || 'shape'}": a gradient fill can't take a blend mode or opacity in the PDF; it was exported normal.`);
      args.push(`fill: ${typGradient(p.gradient)}`);
    }
    if (p.stroke && p.stroke.space !== 'none' && p.strokeWeight > 0) {
      const st = [`thickness: ${typLen(p.strokeWeight)}`, `paint: ${this.col(p.stroke)}`];
      if (p.dash && p.dash !== 'solid') st.push(`dash: ${Array.isArray(p.dash) ? `(${p.dash.map(d => typLen(d)).join(', ')})` : `"${p.dash}"`}`);
      if (p.strokeCap && p.strokeCap !== 'butt') st.push(`cap: "${p.strokeCap}"`);
      if (p.strokeJoin && p.strokeJoin !== 'miter') st.push(`join: "${p.strokeJoin}"`);
      args.push(`stroke: (${st.join(', ')})`);
    } else {
      args.push('stroke: none');
    }
    if (p.cornerRadius) args.push(`radius: ${typLen(p.cornerRadius)}`);
    else if (p.corners) {
      args.push(`radius: (top-left: ${typLen(p.corners.tl || 0)}, top-right: ${typLen(p.corners.tr || 0)}, bottom-right: ${typLen(p.corners.br || 0)}, bottom-left: ${typLen(p.corners.bl || 0)})`);
    }
    return args;
  }

  shapeFrame(f, page, off) {
    const p = f.props;
    let inner;
    if (f.type === 'rect') {
      inner = `#rect(${this.shapePaint(f, { width: f.w, height: f.h }).join(', ')})`;
    } else if (f.type === 'ellipse') {
      const a = this.shapePaint(f, { width: f.w, height: f.h });
      inner = `#ellipse(${a.join(', ')})`;
    } else if (f.type === 'polygon') {
      const pts = (f.points || []).map(pt => `(${typLen(pt.x)}, ${typLen(pt.y)})`).join(', ');
      const a = this.shapePaint(f, {});
      inner = `#polygon(${pts}${a.length ? ', ' + a.join(', ') : ''})`;
    } else if (f.type === 'path') {
      inner = this.pathToCurve(f);
    }
    return this.placed(f, off, inner);
  }

  /** Convert a bezier path to Typst `curve`. */
  pathToCurve(f) {
    const cmds = f.path?.cmds || [];
    const parts = [];
    let cur = { x: 0, y: 0 };
    for (const c of cmds) {
      switch (c.op) {
        case 'M': parts.push(`curve.move((${typLen(c.x)}, ${typLen(c.y)}))`); cur = { x: c.x, y: c.y }; break;
        case 'L': parts.push(`curve.line((${typLen(c.x)}, ${typLen(c.y)}))`); cur = { x: c.x, y: c.y }; break;
        case 'C': parts.push(`curve.cubic((${typLen(c.x1)}, ${typLen(c.y1)}), (${typLen(c.x2)}, ${typLen(c.y2)}), (${typLen(c.x)}, ${typLen(c.y)}))`); cur = { x: c.x, y: c.y }; break;
        case 'Q': {
          // Typst has no quadratic; elevate to cubic exactly.
          const c1 = { x: cur.x + 2 / 3 * (c.x1 - cur.x), y: cur.y + 2 / 3 * (c.y1 - cur.y) };
          const c2 = { x: c.x + 2 / 3 * (c.x1 - c.x), y: c.y + 2 / 3 * (c.y1 - c.y) };
          parts.push(`curve.cubic((${typLen(c1.x)}, ${typLen(c1.y)}), (${typLen(c2.x)}, ${typLen(c2.y)}), (${typLen(c.x)}, ${typLen(c.y)}))`);
          cur = { x: c.x, y: c.y }; break;
        }
        case 'Z': parts.push('curve.close()'); break;
      }
    }
    const paint = this.shapePaint(f, {});
    // Browsers lay out a line of a million characters very slowly, so a long path is set a few segments to a line.
    const body = parts.length > 24 ? '\n  ' + parts.map((s, i) => s + (i % 6 === 5 || s === 'curve.close()' ? ',\n  ' : ', ')).join('').replace(/,\s*$/, '') + '\n' : parts.join(', ');
    return `#curve(${body}${paint.length ? ', ' + paint.join(', ') : ''})`;
  }

  lineFrame(f, page, off) {
    const p = f.props;
    const l = f.line || { x1: 0, y1: 0, x2: f.w, y2: f.h };
    const st = [`thickness: ${typLen(p.strokeWeight || 1)}`, `paint: ${this.col(p.stroke || { space: 'rgb', r: 0, g: 0, b: 0 })}`];
    if (p.dash && p.dash !== 'solid') st.push(`dash: ${Array.isArray(p.dash) ? `(${p.dash.map(d => typLen(d)).join(', ')})` : `"${p.dash}"`}`);
    if (p.strokeCap) st.push(`cap: "${p.strokeCap}"`);
    const inner = `#line(start: (${typLen(l.x1)}, ${typLen(l.y1)}), end: (${typLen(l.x2)}, ${typLen(l.y2)}), stroke: (${st.join(', ')}))`;
    return this.placed(f, off, inner);
  }

  imageFrame(f, page, off) {
    if (this.blendCtx) this.warn(`Frame "${f.props.name || f.id}": images can't take a blend mode or opacity in the PDF; exported normal.`);
    const asset = f.assetId ? this.doc.asset(f.assetId) : null;
    if (!asset) {
      // Empty image frame: draw its placeholder box so layout is preserved.
      const inner = `#rect(width: ${typLen(f.w)}, height: ${typLen(f.h)}, fill: luma(235), stroke: 0.5pt + luma(180))`;
      return this.placed(f, off, inner);
    }
    const path = this.registerAsset(asset);
    const ip = f.image || {};
    const args = [`"${path}"`, `width: ${typLen(f.w)}`, `height: ${typLen(f.h)}`];
    args.push(`fit: "${ip.fit === 'stretch' ? 'stretch' : ip.fit === 'cover' ? 'cover' : 'contain'}"`);
    if (ip.alt) args.push(`alt: "${escStr(ip.alt)}"`);
    const inner = `#image(${args.join(', ')})`;
    return this.placed(f, off, inner);
  }

  registerAsset(asset) {
    const ext = (asset.mime || '').includes('png') ? 'png'
      : (asset.mime || '').includes('jpeg') || (asset.mime || '').includes('jpg') ? 'jpg'
      : (asset.mime || '').includes('svg') ? 'svg'
      : (asset.mime || '').includes('gif') ? 'gif'
      : (asset.mime || '').includes('webp') ? 'webp' : 'bin';
    const path = `/assets/${asset.id}.${ext}`;
    if (!this.assetFiles.has(path)) {
      this.assetFiles.set(path, base64ToBytes(asset.data));
    }
    return path;
  }

  mathFrame(f, page, off) {
    const src = f.math?.source || '';
    const inner = f.math?.display ? `$ ${src} $` : `$${src}$`;
    // Typst warns when the surrounding text font has no math tables; scope a
    // math-capable family around the equation so output is clean.
    const mathFont = this.mathFontFamily();
    const scoped = mathFont ? `#text(font: "${escStr(mathFont)}")[${inner}]` : inner;
    return this.placed(f, off, `#box(width: ${typLen(f.w)})[\n${indent(scoped, 2)}\n]`);
  }

  /** Prefer a real math font from the loaded set. */
  mathFontFamily() {
    if (this._mathFont !== undefined) return this._mathFont;
    const candidates = ['Libertinus Math', 'STIX Two Math', 'New Computer Modern Math'];
    const available = new Set(this.fontList());
    // Math fonts are always shipped with the app even if unused by text.
    this._mathFont = candidates.find(c => available.has(c)) || 'Libertinus Math';
    this.usedFonts.add(this._mathFont);
    return this._mathFont;
  }

  /**
   * A group is a box holding its children (placed relative to it), so the code still says what is grouped
   * with what; one that clips cuts them off at its edge. `// pk: group` marks it for the code reader.
   */
  groupFrame(f, page, off) {
    const inside = (f.children || []).map(c => this.frame(c, page, { x: 0, y: 0 })).filter(Boolean).join('\n');
    return this.placed(f, off, `#box(width: ${typLen(f.w)}, height: ${typLen(f.h)}${f.clip ? ', clip: true' : ''})[\n// pk: group\n${inside}\n]`);
  }

  tableFrame(f, page, off) {
    const t = f.table;
    const cols = t.colWidths ? t.colWidths.map(w => typLen(w)).join(', ')
      : Array(t.cols).fill(`${round(100 / t.cols, 4)}%`).join(', ');
    const args = [`columns: (${cols})`];
    if (t.stroke?.color && t.stroke.color.space !== 'none') {
      args.push(`stroke: ${typLen(t.stroke.weight || 0.5)} + ${this.col(t.stroke.color)}`);
    } else args.push('stroke: none');
    if (t.insets != null) args.push(`inset: ${typLen(t.insets)}`);
    const cells = [];
    if (t.headerRows > 0) {
      const hs = [];
      for (let c = 0; c < t.cols; c++) hs.push(this.tableCell(t, 0, c));
      cells.push(`table.header(repeat: true, ${hs.join(', ')})`);
    }
    for (let r = t.headerRows; r < t.rows - (t.footerRows || 0); r++) {
      for (let c = 0; c < t.cols; c++) cells.push(this.tableCell(t, r, c));
    }
    if (t.footerRows > 0) {
      const fs = [];
      for (let r = t.rows - t.footerRows; r < t.rows; r++) for (let c = 0; c < t.cols; c++) fs.push(this.tableCell(t, r, c));
      cells.push(`table.footer(repeat: true, ${fs.join(', ')})`);
    }
    const inner = `#table(${args.join(', ')},\n${indent(cells.join(',\n'), 2)}\n)`;
    return this.placed(f, off, `#box(width: ${typLen(f.w)})[${inner}]`);
  }

  tableCell(t, r, c) {
    const cell = t.cells?.[`${r},${c}`];
    const text = cell?.text ?? '';
    const attrs = [];
    if (cell?.colspan > 1) attrs.push(`colspan: ${cell.colspan}`);
    if (cell?.rowspan > 1) attrs.push(`rowspan: ${cell.rowspan}`);
    if (cell?.fill && cell.fill.space !== 'none') attrs.push(`fill: ${this.col(cell.fill)}`);
    if (cell?.align) attrs.push(`align: ${cell.align}`);
    const body = `[${escMarkup(text)}]`;
    return attrs.length ? `table.cell(${attrs.join(', ')}, ${body})` : body;
  }

  /* --------------------------- text frames --------------------------- */

  textFrame(f, page, off) {
    const story = this.doc.story(f.storyId);
    const tf = f.text || {};
    if (!story || !story.blocks?.length) {
      return this.placed(f, off, `#rect(width: ${typLen(f.w)}, height: ${typLen(f.h)}, stroke: none)`);
    }
    const ins = tf.inset || { top: 0, right: 0, bottom: 0, left: 0 };
    const p = f.props;
    const out = [];

    // Painted frame background sits behind the text at the frame's own origin.
    if ((p.fill && p.fill.space !== 'none') || (p.stroke && p.stroke.space !== 'none')) {
      const paint = this.shapePaint(f, { width: f.w, height: f.h });
      // `pk: bg` tells the code editor this rect is the next text frame's own background, not a separate shape.
      out.push('// pk: bg\n' + this.placed(f, off, `#rect(${paint.join(', ')}, inset: 0pt)`));
    }

    // Typst's `columns()` collapses inside a fixed-size box, so each column
    // is placed explicitly. Line breaks come from our composer, which is
    // verified against Typst's own paragraph engine, so the exported column
    // matches what the editor shows.
    const regions = frameRegions(f);
    const slices = this.storySliceForFrame(f, page, story, story.frameChain || [f.id]);
    const perColumn = slices.columns || [slices.blocks];

    for (let ci = 0; ci < regions.length; ci++) {
      const reg = regions[ci];
      const blocks = perColumn[ci] || [];
      if (!blocks.length) continue;
      const content = blocks.map(b => this.block(b)).join('\n\n');
      const valign = tf.verticalAlign || 'top';
      let inner = content;
      if (valign === 'center' || valign === 'bottom') {
        inner = `#align(${valign === 'center' ? 'horizon' : 'bottom'})[${content}]`;
      }
      const boxArgs = [`width: ${typLen(reg.w)}`, `height: ${typLen(reg.h)}`, 'inset: 0pt'];
      if (tf.clipToFrame !== false) boxArgs.push('clip: true');
      const pseudo = { ...f, x: reg.x, y: reg.y, props: { ...p, fill: null, stroke: null } };
      out.push(this.placed(pseudo, off, `#box(${boxArgs.join(', ')})[\n${indent(inner, 2)}\n]`));
    }
    return out.join('\n');
  }

  /**
   * Distribute a story's paragraphs across this frame's columns (and, for
   * threaded stories, across the chain) using the same composer the canvas
   * uses. Returns {columns: [[block,...], ...], blocks: [...]} where each
   * block may carry `_textOverride` for a partial paragraph split.
   */
  storySliceForFrame(f, page, story, chain) {
    const fallback = { blocks: story.blocks, columns: [story.blocks] };
    try {
      const items = buildItems(this.doc, story);
      if (!items.length) return fallback;

      // Build the ordered region list across the whole thread.
      const regions = [];
      const ownerOf = [];
      for (const fid of chain) {
        const found = this.doc.findFrame(fid);
        if (!found) continue;
        for (const reg of frameRegions(found.frame)) { regions.push(reg); ownerOf.push(fid); }
      }
      if (!regions.length) return fallback;

      // Pre-compose every paragraph at its region width. Widths can differ
      // between frames, so recompose when the measure changes.
      const perRegion = [];
      let bi = 0, li = 0;
      for (let ri = 0; ri < regions.length && bi < items.length; ri++) {
        const reg = regions[ri];
        const taken = [];
        let y = 0;
        while (bi < items.length) {
          const P = items[bi];
          const indent = P.para.firstIndent || 0;
          const lines = composeParagraph(P, P.para, reg.w, { firstWidth: reg.w - indent });
          if (!lines.length) { bi++; li = 0; continue; }
          const from = li;
          let fit = 0;
          for (let k = from; k < lines.length; k++) {
            const h = lines[k].leading;
            if (y + h > reg.h + 0.5 && (fit > 0 || taken.length > 0)) break;
            if (y + h > reg.h + 0.5 && fit === 0 && taken.length === 0) { fit = 1; y += h; break; }
            y += h; fit++;
          }
          if (fit === 0) break;
          taken.push({ blockIdx: bi, from, to: from + fit, total: lines.length, lines });
          li = from + fit;
          if (li >= lines.length) {
            bi++; li = 0;
            y += P.para.spaceAfter || 0;
          } else break;
        }
        perRegion.push({ frameId: ownerOf[ri], columnIndex: reg.columnIndex, taken });
      }

      // Materialise blocks for this frame's columns.
      const mine = perRegion.filter(r => r.frameId === f.id);
      const cols = Math.max(1, f.text?.columns || 1);
      const columns = Array.from({ length: cols }, () => []);
      const flat = [];
      for (const r of mine) {
        for (const t of r.taken) {
          const src = story.blocks[t.blockIdx];
          if (!src) continue;
          const blk = this.sliceBlock(src, t);
          const ci = Math.min(cols - 1, r.columnIndex || 0);
          columns[ci].push(blk);
          flat.push(blk);
        }
      }
      if (!flat.length) return { blocks: [], columns };
      return { blocks: flat, columns };
    } catch (e) {
      this.warn(`Story flow fell back to whole-story emission: ${e.message}`);
      return fallback;
    }
  }

  /**
   * Build a block representing lines [from,to) of a composed paragraph.
   * Whole paragraphs pass through untouched (so Typst re-typesets them);
   * partial ones carry pre-broken text with explicit line breaks, which is
   * the only way to guarantee a mid-paragraph frame boundary in a flow engine.
   */
  sliceBlock(src, t) {
    if (t.from === 0 && t.to >= t.total) return src;
    const lines = t.lines.slice(t.from, t.to);
    const text = lines.map(l => l.items.map(i => i.text).join('')).join('\n');
    this.warnOnce('thread', 'Threaded/split paragraphs export with explicit line breaks at the frame boundary so the text lands in the same frame as on screen.');
    // Preserve the first run's character style for the fragment.
    const baseRun = src.runs?.[0] || { id: 'r', charStyle: null, attrs: {} };
    return {
      ...src,
      runs: [{ ...baseRun, id: src.id + '_slice', text }],
      _partial: true,
    };
  }

  /** Emit one paragraph block as Typst markup with its style applied. */
  block(b, opts = {}) {
    const doc = this.doc;
    const p = doc.blockPara(b);
    const runs = b.runs || [];
    const pieces = [];

    // Heading semantics: gives PDF bookmarks, outline and tagged structure.
    const level = p.outlineLevel || 0;

    // The paragraph calls its style function; runs then only spell out what differs from it.
    const style = doc.paraStyle(b.paraStyle);
    const fn = style ? fnName('ps', style.name, style.id) : null;
    const baseP = style ? doc.resolveParaStyle(style.id) : null;
    const baseChar = baseP ? { ...defaultChar(), ...(baseP.charAttrs || {}) } : null;

    for (const run of runs) {
      if (!run.text) continue;
      const c = doc.runChar(b, run);
      pieces.push(this.run(run.text, c, run, baseChar));
    }
    let content = pieces.join('');
    // Typst drops a paragraph with nothing in it, and a line break with nothing after it. The canvas shows
    // both as a blank line, so give Typst something invisible to set there.
    const blank = !content.trim();
    if (blank) content = '#hide[x]';
    else if (/[\n\u2028]$/.test(runs.map(r => r.text || '').join(''))) content += '#hide[x]';

    // Partial-block emission for threaded frames: keep the text whole but
    // clip visually via the frame box (Typst reflows within the given width).
    let sets = this.parSets(p);
    if (fn) { const inStyle = new Set(this.parSets(baseP)); sets = sets.filter(x => !inStyle.has(x)); }
    // A heading with no style, or one that departs from its style's size or weight, says so itself.
    if (level > 0) {
      const own = this.headingShow(p, doc.runChar(b, runs[0] || {}));
      if (!fn || !baseP.outlineLevel || own !== this.headingShow(baseP)) sets.push(own);
    }
    const label = b.label ? ` <${sanitizeLabel(b.label)}>` : '';

    let body;
    if (level > 0 && !blank) {
      body = `#heading(level: ${level}, numbering: none, bookmarked: true)[${content}]${label}`;
    } else if (p.bullet?.kind === 'bullet') {
      body = `#list(marker: [${escMarkup(p.bullet.marker || '•')}])[${content}]`;
    } else if (p.bullet?.kind === 'number') {
      // Each paragraph is its own list, so it has to be told its number.
      const story = Object.values(doc.data.stories).find(s => s.blocks.some(x => x.id === b.id));
      const n = story ? listNumber(doc, story.blocks, story.blocks.findIndex(x => x.id === b.id)) : 1;
      body = `#enum(${n > 1 ? `start: ${n}, ` : ''}numbering: "${escStr(p.bullet.numbering || '1.')}")[${content}]`;
    } else if (p.bullet?.kind === 'term') {
      body = `#terms[${content}]`;
    } else {
      body = content + label;
    }

    // Wrap in a scoped block carrying the paragraph's set rules.
    // The style name travels with the paragraph so re-importing the source keeps the link
    // between text and style (the Design pane depends on it).
    const styleName = style?.name;
    const marker = styleName ? `// style: ${String(styleName).replace(/[\r\n]+/g, ' ')}\n` : '';
    const styled = fn ? `#${fn}[${body}]` : body;
    const inner = `${marker}${sets.map(s => '#' + s).join('\n')}${sets.length ? '\n' : ''}${styled}`;
    const blockArgs = [];
    // On the canvas, as in InDesign, a paragraph's last line keeps its leading before whatever follows.
    // Typst blocks end at the baseline, so carry that space inside the block. (Not after the last
    // paragraph, where it would push bottom-aligned text up; not on shaded ones, whose inset is taken.)
    const trail = p.shading?.inset ? 0 : this.trailingLeading(b, p);
    const inset = [];
    if (p.leftIndent || p.rightIndent) inset.push(`left: ${typLen(p.leftIndent || 0)}`, `right: ${typLen(p.rightIndent || 0)}`);
    if (trail > 0) inset.push(`bottom: ${typLen(trail)}`);
    if (inset.length) blockArgs.push(`inset: (${inset.join(', ')})`);
    // Always explicit: left out, a zero would fall back to Typst's own paragraph spacing (1.2em) while the
    // canvas, which has none, shows the paragraphs tight.
    blockArgs.push(`above: ${typLen(p.spaceBefore || 0)}`, `below: ${typLen(p.spaceAfter || 0)}`);
    if (p.shading && p.shading.color?.space !== 'none') {
      blockArgs.push(`fill: ${this.col(p.shading.color)}`);
      if (p.shading.inset) blockArgs.push(`inset: ${typLen(p.shading.inset)}`);
      if (p.shading.radius) blockArgs.push(`radius: ${typLen(p.shading.radius)}`);
    }
    if (p.keepLinesTogether) blockArgs.push('breakable: false');
    if (p.ruleAbove) blockArgs.push(`stroke: (top: ${typLen(p.ruleAbove.weight || 0.5)} + ${this.col(p.ruleAbove.color)})`);
    if (p.ruleBelow) blockArgs.push(`stroke: (bottom: ${typLen(p.ruleBelow.weight || 0.5)} + ${this.col(p.ruleBelow.color)})`);

    if (blockArgs.length) {
      return `#block(${blockArgs.join(', ')}, width: 100%)[\n${indent(inner, 2)}\n]`;
    }
    return `#[\n${indent(inner, 2)}\n]`;
  }

  trailingLeading(b, p) {
    // Which story a block is in: found once per export, not by searching every story for every block.
    if (!this._storyOfBlock) {
      this._storyOfBlock = new Map();
      for (const st of Object.values(this.doc.data.stories)) for (const y of st.blocks) this._storyOfBlock.set(y.id, st);
    }
    const story = this._storyOfBlock.get(b.id);
    if (!story || story.blocks.at(-1).id === b.id) return 0;
    const c = this.doc.runChar(b, b.runs?.at(-1) || {});
    if (p.leadingMode === 'pt') return Math.max(0, p.leading - Fonts.metrics(c.font, c.size, c.weight, c.style).capHeight);
    return c.size * (p.leading ?? 0.65);
  }

  /** Emit a character run with all its attributes. */
  /**
   * Typst markup for part of a paragraph (offsets into the block's text), with each run's formatting
   * written relative to the paragraph's style. Used by "Copy as Typst" on a text selection.
   */
  blockMarkup(b, from = 0, to = Infinity) {
    const doc = this.doc;
    const style = doc.paraStyle(b.paraStyle);
    const baseP = style ? doc.resolveParaStyle(style.id) : null;
    const baseChar = baseP ? { ...defaultChar(), ...(baseP.charAttrs || {}) } : null;
    let pos = 0;
    const pieces = [];
    for (const run of b.runs || []) {
      const text = run.text || '', len = text.length;
      const a = Math.max(from - pos, 0), z = Math.min(to - pos, len);
      pos += len;
      if (z <= a) continue;
      pieces.push(this.run(a === 0 && z === len ? text : text.slice(a, z), doc.runChar(b, run), run, baseChar));
    }
    return pieces.join('');
  }

  run(text, c, run, base = null) {
    // A line break inside a paragraph. The semicolon keeps following text from reading as part of the call.
    if (/[\n\u2028]/.test(text)) {
      return text.split(/[\n\u2028]/).map(seg => (seg ? this.run(seg, c, run, base) : '')).join('#linebreak();');
    }
    let t = escMarkup(text);
    if (c.font === CODE_FONT || c.straightQuotes) t = t.replace(/["']/g, '\\$&');   // code, and text set from a string, keep straight quotes
    // Case transforms are real Typst functions (keeps text searchable).
    if (c.case === 'upper') t = `#upper[${t}]`;
    else if (c.case === 'lower') t = `#lower[${t}]`;
    else if (c.case === 'smallcaps') t = Fonts.hasSmallCaps(c.font, c.weight, c.style) ? `#smallcaps[${t}]` : `#sc-synth[${t}]`;
    else if (c.case === 'title') t = `#title[${t}]`;

    if (c.position === 'super') t = `#super[${t}]`;
    else if (c.position === 'sub') t = `#sub[${t}]`;
    if (c.underline) {
      const ua = [];
      if (c.underlineColor) ua.push(`stroke: ${typLen(c.underlineWeight || 0.5)} + ${this.col(c.underlineColor)}`);
      if (c.underlineOffset != null) ua.push(`offset: ${typLen(c.underlineOffset)}`);
      t = `#underline(${ua.length ? ua.join(', ') + ', ' : ''}[${t}])`;
    }
    if (c.strike) t = `#strike(${c.strikeColor ? `stroke: 0.5pt + ${this.col(c.strikeColor)}, ` : ''}[${t}])`;
    if (c.overline) t = `#overline[${t}]`;
    if (c.highlight && c.highlight.space !== 'none') t = `#highlight(fill: ${this.col(c.highlight)})[${t}]`;

    // Horizontal/vertical scale and skew have no direct Typst text parameter;
    // use scale()/skew() around a box so the glyphs stay live text.
    const needsScale = (c.hScale && c.hScale !== 100) || (c.vScale && c.vScale !== 100);
    const needsSkew = !!c.skew;
    if (needsScale || needsSkew) {
      let boxed = `#box[${t}]`;
      if (needsSkew) boxed = `#skew(ax: ${round(-c.skew, 3)}deg, reflow: true)[${boxed}]`;
      if (needsScale) boxed = `#scale(x: ${round(c.hScale || 100, 3)}%, y: ${round(c.vScale || 100, 3)}%, reflow: true)[${boxed}]`;
      t = boxed;
      if (needsScale) this.warnOnce('scale', 'Horizontal/vertical character scaling exported via #scale() boxes; kerning across the scaled run boundary may differ slightly.');
    }

    if (c.link) {
      const target = typeof c.link === 'string' ? `"${escStr(c.link)}"` : `<${sanitizeLabel(c.link.label || c.link)}>`;
      t = `#link(${target})[${t}]`;
    }

    const args = this.textArgs(c, base);
    // Only wrap when there is something to override.
    if (args) t = `#text(${args})[${t}]`;
    return t;
  }

  warnOnce(key, msg) {
    this._warned ||= new Set();
    if (this._warned.has(key)) return;
    this._warned.add(key);
    this.warn(msg);
  }

  /* ---------------------------- flow mode ---------------------------- */

  /**
   * Semantic export: ignores absolute positions and emits a reading-order
   * document that reflows. Useful for producing editable Typst sources,
   * ebooks and accessible PDFs.
   */
  flowBody() {
    const out = [];
    const d = this.doc.data;
    const seenStories = new Set();
    for (const page of d.pages) {
      const frames = this.doc.framesOn(page, { includeHidden: false });
      // Reading order: top-to-bottom, then left-to-right by column.
      const sorted = [...frames].sort((a, b) => (a.y - b.y) || (a.x - b.x));
      for (const f of sorted) {
        if (f.type === 'text' && f.storyId) {
          if (seenStories.has(f.storyId)) continue;
          seenStories.add(f.storyId);
          const story = this.doc.story(f.storyId);
          for (const b of story?.blocks || []) out.push(this.block(b));
        } else if (f.type === 'image') {
          const asset = f.assetId ? this.doc.asset(f.assetId) : null;
          if (asset) {
            const path = this.registerAsset(asset);
            out.push(`#figure(image("${path}", alt: "${escStr(f.image?.alt || '')}"), caption: [${escMarkup(f.props.name || '')}])`);
          }
        } else if (f.type === 'table') {
          out.push(this.tableFrame(f, page, { x: 0, y: 0 }).replace(/#place\([^)]*\)\[/, '#box['));
        }
      }
    }
    return out.join('\n\n');
  }
}

/* ------------------------------ helpers ------------------------------ */

function indent(s, n) {
  const pad = ' '.repeat(n);
  return String(s).split('\n').map(l => pad + l).join('\n');
}


/** Typst helper that sets small caps for fonts without `smcp` glyphs (see TypstExporter.run). */
export const SC_SYNTH_DEF = `#let sc-synth(body) = {\n  show regex("\\\\p{Ll}+"): it => text(size: ${SMALLCAPS_SCALE}em, upper(it))\n  body\n}`;

function sanitizeLabel(l) {
  return String(l).replace(/[^A-Za-z0-9_:-]/g, '-').replace(/^-+|-+$/g, '') || 'label';
}

export function base64ToBytes(b64) {
  if (!b64) return new Uint8Array();
  const raw = b64.includes(',') ? b64.split(',')[1] : b64;
  if (typeof atob === 'function') {
    const bin = atob(raw);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(raw, 'base64'));
}

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}