/** Unit tests for run-preserving text surgery. */
import { diffEdit, applyEditToRuns, editParagraph, blockText, segmentRuns, applyAttrsRange, wordRange, wordLeft, wordRight } from '../src/core/textedit.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

const mk = (...specs) => specs.map(([text, attrs], i) => ({ id: 'r' + i, text, charStyle: null, attrs }));

console.log('── diffEdit ──');
ok('no change', diffEdit('abc', 'abc') === null);
ok('append', JSON.stringify(diffEdit('abc', 'abcd')) === JSON.stringify({ start: 3, deleteCount: 0, insert: 'd' }), JSON.stringify(diffEdit('abc', 'abcd')));
ok('delete middle', JSON.stringify(diffEdit('abcde', 'abde')) === JSON.stringify({ start: 2, deleteCount: 1, insert: '' }));
ok('replace middle', JSON.stringify(diffEdit('abcde', 'abXde')) === JSON.stringify({ start: 2, deleteCount: 1, insert: 'X' }));
ok('whole replace', JSON.stringify(diffEdit('abc', 'xyz')) === JSON.stringify({ start: 0, deleteCount: 3, insert: 'xyz' }));

console.log('── applyEditToRuns preserves attributes ──');
const runs = mk(
  ['Mixed formatting ', { weight: 700 }],
  ['sits comfortably beside ', {}],
  ['italic passages', { style: 'italic' }],
);
const before = blockText({ runs });
const edited = applyEditToRuns(runs, diffEdit(before, before + '!'));
ok('text appended', blockText({ runs: edited }) === before + '!');
ok('run count kept', edited.length === 3, `got ${edited.length}`);
ok('bold run intact', edited[0].attrs.weight === 700);
ok('italic run intact', edited[2].attrs.style === 'italic');
ok('append lands in last run', edited[2].text.endsWith('!'), edited[2].text);

console.log('── delete inside one run ──');
const d2 = applyEditToRuns(runs, diffEdit(before, before.replace('comfortably', 'comftbly')));
ok('delete applied', blockText({ runs: d2 }) === before.replace('comfortably', 'comftbly'));
ok('attrs survive delete', d2[1].attrs !== undefined && d2.length === 3);

console.log('── delete across a run boundary ──');
// Remove the trailing space of run 0 and the leading char of run 1.
const cut = before.slice(0, 17) + before.slice(18);
const d3 = applyEditToRuns(runs, diffEdit(before, cut));
ok('cross-boundary text', blockText({ runs: d3 }) === cut, blockText({ runs: d3 }));
ok('bold still bold', d3.some(r => r.attrs.weight === 700));

console.log('── insert at a boundary inherits host attributes ──');
const atBoundary = before.slice(0, 17) + 'Z' + before.slice(17);
const d4 = applyEditToRuns(runs, diffEdit(before, atBoundary));
ok('insert applied', blockText({ runs: d4 }) === atBoundary);

console.log('── editParagraph keeps the block shape ──');
const block = { id: 'b', paraStyle: 'ps', paraOverrides: { align: 'justify' }, runs };
const out = editParagraph(block, before, before + ' end.');
ok('paraOverrides kept', out.paraOverrides.align === 'justify');
ok('runs kept', out.runs.length === 3);
ok('bold kept', out.runs[0].attrs.weight === 700);
ok('text updated', blockText(out) === before + ' end.');

console.log('── empty and degenerate cases ──');
ok('empty runs', applyEditToRuns([], diffEdit('', 'hi')).length === 1);
ok('clear everything', applyEditToRuns(runs, diffEdit(before, '')).every(r => !r.text));

