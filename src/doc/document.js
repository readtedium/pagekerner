/**
 * Document model. Plain JSON-serialisable data; every mutation goes through
 * Document so undo/redo and change notification stay consistent.
 *
 * Coordinate system: points, origin at each page's top-left, y grows down.
 * Frames live on a page (or a master) and belong to a layer.
 */
import { regenerate } from './generators.js';
import { Emitter, uid, clone } from '../core/events.js';
import { PAPERS } from '../core/units.js';
import { defaultSwatches, rgb, cmyk, NONE } from '../core/color.js';

export const FRAME_TYPES = ['text', 'image', 'rect', 'ellipse', 'polygon', 'line', 'group', 'table', 'math'];

/** Default character attributes. Mirrors Typst `text` parameters 1:1 where possible. */
export function defaultChar() {
  return {
    font: 'Libertinus Serif', size: 10, weight: 400, style: 'normal',
    fill: cmyk(0, 0, 0, 100), tint: 100, opacity: 1,
    tracking: 0,          // pt, added between glyphs
    wordSpacing: 1,       // multiplier of the space width
    hScale: 100, vScale: 100,   // %
    baselineShift: 0,     // pt
    skew: 0,              // deg (false italic)
    kerning: true, ligatures: true,
    case: 'normal',       // normal | upper | lower | smallcaps | title
    underline: false, underlineColor: null, underlineOffset: null, underlineWeight: null,
    strike: false, strikeColor: null,
    overline: false,
    highlight: null,
    stroke: null, strokeWeight: 0.3,
    position: 'normal',   // normal | super | sub
    lang: 'en', region: null, hyphenate: true,
    opentype: [],         // raw feature tags e.g. 'onum','tnum','smcp'
    noBreak: false,
    link: null,           // url or {label}
  };
}

/** Default paragraph attributes -> Typst `par` + `block`. */
export function defaultPara() {
  return {
    align: 'left',        // left|center|right|justify
    lastAlign: null,      // justify-all handling
    leading: 0.65,        // em above the font size (Typst `leading`)
    leadingMode: 'em',    // em | pt (absolute baseline-to-baseline)
    firstIndent: 0,       // pt
    leftIndent: 0, rightIndent: 0,
    spaceBefore: 0, spaceAfter: 0,   // pt
    keepWithNext: false, keepLinesTogether: false, startOnNewPage: false,
    hyphenate: true, hyphenMinChars: 3,
    dropCapLines: 0, dropCapChars: 1,
    nestedStyle: null,    // {charStyleId, mode:'lines'|'chars'|'through', count, delimiter}
    grepStyles: [],       // [{pattern, charStyleId}]
    bullet: null,         // {kind:'bullet'|'number'|'term', marker, numbering}
    outlineLevel: 0,      // 0 = body text, 1..6 = heading
    ruleAbove: null, ruleBelow: null,   // {weight,color,offset,width,indent}
    shading: null,        // {color, inset, radius}
    columns: 1, columnGutter: 12,
    spanColumns: false,
    tabStops: [],         // [{at, align:'left'|'center'|'right'|'decimal', leader}]
    dir: 'ltr',
    opticalMargin: false,
    composer: 'paragraph', // 'paragraph' (Knuth-Plass, Typst default) | 'single-line'
  };
}

export function defaultFrameProps() {
  return {
    fill: NONE, fillOpacity: 1,
    stroke: null, strokeWeight: 1, strokeAlign: 'center',
    dash: 'solid', strokeCap: 'butt', strokeJoin: 'miter', miterLimit: 4,
    cornerRadius: 0,
    corners: null,        // per-corner radii {tl,tr,br,bl}
    cornerType: 'round',  // round|bevel|inset|inverse|fancy
    opacity: 1, blendMode: 'normal',
    rotation: 0, shear: 0,
    flipH: false, flipV: false,
    shadow: null,         // {dx,dy,blur,color,opacity}
    feather: 0,
    locked: false, visible: true, printable: true,
    name: '',
  };
}

