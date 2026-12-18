/**
 * Canvas painter. Draws spreads (page pairs), frames, text and overlays.
 * All geometry is in points; the view transform maps points -> device pixels.
 */
import { Fonts, cssFont } from './fonts.js';
import { frameRegions, buildItems, composeParagraph, leadingPt, effectiveSize, shapeRun, renderText } from './compose.js';
import { cssColor, toRgb, rgbToHex, luminance } from '../core/color.js';
import * as cms from '../core/colorcms.js';
import { rotatedBounds, deg2rad, rectCenter, round } from '../core/units.js';
import { drawMathPreview } from './mathpreview.js';

export const THEME = {
  pasteboard: '#1b1d21',
  pageShadow: 'rgba(0,0,0,0.55)',
  pageFill: '#ffffff',
  margin: '#c04fd6',
  bleed: '#e0483d',
  slug: '#3ba7d8',
  column: '#c04fd6',
  guide: '#00c8d7',
  rulerGuide: '#00c8d7',
  frameEdge: '#4c8dff',
  frameEdgeMaster: '#a06bd8',
  selection: '#4c8dff',
  handleFill: '#ffffff',
  handleStroke: '#2f6fd0',
  overset: '#e0483d',
  thread: '#4c8dff',
  baselineGrid: 'rgba(110,165,255,0.38)',
  selectionText: 'rgba(76,141,255,0.30)',
  textPlaceholder: '#b9bec7',
  smartGuide: '#ff4fa3',
};

/** Vertical space between stacked spreads on the pasteboard, in points. */
export const SPREAD_GAP = 56;

