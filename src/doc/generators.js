/**
 * Generators: path frames drawn by a formula. A frame keeps `gen: { type, seed, params }` and its path is
 * rebuilt whenever a setting or the frame's size changes, so dots, dirt and torn edges stay adjustable
 * instead of being thousands of loose shapes. To the renderer and the exporter it is an ordinary path.
 */

/** Deterministic noise in 0..1, so the same settings always give the same marks. */
const rnd = (i, seed) => {
  const v = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
const r2 = (v) => Math.round(v * 100) / 100;
const K = 0.5522847498;     // cubic handle length for a quarter circle

function circle(cmds, x, y, r) {
  const k = r * K, c = (x1, y1, x2, y2, ex, ey) => cmds.push({ op: 'C', x1: r2(x1), y1: r2(y1), x2: r2(x2), y2: r2(y2), x: r2(ex), y: r2(ey) });
  cmds.push({ op: 'M', x: r2(x - r), y: r2(y) });
  c(x - r, y - k, x - k, y - r, x, y - r);
  c(x + k, y - r, x + r, y - k, x + r, y);
  c(x + r, y + k, x + k, y + r, x, y + r);
  c(x - k, y + r, x - r, y + k, x - r, y);
  cmds.push({ op: 'Z' });
}

function box(cmds, x, y, w, h) {
  cmds.push({ op: 'M', x: r2(x), y: r2(y) }, { op: 'L', x: r2(x + w), y: r2(y) }, { op: 'L', x: r2(x + w), y: r2(y + h) }, { op: 'L', x: r2(x), y: r2(y + h) }, { op: 'Z' });
}

/** A tone map is a grid of 0..255 darkness values, stretched over the frame. */
function tone(map, u, v) {
  const x = Math.min(map.cols - 1, Math.max(0, u * map.cols - 0.5)), y = Math.min(map.rows - 1, Math.max(0, v * map.rows - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(map.cols - 1, x0 + 1), y1 = Math.min(map.rows - 1, y0 + 1);
  const at = (c, r) => map.data[r * map.cols + c] / 255;
  const fx = x - x0, fy = y - y0;
  return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
}

export const GENERATORS = {
  halftone: {
    label: 'Halftone Dots',
    size: { w: 140, h: 170 },
    params: [
      { key: 'cols', label: 'Across', min: 4, max: 200, step: 1, value: 44 },
      { key: 'dot', label: 'Dot size', min: 0.1, max: 1, step: 0.01, value: 0.56 },
      { key: 'contrast', label: 'Contrast', min: 0.2, max: 4, step: 0.1, value: 1 },
      { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01, value: 0 },
    ],
    build(w, h, p, seed, map) {
      const cmds = [];
      const cols = Math.round(p.cols), rows = Math.max(1, Math.round(cols * (p.ratio || h / w)));     // `ratio`: rows per column, when not square
      const cw = w / cols, ch = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const u = (c + 0.5) / cols, v = (r + 0.5) / rows;
          // With no picture: a soft disc.
          let d = map ? tone(map, u, v) : Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) * 2);
          d = Math.pow(d, p.contrast);
          if (p.grain) d += (rnd(r * cols + c, seed) - 0.5) * p.grain;
          d = Math.min(1, Math.max(0, d));
          if (d > 0.04) circle(cmds, c * cw + cw / 2, r * ch + ch / 2, cw * p.dot * Math.sqrt(d));
        }
      }
      return cmds;
    },
  },
  dust: {
    label: 'Toner Dust',
    size: { w: 220, h: 220 },
    params: [
      { key: 'count', label: 'Specks', min: 1, max: 3000, step: 1, value: 120 },
      { key: 'size', label: 'Speck size', min: 0.1, max: 12, step: 0.1, value: 1.1 },
      { key: 'drags', label: 'Drag marks', min: 0, max: 1, step: 0.01, value: 0.1 },
    ],
    build(w, h, p, seed) {
      const cmds = [];
      for (let i = 0; i < p.count; i++) {
        const [a, b, c, d] = [1, 2, 3, 4].map(k => rnd(i * 5 + k, seed));
        const x = w * a, y = h * b;
        if (d > 1 - p.drags) box(cmds, x, y, 3.4 + c * 10, 0.3 + c * 0.4);
        else circle(cmds, x, y, 0.1 + c * c * p.size);
      }
      return cmds;
    },
  },
  torn: {
    label: 'Torn Paper',
    size: { w: 240, h: 64 },
    params: [
      { key: 'teeth', label: 'Teeth', min: 4, max: 200, step: 1, value: 30 },
      { key: 'depth', label: 'Roughness', min: 0, max: 20, step: 0.1, value: 4 },
    ],
    build(w, h, p, seed) {
      const n = Math.round(p.teeth), cmds = [];
      for (let k = 0; k <= n; k++) cmds.push({ op: k ? 'L' : 'M', x: r2(w * k / n), y: r2((rnd(k + 1, seed) - 0.5) * p.depth) });
      for (let k = 0; k <= n; k++) cmds.push({ op: 'L', x: r2(w * (n - k) / n), y: r2(h + (rnd(k + 51, seed) - 0.5) * p.depth) });
      cmds.push({ op: 'Z' });
      return cmds;
    },
  },
  barcode: {
    label: 'Barcode (decorative)',
    size: { w: 116, h: 36 },
    params: [{ key: 'bars', label: 'Bars', min: 8, max: 120, step: 1, value: 42 }],
    build(w, h, p, seed) {
      const bars = [];
      let x = 0;
      for (let i = 0; i < p.bars; i++) {
        const bw = 0.2 + rnd(i, seed) * 0.55;
        bars.push([x, bw]);
        x += bw + 0.3 + rnd(i + 77, seed) * 0.62;
      }
      const cmds = [];
      for (const [at, bw] of bars) box(cmds, at * w / x, 0, bw * w / x, h);
      return cmds;
    },
  },
};

