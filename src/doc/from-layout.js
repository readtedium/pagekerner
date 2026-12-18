/**
 * Turn a compiled page layout (see tools/typst-wasm/src/layout.rs) into an editable document: every text
 * run, shape and group where Typst put it. The result records where things landed, not the code that put
 * them there, so the caller keeps the source alongside (see `data.sourceCode`).
 *
 * What is made of what:
 *   text run        -> a one-line text frame
 *   rect/ellipse    -> the same; anything else curved -> a path
 *   runs of dots    -> one path ("Dots"); dots on a grid -> a live halftone (generators.js)
 *   Typst box/block -> a group; one that clips its content -> a clipping group
 *   image (SVG or raster) -> an image frame holding the same bytes
 */
import { Document } from './document.js';
import { NONE } from '../core/color.js';
import { regenerate } from './generators.js';
import { uid } from '../core/events.js';

const r3 = (v) => Math.round(v * 1000) / 1000;
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const IDENTITY = [1, 0, 0, 1, 0, 0];

/** Split a matrix into turn, stretch and whether it can be expressed that way (no skew or mirroring). */
function parts(m) {
  const [a, b, c, d] = m;
  const sx = Math.hypot(a, b), det = a * d - b * c, sy = sx ? det / sx : 0;
  const clean = det > 0 && Math.abs(a * c + b * d) < 1e-3 * sx * sy;
  return { sx, sy, angle: Math.atan2(b, a) * 180 / Math.PI, scale: Math.sqrt(Math.abs(det)) || 1, clean };
}

function colour(c) {
  const [space, ...v] = c, alpha = v.pop();
  const out = space === 'gray' ? { space: 'gray', l: r3(v[0] * 100) }
    : space === 'cmyk' ? { space: 'cmyk', c: r3(v[0] * 100), m: r3(v[1] * 100), y: r3(v[2] * 100), k: r3(v[3] * 100) }
      : { space: 'rgb', r: Math.round(v[0] * 255), g: Math.round(v[1] * 255), b: Math.round(v[2] * 255) };
  if (alpha < 0.999) out.a = r3(alpha);
  return out;
}

function paint(p, report) {
  if (!p) return {};
  if (p.c) return { fill: colour(p.c) };
  if (p.grad) return { fill: NONE, gradient: { type: p.grad, angle: p.angle || 0, stops: p.stops.map(([c, at]) => ({ color: colour(c), at })) } };
  report.tilings++;
  return { fill: NONE };
}

function strokeProps(s, scale, report) {
  if (!s) return { stroke: null };
  const solid = s.paint.c ? colour(s.paint.c) : (report.gradientStrokes++, { space: 'gray', l: 0 });
  return {
    stroke: solid, strokeWeight: r3(s.w * scale), strokeCap: s.cap, strokeJoin: s.join,
    dash: s.dash.length ? s.dash.map(r3) : 'solid',
  };
}

/** Path commands from the flat list, placed by `m`. */
function commands(d, m) {
  const out = [];
  for (let i = 0; i < d.length;) {
    const op = d[i++];
    const pt = () => apply(m, d[i++], d[i++]);
    if (op === 'M' || op === 'L') { const [x, y] = pt(); out.push({ op, x, y }); }
    else if (op === 'C') { const [x1, y1] = pt(), [x2, y2] = pt(), [x, y] = pt(); out.push({ op, x1, y1, x2, y2, x, y }); }
    else out.push({ op: 'Z' });
  }
  return out;
}

