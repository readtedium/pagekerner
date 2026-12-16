/**
 * Run-preserving text editing.
 *
 * A paragraph is a sequence of runs, each with its own character attributes.
 * A plain textarea cannot represent that, so naively rewriting a paragraph as
 * one run destroys every font, weight, colour and style in it. These helpers
 * diff the edited text against the original and apply the change surgically to
 * the run list, so formatting survives ordinary typing, deleting and pasting.
 */

/** Concatenate a run list, remembering where each run sits. */
export function segmentRuns(runs) {
  const segments = [];
  let offset = 0;
  for (const run of runs || []) {
    const text = run.text ?? '';
    segments.push({ run, start: offset, end: offset + text.length });
    offset += text.length;
  }
  return { text: segments.length ? segments[segments.length - 1].end : 0, segments };
}

/**
 * Minimal edit script between two strings: a shared prefix, a shared suffix,
 * and one replaced middle. Covers typing, deleting and pasting at a single
 * place, which is what a textarea edit actually is.
 */
export function diffEdit(oldText, newText) {
  if (oldText === newText) return null;
  let start = 0;
  const oMax = oldText.length, nMax = newText.length;
  while (start < oMax && start < nMax && oldText[start] === newText[start]) start++;
  let endO = oMax, endN = nMax;
  while (endO > start && endN > start && oldText[endO - 1] === newText[endN - 1]) { endO--; endN--; }
  return { start, deleteCount: endO - start, insert: newText.slice(start, endN) };
}

/**
 * Apply an edit to a run list, keeping every run's attributes intact.
 *
 * Works on a flat character list tagged with the run that owns each character,
 * so deletions and insertions stay aligned with run boundaries no matter where
 * they fall. Inserted characters are attributed to the run at the caret and
 * merged into it, which keeps the run count stable for ordinary typing.
 */
export function applyEditToRuns(runs, edit) {
  const source = (runs || []).map(r => ({ ...r }));
  if (!edit) return source;

  // Flat list: one entry per character, tagged with its owning run index.
  const chars = [];
  source.forEach((run, ri) => {
    for (const ch of run.text ?? '') chars.push({ ch, ri });
  });

  const total = chars.length;
  const start = Math.max(0, Math.min(edit.start, total));
  const deleteCount = Math.max(0, Math.min(edit.deleteCount, total - start));

  // The run the caret sits in decides the inserted text's attributes. Map the
  // flat character index back to its owning run — not to a run index directly.
  const ownerAt = (i) => {
    if (!chars.length) return 0;
    const idx = Math.max(0, Math.min(i, chars.length - 1));
    return chars[idx].ri;
  };
  const hostRi = source.length ? ownerAt(start > 0 ? start - 1 : 0) : 0;

  chars.splice(start, deleteCount, ...[...edit.insert].map(ch => ({ ch, ri: hostRi, inserted: true })));

  if (!chars.length) {
    // Everything removed: keep one run so the block stays addressable.
    return source.length
      ? [{ ...source[0], text: '' }]
      : [{ id: newRunId(), text: '', charStyle: null, attrs: {} }];
  }

  // Regroup by owner, preserving text order within each run.
  const out = [];
  let current = null;
  for (const c of chars) {
    if (!current || current.ri !== c.ri) {
      const base = source[c.ri] || { id: newRunId(), charStyle: null, attrs: {} };
      current = { ...base, ri: c.ri, text: '' };
      out.push(current);
    }
    current.text += c.ch;
  }
  return out.map(({ ri, ...run }) => run);
}

let _n = 0;
const newRunId = () => `run_${Date.now().toString(36)}${(_n++).toString(36)}`;

/**
 * Rebuild a paragraph's runs from edited text while preserving formatting.
 * `prev` is the block before the edit; `prevText` is its runs concatenated.
 */
export function editParagraph(prev, prevText, newText) {
  const edit = diffEdit(prevText, newText);
  if (!edit) return prev;
  const runs = applyEditToRuns(prev.runs, edit);
  return { ...prev, runs: runs.length ? runs : [{ id: newRunId(), text: '', charStyle: null, attrs: {} }] };
}

/**
 * Split editor text into paragraphs the same way the textarea presents them,
 * and pair each with the block it came from so edits stay local.
 */
export function pairParagraphs(blocks, editorText) {
  const paras = editorText.split(/\n{2,}/);
  return paras.map((text, i) => ({ text, source: blocks[i] ?? null, index: i }));
}

/** Concatenated run text for a block, used as the diff baseline. */
export const blockText = (block) => (block?.runs || []).map(r => r.text ?? '').join('');

