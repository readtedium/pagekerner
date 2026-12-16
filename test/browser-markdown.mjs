/** Markdown pasted into text, pasted onto the canvas and imported: styled, listed, paged, and the same in code and PDF. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';
import { execFileSync } from 'child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';

const b = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(APP_URL);
await p.waitForFunction(() => window.app?.doc && !document.getElementById('boot'));
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); cond ? pass++ : fail++; };

const MD = `# Field Notes

Markdown with **bold**, *italic*, a [link](https://typst.app) and \`code("x")\`.

## Lists

- first bullet
- second bullet, long enough that it has to wrap onto a second line in the frame so the hanging indent shows
  - nested bullet

1. one
2. two
3. three

> A quotation, set apart.

\`\`\`
for x in y:
    print("x")
\`\`\``;

const paste = async text => { await p.evaluate(t => navigator.clipboard.writeText(t), text); await p.keyboard.press('Control+v'); await p.waitForTimeout(600); };
const blocks = () => p.evaluate(() => app.doc.story(app.doc.findFrame(window.fid).frame.storyId).blocks.map(bl => {
  const para = app.doc.blockPara(bl);
  return { style: app.doc.paraStyle(bl.paraStyle).name, kind: para.bullet?.kind, left: para.leftIndent || 0, text: bl.runs.map(r => r.text).join(''), runs: bl.runs.map(r => [r.text, r.attrs]) };
}));

await p.evaluate(() => {
  app.doc.transaction('setup', () => {
    app.doc.addPage(1);
    const f = app.doc.makeFrame('text', { x: 80, y: 80, w: 300, h: 640 }, { layer: app.activeLayer, props: {} });
    app.doc.pages[2].frames.push(f);
    app.doc.story(f.storyId).blocks[0].runs = [{ id: 'r', text: 'BeforeAfter', charStyle: null, attrs: {} }];
    window.fid = f.id;
  });
  app.relayout();
  app.enterTextEdit(window.fid);
  app.caret = { blockIndex: 0, offset: 6 }; app.caretAnchor = { ...app.caret };
});
await paste(MD);
let s = await blocks();
ok(s[0].text === 'Before' && s.at(-1).text === 'After' && s[1].style === 'Heading 1' && s[1].text === 'Field Notes', 'pasting splits the paragraph and styles the heading', JSON.stringify(s.map(x => [x.style, x.text])));
const para = s[2];
ok(para.runs.some(([t, a]) => t === 'bold' && a.weight === 700) && para.runs.some(([t, a]) => t === 'italic' && a.style === 'italic') && para.runs.some(([, a]) => a.link === 'https://typst.app') && !para.text.includes('*'), 'bold, italic and links are formatting, not symbols', JSON.stringify(para.runs));
ok(s.filter(x => x.kind === 'bullet').length === 3 && s.filter(x => x.kind === 'number').length === 3 && s.find(x => x.text === 'nested bullet').left > 0, 'bullets, numbers and nesting', JSON.stringify(s.map(x => x.kind)));
ok(s.some(x => x.style === 'Block Quote') && s.some(x => x.style === 'Code' && x.text.includes('\n')), 'quote and code block have their styles');

const lay = await p.evaluate(() => {
  const f = app.doc.findFrame(window.fid).frame, L = app.renderer.layoutFor(f, app.editingPageLayout).lines;
  const second = L.map((l, i) => (l.marker ? i : -1)).filter(i => i >= 0)[1];
  return { markers: L.filter(l => l.marker).map(l => l.marker.text), x: [L[second].x, L[second + 1].x, f.x], overset: app.renderer.layoutFor(f, app.editingPageLayout).overset };
});
ok(JSON.stringify(lay.markers) === JSON.stringify(['•', '•', '•', '1.', '2.', '3.']), 'the canvas draws bullets and counts numbers', JSON.stringify(lay.markers));
ok(lay.x[0] === lay.x[1] && lay.x[0] > lay.x[2] + 6, 'wrapped list lines hang under the text', JSON.stringify(lay.x));
await p.screenshot({ path: (process.env.PK_SHOT || '/dev/null').replace(/$/, ''), type: 'png' }).catch(() => {});

await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
s = await blocks();
ok(s.length === 1 && s[0].text === 'BeforeAfter', 'one undo takes the whole paste back', JSON.stringify(s.map(x => x.text)));
await p.evaluate(() => { app.caret = { blockIndex: 0, offset: 11 }; app.caretAnchor = { ...app.caret }; });
await p.evaluate(t => navigator.clipboard.writeText(t), ' and **kept**'); await p.keyboard.press('Control+Shift+v'); await p.waitForTimeout(300);
s = await blocks();
ok(s.length === 1 && s[0].text === 'BeforeAfter and **kept**', 'Ctrl+Shift+V pastes the text as it is', JSON.stringify(s));
await p.evaluate(() => { app.caret = { blockIndex: 0, offset: 0 }; app.caretAnchor = { ...app.caret }; });
await paste('Some **strong** words. ');
s = await blocks();
ok(s.length === 1 && s[0].text.startsWith('Some strong words. Before'), 'a phrase with bold stays in its paragraph', JSON.stringify(s));

// onto the canvas: a long document gets its own pages
await p.evaluate(() => { app.exitTextEdit(); app.setSelection([]); });
const long = '# Long one\n\n' + Array.from({ length: 60 }, (_, i) => `## Part ${i + 1}\n\nParagraph ${i + 1} of a long document, with enough words to run across a few lines of the page and fill it up.\n\n1. alpha\n2. beta`).join('\n\n');
const before = await p.evaluate(() => app.doc.pages.length);
await paste(long);
const made = await p.evaluate(() => {
  const frames = app.doc.pages.flatMap(pg => pg.frames).filter(f => f.type === 'text');
  const stories = frames.map(f => app.doc.story(f.storyId)).filter(st => st.blocks.some(bl => bl.runs.some(r => /^(Long one|Part \d+|Paragraph \d+|alpha|beta)/.test(r.text))));
  return { pages: app.doc.pages.length, frames: stories.length,
    parts: stories.flatMap(st => st.blocks).filter(bl => /^Part /.test(bl.runs[0].text)).length,
    over: frames.filter(f => stories.includes(app.doc.story(f.storyId))).filter(f => app.renderer.layoutFor(f, { x: 0, y: 0 }).overset).length,
    stranded: stories.slice(0, -1).filter(st => app.doc.blockPara(st.blocks.at(-1)).outlineLevel).length };
});
ok(made.frames > 3 && made.pages > before && made.parts === 60 && made.over === 0, 'a long paste onto the canvas flows across new pages, all of it visible', JSON.stringify(made));
ok(made.stranded === 0, 'no heading is stranded at the foot of a page', JSON.stringify(made));

const rt = await p.evaluate(async md => {
  const E = await import('/src/export/typst.js'), P = await import('/src/edit/typst-parse.js'), D = await import('/src/doc/document.js');
  app.doc.transaction('again', () => app.doc.addPage(app.doc.pages.length - 1));
  app.goToPage?.(app.doc.pages.length - 1);
  await app.importMarkdown(md);
  const exp = d => new E.TypstExporter(d, { mode: 'layout' }).export().source;
  const src = exp(app.doc);
  const d = new D.Document(P.parseTypstSource(src, { preserved: app.doc.data }).data);
  const pick = doc => Object.values(doc.data.stories).flatMap(st => st.blocks).filter(bl => /for x in y|^three|^nested|^one$/.test(bl.runs.map(r => r.text).join('')))
    .map(bl => [bl.runs.map(r => r.text).join(''), doc.blockPara(bl).bullet?.kind || '', doc.paraStyle(bl.paraStyle).name]);
  let compiled = 'ok';
  try { await app.compilePdf({ mode: 'layout' }); } catch (e) { compiled = JSON.stringify(e.errors || e.message).slice(0, 300); }
  return { a: pick(app.doc), z: pick(d), start: /#enum\(start: 3,/.test(src), compiled };
}, MD);
ok(JSON.stringify([...new Set(rt.a.map(String))].sort()) === JSON.stringify([...new Set(rt.z.map(String))].sort()), 'lists, code and styles survive the code view', JSON.stringify(rt));
ok(rt.start, 'numbered items export with their numbers');
ok(rt.compiled === 'ok', 'Typst compiles it', rt.compiled);
// line positions: what the canvas lays out against what the compiled PDF sets
const both = await p.evaluate(async md => {
  app.setDocument(app.doc.constructor.blank({ paper: 'a5', title: 'parity' })); app.relayout();
  await app.importMarkdown(md);
  const f = app.doc.pages[0].frames[0];
  const canvas = app.renderer.layoutFor(f, { x: 0, y: 0 }).lines.map(l => ({ word: l.items[0].text, base: l.y }));
  const r = await app.compilePdf({ mode: 'layout' });
  return { canvas, pdf: Array.from(r.pdf) };
}, MD);
let words = null;
const dir = mkdtempSync(tmpdir() + '/pk-md-');
try {
  writeFileSync(dir + '/a.pdf', Buffer.from(both.pdf));
  const html = execFileSync('pdftotext', ['-bbox', dir + '/a.pdf', '-'], { encoding: 'utf8' });
  words = [...html.matchAll(/<word xMin="[\d.]+" yMin="[\d.]+" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)</g)].map(m => ({ bottom: +m[1], text: m[2] }));
} catch (e) { console.log('SKIP  line positions against the PDF (needs pdftotext)'); }
rmSync(dir, { recursive: true, force: true });
if (words) {
  // yMax is the baseline plus the font's descent, so compare distances from one body line to the next of the same size.
  const marks = ['first', 'second', 'nested', 'one', 'two', 'three'];
  const c = marks.map(w => both.canvas.find(l => l.word.startsWith(w === 'second' ? 'sec' : w))?.base);
  const d = marks.map(w => words.find(x => x.text === w)?.bottom);
  const drift = marks.slice(1).map((_, i) => Math.abs((c[i + 1] - c[0]) - (d[i + 1] - d[0])));
  ok(drift.every(x => x < 0.5), 'the PDF spaces paragraphs as the canvas does', JSON.stringify({ c, d, drift }));
  const head = words.find(x => x.text === 'Field'), lists = words.find(x => x.text === 'Lists'), first = words.find(x => x.text === 'first');
  const line = w => both.canvas.find(l => l.word.startsWith(w)).base;
  ok(head && lists && Math.abs((lists.bottom - head.bottom) - (line('Lists') - line('Field'))) < 4 && Math.abs((first.bottom - lists.bottom) - (line('first') - line('Lists'))) < 4,
    'headings take the same room in both');
}
const indent = await p.evaluate(async () => {
  const E = await import('/src/export/typst.js'), P = await import('/src/edit/typst-parse.js'), D = await import('/src/doc/document.js');
  const d0 = app.doc.constructor.blank({ paper: 'a5' }); app.setDocument(d0); app.relayout();
  d0.data.paraStyles[0].attrs.firstIndent = 18;
  await app.importMarkdown('Indented paragraph.\n\nAnd another.');
  const r = await app.compilePdf({ mode: 'layout' });
  const src = new E.TypstExporter(app.doc, { mode: 'layout' }).export().source;
  const back = new D.Document(P.parseTypstSource(src, { preserved: app.doc.data }).data);
  const st = back.data.paraStyles.find(x => x.id === d0.data.paraStyles[0].id);
  return { canvas: app.renderer.layoutFor(app.doc.pages[0].frames[0], { x: 0, y: 0 }).lines.map(l => l.x - app.doc.pages[0].frames[0].x), back: back.resolveParaStyle(st.id).firstIndent, ok: !!r.pdf.length };
});
ok(indent.canvas.every(x => Math.abs(x - 18) < 0.01) && Math.abs(indent.back - 18) < 0.01 && indent.ok, 'first-line indent reaches every paragraph and survives the code view', JSON.stringify(indent));
ok(!errors.length, 'no page errors', errors.join('; '));
await b.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