export function defaultTextFrameProps() {
  return {
    inset: { top: 0, right: 0, bottom: 0, left: 0 },
    columns: 1, gutter: 12, columnRule: null,
    verticalAlign: 'top',  // top|center|bottom|justify
    autoSize: 'none',      // none|height|heightWidth|width
    minHeight: 0,
    firstBaseline: 'ascent', // ascent|capHeight|leading|xHeight|fixed
    firstBaselineMin: 0,
    wrapMode: 'bounding',  // bounding | contour (workaround via exclusion rows)
    wrapOffset: 0,
    ignoreWrap: false,
    balanceColumns: false,
    overset: false,
  };
}

export function defaultImageProps() {
  return {
    fit: 'contain',       // contain|cover|stretch
    alignX: 'center', alignY: 'center',
    scale: 100, cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0,
    alt: '', actualPpi: 0, effectivePpi: 0,
    clipToFrame: true,
  };
}

let _blankSeq = 0;

/**
 * A copy of the document for the undo history. A drawn path (a halftone has tens of thousands of commands)
 * is only ever replaced, never changed in place, so snapshots share it instead of copying it: an edit then
 * costs the size of what changed, and the history holds one copy of a path however many steps mention it.
 */
function snapshot(v, key) {
  if (Array.isArray(v)) return key === 'cmds' ? v : v.map(x => snapshot(x));
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return structuredClone(v);
    if (key === 'map' && Array.isArray(v.data)) return v;                       // a generator's tone map
    const o = {};
    for (const k in v) o[k] = snapshot(v[k], k);
    return o;
  }
  return v;
}

/** Same data, ignoring keys that are undefined (as JSON does), without walking anything the two share. */
function sameData(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return a !== a && b !== b;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => sameData(x, b[i]));
  for (const k in a) if (a[k] !== undefined && !sameData(a[k], b[k])) return false;
  for (const k in b) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

export class Document extends Emitter {
  constructor(data) {
    super();
    this.data = data || Document.blankData();
    this.history = [];
    this.future = [];
    this._txn = null;
    this._silent = 0;
  }

  /** Create a new document instance with sensible defaults. */
  static blank(opts = {}) {
    return new Document(Document.blankData(opts));
  }

  /** The plain-data form of a new document (used by the constructor). */
  static blankData(opts = {}) {
    const paper = opts.paper || 'a4';
    const p = PAPERS[paper] || PAPERS.a4;
    const docId = uid('doc');
    const masterId = uid('master');
    const layerId = uid('layer');
    const pageId = uid('page');
    return {
      version: 1,
      id: docId,
      meta: {
        title: opts.title || 'Untitled Document',
        author: '', subject: '', keywords: [], description: '',
        created: new Date().toISOString(),
        locale: 'en',
      },
      setup: {
        paper, width: p.w, height: p.h, facingPages: !!opts.facingPages,
        startPage: 1, orientation: 'portrait',
        margin: { top: 56.7, bottom: 56.7, inside: 48.2, outside: 48.2 },
        bleed: { top: 0, bottom: 0, inside: 0, outside: 0 },
        slug: { top: 0, bottom: 0, inside: 0, outside: 0 },
        columns: { count: 1, gutter: 12 },
        binding: 'left',
        pageNumbering: '1',
        pageNumberStyle: 'arabic',
      },
      colorSettings: { workingRGB: 'sRGB', workingCMYK: 'Coated FOGRA39', intent: 'relative' },
      layers: [{ id: layerId, name: 'Layer 1', visible: true, locked: false, printable: true, color: '#4c8dff', guidesLocked: false }],
      masters: [{
        id: masterId, name: 'A-Master', prefix: 'A', basedOn: null,
        frames: [], showMasterItems: true, overrides: [],
      }],
      pages: [{
        id: pageId, master: masterId, number: 1, label: '',
        sectionStart: true, sectionPrefix: '', numberingStyle: 'arabic',
        width: null, height: null, marginOverride: null,
        frames: [], guides: [], overrideMasterIds: [],
        transition: null,
      }],
      spreads: [{ id: uid('spread'), pages: [pageId] }],
      swatches: defaultSwatches(),
      gradients: [],
      paraStyles: [{ id: uid('ps'), name: '[Basic Paragraph]', basedOn: null, attrs: defaultPara(), nextStyle: null }],
      charStyles: [{ id: uid('cs'), name: '[None]', basedOn: null, attrs: {} }],
      objectStyles: [],
      tableStyles: [], cellStyles: [],
      tocStyles: [],
      assets: {},          // id -> {id,name,mime,data(base64),w,h,ppi}
      fontsUsed: [],
      links: [],           // placed asset references for the Links panel
      stories: {},         // storyId -> {id, blocks:[...], frameChain:[frameIds]}
      bookmarks: [],
      hyperlinks: [],
      crossRefs: [],
      footnotes: [],
      conditions: [],
      tags: [{ id: 'tag_root', name: 'Root', color: '#888' }],
      structure: [],
      dataMerge: null,
      preflightProfile: { missingLinks: true, overset: true, minPpi: 150, rgbWarn: false, gamutWarn: true, missingFonts: true, minTextSize: 4 },
      viewState: { unit: 'pt', zoom: 1, spreadIndex: 0 },
      scripts: [],
      notes: [],
    };
  }

