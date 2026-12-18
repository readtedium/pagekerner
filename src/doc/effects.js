/**
 * Effects that arrange real, editable frames by a formula: text set round a circle, and slices of an
 * object shifted sideways. Each is a group that keeps its settings (`g.arc`, `g.glitch`) so they can be
 * turned afterwards; changing one rebuilds the group's children.
 */
import { Fonts } from '../render/fonts.js';
import { clone, uid } from '../core/events.js';
import { NONE } from '../core/color.js';

const r2 = (v) => Math.round(v * 100) / 100;
const rnd = (i, seed) => { const v = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453; return v - Math.floor(v); };

/** Frames and everything under them. */
const walk = (frames, fn) => { for (const f of frames || []) { fn(f); walk(f.children, fn); } };

/** A rebuilt group's old text goes with its old frames, so saves don't fill up with orphaned stories. */
function dropStories(doc, frames) {
  walk(frames, f => { if (f.storyId) delete doc.data.stories[f.storyId]; });
}

/** A copy of a frame that owns its text: a story is not shared between frames. */
function copyFrame(doc, f, stories) {
  const c = clone(f);
  c.id = uid('frm');
  if (f.storyId && stories[f.storyId]) {
    const sid = uid('story');
    doc.data.stories[sid] = { ...clone(stories[f.storyId]), id: sid, frameChain: [c.id] };
    c.storyId = sid;
  }
  c.children = (f.children || []).map(k => copyFrame(doc, k, stories));
  return c;
}

/* ------------------------------ text on a circle ------------------------------ */

export const ARC_PARAMS = [
  { key: 'radius', label: 'Radius', min: 4, max: 800, step: 1, value: 80 },
  { key: 'center', label: 'Centre', min: -360, max: 360, step: 1, value: 0, suffix: '°' },     // 0 = top, clockwise
  { key: 'tracking', label: 'Spacing', min: -4, max: 40, step: 0.1, value: 0.4 },
  { key: 'size', label: 'Size', min: 2, max: 200, step: 0.5, value: 9 },
];

/** Where each letter goes: its width, and the angle (degrees clockwise from the top) it sits at. */
export function arcLayout(arc) {
  const letters = [...String(arc.text || '')];
  const widths = letters.map(ch => Fonts.measure(ch, arc.font, arc.size, arc.weight, arc.style || 'normal').width + arc.tracking);
  const total = widths.reduce((a, b) => a + b, 0);
  let theta = arc.center * Math.PI / 180 - total / (2 * arc.radius);
  return letters.map((ch, i) => {
    const mid = theta + widths[i] / 2 / arc.radius;
    theta += widths[i] / arc.radius;
    return { ch, w: widths[i], angle: mid };
  });
}

/** Rebuild an arc-text group's letters from its settings. */
export function regenerateArc(doc, g) {
  const arc = g.arc;
  const layout = arcLayout(arc);
  const side = 2 * (arc.radius + arc.size * 1.2);
  const m = Fonts.metrics(arc.font, arc.size, arc.weight, arc.style || 'normal');
  const cap = m.capHeight, h = arc.size * 2;
  dropStories(doc, g.children);
  g.w = g.h = r2(side);
  g.children = layout.filter(l => l.ch.trim()).map(l => {
    const w = l.w + arc.size * 0.4 + 2;
    // The letter's baseline-centre sits on the circle; the frame is turned about its own centre.
    const px = side / 2 + arc.radius * Math.sin(l.angle), py = side / 2 - arc.radius * Math.cos(l.angle);
    const off = cap - h / 2;
    const cx = px + off * Math.sin(l.angle), cy = py - off * Math.cos(l.angle);
    const f = doc.makeFrame('text', { x: r2(cx - w / 2), y: r2(cy - h / 2), w: r2(w), h: r2(h) }, {
      layer: g.layer, props: { fill: NONE, stroke: null, rotation: r2(l.angle * 180 / Math.PI), name: l.ch },
      text: { clipToFrame: false, firstBaseline: 'capHeight' },
    });
    const block = doc.story(f.storyId).blocks[0];
    block.paraOverrides = { align: 'center', hyphenate: false, firstIndent: 0, spaceBefore: 0, spaceAfter: 0 };
    block.runs[0].text = l.ch;
    block.runs[0].attrs = { font: arc.font, size: arc.size, weight: arc.weight, style: arc.style || 'normal', fill: arc.fill, tracking: 0 };
    return f;
  });
  return g;
}

/** A new arc-text group (not yet placed on a page). */
export function makeArcText(doc, { text, font, size, weight, style, fill, layer, x = 0, y = 0 }) {
  const arc = { text, font, size, weight: weight || 400, style: style || 'normal', fill, radius: 80, center: 0, tracking: 0.4 };
  const g = doc.makeFrame('group', { x, y, w: 10, h: 10 }, { layer, props: { fill: NONE, stroke: null, name: 'Text on circle' } });
  g.arc = arc;
  return regenerateArc(doc, g);
}

/* ------------------------------ glitch slices ------------------------------ */

export const GLITCH_PARAMS = [
  { key: 'bands', label: 'Bands', min: 2, max: 60, step: 1, value: 6 },
  { key: 'shift', label: 'Shift', min: 0, max: 200, step: 0.5, value: 8 },
  { key: 'chance', label: 'Chance', min: 0, max: 1, step: 0.05, value: 0.5 },
];

/**
 * Rebuild a glitch group: the same artwork cut into horizontal bands, each band a clipping group holding
 * its own copy, shifted sideways by a seeded amount.
 */
export function regenerateGlitch(doc, g) {
  const { bands, shift, chance, seed, source, stories } = g.glitch;
  const n = Math.max(2, Math.round(bands)), bh = g.h / n;
  dropStories(doc, g.children);
  g.children = [];
  for (let i = 0; i < n; i++) {
    const hit = rnd(i * 5 + 1, seed) > 1 - chance;
    const dx = hit ? (rnd(i * 5 + 2, seed) - 0.5) * 2 * shift : 0;
    const band = doc.makeFrame('group', { x: 0, y: r2(i * bh), w: g.w, h: r2(bh) }, { layer: g.layer, props: { fill: NONE, stroke: null, name: `Band ${i + 1}` } });
    band.clip = true;
    band.children = source.map(s => {
      const c = copyFrame(doc, s, stories);
      c.x = r2(s.x + dx); c.y = r2(s.y - i * bh);
      return c;
    });
    g.children.push(band);
  }
  return g;
}

/** Turn frames (positions relative to the page) into a glitch group at their bounds. */
export function makeGlitch(doc, frames, layer) {
  const x = Math.min(...frames.map(f => f.x)), y = Math.min(...frames.map(f => f.y));
  const w = Math.max(...frames.map(f => f.x + f.w)) - x, h = Math.max(...frames.map(f => f.y + f.h)) - y;
  const g = doc.makeFrame('group', { x, y, w, h }, { layer, props: { fill: NONE, stroke: null, name: 'Glitch slices' } });
  const source = frames.map(f => { const c = clone(f); c.x -= x; c.y -= y; return c; });
  // The artwork's text is kept with the group, so the originals can be deleted without emptying the slices.
  const stories = {};
  walk(source, f => { if (f.storyId && doc.story(f.storyId)) stories[f.storyId] = clone(doc.story(f.storyId)); });
  g.glitch = { bands: 6, shift: Math.max(4, Math.round(w * 0.05)), chance: 0.5, seed: 1 + Math.floor(Math.random() * 1000), source, stories };
  return regenerateGlitch(doc, g);
}
