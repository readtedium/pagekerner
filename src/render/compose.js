/**
 * Text composition: runs -> shaped items -> lines -> column/frame flow.
 *
 * Two composers:
 *  - 'paragraph': total-fit (Knuth–Plass style) minimising summed badness,
 *    matching Typst's default line breaking.
 *  - 'single-line': greedy first-fit, no lookahead.
 *
 * Output is a list of positioned glyph runs per frame region so the canvas can
 * paint without DOM reflow, plus overset detection for the story chain.
 */
import { Fonts } from './fonts.js';
import { hyphenPoints } from './hyphenate.js';
import { clamp } from '../core/units.js';

const SOFT_HYPHEN = '\u00AD';
const NBSP = '\u00A0';
const ZERO_WIDTH = /[\u200B\u200C\u200D\uFEFF]/;

/** Flatten a story's blocks into measurable items with resolved attributes. */
/** The number a numbered paragraph carries: its place in the unbroken list it belongs to. */
export function listNumber(doc, blocks, index) {
  const indent = doc.blockPara(blocks[index]).leftIndent || 0;
  let n = 1, first = blocks[index];
  for (let i = index - 1; i >= 0; i--) {
    const p = doc.blockPara(blocks[i]), at = p.leftIndent || 0;
    if (at > indent) continue;                              // a sub-list in between
    if (at < indent || p.bullet?.kind !== 'number') break;
    n++; first = blocks[i];
  }
  // A list carried over from another frame says where it picks up.
  return (doc.blockPara(first).bullet?.start || 1) + n - 1;
}

/** The bullet or number hung beside a list paragraph, and the room it takes. */
function listMarker(doc, blocks, index, para) {
  const kind = para.bullet?.kind;
  if (kind !== 'bullet' && kind !== 'number') return null;
  const char = doc.runChar(blocks[index], blocks[index].runs?.[0] || {});
  const pattern = para.bullet.numbering || '1.';
  const text = kind === 'bullet' ? (para.bullet.marker || '\u2022') : pattern.replace(/1/, String(listNumber(doc, blocks, index)));
  const plain = { ...char, style: 'normal', weight: 400, link: null, case: 'normal' };
  // Typst's list: the marker, then half an em, then the text.
  const width = measureWord(text, plain);
  return { text, char: plain, width, indent: width + effectiveSize(char) * 0.5 };
}

export function buildItems(doc, story, opts = {}) {
  const items = [];
  const blocks = story.blocks || [];
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    const para = doc.blockPara(block);
    const runs = block.runs || [];
    const blockItems = [];
    // Character offset of this run within the block's concatenated text, so a
    // caret or selection can be mapped back to the document from a click.
    let runBase = 0;
    for (const run of runs) {
      const char = doc.runChar(block, run);
      const raw = run.text ?? '';
      const text = applyCase(raw, char.case);
      if (!text) { runBase += raw.length; continue; }
      const tokens = tokenize(text);
      for (const tk of tokens) {
        const base = { blockIndex: bi, runId: run.id, blockOffset: runBase + tk.start, runOffset: tk.start };
        if (tk.type === 'break') {
          blockItems.push({ kind: 'break', char, para, forced: true, ...base });
        } else if (tk.type === 'space') {
          blockItems.push({ kind: 'space', text: tk.text, char, para, ...base });
        } else {
          blockItems.push({ kind: 'word', text: tk.text, char, para, ...base, width: measureWord(tk.text, char) });
        }
      }
      runBase += raw.length;
    }
    if (!blockItems.length) blockItems.push({ kind: 'empty', char: doc.runChar(block, block.runs?.[0] || {}), para, blockIndex: bi });
    const marker = listMarker(doc, blocks, bi, para);
    items.push({ blockIndex: bi, block, para: marker ? { ...para, firstIndent: 0 } : para, items: blockItems, marker });
  }
  return items;
}

