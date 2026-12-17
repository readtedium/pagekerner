/**
 * Tool definitions and pointer interaction state machine.
 * Each tool handles down/move/up in world (point) coordinates.
 */
import { regenerate } from '../doc/generators.js';
import { scaleCmd } from '../doc/document.js';
import { uid } from '../core/events.js';
import { clamp, snap, rectContains, rectsIntersect, rotatedBounds, deg2rad, rotatePoint, rectCenter } from '../core/units.js';
import { handlePoints, normRect, unionRect } from '../render/renderer.js';
import { frameRegions } from '../render/compose.js';
import { wordRange } from '../core/textedit.js';
import { regularPolygon, starPoints } from '../doc/document.js';

export const TOOLS = [
  { id: 'select', name: 'Selection Tool', key: 'V', icon: 'select' },
  { id: 'direct', name: 'Direct Selection Tool', key: 'A', icon: 'directSelect' },
  { id: 'text', name: 'Type Tool', key: 'T', icon: 'text' },
  { id: 'frameRect', name: 'Rectangle Frame Tool', key: 'F', icon: 'frame' },
  { id: 'rect', name: 'Rectangle Tool', key: 'M', icon: 'rect' },
  { id: 'ellipse', name: 'Ellipse Tool', key: 'L', icon: 'ellipse' },
  { id: 'polygon', name: 'Polygon Tool', key: 'P', icon: 'polygon' },
  { id: 'line', name: 'Line Tool', key: '\\', icon: 'line' },
  { id: 'pen', name: 'Pen Tool', key: 'N', icon: 'pen' },
  { id: 'table', name: 'Table Tool', key: 'Shift+T', icon: 'table' },
  { id: 'math', name: 'Equation Tool', key: 'E', icon: 'math' },
  { id: 'measure', name: 'Measure Tool', key: 'K', icon: 'measure' },
  { id: 'eyedropper', name: 'Eyedropper Tool', key: 'I', icon: 'eyedropper' },
  { id: 'hand', name: 'Hand Tool', key: 'H', icon: 'hand' },
  { id: 'zoom', name: 'Zoom Tool', key: 'Z', icon: 'zoom' },
];

export class Interaction {
  constructor(app) {
    this.app = app;
    this.mode = null;
    this.start = null;
    this.orig = null;
    this.marquee = null;
    this.pendingShape = null;
    this.smartGuides = [];
    this.penPath = null;
    this.measure = null;
    this.spaceDown = false;
  }

  get doc() { return this.app.doc; }
  get view() { return this.app.view; }

  /** Hit-test frames on the visible spread; returns {frame, pageLayout} or null. */
  hitTest(world, { includeLocked = false } = {}) {
    const layout = this.app.renderer.spreadLayout();
    for (let i = layout.pages.length - 1; i >= 0; i--) {
      const pl = layout.pages[i];
      const local = { x: world.x - pl.x, y: world.y - pl.y };
      const frames = this.doc.framesOn(pl.page, { includeHidden: false });
      const layerOrder = new Map(this.doc.data.layers.map((l, k) => [l.id, k]));
      const sorted = [...frames].sort((a, b) => (layerOrder.get(b.layer) ?? 0) - (layerOrder.get(a.layer) ?? 0));
      for (let j = sorted.length - 1; j >= 0; j--) {
        const f = sorted[j];
        if (!includeLocked && (f.props.locked || this.doc.layer(f.layer)?.locked)) continue;
        if (this.frameHit(f, local)) return { frame: f, pl, local };
      }
    }
    return null;
  }

  frameHit(f, p) {
    let q = p;
    const pr = f.props;
    if (pr.rotation) {
      const c = rectCenter({ x: f.x, y: f.y, w: f.w, h: f.h });
      q = rotatePoint(p, c, -deg2rad(pr.rotation));
    }
    if (f.type === 'line') {
      const l = f.line || { x1: 0, y1: 0, x2: f.w, y2: f.h };
      return distToSegment(q, { x: f.x + l.x1, y: f.y + l.y1 }, { x: f.x + l.x2, y: f.y + l.y2 }) < 4 / this.view.zoom;
    }
    if (f.type === 'ellipse') {
      const rx = f.w / 2, ry = f.h / 2;
      const dx = (q.x - (f.x + rx)) / rx, dy = (q.y - (f.y + ry)) / ry;
      return dx * dx + dy * dy <= 1.02;
    }
    return rectContains({ x: f.x, y: f.y, w: f.w, h: f.h }, q);
  }

  pageAt(world) {
    const layout = this.app.renderer.spreadLayout();
    for (const pl of layout.pages) {
      if (world.x >= pl.x && world.x <= pl.x + pl.w && world.y >= pl.y && world.y <= pl.y + pl.h) return pl;
    }
    return layout.active[0] || layout.pages[0] || null;
  }

  selectionBounds() {
    const sel = this.app.selection;
    if (!sel.length) return null;
    let b = null;
    for (const id of sel) {
      const found = this.doc.findFrame(id);
      if (!found) continue;
      const f = found.frame;
      const r = rotatedBounds({ x: f.x, y: f.y, w: f.w, h: f.h }, f.props.rotation);
      // Selection bounds are page-local; convert to world using its page.
      const pl = this.pageLayoutOf(found.owner);
      const wr = { x: r.x + (pl?.x || 0), y: r.y + (pl?.y || 0), w: r.w, h: r.h };
      b = b ? unionRect(b, wr) : wr;
    }
    return b;
  }

