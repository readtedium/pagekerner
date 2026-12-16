/**
 * Lightweight Typst-math preview renderer for the canvas.
 *
 * This is a *preview*, not a typesetter: the export always emits the original
 * math source so Typst does the real layout. It handles the common constructs
 * (fractions, sub/superscripts, roots, Greek names, operators, grouping) well
 * enough that the frame reads like the finished equation instead of raw code.
 */
import { Fonts } from './fonts.js';

const SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ',
  psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
  Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', div: '÷', pm: '±', mp: '∓', cdot: '·', ast: '∗', star: '⋆',
  leq: '≤', geq: '≥', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', propto: '∝',
  infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', in: '∈',
  subset: '⊂', supset: '⊃', cup: '∪', cap: '∩', emptyset: '∅',
  rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐',
  sum: '∑', prod: '∏', integral: '∫', iint: '∬', oint: '∮', sqrt: '√',
  angle: '∠', perp: '⊥', parallel: '∥', degree: '°', dots: '…', ldots: '…', cdots: '⋯',
  quad: '\u2003', qquad: '\u2003\u2003', dif: 'd', percent: '%',
};

const MATH_FONT = 'Libertinus Serif';

/** Tokenise math source into a simple tree. */
export function parse(src) {
  let i = 0;
  const s = src;

  /**
   * Parse one operand for `/`, `_` or `^`. A run of letters is a single
   * identifier (so `V_i` is V with subscript i, and `times` stays one word);
   * digits form a number; brackets/braces form a group.
   */
  function parseAtom() {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) return null;
    const ch = s[i];
    if (ch === '{') { i++; const g = { t: 'group', kids: parseGroup('}') }; if (s[i] === '}') i++; return g; }
    if (ch === '(') { i++; const g = { t: 'group', paren: true, kids: parseGroup(')') }; if (s[i] === ')') i++; return g; }
    if (/[A-Za-z]/.test(ch)) {
      let name = '';
      while (i < s.length && /[A-Za-z]/.test(s[i])) name += s[i++];
      return wordNode(name);
    }
    if (/[0-9]/.test(ch)) {
      let num = '';
      while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
      return { t: 'sym', v: num, upright: true };
    }
    i++;
    return { t: 'sym', v: ch, upright: '+-=<>|,;:!%'.includes(ch) };
  }

  function wordNode(name) {
    if (SYMBOLS[name]) return { t: 'sym', v: SYMBOLS[name], upright: name === 'dif' || name === 'percent' };
    if (FUNCTIONS.includes(name)) return { t: 'text', v: name };
    if (name.length > 1) {
      // Unknown multi-letter word: treat as separate italic variables.
      return { t: 'group', kids: [...name].map(c => ({ t: 'sym', v: c, italic: true })) };
    }
    return { t: 'sym', v: name, italic: true };
  }

  /** Attach a sub/superscript to the previous node, merging when both exist. */
  function attachScript(nodes, kind, arg) {
    const prev = nodes.pop();
    if (!prev) { nodes.push({ t: kind, base: { t: 'sym', v: '' }, arg }); return; }
    if (prev.t === 'scripts') { prev[kind] = arg; nodes.push(prev); return; }
    if (prev.t === 'sub' || prev.t === 'sup') {
      const merged = { t: 'scripts', base: prev.base };
      merged[prev.t] = prev.arg;
      merged[kind] = arg;
      nodes.push(merged);
      return;
    }
    nodes.push({ t: kind, base: prev, arg });
  }

  function parseGroup(stopChars) {
    const nodes = [];
    while (i < s.length) {
      const ch = s[i];
      if (stopChars && stopChars.includes(ch)) break;
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"' ) {
        i++; let txt = '';
        while (i < s.length && s[i] !== '"') txt += s[i++];
        if (s[i] === '"') i++;
        nodes.push({ t: 'text', v: txt });
        continue;
      }
      if (ch === '_' || ch === '^') {
        i++;
        const arg = parseAtom() || { t: 'sym', v: '' };
        attachScript(nodes, ch === '_' ? 'sub' : 'sup', arg);
        continue;
      }
      if (ch === '/') {
        i++;
        // The numerator is the preceding operand only.
        const num = nodes.pop() || { t: 'sym', v: '' };
        let den = parseAtom() || { t: 'sym', v: '' };
        // A script immediately after the denominator belongs to the
        // denominator, not to the fraction: `a / b_c` is a/(b_c).
        while (i < s.length && (s[i] === '_' || s[i] === '^')) {
          const kind = s[i] === '_' ? 'sub' : 'sup';
          i++;
          const arg = parseAtom() || { t: 'sym', v: '' };
          const holder = [den];
          attachScript(holder, kind, arg);
          den = holder[0];
        }
        nodes.push({ t: 'frac', num, den });
        continue;
      }
      const atom = parseAtom();
      if (!atom) break;
      nodes.push(atom);
    }
    return nodes;
  }

  return parseGroup(null);
}

