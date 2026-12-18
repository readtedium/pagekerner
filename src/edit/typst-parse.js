/**
 * Typst layout-source parser — the inverse of the layout dialect emitted by
 * src/export/typst.js.
 *
 * Pure function, no DOM:  parseTypstSource(src, opts) -> { data, errors, warnings }
 *
 * It rebuilds pages, frames, stories and paragraph/character styles from the
 * source text. Fields the dialect cannot express (assets, swatches, margins,
 * layers, masters, view state, ids) are carried through from opts.preserved —
 * the live document data — so editing the source never loses the parts of the
 * document Typst has no vocabulary for.
 *
 * Tolerances on purpose: comments may be edited or removed, style functions
 * may be renamed, the legacy bare rotate()/skew()/scale() emission is accepted
 * next to the bracket form, and anything unrecognisable degrades to a
 * diagnostic instead of throwing.
 */
import { cornerShift } from '../core/units.js';
import { uid, clone } from '../core/events.js';
import { parseLen } from '../core/units.js';
import { NONE } from '../core/color.js';
import {
  Document, defaultPara, defaultChar, defaultFrameProps, defaultTextFrameProps,
  defaultImageProps, defaultTable,
} from '../doc/document.js';
import { fnName, sameValue, CHAR_KEYS, codeHash } from '../doc/styles.js';

/* ------------------------------ scanning ------------------------------ */

const isWs = c => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

const MARGIN_KEYS = ['top', 'bottom', 'inside', 'outside'];
const sameMargin = (a, b) => !!a && !!b && MARGIN_KEYS.every(k => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 0.01);

/** `margin:` value -> {top,bottom,inside,outside} in mm, or null when it carries no information.
 *  Accepts top/bottom/inside/outside, left/right (left = inside), x/y and `rest`; a bare scalar `0pt`
 *  is what older exports wrote to disable margins, so it is ignored rather than zeroing the document. */
function parseMargin(raw) {
  const v = raw.trim();
  if (!v.startsWith('(')) {
    const n = asLen(v);
    return n == null || n === 0 ? null : { top: n, bottom: n, inside: n, outside: n };
  }
  const a = parseArgList(splitTopLevel(v, 1, v.endsWith(')') ? v.length - 1 : v.length));
  const get = k => (a.keys[k] != null ? asLen(a.keys[k]) : null);
  const rest = get('rest') ?? 0, x = get('x') ?? rest, y = get('y') ?? rest;
  return {
    top: get('top') ?? y, bottom: get('bottom') ?? y,
    inside: get('inside') ?? get('left') ?? x, outside: get('outside') ?? get('right') ?? x,
  };
}

/** A page's own margins when its rule differs from the document's; otherwise keep what the model had. */
function pageMarginOverride(pageMargin, docMargin, prev) {
  if (!pageMargin || !docMargin) return prev?.marginOverride ?? null;
  return sameMargin(pageMargin, docMargin) ? null : { ...pageMargin };
}

function lineOf(s, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < s.length; i++) if (s[i] === '\n') n++;
  return n;
}

function skipWs(s, i) {
  while (i < s.length && isWs(s[i])) i++;
  return i;
}

/** Skip a "..." string literal starting at i; returns the closing quote index. */
function skipString(s, i) {
  for (let k = i + 1; k < s.length; k++) {
    if (s[k] === '\\') { k++; continue; }
    if (s[k] === '"') return k;
  }
  return s.length - 1;
}