  pageLayoutOf(owner) {
    const layout = this.app.renderer.spreadLayout();
    return layout.pages.find(p => p.page.id === owner.id) || null;
  }

  handleAt(world) {
    const b = this.selectionBounds();
    if (!b || this.app.editingFrameId) return null;
    const tol = 6 / this.view.zoom;
    for (const h of handlePoints(b)) {
      if (Math.abs(world.x - h.x) <= tol && Math.abs(world.y - h.y) <= tol) return { ...h, bounds: b };
    }
    const rot = { x: b.x + b.w / 2, y: b.y - 18 / this.view.zoom };
    if (Math.hypot(world.x - rot.x, world.y - rot.y) <= tol) return { id: 'rotate', bounds: b };
    return null;
  }

  /** A click inside the frame being edited: move the caret there; dragging from here selects. */
  caretClick(f, hit, e) {
    const app = this.app;
    const pl = hit.pl || { x: 0, y: 0 };
    const placed = app.renderer.hitText(f, pl, hit.local);
    if (!placed) return false;
    app.caret = placed; app._vmove = null;
    if (!e.shiftKey) app.caretAnchor = { ...placed };
    const multi = e.detail >= 2 && !e.shiftKey;
    if (multi) this.expandClick(f, pl, e.detail);
    app.resetCaretBlink?.();
    app._editor?.focus();
    // A word/line/paragraph selection stays as made; only a single click can drag out a range.
    this.mode = multi ? null : 'textselect';
    this.textSelCtx = multi ? null : { frame: f, pl };
    app.requestDraw();
    return true;
  }

  /** Double-click selects the word under the caret, triple-click its line, four clicks its paragraph. */
  expandClick(f, pl, clicks) {
    const app = this.app, c = app.caret;
    const block = app.editingStory?.blocks[c?.blockIndex];
    if (!block) return;
    const text = block.runs.map(r => r.text).join('');
    let lo, hi;
    if (clicks === 2) ({ lo, hi } = wordRange(text, c.offset));
    else if (clicks === 3) ({ lo, hi } = this.lineRange(f, pl, c) || { lo: 0, hi: text.length });
    else { lo = 0; hi = text.length; }
    app.caretAnchor = { blockIndex: c.blockIndex, offset: lo };
    app.caret = { blockIndex: c.blockIndex, offset: hi };
  }

  /** The laid-out line holding a caret position, as block offsets. Follows real wrapping. */
  lineRange(f, pl, c) {
    const layout = this.app.renderer.layoutFor(f, pl);
    const lines = (layout?.lines || []).filter(L => L.blockIndex === c.blockIndex && L.items.length);
    if (!lines.length) return null;
    const span = (L) => ({ lo: L.items[0].blockOffset, hi: L.items[L.items.length - 1].blockOffset + L.items[L.items.length - 1].text.length });
    // A caret on the break between two lines belongs to the line that starts there, except at the very end.
    for (let i = 0; i < lines.length; i++) {
      const r = span(lines[i]);
      if (c.offset >= r.lo && (c.offset < r.hi || i === lines.length - 1)) return r;
    }
    return span(lines[lines.length - 1]);
  }

  /* ------------------------------ pointer ------------------------------ */