export function applyCase(text, mode) {
  switch (mode) {
    case 'upper': return text.toUpperCase();
    case 'lower': return text.toLowerCase();
    case 'title': return text.replace(/\w\S*/g, t => t[0].toUpperCase() + t.slice(1).toLowerCase());
    case 'smallcaps': return text; // rendered via size substitution at paint time
    default: return text;
  }
}

function tokenize(text) {
  const out = [];
  let buf = '', start = 0, i = 0;
  const flush = (type, endIdx) => {
    if (buf) { out.push({ type, text: buf, start }); buf = ''; }
    start = endIdx;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n' || ch === '\u2028') {
      flush('word', i); out.push({ type: 'break', text: '\n', start: i }); i++; start = i; continue;
    }
    if (ch === ' ' || ch === '\t') {          // a no-break space stays inside its word
      flush('word', i);
      let j = i; while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      out.push({ type: 'space', text: text.slice(i, j), start: i });
      i = j; start = i; continue;
    }
    if (!buf) start = i;
    buf += ch; i++;
  }
  flush('word', i);
  return out;
}

export function measureWord(text, char) {
  // Measure what will be painted: case transforms and small caps change the advance, so
  // measuring the source string would mis-place lines. shapeRun is the single source of truth.
  return shapeRun(text, char).width * ((char.hScale || 100) / 100);
}

/**
 * Glyph positions for a run of text exactly as it is painted and as Typst sets it.
 * Painting, measuring and caret/selection geometry must all go through here, or words
 * paint narrower than the slot the composer reserved and leave gaps.
 */
export function shapeRun(text, char) {
  const opts = { kerning: char.kerning !== false, tracking: char.tracking || 0 };
  if (char.case === 'smallcaps') {
    return Fonts.shapeCaps(text, char.font, effectiveSize(char), char.weight, char.style, { ...opts, scale: SMALLCAPS_SCALE });
  }
  return Fonts.shape(renderText(text, char), char.font, effectiveSize(char), char.weight, char.style, opts);
}

/** Size of synthesised small caps relative to the text size (fonts without `smcp`). */
export const SMALLCAPS_SCALE = 0.78;

/** Superscripts/subscripts are set smaller. Small caps keep the run size: capitals stay full size. */
export function effectiveSize(char) {
  if (char.position === 'super' || char.position === 'sub') return char.size * 0.7;
  return char.size;
}

/** The string that will actually be painted for a run. */
export function renderText(text, char) {
  switch (char.case) {
    case 'upper': return text.toUpperCase();
    case 'lower': return text.toLowerCase();
    case 'smallcaps': return text; // shaped per glyph by shapeRun / Fonts.shapeCaps
    case 'title': return text.replace(/\w\S*/g, t => t[0].toUpperCase() + t.slice(1).toLowerCase());
    default: return text;
  }
}

/**
 * Baseline-to-baseline distance for a paragraph.
 *
 * Typst's `leading` is the gap added *above the font's cap height*, not above
 * the em square: advance = capHeight(size) + leading. Verified against the
 * compiler across families and sizes (Libertinus 10pt -> 6.58 + 6.5 = 13.08;
 * a 26pt sans (Lato at the time) -> 18.629 + 16.9 = 35.529).
 */
export function leadingPt(para, char) {
  if (para.leadingMode === 'pt') return para.leading;
  const size = char.size ?? 10;
  const m = Fonts.metrics(char.font || 'Libertinus Serif', size, char.weight || 400, char.style || 'normal');
  return m.capHeight + size * (para.leading ?? 0.65);
}

/** Typst places the first baseline one cap height below the frame top. */
export function firstBaselineOffset(char, mode = 'ascent') {
  const size = char.size ?? 10;
  const m = Fonts.metrics(char.font || 'Libertinus Serif', size, char.weight || 400, char.style || 'normal');
  switch (mode) {
    case 'capHeight': return m.capHeight;
    case 'xHeight': return m.xHeight;
    case 'leading': return m.capHeight + size * 0.65;
    default: return m.capHeight;   // Typst's default first-baseline behaviour
  }
}

