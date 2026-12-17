/**
 * The numbers in a Typst program that are worth turning: top-level constants, the settings of the
 * document's own functions, and the values passed to them. Each knob remembers where its number is, so
 * changing it edits the code, which stays the source of truth.
 */
const NUM = String.raw`(-?\d+(?:\.\d+)?)(pt|mm|cm|in|em|fr|%|deg)?(?![\w.])`;

/** Comments and strings blanked out, so their contents are never taken for code. Offsets are unchanged. */
const blank = (code) => code.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length));

function closing(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && !--depth) return i;
  }
  return -1;
}

export function findKnobs(code) {
  const s = blank(code), knobs = [], functions = new Set(), heads = [];
  const lineOf = (at) => s.slice(0, at).split('\n').length;
  const add = (group, name, at, num, unit, line) => knobs.push({ group, name, at, length: num.length, value: Number(num), unit: unit || '', line });
  const named = (from, to, group, line) => {
    const rx = new RegExp(String.raw`([A-Za-z][\w-]*)\s*:\s*${NUM}(?=\s*[,)])`, 'g');
    rx.lastIndex = from;
    for (let m; (m = rx.exec(s)) && m.index < to;) {
      if (m[1] === 'seed') continue;
      add(group, m[1], m.index + m[0].length - m[2].length - (m[3] || '').length, m[2], m[3], line);
    }
  };

  // #let name = 12mm  |  luma(9)
  for (const m of s.matchAll(new RegExp(String.raw`^#let\s+([A-Za-z][\w-]*)\s*=\s*(?:luma\(\s*)?${NUM}\s*\)?[ \t]*$`, 'gm'))) {
    add('Constants', m[1], m.index + m[0].indexOf(m[2], m[0].indexOf('=')), m[2], m[3], lineOf(m.index));
  }
  // #let f(a, key: 12) = …
  for (const m of s.matchAll(/#let\s+([A-Za-z][\w-]*)\(/g)) {
    const open = m.index + m[0].length - 1, close = closing(s, open);
    if (close < 0) continue;
    functions.add(m[1]);
    heads.push([open, close]);
    named(open, close + 1, `${m[1]} · defaults`, lineOf(m.index));
  }
  // f(key: 12) calls of those functions
  for (const m of s.matchAll(/(?<![\w-])([A-Za-z][\w-]*)\(/g)) {
    const open = m.index + m[0].length - 1;
    if (!functions.has(m[1]) || heads.some(([a]) => a === open)) continue;
    const close = closing(s, open);
    if (close > 0) named(open, close + 1, `${m[1]} · line ${lineOf(m.index)}`, lineOf(m.index));
  }
  // A call inside another's arguments would list the inner call's settings twice.
  const seen = new Set();
  return knobs.filter(k => !seen.has(k.at) && seen.add(k.at));
}

export const turnKnob = (code, knob, value) => code.slice(0, knob.at) + String(value) + code.slice(knob.at + knob.length);
