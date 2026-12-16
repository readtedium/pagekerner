/** Compare editor layout against the real Typst output for the sample document. */
import { readFileSync, writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { ROOT as root } from '../env.mjs';
globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => {
  const b = readFileSync(root + u);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
};
const F = await import(pathToFileURL(root + 'src/render/fonts.js'));
await F.Fonts.load();
const C = await import(pathToFileURL(root + 'src/render/compose.js'));
const D = await import(pathToFileURL(root + 'src/doc/document.js'));

// Recreate the sample's first text frame exactly as app.loadSample does.
const doc = new D.Document();
const psBase = doc.data.paraStyles[0];
psBase.attrs = { align: 'justify', leading: 0.65, spaceAfter: 6 };
const psHead = { id: 'psH', name: 'Heading 1', basedOn: null, attrs: { align: 'left', outlineLevel: 1, spaceBefore: 0, spaceAfter: 8, leading: 0.4 } };
doc.data.paraStyles.push(psHead);

const story = {
  id: 's1', frameChain: ['f1'],
  blocks: [{
    id: 'b1', paraStyle: 'psH', paraOverrides: {},
    runs: [{ id: 'r1', text: 'Quarterly Review', charStyle: null, attrs: { font: 'Work Sans', size: 26, weight: 700 } }],
  }],
};
const items = C.buildItems(doc, story);
console.log('para resolved:', JSON.stringify(items[0].para.align), 'leading', items[0].para.leading, 'outline', items[0].para.outlineLevel);
console.log('items:', items[0].items.map(i => `${i.kind}:${JSON.stringify(i.text)}:${(i.width ?? 0).toFixed(1)}`).join(' '));
const lines = C.composeParagraph(items[0], items[0].para, 483, { firstWidth: 483 });
console.log('lines:', lines.length);
for (const l of lines) {
  console.log(`  w=${l.width.toFixed(1)} ascent=${l.ascent.toFixed(2)} descent=${l.descent.toFixed(2)} leading=${l.leading.toFixed(2)} maxSize=${l.maxSize}`);
}
const m = F.Fonts.metrics('Work Sans', 26, 700, 'normal');
console.log('Work Sans 26 metrics:', JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(2) : v]))));

// Now the 2-column body: how many lines fit in h=260?
const body = {
  id: 's2', frameChain: ['f2'],
  blocks: [
    { id: 'h', paraStyle: 'psH', paraOverrides: { outlineLevel: 2, align: 'left', spaceAfter: 5 }, runs: [{ id: 'rh', text: 'Composing the paragraph', charStyle: null, attrs: { font: 'Work Sans', size: 12, weight: 700 } }] },
    { id: 'p1', paraStyle: psBase.id, paraOverrides: {}, runs: [{ id: 'r1', text: 'The arrangement of type involves selecting typefaces, point sizes, line lengths, line spacing and letter spacing. It also includes adjusting the space between pairs of letters and the overall colour of a block of text on the page. Good typography is largely invisible: the reader notices the meaning, not the machinery that carries it across the page.', charStyle: null, attrs: { font: 'Libertinus Serif', size: 10 } }] },
    { id: 'p2', paraStyle: psBase.id, paraOverrides: { firstIndent: 12 }, runs: [{ id: 'r2', text: 'Mixed formatting sits comfortably beside italic passages, small capitals, tracked labels and colour. Hyphenation and justification are computed with the same patterns and metrics Typst uses, so the exported document breaks identically.', charStyle: null, attrs: { font: 'Libertinus Serif', size: 10 } }] },
    { id: 'p3', paraStyle: psBase.id, paraOverrides: { firstIndent: 12 }, runs: [{ id: 'r3', text: 'Because the export is real Typst markup rather than a flattened picture, the resulting file stays editable, searchable and accessible — and can be re-typeset at any page size.', charStyle: null, attrs: { font: 'Libertinus Serif', size: 10 } }] },
  ],
};
const colW = (483 - 14) / 2;
console.log('\ncolumn width', colW.toFixed(2), 'frame height 260');
let total = 0;
for (const b of C.buildItems(doc, body)) {
  const ls = C.composeParagraph(b, b.para, colW, { firstWidth: colW - (b.para.firstIndent || 0) });
  const h = ls.reduce((a, l) => a + l.leading, 0) + (b.para.spaceAfter || 0);
  total += h;
  console.log(`  block ${b.blockIndex}: ${ls.length} lines, height ${h.toFixed(1)}, cumulative ${total.toFixed(1)}`);
}
console.log('total needed', total.toFixed(1), '-> fits per column?', total <= 260, '| needs', Math.ceil(total / 260), 'columns');