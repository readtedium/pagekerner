/** Selection and caret around a hyphenated line break: the offset there is shared by two lines. */
import { chromium, EXE, APP_URL } from './browser-env.mjs';

const b = await chromium.launch({ executablePath: EXE, headless: true });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(APP_URL);
await p.waitForFunction(() => window.app?.doc && !document.getElementById('boot'));
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); cond ? pass++ : fail++; };

const r = await p.evaluate(async () => {
  await app.fontsReady();
  const d = app.doc;
  d.transaction('setup', () => {
    const f = d.makeFrame('text', { x: 60, y: 60, w: 104, h: 600 }, { layer: app.activeLayer, props: {} });
    d.pages[0].frames.push(f);
    d.story(f.storyId).blocks[0].paraOverrides = { hyphenate: true, align: 'justify' };
    d.story(f.storyId).blocks[0].runs = [{ id: 'r1', text: 'Hyphenation and justification are computed with identical patterns, so typography documentation breaks identically everywhere.', charStyle: null, attrs: {} }];
    window.fid = f.id;
  });
  app.renderer.invalidate(); app.requestDraw();
  app.enterTextEdit(window.fid);
  const f = d.findFrame(window.fid).frame, pl = app.editingPageLayout, R = app.renderer;
  const lines = R.layoutFor(f, pl).lines;
  const i = lines.findIndex((L, k) => R.hyphenEnd(L) != null && lines[k + 1]);
  if (i < 0) return { i, lines: lines.map(L => L.items.map(x => x.text).join('')) };
  const brk = R.hyphenEnd(lines[i]);
  const rects = R.selectionRects(f, pl, { blockIndex: 0, offset: 0 }, { blockIndex: 0, offset: d.story(f.storyId).blocks[0].runs[0].text.length });
  const caretY = c => R.caretRect(f, pl, { blockIndex: 0, ...c }).y;
  const ys = lines.map(L => R.caretBox(L, 0).y);
  // End on the hyphenated line stays on it; Down then moves one line, not two.
  app.caret = { blockIndex: 0, offset: lines[i].items[0].blockOffset }; app.caretAnchor = { ...app.caret };
  app.moveCaret('End', false);
  const atEnd = { offset: app.caret.offset, y: caretY(app.caret) };
  app.moveCaret('Home', false);
  const home = { offset: app.caret.offset, y: caretY(app.caret) };
  return { i, brk, n: lines.length, rects: rects.map(x => ({ y: x.y, w: x.w })), ys, plain: caretY({ offset: brk }), atEnd, home, first: lines[i].items[0].blockOffset };
});
ok(r.i >= 0, 'the sample has a hyphenated line', JSON.stringify(r));
ok(r.rects.length === r.n && r.rects.every((x, k) => Math.abs(x.y - r.ys[k]) < 0.01 && x.w > 1), 'every line gets its own highlight, including the one after a hyphen', JSON.stringify(r));
ok(Math.abs(r.plain - r.ys[r.i + 1]) < 0.01, 'a caret at the break shows at the start of the next line', JSON.stringify(r));
ok(r.atEnd.offset === r.brk && Math.abs(r.atEnd.y - r.ys[r.i]) < 0.01, 'End stays on the hyphenated line', JSON.stringify(r));
ok(r.home.offset === r.first && Math.abs(r.home.y - r.ys[r.i]) < 0.01, 'then Home goes to the start of that same line', JSON.stringify(r));
ok(!errors.length, 'no page errors', errors.join('; '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