function bounds(cmds) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of cmds) for (const [kx, ky] of [['x', 'y'], ['x1', 'y1'], ['x2', 'y2']]) {
    if (!(kx in c)) continue;
    x0 = Math.min(x0, c[kx]); x1 = Math.max(x1, c[kx]); y0 = Math.min(y0, c[ky]); y1 = Math.max(y1, c[ky]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Move commands so they are relative to (x, y). */
const relative = (cmds, x, y) => cmds.map(c => {
  const o = { op: c.op };
  for (const k of ['x', 'x1', 'x2']) if (k in c) o[k] = Math.round((c[k] - x) * 100) / 100;
  for (const k of ['y', 'y1', 'y2']) if (k in c) o[k] = Math.round((c[k] - y) * 100) / 100;
  return o;
});

/** Is this the four-arc outline Typst draws for a circle or ellipse? */
function isEllipse(d) {
  if (!(d.length >= 31 && d[0] === 'M') || d.filter(v => v === 'C').length !== 4 || d.includes('L') || d.filter(v => v === 'M').length !== 1) return false;
  const cmds = commands(d, IDENTITY), b = bounds(cmds), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const tol = Math.max(b.w, b.h) * 0.01 + 0.01;
  return cmds.filter(c => c.op === 'C').every(c => Math.abs(c.x - cx) < tol || Math.abs(c.y - cy) < tol)
    && cmds.filter(c => c.op === 'C').every(c => Math.abs(Math.hypot((c.x1 - cx) / (b.w / 2 || 1), (c.y1 - cy) / (b.h / 2 || 1)) - 1.141) < 0.03);
}

/* -------------------------------- leaves ---------------------------------- */

/** A shape as a frame-like record in page coordinates. */
function shape(item, m, report) {
  const p = parts(m);
  const props = { ...paint(item.fill, report), ...strokeProps(item.stroke, p.scale, report) };
  if (!item.fill) props.fill = NONE;
  if (item.text) { props.name = 'Outlined text'; report.outlinedText++; }      // gradient or math text, drawn as outlines

  if (item.geom === 'line') {
    const [x1, y1] = apply(m, 0, 0), [x2, y2] = apply(m, item.x, item.y);
    const x = Math.min(x1, x2), y = Math.min(y1, y2);
    return { type: 'line', rect: { x, y, w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }, extra: { line: { x1: x1 - x, y1: y1 - y, x2: x2 - x, y2: y2 - y }, props } };
  }

  // A turned rectangle or ellipse stays one, with a rotation; skewed ones become paths.
  const framed = (type, lx, ly, w, h) => {
    const [cx, cy] = apply(m, lx + w / 2, ly + h / 2);
    const W = w * p.sx, H = h * p.sy;
    if (Math.abs(p.angle) > 0.001) props.rotation = r3(p.angle);
    return { type, rect: { x: cx - W / 2, y: cy - H / 2, w: W, h: H }, extra: { props } };
  };
  if (item.geom === 'rect') {
    if (p.clean) return framed('rect', Math.min(0, item.w), Math.min(0, item.h), Math.abs(item.w), Math.abs(item.h));
    return path(commands(['M', 0, 0, 'L', item.w, 0, 'L', item.w, item.h, 'L', 0, item.h, 'Z'], m), props);
  }
  if (p.clean && isEllipse(item.d)) {
    const b = bounds(commands(item.d, IDENTITY));
    const out = framed('ellipse', b.x, b.y, b.w, b.h);
    out.dot = true;
    out.angle = p.angle;
    out.cmds = commands(item.d, m);
    return out;
  }
  return path(commands(item.d, m), props);
}

function path(cmds, props) {
  const b = bounds(cmds);
  return { type: 'path', rect: b, extra: { path: { cmds: relative(cmds, b.x, b.y), closed: cmds.some(c => c.op === 'Z') }, props } };
}

/** One shaped run of text as a one-line frame whose baseline lands where Typst put it. */
function text(item, m, report) {
  if (!item.text.replace(/\u00ad$/, '-').trim()) return null;
  const p = parts(m);
  if (!p.clean) report.skewedText++;
  const size = item.size * p.sy, cap = item.cap * p.sy, h_scale = p.sx / p.sy;
  // Room beyond the measured width so rounding never wraps the line; the height holds a line with its
  // leading, which the canvas requires before it will set even one line.
  const lead = item.lead || 0;                           // leading spaces are skipped, and the run placed after them
  const w = (item.width - lead) * p.sx + size * 0.4 * h_scale + 2, h = cap + size * 0.8;
  const rad = p.angle * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const [bx, by] = apply(m, lead, 0);                    // start of the baseline
  const ox = -w / 2, oy = cap - h / 2;                   // that point, seen from the frame's centre
  const cx = bx - (cos * ox - sin * oy), cy = by - (sin * ox + cos * oy);

  const fill = item.fill.c ? colour(item.fill.c) : { space: 'gray', l: 0 };
  if (!item.fill.c) report.gradientText++;
  const attrs = {
    font: item.family, size: r3(size), weight: item.weight, style: item.italic ? 'italic' : 'normal',
    fill, hyphenate: false,
  };
  if (/["']/.test(item.text)) attrs.straightQuotes = true;
  if (item.space && Math.abs(item.space - 1) > 0.01) attrs.wordSpacing = r3(item.space);      // a justified line's stretched spaces
  if (Math.abs(h_scale - 1) > 0.001) attrs.hScale = r3(h_scale * 100);
  if (Math.abs(item.tracking) > 0.005) attrs.tracking = r3(item.tracking * p.sy);
  if (item.stroke?.paint.c) { attrs.stroke = colour(item.stroke.paint.c); attrs.strokeWeight = r3(item.stroke.w * p.sy); }
  return {
    type: 'text', family: item.family, content: (lead ? item.text.replace(/^\s+/, '') : item.text).replace(/\u00ad$/, '-').replace(/\u00ad/g, ''), attrs,
    rect: { x: cx - w / 2, y: cy - h / 2, w, h },
    extra: { props: Math.abs(p.angle) > 0.001 ? { rotation: r3(p.angle) } : {} },
  };
}

/** An image Typst placed, as an image frame carrying the same bytes. */
function image(item, m, report) {
  if (!item.data) { report.images++; return null; }
  const p = parts(m);
  const [cx, cy] = apply(m, item.w / 2, item.h / 2);
  const W = item.w * p.sx, H = item.h * p.sy;
  const props = Math.abs(p.angle) > 0.001 ? { rotation: r3(p.angle) } : {};
  return { type: 'image', rect: { x: cx - W / 2, y: cy - H / 2, w: W, h: H }, asset: { fmt: item.fmt, data: item.data }, extra: { props } };
}

const MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/**
 * A Typst box or block that clips its content becomes a clipping group whose frame is the clip, so
 * dragging its edge crops what shows. A clip as big as the page clips nothing and is ignored.
 */
function clipNode(item, m, report) {
  const b = bounds(commands(item.clip, m)), page = report.page;
  if (!(b.w > 0 && b.h > 0) || (b.w >= page.w * 0.98 && b.h >= page.h * 0.98)) return null;
  if (!parts(m).clean || Math.abs(parts(m).angle) > 0.001) report.clipsApprox++;
  const kids = objects(item.items, m, page, report);
  if (!kids.length) return null;
  report.clips++;
  return { type: 'group', clip: true, rect: b, kids, extra: { props: { name: 'Clip' } } };
}

/* ------------------------------- the tree --------------------------------- */

/** Every leaf under `items`, in paint order, in page coordinates. */
function flatten(items, m, report, out = []) {
  for (const item of items) {
    const here = mul(m, item.m);
    if (item.k === 'g') {
      const node = item.clip && clipNode(item, here, report);
      if (node) out.push(node); else flatten(item.items, here, report, out);
    }
    else if (item.k === 't') { const t = text(item, here, report); if (t) out.push(t); }
    else if (item.k === 's') out.push(shape(item, here, report));
    else if (item.k === 'i') { const f = image(item, here, report); if (f) out.push(f); }
  }
  return out;
}

const union = (list) => {
  const x = Math.min(...list.map(f => f.rect.x)), y = Math.min(...list.map(f => f.rect.y));
  return { x, y, w: Math.max(...list.map(f => f.rect.x + f.rect.w)) - x, h: Math.max(...list.map(f => f.rect.y + f.rect.h)) - y };
};

const paintKey = (f) => f.dot && !f.extra.props.stroke && !f.extra.props.gradient ? JSON.stringify(f.extra.props.fill) : null;

/** Dots on a regular grid are a halftone: recover its tone map so it can be adjusted. */
function halftone(dots) {
  if (dots.length < 200) return null;
  // A tilted picture has a tilted grid: straighten it, measure, and tilt the result back.
  const angle = dots[0].angle || 0, rad = angle * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const pts = dots.map(f => {
    const x = f.rect.x + f.rect.w / 2, y = f.rect.y + f.rect.h / 2;
    return { x: cos * x + sin * y, y: cos * y - sin * x, r: f.rect.w / 2 };
  });
  const pitch = (key) => {
    const v = pts.map(p => p[key]).sort((a, b) => a - b);
    const lines = v.filter((x, i) => !i || x - v[i - 1] > 0.1);       // one value per column or row
    const gaps = lines.slice(1).map((x, i) => x - lines[i]).sort((a, b) => a - b);
    return gaps.length ? gaps[gaps.length >> 1] : 0;
  };
  const px = pitch('x'), py = pitch('y');
  if (!px || !py) return null;
  const x0 = Math.min(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y));
  const cols = Math.round((Math.max(...pts.map(p => p.x)) - x0) / px) + 1, rows = Math.round((Math.max(...pts.map(p => p.y)) - y0) / py) + 1;
  if (cols < 4 || rows < 4 || cols > 200 || cols * rows > 60000) return null;
  const onGrid = (v, step) => Math.abs(v / step - Math.round(v / step)) < 0.12;
  if (pts.filter(p => onGrid(p.x - x0, px) && onGrid(p.y - y0, py)).length < pts.length * 0.97) return null;
  // The exact pitch, from the whole span rather than one median gap.
  const cw = (Math.max(...pts.map(p => p.x)) - x0) / (cols - 1), ch = (Math.max(...pts.map(p => p.y)) - y0) / (rows - 1);
  const w = cw * cols, h = ch * rows, left = x0 - cw / 2, top = y0 - ch / 2;
  const dot = Math.min(1, Math.max(...pts.map(p => p.r)) / cw);
  const data = new Array(cols * rows).fill(0);
  for (const p of pts) {
    const c = Math.round((p.x - x0) / cw), r = Math.round((p.y - y0) / ch);
    if (c >= 0 && r >= 0 && c < cols && r < rows) data[r * cols + c] = Math.round(255 * Math.min(1, (p.r / (cw * dot)) ** 2));
  }
  const mx = left + w / 2, my = top + h / 2;
  return {
    rect: { x: cos * mx - sin * my - w / 2, y: sin * mx + cos * my - h / 2, w, h },
    rotation: Math.abs(angle) > 0.001 ? r3(angle) : 0,
    gen: { type: 'halftone', seed: 1, params: { cols, dot: r3(dot), contrast: 1, grain: 0, ratio: rows / cols }, map: { cols, rows, data } },
  };
}

/** Merge runs of like-painted dots into one object each, stepping over the drag marks mixed in with dust. */
function mergeDots(leaves, report) {
  const out = [];
  for (let i = 0; i < leaves.length;) {
    const key = paintKey(leaves[i]);
    if (!key) { out.push(leaves[i++]); continue; }
    const run = [], marks = [];
    let j = i;
    for (; j < leaves.length; j++) {
      const f = leaves[j];
      if (paintKey(f) === key) run.push(f);
      else if (f.type === 'line' && JSON.stringify(f.extra.props.stroke) === key) marks.push(f);
      else break;
    }
    if (run.length >= 6) {
      const props = run[0].extra.props, tone = halftone(run);
      if (tone) {
        report.halftones++;
        out.push({ type: 'path', rect: tone.rect, extra: { gen: tone.gen, props: { ...props, name: 'Halftone', ...(tone.rotation ? { rotation: tone.rotation } : {}) } } });
      } else out.push(path(run.flatMap(f => f.cmds), { ...props, name: `Dots (${run.length})`, rotation: 0 }));
      out.push(...marks);
    } else out.push(...leaves.slice(i, j));
    i = j;
  }
  return out;
}

/**
 * Sort a page's items into top-level objects. Containers covering much of the page (body, background,
 * foreground) are opened up; anything smaller stays together as a group.
 */
function objects(items, m, page, report) {
  const out = [];
  let loose = [];
  const flush = () => { out.push(...mergeDots(loose, report)); loose = []; };
  for (const item of items) {
    const here = mul(m, item.m);
    if (item.k !== 'g') { flatten([item], m, report, loose); continue; }
    if (item.clip) { const node = clipNode(item, here, report); if (node) { loose.push(node); continue; } }
    const leaves = flatten(item.items, here, report);
    if (!leaves.length) continue;
    const b = union(leaves);
    if (b.w * b.h > page.w * page.h * 0.3 && item.items.length > 1) {
      flush();
      out.push(...objects(item.items, here, page, report));
      continue;
    }
    // A single shape or text joins its neighbours, so scattered specks can merge into one object.
    if (leaves.length === 1) { loose.push(leaves[0]); continue; }
    flush();
    const kids = mergeDots(leaves, report);
    out.push(kids.length === 1 ? kids[0] : { type: 'group', rect: union(kids), kids });
  }
  flush();
  return out;
}

/** Font families the layout uses, to be loaded before the frames are measured. */
export function layoutFamilies(layout) {
  const found = new Set();
  const walk = (items) => { for (const i of items) { if (i.k === 't') found.add(i.family); else if (i.k === 'g') walk(i.items); } };
  for (const p of layout.pages) walk(p.items);
  return found;
}

/** Build the document. Returns { doc, report }. */
export function documentFromLayout(layout, { title = 'Converted', code = '' } = {}) {
  // The code's own `#set document(title:, author:)` names the result; the file name is only a fallback.
  const meta = /#set\s+document\(([^)]*)\)/.exec(code)?.[1] || '';
  const named = (key) => new RegExp(`${key}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(meta)?.[1]?.replace(/\\(.)/g, '$1');
  const docTitle = named('title'), docAuthor = named('author');
  const report = { outlinedText: 0, images: 0, clips: 0, clipsApprox: 0, tilings: 0, gradientStrokes: 0, gradientText: 0, skewedText: 0, halftones: 0, frames: 0 };
  const first = layout.pages[0];
  const data = Document.blankData({ facingPages: false });
  data.meta.title = docTitle || title;
  if (docAuthor) data.meta.author = docAuthor;
  Object.assign(data.setup, { width: r3(first.w), height: r3(first.h), orientation: first.w > first.h ? 'landscape' : 'portrait', margin: { top: 0, bottom: 0, inside: 0, outside: 0 }, pageNumbering: 'none' });
  if (first.w > first.h) Object.assign(data.setup, { width: r3(first.h), height: r3(first.w) });
  const doc = new Document(data);
  while (doc.pages.length < layout.pages.length) doc.addPage();

  const assets = new Map();
  const make = (o, ox, oy) => {
    report.frames++;
    const rect = { x: r3(o.rect.x - ox), y: r3(o.rect.y - oy), w: r3(o.rect.w), h: r3(o.rect.h) };
    const extra = { ...o.extra, props: { stroke: null, ...o.extra?.props } };
    if (o.type === 'group') {
      const g = doc.makeFrame('group', rect, { props: { fill: NONE, stroke: null, ...(o.extra?.props?.name ? { name: o.extra.props.name } : {}) } });
      if (o.clip) g.clip = true;
      g.children = o.kids.map(k => make(k, o.rect.x, o.rect.y));
      return g;
    }
    if (o.type === 'image') {
      const key = o.asset.fmt + o.asset.data;
      let id = assets.get(key);
      if (!id) {
        id = uid('asset');
        assets.set(key, id);
        doc.data.assets[id] = { id, name: `image-${assets.size}.${o.asset.fmt}`, mime: MIME[o.asset.fmt] || 'application/octet-stream', data: o.asset.data, w: Math.round(rect.w), h: Math.round(rect.h), ppi: 72 };
      }
      return doc.makeFrame('image', rect, { ...extra, assetId: id, image: { fit: 'stretch', alt: '' } });
    }
    if (o.type === 'text') {
      const f = doc.makeFrame('text', rect, { ...extra, props: { ...extra.props, fill: NONE }, text: { clipToFrame: false, firstBaseline: 'capHeight' } });
      const block = doc.story(f.storyId).blocks[0];
      block.runs[0].text = o.content;
      block.runs[0].attrs = o.attrs;
      block.paraOverrides = { align: 'left', hyphenate: false, firstIndent: 0, spaceBefore: 0, spaceAfter: 0 };
      return f;
    }
    const f = doc.makeFrame(o.type === 'path' ? 'path' : o.type, rect, extra);
    if (extra.gen) { f.path = { cmds: [], closed: true }; regenerate(f); }
    return f;
  };

  layout.pages.forEach((page, i) => {
    const target = doc.pages[i];
    if (page.w !== first.w || page.h !== first.h) { target.width = r3(page.w); target.height = r3(page.h); }
    if (page.fill) {
      const back = make({ type: 'rect', rect: { x: 0, y: 0, w: page.w, h: page.h }, extra: { props: { ...paint(page.fill, report), name: 'Paper', locked: true } } }, 0, 0);
      doc.addFrame(target.id, back);
    }
    report.page = page;
    for (const o of objects(page.items, IDENTITY, page, report)) doc.addFrame(target.id, make(o, 0, 0));
  });
  delete report.page;
  doc.data.sourceCode = { name: title, text: code };
  return { doc, report };
}