/**
 * Compose one paragraph's items into lines for a given measure width.
 * Returns [{items:[{...item,x,width}], width, naturalWidth, baseline, ...}]
 */
/**
 * Compose one paragraph into lines for a given measure.
 *
 * Uses TeX's box/glue/discretionary model: a discretionary node carries
 * {pre, post, replace} text so a word can either stay whole on one line or
 * split across two, and the optimiser picks whichever costs less overall.
 * This is what makes hyphenation behave like Typst rather than greedily.
 */
export function composeParagraph(pItems, para, widths, opts = {}) {
  const {
    firstWidth = widths, composer = para.composer || 'paragraph',
    hyphenate: allowHyph = para.hyphenate !== false, lang = 'en',
    minChars = para.hyphenMinChars ?? 3,
  } = opts;

  const nodes = buildNodes(pItems, { allowHyph, lang, minChars });
  // A line with nothing on it is still as tall as the text around it.
  const blankChar = pItems.items.find(i => i.char)?.char;
  const sized = lines => {
    // Blank lines have no items to say where in the paragraph they are, so work it out from the breaks.
    const text = (pItems.block?.runs || []).map(r => r.text || '').join('');
    if (lines.length && /[\n\u2028]$/.test(text)) lines.push(finalizeLine([], para, lineWidthAt(lines.length), false, true));
    let pos = 0;
    lines.forEach((line, i) => {
      const last = line.items[line.items.length - 1];
      if (last) { pos = (last.blockOffset ?? 0) + last.text.length; return; }
      if (i > 0) { const nl = text.slice(pos).search(/[\n\u2028]/); if (nl >= 0) pos += nl + 1; }
      line.start = pos;
    });
    for (const line of lines) {
      if (line.items.length || !blankChar) continue;
      const size = effectiveSize(blankChar);
      const m = Fonts.metrics(blankChar.font, size, blankChar.weight, blankChar.style);
      Object.assign(line, { maxSize: size, ascent: m.ascent, descent: m.descent, capHeight: m.capHeight, domChar: blankChar, leading: leadingPt(para, blankChar) });
    }
    return lines;
  };
  const lineWidthAt = idx => (idx === 0 ? firstWidth : widths);
  const justify = para.align === 'justify';

  if (composer === 'single-line') {
    return sized(greedyBreak(nodes, para, lineWidthAt, justify));
  }
  // Typst only runs the paragraph optimiser for justified text;
  // ragged/centred setting is greedy first-fit. Matching that keeps break
  // points identical to the export.
  if (!justify) {
    return sized(greedyBreak(nodes, para, lineWidthAt, false));
  }
  return sized(optimalBreak(nodes, para, lineWidthAt, justify));
}