  down(e, world) {
    const app = this.app;
    const tool = app.tool;
    this.start = world;
    this.smartGuides = [];

    if (this.spaceDown || tool === 'hand' || e.button === 1) {
      this.mode = 'pan';
      this.orig = { panX: this.view.panX, panY: this.view.panY, sx: e.clientX, sy: e.clientY };
      return;
    }
    if (tool === 'zoom') {
      const factor = e.altKey ? 1 / 1.4 : 1.4;
      app.zoomAt(world, factor);
      return;
    }
    if (tool === 'eyedropper') { this.pickColor(world); return; }
    if (tool === 'measure') { this.mode = 'measure'; this.measure = { x0: world.x, y0: world.y, x1: world.x, y1: world.y }; return; }

    if (tool === 'select' || tool === 'direct') {
      const handle = this.handleAt(world);
      if (handle) {
        this.mode = handle.id === 'rotate' ? 'rotate' : 'resize';
        this.orig = {
          handle,
          frames: app.selection.map(id => {
            const f = this.doc.findFrame(id);
            return f ? { id, owner: f.owner, x: f.frame.x, y: f.frame.y, w: f.frame.w, h: f.frame.h, rotation: f.frame.props.rotation } : null;
          }).filter(Boolean),
          before: structuredClone(this.doc.data),
        };
        // Vertices and line ends are stretched from where they were when the drag began.
        const shapes = key => Object.fromEntries(app.selection.map(id => [id, this.doc.findFrame(id)?.frame[key]])
          .filter(([, v]) => v).map(([id, v]) => [id, structuredClone(v)]));
        this.orig.polyPoints = shapes('points');
        this.orig.linePts = shapes('line');
        this.orig.paths = shapes('path');
        return;
      }
      const hit = this.hitTest(world);
      if (hit) {
        const f = hit.frame;
        // Double-click enters text editing.
        if (e.detail >= 2 && f.type === 'text' && app.editingFrameId !== f.id) {
          app.enterTextEdit(f.id, world);
          if (app.editingFrameId === f.id) {
            this.expandClick(f, hit.pl, e.detail);
            app.requestDraw();
          }
          return;
        }
        // While editing, a click inside the frame moves the caret; dragging
        // from there selects. Shift-click extends the existing selection.
        if (app.editingFrameId === f.id && f.type === 'text' && this.caretClick(f, hit, e)) return;
        if (e.shiftKey) {
          app.setSelection(app.selection.includes(f.id) ? app.selection.filter(x => x !== f.id) : [...app.selection, f.id]);
        } else if (!app.selection.includes(f.id)) {
          app.setSelection([f.id]);
        }
        // Master items must be overridden before they can move.
        if (f._fromMaster && !f._override) {
          app.overrideMasterItem(f, hit.pl.page);
        }
        this.mode = 'move';
        this.orig = {
          frames: app.selection.map(id => {
            const ff = this.doc.findFrame(id);
            return ff ? { id, x: ff.frame.x, y: ff.frame.y } : null;
          }).filter(Boolean),
          before: structuredClone(this.doc.data),
          moved: false,
        };
      } else {
        if (!e.shiftKey) app.setSelection([]);
        this.mode = 'marquee';
        this.marquee = { x0: world.x, y0: world.y, x1: world.x, y1: world.y };
      }
      return;
    }

    if (tool === 'pen') { this.penClick(world, e); return; }

    if (tool === 'text') {
      // Clicking existing text edits it; only empty space starts a new frame.
      const hit = this.hitTest(world);
      if (hit && hit.frame.type === 'text') {
        const f = hit.frame;
        if (app.editingFrameId === f.id && this.caretClick(f, hit, e)) return;
        app.enterTextEdit(f.id, world);
        if (app.editingFrameId === f.id) {
          if (e.detail >= 2) this.expandClick(f, hit.pl, e.detail);
          else {
            // Dragging from the click selects, exactly as in a frame that was already open.
            this.mode = 'textselect';
            this.textSelCtx = { frame: f, pl: hit.pl };
          }
        }
        return;
      }
    }

    if (tool === 'text' || tool === 'frameRect' || tool === 'rect' || tool === 'ellipse' ||
        tool === 'polygon' || tool === 'line' || tool === 'table' || tool === 'math') {
      this.mode = 'create';
      this.pendingShape = { type: tool, x0: world.x, y0: world.y, x1: world.x, y1: world.y };
      return;
    }
  }