function matchParen(s, open) {
  let depth = 0;
  for (let k = open; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '"') { k = skipString(s, k); continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function matchBracket(s, open) {
  if (s[open] !== '[') return -1;
  let depth = 0;
  for (let k = open; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '"') { k = skipString(s, k); continue; }
    if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function matchBrace(s, open) {
  if (s[open] !== '{') return -1;
  let depth = 0;
  for (let k = open; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '"') { k = skipString(s, k); continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

/** Split an argument region on top-level commas (depth-0, string-aware). */
function splitTopLevel(s, start, end) {
  const out = [];
  let depth = 0, cur = '';
  for (let k = start; k < end; k++) {
    const c = s[k];
    if (c === '\\') { cur += s[k] + (s[k + 1] || ''); k++; continue; }
    if (c === '"') { const j = skipString(s, k); cur += s.slice(k, j + 1); k = j; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/** Read `#name` plus its optional parenthesised argument list. */
function findCall(s, i) {
  if (s[i] !== '#') return null;
  let k = i + 1, name = '';
  while (k < s.length && /[A-Za-z0-9_-]/.test(s[k])) { name += s[k]; k++; }
  if (!name) return null;
  if (s[k] === '(') {
    const close = matchParen(s, k);
    if (close < 0) return null;
    return { name, args: splitTopLevel(s, k + 1, close), end: close + 1 };
  }
  return { name, args: [], end: k };
}

/** Read the target of a `#set` rule (already past the `#set` token). */
function readSet(s, i) {
  let k = skipWs(s, i);
  let target = '';
  while (k < s.length && /[A-Za-z0-9_-]/.test(s[k])) { target += s[k]; k++; }
  if (s[k] === '(') {
    const close = matchParen(s, k);
    if (close < 0) return null;
    return { target, args: splitTopLevel(s, k + 1, close), value: null, end: close + 1 };
  }
  // bare positional value, e.g. `#set align(right)`
  let v = '';
  while (k < s.length && /[A-Za-z0-9_.-]/.test(s[k])) { v += s[k]; k++; }
  return { target, args: [], value: v || null, end: k };
}

function parseArgList(argStrings) {
  const keys = {}, positional = [];
  for (const a of argStrings) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*([\s\S]*)$/.exec(a);
    if (m) keys[m[1]] = m[2].trim();
    else positional.push(a);
  }
  return { keys, positional };
}

/* ------------------------------ value parsing ------------------------------ */

function asString(v) {
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(String(v).trim());
  if (!m) return null;
  return m[1].replace(/\\(["'\\nt])/g, (_, c) => (c === 'n' ? '\n' : c));
}

function asLen(v) {
  const n = parseLen(String(v).trim());
  return isFinite(n) ? n : null;
}

function asColor(v) {
  const s = String(v).trim();
  if (!s || s === 'none') return NONE;
  const faded = /^([\s\S]+)\.transparentize\(\s*([\d.]+)%\s*\)$/.exec(s);
  if (faded) { const c = asColor(faded[1]); return c?.space ? { ...c, a: 1 - faded[2] / 100 } : c; }
  if (s === 'black') return { space: 'cmyk', c: 0, m: 0, y: 0, k: 100 };
  if (s === 'white') return { space: 'rgb', r: 255, g: 255, b: 255 };
  let m = /^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(s);
  if (m) return { space: 'rgb', r: +m[1], g: +m[2], b: +m[3] };
  m = /^cmyk\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/.exec(s);
  if (m) return { space: 'cmyk', c: +m[1], m: +m[2], y: +m[3], k: +m[4] };
  m = /^luma\(\s*([\d.]+)(%?)\s*\)$/.exec(s);
  if (m) return { space: 'gray', l: m[2] ? +m[1] : +m[1] / 2.55 };
  if (s.startsWith('gradient.')) return parseGradient(s);
  return null;
}

/** A plain colour, or null: `asColor` also returns gradient objects, which have no `space`. */
function solid(c) { return c && c.space && c.space !== 'none' ? c : null; }

function parseGradient(s) {
  const m = /^gradient\.(linear|radial|conic)\(/.exec(s);
  if (!m) return null;
  const open = m[0].length - 1;
  const close = matchParen(s, open);
  if (close < 0) return null;
  const args = splitTopLevel(s, open + 1, close);
  let angle = 0;
  const stops = [];
  for (const a of args) {
    const am = /^angle:\s*(-?[\d.]+)deg$/.exec(a);
    if (am) { angle = +am[1]; continue; }
    const tm = /^\(([\s\S]*)\)$/.exec(a);
    if (tm) {
      const inner = splitTopLevel(a, 1, a.length - 1);
      if (inner.length >= 2) {
        const color = asColor(inner[0]);
        const at = parseFloat(inner[1]) / 100;
        if (color && color.space !== 'none') stops.push({ at: isFinite(at) ? at : 0, color });
      }
    }
  }
  if (!stops.length) return null;
  return { type: m[1], angle, stops };
}

/** A named dash pattern, or a list of lengths (dash, gap, dash, gap…) in points. */
function parseDash(v) {
  const s = String(v).trim();
  if (!s.startsWith('(')) return asString(v);
  const lens = splitTopLevel(s, 1, s.length - 1).map(x => asLen(x));
  return lens.length && lens.every(x => x != null && x >= 0) ? lens : null;
}

/** `stroke:` argument — dict form or `thickness + colour`. */
function parsePaint(v) {
  const s = String(v ?? '').trim();
  if (!s || s === 'none') return { weight: null, color: null, dash: null, cap: null, join: null };
  const m = /^\(([\s\S]*)\)$/.exec(s);
  if (m) {
    const a = parseArgList(splitTopLevel(s, 1, s.length - 1));
    return {
      weight: a.keys.thickness != null ? asLen(a.keys.thickness) : null,
      color: a.keys.paint != null ? asColor(a.keys.paint) : null,
      dash: a.keys.dash != null ? parseDash(a.keys.dash) : null,
      cap: a.keys.cap != null ? asString(a.keys.cap) : null,
      join: a.keys.join != null ? asString(a.keys.join) : null,
    };
  }
  const plus = /^(-?[\d.]+(?:pt|mm|cm|in)?)\s*\+\s*(.+)$/.exec(s);
  if (plus) return { weight: asLen(plus[1]), color: asColor(plus[2]), dash: null, cap: null, join: null };
  const c = asColor(s);
  return { weight: null, color: c && c.space !== 'none' ? c : null, dash: null, cap: null, join: null };
}

function parseFeatures(v, out) {
  const s = String(v).trim();
  const inner = s.startsWith('(') ? s.slice(1, s.length - 1) : s;
  for (const a of splitTopLevel(s, s.startsWith('(') ? 1 : 0, s.endsWith(')') ? s.length - 1 : s.length)) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(\d+)$/.exec(a);
    if (m) {
      if (m[1] === 'kern' && +m[2] === 0) out.kerning = false;
      if (m[1] === 'liga' && +m[2] === 0) out.ligatures = false;
      continue;
    }
    const tag = asString(a);
    if (tag) (out.opentype ||= []).push(tag);
  }
}

/** `#text(...)` arguments -> partial character attributes. */
function textAttrsFromArgs(args) {
  const a = parseArgList(args);
  const k = a.keys;
  const out = {};
  if (k.font != null) { const f = asString(k.font); if (f) out.font = f; }
  if (k.size != null) { const v = asLen(k.size); if (v != null) out.size = v; }
  if (k.weight != null) {
    const n = parseFloat(k.weight);
    if (isFinite(n)) out.weight = n;
    else {
      const w = (asString(k.weight) ?? String(k.weight).trim()).toLowerCase();
      const map = { thin: 100, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, heavy: 800, black: 900 };
      if (map[w] != null) out.weight = map[w];
    }
  }
  if (k.style != null) { const s = asString(k.style); if (s) out.style = s; }
  if (k.fill != null) { const c = solid(asColor(k.fill)); if (c) out.fill = c; }
  if (k.tracking != null) { const v = asLen(k.tracking); if (v != null) out.tracking = v; }
  if (k.spacing != null) { const m = /^(-?[\d.]+)%$/.exec(k.spacing); if (m) out.wordSpacing = parseFloat(m[1]) / 100; }
  if (k.lang != null) { const l = asString(k.lang); if (l) out.lang = l; }
  if (k.region != null) { const r = asString(k.region); if (r) out.region = r; }
  if (k.hyphenate === 'false') out.hyphenate = false;
  else if (k.hyphenate === 'true') out.hyphenate = true;
  if (k.features != null) parseFeatures(k.features, out);
  if (k.stroke != null) {
    const p = parsePaint(k.stroke);
    if (p.color) { out.stroke = p.color; out.strokeWeight = p.weight ?? 0.3; }
  }
  if (k.baseline != null) { const v = asLen(k.baseline); if (v != null) out.baselineShift = -v; }
  if (k.costs != null) out.noBreak = true;
  // Tolerate a bare positional size: `#text(14pt)`.
  const p = a.positional[0];
  if (p && /^-?[\d.]+(pt|mm|cm|in)?$/.test(p.trim())) {
    const v = asLen(p);
    if (v != null) out.size = v;
  }
  return out;
}

/** Un-escape markup-mode text produced by escMarkup. */
function unescMarkup(s) {
  return String(s).replace(/\\([#$*_`<>@=\\\-+\/~[\]])/g, '$1');
}

/* ------------------------------ transforms ------------------------------ */

/**
 * Peel `#rotate/#skew/#scale` wrappers off a placed frame's content, the way
 * the exporter stacked them. Returns {rotation, shear, flipH, flipV, inner}.
 */
function unwrapTransforms(raw) {
  const t = { rotation: 0, shear: 0, flipH: false, flipV: false };
  let s = String(raw).trim();
  for (let guard = 0; guard < 8; guard++) {
    let m = /^#rotate\(\s*(-?[\d.]+)deg\s*,\s*reflow:\s*false\s*,\s*origin:\s*top\s*\+\s*left\s*\)\s*\[/.exec(s);
    if (m) {
      const close = matchBracket(s, m[0].length - 1);
      if (close >= 0) { t.rotation = parseFloat(m[1]); s = s.slice(m[0].length, close).trim(); continue; }
    }
    m = /^#skew\(\s*ax:\s*(-?[\d.]+)deg\s*,\s*reflow:\s*false\s*\)\s*\[/.exec(s);
    if (m) {
      const close = matchBracket(s, m[0].length - 1);
      if (close >= 0) { t.shear = -parseFloat(m[1]); s = s.slice(m[0].length, close).trim(); continue; }
    }
    m = /^#scale\(\s*x:\s*(-?[\d.]+)%\s*,\s*y:\s*(-?[\d.]+)%\s*,\s*reflow:\s*false\s*\)\s*\[/.exec(s);
    if (m) {
      const close = matchBracket(s, m[0].length - 1);
      if (close >= 0) {
        t.flipH = parseFloat(m[1]) < 0;
        t.flipV = parseFloat(m[2]) < 0;
        s = s.slice(m[0].length, close).trim();
        continue;
      }
    }
    // Legacy bare form (pre-fix exporter): `rotate(Ndeg, reflow: false, origin: top + left, content)`.
    m = /^(?:#)?rotate\(\s*(-?[\d.]+)deg\s*,\s*reflow:\s*false\s*,\s*origin:\s*top\s*\+\s*left\s*,\s*/.exec(s);
    if (m && s.endsWith(')')) {
      t.rotation = -parseFloat(m[1]);
      s = s.slice(m[0].length, s.length - 1).trim();
      continue;
    }
    break;
  }
  return { ...t, inner: s };
}

function applyTransforms(f, t) {
  if (t.rotation) {
    // The source turns a frame about its top-left corner; the model about its centre.
    f.props.rotation = t.rotation;
    const { dx, dy } = cornerShift(f.w, f.h, t.rotation);
    f.x -= dx; f.y -= dy;
  }
  if (t.shear) f.props.shear = t.shear;
  if (t.flipH) f.props.flipH = true;
  if (t.flipV) f.props.flipV = true;
}

/**
 * Recover a `[...]` content argument carried INSIDE a call's parens — the form
 * #underline / #strike use (`#underline(stroke: …, [text])`). Returns the text
 * inside the brackets, or null when no positional bracket arg is present.
 */
function bracketArg(positionals) {
  for (const p of positionals || []) {
    const s = String(p).trim();
    if (s.startsWith('[')) {
      const br = matchBracket(s, 0);
      if (br >= 0) return s.slice(1, br);
    }
  }
  return null;
}

/* ------------------------------ runs ------------------------------ */

const CASE_FNS = new Set(['upper', 'lower', 'smallcaps', 'title', 'sc-synth']);

/**
 * Parse a markup run region into document runs. `inherited` carries character
 * attributes from enclosing wrappers (e.g. a `#text(...)` scope).
 */
function parseRuns(s, inherited, note, trim = false) {
  // Drop whitespace introduced purely by source formatting at the block ends.
  // Only at the top-level paragraph region; nested wrapper inners (#text,
  // #underline, …) carry verbatim run text whose edge spaces are meaningful.
  if (trim) s = String(s).replace(/^\s+/, '').replace(/\s+$/, '');
  const runs = [];
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const text = buf.includes('\n')
      ? buf.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n')
      : buf;
    const run = { id: uid('run'), text, charStyle: null, attrs: { ...inherited } };
    runs.push(run);
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const nx = s[i + 1];
      if (nx != null) { buf += nx; i += 2; continue; }
      buf += '\\'; i++; continue;
    }
    if (isWs(c)) {
      if (!buf.endsWith(' ')) buf += ' ';
      i++; continue;
    }
    if (c === '#') {
      const call = findCall(s, i);
      if (!call) { buf += c; i++; continue; }
      const br = matchBracket(s, call.end);
      const inner = br >= 0 ? s.slice(call.end + 1, br) : null;
      const next = br >= 0 ? br + 1 : call.end;
      switch (call.name) {
        case 'linebreak':
          buf = buf.replace(/[ \t]+$/, '') + '\n';
          i = s[call.end] === ';' ? call.end + 1 : call.end;
          continue;
        case 'hide':
          // `#hide[x]` is the exporter holding a blank line open; it is not text.
          if (inner === 'x') { i = next; continue; }
          break;
        case 'text': {
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, ...textAttrsFromArgs(call.args) }, note));
          i = next; continue;
        }
        case 'upper': case 'lower': case 'smallcaps': case 'title': case 'sc-synth': {
          flush();
          // `sc-synth` is the exporter's helper for small caps in fonts without true small-cap glyphs.
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, case: call.name === 'sc-synth' ? 'smallcaps' : call.name }, note));
          i = next; continue;
        }
        case 'super': case 'sub': {
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, position: call.name }, note));
          i = next; continue;
        }
        case 'overline': {
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, overline: true }, note));
          i = next; continue;
        }
        case 'underline': {
          const a = parseArgList(call.args);
          const attrs = { underline: true };
          if (a.keys.stroke != null) {
            const p = parsePaint(a.keys.stroke);
            if (p.color) attrs.underlineColor = p.color;
            if (p.weight != null) attrs.underlineWeight = p.weight;
          }
          if (a.keys.offset != null) { const v = asLen(a.keys.offset); if (v != null) attrs.underlineOffset = v; }
          flush();
          const content = inner ?? bracketArg(a.positional);
          if (content != null) runs.push(...parseRuns(content, { ...inherited, ...attrs }, note));
          i = next; continue;
        }
        case 'strike': {
          const a = parseArgList(call.args);
          const attrs = { strike: true };
          if (a.keys.stroke != null) {
            const p = parsePaint(a.keys.stroke);
            if (p.color) attrs.strikeColor = p.color;
          }
          flush();
          const content = inner ?? bracketArg(a.positional);
          if (content != null) runs.push(...parseRuns(content, { ...inherited, ...attrs }, note));
          i = next; continue;
        }
        case 'highlight': {
          const a = parseArgList(call.args);
          const attrs = {};
          if (a.keys.fill != null) { const c = solid(asColor(a.keys.fill)); if (c) attrs.highlight = c; }
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, ...attrs }, note));
          i = next; continue;
        }
        case 'skew': {
          const a = parseArgList(call.args);
          const attrs = {};
          if (a.keys.ax != null) {
            const m = /^(-?[\d.]+)deg$/.exec(a.keys.ax.trim());
            if (m) attrs.skew = -parseFloat(m[1]);
          }
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, ...attrs }, note));
          i = next; continue;
        }
        case 'scale': {
          const a = parseArgList(call.args);
          const attrs = {};
          if (a.keys.x != null) { const m = /^(-?[\d.]+)%$/.exec(a.keys.x.trim()); if (m) attrs.hScale = parseFloat(m[1]); }
          if (a.keys.y != null) { const m = /^(-?[\d.]+)%$/.exec(a.keys.y.trim()); if (m) attrs.vScale = parseFloat(m[1]); }
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, ...attrs }, note));
          i = next; continue;
        }
        case 'link': {
          const a = parseArgList(call.args);
          let link = null;
          const p = a.positional[0];
          if (p) {
            if (p.startsWith('"')) link = asString(p);
            else if (p.startsWith('<') && p.endsWith('>')) link = { label: p.slice(1, -1) };
            else link = p;
          }
          flush();
          if (inner != null) runs.push(...parseRuns(inner, { ...inherited, ...(link ? { link } : {}) }, note));
          i = next; continue;
        }
        case 'box': {
          flush();
          if (inner != null) runs.push(...parseRuns(inner, inherited, note));
          i = next; continue;
        }
        default: {
          note('drop', i, `Inline "#${call.name}" not recognised; its content is kept as plain text`);
          flush();
          if (inner != null) runs.push(...parseRuns(inner, inherited, note));
          i = next; continue;
        }
      }
    }
    buf += c; i++;
  }
  flush();
  return runs;
}

