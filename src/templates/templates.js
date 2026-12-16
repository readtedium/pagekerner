/**
 * Starter templates: invoice, zine, calendar, flyer.
 *
 * Plain, functional layouts built from geometric shapes. Everything is an ordinary frame, style or
 * swatch, so a template is just a document you can edit: nothing here is special-cased by the app.
 * Print-credible CMYK colours only; type is Work Sans and Inter (plus Libertinus Serif for the zine's
 * body), all bundled and OFL-licensed. Pure module (no DOM), so Node tests can build and export them.
 */
import { Document, regularPolygon, defaultFrameProps } from '../doc/document.js';
import { cmyk, NONE, cssColor } from '../core/color.js';
import { uid } from '../core/events.js';

const WHITE = cmyk(0, 0, 0, 0);

/** A lighter version of a CMYK colour (t = 0 keeps it, 1 is white). */
const lighten = (c, t) => cmyk(c.c * (1 - t), c.m * (1 - t), c.y * (1 - t), c.k * (1 - t));

/* ------------------------------------------------------------------ kit */

class Kit {
  constructor(d) { this.d = d; this.layer = d.layers[0].id; this.page = d.pages[0]; }

  onPage(page) { this.page = page; return this; }

  swatch(name, color) {
    this.d.data.swatches.push({ id: uid('sw'), name, color, kind: 'process' });
    return color;
  }

  style(name, attrs, { basedOn = null, next = null } = {}) {
    const st = { id: uid('ps'), name, basedOn, nextStyle: next, attrs };
    this.d.data.paraStyles.push(st);
    return st.id;
  }

  add(f) { this.page.frames.push(f); return f; }

  shape(type, rect, fill, extra = {}) {
    const { name, stroke, strokeWeight, ...rest } = extra;
    const props = { ...defaultFrameProps(), fill, stroke: stroke ?? null, strokeWeight: strokeWeight ?? 1, name: name || '' };
    const f = this.d.makeFrame(type, rect, { layer: this.layer, props, ...rest });
    return this.add(f);
  }

  rect(rect, fill, extra) { return this.shape('rect', rect, fill, extra); }
  ellipse(rect, fill, extra) { return this.shape('ellipse', rect, fill, extra); }

  /** Regular polygon: 3 = triangle (point up), 4 = diamond, 6 = hexagon. */
  poly(sides, rect, fill, extra = {}) {
    const f = this.shape('polygon', rect, fill, { sides, inset: 100, ...extra });
    f.points = regularPolygon(rect.w, rect.h, sides);
    return f;
  }

  line(x1, y1, x2, y2, color, weight = 0.5, name = '') {
    const f = this.d.makeFrame('line', { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) },
      { layer: this.layer, props: { ...defaultFrameProps(), fill: NONE, stroke: color, strokeWeight: weight, name }, line: { x1: 0, y1: 0, x2: Math.abs(x2 - x1), y2: Math.abs(y2 - y1) } });
    return this.add(f);
  }

  /**
   * A text frame. `paras` is a list of [styleId, text | runs, overrides?]; runs are { text, cs } with an
   * optional character style. Insets default to zero so frames sit exactly where they are drawn.
   */
  text(rect, paras, { name = '', inset = 0, valign = 'top', fill = NONE, stroke = null, strokeWeight = 0.5, columns = 1, gutter = 12 } = {}) {
    const ins = typeof inset === 'number' ? { top: inset, right: inset, bottom: inset, left: inset } : { top: 0, right: 0, bottom: 0, left: 0, ...inset };
    const f = this.d.makeFrame('text', rect, {
      layer: this.layer,
      props: { ...defaultFrameProps(), fill, stroke, strokeWeight, name },
      text: { inset: ins, verticalAlign: valign, columns, gutter },
    });
    this.d.story(f.storyId).blocks = paras.map(([style, content, overrides = {}]) => ({
      id: uid('blk'), paraStyle: style, paraOverrides: overrides,
      runs: (Array.isArray(content) ? content : [{ text: content }]).map(r => ({ id: uid('run'), text: r.text, charStyle: r.cs || null, attrs: r.attrs || {} })),
    }));
    return this.add(f);
  }
}

/** Start a document of a given size; page 1 exists, add more with `pages`. */
function startDoc({ title, w, h, margin, bleed = 8.5, pages = 1, facing = false, landscape = false }) {
  const d = Document.blank({ paper: 'a4', facingPages: facing, title });
  d.data.meta.author = '';
  // The document stores portrait dimensions and applies orientation as a swap, so landscape pages
  // keep the short side as `width`.
  d.data.setup.width = Math.min(w, h); d.data.setup.height = Math.max(w, h);
  d.data.setup.orientation = landscape ? 'landscape' : 'portrait';
  d.data.setup.margin = { top: margin.top, bottom: margin.bottom, inside: margin.inside ?? margin.left, outside: margin.outside ?? margin.right };
  d.data.setup.bleed = { top: bleed, bottom: bleed, inside: bleed, outside: bleed };
  d.data.setup.columns = { count: 1, gutter: 12 };
  d.data.setup.pageNumbering = 'none';
  for (let i = 1; i < pages; i++) d.addPage();
  return d;
}

