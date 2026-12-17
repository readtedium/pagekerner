/**
 * Units & geometry. Internal unit is the PostScript point (1pt = 1/72in),
 * matching Typst's native `pt` so export needs no rescaling.
 */
export const PT_PER = { pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, px: 72 / 96, pc: 12, q: 72 / 25.4 / 4 };

export const UNIT_LABELS = { pt: 'Points', mm: 'Millimeters', cm: 'Centimeters', in: 'Inches', px: 'Pixels', pc: 'Picas' };

export function toPt(value, unit) { return value * (PT_PER[unit] ?? 1); }
export function fromPt(pt, unit) { return pt / (PT_PER[unit] ?? 1); }

/** Format a point value in the user's display unit. */
export function fmt(pt, unit = 'pt', digits) {
  const v = fromPt(pt, unit);
  const d = digits ?? (unit === 'in' ? 4 : unit === 'mm' ? 2 : unit === 'px' ? 1 : 2);
  return String(Number(v.toFixed(d)));
}

/** Parse "12mm", "1p6", "0.5in", "18" into points. Pica shorthand: 1p6 = 18pt. */
export function parseLen(input, defaultUnit = 'pt') {
  if (typeof input === 'number') return input;
  const s = String(input).trim().toLowerCase();
  if (!s) return NaN;
  const pica = s.match(/^(-?[\d.]+)p([\d.]+)$/);
  if (pica) return parseFloat(pica[1]) * 12 + parseFloat(pica[2]);
  const m = s.match(/^(-?[\d.]+)\s*(pt|mm|cm|in|px|pc|q)?$/);
  if (!m) return NaN;
  return toPt(parseFloat(m[1]), m[2] || defaultUnit);
}

/** Emit a Typst length literal, preferring mm for page geometry, pt for type. */
export function typLen(pt, prefer = 'pt') {
  if (!isFinite(pt)) return '0pt';
  if (prefer === 'mm') {
    const mm = pt / PT_PER.mm;
    return `${round(mm, 4)}mm`;
  }
  return `${round(pt, 4)}pt`;
}

export function round(n, d = 3) {
  const f = 10 ** d;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const snap = (v, step) => (step > 0 ? Math.round(v / step) * step : v);

/** Axis-aligned rect helpers. Rects are {x,y,w,h} in points. */
export const rectRight = r => r.x + r.w;
export const rectBottom = r => r.y + r.h;
export const rectCenter = r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export const rectsIntersect = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const rectContains = (r, p) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
export const rectUnion = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(rectRight(a), rectRight(b)) - x, h: Math.max(rectBottom(a), rectBottom(b)) - y };
};
export const inflate = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });

/** Rotate point p around origin o by angle (radians). */
export function rotatePoint(p, o, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const dx = p.x - o.x, dy = p.y - o.y;
  return { x: o.x + dx * c - dy * s, y: o.y + dx * s + dy * c };
}

/** Bounding box of a rotated rect (rotation about its center). */
export function rotatedBounds(r, deg) {
  if (!deg) return { ...r };
  const a = (deg * Math.PI) / 180, o = rectCenter(r);
  const pts = [
    { x: r.x, y: r.y }, { x: rectRight(r), y: r.y },
    { x: rectRight(r), y: rectBottom(r) }, { x: r.x, y: rectBottom(r) },
  ].map(p => rotatePoint(p, o, a));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Standard page sizes in points (portrait). Mirrors Typst's `paper` names. */
export const PAPERS = {
  'a3': { w: 841.89, h: 1190.55, label: 'A3' },
  'a4': { w: 595.28, h: 841.89, label: 'A4' },
  'a5': { w: 419.53, h: 595.28, label: 'A5' },
  'a6': { w: 297.64, h: 419.53, label: 'A6' },
  'us-letter': { w: 612, h: 792, label: 'Letter' },
  'us-legal': { w: 612, h: 1008, label: 'Legal' },
  'us-tabloid': { w: 792, h: 1224, label: 'Tabloid' },
  'us-executive': { w: 522, h: 756, label: 'Executive' },
  'iso-b5': { w: 498.9, h: 708.66, label: 'B5 (ISO)' },
  'jis-b5': { w: 515.91, h: 728.5, label: 'B5 (JIS)' },
  'newspaper-berliner': { w: 892.91, h: 1332.28, label: 'Berliner' },
  'newspaper-compact': { w: 793.7, h: 1218.9, label: 'Compact' },
  'presentation-16-9': { w: 841.89, h: 473.56, label: 'Presentation 16:9' },
  'eu-business-card': { w: 240.94, h: 155.91, label: 'Business Card (EU)' },
  'us-business-card': { w: 252, h: 144, label: 'Business Card (US)' },
  'custom': null,
};

export const deg2rad = d => (d * Math.PI) / 180;
export const rad2deg = r => (r * 180) / Math.PI;
/**
 * How far to move a w × h box's top-left corner so that turning it `deg` (clockwise) about that corner,
 * as the exported Typst does, lands where turning it about its centre does, as the canvas does.
 */
export function cornerShift(w, h, deg) {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return { dx: w / 2 - (c * w / 2 - s * h / 2), dy: h / 2 - (s * w / 2 + c * h / 2) };
}