/* ------------------------------ paragraphs ------------------------------ */

/** Apply one `#set` rule to a paragraph-attribute accumulator. */
function applySetRule(attrs, r) {
  const a = parseArgList(r.args);
  if (r.target === 'par') {
    if (a.keys.justify != null) attrs.align = a.keys.justify === 'true' ? 'justify' : (attrs.align || 'left');
    if (a.keys.leading != null) {
      const m = /^(-?[\d.]+)em$/.exec(a.keys.leading.trim());
      if (m) { attrs.leading = parseFloat(m[1]); attrs.leadingMode = 'em'; }
      else { const v = asLen(a.keys.leading); if (v != null) { attrs.leading = v; attrs.leadingMode = 'pt'; } }
    }
    if (a.keys['first-line-indent'] != null) {
      // a length, or `(amount: …, all: …)`
      const raw = a.keys['first-line-indent'];
      const v = asLen(/amount:\s*([^,)]+)/.exec(raw)?.[1] ?? raw);
      if (v != null) attrs.firstIndent = v;
    }
  } else if (r.target === 'text') {
    if (a.keys.hyphenate != null) attrs.hyphenate = a.keys.hyphenate !== 'false';
    const char = textAttrsFromArgs(r.args);
    delete char.hyphenate;
    if (Object.keys(char).length) attrs.charAttrs = { ...(attrs.charAttrs || {}), ...char };
  } else if (r.target === 'align') {
    const v = r.value || a.positional[0];
    if (v && ['left', 'center', 'right', 'justify'].includes(v)) attrs.align = v;
  }
}

/** Index of the next newline at or after i, or s.length. */
function endOfLine(s, i) {
  const nl = s.indexOf('\n', i);
  return nl < 0 ? s.length : nl;
}

/** The exporter's note to Typst to leave a heading's size alone: it repeats the style, and is not an edit. */
const HEADING_SHOW = /#?show heading: set text\([^\n]*\)/g;

/** Collect `#set` rules inside a `#let ps-…(body) = { … }` function body. */
function collectSets(inner) {
  inner = inner.replace(HEADING_SHOW, '');
  const attrs = {};
  let i = 0;
  while (i < inner.length) {
    i = skipWs(inner, i);
    if (i >= inner.length) break;
    if (inner[i] === '#') {
      const call = findCall(inner, i);
      if (call && call.name === 'set') {
        const r = readSet(inner, call.end);
        if (r) { applySetRule(attrs, r); i = r.end; continue; }
        i = call.end; continue;
      }
      i = call ? call.end : i + 1;
      continue;
    }
    // Code-mode `set` statement — function bodies emit rules without `#`.
    if (/^set(?![A-Za-z0-9_-])/.test(inner.slice(i))) {
      const r = readSet(inner, i + 3);
      if (r) { applySetRule(attrs, r); i = r.end; continue; }
    }
    i++;
  }
  return attrs;
}

const paraSig = p => JSON.stringify({
  align: p.align, leading: p.leading, leadingMode: p.leadingMode,
  firstIndent: p.firstIndent, hyphenate: p.hyphenate,
});

/** Find a paragraph style whose resolved attrs match, or create one. */
function paraStyleFor(p, data) {
  const sig = paraSig(p);
  for (const st of data.paraStyles) {
    const r = { ...defaultPara(), ...st.attrs };
    if (paraSig(r) === sig) return st.id;
  }
  const id = uid('ps');
  data.paraStyles.push({
    id, name: `Imported Paragraph ${data.paraStyles.length}`, basedOn: null,
    attrs: { align: p.align, leading: p.leading, leadingMode: p.leadingMode, firstIndent: p.firstIndent, hyphenate: p.hyphenate },
    nextStyle: null,
  });
  return id;
}

/** Parse one paragraph block's inner markup (set rules + body) into a block. */
function parseBlockItem(inner, data, note) {
  // Exporter marker: `// style: <name>` on the first line links the paragraph to its style.
  inner = inner.replace(HEADING_SHOW, '');
  let styleName = null;
  const mm = /^\s*\/\/ style: ([^\n]*)\n/.exec(inner);
  if (mm) { styleName = mm[1].trim(); inner = inner.slice(mm[0].length); }
  const rules = {};
  let fnStyle = null;
  let i = 0, body = '', bullet = null, level = 0, label = null;
  while (i < inner.length) {
    i = skipWs(inner, i);
    if (i >= inner.length) break;
    const c = inner[i];
    if (c === '#') {
      const call = findCall(inner, i);
      if (!call) { body = inner.slice(i); break; }
      if (call.name === 'set') {
        const r = readSet(inner, call.end);
        if (r) { applySetRule(rules, r); i = r.end; continue; }
        i = call.end; continue;
      }
      if (/^ps-/.test(call.name) && inner[call.end] === '[') {
        // Style call: the paragraph's body is the bracket content. Splice it in and keep parsing.
        const br = matchBracket(inner, call.end);
        if (br >= 0) {
          fnStyle = styleFromFn(data, call.name);
          inner = inner.slice(0, i) + inner.slice(call.end + 1, br) + inner.slice(br + 1);
          continue;
        }
      }
      if (call.name === 'heading') {
        const a = parseArgList(call.args);
        level = a.keys.level != null ? parseInt(a.keys.level, 10) || 0 : 0;
        const br = matchBracket(inner, call.end);
        body = br >= 0 ? inner.slice(call.end + 1, br) : '';
        if (br >= 0) {
          const lm = /^\s*<([A-Za-z0-9_:-]+)>/.exec(inner.slice(br + 1));
          if (lm) label = lm[1];
        }
        break;
      }
      if (call.name === 'list') {
        const a = parseArgList(call.args);
        let marker = '•';
        if (a.keys.marker != null) {
          const mb = matchBracket(a.keys.marker, 0);
          if (mb >= 0) marker = unescMarkup(a.keys.marker.slice(1, mb));
        }
        bullet = { kind: 'bullet', marker };
        const br = matchBracket(inner, call.end);
        body = br >= 0 ? inner.slice(call.end + 1, br) : '';
        break;
      }
      if (call.name === 'enum') {
        const a = parseArgList(call.args);
        bullet = { kind: 'number', numbering: (a.keys.numbering != null ? asString(a.keys.numbering) : null) || '1.' };
        const start = parseInt(a.keys.start, 10);
        if (start > 1) bullet.start = start;
        const br = matchBracket(inner, call.end);
        body = br >= 0 ? inner.slice(call.end + 1, br) : '';
        break;
      }
      if (call.name === 'terms') {
        bullet = { kind: 'term' };
        const br = matchBracket(inner, call.end);
        body = br >= 0 ? inner.slice(call.end + 1, br) : '';
        break;
      }
      body = inner.slice(i);
      break;
    }
    body = inner.slice(i);
    break;
  }
  // Trailing cross-reference label on plain bodies.
  if (!level && !bullet) {
    const lm = /\s*<([A-Za-z0-9_:-]+)>\s*$/.exec(body);
    if (lm) { label = lm[1]; body = body.slice(0, lm.index); }
  }
  // A paragraph that calls its style only repeats rules that differ; anything absent comes from the style.
  const named = (styleName && data.paraStyles.find(st => String(st.name).toLowerCase() === styleName.toLowerCase())) || fnStyle;
  const sp0 = named ? resolvePara(data, named.id) : null;
  const p = {
    align: rules.align || (sp0 ? sp0.align : 'left'),
    leading: rules.leading ?? (sp0 ? sp0.leading : 0.65),
    leadingMode: rules.leadingMode || (sp0 ? sp0.leadingMode : 'em'),
    firstIndent: rules.firstIndent ?? (sp0 ? sp0.firstIndent : 0),
    hyphenate: rules.hyphenate !== undefined ? rules.hyphenate !== false : (sp0 ? sp0.hyphenate !== false : true),
  };
  const paraStyle = named ? named.id : paraStyleFor(p, data);
  const ov = {};
  const runs = parseRuns(body, {}, note, true);
  if (named) {
    // Keep only what genuinely differs from the style, so the paragraph keeps following it.
    const sp = resolvePara(data, named.id);
    for (const k of ['align', 'leading', 'leadingMode', 'firstIndent', 'hyphenate']) if (p[k] !== sp[k]) ov[k] = p[k];
    const base = { ...defaultChar(), ...sp.charAttrs };
    for (const run of runs) {
      if (!run.attrs || run.charStyle) continue;
      for (const k of Object.keys(run.attrs)) if (JSON.stringify(run.attrs[k]) === JSON.stringify(base[k])) delete run.attrs[k];
    }
  }
  if (rules.charAttrs && Object.keys(rules.charAttrs).length) ov.charAttrs = rules.charAttrs;
  if (level && !(named && resolvePara(data, named.id).outlineLevel === level)) ov.outlineLevel = level;
  if (bullet) ov.bullet = bullet;
  return { id: uid('blk'), paraStyle, paraOverrides: ov, runs, label, footnoteRefs: [] };
}