const finish = (d) => { d.renumber(); d.rebuildSpreads(); return d; };

/** Paragraph style attributes: type settings live on the style, so runs stay clean. */
const T = (font, size, weight, fill, more = {}) => ({ font, size, weight, fill, ...more });

/* --------------------------------------------------------------- flyer */

function buildFlyer() {
  const W = 595.28, H = 841.89;
  const d = startDoc({ title: 'Event Flyer', w: W, h: H, margin: { top: 42, bottom: 42, left: 42, right: 42 } });
  const k = new Kit(d);
  const ink = k.swatch('Ink', cmyk(0, 0, 0, 92));
  const cream = k.swatch('Cream', cmyk(0, 2, 8, 0));
  const indigo = k.swatch('Indigo', cmyk(90, 80, 0, 10));
  const coral = k.swatch('Coral', cmyk(0, 75, 65, 0));
  const sun = k.swatch('Sun', cmyk(0, 20, 95, 0));

  const base = d.data.paraStyles[0];
  base.name = 'Body';
  base.attrs = { align: 'left', leading: 0.6, spaceAfter: 16, charAttrs: T('Inter', 12.5, 400, ink) };
  const kicker = k.style('Kicker', { align: 'left', charAttrs: T('Work Sans', 11, 600, coral, { case: 'upper', tracking: 1.4 }) }, { basedOn: base.id });
  const display = k.style('Display', { align: 'left', leading: 0.1, spaceAfter: 18, charAttrs: T('Work Sans', 54, 700, ink, { tracking: -1.2 }) }, { basedOn: base.id });
  const lede = k.style('Lede', { align: 'left', leading: 0.5, charAttrs: T('Inter', 15, 400, ink) }, { basedOn: base.id });
  const label = k.style('Label', { align: 'left', spaceAfter: 0, charAttrs: T('Work Sans', 9, 700, indigo, { case: 'upper', tracking: 1.2 }) }, { basedOn: base.id });
  const detailHead = k.style('Detail Head', { align: 'left', spaceAfter: 2, charAttrs: T('Work Sans', 16, 600, ink) }, { basedOn: base.id });
  const detail = k.style('Detail', { align: 'left', leading: 0.5, spaceAfter: 7, charAttrs: T('Inter', 11.5, 400, cmyk(0, 0, 0, 70)) }, { basedOn: base.id });
  const badge = k.style('Badge', { align: 'center', leading: 0.05, spaceAfter: 10, charAttrs: T('Work Sans', 26, 700, WHITE, { tracking: -0.4 }) }, { basedOn: base.id });
  const foot = k.style('Footer', { align: 'right', leading: 0.4, spaceAfter: 7, charAttrs: T('Inter', 10, 500, WHITE, { case: 'upper', tracking: 0.8 }) }, { basedOn: base.id });

  k.rect({ x: -8.5, y: -8.5, w: W + 17, h: H + 17 }, cream, { name: 'Background' });
  k.ellipse({ x: 390, y: -150, w: 340, h: 340 }, indigo, { name: 'Circle' });
  k.ellipse({ x: 356, y: 176, w: 70, h: 70 }, sun, { name: 'Sun' });
  k.poly(3, { x: 470, y: 206, w: 96, h: 84 }, coral, { name: 'Triangle' });

  k.text({ x: 42, y: 66, w: 340, h: 18 }, [[kicker, 'Saturday · 14 March · 7 PM']], { name: 'Kicker' });
  k.text({ x: 42, y: 92, w: 340, h: 130 }, [[display, 'Your Event'], [display, 'Title Here']], { name: 'Headline' });
  k.text({ x: 42, y: 216, w: 300, h: 70 }, [[lede, 'One short line that says what it is and why it is worth leaving the house for.']], { name: 'Lede' });
  k.rect({ x: 42, y: 312, w: 56, h: 6 }, coral, { name: 'Rule' });

  const cols = [
    { x: 42, mark: 'ellipse', label: 'When', head: 'Sat, 14 March', lines: 'Doors 6:30 PM\nMusic from 7:00 PM' },
    { x: 217, mark: 'rect', label: 'Where', head: 'The Venue', lines: '123 Street Name\nCity, State' },
    { x: 392, mark: 'poly', label: 'Tickets', head: '$10 at the door', lines: 'Or $8 in advance\nyourwebsite.com' },
  ];
  for (const c of cols) {
    const r = { x: c.x, y: 362, w: 16, h: 16 };
    if (c.mark === 'poly') k.poly(3, { ...r, h: 14 }, indigo, { name: 'Marker' }); else k[c.mark](r, indigo, { name: 'Marker' });
    k.text({ x: c.x + 24, y: 363, w: 130, h: 14 }, [[label, c.label]], { name: 'Label' });
    k.text({ x: c.x, y: 392, w: 160, h: 24 }, [[detailHead, c.head]], { name: 'Detail head' });
    k.text({ x: c.x, y: 418, w: 160, h: 40 }, c.lines.split('\n').map(l => [detail, l]), { name: 'Detail' });
  }

  k.text({ x: 42, y: 510, w: 320, h: 190 }, [
    [base.id, 'Tell people what to expect. Two or three sentences is plenty: who is playing or speaking, what the evening is like, and anything they should bring or know before they come.'],
    [base.id, 'Keep the details above accurate and this part short. Replace the shapes with a photo or your own artwork if you like.'],
  ], { name: 'Description' });
  k.ellipse({ x: 400, y: 500, w: 150, h: 150 }, coral, { name: 'Badge' });
  k.text({ x: 410, y: 548, w: 130, h: 60 }, [[badge, 'Free'], [badge, 'entry']], { name: 'Badge text', valign: 'center' });
  k.rect({ x: 420, y: 662, w: 40, h: 40 }, sun, { name: 'Square' });
  k.poly(4, { x: 470, y: 662, w: 40, h: 40 }, indigo, { name: 'Diamond' });

  k.rect({ x: -8.5, y: 742, w: W + 17, h: 108.4 }, ink, { name: 'Footer band' });
  k.ellipse({ x: 42, y: 768, w: 28, h: 28 }, sun, { name: 'Footer circle' });
  k.rect({ x: 82, y: 768, w: 28, h: 28 }, coral, { name: 'Footer square' });
  k.poly(3, { x: 122, y: 770, w: 30, h: 26 }, WHITE, { name: 'Footer triangle' });
  k.text({ x: 300, y: 770, w: 253, h: 40 }, [[foot, 'yourwebsite.com'], [foot, '@yourhandle']], { name: 'Contact' });
  return finish(d);
}