  move(e, world) {
    const app = this.app;
    if (this.mode === 'pan') {
      this.view.panX = this.orig.panX + (e.clientX - this.orig.sx) / this.view.zoom;
      this.view.panY = this.orig.panY + (e.clientY - this.orig.sy) / this.view.zoom;
      app.afterPan();
      return;
    }
    if (this.mode === 'measure') { this.measure.x1 = world.x; this.measure.y1 = world.y; app.updateStatus(); return; }
    if (this.mode === 'textselect') {
      const ctx = this.textSelCtx;
      if (!ctx) return;
      const placed = app.renderer.hitText(ctx.frame, ctx.pl, { x: world.x - ctx.pl.x, y: world.y - ctx.pl.y });
      if (placed) { app.caret = placed; app.resetCaretBlink?.(); app.requestDraw(); }
      return;
    }
    if (this.mode === 'marquee') {
      this.marquee.x1 = world.x; this.marquee.y1 = world.y;
      app.requestDraw();
      return;
    }
    if (this.mode === 'create') {
      let x1 = world.x, y1 = world.y;
      if (e.shiftKey) {
        const dx = x1 - this.pendingShape.x0, dy = y1 - this.pendingShape.y0;
        if (this.pendingShape.type === 'line') {
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(dx, dy);
          x1 = this.pendingShape.x0 + Math.cos(ang) * len;
          y1 = this.pendingShape.y0 + Math.sin(ang) * len;
        } else {
          const m = Math.max(Math.abs(dx), Math.abs(dy));
          x1 = this.pendingShape.x0 + Math.sign(dx || 1) * m;
          y1 = this.pendingShape.y0 + Math.sign(dy || 1) * m;
        }
      }
      if (!e.altKey && app.view.snapGuides) {
        const snapped = this.snapPoint({ x: x1, y: y1 });
        x1 = snapped.x; y1 = snapped.y;
        this.smartGuides = snapped.lines;
      } else this.smartGuides = [];
      this.pendingShape.x1 = x1; this.pendingShape.y1 = y1;
      app.requestDraw();
      app.updateStatus();
      return;
    }
    if (this.mode === 'move') {
      let dx = world.x - this.start.x, dy = world.y - this.start.y;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (e.altKey) { this.smartGuides = []; }
      else {
        const guides = this.computeSnap(dx, dy);
        dx = guides.dx; dy = guides.dy;
        this.smartGuides = guides.lines;
      }
      this.doc.silent(() => {
        for (const o of this.orig.frames) {
          const found = this.doc.findFrame(o.id);
          if (!found) continue;
          found.frame.x = o.x + dx;
          found.frame.y = o.y + dy;
        }
      });
      this.orig.moved = true;
      app.renderer.invalidate();
      app.requestDraw();
      app.panels.refreshTransform?.();
      app.updateStatus();
      return;
    }
    if (this.mode === 'resize') {
      const b = this.orig.handle.bounds;
      const id = this.orig.handle.id;
      let nx = b.x, ny = b.y, nw = b.w, nh = b.h;
      const dx = world.x - this.start.x, dy = world.y - this.start.y;
      if (id.includes('w')) { nx = b.x + dx; nw = b.w - dx; }
      if (id.includes('e')) { nw = b.w + dx; }
      if (id.includes('n')) { ny = b.y + dy; nh = b.h - dy; }
      if (id.includes('s')) { nh = b.h + dy; }
      if (e.shiftKey && b.w && b.h) {
        const ar = b.w / b.h;
        if (id.length === 2) { nh = nw / ar; if (id.includes('n')) ny = b.y + b.h - nh; }
        else if (id === 'e' || id === 'w') nh = nw / ar;
        else nw = nh * ar;
      }
      if (!e.altKey) {
        // Snap the dragged edges to guides using the provisional rect.
        const provDx = (id.includes('w') ? nx - b.x : 0) + (id.includes('e') ? (nx + nw) - (b.x + b.w) : 0);
        const provDy = (id.includes('n') ? ny - b.y : 0) + (id.includes('s') ? (ny + nh) - (b.y + b.h) : 0);
        const savedOrig = this.orig.frames;
        this.orig.frames = this.orig.frames.map(o => ({ ...o }));
        const g = this.computeResizeSnap({ x: nx, y: ny, w: nw, h: nh }, id);
        this.orig.frames = savedOrig;
        if (g) {
          if (id.includes('w')) { const d = g.left - nx; nx += d; nw -= d; }
          else if (id.includes('e')) { nw = g.right - nx; }
          if (id.includes('n')) { const d = g.top - ny; ny += d; nh -= d; }
          else if (id.includes('s')) { nh = g.bottom - ny; }
          this.smartGuides = g.lines;
        } else this.smartGuides = [];
      } else this.smartGuides = [];
      if (nw < 1) { nw = 1; }
      if (nh < 1) { nh = 1; }
      const sx = b.w ? nw / b.w : 1, sy = b.h ? nh / b.h : 1;
      this.doc.silent(() => {
        for (const o of this.orig.frames) {
          const found = this.doc.findFrame(o.id);
          if (!found) continue;
          const f = found.frame;
          const pl = this.pageLayoutOf(found.owner);
          const ox = (pl?.x || 0), oy = (pl?.y || 0);
          f.x = nx - ox + (o.x + ox - b.x) * sx;
          f.y = ny - oy + (o.y + oy - b.y) * sy;
          f.w = Math.max(1, o.w * sx);
          f.h = Math.max(1, o.h * sy);
          if (f.type === 'polygon' && f.points) {
            // Points scale with the frame.
            const base = this.orig.polyPoints?.[o.id];
            if (base) f.points = base.map(p => ({ x: p.x * sx, y: p.y * sy }));
          }
          if (f.gen) regenerate(f);       // generator frames redraw at the new size
          else if (f.type === 'path' && f.path) {
            const base = this.orig.paths?.[o.id];
            if (base) f.path = { ...base, cmds: base.cmds.map(c => scaleCmd(c, sx, sy)) };
          }
          if (f.type === 'line' && f.line) {
            const base = this.orig.linePts?.[o.id];
            if (base) f.line = { x1: base.x1 * sx, y1: base.y1 * sy, x2: base.x2 * sx, y2: base.y2 * sy };
          }
        }
      });
      app.renderer.invalidate();
      app.requestDraw();
      app.panels.refreshTransform?.();
      app.updateStatus();
      return;
    }
    if (this.mode === 'rotate') {
      const b = this.orig.handle.bounds;
      // Pivot: the selection centre for multi-selections, otherwise the
      // object's own centre so a single shape spins in place.
      const single = this.orig.frames.length === 1 ? this.doc.findFrame(this.orig.frames[0].id) : null;
      let c;
      if (single) {
        const pl = this.pageLayoutOf(single.owner);
        const f = single.frame;
        c = { x: (pl?.x || 0) + f.x + f.w / 2, y: (pl?.y || 0) + f.y + f.h / 2 };
      } else {
        c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      }
      this.rotatePivot = c;
      const ang = Math.atan2(world.y - c.y, world.x - c.x) * 180 / Math.PI + 90;
      const startAng = Math.atan2(this.start.y - c.y, this.start.x - c.x) * 180 / Math.PI + 90;
      let delta = ang - startAng;
      // Shift constrains to 15° steps (standard behaviour); Alt rotates freely
      // in 0.1° increments for fine adjustment.
      if (e.shiftKey) {
        const base = this.orig.frames[0]?.rotation || 0;
        const target = Math.round((base + delta) / 15) * 15;
        delta = target - base;
      } else if (e.altKey) {
        delta = Math.round(delta * 10) / 10;
      }
      this.rotateDelta = delta;
      this.doc.silent(() => {
        for (const o of this.orig.frames) {
          const found = this.doc.findFrame(o.id);
          if (found) found.frame.props.rotation = normalizeAngle(o.rotation + delta);
        }
      });
      app.requestDraw();
      app.panels.refreshTransform?.();
      app.updateStatus();
      return;
    }
    // Hover cursor feedback.
    this.updateCursor(world, e);
  }