  /* ---------------- change control ---------------- */

  /** Wrap mutations in one undo step. Nested calls join the outer transaction. */
  transaction(label, fn) {
    if (this._txn) { fn(); return; }
    const before = snapshot(this.data);
    this._txn = { label, before };
    try {
      fn();
    } catch (e) {
      this.data = before; this._txn = null; throw e;
    }
    const t = this._txn; this._txn = null;
    if (!sameData(before, this.data)) {
      this.history.push({ label: t.label, before, after: snapshot(this.data) });
      if (this.history.length > 120) this.history.shift();
      this.future.length = 0;
      this.emit('change', { label: t.label });
      this.emit('history');
    }
  }

  /** Mutate without creating an undo entry (view state, transient drags). */
  silent(fn) { this._silent++; try { fn(); } finally { this._silent--; } }

  commitTransient(label, before) {
    if (this._silent) return;
    if (JSON.stringify(before) === JSON.stringify(this.data)) return;
    this.history.push({ label, before, after: snapshot(this.data) });
    if (this.history.length > 120) this.history.shift();
    this.future.length = 0;
    this.emit('change', { label });
    this.emit('history');
  }

  undo() {
    const h = this.history.pop(); if (!h) return false;
    this.future.push(h); this.data = h.before;
    this.emit('change', { label: 'undo:' + h.label }); this.emit('history');
    return true;
  }

  redo() {
    const h = this.future.pop(); if (!h) return false;
    this.history.push(h); this.data = h.after;
    this.emit('change', { label: 'redo:' + h.label }); this.emit('history');
    return true;
  }

  get canUndo() { return this.history.length > 0; }
  get canRedo() { return this.future.length > 0; }

  /* ---------------- lookups ---------------- */

  get pages() { return this.data.pages; }
  get layers() { return this.data.layers; }
  get setup() { return this.data.setup; }

  page(id) { return this.data.pages.find(p => p.id === id); }
  pageIndex(id) { return this.data.pages.findIndex(p => p.id === id); }
  master(id) { return this.data.masters.find(m => m.id === id); }
  layer(id) { return this.data.layers.find(l => l.id === id); }
  swatch(id) { return this.data.swatches.find(s => s.id === id); }
  paraStyle(id) { return this.data.paraStyles.find(s => s.id === id); }
  charStyle(id) { return this.data.charStyles.find(s => s.id === id); }
  asset(id) { return this.data.assets[id]; }
  story(id) { return this.data.stories[id]; }

  pageSize(page) {
    const s = this.data.setup;
    let w = page.width ?? s.width, h = page.height ?? s.height;
    if (s.orientation === 'landscape') [w, h] = [h, w];
    return { w, h };
  }

  /** Resolved margins for a page, honouring facing-pages inside/outside. */
  pageMargins(page) {
    const s = this.data.setup;
    const m = page.marginOverride || s.margin;
    const idx = this.pageIndex(page.id);
    const isRecto = s.facingPages ? (idx % 2 === 0) : true;
    if (s.facingPages) {
      return {
        top: m.top, bottom: m.bottom,
        left: isRecto ? m.inside : m.outside,
        right: isRecto ? m.outside : m.inside,
      };
    }
    return { top: m.top, bottom: m.bottom, left: m.inside, right: m.outside };
  }