/* ------------------------------------------------------------- invoice */

function buildInvoice() {
  const W = 595.28, H = 841.89, L = 48, R = W - 48, CW = R - L;
  const d = startDoc({ title: 'Invoice', w: W, h: H, margin: { top: 48, bottom: 48, left: 48, right: 48 } });
  const k = new Kit(d);
  const ink = k.swatch('Ink', cmyk(0, 0, 0, 92));
  const accent = k.swatch('Accent', cmyk(90, 60, 0, 35));
  const amber = k.swatch('Amber', cmyk(0, 35, 95, 0));
  const hair = k.swatch('Hairline', cmyk(0, 0, 0, 22));
  const muted = cmyk(0, 0, 0, 60);

  const base = d.data.paraStyles[0];
  base.name = 'Body';
  base.attrs = { align: 'left', leading: 0.5, spaceAfter: 0, charAttrs: T('Inter', 10, 400, ink) };
  const company = k.style('Company', { charAttrs: T('Work Sans', 14, 700, ink) }, { basedOn: base.id });
  const small = k.style('Small', { leading: 0.55, spaceAfter: 6, charAttrs: T('Inter', 9, 400, muted) }, { basedOn: base.id });
  const title = k.style('Invoice Title', { align: 'right', spaceAfter: 0, charAttrs: T('Work Sans', 34, 700, accent, { tracking: -0.6, case: 'upper' }) }, { basedOn: base.id });
  const number = k.style('Invoice Number', { align: 'right', charAttrs: T('Inter', 11, 500, muted) }, { basedOn: base.id });
  const label = k.style('Label', { charAttrs: T('Work Sans', 8.5, 700, accent, { case: 'upper', tracking: 1.1 }) }, { basedOn: base.id });
  const strong = k.style('Strong', { spaceAfter: 5, charAttrs: T('Inter', 12, 600, ink) }, { basedOn: base.id });
  const meta = k.style('Meta', { leading: 0.9, spaceAfter: 11.5, charAttrs: T('Inter', 10, 400, ink) }, { basedOn: base.id });
  const metaVal = k.style('Meta Value', { align: 'right', charAttrs: T('Inter', 10, 500, ink) }, { basedOn: meta });
  const th = k.style('Table Head', { charAttrs: T('Work Sans', 8.5, 700, WHITE, { case: 'upper', tracking: 1 }) }, { basedOn: base.id });
  const thR = k.style('Table Head Right', { align: 'right' }, { basedOn: th });
  const cell = k.style('Cell', { charAttrs: T('Inter', 10.5, 400, ink) }, { basedOn: base.id });
  const cellR = k.style('Cell Right', { align: 'right' }, { basedOn: cell });
  const totalLabel = k.style('Total Label', { charAttrs: T('Inter', 11, 400, muted) }, { basedOn: base.id });
  const totalVal = k.style('Total Value', { align: 'right', charAttrs: T('Inter', 11, 500, ink) }, { basedOn: base.id });
  const grand = k.style('Grand Total', { charAttrs: T('Work Sans', 12, 700, ink, { case: 'upper', tracking: 0.6 }) }, { basedOn: base.id });
  const grandVal = k.style('Grand Total Value', { align: 'right', charAttrs: T('Work Sans', 15, 700, ink) }, { basedOn: base.id });

  k.rect({ x: L, y: 48, w: 22, h: 22 }, accent, { name: 'Mark square' });
  k.ellipse({ x: L + 26, y: 48, w: 22, h: 22 }, amber, { name: 'Mark circle' });
  k.poly(3, { x: L + 52, y: 49, w: 24, h: 21 }, ink, { name: 'Mark triangle' });
  k.text({ x: L, y: 84, w: 250, h: 20 }, [[company, 'Your Company']], { name: 'Company' });
  k.text({ x: L, y: 106, w: 250, h: 60 }, [[small, '123 Street Name'], [small, 'City, State 00000'], [small, 'hello@yourcompany.com']], { name: 'Company address' });
  k.text({ x: 300, y: 44, w: R - 300, h: 42 }, [[title, 'Invoice']], { name: 'Title' });
  k.text({ x: 300, y: 90, w: R - 300, h: 18 }, [[number, 'No. 0001']], { name: 'Invoice number' });
  k.rect({ x: L, y: 172, w: CW, h: 3 }, accent, { name: 'Rule' });

  k.text({ x: L, y: 194, w: 240, h: 16 }, [[label, 'Bill to']], { name: 'Bill to label' });
  k.text({ x: L, y: 214, w: 240, h: 84 }, [[strong, 'Client Name'], [small, 'Client Company'], [small, '456 Avenue Road'], [small, 'City, State 00000']], { name: 'Bill to' });
  k.text({ x: 330, y: 194, w: 217, h: 16 }, [[label, 'Details']], { name: 'Details label' });
  k.text({ x: 330, y: 214, w: 100, h: 84 }, [[meta, 'Invoice date'], [meta, 'Due date'], [meta, 'Terms']], { name: 'Detail labels' });
  k.text({ x: 430, y: 214, w: 117, h: 84 }, [[metaVal, '1 Jan 2027'], [metaVal, '15 Jan 2027'], [metaVal, 'Net 14']], { name: 'Detail values' });

  const cols = { desc: [L + 12, 270], qty: [336, 40], rate: [386, 70], amt: [466, R - 12 - 466] };
  const top = 314;
  k.rect({ x: L, y: top, w: CW, h: 26 }, accent, { name: 'Table header' });
  const hy = top + 8;
  k.text({ x: cols.desc[0], y: hy, w: cols.desc[1], h: 12 }, [[th, 'Description']], { name: 'Head description' });
  k.text({ x: cols.qty[0], y: hy, w: cols.qty[1], h: 12 }, [[thR, 'Qty']], { name: 'Head qty' });
  k.text({ x: cols.rate[0], y: hy, w: cols.rate[1], h: 12 }, [[thR, 'Rate']], { name: 'Head rate' });
  k.text({ x: cols.amt[0], y: hy, w: cols.amt[1], h: 12 }, [[thR, 'Amount']], { name: 'Head amount' });

  const rows = [
    ['Design services', '10', '$80.00', '$800.00'],
    ['Development', '24', '$95.00', '$2,280.00'],
    ['Hosting, annual', '1', '$240.00', '$240.00'],
    ['', '', '', ''], ['', '', '', ''], ['', '', '', ''], ['', '', '', ''],
  ];
  const rh = 30, y0 = top + 26;
  rows.forEach((r, i) => {
    const y = y0 + i * rh;
    const mk = (key, style, text, nm) => k.text({ x: cols[key][0], y, w: cols[key][1], h: rh }, [[style, text]], { name: `${nm} ${i + 1}`, valign: 'center' });
    mk('desc', cell, r[0], 'Description'); mk('qty', cellR, r[1], 'Qty'); mk('rate', cellR, r[2], 'Rate'); mk('amt', cellR, r[3], 'Amount');
    k.line(L, y + rh, R, y + rh, hair, 0.5, `Row line ${i + 1}`);
  });

  const ty = y0 + rows.length * rh + 18;   // totals start below the table
  k.text({ x: 330, y: ty, w: 110, h: 18 }, [[totalLabel, 'Subtotal']], { name: 'Subtotal label' });
  k.text({ x: 440, y: ty, w: 107, h: 18 }, [[totalVal, '$3,320.00']], { name: 'Subtotal' });
  k.text({ x: 330, y: ty + 22, w: 110, h: 18 }, [[totalLabel, 'Tax (10%)']], { name: 'Tax label' });
  k.text({ x: 440, y: ty + 22, w: 107, h: 18 }, [[totalVal, '$332.00']], { name: 'Tax' });
  k.rect({ x: 330, y: ty + 50, w: 217, h: 38 }, amber, { name: 'Total band' });
  k.text({ x: 342, y: ty + 50, w: 100, h: 38 }, [[grand, 'Total due']], { name: 'Total label', valign: 'center' });
  k.text({ x: 440, y: ty + 50, w: 95, h: 38 }, [[grandVal, '$3,652.00']], { name: 'Total', valign: 'center' });

  k.text({ x: L, y: ty, w: 250, h: 16 }, [[label, 'Notes & payment']], { name: 'Notes label' });
  k.text({ x: L, y: ty + 20, w: 250, h: 100 }, [
    [small, 'Please pay within 14 days by bank transfer.'], [small, 'Bank: Example Bank'], [small, 'Account: 00 0000 0000 0000'], [small, 'Thank you for your business.'],
  ], { name: 'Notes' });

  k.line(L, 780, R, 780, hair, 0.5, 'Footer line');
  k.text({ x: L, y: 790, w: 300, h: 14 }, [[small, 'yourcompany.com · hello@yourcompany.com']], { name: 'Footer' });
  k.rect({ x: R - 60, y: 788, w: 14, h: 14 }, accent, { name: 'Footer square' });
  k.ellipse({ x: R - 40, y: 788, w: 14, h: 14 }, amber, { name: 'Footer circle' });
  k.poly(3, { x: R - 20, y: 789, w: 15, h: 13 }, ink, { name: 'Footer triangle' });
  return finish(d);
}