  up(e, world) {
    const app = this.app;
    const mode = this.mode;
    this.mode = null;

    if (mode === 'pan') { app.requestDraw(); return; }
    if (mode === 'measure') { app.updateStatus(); return; }
    if (mode === 'textselect') { this.mode = null; this.textSelCtx = null; app.requestDraw(); return; }
    if (mode === 'marquee') {
      const r = normRect(this.marquee);
      this.marquee = null;
      const layout = app.renderer.spreadLayout();
      const hits = [];
      for (const pl of layout.pages) {
        for (const f of this.doc.framesOn(pl.page, { includeHidden: false })) {
          if (f.props.locked || this.doc.layer(f.layer)?.locked) continue;
          const fr = { x: f.x + pl.x, y: f.y + pl.y, w: f.w, h: f.h };
          if (rectsIntersect(fr, r)) hits.push(f.id);
        }
      }
      app.setSelection(hits);
      app.requestDraw();
      return;
    }
    if (mode === 'move' || mode === 'resize' || mode === 'rotate') {
      this.smartGuides = [];
      this.rotatePivot = null;
      this.rotateDelta = null;
      if (this.orig?.before) {
        this.doc.commitTransient(mode === 'move' ? 'Move' : mode === 'resize' ? 'Resize' : 'Rotate', this.orig.before);
      }
      this.orig = null;
      app.requestDraw();
      app.panels.refreshAll?.();
      return;
    }
    if (mode === 'create') {
      const s = this.pendingShape;
      this.pendingShape = null;
      const r = normRect(s);
      const pl = this.pageAt({ x: s.x0, y: s.y0 });
      if (!pl) { app.requestDraw(); return; }
      const minSize = 3;
      // Click without drag creates a default-sized object.
      if (r.w < minSize && r.h < minSize) {
        if (s.type === 'text') { app.requestDraw(); return; }
        r.w = 144; r.h = s.type === 'line' ? 0 : 108;
      }
      const local = { x: r.x - pl.x, y: r.y - pl.y, w: r.w, h: r.h };
      app.createFrame(s.type, local, pl.page, s);
      app.requestDraw();
      return;
    }
  }