const FUNCTIONS = ['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'det', 'dim', 'ker', 'deg', 'arg', 'gcd'];

/** Measure + layout a node tree at a given size. Returns {w, ascent, descent, draw}. */
function layout(nodes, size) {
  const parts = nodes.map(n => layoutNode(n, size));
  const w = parts.reduce((a, p) => a + p.w, 0);
  const ascent = Math.max(0, ...parts.map(p => p.ascent));
  const descent = Math.max(0, ...parts.map(p => p.descent));
  return {
    w, ascent, descent,
    draw(ctx, x, y) { let cx = x; for (const p of parts) { p.draw(ctx, cx, y); cx += p.w; } },
  };
}

function metrics(size, italic = false) {
  return Fonts.metrics(MATH_FONT, size, 400, italic ? 'italic' : 'normal');
}

function textWidth(v, size, italic, upright) {
  return Fonts.measure(v, MATH_FONT, size, 400, italic && !upright ? 'italic' : 'normal');
}

function layoutNode(n, size) {
  switch (n.t) {
    case 'sym':
    case 'text':
    case 'ident': {
      const italic = n.t === 'sym' ? !!n.italic : n.t === 'ident';
      const v = n.v;
      const w = textWidth(v, size, italic, n.upright);
      const m = metrics(size, italic);
      const asc = /[0-9A-Zα-ωΑ-Ω∑∏∫√]/.test(v) ? m.capHeight : m.xHeight;
      return {
        w: w + (n.t === 'sym' && '+-=<>≤≥≠≈×÷±'.includes(v) ? size * 0.28 : 0),
        ascent: asc, descent: Math.max(0, -m.descent) * 0.4,
        draw(ctx, x, y) {
          ctx.font = `${italic && !n.upright ? 'italic ' : ''}${size}px "${MATH_FONT}", serif`;
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(v, x + (n.t === 'sym' && '+-=<>≤≥≠≈×÷±'.includes(v) ? size * 0.14 : 0), y);
        },
      };
    }
    case 'group': {
      const inner = layout(n.kids, size);
      if (!n.paren) return inner;
      const m = metrics(size);
      const pw = textWidth('(', size, false, true);
      // Delimiters grow to cover the content and centre on the math axis.
      const axis = m.xHeight * 0.5;
      const halfNeeded = Math.max(inner.ascent - axis, inner.descent + axis, m.capHeight * 0.55);
      const naturalHalf = m.capHeight * 0.55;
      const scale = Math.max(1, halfNeeded / naturalHalf);
      return {
        w: inner.w + pw * 2,
        ascent: Math.max(inner.ascent, axis + halfNeeded),
        descent: Math.max(inner.descent, halfNeeded - axis),
        draw(ctx, x, y) {
          const glyph = (ch, gx) => {
            ctx.save();
            ctx.font = `${size}px "${MATH_FONT}", serif`;
            ctx.textBaseline = 'alphabetic';
            // Scale vertically about the axis so the bracket stays centred.
            ctx.translate(gx, y - axis);
            ctx.scale(1, scale);
            ctx.fillText(ch, 0, axis);
            ctx.restore();
          };
          glyph('(', x);
          inner.draw(ctx, x + pw, y);
          glyph(')', x + pw + inner.w);
        },
      };
    }
    case 'frac': {
      const num = layoutNode(n.num, size * 0.85);
      const den = layoutNode(n.den, size * 0.85);
      const w = Math.max(num.w, den.w) + size * 0.3;
      const m = metrics(size);
      // The bar sits on the math axis (about half the x-height above baseline).
      const axis = m.xHeight * 0.5;
      const gap = size * 0.2;
      // Numerator baseline is far enough above the axis that its *descender*
      // clears the bar; denominator baseline is below by its own ascent.
      const numShift = axis + gap + num.descent;   // draw at y - numShift
      const denShift = -axis + gap + den.ascent;   // draw at y + denShift
      return {
        w,
        ascent: numShift + num.ascent,
        descent: denShift + den.descent,
        draw(ctx, x, y) {
          num.draw(ctx, x + (w - num.w) / 2, y - numShift);
          den.draw(ctx, x + (w - den.w) / 2, y + denShift);
          ctx.save();
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = Math.max(0.4, size * 0.05);
          ctx.beginPath();
          ctx.moveTo(x + size * 0.08, y - axis);
          ctx.lineTo(x + w - size * 0.08, y - axis);
          ctx.stroke();
          ctx.restore();
        },
      };
    }
    case 'sub':
    case 'sup': {
      const base = layoutNode(n.base, size);
      const arg = layoutNode(n.arg, size * 0.7);
      const m = metrics(size);
      const shift = n.t === 'sub' ? m.xHeight * 0.28 : -(m.capHeight * 0.52);
      return {
        w: base.w + arg.w + size * 0.03,
        ascent: Math.max(base.ascent, -shift + arg.ascent),
        descent: Math.max(base.descent, shift + arg.descent),
        draw(ctx, x, y) {
          base.draw(ctx, x, y);
          arg.draw(ctx, x + base.w + size * 0.02, y + shift);
        },
      };
    }
    case 'scripts': {
      // Both a subscript and a superscript on the same base: stack them.
      const base = layoutNode(n.base, size);
      const sub = n.sub ? layoutNode(n.sub, size * 0.7) : null;
      const sup = n.sup ? layoutNode(n.sup, size * 0.7) : null;
      const m = metrics(size);
      const subShift = m.xHeight * 0.28;
      const supShift = -(m.capHeight * 0.52);
      const argW = Math.max(sub?.w || 0, sup?.w || 0);
      return {
        w: base.w + argW + size * 0.03,
        ascent: Math.max(base.ascent, sup ? -supShift + sup.ascent : 0),
        descent: Math.max(base.descent, sub ? subShift + sub.descent : 0),
        draw(ctx, x, y) {
          base.draw(ctx, x, y);
          if (sup) sup.draw(ctx, x + base.w + size * 0.02, y + supShift);
          if (sub) sub.draw(ctx, x + base.w + size * 0.02, y + subShift);
        },
      };
    }
    default:
      return { w: 0, ascent: 0, descent: 0, draw() {} };
  }
}

/**
 * Draw a math preview inside a frame rect, scaled to fit.
 * Returns true if it rendered, false if the source could not be parsed.
 */
export function drawMathPreview(ctx, source, rect, { color = '#111', padding = 4 } = {}) {
  try {
    const cleaned = String(source || '').replace(/^\$+|\$+$/g, '').trim();
    if (!cleaned) return false;
    const tree = parse(cleaned);
    if (!tree.length) return false;
    const baseSize = 11;
    const box = layout(tree, baseSize);
    if (!isFinite(box.w) || box.w <= 0) return false;
    const availW = Math.max(1, rect.w - padding * 2);
    const availH = Math.max(1, rect.h - padding * 2);
    const naturalH = box.ascent + box.descent || baseSize;
    const scale = Math.min(availW / box.w, availH / naturalH, 2.2);
    ctx.save();
    ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
    ctx.fillStyle = color;
    const cx = rect.x + (rect.w - box.w * scale) / 2;
    const cy = rect.y + (rect.h - naturalH * scale) / 2 + box.ascent * scale;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    box.draw(ctx, 0, 0);
    ctx.restore();
    return true;
  } catch {
    return false;
  }
}