  pageBleed(page) {
    const b = this.data.setup.bleed;
    const s = this.data.setup;
    const idx = this.pageIndex(page.id);
    const isRecto = s.facingPages ? (idx % 2 === 0) : true;
    if (s.facingPages) {
      return { top: b.top, bottom: b.bottom, left: isRecto ? b.inside : b.outside, right: isRecto ? b.outside : b.inside };
    }
    return { top: b.top, bottom: b.bottom, left: b.inside, right: b.outside };
  }

  /** Content area rect for a page. */
  contentRect(page) {
    const { w, h } = this.pageSize(page);
    const m = this.pageMargins(page);
    return { x: m.left, y: m.top, w: Math.max(0, w - m.left - m.right), h: Math.max(0, h - m.top - m.bottom) };
  }

  /** All frames drawn on a page: master chain first, then page frames. */
  framesOn(page, { includeHidden = true } = {}) {
    const out = [];
    const chain = this.masterChain(page.master);
    for (const m of chain) {
      for (const f of m.frames) {
        if (page.overrideMasterIds?.includes(f.id)) continue;
        out.push({ ...f, _fromMaster: m.id });
      }
    }
    // Local overrides of master items are stored as page frames with same id.
    const overridden = new Set(out.map(f => f.id));
    for (const f of page.frames) {
      if (overridden.has(f.id)) {
        const i = out.findIndex(o => o.id === f.id);
        out[i] = { ...f, _fromMaster: chain[chain.length - 1]?.id, _override: true };
      } else out.push(f);
    }
    const visibleLayers = new Set(this.data.layers.filter(l => includeHidden || l.visible).map(l => l.id));
    return out.filter(f => visibleLayers.has(f.layer) && (includeHidden || f.props.visible !== false));
  }

  masterChain(masterId) {
    const chain = []; let cur = this.master(masterId); let guard = 0;
    while (cur && guard++ < 20) { chain.unshift(cur); cur = cur.basedOn ? this.master(cur.basedOn) : null; }
    return chain;
  }

  findFrame(frameId) {
    for (const p of this.data.pages) {
      const f = p.frames.find(x => x.id === frameId);
      if (f) return { frame: f, owner: p, kind: 'page' };
    }
    for (const m of this.data.masters) {
      const f = m.frames.find(x => x.id === frameId);
      if (f) return { frame: f, owner: m, kind: 'master' };
    }
    return null;
  }

  allFrames() {
    const out = [];
    for (const p of this.data.pages) for (const f of p.frames) out.push({ frame: f, page: p });
    for (const m of this.data.masters) for (const f of m.frames) out.push({ frame: f, master: m });
    return out;
  }

  /* ---------------- frame factory ---------------- */

  makeFrame(type, rect, extra = {}) {
    const layer = extra.layer || this.data.layers[this.data.layers.length - 1].id;
    const props = { ...defaultFrameProps(), ...(extra.props || {}) };
    const f = {
      id: uid('frm'), type, layer,
      x: rect.x, y: rect.y, w: rect.w, h: rect.h,
      props,
      children: type === 'group' ? [] : undefined,
      ...extra,
    };
    delete f.layer_; // safety
    if (type === 'text') {
      f.text = { ...defaultTextFrameProps(), ...(extra.text || {}) };
      f.storyId = extra.storyId || null;
      if (!f.storyId) {
        const sid = uid('story');
        this.data.stories[sid] = { id: sid, blocks: [this.makeBlock()], frameChain: [f.id] };
        f.storyId = sid;
      }
    }
    if (type === 'image') f.image = { ...defaultImageProps(), ...(extra.image || {}) };
    if (type === 'polygon') { f.points = extra.points || starPoints(rect.w, rect.h, 5, 0.5); f.sides = extra.sides ?? 5; f.inset = extra.inset ?? 50; }
    if (type === 'line') { f.line = extra.line || { x1: 0, y1: 0, x2: rect.w, y2: rect.h }; }
    if (type === 'table') f.table = extra.table || defaultTable();
    if (type === 'math') f.math = extra.math || { source: 'x^2 + y^2 = z^2', display: true };
    if (type === 'path') f.path = extra.path || { cmds: [], closed: false };
    return f;
  }