/** Convert measured items into box / glue / discretionary / penalty nodes. */
function buildNodes(pItems, { allowHyph, lang, minChars }) {
  const nodes = [];
  for (const it of pItems.items) {
    if (it.kind === 'break') { nodes.push({ type: 'forced' }); continue; }
    if (it.kind === 'empty') continue;
    if (it.kind === 'space') {
      const sz = effectiveSize(it.char);
      const spW = Fonts.measure(' ', it.char.font, sz, it.char.weight, it.char.style) *
        (it.char.wordSpacing ?? 1) * ((it.char.hScale || 100) / 100);
      const n = it.text.length;
      nodes.push({
        type: 'glue', w: spW * n, stretch: spW * 0.5 * n, shrink: spW * 0.33 * n,
        item: it, text: it.text,
      });
      continue;
    }
    const chars = it.char;
    const clean = it.text.replace(new RegExp(SOFT_HYPHEN, 'g'), '');
    // As Typst does: hyphenate the letters, not the punctuation stuck to them, and allow two letters
    // before the break but three after it.
    const pts = [];
    if (allowHyph && chars.hyphenate !== false) {
      for (const m of clean.matchAll(/[\p{L}']+/gu)) {
        for (const p of hyphenPoints(m[0], chars.lang || lang, Math.max(2, minChars - 1), minChars)) pts.push(m.index + p);
      }
    }
    const softIdx = [...it.text].reduce((a, c, i) => (c === SOFT_HYPHEN ? (a.push(i), a) : a), []);
    const allPts = [...new Set([...pts, ...softIdx])].sort((a, b) => a - b);

    if (!allPts.length) {
      nodes.push({ type: 'box', w: measureWord(clean, chars), item: it, text: clean });
      continue;
    }
    // Each chunk must keep its true position in the block, or a click, caret or selection inside a
    // hyphenatable word lands at the word's start. Soft hyphens are stripped from `clean`, so map back.
    const cleanToOrig = [];
    for (let ci = 0; ci < it.text.length; ci++) if (it.text[ci] !== SOFT_HYPHEN) cleanToOrig.push(ci);
    cleanToOrig.push(it.text.length);
    // A hyphenatable word becomes: box(chunk0) disc box(chunk1) disc ... box(last)
    // Each discretionary knows the text before the break (with hyphen), after
    // the break, and the unbroken replacement.
    const hyW = measureWord('-', chars);
    let prev = 0;
    for (let k = 0; k < allPts.length; k++) {
      const end = allPts[k];
      const chunk = clean.slice(prev, end);
      if (chunk) nodes.push({ type: 'box', w: measureWord(chunk, chars), item: it, text: chunk, offset: it.offset + prev, inWord: true,
        bo: it.blockOffset + cleanToOrig[prev], ro: it.runOffset + cleanToOrig[prev] });
      nodes.push({
        type: 'disc', item: it, hyphenWidth: hyW,
        pre: '-', post: '', replace: '',
        offset: it.offset + end,
        offsetInWord: end, wordLen: clean.length,
        // The hyphen is not in the source text: sit it on the last character before the break so a line
        // that ends in one still ends at the break offset (position + 1 character).
        bo: it.blockOffset + cleanToOrig[end] - 1, ro: it.runOffset + cleanToOrig[end] - 1,
      });
      prev = end;
    }
    const tail = clean.slice(prev);
    if (tail) nodes.push({ type: 'box', w: measureWord(tail, chars), item: it, text: tail, offset: it.offset + prev, inWord: true, wordEnd: true,
      bo: it.blockOffset + cleanToOrig[prev], ro: it.runOffset + cleanToOrig[prev] });
  }
  return nodes;
}

/**
 * Total-fit breaking. Edges are (start node -> break position). Discretionary
 * breaks add the hyphen to the outgoing line and nothing to the next one.
 */
function optimalBreak(nodes, para, lineWidthAt, justify) {
  const n = nodes.length;
  const best = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1).fill(-1);
  const viaDisc = new Uint8Array(n + 1);   // break taken at a discretionary
  const depth = new Int32Array(n + 1);
  const hyphFlag = new Uint8Array(n + 1);
  best[0] = 0;

  for (let i = 0; i < n; i++) {
    if (!isFinite(best[i])) continue;
    const lineIdx = depth[i];
    const lw = lineWidthAt(lineIdx);
    let w = 0, stretch = 0, shrink = 0, started = false;

    for (let j = i; j < n; j++) {
      const nd = nodes[j];
      if (nd.type === 'forced') {
        const cost = started ? lineCost(w, stretch, shrink, lw, false, true) : 0;
        relax(i, j + 1, best[i] + cost, lineIdx + 1, false, false);
        break;
      }
      if (nd.type === 'glue') {
        // A break before this space ends the line here; the space itself is
        // discarded (it belongs to neither line's visible extent).
        if (started) {
          const isEnd = j === n - 1;
          const cost = lineCost(w, stretch, shrink, lw, justify && !isEnd, isEnd);
          relax(i, j + 1, best[i] + cost, lineIdx + 1, false, false);
        }
        w += nd.w; stretch += nd.stretch; shrink += nd.shrink;
        started = true;
        continue;
      }
      if (nd.type === 'disc') {
        if (!started) continue;
        const isEnd = j === n - 1;
        // Prefer breaking later in the word (more of it stays on this line),
        // which matches Typst's preference among equally-fit hyphen points.
        const frac = nd.wordLen ? nd.offsetInWord / nd.wordLen : 0;
        const cost = lineCost(w + nd.hyphenWidth, stretch, shrink, lw, justify && !isEnd, isEnd)
          + HYPHEN_PENALTY * (1.6 - frac) + (hyphFlag[i] ? LADDER_PENALTY : 0);
        relax(i, j + 1, best[i] + cost, lineIdx + 1, true, true);
        continue;
      }
      // box
      w += nd.w;
      started = true;
      const next = nodes[j + 1];
      const isEnd = j === n - 1;
      if (isEnd) {
        const cost = lineCost(w, stretch, shrink, lw, false, true);
        relax(i, j + 1, best[i] + cost, lineIdx + 1, false, false);
      } else if (next && next.type === 'forced') {
        const cost = lineCost(w, stretch, shrink, lw, false, true);
        relax(i, j + 1, best[i] + cost, lineIdx + 1, false, false);
      }
      if (w > lw * 1.8 && !isEnd) break;
    }
  }

  function relax(a, b, cost, d, disc, hyph) {
    if (cost < best[b]) {
      best[b] = cost; from[b] = a; viaDisc[b] = disc ? 1 : 0;
      depth[b] = d; hyphFlag[b] = hyph ? 1 : 0;
    }
  }

  // Recover path.
  const segs = [];
  let k = n, guard = 0;
  while (k > 0 && guard++ < 20000) {
    const a = from[k];
    if (a < 0) break;
    segs.unshift({ a, b: k, disc: !!viaDisc[k] });
    k = a;
  }
  if (!segs.length) segs.push({ a: 0, b: n, disc: false });

  const lines = [];
  for (let li = 0; li < segs.length; li++) {
    const { a, b, disc } = segs[li];
    const slice = nodes.slice(a, disc ? b - 1 : b);
    const items = [];
    for (const nd of slice) {
      if (nd.type === 'box') items.push({ ...nd.item, kind: 'word', text: nd.text, w: nd.w, offset: nd.offset ?? nd.item.offset, ...(nd.bo != null ? { blockOffset: nd.bo, runOffset: nd.ro } : {}) });
      else if (nd.type === 'glue') items.push({ ...nd.item, kind: 'space', text: nd.text, w: nd.w, stretch: nd.stretch, shrink: nd.shrink });
    }
    while (items.length && items[0].kind === 'space') items.shift();
    while (items.length && items[items.length - 1].kind === 'space') items.pop();
    if (disc) {
      const d = nodes[b - 1];
      items.push({ ...d.item, kind: 'word', text: '-', w: d.hyphenWidth, isHyphen: true, offset: d.offset, ...(d.bo != null ? { blockOffset: d.bo, runOffset: d.ro } : {}) });
    }
    // A line ended by an explicit break is not stretched to the measure.
    const isLast = li === segs.length - 1 || slice.some(nd => nd.type === 'forced');
    lines.push(finalizeLine(items, para, lineWidthAt(li), justify && !isLast, isLast));
  }
  return lines;
}

/** Single-line composer: greedy first-fit, no lookahead. */
function greedyBreak(nodes, para, lineWidthAt, justify) {
  const lines = [];
  let cur = [], w = 0, lineIdx = 0;
  const emit = (isLast, hyphen) => {
    const items = [];
    for (const nd of cur) {
      if (nd.type === 'box') items.push({ ...nd.item, kind: 'word', text: nd.text, w: nd.w, offset: nd.offset ?? nd.item.offset, ...(nd.bo != null ? { blockOffset: nd.bo, runOffset: nd.ro } : {}) });
      else if (nd.type === 'glue') items.push({ ...nd.item, kind: 'space', text: nd.text, w: nd.w, stretch: nd.stretch, shrink: nd.shrink });
    }
    while (items.length && items[0].kind === 'space') items.shift();
    while (items.length && items[items.length - 1].kind === 'space') items.pop();
    if (hyphen) items.push({ ...hyphen.item, kind: 'word', text: '-', w: hyphen.hyphenWidth, isHyphen: true, offset: hyphen.offset, ...(hyphen.bo != null ? { blockOffset: hyphen.bo, runOffset: hyphen.ro } : {}) });
    lines.push(finalizeLine(items, para, lineWidthAt(lineIdx), justify && !isLast, isLast));
    cur = []; w = 0; lineIdx++;
  };

  // First fit, a word at a time. A "word" is everything between two spaces: its chunks and the
  // discretionaries between them. It goes on this line whole, or is hyphenated at the latest point
  // that fits, or moves to the next line.
  const widthOf = list => list.reduce((sum, nd) => sum + (nd.type === 'disc' ? 0 : nd.w), 0);
  let spaces = [];                       // glue waiting for the next word
  const place = word => {
    while (word.length) {
      const before = cur.length ? w + widthOf(spaces) : 0;
      const room = lineWidthAt(lineIdx) - before + 1e-6;
      if (widthOf(word) <= room) break;
      let at = -1;
      for (let k = 0; k < word.length; k++) {
        if (word[k].type === 'disc' && widthOf(word.slice(0, k)) + word[k].hyphenWidth <= room) at = k;
      }
      // Too long even for an empty line: split at the first opportunity rather than not at all.
      if (at < 0 && !cur.length) at = word.findIndex(nd => nd.type === 'disc');
      if (at >= 0) {
        cur.push(...spaces, ...word.slice(0, at).filter(nd => nd.type === 'box'));
        spaces = [];
        emit(false, word[at]);
        word = word.slice(at + 1);
      } else if (cur.length) {
        spaces = [];
        emit(false, null);
      } else break;                      // unbreakable: let it overhang, as Typst does
    }
    const boxes = word.filter(nd => nd.type === 'box');
    cur.push(...spaces, ...boxes);
    w += widthOf(spaces) + widthOf(boxes);
    spaces = [];
  };

  for (let j = 0; j < nodes.length;) {
    const nd = nodes[j];
    if (nd.type === 'forced') { spaces = []; emit(true, null); j++; continue; }
    if (nd.type === 'glue') { if (cur.length) spaces.push(nd); j++; continue; }
    const word = [];
    while (j < nodes.length && (nodes[j].type === 'box' || nodes[j].type === 'disc')) word.push(nodes[j++]);
    place(word);
  }
  if (cur.length || !lines.length) emit(true, null);
  if (lines.length) lines[lines.length - 1].isLast = true;
  return lines;
}

const HYPHEN_PENALTY = 1200;
const LADDER_PENALTY = 8000;

/**
 * Line badness. Mirrors TeX/Typst: relative adjustment ratio cubed, with a
 * hard penalty for overflow so an overfull line is never preferred to a
 * legal break. `stretch`/`shrink` are the total glue on the line.
 */
function lineCost(w, stretch, shrink, target, justify, isLast) {
  const over = w - target;
  if (over > 0.01 && (isLast || !justify)) return OVERFULL + over * over * 100;
  if (isLast) return 0;
  if (!justify) {
    // Ragged setting: prefer fuller lines, so the optimiser doesn't stop at
    // the first line that merely fits. Badness grows with the shortfall.
    const short = (target - w) / target;
    return short * short * 4000;
  }
  const diff = target - w;
  if (Math.abs(diff) < 0.01) return 0;
  if (diff < 0) {
    const r = shrink > 0 ? -diff / shrink : Infinity;
    if (!isFinite(r) || r > 1) return OVERFULL + (-diff) * (-diff) * 100;
    return 100 * r * r * r;
  }
  const r = stretch > 0 ? diff / stretch : Infinity;
  if (!isFinite(r)) return LOOSE + diff * diff;
  if (r > 6) return LOOSE + r * r * 100;
  return 100 * r * r * r;
}

const OVERFULL = 1e9;
const LOOSE = 1e7;

function finalizeLine(items, para, targetWidth, justify, isLast = false) {
  let natural = 0, spaceCount = 0, stretch = 0, shrink = 0;
  for (const it of items) {
    natural += it.w;
    if (it.kind === 'space') { spaceCount++; stretch += it.stretch || 0; shrink += it.shrink || 0; }
  }
  let extra = 0, ratio = 0;
  if (justify && !isLast && spaceCount > 0) {
    const diff = targetWidth - natural;
    extra = diff / spaceCount;
    ratio = diff > 0 ? (stretch ? diff / stretch : 0) : (shrink ? diff / shrink : 0);
  }
  let x = 0;
  const placed = [];
  for (const it of items) {
    const w = it.kind === 'space' ? it.w + extra : it.w;
    placed.push({ ...it, x, renderWidth: w });
    x += w;
  }
  const contentWidth = x;
  let offsetX = 0;
  const align = isLast && para.lastAlign ? para.lastAlign : para.align;
  if (align === 'center') offsetX = (targetWidth - contentWidth) / 2;
  else if (align === 'right') offsetX = targetWidth - contentWidth;
  else if (align === 'justify' && isLast && para.lastAlign === 'right') offsetX = targetWidth - contentWidth;
  if (offsetX > 0 || offsetX < 0) for (const p of placed) p.x += offsetX;

  // Dominant metrics for the line box. Typst aligns lines on the cap height,
  // so `baseline` is the cap height of the largest run on the line.
  let maxSize = 0, ascent = 0, descent = 0, capHeight = 0, domChar = null;
  for (const it of placed) {
    const sz = effectiveSize(it.char);
    if (sz >= maxSize) {
      maxSize = sz;
      domChar = it.char;
      const m = Fonts.metrics(it.char.font, sz, it.char.weight, it.char.style);
      ascent = m.ascent; descent = m.descent; capHeight = m.capHeight;
    }
  }
  if (!maxSize) { maxSize = 10; ascent = 8; descent = -2; capHeight = 7; domChar = { font: 'Libertinus Serif', size: 10, weight: 400, style: 'normal' }; }
  return {
    items: placed, naturalWidth: natural, width: contentWidth, targetWidth,
    justified: justify && !isLast, isLast, ratio, ascent, descent, capHeight, maxSize,
    domChar,
    leading: leadingPt(para, domChar || { size: maxSize }),
    para,
  };
}

/**
 * Flow composed paragraphs into a chain of frame regions (threaded stories).
 * regions: [{frameId, x, y, w, h, columnIndex}] in page coordinates.
 * Returns {placed:[{region, lines:[{...,y}]}], overset:[blocks...], lastBlock}
 */
export function flowStory(doc, story, regions, opts = {}) {
  const paras = buildItems(doc, story, opts);
  const placed = [];
  let ri = 0;
  let cursorY = 0;
  let pending = [];
  const result = { frames: {}, overset: null, blockPositions: [] };
  if (!regions.length) return result;

  let region = regions[0];
  let y = region.y;
  let firstInRegion = true;
  let outLines = [];

  const flushRegion = () => {
    if (outLines.length || firstInRegion) {
      result.frames[region.frameId] = result.frames[region.frameId] || [];
      result.frames[region.frameId].push({ region, lines: outLines });
    }
    outLines = [];
  };

  const advanceRegion = () => {
    flushRegion();
    ri++;
    if (ri >= regions.length) return false;
    region = regions[ri];
    y = region.y;
    firstInRegion = true;
    return true;
  };

  for (let pi = 0; pi < paras.length; pi++) {
    const P = paras[pi];
    const para = P.para;
    const domChar = P.items.find(i => i.char)?.char || { size: 10, font: 'Libertinus Serif', weight: 400, style: 'normal' };
    const lead = leadingPt(para, domChar);
    const indentL = para.leftIndent || 0, indentR = para.rightIndent || 0;
    const availW = Math.max(1, region.w - indentL - indentR);
    const firstW = Math.max(1, availW - (para.firstIndent || 0));

    const lines = composeParagraph(P, para, availW, { firstWidth: firstW, lang: domChar.lang });

    if (pi > 0 || para.spaceBefore) {
      const sb = pi === 0 ? 0 : (para.spaceBefore || 0);
      y += sb;
    }

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const lineH = line.leading;
      const isFirstOfPara = li === 0;
      const baselineOffset = isFirstOfPara && firstInRegion
        ? baselineForFirst(region, line, opts)
        : (line.capHeight ?? line.ascent);

      if (y + lineH > region.y + region.h + 0.5 && !(firstInRegion && li === 0)) {
        if (!advanceRegion()) {
          result.overset = { fromBlock: pi, fromLine: li, blocks: paras.slice(pi) };
          flushRegion();
          return result;
        }
        // recompute widths for the new region if it differs
      }
      const baseline = y + (firstInRegion && li === 0 ? baselineForFirst(region, line, opts) : (line.capHeight ?? line.ascent));
      const indent = isFirstOfPara ? (para.firstIndent || 0) : 0;
      outLines.push({
        ...line,
        y: baseline,
        x: region.x + indentL + indent,
        blockIndex: P.blockIndex,
        lineIndex: li,
        para,
        regionFrameId: region.frameId,
      });
      result.blockPositions.push({ blockIndex: P.blockIndex, lineIndex: li, frameId: region.frameId, x: region.x + indentL + indent, y: baseline, width: line.width, height: lineH });
      y += lineH;
      firstInRegion = false;
    }
    y += para.spaceAfter || 0;
  }
  flushRegion();
  return result;
}