/** The style a style-function name (`ps-heading-1-04f5`) was generated from. */
function styleFromFn(data, fn) {
  return data.paraStyles.find(st => fnName('ps', st.name, st.id) === fn) || null;
}

/**
 * A `#let ps-…(body) = { … }` definition edited in the source updates the style it was
 * generated from. Type settings are stored only where they differ from the parent style,
 * so inheritance (a style based on another) keeps working.
 */
function updateStyleFromDefinition(data, style, attrs, p) {
  const parent = style.basedOn ? resolvePara(data, style.basedOn) : { ...defaultPara(), charAttrs: {} };
  style.attrs ||= {};
  for (const k of ['align', 'leading', 'leadingMode', 'firstIndent', 'hyphenate']) {
    if (!sameValue(style.attrs[k] ?? parent[k], p[k])) style.attrs[k] = p[k];
  }
  const parsed = { ...defaultChar(), ...(attrs.charAttrs || {}) };
  const base = { ...defaultChar(), ...parent.charAttrs };
  const cur = style.attrs.charAttrs || {};
  const next = { ...cur };
  for (const k of CHAR_KEYS) {
    if (k in cur || !sameValue(parsed[k], base[k])) {
      if (sameValue(parsed[k], base[k]) && !(k in cur)) continue;
      if (!(k in cur) || !sameValue(cur[k], parsed[k])) next[k] = parsed[k];
    }
  }
  style.attrs.charAttrs = next;
}

/** Resolve a paragraph style through basedOn, key-by-key for type settings. */
function resolvePara(data, id, seen = new Set()) {
  const st = data.paraStyles.find(x => x.id === id);
  const empty = { ...defaultPara(), charAttrs: {} };
  if (!st || seen.has(id)) return empty;
  seen.add(id);
  const base = st.basedOn ? resolvePara(data, st.basedOn, seen) : empty;
  return { ...base, ...st.attrs, charAttrs: { ...base.charAttrs, ...(st.attrs?.charAttrs || {}) } };
}

/** `#block(...)` arguments -> per-block paragraph overrides. */
function blockOverridesFromArgs(blockArgs) {
  const ov = {};
  const k = blockArgs.keys;
  if (k.inset != null) {
    const v = k.inset.trim();
    if (v.startsWith('(')) {
      const a = parseArgList(splitTopLevel(v, 1, v.length - 1));
      if (a.keys.left != null) { const n = asLen(a.keys.left); if (n != null) ov.leftIndent = n; }
      if (a.keys.right != null) { const n = asLen(a.keys.right); if (n != null) ov.rightIndent = n; }
    }
  }
  if (k.above != null) { const n = asLen(k.above); if (n != null) ov.spaceBefore = n; }
  if (k.below != null) { const n = asLen(k.below); if (n != null) ov.spaceAfter = n; }
  if (k.fill != null) {
    const c = solid(asColor(k.fill));
    if (c) {
      const shading = { color: c, inset: 0, radius: 0 };
      if (k.radius != null) { const n = asLen(k.radius); if (n != null) shading.radius = n; }
      ov.shading = shading;
      // shading inset is a scalar `inset:` that loses to a tuple above
      if (k.inset != null && !k.inset.trim().startsWith('(')) {
        const n = asLen(k.inset);
        if (n != null) shading.inset = n;
      }
    }
  }
  if (k.breakable === 'false') ov.keepLinesTogether = true;
  if (k.stroke != null) {
    const v = k.stroke.trim();
    if (v.startsWith('(')) {
      const a = parseArgList(splitTopLevel(v, 1, v.length - 1));
      for (const side of ['top', 'bottom']) {
        if (a.keys[side] != null) {
          const p = parsePaint(a.keys[side]);
          if (p.color) ov[side === 'top' ? 'ruleAbove' : 'ruleBelow'] = { weight: p.weight ?? 0.5, color: p.color };
        }
      }
    }
  }
  return ov;
}

/** Parse the block list inside a text frame's box. */
function parseBlocks(content, data, note) {
  const blocks = [];
  let i = 0;
  while (i < content.length) {
    i = skipWs(content, i);
    if (i >= content.length) break;
    // `#[...]` — the exporter's plain paragraph wrapper.
    if (content[i] === '#' && content[i + 1] === '[') {
      const br = matchBracket(content, i + 1);
      if (br < 0) { note('error', i, 'Unbalanced "[" in paragraph block'); i++; continue; }
      blocks.push(parseBlockItem(content.slice(i + 2, br), data, note));
      i = br + 1; continue;
    }
    if (content[i] === '#') {
      const call = findCall(content, i);
      if (!call) { note('error', i, 'Unrecognised construct in text frame'); i++; continue; }
      if (call.name === 'block') {
        const a = parseArgList(call.args);
        const br = matchBracket(content, call.end);
        if (br < 0 && content[call.end] !== '[') { note('drop', i, '"#block" with its content inside the parentheses can\'t be edited on the canvas'); i = call.end; continue; }
        if (br < 0) { note('error', i, 'Unbalanced "[" in block paragraph'); i = call.end; continue; }
        const blk = parseBlockItem(content.slice(call.end + 1, br), data, note);
        blk.paraOverrides = { ...blk.paraOverrides, ...blockOverridesFromArgs(a) };
        // Spacing from `#block(above/below)` repeats the style's own value; only real differences stay overrides.
        const sp = resolvePara(data, blk.paraStyle);
        for (const k of ['spaceBefore', 'spaceAfter', 'leftIndent', 'rightIndent']) if (k in blk.paraOverrides && blk.paraOverrides[k] === (sp[k] ?? 0)) delete blk.paraOverrides[k];
        blocks.push(blk);
        i = br + 1; continue;
      }
      // Stray run-level construct at paragraph level: keep as a default block.
      note('drop', i, `"#${call.name}" outside a paragraph wrapper; treated as text`);
      const br = matchBracket(content, call.end);
      const txt = br >= 0 ? content.slice(i, br + 1) : content.slice(i);
      blocks.push({
        id: uid('blk'), paraStyle: paraStyleFor({ align: 'left', leading: 0.65, leadingMode: 'em', firstIndent: 0, hyphenate: true }, data),
        paraOverrides: {}, runs: parseRuns(txt, {}, note, true), label: null, footnoteRefs: [],
      });
      i = br >= 0 ? br + 1 : call.end; continue;
    }
    // Plain text paragraph: runs until a blank line or the next wrapper.
    let end = content.length;
    const blank = /\n\s*\n/.exec(content.slice(i));
    if (blank) end = i + blank.index;
    const nxt = content.indexOf('#', i + 1);
    if (nxt >= 0 && nxt < end) end = nxt;
    const txt = content.slice(i, end);
    if (txt.trim()) {
      blocks.push({
        id: uid('blk'), paraStyle: paraStyleFor({ align: 'left', leading: 0.65, leadingMode: 'em', firstIndent: 0, hyphenate: true }, data),
        paraOverrides: {}, runs: parseRuns(txt, {}, note, true), label: null, footnoteRefs: [],
      });
    }
    i = end;
  }
  return blocks;
}

/* ------------------------------ frames ------------------------------ */

function baseFrame(type, x, y, w, h, layer) {
  return {
    id: uid('frm'), type, layer, x, y,
    w: isFinite(w) ? w : 0, h: isFinite(h) ? h : 0,
    props: { ...defaultFrameProps() },
  };
}

function paintProps(props, paintArgs) {
  const a = parseArgList(paintArgs);
  if (a.keys.fill != null) {
    const c = asColor(a.keys.fill);
    if (c && c.stops) { props.gradient = c; props.fill = NONE; }   // gradient.linear/radial/conic(...)
    else if (c) { props.fill = c; delete props.gradient; }
  }
  if (a.keys.stroke != null) {
    if (a.keys.stroke.trim() === 'none') props.stroke = null;
    else {
      const p = parsePaint(a.keys.stroke);
      if (p.color) props.stroke = p.color;
      if (p.weight != null) props.strokeWeight = p.weight;
      if (p.dash) props.dash = p.dash;
      if (p.cap) props.strokeCap = p.cap;
      if (p.join) props.strokeJoin = p.join;
    }
  }
  if (a.keys.radius != null) {
    const r = a.keys.radius.trim();
    if (r.startsWith('(')) {
      const ra = parseArgList(splitTopLevel(r, 1, r.length - 1));
      props.corners = {
        tl: ra.keys['top-left'] != null ? asLen(ra.keys['top-left']) ?? 0 : 0,
        tr: ra.keys['top-right'] != null ? asLen(ra.keys['top-right']) ?? 0 : 0,
        br: ra.keys['bottom-right'] != null ? asLen(ra.keys['bottom-right']) ?? 0 : 0,
        bl: ra.keys['bottom-left'] != null ? asLen(ra.keys['bottom-left']) ?? 0 : 0,
      };
    } else {
      const n = asLen(r);
      if (n != null) props.cornerRadius = n;
    }
  }
}