  makeBlock(paraStyleId = null, runs = null) {
    return {
      id: uid('blk'),
      paraStyle: paraStyleId || this.data.paraStyles[0].id,
      paraOverrides: {},
      runs: runs || [{ id: uid('run'), text: '', charStyle: null, attrs: {} }],
      label: null,        // <label> for cross-references
      footnoteRefs: [],
    };
  }

  addFrame(pageId, frame) {
    const p = this.page(pageId); if (!p) return null;
    p.frames.push(frame);
    this.invalidate();
    return frame;
  }

  removeFrame(frameId) {
    const found = this.findFrame(frameId); if (!found) return;
    const arr = found.owner.frames;
    const i = arr.findIndex(f => f.id === frameId);
    if (i >= 0) arr.splice(i, 1);
    // detach from any story chain
    for (const s of Object.values(this.data.stories)) {
      const j = s.frameChain.indexOf(frameId);
      if (j >= 0) s.frameChain.splice(j, 1);
    }
    this.invalidate();
  }

  invalidate() { this.emit('layout-dirty'); }

  /* ---------------- styles ---------------- */

  /** Resolve a paragraph style through its basedOn chain. */
  resolveParaStyle(id, seen = new Set()) {
    const st = this.paraStyle(id);
    if (!st || seen.has(id)) return defaultPara();
    seen.add(id);
    const base = st.basedOn ? this.resolveParaStyle(st.basedOn, seen) : defaultPara();
    // Type settings inherit key-by-key, not as a whole object.
    return { ...base, ...st.attrs, charAttrs: { ...(base.charAttrs || {}), ...(st.attrs?.charAttrs || {}) } };
  }

  resolveCharStyle(id, seen = new Set()) {
    const st = this.charStyle(id);
    if (!st || seen.has(id)) return {};
    seen.add(id);
    const base = st.basedOn ? this.resolveCharStyle(st.basedOn, seen) : {};
    return { ...base, ...st.attrs };
  }

  /** Effective paragraph attrs for a block. */
  blockPara(block) {
    return { ...this.resolveParaStyle(block.paraStyle), ...(block.paraOverrides || {}) };
  }

  /** Effective character attrs for a run within a block. */
  runChar(block, run) {
    const p = this.blockPara(block);
    const fromPara = p.charAttrs || {};
    const cs = run.charStyle ? this.resolveCharStyle(run.charStyle) : {};
    return { ...defaultChar(), ...fromPara, ...cs, ...(run.attrs || {}) };
  }

  /* ---------------- pages ---------------- */

  addPage(afterIndex = null, masterId = null) {
    const idx = afterIndex == null ? this.data.pages.length - 1 : afterIndex;
    const prev = this.data.pages[idx];
    const p = {
      id: uid('page'), master: masterId || prev?.master || this.data.masters[0].id,
      number: 0, label: '', sectionStart: false, sectionPrefix: '', numberingStyle: null,
      width: null, height: null, marginOverride: null, frames: [], guides: [],
      overrideMasterIds: [], transition: null,
    };
    this.data.pages.splice(idx + 1, 0, p);
    this.renumber();
    this.rebuildSpreads();
    this.invalidate();
    return p;
  }

  removePage(pageId) {
    if (this.data.pages.length <= 1) return false;
    const i = this.pageIndex(pageId); if (i < 0) return false;
    this.data.pages.splice(i, 1);
    this.renumber(); this.rebuildSpreads(); this.invalidate();
    return true;
  }

  movePage(pageId, toIndex) {
    const i = this.pageIndex(pageId); if (i < 0) return;
    const [p] = this.data.pages.splice(i, 1);
    this.data.pages.splice(Math.max(0, Math.min(this.data.pages.length, toIndex)), 0, p);
    this.renumber(); this.rebuildSpreads(); this.invalidate();
  }

  duplicatePage(pageId) {
    const i = this.pageIndex(pageId); if (i < 0) return null;
    const src = this.data.pages[i];
    const copy = clone(src);
    copy.id = uid('page');
    copy.frames = copy.frames.map(f => this.reidFrame(f));
    this.data.pages.splice(i + 1, 0, copy);
    this.renumber(); this.rebuildSpreads(); this.invalidate();
    return copy;
  }