/* ----------------------------------------------------------------- zine */

function buildZine() {
  const W = 297.64, H = 419.53;
  const d = startDoc({ title: 'Zine', w: W, h: H, pages: 8, facing: true, margin: { top: 30, bottom: 34, inside: 30, outside: 24 } });
  const k = new Kit(d);
  const ink = k.swatch('Ink', cmyk(0, 0, 0, 95));
  const yellow = k.swatch('Yellow', cmyk(0, 10, 95, 0));
  const red = k.swatch('Red', cmyk(0, 85, 80, 0));
  const blue = k.swatch('Blue', cmyk(85, 55, 0, 0));
  const cream = k.swatch('Cream', cmyk(0, 2, 8, 0));

  const base = d.data.paraStyles[0];
  base.name = 'Body';
  base.attrs = { align: 'left', leading: 0.6, spaceAfter: 13, hyphenate: true, charAttrs: T('Libertinus Serif', 11, 400, ink) };
  const cover = k.style('Cover Title', { align: 'left', leading: 0.0, spaceAfter: 14, hyphenate: false, charAttrs: T('Work Sans', 54, 700, ink, { tracking: -1.5, case: 'upper' }) }, { basedOn: base.id });
  const kicker = k.style('Kicker', { align: 'left', spaceAfter: 0, hyphenate: false, charAttrs: T('Inter', 8, 600, ink, { case: 'upper', tracking: 1.2 }) }, { basedOn: base.id });
  const head = k.style('Heading', { align: 'left', leading: 0.3, spaceAfter: 8, hyphenate: false, outlineLevel: 1, charAttrs: T('Work Sans', 24, 700, ink, { tracking: -0.5 }) }, { basedOn: base.id });
  const folio = k.style('Folio', { align: 'left', spaceAfter: 0, hyphenate: false, charAttrs: T('Inter', 8, 500, ink, { tracking: 0.6 }) }, { basedOn: base.id });
  const back = k.style('Back Title', { align: 'left', leading: 0.3, spaceAfter: 6, hyphenate: false, charAttrs: T('Work Sans', 30, 700, cream, { tracking: -0.6 }) }, { basedOn: base.id });
  const backText = k.style('Back Text', { spaceAfter: 5, charAttrs: T('Inter', 9, 400, cream) }, { basedOn: base.id });
  const pull = k.style('Pull Quote', { align: 'left', leading: 0.35, spaceAfter: 0, hyphenate: false, charAttrs: T('Work Sans', 15, 600, ink) }, { basedOn: base.id });

  const full = { x: -8.5, y: -8.5, w: W + 17, h: H + 17 };
  const [p1, p2, p3, p4, p5, p6, p7, p8] = d.pages;

  // 1 · cover
  k.onPage(p1);
  k.rect(full, yellow, { name: 'Background' });
  k.ellipse({ x: -60, y: 190, w: 250, h: 250 }, ink, { name: 'Circle' });
  k.poly(3, { x: 150, y: 232, w: 124, h: 108 }, red, { name: 'Triangle' });
  k.rect({ x: 196, y: 330, w: 70, h: 70 }, blue, { name: 'Square' });
  k.text({ x: 24, y: 30, w: 100, h: 12 }, [[kicker, 'Issue 01 · Spring']], { name: 'Issue' });
  k.text({ x: 24, y: 52, w: 250, h: 118 }, [[cover, 'Zine'], [cover, 'Title']], { name: 'Title' });

  // 2–7 · inside pages, one idea per page, shapes bleeding off the outer edge
  const inside = [
    { page: p2, shape: 'ellipse', color: red, head: 'First things first' },
    { page: p3, shape: 'poly3', color: blue, head: 'What this is' },
    { page: p4, shape: 'rect', color: yellow, head: 'How it works' },
    { page: p5, shape: 'poly6', color: ink, head: 'The long part' },
    { page: p6, shape: 'ellipse', color: blue, head: 'Something to try' },
    { page: p7, shape: 'poly3', color: red, head: 'Last words' },
  ];
  inside.forEach(({ page, shape, color, head: h1 }, i) => {
    const recto = (i + 2) % 2 === 1;                    // page numbers 3, 5, 7 are on the right
    k.onPage(page);
    const sz = 96, sx = recto ? W - sz * 0.55 : -sz * 0.45, sy = -sz * 0.35;
    const r = { x: sx, y: sy, w: sz, h: sz };
    if (shape === 'ellipse') k.ellipse(r, color, { name: 'Shape' });
    else if (shape === 'rect') k.rect({ ...r, w: sz * 0.9, h: sz * 0.9 }, color, { name: 'Shape' });
    else if (shape === 'poly3') k.poly(3, { ...r, h: sz * 0.87 }, color, { name: 'Shape' });
    else k.poly(6, r, color, { name: 'Shape' });
    const left = recto ? 30 : 24, width = W - 54;
    k.text({ x: left, y: 78, w: width, h: 64 }, [[head, h1]], { name: 'Heading' });
    k.text({ x: left, y: 150, w: width, h: 210 }, [
      [base.id, 'Replace this with your own words. A zine page holds about a hundred and fifty words at this size, so say the thing you most want to say and let the pictures and the shapes do the rest.'],
      [base.id, 'Add a drawing, a photo, a list or a recipe. Duplicate a page for more room, or delete one: print on a single sheet and fold it, or print the pages separately.'],
    ], { name: 'Body' });
    k.text({ x: recto ? W - 24 - 30 : 24, y: H - 30, w: 30, h: 16 }, [[folio, String(i + 2).padStart(2, '0')]], { name: 'Folio' });
  });
  // a pull quote on the long page
  k.onPage(p5).text({ x: 30, y: 300, w: 220, h: 64 }, [[pull, '“Short, odd and made by hand.”']], { name: 'Pull quote' });

  // 8 · back cover
  k.onPage(p8);
  k.rect(full, ink, { name: 'Background' });
  k.ellipse({ x: 168, y: -50, w: 150, h: 150 }, yellow, { name: 'Circle' });
  k.rect({ x: 24, y: 120, w: 40, h: 40 }, red, { name: 'Square' });
  k.poly(3, { x: 76, y: 124, w: 44, h: 38 }, blue, { name: 'Triangle' });
  k.text({ x: 24, y: 190, w: 240, h: 80 }, [[back, 'Thanks for reading.']], { name: 'Thanks' });
  k.text({ x: 24, y: 300, w: 240, h: 60 }, [[backText, 'Made by You'], [backText, 'yourname@example.com'], [backText, '@yourhandle']], { name: 'Credits' });
  return finish(d);
}

