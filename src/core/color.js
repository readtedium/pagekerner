/**
 * Color model: RGB / CMYK / Lab / spot / registration, with conversion and
 * Typst emission. CMYK is stored as 0..100 percentages, as page-layout tools do.
 *
 * Typst supports rgb(), cmyk(), luma(), oklab(), oklch(), color.linear-rgb(),
 * color.map presets and gradients/tilings — so CMYK survives export natively.
 */
import { clamp, round } from './units.js';

export function rgb(r, g, b) { return { space: 'rgb', r, g, b }; }
export function cmyk(c, m, y, k) { return { space: 'cmyk', c, m, y, k }; }
export function luma(l) { return { space: 'gray', l }; }
export function spot(name, alt, tint = 100) { return { space: 'spot', name, alt, tint }; }
export const NONE = { space: 'none' };
export const REGISTRATION = { space: 'registration' };

export function hexToRgb(hex) {
  let h = String(hex).replace('#', '').trim();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (h.length === 8) h = h.slice(0, 6);
  const n = parseInt(h, 16);
  if (!isFinite(n)) return rgb(0, 0, 0);
  return rgb((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

export function rgbToHex(c) {
  const p = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${p(c.r)}${p(c.g)}${p(c.b)}`;
}

/** Naive device CMYK->RGB (no ICC profile); adequate for on-screen proofing. */
export function cmykToRgb(c) {
  const C = c.c / 100, M = c.m / 100, Y = c.y / 100, K = c.k / 100;
  return rgb(255 * (1 - C) * (1 - K), 255 * (1 - M) * (1 - K), 255 * (1 - Y) * (1 - K));
}

export function rgbToCmyk(c) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const k = 1 - Math.max(r, g, b);
  if (k >= 0.9999) return cmyk(0, 0, 0, 100);
  return cmyk(
    round(((1 - r - k) / (1 - k)) * 100, 2),
    round(((1 - g - k) / (1 - k)) * 100, 2),
    round(((1 - b - k) / (1 - k)) * 100, 2),
    round(k * 100, 2),
  );
}

export function rgbToHsl(c) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  const l = (mx + mn) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgb(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgb(f(0) * 255, f(8) * 255, f(4) * 255);
}

/** Resolve any color to display RGB (spots use their alternate). */
export function toRgb(color) {
  if (!color || color.space === 'none') return null;
  switch (color.space) {
    case 'rgb': return color;
    case 'cmyk': return cmykToRgb(color);
    case 'gray': return rgb(color.l * 2.55, color.l * 2.55, color.l * 2.55);
    case 'spot': { const base = toRgb(color.alt) || rgb(0, 0, 0); const t = color.tint / 100;
      return rgb(255 + (base.r - 255) * t, 255 + (base.g - 255) * t, 255 + (base.b - 255) * t); }
    case 'registration': return rgb(0, 0, 0);
    default: return rgb(0, 0, 0);
  }
}

export function cssColor(color, alpha = 1) {
  const c = toRgb(color);
  if (!c) return 'transparent';
  alpha *= color.a ?? 1;
  const p = v => clamp(Math.round(v), 0, 255);
  return alpha >= 1 ? `rgb(${p(c.r)},${p(c.g)},${p(c.b)})` : `rgba(${p(c.r)},${p(c.g)},${p(c.b)},${alpha})`;
}

/** Apply a tint percentage (swatch tint) to any color. */
export function withTint(color, tint) {
  if (!color || color.space === 'none' || tint >= 100) return color;
  if (color.space === 'cmyk') return cmyk(color.c * tint / 100, color.m * tint / 100, color.y * tint / 100, color.k * tint / 100);
  if (color.space === 'spot') return { ...color, tint: color.tint * tint / 100 };
  const c = toRgb(color), t = tint / 100;
  return rgb(255 + (c.r - 255) * t, 255 + (c.g - 255) * t, 255 + (c.b - 255) * t);
}

/** Typst color expression. Spots degrade to their alternate + a comment. */
export function typColor(color) {
  if (color && color.a < 1) return `${typColor({ ...color, a: 1 })}.transparentize(${round((1 - color.a) * 100, 2)}%)`;
  if (!color || color.space === 'none') return 'none';
  switch (color.space) {
    case 'rgb': {
      const c = toRgb(color);
      return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
    }
    case 'cmyk': return `cmyk(${round(color.c, 2)}%, ${round(color.m, 2)}%, ${round(color.y, 2)}%, ${round(color.k, 2)}%)`;
    case 'gray': {
      // Typst reads a decimal as a fraction of white (so 40.01 is white): whole steps, else a percentage.
      const step = color.l * 2.55;
      return Math.abs(step - Math.round(step)) < 0.02 ? `luma(${Math.round(step)})` : `luma(${round(color.l, 2)}%)`;
    }
    case 'spot': return typColor(withTint(color.alt, color.tint));
    case 'registration': return 'cmyk(100%, 100%, 100%, 100%)';
    default: return 'black';
  }
}

/** Relative luminance for auto-contrast decisions. */
export function luminance(color) {
  const c = toRgb(color); if (!c) return 1;
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export function contrastRatio(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Default process swatches, matching common page-layout swatch sets. */
export function defaultSwatches() {
  return [
    { id: 'sw_none', name: 'None', color: NONE, kind: 'none' },
    { id: 'sw_reg', name: 'Registration', color: REGISTRATION, kind: 'registration' },
    { id: 'sw_paper', name: 'Paper', color: rgb(255, 255, 255), kind: 'process' },
    { id: 'sw_black', name: 'Black', color: cmyk(0, 0, 0, 100), kind: 'process' },
    { id: 'sw_cyan', name: 'Cyan', color: cmyk(100, 0, 0, 0), kind: 'process' },
    { id: 'sw_mag', name: 'Magenta', color: cmyk(0, 100, 0, 0), kind: 'process' },
    { id: 'sw_yel', name: 'Yellow', color: cmyk(0, 0, 100, 0), kind: 'process' },
    { id: 'sw_red', name: 'Red', color: cmyk(0, 100, 100, 0), kind: 'process' },
    { id: 'sw_green', name: 'Green', color: cmyk(100, 0, 100, 0), kind: 'process' },
    { id: 'sw_blue', name: 'Blue', color: cmyk(100, 100, 0, 0), kind: 'process' },
    { id: 'sw_rich', name: 'Rich Black', color: cmyk(60, 40, 40, 100), kind: 'process' },
    { id: 'sw_accent', name: 'Accent', color: hexToRgb('#4c8dff'), kind: 'process' },
  ];
}

/** Gradient definition -> Typst. Supports linear/radial/conic + relative coords. */
export function typGradient(g) {
  const stops = g.stops.map(s => `(${typColor(s.color)}, ${round(s.at * 100, 3)}%)`).join(', ');
  if (g.type === 'radial') {
    return `gradient.radial(${stops})`;
  }
  if (g.type === 'conic') {
    return `gradient.conic(angle: ${round(g.angle ?? 0, 3)}deg, ${stops})`;
  }
  return `gradient.linear(angle: ${round(g.angle ?? 0, 3)}deg, ${stops})`;
}

/** CSS gradient for canvas/UI painting. */
export function cssGradient(g) {
  const stops = g.stops.map(s => `${cssColor(s.color)} ${round(s.at * 100, 2)}%`).join(', ');
  if (g.type === 'radial') return `radial-gradient(circle, ${stops})`;
  if (g.type === 'conic') return `conic-gradient(from ${g.angle ?? 0}deg, ${stops})`;
  return `linear-gradient(${(g.angle ?? 0) + 90}deg, ${stops})`;
}

export function makeGradient(type = 'linear', angle = 0, from = rgb(255, 255, 255), to = rgb(0, 0, 0)) {
  return { type, angle, stops: [{ at: 0, color: from }, { at: 1, color: to }] };
}