/**
 * Apply a character-attribute change to a character range within one
 * paragraph. Runs are split at the range boundaries so text outside the
 * selection keeps its formatting; `fn` mutates the attrs of every segment
 * falling inside [lo, hi). Returns a new block.
 */
export function applyAttrsRange(block, lo, hi, fn) {
  const runs = block.runs || [];
  const total = runs.reduce((n, r) => n + (r.text ?? '').length, 0);
  lo = Math.max(0, Math.min(lo, total));
  hi = Math.max(lo, Math.min(hi, total));
  if (lo === hi) return block; // Collapsed selection: nothing to change.
  const out = [];
  let pos = 0;
  for (const run of runs) {
    const text = run.text ?? '';
    const len = text.length;
    const s = pos, e = pos + len;
    pos = e;
    if (e <= lo || s >= hi) { out.push(run); continue; } // Entirely outside.
    const cutLo = Math.max(0, lo - s);
    const cutHi = Math.min(len, hi - s);
    let usedId = false;
    if (cutLo > 0) { out.push({ ...run, text: text.slice(0, cutLo) }); usedId = true; }
    const mid = { ...run, text: text.slice(cutLo, cutHi), attrs: { ...(run.attrs || {}) } };
    if (usedId) mid.id = newRunId();
    fn(mid.attrs);
    out.push(mid);
    if (cutHi < len) out.push({ ...run, id: newRunId(), text: text.slice(cutHi) });
  }
  return { ...block, runs: out };
}
/**
 * The span a double-click selects at `offset` (a caret position between characters).
 * A word is letters, digits and underscores, joined across an apostrophe or hyphen that sits between
 * word characters ("don't", "well-known"). Clicking in a run of spaces selects the whole run, and
 * clicking punctuation selects that one mark. Never includes the space after a word.
 */
export function wordRange(text, offset) {
  const n = text.length;
  if (!n) return { lo: 0, hi: 0 };
  const o = Math.max(0, Math.min(n, offset));
  const isWord = (i) => i >= 0 && i < n && /[\p{L}\p{N}_]/u.test(text[i]);
  const isSpace = (i) => i >= 0 && i < n && /\s/.test(text[i]);
  const joiner = (i) => i > 0 && i < n - 1 && /['\u2019\-\u2010]/.test(text[i]) && isWord(i - 1) && isWord(i + 1);
  const inWord = (i) => isWord(i) || joiner(i);
  // Prefer the character to the right of the caret, then the one to the left.
  let at = inWord(o) ? o : inWord(o - 1) ? o - 1 : -1;
  if (at >= 0) {
    let lo = at, hi = at + 1;
    while (lo > 0 && inWord(lo - 1)) lo--;
    while (hi < n && inWord(hi)) hi++;
    return { lo, hi };
  }
  // No word at the caret: a punctuation mark beside it wins over spaces (so a click on "," selects it).
  const isMark = (i) => i >= 0 && i < n && !isSpace(i) && !isWord(i);
  const mark = isMark(o) ? o : isMark(o - 1) ? o - 1 : -1;
  if (mark >= 0) return { lo: mark, hi: mark + 1 };
  let lo = isSpace(o) ? o : o - 1, hi = lo + 1;
  while (lo > 0 && isSpace(lo - 1)) lo--;
  while (hi < n && isSpace(hi)) hi++;
  return { lo, hi };
}

const isWordish = (text, i) => /[\p{L}\p{N}_]/u.test(text[i]);

/** Ctrl+Left: the start of the word at or before `offset` (skipping spaces and punctuation first). */
export function wordLeft(text, offset) {
  let i = Math.max(0, Math.min(text.length, offset));
  while (i > 0 && !isWordish(text, i - 1)) i--;
  while (i > 0 && isWordish(text, i - 1)) i--;
  return i;
}

/** Ctrl+Right: the end of the word at or after `offset`. */
export function wordRight(text, offset) {
  const n = text.length;
  let i = Math.max(0, Math.min(n, offset));
  while (i < n && !isWordish(text, i)) i++;
  while (i < n && isWordish(text, i)) i++;
  return i;
}

/**
 * The runs covering characters [from, to) of a paragraph, formatting intact. Never empty: a paragraph
 * with no text still needs a run to say what typing into it looks like.
 */
export function sliceRuns(runs, from, to = Infinity) {
  const out = [];
  let pos = 0, near = runs?.[0];
  for (const run of runs || []) {
    const text = run.text || '', a = Math.max(from - pos, 0), z = Math.min(to - pos, text.length);
    if (pos < from) near = run;
    pos += text.length;
    if (z > a) out.push({ ...run, attrs: { ...run.attrs }, text: text.slice(a, z) });
  }
  return out.length ? out : [{ charStyle: null, ...near, attrs: { ...near?.attrs }, text: '' }];
}