/* ------------------------------------------------------------- calendar */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Weekday of the 1st (0 = Sunday) and the month length, from plain UTC dates. */
export function monthShape(year, month) {
  return { first: new Date(Date.UTC(year, month, 1)).getUTCDay(), days: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() };
}

function buildCalendar({ year = new Date().getFullYear() + 1, weekStart = 'mon' } = {}) {
  year = Math.round(Number(year)) || new Date().getFullYear() + 1;
  const W = 841.89, H = 595.28;
  const d = startDoc({ title: `Calendar ${year}`, w: W, h: H, pages: 12, landscape: true, margin: { top: 36, bottom: 36, left: 36, right: 36 } });
  const k = new Kit(d);
  const ink = k.swatch('Ink', cmyk(0, 0, 0, 92));
  const grid = k.swatch('Grid', cmyk(0, 0, 0, 25));
  const palette = [
    k.swatch('Indigo', cmyk(90, 80, 0, 10)), k.swatch('Teal', cmyk(90, 20, 45, 15)),
    k.swatch('Coral', cmyk(0, 80, 70, 5)), k.swatch('Plum', cmyk(55, 90, 15, 15)),
  ];
  const sun = k.swatch('Sun', cmyk(0, 20, 95, 0));

  const base = d.data.paraStyles[0];
  base.name = 'Body';
  base.attrs = { align: 'left', leading: 0.5, spaceAfter: 0, hyphenate: false, charAttrs: T('Inter', 10, 400, ink) };
  const month = k.style('Month', { leading: 0, charAttrs: T('Work Sans', 36, 700, WHITE, { tracking: -0.8 }) }, { basedOn: base.id });
  const yearSt = k.style('Year', { charAttrs: T('Work Sans', 22, 300, WHITE, { tracking: 0.5 }) }, { basedOn: base.id });
  const label = k.style('Panel Label', { charAttrs: T('Work Sans', 8.5, 700, WHITE, { case: 'upper', tracking: 1.2 }) }, { basedOn: base.id });
  const weekday = k.style('Weekday', { align: 'left', charAttrs: T('Work Sans', 8.5, 700, ink, { case: 'upper', tracking: 1.2 }) }, { basedOn: base.id });
  const day = k.style('Day', { charAttrs: T('Work Sans', 13, 600, ink) }, { basedOn: base.id });

  const names = weekStart === 'sun' ? DAYS_SUN : DAYS_MON;
  const isWeekend = (col) => (weekStart === 'sun' ? col === 0 || col === 6 : col >= 5);
  const gx = 280, cw = 75, gy = 70, rh = 80;

  for (let m = 0; m < 12; m++) {
    const accent = palette[m % palette.length];
    const page = d.pages[m];
    k.onPage(page);
    k.rect({ x: -8.5, y: -8.5, w: 258.5, h: H + 17 }, accent, { name: 'Panel' });
    // Three shapes in lighter tints of the month's colour; the mix changes every month.
    const kinds = ['ellipse', 'poly3', 'rect', 'poly6'];
    const pick = (i) => kinds[(m + i) % kinds.length];
    const shapes = [
      { r: { x: -50, y: 330, w: 230, h: 230 }, c: lighten(accent, 0.78) },
      { r: { x: 130, y: 400, w: 96, h: 96 }, c: lighten(accent, 0.55) },
      { r: { x: 150, y: 300, w: 56, h: 56 }, c: sun },
    ];
    shapes.forEach(({ r, c }, i) => {
      const kind = pick(i);
      if (kind === 'ellipse') k.ellipse(r, c, { name: 'Shape' });
      else if (kind === 'rect') k.rect(r, c, { name: 'Shape' });
      else if (kind === 'poly3') k.poly(3, { ...r, h: r.h * 0.87 }, c, { name: 'Shape' });
      else k.poly(6, r, c, { name: 'Shape' });
    });
    k.text({ x: 28, y: 44, w: 214, h: 46 }, [[month, MONTHS[m]]], { name: 'Month' });
    k.text({ x: 28, y: 92, w: 200, h: 30 }, [[yearSt, String(year)]], { name: 'Year' });
    k.text({ x: 28, y: 150, w: 200, h: 14 }, [[label, 'Notes']], { name: 'Notes label' });
    for (let i = 0; i < 4; i++) k.line(28, 188 + i * 26, 222, 188 + i * 26, lighten(accent, 0.55), 0.6, 'Notes line');

    names.forEach((n, c) => k.text({ x: gx + c * cw + 7, y: 46, w: cw - 10, h: 14 }, [[weekday, n]], { name: 'Weekday' }));
    const { first, days } = monthShape(year, m);
    const offset = weekStart === 'sun' ? first : (first + 6) % 7;
    for (let n = 1; n <= days; n++) {
      const slot = offset + n - 1, col = slot % 7, row = Math.floor(slot / 7);
      const we = isWeekend(col);
      k.text({ x: gx + col * cw, y: gy + row * rh, w: cw, h: rh },
        [[day, we ? [{ text: String(n), attrs: { fill: accent } }] : String(n)]],
        { name: `Day ${n}`, inset: { top: 7, left: 8, right: 4, bottom: 4 }, stroke: grid, strokeWeight: 0.5, fill: we ? lighten(accent, 0.93) : NONE });
    }
  }
  return finish(d);
}