  /**
   * Smart snapping. Tolerance is in *screen* pixels so it feels the same at
   * every zoom, and candidates are ranked by kind (page furniture beats
   * arbitrary object edges) so the strongest guide wins rather than the
   * numerically closest one.
   */
  computeSnap(dx, dy, { resizeEdges = null } = {}) {
    const app = this.app;
    const lines = [];
    if (!app.view.snapGuides) return { dx, dy, lines };

    // Generous, zoom-independent tolerance; Alt temporarily disables snapping.
    const tolPx = app.view.snapStrength ?? 10;
    const tol = tolPx / this.view.zoom;

    const moving = this.orig.frames.map(o => {
      const f = this.doc.findFrame(o.id)?.frame;
      return f ? { id: o.id, x: o.x + dx, y: o.y + dy, w: f.w, h: f.h } : null;
    }).filter(Boolean);
    if (!moving.length) return { dx, dy, lines };
    const mb = moving.reduce((a, f) => a ? unionRect(a, f) : { ...f }, null);

    // Candidate targets, each with a priority (lower wins ties).
    const tx = [], ty = [];
    const pushX = (v, pri, span) => tx.push({ v, pri, span });
    const pushY = (v, pri, span) => ty.push({ v, pri, span });
    const layout = app.renderer.spreadLayout();
    const others = [];

    for (const pl of layout.pages) {
      const m = this.doc.pageMargins(pl.page);
      const L = pl.x + m.left, R = pl.x + pl.w - m.right;
      const T = pl.y + m.top, B = pl.y + pl.h - m.bottom;
      // Page edges and margin box: highest priority.
      pushX(pl.x, 0, [pl.y, pl.y + pl.h]); pushX(pl.x + pl.w, 0, [pl.y, pl.y + pl.h]);
      pushY(pl.y, 0, [pl.x, pl.x + pl.w]); pushY(pl.y + pl.h, 0, [pl.x, pl.x + pl.w]);
      pushX(L, 1, [T, B]); pushX(R, 1, [T, B]);
      pushY(T, 1, [L, R]); pushY(B, 1, [L, R]);
      pushX(pl.x + pl.w / 2, 2, [pl.y, pl.y + pl.h]);
      pushY(pl.y + pl.h / 2, 2, [pl.x, pl.x + pl.w]);
      // Document column guides.
      const cols = this.doc.data.setup.columns;
      if (cols.count > 1) {
        const cw = (R - L - cols.gutter * (cols.count - 1)) / cols.count;
        for (let i = 0; i < cols.count; i++) {
          pushX(L + i * (cw + cols.gutter), 1, [T, B]);
          pushX(L + i * (cw + cols.gutter) + cw, 1, [T, B]);
        }
      }
      // Baseline grid.
      if (app.view.showBaselineGrid) {
        const inc = this.doc.data.setup.baselineGrid || 12;
        for (let y = T; y <= B; y += inc) pushY(y, 4, [L, R]);
      }
      // Ruler guides.
      for (const g of pl.page.guides || []) {
        if (g.orientation === 'h') pushY(pl.y + g.at, 1, [pl.x, pl.x + pl.w]);
        else pushX(pl.x + g.at, 1, [pl.y, pl.y + pl.h]);
      }
      // Other objects.
      for (const f of this.doc.framesOn(pl.page, { includeHidden: false })) {
        if (app.selection.includes(f.id)) continue;
        const fx = f.x + pl.x, fy = f.y + pl.y;
        const r = { x: fx, y: fy, w: f.w, h: f.h, id: f.id };
        others.push(r);
        pushX(fx, 3, [fy, fy + f.h]); pushX(fx + f.w, 3, [fy, fy + f.h]);
        pushX(fx + f.w / 2, 5, [fy, fy + f.h]);
        pushY(fy, 3, [fx, fx + f.w]); pushY(fy + f.h, 3, [fx, fx + f.w]);
        pushY(fy + f.h / 2, 5, [fx, fx + f.w]);
      }
    }

    // Which of my edges participate: all when moving, only the dragged ones
    // when resizing.
    const myX = resizeEdges
      ? [resizeEdges.includes('w') ? mb.x : null, resizeEdges.includes('e') ? mb.x + mb.w : null].filter(v => v != null)
      : [mb.x, mb.x + mb.w / 2, mb.x + mb.w];
    const myY = resizeEdges
      ? [resizeEdges.includes('n') ? mb.y : null, resizeEdges.includes('s') ? mb.y + mb.h : null].filter(v => v != null)
      : [mb.y, mb.y + mb.h / 2, mb.y + mb.h];

    const pick = (targets, mine) => {
      let best = null;
      for (const t of targets) {
        for (const mv of mine) {
          const d = t.v - mv;
          const ad = Math.abs(d);
          if (ad > tol) continue;
          // Prefer stronger guides; within the same priority prefer closer.
          if (!best || t.pri < best.pri || (t.pri === best.pri && ad < Math.abs(best.d) - 0.01)) {
            best = { d, at: t.v, pri: t.pri, span: t.span };
          }
        }
      }
      return best;
    };

    const bx = pick(tx, myX), by = pick(ty, myY);
    if (bx) { dx += bx.d; }
    if (by) { dy += by.d; }

    // Equal-gap snapping: match the horizontal/vertical gap between neighbours.
    if (!resizeEdges && others.length >= 2) {
      const gapSnap = this.equalGapSnap(mb, others, tol);
      if (gapSnap.dx != null && !bx) dx += gapSnap.dx;
      if (gapSnap.dy != null && !by) dy += gapSnap.dy;
      lines.push(...gapSnap.lines);
    }

    const nb = { x: mb.x + (bx ? bx.d : 0), y: mb.y + (by ? by.d : 0), w: mb.w, h: mb.h };
    if (bx) lines.push({ axis: 'x', at: bx.at, from: Math.min(nb.y, bx.span?.[0] ?? nb.y) - 12, to: Math.max(nb.y + nb.h, bx.span?.[1] ?? 0) + 12 });
    if (by) lines.push({ axis: 'y', at: by.at, from: Math.min(nb.x, by.span?.[0] ?? nb.x) - 12, to: Math.max(nb.x + nb.w, by.span?.[1] ?? 0) + 12 });
    return { dx, dy, lines };
  }