function unpackJson(s) {
  try { return JSON.parse(decodeURIComponent(escape(atob(s)))); } catch (_) { return null; }
}

/** Dispatch one frame construct (rect/ellipse/polygon/curve/line/image/box/…). */
function dispatchInner(s, pos, t, ctx) {
  const { data, layer, note } = ctx;
  const head = s.slice(0, 12);
  // A clipping group: a box that cuts its content off, holding the frames placed inside it.
  if (head.startsWith('#box(')) {
    const call = findCall(s, 0);
    const a = call && parseArgList(call.args);
    if (a && a.keys.width != null && a.keys.height != null && s[call.end] === '[' && /^\[\s*\/\/ pk: group\b/.test(s.slice(call.end))) {
      const end = matchBracket(s, call.end);
      if (end > 0) {
        const f = baseFrame('group', pos.x, pos.y, asLen(a.keys.width) ?? 0, asLen(a.keys.height) ?? 0, layer);
        const inside = { frames: [] };
        parsePageBody(s.slice(call.end + 1, end), inside, ctx);
        if (a.keys.clip === 'true') f.clip = true;
        f.children = inside.frames;
        applyTransforms(f, t);
        return f;
      }
    }
  }
  if (head.startsWith('#rect(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const a = parseArgList(call.args);
    const f = baseFrame('rect', pos.x, pos.y, a.keys.width != null ? asLen(a.keys.width) : 0, a.keys.height != null ? asLen(a.keys.height) : 0, layer);
    paintProps(f.props, call.args);
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#ellipse(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const a = parseArgList(call.args);
    const f = baseFrame('ellipse', pos.x, pos.y, a.keys.width != null ? asLen(a.keys.width) : 0, a.keys.height != null ? asLen(a.keys.height) : 0, layer);
    paintProps(f.props, call.args);
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#polygon(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const points = [], paintArgs = [];
    for (const arg of call.args) {
      if (arg.startsWith('(')) {
        const xy = splitTopLevel(arg, 1, arg.length - 1).map(v => asLen(v));
        if (xy.length === 2 && xy.every(v => v != null)) points.push({ x: xy[0], y: xy[1] });
      } else paintArgs.push(arg);
    }
    if (!points.length) { note('drop', 0, '#polygon with no parseable points'); return null; }
    const minX = Math.min(...points.map(p => p.x)), minY = Math.min(...points.map(p => p.y));
    const w = Math.max(...points.map(p => p.x)) - minX, h = Math.max(...points.map(p => p.y)) - minY;
    const f = baseFrame('polygon', pos.x, pos.y, w, h, layer);
    f.points = points.map(p => ({ x: p.x, y: p.y }));
    paintProps(f.props, paintArgs);
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#curve(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const cmds = [], pts = [], paintArgs = [];
    for (const arg of call.args) {
      const m = /^curve\.(move|line|cubic|close)\(([\s\S]*)\)$/.exec(arg.trim());
      if (!m) { paintArgs.push(arg); continue; }
      if (m[1] === 'close') { cmds.push({ op: 'Z' }); continue; }
      const tuples = splitTopLevel(m[2], 0, m[2].length).map(tp => {
        const tm = /^\(([\s\S]*)\)$/.exec(tp.trim());
        if (!tm) return null;
        const xy = splitTopLevel(tm[1], 0, tm[1].length).map(v => asLen(v));
        return xy.length >= 2 && xy.every(v => v != null) ? { x: xy[0], y: xy[1] } : null;
      }).filter(Boolean);
      if (m[1] === 'move' || m[1] === 'line') {
        if (tuples.length) {
          cmds.push({ op: m[1] === 'move' ? 'M' : 'L', x: tuples[0].x, y: tuples[0].y });
          pts.push(tuples[0]);
        }
      } else if (m[1] === 'cubic' && tuples.length >= 3) {
        cmds.push({ op: 'C', x1: tuples[0].x, y1: tuples[0].y, x2: tuples[1].x, y2: tuples[1].y, x: tuples[2].x, y: tuples[2].y });
        pts.push(...tuples);
      }
    }
    if (!cmds.length) return null;
    const minX = pts.length ? Math.min(...pts.map(p => p.x)) : 0;
    const minY = pts.length ? Math.min(...pts.map(p => p.y)) : 0;
    const w = pts.length ? Math.max(...pts.map(p => p.x)) - minX : 0;
    const h = pts.length ? Math.max(...pts.map(p => p.y)) - minY : 0;
    const f = baseFrame('path', pos.x, pos.y, w, h, layer);
    f.path = { cmds, closed: cmds.some(c => c.op === 'Z') };
    paintProps(f.props, paintArgs);
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#line(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const a = parseArgList(call.args);
    const pt = v => {
      const tm = /^\(([\s\S]*)\)$/.exec(String(v ?? '').trim());
      if (!tm) return null;
      const xy = splitTopLevel(tm[1], 0, tm[1].length).map(x => asLen(x));
      return xy.length === 2 && xy.every(n => n != null) ? { x: xy[0], y: xy[1] } : null;
    };
    const p1 = pt(a.keys.start), p2 = pt(a.keys.end);
    if (!p1 || !p2) { note('drop', 0, '#line with unparseable endpoints'); return null; }
    const f = baseFrame('line', pos.x, pos.y, Math.max(p1.x, p2.x) - Math.min(p1.x, p2.x), Math.max(p1.y, p2.y) - Math.min(p1.y, p2.y), layer);
    f.line = { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    const p = parsePaint(a.keys.stroke ?? '');
    if (p.color) f.props.stroke = p.color;
    if (p.weight != null) f.props.strokeWeight = p.weight;
    if (p.dash) f.props.dash = p.dash;
    if (p.cap) f.props.strokeCap = p.cap;
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#image(')) {
    const call = findCall(s, 0);
    if (!call) return null;
    const a = parseArgList(call.args);
    const path = a.positional[0] != null ? asString(a.positional[0]) : null;
    let assetId = null;
    if (path) {
      const m = /^\/assets\/([A-Za-z0-9_-]+)\.[A-Za-z0-9]+$/.exec(path);
      if (m && data.assets && data.assets[m[1]]) assetId = m[1];
      else if (m) note('warn', 0, `Image asset "${m[1]}" is not in the document; a placeholder is shown`);
    }
    const f = baseFrame('image', pos.x, pos.y, a.keys.width != null ? asLen(a.keys.width) : 0, a.keys.height != null ? asLen(a.keys.height) : 0, layer);
    f.image = {
      ...defaultImageProps(),
      fit: a.keys.fit != null ? (asString(a.keys.fit) || 'contain') : 'contain',
      alt: a.keys.alt != null ? (asString(a.keys.alt) || '') : '',
    };
    if (assetId) f.assetId = assetId;
    applyTransforms(f, t);
    return f;
  }
  if (head.startsWith('#box(') || s.startsWith('#table(')) {
    let boxW = null, boxArgs = null, content = s;
    if (head.startsWith('#box(')) {
      const call = findCall(s, 0);
      if (!call) return null;
      boxArgs = parseArgList(call.args);
      const br = matchBracket(s, call.end);
      if (br < 0) { note('error', 0, 'Unbalanced "[" after #box'); return null; }
      content = s.slice(call.end + 1, br);
      boxW = boxArgs.keys.width != null ? asLen(boxArgs.keys.width) : null;
    }
    const trimmed = content.trim();
    // Table?
    if (trimmed.startsWith('#table(')) {
      const f = frameTable(trimmed, pos, boxW, layer, t, ctx);
      if (f) return f;
    }
    // Equation?
    if (isMath(trimmed)) {
      return frameMath(trimmed, pos, boxW, layer, t, ctx);
    }
    // Text frame.
    let inner = trimmed, valign = 'top';
    if (inner.startsWith('#align(')) {
      const call = findCall(inner, 0);
      const a = parseArgList(call.args);
      const v = a.positional[0]?.trim();
      valign = v === 'horizon' ? 'center' : v === 'bottom' ? 'bottom' : 'top';
      const br = matchBracket(inner, call.end);
      if (br >= 0) inner = inner.slice(call.end + 1, br);
    }
    const blocks = parseBlocks(inner, data, note);
    if (!blocks.length) { note('drop', 0, 'Text frame with no parsable paragraphs'); return null; }
    const inset = parseInset(boxArgs?.keys.inset);
    const f = baseFrame('text', pos.x, pos.y, boxArgs?.keys.width != null ? asLen(boxArgs.keys.width) : 0, boxArgs?.keys.height != null ? asLen(boxArgs.keys.height) : 0, layer);
    f.text = {
      ...defaultTextFrameProps(),
      inset,
      verticalAlign: valign,
      clipToFrame: boxArgs?.keys.clip != null ? boxArgs.keys.clip !== 'false' : true,
    };
    const sid = uid('story');
    f.storyId = sid;
    ctx.data.stories[sid] = { id: sid, blocks, frameChain: [f.id] };
    applyTransforms(f, t);
    return f;
  }
  note('drop', 0, `Frame construct "${head.trim()}…" not recognised`);
  return null;
}

function parseInset(v) {
  if (v == null) return { top: 0, right: 0, bottom: 0, left: 0 };
  const s = String(v).trim();
  if (s.startsWith('(')) {
    const a = parseArgList(splitTopLevel(s, 1, s.length - 1));
    const x = a.keys.x != null ? asLen(a.keys.x) ?? 0 : 0;
    const y = a.keys.y != null ? asLen(a.keys.y) ?? 0 : 0;
    return { top: y, bottom: y, left: x, right: x };
  }
  const n = asLen(s) ?? 0;
  return { top: n, right: n, bottom: n, left: n };
}

function isMath(s) {
  if (s.startsWith('$')) return true;
  if (s.startsWith('#text(')) {
    const call = findCall(s, 0);
    if (!call) return false;
    const br = matchBracket(s, call.end);
    return br >= 0 && s.slice(call.end + 1, br).trim().startsWith('$');
  }
  return false;
}

function frameMath(s, pos, boxW, layer, t, ctx) {
  let inner = s.trim();
  if (inner.startsWith('#text(')) {
    const call = findCall(inner, 0);
    const br = matchBracket(inner, call.end);
    if (br >= 0) inner = inner.slice(call.end + 1, br).trim();
  }
  let source = inner, display = false;
  if (inner.startsWith('$ ') && inner.endsWith(' $')) { display = true; source = inner.slice(2, inner.length - 2); }
  else if (inner.startsWith('$') && inner.endsWith('$')) { source = inner.slice(1, inner.length - 1); }
  const f = baseFrame('math', pos.x, pos.y, boxW ?? 0, 18, layer);
  f.math = { source, display };
  applyTransforms(f, t);
  return f;
}

function frameTable(s, pos, boxW, layer, t, ctx) {
  const call = findCall(s, 0);
  if (!call || call.name !== 'table') return null;
  const a = parseArgList(call.args);
  const table = { ...defaultTable() };
  let cols = [];
  if (a.keys.columns != null) {
    const v = a.keys.columns.trim();
    cols = v.startsWith('(') ? splitTopLevel(v, 1, v.length - 1) : splitTopLevel(v, 0, v.length);
    table.cols = cols.length || 3;
    const allPct = cols.every(c => c.trim().endsWith('%'));
    if (!allPct && cols.length) {
      const ws = cols.map(c => asLen(c.trim()));
      if (ws.every(n => n != null)) table.colWidths = ws;
    }
  }
  if (a.keys.stroke != null) {
    if (a.keys.stroke.trim() === 'none') table.stroke = { weight: 0.5, color: NONE };
    else {
      const p = parsePaint(a.keys.stroke);
      table.stroke = { weight: p.weight ?? 0.5, color: p.color || { space: 'cmyk', c: 0, m: 0, y: 0, k: 100 } };
    }
  }
  if (a.keys.inset != null) { const n = asLen(a.keys.inset); if (n != null) table.insets = n; }

  let r = 0, c = 0, headerRows = 0, footerRows = 0, bodyRows = 0;
  const cells = {};
  const putCell = (expr) => {
    let text = '', attrs = {};
    if (/^table\.cell\(/.test(expr)) {
      const open = expr.indexOf('(');
      const close = matchParen(expr, open);
      if (close >= 0) {
        const inner = splitTopLevel(expr, open + 1, close);
        const ca = parseArgList(inner);
        if (ca.keys.colspan != null) attrs.colspan = parseInt(ca.keys.colspan, 10) || 1;
        if (ca.keys.rowspan != null) attrs.rowspan = parseInt(ca.keys.rowspan, 10) || 1;
        if (ca.keys.fill != null) { const col = solid(asColor(ca.keys.fill)); if (col) attrs.fill = col; }
        if (ca.keys.align != null) attrs.align = ca.keys.align.trim();
        const last = inner[inner.length - 1];
        if (last && last.startsWith('[')) {
          const mb = matchBracket(last, 0);
          if (mb >= 0) text = unescMarkup(last.slice(1, mb));
        }
      }
    } else if (expr.startsWith('[')) {
      const mb = matchBracket(expr, 0);
      if (mb >= 0) text = unescMarkup(expr.slice(1, mb));
    }
    cells[`${r},${c}`] = { text, ...attrs };
    c += Math.max(1, attrs.colspan || 1);
    if (c >= table.cols) { c = 0; r++; }
  };
  // Named arguments (columns:, stroke:, repeat: …) configure the table; they are not cells.
  const isNamedArg = (e) => /^[A-Za-z_][\w-]*\s*:/.test(e.trim());
  // Finish a partially filled row so the next group starts on a fresh row.
  const endRow = () => { if (c > 0) { c = 0; r++; } };
  for (const item of call.args) {
    const it = item.trim();
    if (!it || isNamedArg(it)) continue;
    const group = /^table\.(header|footer)\(/.exec(it);
    if (group) {
      const open = it.indexOf('(');
      const close = matchParen(it, open);
      if (close < 0) continue;
      endRow();
      const before = r;
      for (const cell of splitTopLevel(it, open + 1, close)) if (!isNamedArg(cell)) putCell(cell);
      endRow();
      const rows = Math.max(1, r - before);
      if (group[1] === 'header') headerRows = rows; else footerRows = rows;
      continue;
    }
    putCell(it);
  }
  endRow();
  bodyRows = Math.max(0, r - headerRows - footerRows);
  table.headerRows = headerRows;
  table.footerRows = footerRows;
  table.rows = headerRows + bodyRows + footerRows;
  table.cells = cells;
  const f = baseFrame('table', pos.x, pos.y, boxW ?? 0, table.rows * (table.insets * 2 + 14), layer);
  f.table = table;
  applyTransforms(f, t);
  return f;
}

/* ------------------------------ page body ------------------------------ */

/** `// pk: blend=multiply opacity=60 master=<id> h=<hash> override=<id>` — what Typst source cannot say. */
const PK_MARKER = /^\/\/ pk:([^\n]*)/;
const BLEND_MODES = new Set(['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']);
const normSnippet = (t) => t;   // codeHash already collapses whitespace

function findMasterFrame(masters, id) {
  for (const m of masters || []) { const f = (m.frames || []).find(x => x.id === id); if (f) return f; }
  return null;
}

function parsePageBody(body, page, ctx) {
  const { data, layer, note } = ctx;
  let i = 0;
  let pending = null;     // markers waiting for the next frame
  const push = (f, snippet) => {
    const pk = pending || {};
    pending = null;
    if (pk.blendMode) f.props.blendMode = pk.blendMode;
    if (pk.opacity != null) f.props.opacity = pk.opacity;
    if (pk.bg) BG_RECTS.add(f);
    // A formula's settings: the code holds only what it drew.
    if (pk.gen && f.type === 'path') { const g = unpackJson(pk.gen); if (g?.type) f.gen = g; }
    if (pk.effect && f.type === 'group') { const e = unpackJson(pk.effect); if (e?.arc) f.arc = e.arc; if (e?.glitch) f.glitch = e.glitch; }
    if (pk.polygon && f.type === 'polygon') {
      const [w, h, sides, inset] = pk.polygon;
      f.sides = sides; f.inset = inset;
      // Trust the recorded size only while the vertices still fit it; hand-edited ones may not.
      if (f.points.every(q => q.x >= -0.5 && q.y >= -0.5 && q.x <= w + 0.5 && q.y <= h + 0.5)) { f.w = w; f.h = h; }
    }
    if (pk.override) {                       // this page's own version of a master item
      f.id = pk.override; ctx.seen.add(pk.override);
      page.frames.push(f); return;
    }
    if (pk.master) {
      ctx.seen.add(pk.master);
      const mf = findMasterFrame(data.masters, pk.master);
      if (!mf) { page.frames.push(f); return; }                  // master item is gone: keep the content
      if (pk.hash && pk.hash === codeHash(normSnippet(snippet))) return;   // untouched: the master stays authoritative
      f.id = pk.master;                                          // hand-edited: becomes a per-page override
      page.frames.push(f); return;
    }
    page.frames.push(f);
  };
  while (i < body.length) {
    i = skipWs(body, i);
    if (i >= body.length) break;
    if (body.startsWith('//', i)) {            // line comment: read our markers, ignore the rest
      const eol = body.indexOf('\n', i);
      const line = body.slice(i, eol < 0 ? body.length : eol);
      const m = PK_MARKER.exec(line);
      if (m) {
        pending = pending || {};
        const bm = /blend=([\w-]+)/.exec(m[1])?.[1];
        const op = /opacity=([\d.]+)/.exec(m[1])?.[1];
        const mst = /\bmaster=([\w-]+)/.exec(m[1])?.[1];
        const ovr = /\boverride=([\w-]+)/.exec(m[1])?.[1];
        const h = /\bh=([0-9a-f]+)/.exec(m[1])?.[1];
        if (bm && BLEND_MODES.has(bm)) pending.blendMode = bm;
        if (op != null && isFinite(+op)) pending.opacity = Math.max(0, Math.min(1, +op / 100));
        if (mst) pending.master = mst;
        if (ovr) pending.override = ovr;
        if (h) pending.hash = h;
        if (/\bbg\b/.test(m[1])) pending.bg = true;
        const gen = /\bgen=([A-Za-z0-9+/=]+)/.exec(m[1])?.[1];
        const effect = /\beffect=([A-Za-z0-9+/=]+)/.exec(m[1])?.[1];
        if (gen) pending.gen = gen;
        if (effect) pending.effect = effect;
        const poly = /\bpolygon=([\d.]+),([\d.]+),(\d+),([\d.]+)/.exec(m[1]);
        if (poly) pending.polygon = poly.slice(1).map(Number);
      }
      i = eol < 0 ? body.length : eol + 1;
      continue;
    }
    if (body[i] !== '#') {
      note('drop', i, 'Stray text inside a page block ignored');
      const nxt = body.indexOf('#', i + 1);
      i = nxt >= 0 ? nxt : body.length;
      continue;
    }
    const call = findCall(body, i);
    if (!call) { note('error', i, 'Unrecognised construct in page body'); i++; continue; }
    if (call.name === 'place') {
      const a = parseArgList(call.args);
      const dx = a.keys.dx != null ? asLen(a.keys.dx) ?? 0 : 0;
      const dy = a.keys.dy != null ? asLen(a.keys.dy) ?? 0 : 0;
      const br = matchBracket(body, call.end);
      if (br < 0 && body[call.end] !== '[') { note('drop', i, '"#place" with its content inside the parentheses can\'t be edited on the canvas'); i = call.end; continue; }
      if (br < 0) { note('error', i, 'Unbalanced "[" after #place'); i = call.end; continue; }
      const t = unwrapTransforms(body.slice(call.end + 1, br));
      const f = dispatchInner(t.inner, { x: dx, y: dy }, t, ctx);
      if (f) push(f, body.slice(i, br + 1));
      i = br + 1; continue;
    }
    if (call.name === 'pagebreak') { i = call.end; continue; }
    // Tolerate frame constructs placed without #place (hand edits).
    if (['rect', 'ellipse', 'polygon', 'curve', 'line', 'image', 'box', 'table'].includes(call.name)) {
      let end = call.end;
      const br = matchBracket(body, call.end);
      if (br >= 0) end = br + 1;
      const t = { rotation: 0, shear: 0, flipH: false, flipV: false };
      const f = dispatchInner(body.slice(i, end), { x: 0, y: 0 }, t, ctx);
      if (f) push(f, body.slice(i, end));
      i = end; continue;
    }
    note('drop', i, `"#${call.name}" inside a page block ignored`);
    i = call.end;
  }
  mergePaintedTextFrames(page);
}

const PAINT_KEYS = ['fill', 'fillOpacity', 'stroke', 'strokeWeight', 'strokeAlign', 'dash', 'strokeCap', 'strokeJoin', 'miterLimit', 'cornerRadius', 'corners', 'cornerType'];
const BG_RECTS = new WeakSet();   // rects the exporter marked `// pk: bg`

/**
 * A text frame with a fill or stroke is exported as a background `rect` followed by the text box, which
 * sits inside the frame's own inset. Read back as written that is two frames, so every code edit would
 * split such a frame. A rect marked `// pk: bg` is the background of the text frame that follows it:
 * fold it back in, turning the text box's offset inside the rect into the frame's inset.
 */
function mergePaintedTextFrames(page) {
  const out = [];
  for (let i = 0; i < page.frames.length; i++) {
    const r = page.frames[i], t = page.frames[i + 1];
    if (r && t && BG_RECTS.has(r) && r.type === 'rect' && t.type === 'text'
      && !r.props.rotation && !t.props.rotation && !r.props.shear && !t.props.shear) {
      const left = t.x - r.x, top = t.y - r.y;
      const right = (r.x + r.w) - (t.x + t.w), bottom = (r.y + r.h) - (t.y + t.h);
      const ins = t.text?.inset || { top: 0, right: 0, bottom: 0, left: 0 };
      for (const k of PAINT_KEYS) if (r.props[k] !== undefined) t.props[k] = r.props[k];
      t.x = r.x; t.y = r.y; t.w = r.w; t.h = r.h;
      t.text = { ...(t.text || {}), inset: { top: top + ins.top, right: right + ins.right, bottom: bottom + ins.bottom, left: left + ins.left } };
      out.push(t); i++;
      continue;
    }
    out.push(r);
  }
  page.frames = out;
}

/* ------------------------------ entry ------------------------------ */

/**
 * Parse Typst layout source into document data.
 * @param {string} src
 * @param {object} opts  { preserved?: document data to carry non-dialect fields through }
 * @returns {{ data: object, errors: Array<{line,message}>, warnings: Array<{line,message}> }}
 */
export function parseTypstSource(src, opts = {}) {
  const source = String(src ?? '');
  const preserved = opts.preserved || null;
  const errors = [], warnings = [];
  const data = preserved ? clone(preserved) : Document.blankData();
  if (!data.paraStyles?.length) data.paraStyles = [{ id: uid('ps'), name: '[Basic Paragraph]', basedOn: null, attrs: defaultPara(), nextStyle: null }];
  if (!data.charStyles?.length) data.charStyles = [{ id: uid('cs'), name: '[None]', basedOn: null, attrs: {} }];
  const layer = data.layers?.[0]?.id || uid('layer');
  const masterId = data.masters?.[0]?.id || null;
  // Snapshot preserved stories before clearing; they are only discarded when
  // page containers are parsed (stories are rebuilt wholesale below).
  const storiesBefore = data.stories || {};
  const ctx0 = { usedPageIds: new Set() };
  data.stories = {};
  // Pages are rebuilt wholesale from page containers; snapshot the preserved
  // pages so a flow-mode source with no containers leaves them untouched.
  const pagesBefore = data.pages || [];
  data.pages = [];

  // `lossy`: something in the source is not in the model, so the canvas would not show what Typst would.
  let lossy = false;
  const note = (kind, localIdx, message, lineBase = 0) => {
    if (kind !== 'warn') lossy = true;          // 'error', or 'drop' (a warning about left-out content)
    const item = { line: lineBase + lineOf(source, lineBase ? localIdx : localIdx), message };
    (kind === 'error' ? errors : warnings).push(item);
  };
  // lineBase threading: diagnostics inside sub-strings use the global index of
  // the container start where available.

  let pendingPageMeta = null;
  let masterLinks = false;      // source was exported with master links (`// pk: master-links`)
  let pageContainers = 0;
  let geoms = [];
  const wrapperClose = new Set();   // `]` of a `#place(dx: -margin, dy: -margin)[ … ]` page wrapper (skipped, not stray text)
  let lastMargin = null;            // margins from the most recent page rule, for per-page overrides
  // Orientation: kept from the model being edited; a cold parse infers it from the first page rule.
  const isLandscape = () => (opts.preserved?.setup?.orientation
    ? opts.preserved.setup.orientation === 'landscape'
    : (geoms[0]?.width != null && geoms[0].height != null && geoms[0].width > geoms[0].height));
  const storedDims = (w, h) => (isLandscape() ? { w: h, h: w } : { w, h });

  let i = 0;
  while (i < source.length) {
    i = skipWs(source, i);
    if (i >= source.length) break;
    const c = source[i];
    if (c === ']' && wrapperClose.has(i)) { i++; continue; }
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const line = source.slice(i, end < 0 ? source.length : end);
      const trimmed = line.trim();
      if (/^\/\/ pk: master-links\b/.test(trimmed)) masterLinks = true;
      const pm = /^\/\/\s*──\s*Page\s+(\d+)\s*(?:\(([^)]*)\))?\s*──/.exec(trimmed);
      const pid = /\bpk:page=([\w-]+)/.exec(trimmed)?.[1] || null;
      const pms = /\bmasters=([\w,-]*)/.exec(trimmed)?.[1];
      if (pm || pid) {
        pendingPageMeta = {
          number: pm ? parseInt(pm[1], 10) : null, label: pm?.[2] || '',
          id: pid, masters: pms != null ? pms.split(',').filter(Boolean) : null,
        };
      }
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (c !== '#') {
      note('drop', i, 'Stray text outside page blocks ignored');
      const nxt = source.indexOf('#', i + 1);
      i = nxt >= 0 ? nxt : source.length;
      continue;
    }
    const call = findCall(source, i);
    if (!call) { note('error', i, 'Unrecognised construct'); i++; continue; }
    const lineBase = lineOf(source, i);

    if (call.name === 'set') {
      const r = readSet(source, call.end);
      if (!r) { note('error', i, 'Malformed #set rule'); i = call.end; continue; }
      const a = parseArgList(r.args);
      if (r.target === 'document') {
        if (a.keys.title != null) data.meta.title = asString(a.keys.title) || data.meta.title;
        if (a.keys.author != null) data.meta.author = asString(a.keys.author) || '';
        if (a.keys.keywords != null) {
          const v = a.keys.keywords.trim();
          data.meta.keywords = splitTopLevel(v, v.startsWith('(') ? 1 : 0, v.endsWith(')') ? v.length - 1 : v.length)
            .map(asString).filter(Boolean);
        }
        if (a.keys.description != null) data.meta.description = asString(a.keys.description) || '';
      } else if (r.target === 'text') {
        // Base text scope: font list + language only (size is a fixed default).
        if (a.keys.font != null) {
          const v = a.keys.font.trim();
          const list = splitTopLevel(v, v.startsWith('(') ? 1 : 0, v.endsWith(')') ? v.length - 1 : v.length)
            .map(asString).filter(Boolean);
          if (list.length) data.fontsUsed = list;
        }
        if (a.keys.lang != null) { const l = asString(a.keys.lang); if (l) data.meta.locale = l; }
      } else if (r.target === 'par') {
        // The exporter hard-codes the base par rule; blocks carry their own.
        // Only adopt it when there are no styles to contradict.
      } else if (r.target === 'page') {
        const g = {};
        if (a.keys.width != null) { const n = asLen(a.keys.width); if (n != null) g.width = n; }
        if (a.keys.height != null) { const n = asLen(a.keys.height); if (n != null) g.height = n; }
        if (a.keys.bleed != null) {
          const v = a.keys.bleed.trim();
          const ba = parseArgList(splitTopLevel(v, v.startsWith('(') ? 1 : 0, v.endsWith(')') ? v.length - 1 : v.length));
          g.bleed = {
            top: ba.keys.top != null ? asLen(ba.keys.top) ?? 0 : 0,
            bottom: ba.keys.bottom != null ? asLen(ba.keys.bottom) ?? 0 : 0,
            inside: ba.keys.left != null ? asLen(ba.keys.left) ?? 0 : 0,
            outside: ba.keys.right != null ? asLen(ba.keys.right) ?? 0 : 0,
          };
        }
        if (a.keys.margin != null) {
          const mg = parseMargin(a.keys.margin);
          if (mg) { g.margin = mg; lastMargin = mg; }
        }
        if (a.keys.binding != null) { g.binding = a.keys.binding.trim(); g.facingPages = true; }
        if (a.keys.numbering != null) {
          const v = a.keys.numbering.trim();
          g.pageNumbering = v === 'none' ? 'none' : (asString(v) ?? v);
        }
        geoms.push(g);
      }
      i = r.end; continue;
    }

    if (call.name === 'let') {
      let k = skipWs(source, call.end);
      let fn = '';
      while (k < source.length && /[A-Za-z0-9_-]/.test(source[k])) { fn += source[k]; k++; }
      if (source[k] === '(') {
        const close = matchParen(source, k);
        if (close >= 0) k = close + 1;
      }
      k = skipWs(source, k);
      if (source[k] === '=') k++;
      k = skipWs(source, k);
      if (source[k] === '{') {
        const close = matchBrace(source, k);
        if (close >= 0) {
          const attrs = collectSets(source.slice(k + 1, close));
          const pm = /^ps-(.+)-[0-9a-z]{4}$/.exec(fn);
          const name = pm ? pm[1].replace(/-/g, ' ') : fn;
          const p = {
            align: attrs.align || 'left',
            leading: attrs.leading ?? 0.65,
            leadingMode: attrs.leadingMode || 'em',
            firstIndent: attrs.firstIndent ?? 0,
            hyphenate: attrs.hyphenate !== false,
          };
          const generated = styleFromFn(data, fn);
          if (generated) { updateStyleFromDefinition(data, generated, attrs, p); i = close + 1; continue; }
          if (!data.paraStyles.some(st => paraSig({ ...defaultPara(), ...st.attrs }) === paraSig(p))) {
            data.paraStyles.push({
              id: uid('ps'), name, basedOn: null,
              attrs: { align: p.align, leading: p.leading, leadingMode: p.leadingMode, firstIndent: p.firstIndent, hyphenate: p.hyphenate, ...(attrs.charAttrs ? { charAttrs: attrs.charAttrs } : {}) },
              nextStyle: null,
            });
          }
          i = close + 1; continue;
        }
      } else if (source.slice(k).startsWith('text(')) {
        // Code-mode `text(…)` — no `#` prefix, so parse the call manually.
        const open = source.indexOf('(', k);
        const close = matchParen(source, open);
        if (close >= 0) {
          const cm = /^cs-(.+)-[0-9a-z]{4}$/.exec(fn);
          const name = cm ? cm[1].replace(/-/g, ' ') : fn;
          const attrs = textAttrsFromArgs(splitTopLevel(source, open + 1, close));
          // Dedup against preserved styles (fnName lowercases, so compare
          // case-insensitively); edits in the source update the existing style.
          const ex = data.charStyles.find(st => String(st.name).toLowerCase() === name.toLowerCase());
          if (ex) ex.attrs = attrs;
          else data.charStyles.push({ id: uid('cs'), name, basedOn: null, attrs });
          const tb = matchBracket(source, close + 1);
          i = tb >= 0 ? tb + 1 : close + 1; continue;
        }
      }
      // Not a style: a helper function or an unparseable definition. Skip the
      // whole `#let … = …` statement so its right-hand side is not rescanned
      // (otherwise `= place(…)` would surface as stray text). Plain helpers are
      // legitimate Typst the v1 parser does not model; style-prefixed
      // definitions that fail to parse are worth a warning.
      if (/^(ps|cs)-/.test(fn)) note('warn', i, `Style "${fn}" could not be parsed; skipped`);
      if (source[k] === '{') {
        const bc = matchBrace(source, k);
        i = bc >= 0 ? bc + 1 : endOfLine(source, k);
      } else {
        let j = k;
        while (j < source.length && /[A-Za-z0-9_-]/.test(source[j])) j++;
        if (source[j] === '(') {
          const close = matchParen(source, j);
          if (close >= 0) {
            const br = matchBracket(source, close + 1);
            i = br >= 0 ? br + 1 : close + 1;
          } else {
            i = endOfLine(source, k);
          }
        } else {
          i = endOfLine(source, k);
        }
      }
      continue;
    }

    if (call.name === 'block') {
      const a = parseArgList(call.args);
      const br = matchBracket(source, call.end);
      if (br < 0 && source[call.end] !== '[') { note('drop', i, '"#block" with its content inside the parentheses can\'t be edited on the canvas'); i = call.end; continue; }
      if (br < 0) { note('error', i, 'Unbalanced "[" after #block'); i = call.end; continue; }
      const content = source.slice(call.end + 1, br);
      const insetZero = a.keys.inset != null && asLen(a.keys.inset) === 0;
      const isPageContainer = (a.keys.height != null && insetZero) || content.includes('#place(');
      if (isPageContainer) {
        const w = a.keys.width != null ? asLen(a.keys.width) : null;
        const h = a.keys.height != null ? asLen(a.keys.height) : null;
        // The source holds true page dimensions; the model stores portrait dimensions and swaps for landscape.
        const g0 = geoms[0];
        const docDims = g0?.width != null && g0?.height != null ? storedDims(g0.width, g0.height) : { w: data.setup.width, h: data.setup.height };
        const pageDims = w != null && h != null ? storedDims(w, h) : { w, h };
        // The page this container came from: by the id in its comment, else by position. It carries
        // everything Typst source cannot hold (master assignment, guides, overrides, section info).
        const used = ctx0.usedPageIds;
        let prev = pendingPageMeta?.id ? pagesBefore.find(p => p.id === pendingPageMeta.id) : null;
        if (!prev && !pendingPageMeta?.id) prev = pagesBefore[data.pages.length] || null;
        if (prev && used.has(prev.id)) prev = null;          // a copy-pasted page block: treat as new
        if (prev) used.add(prev.id);
        const page = {
          id: prev?.id || uid('page'), master: prev?.master || masterId,
          number: pendingPageMeta?.number ?? data.pages.length + 1,
          label: pendingPageMeta?.label || '',
          sectionStart: prev ? !!prev.sectionStart : data.pages.length === 0,
          sectionPrefix: prev?.sectionPrefix || '', numberingStyle: prev?.numberingStyle ?? null,
          width: pageDims.w != null && pageDims.w !== docDims.w ? pageDims.w : null,
          height: pageDims.h != null && pageDims.h !== docDims.h ? pageDims.h : null,
          marginOverride: pageMarginOverride(lastMargin, geoms[0]?.margin, prev),
          frames: [],
          guides: clone(prev?.guides || []), overrideMasterIds: [...(prev?.overrideMasterIds || [])],
          transition: prev?.transition ?? null,
        };
        data.pages.push(page);
        pageContainers++;
        const seen = new Set();
        parsePageBody(content, page, { data, layer, note, seen });
        // A master item this page's source listed but no longer contains was deleted by hand:
        // hide it on this page, as "delete on this page" would.
        for (const id of pendingPageMeta?.masters || []) {
          if (!seen.has(id) && !page.overrideMasterIds.includes(id) && findMasterFrame(data.masters, id)) page.overrideMasterIds.push(id);
        }
        pendingPageMeta = null;
      } else {
        note('drop', i, 'Block outside a page ignored (expected a #block page container)');
      }
      i = br + 1; continue;
    }

    if (call.name === 'pagebreak') { i = call.end; continue; }

    // The exporter wraps each page body in #place(top + left, dx: -left margin, dy: -top margin)[#block(…)]
    // so frame coordinates stay page-relative inside a real page margin. Look through it.
    if (call.name === 'place') {
      const wb = matchBracket(source, call.end);
      if (wb >= 0 && /^\s*#block\(/.test(source.slice(call.end + 1, wb))) {
        wrapperClose.add(wb);
        i = call.end + 1;
        continue;
      }
    }

    note('drop', i, `"#${call.name}" at document level ignored`);
    i = call.end;
  }

  // Setup geometry from the first global #set page rule.
  if (geoms.length) {
    const g = geoms[0];
    if (g.width != null && g.height != null) {
      const sd = storedDims(g.width, g.height);
      data.setup.width = sd.w; data.setup.height = sd.h;
      data.setup.orientation = isLandscape() ? 'landscape' : 'portrait';
    } else {
      if (g.width != null) data.setup.width = g.width;
      if (g.height != null) data.setup.height = g.height;
    }
    if (g.bleed) data.setup.bleed = g.bleed;
    if (g.margin) data.setup.margin = g.margin;
    if (g.binding) data.setup.binding = g.binding;
    if (g.facingPages) data.setup.facingPages = true;
    // Numbering is in the global rule and again in every page's rule; any rule that turns it on wins
    // (older exports wrote `none` globally and the real value only per page).
    const numbered = geoms.find(x => x.pageNumbering != null && x.pageNumbering !== 'none');
    const numbering = numbered ? numbered.pageNumbering : g.pageNumbering;
    if (numbering != null) data.setup.pageNumbering = numbering;
  }

  if (pageContainers > 0) {
    // Sources exported with master links keep the masters intact: untouched master items were
    // skipped above, edited ones became per-page overrides. A source without them (hand-written,
    // or from before master links) has its master items as plain page frames, so the preserved
    // masters are emptied, or every master item would paint twice.
    if (!masterLinks) for (const m of data.masters || []) m.frames = [];
    // Rebuild spreads exactly like Document.rebuildSpreads so the parser's
    // output is self-contained for tests.
    const spreads = [];
    if (!data.setup.facingPages) {
      for (const p of data.pages) spreads.push({ id: uid('spread'), pages: [p.id] });
    } else {
      spreads.push({ id: uid('spread'), pages: [data.pages[0].id] });
      let k = 1;
      while (k < data.pages.length) {
        const grp = [data.pages[k].id];
        if (k + 1 < data.pages.length) grp.push(data.pages[k + 1].id);
        spreads.push({ id: uid('spread'), pages: grp });
        k += 2;
      }
    }
    data.spreads = spreads;
  } else {
    // Nothing layout-shaped found (e.g. a flow-mode export): keep existing pages.
    lossy = true;
    warnings.push({ line: 1, message: 'No page blocks or placed frames found — flow-mode sources are not editable yet; the document was left as-is.' });
    data.stories = storiesBefore;
    data.pages = pagesBefore;
  }

  return { data, errors, warnings, lossy };
}