export class Renderer {
  constructor(canvas, doc, view) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    // Count the context's save() depth so a throw deep inside painting can be unwound exactly
    // (see guarded()); otherwise every failed frame would leak canvas state into the next one.
    this.saveDepth = 0;
    const ctx = this.ctx, save = ctx.save.bind(ctx), restore = ctx.restore.bind(ctx);
    ctx.save = () => { this.saveDepth++; save(); };
    ctx.restore = () => { if (this.saveDepth > 0) { this.saveDepth--; restore(); } };
    this.doc = doc;
    this.view = view;          // {zoom, panX, panY, spreadIndex, showGuides,...}
    this.layoutCache = new Map();
    this.pathCache = new WeakMap();
    this.imageCache = new Map();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
  }

  invalidate(frameId = null) {
    if (frameId) this.layoutCache.delete(frameId);
    else this.layoutCache.clear();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.saveDepth = 0;   // resizing resets the context's state stack
  }

  /**
   * Every page of the document in world (pasteboard) coordinates: spreads are stacked top to bottom
   * (centred on the widest one), pages within a spread sit side by side. Bound or not, you scroll
   * through all of them, as in InDesign. `index` is the active spread (the one under the viewport
   * centre / last navigated to); `active` are its pages and x/y/width/height its rectangle, which
   * "current page" actions (paste, insert, fit) use.
   */
  spreadLayout() {
    const d = this.doc.data;
    const gap = d.setup.facingPages ? 0 : 24;
    const n = d.spreads.length;
    const idx = Math.max(0, Math.min(n - 1, this.view.spreadIndex));
    const rows = [];
    let maxW = 0;
    for (let i = 0; i < n; i++) {
      const sp = d.spreads[i];
      let w = 0, h = 0; const items = [];
      for (const pid of sp.pages) {
        const page = this.doc.page(pid);
        if (!page) continue;
        const size = this.doc.pageSize(page);
        items.push({ page, dx: w, w: size.w, h: size.h });
        w += size.w + gap; h = Math.max(h, size.h);
      }
      w = Math.max(0, w - gap);
      rows.push({ items, w, h });
      maxW = Math.max(maxW, w);
    }
    const pages = [], spreads = [];
    let y = 0;
    rows.forEach((r, i) => {
      const x0 = (maxW - r.w) / 2;
      const first = pages.length;
      for (const it of r.items) pages.push({ page: it.page, x: x0 + it.dx, y, w: it.w, h: it.h, spread: i });
      spreads.push({ index: i, x: x0, y, w: r.w, h: r.h, first, count: r.items.length });
      y += r.h + SPREAD_GAP;
    });
    const act = spreads[idx];
    if (!act) return { pages: [], spreads: [], active: [], width: 0, height: 0, x: 0, y: 0, index: 0, totalW: 0, totalH: 0 };
    return {
      pages, spreads, index: idx,
      active: pages.slice(act.first, act.first + act.count),
      x: act.x, y: act.y, width: act.w, height: act.h,
      totalW: maxW, totalH: y - SPREAD_GAP,
    };
  }

  worldToScreen(p) {
    const v = this.view;
    return { x: (p.x + v.panX) * v.zoom, y: (p.y + v.panY) * v.zoom };
  }
  screenToWorld(p) {
    const v = this.view;
    return { x: p.x / v.zoom - v.panX, y: p.y / v.zoom - v.panY };
  }

  draw(state = {}) {
    const ctx = this.ctx;
    const v = this.view;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.save();
    ctx.fillStyle = THEME.pasteboard;
    ctx.fillRect(0, 0, W, H);

    const layout = this.spreadLayout();
    // Only pages near the viewport are painted: a long document is one scroll away, not one paint away.
    const margin = 160 / v.zoom;
    const vx0 = -v.panX - margin, vy0 = -v.panY - margin;
    const vx1 = vx0 + W / this.dpr / v.zoom + margin * 2, vy1 = vy0 + H / this.dpr / v.zoom + margin * 2;
    const vis = layout.pages.filter(pl => pl.x < vx1 && pl.x + pl.w > vx0 && pl.y < vy1 && pl.y + pl.h > vy0);
    ctx.scale(this.dpr, this.dpr);
    ctx.translate(v.panX * v.zoom, v.panY * v.zoom);
    ctx.scale(v.zoom, v.zoom);

    // Bleed / slug boxes behind pages.
    for (const pl of vis) this.drawPageFurniture(pl);
    // Pages.
    for (const pl of vis) {
      ctx.save();
      ctx.shadowColor = THEME.pageShadow;
      ctx.shadowBlur = 18 / v.zoom;
      ctx.shadowOffsetY = 4 / v.zoom;
      ctx.fillStyle = THEME.pageFill;
      ctx.fillRect(pl.x, pl.y, pl.w, pl.h);
      ctx.restore();
    }
    // Baseline grid.
    if (v.showBaselineGrid) for (const pl of vis) this.drawBaselineGrid(pl);
    // Frames per page.
    for (const pl of vis) {
      const frames = this.doc.framesOn(pl.page, { includeHidden: false });
      const layerOrder = new Map(this.doc.data.layers.map((l, i) => [l.id, i]));
      const sorted = [...frames].sort((a, b) => (layerOrder.get(a.layer) ?? 0) - (layerOrder.get(b.layer) ?? 0));
      for (const f of sorted) {
        this.guarded(f, () => {
          ctx.save();
          ctx.translate(pl.x, pl.y);
          this.drawFrame(f, pl, state);
          ctx.restore();
        });
      }
    }
    // Guides above content.
    if (v.showGuides !== false) for (const pl of vis) this.drawGuides(pl);
    // Frame edges, selection, threads.
    if (v.showFrameEdges !== false) {
      for (const pl of vis) {
        const frames = this.doc.framesOn(pl.page, { includeHidden: true });
        for (const f of frames) {
          ctx.save(); ctx.translate(pl.x, pl.y);
          this.drawFrameEdge(f, pl, state);
          ctx.restore();
        }
      }
    }
    for (const pl of vis) {
      ctx.save(); ctx.translate(pl.x, pl.y);
      this.drawSelection(pl, state);
      ctx.restore();
    }
    if (state.marquee) this.drawMarquee(state.marquee);
    if (state.smartGuides) this.drawSmartGuides(state.smartGuides, layout);
    if (state.pendingShape) this.drawPendingShape(state.pendingShape);
    if (state.rotatePivot) this.drawRotateOverlay(state.rotatePivot, state.rotateDelta);
    if (state.caret) this.drawCaret(state);
    ctx.restore();
  }

  drawPageFurniture(pl) {
    const ctx = this.ctx, v = this.view;
    const b = this.doc.pageBleed(pl.page);
    const s = this.doc.data.setup.slug;
    const lw = 1 / v.zoom;
    if (b.top || b.bottom || b.left || b.right) {
      ctx.strokeStyle = THEME.bleed; ctx.lineWidth = lw;
      ctx.strokeRect(pl.x - b.left, pl.y - b.top, pl.w + b.left + b.right, pl.h + b.top + b.bottom);
    }
    if (s && (s.top || s.bottom || s.inside || s.outside)) {
      const idx = this.doc.pageIndex(pl.page.id);
      const recto = this.doc.data.setup.facingPages ? idx % 2 === 0 : true;
      const sl = recto ? s.inside : s.outside, sr = recto ? s.outside : s.inside;
      ctx.strokeStyle = THEME.slug; ctx.lineWidth = lw;
      ctx.strokeRect(pl.x - b.left - sl, pl.y - b.top - s.top,
        pl.w + b.left + b.right + sl + sr, pl.h + b.top + b.bottom + s.top + s.bottom);
    }
  }

  drawGuides(pl) {
    const ctx = this.ctx, v = this.view;
    const m = this.doc.pageMargins(pl.page);
    const lw = 1 / v.zoom;
    ctx.lineWidth = lw;
    ctx.strokeStyle = THEME.margin;
    ctx.strokeRect(pl.x + m.left, pl.y + m.top, pl.w - m.left - m.right, pl.h - m.top - m.bottom);
    // Column guides.
    const cols = this.doc.data.setup.columns;
    if (cols.count > 1) {
      const cw = (pl.w - m.left - m.right - cols.gutter * (cols.count - 1)) / cols.count;
      ctx.save();
      ctx.setLineDash([4 / v.zoom, 3 / v.zoom]);
      for (let i = 0; i < cols.count; i++) {
        const x = pl.x + m.left + i * (cw + cols.gutter);
        ctx.strokeRect(x, pl.y + m.top, cw, pl.h - m.top - m.bottom);
      }
      ctx.restore();
    }
    // Ruler guides.
    ctx.strokeStyle = THEME.rulerGuide;
    for (const g of pl.page.guides || []) {
      ctx.beginPath();
      if (g.orientation === 'h') { ctx.moveTo(pl.x, pl.y + g.at); ctx.lineTo(pl.x + pl.w, pl.y + g.at); }
      else { ctx.moveTo(pl.x + g.at, pl.y); ctx.lineTo(pl.x + g.at, pl.y + pl.h); }
      ctx.stroke();
    }
  }

  drawBaselineGrid(pl) {
    const ctx = this.ctx, v = this.view;
    const inc = this.doc.data.setup.baselineGrid || 12;
    const start = this.doc.pageMargins(pl.page).top;
    ctx.strokeStyle = THEME.baselineGrid;
    ctx.lineWidth = 1 / v.zoom;
    ctx.beginPath();
    for (let y = start; y < pl.h; y += inc) {
      ctx.moveTo(pl.x, pl.y + y); ctx.lineTo(pl.x + pl.w, pl.y + y);
    }
    ctx.stroke();
  }

  /* ------------------------------ frames ------------------------------ */

  applyTransform(f) {
    const ctx = this.ctx;
    const p = f.props;
    if (p.rotation || p.shear || p.flipH || p.flipV) {
      const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
      ctx.translate(c.x, c.y);
      if (p.rotation) ctx.rotate(deg2rad(p.rotation));
      if (p.shear) ctx.transform(1, 0, Math.tan(deg2rad(p.shear)), 1, 0, 0);
      if (p.flipH) ctx.scale(-1, 1);
      if (p.flipV) ctx.scale(1, -1);
      ctx.translate(-c.x, -c.y);
    }
  }

  /**
   * The frame's outline as a Path2D. A drawn path can hold tens of thousands of commands (a halftone has
   * nine thousand dots), so it is built once and replayed natively. Edits replace a path's command list
   * rather than change it, so the list itself identifies the cached shape.
   */
  pathFor(f) {
    const p = f.props;
    if (f.type === 'path' && f.path?.cmds?.length) {
      const cmds = f.path.cmds;
      const hit = this.pathCache.get(cmds);
      if (hit && hit.x === f.x && hit.y === f.y && hit.n === cmds.length) return hit.P;
      // One SVG path string is parsed natively: far faster than a call per command (18 ms against 260 for a halftone).
      const n = (v) => Math.round(v * 1000) / 1000;
      const d = [];
      for (const c of cmds) {
        if (c.op === 'M') d.push(`M${n(f.x + c.x)} ${n(f.y + c.y)}`);
        else if (c.op === 'L') d.push(`L${n(f.x + c.x)} ${n(f.y + c.y)}`);
        else if (c.op === 'C') d.push(`C${n(f.x + c.x1)} ${n(f.y + c.y1)} ${n(f.x + c.x2)} ${n(f.y + c.y2)} ${n(f.x + c.x)} ${n(f.y + c.y)}`);
        else if (c.op === 'Q') d.push(`Q${n(f.x + c.x1)} ${n(f.y + c.y1)} ${n(f.x + c.x)} ${n(f.y + c.y)}`);
        else if (c.op === 'Z') d.push('Z');
      }
      const P = new Path2D(d.join(''));
      this.pathCache.set(cmds, { x: f.x, y: f.y, n: cmds.length, P });
      return P;
    }
    const P = new Path2D();
    if (f.type === 'ellipse') {
      P.ellipse(f.x + f.w / 2, f.y + f.h / 2, Math.abs(f.w) / 2, Math.abs(f.h) / 2, 0, 0, Math.PI * 2);
    } else if (f.type === 'polygon' && f.points?.length) {
      f.points.forEach((pt, i) => i ? P.lineTo(f.x + pt.x, f.y + pt.y) : P.moveTo(f.x + pt.x, f.y + pt.y));
      P.closePath();
    } else if (p.cornerRadius || p.corners) {
      const r = p.corners || { tl: p.cornerRadius, tr: p.cornerRadius, br: p.cornerRadius, bl: p.cornerRadius };
      roundRect(P, f.x, f.y, f.w, f.h, r);
    } else {
      P.rect(f.x, f.y, f.w, f.h);
    }
    return P;
  }

  /** Display colour: applies press soft-proofing when enabled (chrome excluded). */
  displayColor(color, alpha = 1) {
    const c = this.view.softProof ? cms.softProof(color, this.view.press || 'coated') : color;
    return cssColor(c, alpha);
  }

  /**
   * Run one frame's painting so that a failure cannot take the canvas down with it: the error is
   * reported once per frame, and every save() the frame left open is unwound, so transform, clip
   * and alpha are exactly as they were for the next frame.
   */
  guarded(f, paint) {
    const depth = this.saveDepth;
    try { paint(); }
    catch (e) { this.reportPaintError(f, e); }
    finally { while (this.saveDepth > depth) this.ctx.restore(); }
  }

  /** Log a paint failure once per frame id (a redraw loop would otherwise flood the console). */
  reportPaintError(f, e) {
    this._paintErrors ||= new Set();
    if (this._paintErrors.has(f.id)) return;
    this._paintErrors.add(f.id);
    console.error(`Paint failed for frame ${f.id} (${f.type}):`, e);
  }

  paintShape(f) {
    const ctx = this.ctx;
    const p = f.props;
    const P = this.pathFor(f);
    if (p.gradient) {
      ctx.save();
      ctx.fillStyle = makeGradient(this, ctx, f, p.gradient);
      ctx.globalAlpha = p.opacity ?? 1;
      // Typst stretches a radial gradient to its shape; squash the circle the same way.
      if (p.gradient.type === 'radial' && f.w && f.h) {
        const cx = f.x + f.w / 2, cy = f.y + f.h / 2, m = Math.max(f.w, f.h);
        ctx.translate(cx, cy); ctx.scale(f.w / m, f.h / m); ctx.translate(-cx, -cy);
      }
      ctx.fill(P);
      ctx.restore();
    } else if (p.fill && p.fill.space !== 'none') {
      ctx.fillStyle = this.displayColor(p.fill, (p.fillOpacity ?? 1) * (p.opacity ?? 1));
      ctx.fill(P);
    }
    if (p.stroke && p.stroke.space !== 'none' && p.strokeWeight > 0) {
      ctx.strokeStyle = this.displayColor(p.stroke, p.opacity ?? 1);
      ctx.lineWidth = p.strokeWeight;
      ctx.lineCap = p.strokeCap || 'butt';
      ctx.lineJoin = p.strokeJoin || 'miter';
      ctx.setLineDash(dashPattern(p.dash, p.strokeWeight));
      ctx.stroke(P);
      ctx.setLineDash([]);
    }
  }

  drawFrame(f, pl, state) {
    const ctx = this.ctx;
    const p = f.props;
    if (p.visible === false) return;
    ctx.save();
    this.applyTransform(f);
    // Blend mode: canvas composite operations share the CSS blend-mode names, so the value is used
    // as is (it blends against everything painted below, page included — the PDF export matches).
    if (p.blendMode && p.blendMode !== 'normal') ctx.globalCompositeOperation = p.blendMode;
    // Shapes, lines and images apply opacity to their own paint; the rest take it as a group alpha.
    if ((f.type === 'text' || f.type === 'table' || f.type === 'math') && p.opacity != null && p.opacity < 1) ctx.globalAlpha = p.opacity;
    if (p.shadow) {
      ctx.shadowColor = this.displayColor(p.shadow.color, p.shadow.opacity ?? 0.5);
      ctx.shadowBlur = p.shadow.blur || 0;
      ctx.shadowOffsetX = p.shadow.dx || 0;
      ctx.shadowOffsetY = p.shadow.dy || 0;
    }
    switch (f.type) {
      case 'rect': case 'ellipse': case 'polygon': case 'path':
        this.paintShape(f); break;
      case 'line': this.drawLine(f); break;
      case 'image': this.drawImage(f); break;
      case 'text': this.drawText(f, pl, state); break;
      case 'table': this.drawTable(f); break;
      case 'math': this.drawMathPlaceholder(f); break;
      case 'group':
        if (f.clip) { ctx.beginPath(); ctx.rect(f.x, f.y, f.w, f.h); ctx.clip(); }
        for (const c of f.children || []) {
          ctx.save(); ctx.translate(f.x, f.y); this.drawFrame(c, pl, state); ctx.restore();
        }
        break;
    }
    ctx.restore();
  }

  drawLine(f) {
    const ctx = this.ctx, p = f.props;
    const l = f.line || { x1: 0, y1: 0, x2: f.w, y2: f.h };
    ctx.beginPath();
    ctx.moveTo(f.x + l.x1, f.y + l.y1);
    ctx.lineTo(f.x + l.x2, f.y + l.y2);
    ctx.strokeStyle = this.displayColor(p.stroke || { space: 'rgb', r: 0, g: 0, b: 0 }, p.opacity ?? 1);
    ctx.lineWidth = p.strokeWeight || 1;
    ctx.lineCap = p.strokeCap || 'butt';
    ctx.setLineDash(dashPattern(p.dash, p.strokeWeight || 1));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  drawImage(f) {
    const ctx = this.ctx;
    const asset = f.assetId ? this.doc.asset(f.assetId) : null;
    const ip = f.image || {};
    if (!asset) {
      // Empty placeholder with the classic crossed box.
      ctx.save();
      ctx.fillStyle = '#eceef1';
      ctx.fillRect(f.x, f.y, f.w, f.h);
      ctx.strokeStyle = '#b9bec7'; ctx.lineWidth = 1 / this.view.zoom;
      ctx.strokeRect(f.x, f.y, f.w, f.h);
      ctx.beginPath();
      ctx.moveTo(f.x, f.y); ctx.lineTo(f.x + f.w, f.y + f.h);
      ctx.moveTo(f.x + f.w, f.y); ctx.lineTo(f.x, f.y + f.h);
      ctx.stroke();
      ctx.restore();
      return;
    }
    let img = this.imageCache.get(asset.id);
    if (!img) {
      img = new Image();
      img.onload = () => { this.onImageLoad?.(); };
      img.src = `data:${asset.mime};base64,${asset.data}`;
      this.imageCache.set(asset.id, img);
    }
    if (!img.complete || !img.naturalWidth) return;
    ctx.save();
    ctx.clip(this.pathFor(f));
    const fit = ip.fit || 'contain';
    const ar = img.naturalWidth / img.naturalHeight;
    let dw = f.w, dh = f.h;
    if (fit === 'contain') { if (f.w / f.h > ar) dw = f.h * ar; else dh = f.w / ar; }
    else if (fit === 'cover') { if (f.w / f.h > ar) dh = f.w / ar; else dw = f.h * ar; }
    const ax = ip.alignX === 'left' ? 0 : ip.alignX === 'right' ? 1 : 0.5;
    const ay = ip.alignY === 'top' ? 0 : ip.alignY === 'bottom' ? 1 : 0.5;
    ctx.globalAlpha = f.props.opacity ?? 1;
    ctx.drawImage(img, f.x + (f.w - dw) * ax, f.y + (f.h - dh) * ay, dw, dh);
    ctx.restore();
  }

  drawMathPlaceholder(f) {
    const ctx = this.ctx;
    const rect = { x: f.x, y: f.y, w: f.w, h: f.h };
    ctx.save();
    if (drawMathPreview(ctx, f.math?.source, rect, { color: '#111' })) { ctx.restore(); return; }
    // Unparseable source: show it verbatim so nothing is silently hidden.
    ctx.fillStyle = '#f7f8fa';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = '#6b7280';
    ctx.font = `${Math.min(11, f.h * 0.4)}px "Libertinus Mono", monospace`;
    ctx.textBaseline = 'middle';
    ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
    ctx.fillText(f.math?.source || '', rect.x + 4, rect.y + rect.h / 2);
    ctx.restore();
  }

  /* ------------------------------- text ------------------------------- */

  layoutFor(f, pl) {
    const key = f.id;
    const story = this.doc.story(f.storyId);
    if (!story) return null;
    const sig = JSON.stringify([f.x, f.y, f.w, f.h, f.text, story.blocks, this.doc.data.paraStyles, this.doc.data.charStyles]);
    const hit = this.layoutCache.get(key);
    if (hit && hit.sig === sig) return hit.value;
    const regions = frameRegions(f);
    const items = buildItems(this.doc, story);
    const out = { regions, lines: [], overset: false };
    let bi = 0, li = 0;
    for (const reg of regions) {
      let y = reg.y, gap = null;                      // space the previous paragraph asked for below it
      while (bi < items.length) {
        const P = items[bi];
        const indent = P.para.firstIndent || 0;
        const left = (P.para.leftIndent || 0) + (P.marker?.indent || 0);
        const width = Math.max(1, reg.w - left - (P.para.rightIndent || 0));
        const lines = composeParagraph(P, P.para, width, { firstWidth: width - indent });
        // Neighbouring block spacing does not add up in Typst: the larger of the two wins.
        if (li === 0 && gap != null) y += Math.max(gap, P.para.spaceBefore || 0);
        gap = null;
        if (!lines.length) { bi++; li = 0; continue; }
        const from = li;
        let placedAny = false;
        for (let k = from; k < lines.length; k++) {
          const L = lines[k];
          if (y + L.leading > reg.y + reg.h + 0.5) break;
          out.lines.push({ ...L, y: y + (L.capHeight ?? L.ascent), x: reg.x + left + (k === 0 ? indent : 0), blockIndex: P.blockIndex, lineIndex: k, region: reg, marker: k === 0 ? P.marker : null });
          y += L.leading;
          placedAny = true;
          li = k + 1;
        }
        if (!placedAny) break;
        if (li >= lines.length) { bi++; li = 0; gap = P.para.spaceAfter || 0; }
        else break;
      }
    }
    out.overset = bi < items.length;
    this.layoutCache.set(key, { sig, value: out });
    return out;
  }

  drawText(f, pl, state) {
    const ctx = this.ctx, v = this.view;
    const tf = f.text || {};
    // Frame background/stroke.
    if ((f.props.fill && f.props.fill.space !== 'none') || (f.props.stroke && f.props.stroke.space !== 'none')) {
      this.paintShape(f);
    }
    const layout = this.layoutFor(f, pl);
    if (!layout) return;
    ctx.save();
    if (tf.clipToFrame !== false) ctx.clip(this.pathFor(f));

    // Column rules.
    if (tf.columns > 1 && tf.columnRule) {
      const regs = layout.regions;
      ctx.strokeStyle = this.displayColor(tf.columnRule.color || { space: 'rgb', r: 0, g: 0, b: 0 });
      ctx.lineWidth = tf.columnRule.weight || 0.5;
      for (let i = 1; i < regs.length; i++) {
        const x = (regs[i - 1].x + regs[i - 1].w + regs[i].x) / 2;
        ctx.beginPath(); ctx.moveTo(x, regs[i].y); ctx.lineTo(x, regs[i].y + regs[i].h); ctx.stroke();
      }
    }

    const editing = state.editingFrameId === f.id;
    if (editing && state.caret && state.caretAnchor) {
      ctx.fillStyle = THEME.selectionText;
      for (const r of this.selectionRects(f, pl, state.caretAnchor, state.caret)) {
        ctx.fillRect(r.x, r.y, r.w, r.h);
      }
    }
    for (const L of layout.lines) {
      this.drawLineText(L, f, state, editing);
    }
    ctx.restore();

    // Overset marker.
    if (layout.overset) {
      const s = 8 / v.zoom;
      ctx.save();
      ctx.fillStyle = THEME.overset;
      const bx = f.x + f.w - s * 1.6, by = f.y + f.h - s * 1.6;
      ctx.fillRect(bx, by, s * 1.4, s * 1.4);
      ctx.fillStyle = '#fff';
      ctx.fillRect(bx + s * 0.55, by + s * 0.2, s * 0.3, s);
      ctx.fillRect(bx + s * 0.2, by + s * 0.55, s, s * 0.3);
      ctx.restore();
    }
  }

  drawLineText(L, f, state, editing) {
    if (L.marker) {
      const { text, char, indent, width } = L.marker;
      const item = { kind: 'word', text, char, x: 0, w: width, renderWidth: width, blockOffset: 0, runOffset: 0 };
      this.drawLineText({ ...L, marker: null, x: L.x - indent, items: [item] }, f, state, false);
    }
    const ctx = this.ctx, v = this.view;
    const zoomPx = v.zoom;
    for (const it of L.items) {
      if (it.kind !== 'word' || !it.text) continue;
      const c = it.char;
      const size = effectiveSize(c);
      const x = L.x + it.x;
      let y = L.y + (c.baselineShift || 0);
      if (c.position === 'super') y -= size * 0.5;
      if (c.position === 'sub') y += size * 0.25;

      ctx.save();
      const hs = (c.hScale || 100) / 100, vs = (c.vScale || 100) / 100;
      if (hs !== 1 || vs !== 1 || c.skew) {
        ctx.translate(x, y);
        if (c.skew) ctx.transform(1, 0, -Math.tan(deg2rad(c.skew)), 1, 0, 0);
        ctx.scale(hs, vs);
        ctx.translate(-x, -y);
      }
      // Case handling and small caps live in compose.shapeRun so measuring, painting and
      // caret geometry agree. Positions carry advance + kerning + tracking.
      const drawSize = size;
      const fontStr = (sz) => `${c.style === 'italic' ? 'italic ' : ''}${c.weight || 400} ${sz}px "${c.font}", serif`;
      ctx.font = fontStr(drawSize);
      ctx.textBaseline = 'alphabetic';
      const fill = this.displayColor(c.fill, c.opacity ?? 1);

      // Highlight behind the run.
      if (c.highlight && c.highlight.space !== 'none') {
        const m = Fonts.metrics(c.font, size, c.weight, c.style);
        ctx.fillStyle = this.displayColor(c.highlight);
        ctx.fillRect(x, y - m.ascent, it.renderWidth ?? it.w, m.ascent - m.descent);
      }
      ctx.fillStyle = fill;

      // Draw glyph-by-glyph whenever tracking, small caps or justification apply. Positioning
      // from bare advances would drop tracking/kerning and leave gaps ("VOL UME").
      const tracking = c.tracking || 0;
      const shaped = shapeRun(it.text, c);
      const targetW = it.renderWidth ?? it.w;
      if (tracking || c.case === 'smallcaps' || Math.abs(shaped.width * hs - targetW) > 0.05) {
        const gaps = shaped.glyphs.length > 1 ? shaped.glyphs.length - 1 : 0;
        // Whatever the composer added beyond the natural (tracked, kerned) width is
        // justification; spread it between glyphs.
        const extraPer = gaps ? (targetW / hs - shaped.width) / gaps : 0;
        for (let i = 0; i < shaped.glyphs.length; i++) {
          const g = shaped.glyphs[i];
          if (g.size !== drawSize) ctx.font = fontStr(g.size);
          if (g.smcp) ctx.fontVariantCaps = 'small-caps';
          ctx.fillText(g.draw ?? g.ch, x + g.x + extraPer * i, y);
          if (c.stroke && c.stroke.space !== 'none') this.strokeGlyphs(c, g.draw ?? g.ch, x + g.x + extraPer * i, y);
          if (g.smcp) ctx.fontVariantCaps = 'normal';
          if (g.size !== drawSize) ctx.font = fontStr(drawSize);
        }
      } else {
        ctx.fillText(renderText(it.text, c), x, y);
        if (c.stroke && c.stroke.space !== 'none') this.strokeGlyphs(c, renderText(it.text, c), x, y);
      }

      const m = Fonts.metrics(c.font, size, c.weight, c.style);
      const w = it.renderWidth ?? it.w;
      if (c.underline) {
        ctx.strokeStyle = this.displayColor(c.underlineColor || c.fill);
        ctx.lineWidth = c.underlineWeight || Math.max(0.4, size * 0.05);
        const uy = y + (c.underlineOffset ?? size * 0.12);
        ctx.beginPath(); ctx.moveTo(x, uy); ctx.lineTo(x + w, uy); ctx.stroke();
      }
      if (c.strike) {
        ctx.strokeStyle = this.displayColor(c.strikeColor || c.fill);
        ctx.lineWidth = Math.max(0.4, size * 0.05);
        const sy = y - m.xHeight * 0.5;
        ctx.beginPath(); ctx.moveTo(x, sy); ctx.lineTo(x + w, sy); ctx.stroke();
      }
      if (c.overline) {
        ctx.strokeStyle = this.displayColor(c.fill);
        ctx.lineWidth = Math.max(0.4, size * 0.05);
        ctx.beginPath(); ctx.moveTo(x, y - m.ascent); ctx.lineTo(x + w, y - m.ascent); ctx.stroke();
      }
      if (c.link) {
        ctx.strokeStyle = 'rgba(76,141,255,0.7)';
        ctx.lineWidth = 0.5;
        ctx.beginPath(); ctx.moveTo(x, y + 1.5); ctx.lineTo(x + w, y + 1.5); ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** The outline of outlined text. Round joins: sharp ones spike on the inner corners of heavy letters. */
  strokeGlyphs(c, text, x, y) {
    const ctx = this.ctx;
    ctx.strokeStyle = this.displayColor(c.stroke);
    ctx.lineWidth = c.strokeWeight || 0.3;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
  }

  drawTable(f) {
    const ctx = this.ctx;
    const t = f.table;
    const colW = t.colWidths || Array(t.cols).fill(f.w / t.cols);
    const rowHeights = t.rowHeights || Array(t.rows).fill(f.h / t.rows);
    let y = f.y;
    for (let r = 0; r < t.rows; r++) {
      let x = f.x;
      const rowH = rowHeights[r] ?? 20;
      for (let c = 0; c < t.cols; c++) {
        const cell = t.cells?.[`${r},${c}`];
        const w = colW[c], h = rowH;
        const fill = cell?.fill || (r < t.headerRows ? { space: 'rgb', r: 240, g: 242, b: 246 } : null);
        if (fill && fill.space !== 'none') { ctx.fillStyle = this.displayColor(fill); ctx.fillRect(x, y, w, h); }
        if (t.stroke?.color && t.stroke.color.space !== 'none') {
          ctx.strokeStyle = this.displayColor(t.stroke.color);
          ctx.lineWidth = t.stroke.weight || 0.5;
          ctx.strokeRect(x, y, w, h);
        }
        if (cell?.text) {
          ctx.fillStyle = '#111';
          ctx.font = `${r < t.headerRows ? '600 ' : ''}9px "Libertinus Sans", sans-serif`;
          ctx.textBaseline = 'middle';
          ctx.save();
          ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
          ctx.fillText(cell.text, x + (t.insets ?? 4), y + h / 2);
          ctx.restore();
        }
        x += w;
      }
      y += rowH;
    }
  }

  /* --------------------------- caret & hit testing --------------------------- */

  /**
   * Map a click to a character offset inside a block. Walks the laid-out lines
   * and, within each word, the shaped glyph positions — so the caret lands
   * where the user clicked even when the frame mixes fonts and sizes.
   */
  hitText(f, pl, world) {
    const layout = this.layoutFor(f, pl);
    if (!layout?.lines.length) return null;
    // The line under the pointer: the right column first, then the nearest line in it.
    let best = null;
    for (const L of layout.lines) {
      const left = L.x, right = L.x + Math.max(L.targetWidth || 0, L.width || 0);
      const top = L.y - (L.capHeight ?? L.ascent), bottom = L.y + Math.abs(L.descent);
      const dx = Math.max(0, left - world.x, world.x - right);
      const dy = Math.max(0, top - world.y, world.y - bottom);
      if (!best || dx < best.dx || (dx === best.dx && dy < best.dy)) best = { L, dx, dy };
    }
    const offset = this.offsetAtX(best.L, world.x);
    return { blockIndex: best.L.blockIndex, offset, ...(offset === this.hyphenEnd(best.L) ? { lineEnd: true } : {}) };
  }

  /** Screen-space caret rectangle for a document caret position. */
  caretRect(f, pl, caret) {
    const layout = this.layoutFor(f, pl);
    if (!layout || !caret) return null;
    let past = null;                                  // the last line starting at or before the caret
    for (const L of layout.lines) {
      if (L.blockIndex !== caret.blockIndex) continue;
      if ((L.items[0]?.blockOffset ?? L.start ?? 0) <= caret.offset) past = L;
      // The end of a hyphenated line is also the start of the next, and the caret belongs there
      // unless it was put at this line's end (End, or a click past the hyphen).
      if (!caret.lineEnd && this.hyphenEnd(L) === caret.offset && layout.lines[layout.lines.indexOf(L) + 1]?.blockIndex === L.blockIndex) continue;
      const x = this.xOnLine(L, caret.offset);
      if (x != null) return this.caretBox(L, x);
    }
    // In the spaces a line ends with, which are not laid out: carry on past the last word.
    const last = past?.items[past.items.length - 1];
    if (last) {
      const beyond = caret.offset - ((last.blockOffset ?? 0) + last.text.length);
      const space = Fonts.measure(' ', last.char.font, last.char.size, last.char.weight, last.char.style);
      return this.caretBox(past, past.x + last.x + (last.renderWidth ?? last.w) + Math.max(0, beyond) * space);
    }
    return null;
  }

  /** The block offset at which a hyphenated line breaks its word, or null for any other line. */
  hyphenEnd(L) {
    const last = L.items?.[L.items.length - 1];
    return last?.isHyphen ? (last.blockOffset ?? 0) + last.text.length : null;
  }

  /** Where block offset `offset` falls on line `L` (page-local x), or null if the line does not hold it. */
  xOnLine(L, offset) {
    if (!L.items.length) {
      if (offset !== L.start) return null;
      const slack = L.para?.align === 'center' ? 0.5 : L.para?.align === 'right' ? 1 : 0;
      return L.x + (L.targetWidth || 0) * slack;
    }
    for (const it of L.items) {
      const start = it.blockOffset ?? 0;
      if (offset < start || offset > start + (it.text?.length ?? 0)) continue;
      // Within this item: find the exact glyph boundary.
      const shaped = shapeRun(it.text, it.char);
      const local = offset - start;
      if (local <= 0) return L.x + it.x;
      if (local >= shaped.glyphs.length) return L.x + it.x + (it.renderWidth ?? it.w);
      const g = shaped.glyphs[local - 1];
      return L.x + it.x + g.x + g.adv;
    }
    return null;
  }

  caretBox(L, x) {
    const c = L.items[0]?.char || L.domChar;
    const cap = L.capHeight ?? Fonts.metrics(c?.font || 'Libertinus Serif', L.maxSize, c?.weight || 400, c?.style || 'normal').capHeight;
    return { x, y: L.y - cap, height: cap + Math.abs(L.descent) };
  }

  /**
   * The caret position on laid-out line `L` that is horizontally nearest to `x` (page-local), as a block
   * offset. Used by Up/Down so the caret keeps its column as it crosses lines.
   */
  offsetAtX(L, x) {
    if (!L.items?.length) return L.start ?? 0;
    let best = { d: Infinity, off: L.items[0].blockOffset ?? 0 };
    const consider = (off, px) => { const d = Math.abs(px - x); if (d < best.d) best = { d, off }; };
    for (const it of L.items) {
      const x0 = L.x + it.x, start = it.blockOffset ?? 0;
      consider(start, x0);
      const shaped = shapeRun(it.text, it.char);
      const n = Math.min(shaped.glyphs.length, it.text.length);
      for (let gi = 0; gi < n; gi++) { const g = shaped.glyphs[gi]; consider(start + gi + 1, x0 + g.x + g.adv); }
      if (n < it.text.length) consider(start + it.text.length, x0 + (it.renderWidth ?? it.w));
    }
    return best.off;
  }

  /**
   * Rectangles covering a caret selection, in page-local coordinates.
   *
   * A selection can span lines and paragraphs, so every covered line gets its
   * own rect between the two endpoints. Returns [] when the selection is
   * collapsed (a bare caret), so callers need not special-case it.
   */
  selectionRects(f, pl, a, b) {
    if (!a || !b) return [];
    const swap = (a.blockIndex > b.blockIndex) ||
      (a.blockIndex === b.blockIndex && a.offset > b.offset);
    const lo = swap ? b : a;
    const hi = swap ? a : b;
    if (lo.blockIndex === hi.blockIndex && lo.offset === hi.offset) return [];
    const layout = this.layoutFor(f, pl);
    if (!layout) return [];
    const rects = [];
    for (const L of layout.lines) {
      if (L.blockIndex < lo.blockIndex || L.blockIndex > hi.blockIndex) continue;
      const items = L.items || [];
      if (!items.length) continue;
      const first = items[0], last = items[items.length - 1];
      const lineStart = first.blockOffset ?? 0;
      const lineEnd = (last.blockOffset ?? 0) + (last.text?.length ?? 0);
      const s = lo.blockIndex === L.blockIndex ? Math.max(lineStart, lo.offset) : lineStart;
      const e = hi.blockIndex === L.blockIndex ? Math.min(lineEnd, hi.offset) : lineEnd;
      if (e <= s) continue;
      // Measured on this line itself: an offset at a hyphen break is on two lines.
      const x1 = this.xOnLine(L, s), x2 = this.xOnLine(L, e);
      if (x1 == null || x2 == null) continue;
      const box = this.caretBox(L, x1);
      rects.push({ x: Math.min(x1, x2), y: box.y, w: Math.abs(x2 - x1), h: box.height });
    }
    return rects;
  }

  /** Draw the blinking insertion caret while a frame is being edited. */
  drawCaret(state) {
    if (!state.caret || !state.caretFrameId || state.caretVisible === false) return;
    const pl = state.caretPageLayout;
    if (!pl) return;
    const found = this.doc.findFrame(state.caretFrameId);
    if (!found) return;
    const ctx = this.ctx, v = this.view;
    const rect = this.caretRect(found.frame, pl, state.caret);
    if (!rect) return;
    ctx.save();
    ctx.translate(pl.x, pl.y);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = Math.max(0.75, 1 / v.zoom);
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.height);
    ctx.stroke();
    ctx.restore();
  }

  /* ----------------------------- overlays ----------------------------- */

  drawFrameEdge(f, pl, state) {
    const ctx = this.ctx, v = this.view;
    if (f.props.visible === false) return;
    const selected = state.selection?.includes(f.id);
    if (selected) return;
    if (f.type !== 'text' && f.type !== 'image' && f.type !== 'group' && f.type !== 'table') return;
    ctx.save();
    this.applyTransform(f);
    ctx.strokeStyle = f._fromMaster ? THEME.frameEdgeMaster : THEME.frameEdge;
    ctx.lineWidth = 1 / v.zoom;
    ctx.globalAlpha = 0.75;
    ctx.strokeRect(f.x, f.y, f.w, f.h);
    // Text thread ports.
    if (f.type === 'text') {
      const s = 5 / v.zoom;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff';
      ctx.fillRect(f.x - s / 2, f.y + 2, s, s);
      ctx.strokeRect(f.x - s / 2, f.y + 2, s, s);
      ctx.fillRect(f.x + f.w - s / 2, f.y + f.h - 2 - s, s, s);
      ctx.strokeRect(f.x + f.w - s / 2, f.y + f.h - 2 - s, s, s);
    }
    ctx.restore();
  }

  drawSelection(pl, state) {
    const ctx = this.ctx, v = this.view;
    const sel = state.selection || [];
    if (!sel.length) return;
    const frames = this.doc.framesOn(pl.page, { includeHidden: true }).filter(f => sel.includes(f.id));
    if (!frames.length) return;
    ctx.save();
    ctx.strokeStyle = THEME.selection;
    ctx.lineWidth = 1.25 / v.zoom;
    let bounds = null;
    for (const f of frames) {
      const b = rotatedBounds({ x: f.x, y: f.y, w: f.w, h: f.h }, f.props.rotation);
      bounds = bounds ? unionRect(bounds, b) : b;
      ctx.save();
      this.applyTransform(f);
      ctx.strokeRect(f.x, f.y, f.w, f.h);
      ctx.restore();
    }
    if (state.editingFrameId) { ctx.restore(); return; }
    // Handles on the union bounds.
    const hs = 6 / v.zoom;
    ctx.fillStyle = THEME.handleFill;
    ctx.strokeStyle = THEME.handleStroke;
    ctx.lineWidth = 1 / v.zoom;
    for (const h of handlePoints(bounds)) {
      ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
      ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
    }
    // Rotation handle.
    const top = { x: bounds.x + bounds.w / 2, y: bounds.y - 18 / v.zoom };
    ctx.beginPath();
    ctx.moveTo(bounds.x + bounds.w / 2, bounds.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(top.x, top.y, hs / 2, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  /** Pivot crosshair, radius line and live angle badge while rotating. */
  drawRotateOverlay(pivot, delta) {
    const ctx = this.ctx, v = this.view;
    const r = 26 / v.zoom;
    ctx.save();
    ctx.strokeStyle = THEME.selection;
    ctx.lineWidth = 1 / v.zoom;
    ctx.beginPath();
    ctx.arc(pivot.x, pivot.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pivot.x - r * 0.4, pivot.y); ctx.lineTo(pivot.x + r * 0.4, pivot.y);
    ctx.moveTo(pivot.x, pivot.y - r * 0.4); ctx.lineTo(pivot.x, pivot.y + r * 0.4);
    ctx.stroke();
    if (delta != null) {
      const a = deg2rad(delta - 90);
      ctx.beginPath();
      ctx.moveTo(pivot.x, pivot.y);
      ctx.lineTo(pivot.x + Math.cos(a) * r, pivot.y + Math.sin(a) * r);
      ctx.stroke();
      const label = `${round(delta, 1)}°`;
      ctx.font = `${11 / v.zoom}px "Inter", sans-serif`;
      const tw = ctx.measureText(label).width;
      const bx = pivot.x + r * 0.7, by = pivot.y - r * 0.9;
      ctx.fillStyle = 'rgba(20,22,26,0.92)';
      ctx.fillRect(bx, by - 12 / v.zoom, tw + 10 / v.zoom, 16 / v.zoom);
      ctx.fillStyle = '#dfe3e8';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 5 / v.zoom, by - 4 / v.zoom);
    }
    ctx.restore();
  }

  drawMarquee(m) {
    const ctx = this.ctx, v = this.view;
    ctx.save();
    ctx.strokeStyle = THEME.selection;
    ctx.fillStyle = 'rgba(76,141,255,0.12)';
    ctx.lineWidth = 1 / v.zoom;
    const r = normRect(m);
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  drawSmartGuides(guides, layout) {
    const ctx = this.ctx, v = this.view;
    ctx.save();
    ctx.strokeStyle = THEME.smartGuide;
    ctx.lineWidth = 1 / v.zoom;
    ctx.setLineDash([3 / v.zoom, 3 / v.zoom]);
    for (const g of guides) {
      ctx.beginPath();
      if (g.axis === 'x') { ctx.moveTo(g.at, g.from); ctx.lineTo(g.at, g.to); }
      else { ctx.moveTo(g.from, g.at); ctx.lineTo(g.to, g.at); }
      ctx.stroke();
    }
    ctx.restore();
  }

  drawPendingShape(s) {
    const ctx = this.ctx, v = this.view;
    ctx.save();
    ctx.strokeStyle = THEME.selection;
    ctx.lineWidth = 1 / v.zoom;
    ctx.setLineDash([4 / v.zoom, 3 / v.zoom]);
    const r = normRect(s);
    if (s.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.type === 'line') {
      ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.lineTo(s.x1, s.y1); ctx.stroke();
    } else {
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    ctx.restore();
  }
}

/* ------------------------------ utilities ------------------------------ */

export function handlePoints(r) {
  return [
    { x: r.x, y: r.y, cursor: 'nwse', id: 'nw' },
    { x: r.x + r.w / 2, y: r.y, cursor: 'ns', id: 'n' },
    { x: r.x + r.w, y: r.y, cursor: 'nesw', id: 'ne' },
    { x: r.x + r.w, y: r.y + r.h / 2, cursor: 'ew', id: 'e' },
    { x: r.x + r.w, y: r.y + r.h, cursor: 'nwse', id: 'se' },
    { x: r.x + r.w / 2, y: r.y + r.h, cursor: 'ns', id: 's' },
    { x: r.x, y: r.y + r.h, cursor: 'nesw', id: 'sw' },
    { x: r.x, y: r.y + r.h / 2, cursor: 'ew', id: 'w' },
  ];
}

export function normRect(m) {
  const x = Math.min(m.x0, m.x1), y = Math.min(m.y0, m.y1);
  return { x, y, w: Math.abs(m.x1 - m.x0), h: Math.abs(m.y1 - m.y0) };
}

export function unionRect(a, b) {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function roundRect(ctx, x, y, w, h, r) {
  const max = Math.min(Math.abs(w), Math.abs(h)) / 2;
  const tl = Math.min(r.tl || 0, max), tr = Math.min(r.tr || 0, max);
  const br = Math.min(r.br || 0, max), bl = Math.min(r.bl || 0, max);
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr) ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  if (br) ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  if (bl) ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  if (tl) ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

function dashPattern(dash, weight) {
  const w = weight || 1;
  if (Array.isArray(dash)) return dash.length % 2 ? [...dash, ...dash] : dash.slice();
  switch (dash) {
    case 'dashed': return [3 * w, 3 * w];
    case 'dotted': return [w, 2 * w];
    case 'dash-dot': return [4 * w, 2 * w, w, 2 * w];
    case 'long-dash': return [8 * w, 4 * w];
    default: return [];
  }
}

/** Canvas gradient for a frame's gradient fill; stop colours go through the soft-proof pipeline. */
function makeGradient(r, ctx, f, g) {
  const stops = g.stops || [];
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  let grad;
  if (g.type === 'radial') {
    grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(f.w, f.h) / 2);
  } else if (g.type === 'conic' && ctx.createConicGradient) {
    // Typst's conic angle is measured clockwise from the +x axis, like the canvas.
    grad = ctx.createConicGradient(deg2rad(g.angle || 0), cx, cy);
  } else {
    const a = deg2rad(g.angle || 0);
    const len = (Math.abs(f.w * Math.cos(a)) + Math.abs(f.h * Math.sin(a))) / 2;
    grad = ctx.createLinearGradient(cx - Math.cos(a) * len, cy - Math.sin(a) * len, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
  }
  for (const s of stops) grad.addColorStop(Math.max(0, Math.min(1, s.at)), r.displayColor(s.color));
  return grad;
}