  /** Snap a single point (used while drawing new shapes). */
  snapPoint(p) {
    const app = this.app;
    const tol = (app.view.snapStrength ?? 10) / this.view.zoom;
    const layout = app.renderer.spreadLayout();
    let bx = null, by = null;
    const consider = (v, mine, axis, pri) => {
      const d = v - mine, ad = Math.abs(d);
      if (ad > tol) return;
      const cur = axis === 'x' ? bx : by;
      if (!cur || pri < cur.pri || (pri === cur.pri && ad < Math.abs(cur.d))) {
        const rec = { d, at: v, pri };
        if (axis === 'x') bx = rec; else by = rec;
      }
    };
    for (const pl of layout.pages) {
      const m = this.doc.pageMargins(pl.page);
      const L = pl.x + m.left, R = pl.x + pl.w - m.right, T = pl.y + m.top, B = pl.y + pl.h - m.bottom;
      consider(pl.x, p.x, 'x', 0); consider(pl.x + pl.w, p.x, 'x', 0);
      consider(L, p.x, 'x', 1); consider(R, p.x, 'x', 1); consider(pl.x + pl.w / 2, p.x, 'x', 2);
      consider(pl.y, p.y, 'y', 0); consider(pl.y + pl.h, p.y, 'y', 0);
      consider(T, p.y, 'y', 1); consider(B, p.y, 'y', 1); consider(pl.y + pl.h / 2, p.y, 'y', 2);
      const cols = this.doc.data.setup.columns;
      if (cols.count > 1) {
        const cw = (R - L - cols.gutter * (cols.count - 1)) / cols.count;
        for (let i = 0; i < cols.count; i++) {
          consider(L + i * (cw + cols.gutter), p.x, 'x', 1);
          consider(L + i * (cw + cols.gutter) + cw, p.x, 'x', 1);
        }
      }
      for (const g of pl.page.guides || []) {
        if (g.orientation === 'h') consider(pl.y + g.at, p.y, 'y', 1);
        else consider(pl.x + g.at, p.x, 'x', 1);
      }
      for (const f of this.doc.framesOn(pl.page, { includeHidden: false })) {
        const fx = f.x + pl.x, fy = f.y + pl.y;
        consider(fx, p.x, 'x', 3); consider(fx + f.w, p.x, 'x', 3);
        consider(fy, p.y, 'y', 3); consider(fy + f.h, p.y, 'y', 3);
      }
    }
    const lines = [];
    const nx = p.x + (bx?.d || 0), ny = p.y + (by?.d || 0);
    if (bx) lines.push({ axis: 'x', at: bx.at, from: ny - 40, to: ny + 40 });
    if (by) lines.push({ axis: 'y', at: by.at, from: nx - 40, to: nx + 40 });
    return { x: nx, y: ny, lines };
  }

  /** Snap a provisional resize rect; returns adjusted edges plus guide lines. */
  computeResizeSnap(rect, handle) {
    const app = this.app;
    const tol = (app.view.snapStrength ?? 10) / this.view.zoom;
    const tx = [], ty = [];
    const layout = app.renderer.spreadLayout();
    for (const pl of layout.pages) {
      const m = this.doc.pageMargins(pl.page);
      const L = pl.x + m.left, R = pl.x + pl.w - m.right, T = pl.y + m.top, B = pl.y + pl.h - m.bottom;
      tx.push({ v: pl.x, pri: 0 }, { v: pl.x + pl.w, pri: 0 }, { v: L, pri: 1 }, { v: R, pri: 1 }, { v: pl.x + pl.w / 2, pri: 2 });
      ty.push({ v: pl.y, pri: 0 }, { v: pl.y + pl.h, pri: 0 }, { v: T, pri: 1 }, { v: B, pri: 1 }, { v: pl.y + pl.h / 2, pri: 2 });
      const cols = this.doc.data.setup.columns;
      if (cols.count > 1) {
        const cw = (R - L - cols.gutter * (cols.count - 1)) / cols.count;
        for (let i = 0; i < cols.count; i++) {
          tx.push({ v: L + i * (cw + cols.gutter), pri: 1 }, { v: L + i * (cw + cols.gutter) + cw, pri: 1 });
        }
      }
      for (const gd of pl.page.guides || []) {
        if (gd.orientation === 'h') ty.push({ v: pl.y + gd.at, pri: 1 });
        else tx.push({ v: pl.x + gd.at, pri: 1 });
      }
      for (const f of this.doc.framesOn(pl.page, { includeHidden: false })) {
        if (app.selection.includes(f.id)) continue;
        const fx = f.x + pl.x, fy = f.y + pl.y;
        tx.push({ v: fx, pri: 3 }, { v: fx + f.w, pri: 3 }, { v: fx + f.w / 2, pri: 5 });
        ty.push({ v: fy, pri: 3 }, { v: fy + f.h, pri: 3 }, { v: fy + f.h / 2, pri: 5 });
      }
    }
    const pickEdge = (targets, value) => {
      let best = null;
      for (const t of targets) {
        const d = t.v - value, ad = Math.abs(d);
        if (ad > tol) continue;
        if (!best || t.pri < best.pri || (t.pri === best.pri && ad < Math.abs(best.d))) best = { d, at: t.v, pri: t.pri };
      }
      return best;
    };
    const out = { left: rect.x, right: rect.x + rect.w, top: rect.y, bottom: rect.y + rect.h, lines: [] };
    if (handle.includes('w')) { const p = pickEdge(tx, rect.x); if (p) { out.left = p.at; out.lines.push({ axis: 'x', at: p.at, from: rect.y - 12, to: rect.y + rect.h + 12 }); } }
    if (handle.includes('e')) { const p = pickEdge(tx, rect.x + rect.w); if (p) { out.right = p.at; out.lines.push({ axis: 'x', at: p.at, from: rect.y - 12, to: rect.y + rect.h + 12 }); } }
    if (handle.includes('n')) { const p = pickEdge(ty, rect.y); if (p) { out.top = p.at; out.lines.push({ axis: 'y', at: p.at, from: rect.x - 12, to: rect.x + rect.w + 12 }); } }
    if (handle.includes('s')) { const p = pickEdge(ty, rect.y + rect.h); if (p) { out.bottom = p.at; out.lines.push({ axis: 'y', at: p.at, from: rect.x - 12, to: rect.x + rect.w + 12 }); } }
    return out;
  }