/* ------------------------------------------------------------- registry */

export const TEMPLATES = [
  { id: 'invoice', name: 'Invoice', size: 'A4', pages: 1, blurb: 'Header, bill-to, a line-item grid and totals, with a colour band and three small shapes.', build: buildInvoice },
  { id: 'zine', name: 'Zine', size: 'A6', pages: 8, blurb: 'Eight small pages: cover, six inside pages with a bold shape each, and a back cover.', build: buildZine },
  { id: 'calendar', name: 'Calendar', size: 'A4 landscape', pages: 12, blurb: 'One month per page: a coloured panel with shapes, and a seven-column grid of real dates.', build: buildCalendar,
    options: [{ id: 'year', label: 'Year', type: 'number', value: new Date().getFullYear() + 1 }, { id: 'weekStart', label: 'Week starts on', type: 'select', value: 'mon', choices: [{ value: 'mon', label: 'Monday' }, { value: 'sun', label: 'Sunday' }] }] },
  { id: 'flyer', name: 'Flyer', size: 'A4', pages: 1, blurb: 'A bold event poster: big headline, three details, a short description and a footer band.', build: buildFlyer },
];

export function buildTemplate(id, opts = {}) {
  const t = TEMPLATES.find(x => x.id === id);
  if (!t) throw new Error(`No template called "${id}"`);
  return t.build(opts);
}