  reidFrame(f) {
    const nf = clone(f);
    nf.id = uid('frm');
    if (nf.storyId) {
      const src = this.data.stories[nf.storyId];
      const nsid = uid('story');
      this.data.stories[nsid] = { id: nsid, blocks: clone(src?.blocks || [this.makeBlock()]), frameChain: [nf.id] };
      nf.storyId = nsid;
    }
    if (nf.children) nf.children = nf.children.map(c => this.reidFrame(c));
    return nf;
  }

  renumber() {
    let n = this.data.setup.startPage || 1;
    for (const p of this.data.pages) {
      if (p.sectionStart && p.sectionNumber != null) n = p.sectionNumber;
      p.number = n++;
    }
  }

  rebuildSpreads() {
    const facing = this.data.setup.facingPages;
    const spreads = [];
    if (!facing) {
      for (const p of this.data.pages) spreads.push({ id: uid('spread'), pages: [p.id] });
    } else {
      // First page is a recto standing alone; then verso/recto pairs.
      let i = 0;
      spreads.push({ id: uid('spread'), pages: [this.data.pages[0].id] });
      i = 1;
      while (i < this.data.pages.length) {
        const grp = [this.data.pages[i].id];
        if (i + 1 < this.data.pages.length) grp.push(this.data.pages[i + 1].id);
        spreads.push({ id: uid('spread'), pages: grp });
        i += 2;
      }
    }
    this.data.spreads = spreads;
  }

  spreadOfPage(pageId) {
    return this.data.spreads.findIndex(s => s.pages.includes(pageId));
  }

  toJSON() { return this.data; }

  static fromJSON(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    const d = new Document(data);
    d.renumber(); d.rebuildSpreads();
    return d;
  }
}

export function starPoints(w, h, sides = 5, insetRatio = 0.5) {
  const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2;
  const pts = [];
  const n = Math.max(3, sides);
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2;
    const r = i % 2 === 0 ? 1 : insetRatio;
    pts.push({ x: cx + Math.cos(a) * rx * r, y: cy + Math.sin(a) * ry * r });
  }
  return pts;
}

/** Vertices for a polygon frame: a regular polygon at 100% inset, a star with `sides` points below that. */
export function shapePoints(w, h, sides = 5, inset = 100) {
  return inset >= 100 ? regularPolygon(w, h, Math.max(3, sides)) : starPoints(w, h, sides, inset / 100);
}

/** Resize a frame, carrying its vertices or line ends with it. */
export function setFrameSize(f, w, h) {
  const sx = f.w ? w / f.w : 1, sy = f.h ? h / f.h : 1;
  if (f.points) f.points = f.points.map(p => ({ x: p.x * sx, y: p.y * sy }));
  if (f.line) f.line = { x1: f.line.x1 * sx, y1: f.line.y1 * sy, x2: f.line.x2 * sx, y2: f.line.y2 * sy };
  f.w = w; f.h = h;
  if (f.gen) regenerate(f);       // a formula redraws at the new size rather than stretching
  else if (f.path) f.path = { ...f.path, cmds: f.path.cmds.map(c => scaleCmd(c, sx, sy)) };
}

export const scaleCmd = (c, sx, sy) => {
  const o = { ...c };
  for (const k of ['x', 'x1', 'x2']) if (k in o) o[k] *= sx;
  for (const k of ['y', 'y1', 'y2']) if (k in o) o[k] *= sy;
  return o;
};

export function regularPolygon(w, h, sides = 6) {
  const cx = w / 2, cy = h / 2, pts = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides - Math.PI / 2;
    pts.push({ x: cx + Math.cos(a) * w / 2, y: cy + Math.sin(a) * h / 2 });
  }
  return pts;
}

export function defaultTable() {
  return {
    rows: 3, cols: 3,
    colWidths: null,     // null = equal fractions
    rowHeights: null,
    headerRows: 1, footerRows: 0,
    stroke: { weight: 0.5, color: cmyk(0, 0, 0, 100) },
    fills: { odd: null, even: null },
    cells: {},           // "r,c" -> {text, colspan, rowspan, fill, stroke, align, charAttrs}
    insets: 4,
  };
}