function baselineForFirst(region, line, opts) {
  const mode = region.firstBaseline || 'ascent';
  const c = line.domChar || line.items[0]?.char || { font: 'Libertinus Serif', size: line.maxSize, weight: 400, style: 'normal' };
  const m = Fonts.metrics(c.font || 'Libertinus Serif', line.maxSize, c.weight || 400, c.style || 'normal');
  switch (mode) {
    case 'xHeight': return m.xHeight;
    case 'leading': return line.leading;
    case 'fixed': return region.firstBaselineMin || m.capHeight;
    // 'ascent' and 'capHeight' both map to Typst's cap-height first baseline.
    default: return m.capHeight;
  }
}

/** Compute column regions inside a text frame (page coordinates). */
export function frameRegions(frame, pageOffset = { x: 0, y: 0 }) {
  const tf = frame.text || {};
  const ins = tf.inset || { top: 0, right: 0, bottom: 0, left: 0 };
  const x0 = pageOffset.x + frame.x + ins.left;
  const y0 = pageOffset.y + frame.y + ins.top;
  const W = Math.max(0, frame.w - ins.left - ins.right);
  const H = Math.max(0, frame.h - ins.top - ins.bottom);
  const cols = Math.max(1, tf.columns || 1);
  const gut = tf.gutter ?? 12;
  const colW = (W - gut * (cols - 1)) / cols;
  const regions = [];
  for (let c = 0; c < cols; c++) {
    regions.push({
      frameId: frame.id, columnIndex: c,
      x: x0 + c * (colW + gut), y: y0, w: colW, h: H,
      firstBaseline: tf.firstBaseline, firstBaselineMin: tf.firstBaselineMin,
      verticalAlign: tf.verticalAlign,
    });
  }
  return regions;
}