/* ----------------------------------------------------------- thumbnail */

/**
 * A small wireframe of page 1, drawn from the document itself: shapes in their real colours, text
 * frames as grey bars, so the picker always shows exactly what the template builds.
 */
export function templateThumbnail(doc, pageIndex = 0) {
  const page = doc.pages[pageIndex], size = doc.pageSize(page);
  const parts = [];
  const fillOf = (f) => (f.props.fill && f.props.fill.space !== 'none' ? cssColor(f.props.fill) : 'none');
  const strokeOf = (f) => (f.props.stroke && f.props.stroke.space !== 'none' ? `stroke="${cssColor(f.props.stroke)}" stroke-width="${Math.max(0.6, f.props.strokeWeight || 0.5)}"` : '');
  for (const f of page.frames) {
    if (f.props.visible === false) continue;
    const fill = fillOf(f), stroke = strokeOf(f);
    if (f.type === 'rect') parts.push(`<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="${fill}" ${stroke}/>`);
    else if (f.type === 'ellipse') parts.push(`<ellipse cx="${f.x + f.w / 2}" cy="${f.y + f.h / 2}" rx="${f.w / 2}" ry="${f.h / 2}" fill="${fill}" ${stroke}/>`);
    else if (f.type === 'polygon') parts.push(`<polygon points="${f.points.map(p => `${f.x + p.x},${f.y + p.y}`).join(' ')}" fill="${fill}" ${stroke}/>`);
    else if (f.type === 'line') parts.push(`<line x1="${f.x}" y1="${f.y}" x2="${f.x + f.w}" y2="${f.y + f.h}" ${strokeOf(f) || 'stroke="#bbb" stroke-width="0.6"'}/>`);
    else if (f.type === 'text') {
      if (fill !== 'none' || stroke) parts.push(`<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="${fill}" ${stroke}/>`);
      const st = doc.story(f.storyId);
      let y = f.y + (f.text?.inset?.top || 0);
      const bars = [];
      for (const b of st?.blocks || []) {
        const r = b.runs[0]; if (!r || !r.text) continue;
        const c = doc.runChar(b, r);
        const lh = Math.max(3, c.size * 1.25);
        const dark = c.fill && c.fill.space !== 'none' ? cssColor(c.fill) : '#555';
        const tw = Math.min(f.w, Math.max(8, r.text.length * c.size * 0.5));
        const x = b.paraOverrides?.align === 'right' || doc.resolveParaStyle(b.paraStyle)?.align === 'right' ? f.x + f.w - tw : f.x;
        const lines = Math.max(1, Math.round(tw * (r.text.length > 40 ? 2.2 : 1) / f.w));
        for (let i = 0; i < Math.min(lines, 3) && y + c.size * 0.7 < f.y + f.h + 1; i++, y += lh) {
          bars.push(`<rect x="${x}" y="${y + lh * 0.18}" width="${i === lines - 1 && lines > 1 ? tw * 0.6 : tw}" height="${Math.max(1.6, c.size * 0.55)}" rx="${Math.max(0.8, c.size * 0.2)}" fill="${dark}" opacity="0.55"/>`);
        }
      }
      parts.push(...bars);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size.w} ${size.h}" preserveAspectRatio="xMidYMid meet"><rect width="${size.w}" height="${size.h}" fill="#fff"/><g>${parts.join('')}</g></svg>`;
}