/** A quad from four points. */
function quad(cmds, pts) {
  pts.forEach(([x, y], i) => cmds.push({ op: i ? 'L' : 'M', x: r2(x), y: r2(y) }));
  cmds.push({ op: 'Z' });
}

Object.assign(GENERATORS, {
  linescreen: {
    label: 'Line Screen',
    size: { w: 140, h: 170 },
    params: [
      { key: 'lines', label: 'Lines', min: 4, max: 160, step: 1, value: 36 },
      { key: 'weight', label: 'Weight', min: 0.1, max: 1, step: 0.01, value: 0.9 },
      { key: 'contrast', label: 'Contrast', min: 0.2, max: 4, step: 0.1, value: 1 },
    ],
    build(w, h, p, seed, map) {
      const cmds = [];
      const rows = Math.round(p.lines), ch = h / rows, steps = Math.min(120, rows * 2);
      for (let r = 0; r < rows; r++) {
        const v = (r + 0.5) / rows, mid = v * h;
        // Each line swells with the darkness under it.
        const half = [];
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const d = map ? tone(map, u, v) : Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) * 2);
          half.push(ch * p.weight * Math.pow(d, p.contrast) / 2);
        }
        if (!half.some(t => t > 0.02)) continue;
        half.forEach((t, i) => cmds.push({ op: i ? 'L' : 'M', x: r2(w * i / steps), y: r2(mid - t) }));
        for (let i = steps; i >= 0; i--) cmds.push({ op: 'L', x: r2(w * i / steps), y: r2(mid + half[i]) });
        cmds.push({ op: 'Z' });
      }
      return cmds;
    },
  },
  sunburst: {
    label: 'Sunburst',
    size: { w: 180, h: 180 },
    params: [
      { key: 'rays', label: 'Rays', min: 3, max: 180, step: 1, value: 24 },
      { key: 'fill', label: 'Ray width', min: 0.05, max: 0.95, step: 0.01, value: 0.5 },
      { key: 'hole', label: 'Centre', min: 0, max: 0.9, step: 0.01, value: 0.18 },
      { key: 'turn', label: 'Turn', min: 0, max: 360, step: 1, value: 0 },
    ],
    build(w, h, p) {
      const cmds = [], n = Math.round(p.rays), step = Math.PI * 2 / n;
      const at = (a, k) => [w / 2 + Math.cos(a) * w / 2 * k, h / 2 + Math.sin(a) * h / 2 * k];
      for (let i = 0; i < n; i++) {
        const a = p.turn * Math.PI / 180 + i * step, b = a + step * p.fill;
        quad(cmds, [at(a, p.hole), at(a, 1), at(b, 1), at(b, p.hole)]);
      }
      return cmds;
    },
  },
  waves: {
    label: 'Wave Lines',
    size: { w: 220, h: 80 },
    params: [
      { key: 'lines', label: 'Lines', min: 1, max: 80, step: 1, value: 8 },
      { key: 'waves', label: 'Waves', min: 0.5, max: 40, step: 0.5, value: 4 },
      { key: 'height', label: 'Height', min: 0, max: 40, step: 0.5, value: 5 },
      { key: 'weight', label: 'Weight', min: 0.2, max: 12, step: 0.1, value: 1.4 },
      { key: 'drift', label: 'Drift', min: 0, max: 1, step: 0.01, value: 0 },
    ],
    build(w, h, p) {
      const cmds = [], n = Math.round(p.lines), steps = Math.min(400, Math.ceil(p.waves * 16));
      for (let r = 0; r < n; r++) {
        const mid = h * (r + 0.5) / n;
        const y = (i) => mid + Math.sin((i / steps * p.waves + r * p.drift) * Math.PI * 2) * p.height;
        for (let i = 0; i <= steps; i++) cmds.push({ op: i ? 'L' : 'M', x: r2(w * i / steps), y: r2(y(i) - p.weight / 2) });
        for (let i = steps; i >= 0; i--) cmds.push({ op: 'L', x: r2(w * i / steps), y: r2(y(i) + p.weight / 2) });
        cmds.push({ op: 'Z' });
      }
      return cmds;
    },
  },
  grid: {
    label: 'Dot / Check Pattern',
    size: { w: 160, h: 100 },
    params: [
      { key: 'cell', label: 'Spacing', min: 3, max: 100, step: 0.5, value: 12 },
      { key: 'mark', label: 'Mark', min: 0.05, max: 1, step: 0.01, value: 0.4 },
      { key: 'square', label: 'Square', min: 0, max: 1, step: 1, value: 0 },
      { key: 'offset', label: 'Offset', min: 0, max: 1, step: 0.05, value: 0.5 },
      { key: 'jitter', label: 'Jitter', min: 0, max: 1, step: 0.01, value: 0 },
    ],
    build(w, h, p, seed) {
      const cmds = [], s = p.mark * p.cell;
      const cols = Math.ceil(w / p.cell), rows = Math.min(400, Math.ceil(h / p.cell));
      for (let r = 0; r < rows && cmds.length < 60000; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const x = (c + 0.5 + (r % 2) * p.offset) * p.cell + (rnd(i, seed) - 0.5) * p.jitter * p.cell;
          const y = (r + 0.5) * p.cell + (rnd(i + 0.5, seed) - 0.5) * p.jitter * p.cell;
          if (x + s / 2 > w || y + s / 2 > h) continue;
          if (p.square >= 0.5) box(cmds, x - s / 2, y - s / 2, s, s); else circle(cmds, x, y, s / 2);
        }
      }
      return cmds;
    },
  },
  marks: {
    label: 'Crop & Registration Marks',
    size: { w: 220, h: 300 },
    params: [
      { key: 'length', label: 'Length', min: 3, max: 72, step: 0.5, value: 12 },
      { key: 'weight', label: 'Weight', min: 0.1, max: 3, step: 0.05, value: 0.4 },
      { key: 'target', label: 'Target', min: 0, max: 24, step: 0.5, value: 5 },
    ],
    build(w, h, p) {
      const cmds = [], l = p.length, t = p.weight;
      for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        box(cmds, cx ? w - l : 0, cy ? h - t : 0, l, t);
        box(cmds, cx ? w - t : 0, cy ? h - l : 0, t, l);
      }
      if (p.target) {
        // A ring (the inner circle is drawn the other way round, so it cuts a hole) and its crosshair.
        const R = p.target, x = w / 2, y = R * 1.6;
        circle(cmds, x, y, R);
        const hole = [];
        circle(hole, x, y, Math.max(0.1, R - t));
        cmds.push(...reversed(hole));
        box(cmds, x - R * 1.5, y - t / 2, R * 3, t);
        box(cmds, x - t / 2, y - R * 1.5, t, R * 3);
      }
      return cmds;
    },
  },
});

/** One closed subpath, traced backwards. */
function reversed(cmds) {
  const curves = cmds.filter(c => c.op === 'C');
  const out = [{ op: 'M', x: cmds[0].x, y: cmds[0].y }];
  for (let i = curves.length - 1; i >= 0; i--) {
    const c = curves[i], from = i ? curves[i - 1] : cmds[0];
    out.push({ op: 'C', x1: c.x2, y1: c.y2, x2: c.x1, y2: c.y1, x: from.x, y: from.y });
  }
  out.push({ op: 'Z' });
  return out;
}

export const generatorDefaults = (type) => Object.fromEntries(GENERATORS[type].params.map(p => [p.key, p.value]));

/** Redraw a generator frame from its settings. */
export function regenerate(f) {
  const g = f.gen && GENERATORS[f.gen.type];
  if (!g) return f;
  for (const p of g.params) {
    const v = Number(f.gen.params[p.key]);
    f.gen.params[p.key] = Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.value;
  }
  f.path = { cmds: g.build(f.w, f.h, f.gen.params, f.gen.seed ?? 1, f.gen.map), closed: true };
  return f;
}