console.log('── applyAttrsRange splits at selection boundaries ──');
{
  const block = { id: 'b', paraStyle: 'ps', runs: mk(
    ['Mixed formatting ', { weight: 700 }],
    ['sits comfortably beside ', {}],
    ['italic passages', { style: 'italic' }],
  )};
  const text = blockText(block);
  // Recolour characters 18..38 (inside the middle run).
  const out = applyAttrsRange(block, 18, 38, a => { a.fill = 'red'; });
  const flat = [];
  for (const r of out.runs) for (let i = 0; i < r.text.length; i++) flat.push({ ch: r.text[i], fill: r.attrs.fill, weight: r.attrs.weight, style: r.attrs.style });
  ok('text unchanged', flat.map(x => x.ch).join('') === text);
  ok('selection recoloured', flat.slice(18, 38).every(x => x.fill === 'red'));
  ok('bold run untouched', flat.slice(0, 17).every(x => x.weight === 700 && !x.fill));
  ok('italic run untouched', flat.slice(41).every(x => x.style === 'italic' && !x.fill));
  ok('collapsed selection is a no-op', applyAttrsRange(block, 20, 20, a => { a.fill = 'red'; }) === block);
  // Run ids stay unique after a split.
  const ids = out.runs.map(r => r.id);
  ok('run ids unique', new Set(ids).size === ids.length);
}

console.log('── wordRange (double-click) ──');
{
  const T = 'The quick, brown fox  jumps';          // 0..27
  const w = (o, t = T) => { const r = wordRange(t, o); return t.slice(r.lo, r.hi); };
  ok('middle of a word', w(6) === 'quick', w(6));
  ok('start of a word (caret before it)', w(4) === 'quick', w(4));
  ok('end of a word (caret after it)', w(9) === 'quick', w(9));
  ok('the first word', w(0) === 'The' && w(3) === 'The');
  ok('the last word, caret at the very end', w(27) === 'jumps', w(27));
  ok('never includes the space after a word', !w(9).includes(' '));
  ok('a comma is its own selection', w(10) === ',' , JSON.stringify(w(10)));
  ok('a run of spaces is selected whole', w(21) === '  ', JSON.stringify(w(21)));
  ok('apostrophe inside a word stays in it', w(4, "I don't know") === "don't", w(4, "I don't know"));
  ok('typographic apostrophe too', w(4, 'I don\u2019t know') === 'don\u2019t');
  ok('hyphen between letters joins a compound', w(8, 'a well-known fact') === 'well-known', w(8, 'a well-known fact'));
  ok('a dash with spaces around it does not', w(2, 'a - b') === ' ' || w(2, 'a - b') === '-', JSON.stringify(w(2, 'a - b')));
  ok('digits and accented letters are word characters', w(2, 'caf\u00e9 42') === 'caf\u00e9' && w(7, 'caf\u00e9 42') === '42');
  ok('empty text', JSON.stringify(wordRange('', 0)) === JSON.stringify({ lo: 0, hi: 0 }));
  ok('offsets outside the text are clamped', w(-5) === 'The' && w(999) === 'jumps');
  ok('a lone character', w(0, 'x') === 'x' && w(1, 'x') === 'x');
  ok('quotes around a word are not part of it', w(2, '\u201chello\u201d') === 'hello');
}

console.log('── wordLeft / wordRight (Ctrl+arrows) ──');
{
  const T = 'The quick, brown  fox';
  ok('Right from the start: end of the first word', wordRight(T, 0) === 3);
  ok('Right again: end of the next word, skipping the space', wordRight(T, 3) === 9);
  ok('Right skips punctuation and spaces', wordRight(T, 9) === 16, String(wordRight(T, 9)));
  ok('Right at the end stays put', wordRight(T, T.length) === T.length);
  ok('Left from the end: start of the last word', wordLeft(T, T.length) === 18);
  ok('Left from a word start: start of the previous word', wordLeft(T, 10) === 4, String(wordLeft(T, 10)));
  ok('Left from mid-word: start of that word', wordLeft(T, 6) === 4);
  ok('Left at the start stays put', wordLeft(T, 0) === 0);
  ok('empty text', wordLeft('', 0) === 0 && wordRight('', 0) === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);