  /** Snap so the gap to the nearest neighbour matches an existing gap. */
  equalGapSnap(mb, others, tol) {
    const out = { dx: null, dy: null, lines: [] };
    const sortedX = [...others].sort((a, b) => a.x - b.x);
    const gapsX = [];
    for (let i = 1; i < sortedX.length; i++) {
      const g = sortedX[i].x - (sortedX[i - 1].x + sortedX[i - 1].w);
      if (g > 0.5) gapsX.push(g);
    }
    if (gapsX.length) {
      const target = mostCommon(gapsX);
      // Try placing me immediately right of, or left of, each neighbour.
      for (const o of others) {
        const candRight = o.x + o.w + target - mb.x;
        const candLeft = o.x - target - mb.w - mb.x;
        for (const d of [candRight, candLeft]) {
          if (Math.abs(d) <= tol && (out.dx == null || Math.abs(d) < Math.abs(out.dx))) out.dx = d;
        }
      }
    }
    const sortedY = [...others].sort((a, b) => a.y - b.y);
    const gapsY = [];
    for (let i = 1; i < sortedY.length; i++) {
      const g = sortedY[i].y - (sortedY[i - 1].y + sortedY[i - 1].h);
      if (g > 0.5) gapsY.push(g);
    }
    if (gapsY.length) {
      const target = mostCommon(gapsY);
      for (const o of others) {
        const candBelow = o.y + o.h + target - mb.y;
        const candAbove = o.y - target - mb.h - mb.y;
        for (const d of [candBelow, candAbove]) {
          if (Math.abs(d) <= tol && (out.dy == null || Math.abs(d) < Math.abs(out.dy))) out.dy = d;
        }
      }
    }
    return out;
  }

  updateCursor(world, e) {
    const app = this.app;
    const canvas = app.canvas;
    if (this.spaceDown || app.tool === 'hand') { canvas.style.cursor = 'grab'; return; }
    if (app.tool === 'zoom') { canvas.style.cursor = e?.altKey ? 'zoom-out' : 'zoom-in'; return; }
    if (app.tool === 'text') { canvas.style.cursor = 'text'; return; }
    if (['frameRect', 'rect', 'ellipse', 'polygon', 'line', 'table', 'math', 'pen'].includes(app.tool)) { canvas.style.cursor = 'crosshair'; return; }
    if (app.tool === 'eyedropper' || app.tool === 'measure') { canvas.style.cursor = 'crosshair'; return; }
    const h = this.handleAt(world);
    if (h) {
      canvas.style.cursor = h.id === 'rotate' ? 'grab' : `${h.cursor}-resize`;
      return;
    }
    const hit = this.hitTest(world);
    // Over the frame being edited the pointer is the text cursor; elsewhere a frame can be dragged.
    canvas.style.cursor = !hit ? 'default' : (app.editingFrameId === hit.frame.id ? 'text' : 'move');
  }

  pickColor(world) {
    const ctx = this.app.renderer.ctx;
    const s = this.app.renderer.worldToScreen(world);
    const dpr = this.app.renderer.dpr;
    try {
      const d = ctx.getImageData(Math.round(s.x * dpr), Math.round(s.y * dpr), 1, 1).data;
      this.app.setFillColor({ space: 'rgb', r: d[0], g: d[1], b: d[2] });
      this.app.toast(`Picked rgb(${d[0]}, ${d[1]}, ${d[2]})`, 'ok');
    } catch { /* outside canvas */ }
  }

  penClick(world, e) {
    const app = this.app;
    if (!this.penPath) this.penPath = { cmds: [], pl: this.pageAt(world) };
    const pl = this.penPath.pl;
    const lx = world.x - pl.x, ly = world.y - pl.y;
    if (e.detail === 2 || e.key === 'Enter') { this.finishPen(); return; }
    if (!this.penPath.cmds.length) this.penPath.cmds.push({ op: 'M', x: lx, y: ly });
    else this.penPath.cmds.push({ op: 'L', x: lx, y: ly });
    app.toast(`Pen: ${this.penPath.cmds.length} points — double-click to finish`, 'info', 1500);
  }

  finishPen() {
    if (!this.penPath || this.penPath.cmds.length < 2) { this.penPath = null; return; }
    const cmds = this.penPath.cmds;
    const xs = cmds.map(c => c.x), ys = cmds.map(c => c.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const w = Math.max(...xs) - minX || 1, h = Math.max(...ys) - minY || 1;
    const shifted = cmds.map(c => ({ ...c, x: c.x - minX, y: c.y - minY }));
    this.app.createFrame('path', { x: minX, y: minY, w, h }, this.penPath.pl.page, { path: { cmds: shifted, closed: false } });
    this.penPath = null;
    this.app.requestDraw();
  }
}

function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function normalizeAngle(a) {
  let x = a % 360;
  if (x > 180) x -= 360;
  if (x < -180) x += 360;
  return Math.round(x * 100) / 100;
}
/** Most frequent value in a list, rounded to 0.1pt buckets. */
function mostCommon(values) {
  const counts = new Map();
  for (const v of values) {
    const k = Math.round(v * 10) / 10;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = values[0], bestN = -1;
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n; }
  return best;
}
