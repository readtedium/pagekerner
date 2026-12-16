/** Panel stack: Properties, Pages, Layers, Swatches, Styles, Links, Preflight… */
import {
  el, clear, icon, section, numberField, textField, selectField, checkField, segmented,
  attachTooltip, showMenu, toast, modal, download, pickFile, readFileBytes, readFileDataURL, $, $$,
} from '../ui/widgets.js';
import { fmt, parseLen, fromPt, toPt, clamp, UNIT_LABELS, PAPERS, round } from '../core/units.js';
import { cssColor, rgbToHex, hexToRgb, rgbToCmyk, cmykToRgb, rgbToHsl, hslToRgb, toRgb, NONE, rgb, cmyk, spot, makeGradient, contrastRatio } from '../core/color.js';
import { fontFamilies } from '../render/fonts.js';
import { uid } from '../core/events.js';
import { defaultChar, defaultPara } from '../doc/document.js';

const TABS = [
  { id: 'properties', label: 'Properties' },
  { id: 'pages', label: 'Pages' },
  { id: 'layers', label: 'Layers' },
  { id: 'swatches', label: 'Swatches' },
  { id: 'styles', label: 'Styles' },
  { id: 'links', label: 'Links' },
  { id: 'story', label: 'Story' },
  { id: 'preflight', label: 'Preflight' },
];

/** Blend modes offered in the Appearance panel (CSS/PDF names). */
const BLEND_OPTIONS = [
  { value: 'normal', label: 'Normal' }, { value: 'multiply', label: 'Multiply' }, { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' }, { value: 'darken', label: 'Darken' }, { value: 'lighten', label: 'Lighten' },
  { value: 'color-dodge', label: 'Color Dodge' }, { value: 'color-burn', label: 'Color Burn' },
  { value: 'hard-light', label: 'Hard Light' }, { value: 'soft-light', label: 'Soft Light' },
  { value: 'difference', label: 'Difference' }, { value: 'exclusion', label: 'Exclusion' },
  { value: 'hue', label: 'Hue' }, { value: 'saturation', label: 'Saturation' }, { value: 'color', label: 'Color' }, { value: 'luminosity', label: 'Luminosity' },
];

export class Panels {
  constructor(app) {
    this.app = app;
    this.tab = 'properties';
    this.root = el('div', { class: 'panelstack' });
    this.tabsEl = el('div', { class: 'panel-tabs' });
    this.bodyEl = el('div', { class: 'panel-body' });
    this.root.append(this.tabsEl, this.bodyEl);
    this.renderTabs();
  }

  get doc() { return this.app.doc; }

  renderTabs() {
    clear(this.tabsEl);
    for (const t of TABS) {
      const b = el('div', {
        class: 'panel-tab' + (this.tab === t.id ? ' active' : ''),
        onclick: () => { this.tab = t.id; this.renderTabs(); this.refreshAll(); },
      }, t.label);
      this.tabsEl.append(b);
    }
  }

  refreshAll() {
    clear(this.bodyEl);
    const fn = this['render_' + this.tab];
    if (fn) this.bodyEl.append(fn.call(this));
  }

  refreshTransform() {
    if (this.tab !== 'properties') return;
    const sel = this.app.selection;
    if (!sel.length) return;
    const f = this.doc.findFrame(sel[0])?.frame;
    if (!f) return;
    const u = this.app.view.unit;
    const set = (id, v) => { const n = this.bodyEl.querySelector(`[data-tf="${id}"] input`); if (n && document.activeElement !== n) n.value = fmt(v, u); };
    set('x', f.x); set('y', f.y); set('w', f.w); set('h', f.h);
    const rot = this.bodyEl.querySelector('[data-tf="rotation"] input');
    if (rot && document.activeElement !== rot) rot.value = String(f.props.rotation || 0);
  }

  /* ----------------------------- properties ----------------------------- */

  render_properties() {
    const wrap = el('div', {});
    const sel = this.app.selection;
    if (!sel.length) {
      wrap.append(this.documentProps());
      return wrap;
    }
    const found = this.doc.findFrame(sel[0]);
    if (!found) { wrap.append(this.documentProps()); return wrap; }
    const f = found.frame;
    wrap.append(this.transformSection(f, sel.length));
    wrap.append(this.appearanceSection(f));
    if (f.type === 'text') wrap.append(this.textFrameSection(f), this.typographySection(f));
    if (f.type === 'image') wrap.append(this.imageSection(f));
    if (f.type === 'polygon') wrap.append(this.polygonSection(f));
    if (f.type === 'table') wrap.append(this.tableSection(f));
    if (f.type === 'math') wrap.append(this.mathSection(f));
    wrap.append(this.alignSection(sel));
    wrap.append(this.exportNoteSection(f));
    return wrap;
  }

  documentProps() {
    const d = this.doc.data;
    const u = this.app.view.unit;
    const s = d.setup;
    const apply = (label, fn) => this.doc.transaction(label, fn);
    const size = this.doc.pageSize(d.pages[0]);
    return el('div', {},
      section('Document', [
        textField('Title', d.meta.title, v => apply('Title', () => d.meta.title = v)),
        textField('Author', d.meta.author, v => apply('Author', () => d.meta.author = v)),
        textField('Keywords', (d.meta.keywords || []).join(', '), v => apply('Keywords', () => d.meta.keywords = v.split(',').map(x => x.trim()).filter(Boolean))),
      ]),
      section('Page Setup', [
        selectField('Size', s.paper, Object.entries(PAPERS).filter(([, v]) => v).map(([k, v]) => ({ value: k, label: v.label })).concat([{ value: 'custom', label: 'Custom' }]),
          v => apply('Paper', () => { s.paper = v; if (PAPERS[v]) { s.width = PAPERS[v].w; s.height = PAPERS[v].h; } this.app.relayout(); })),
        el('div', { class: 'row grid2' },
          numberField('W', fmt(size.w, u), v => apply('Width', () => { s.width = toPt(v, u); s.paper = 'custom'; this.app.relayout(); }), { step: 1 }),
          numberField('H', fmt(size.h, u), v => apply('Height', () => { s.height = toPt(v, u); s.paper = 'custom'; this.app.relayout(); }), { step: 1 }),
        ),
        segmented([{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }], s.orientation,
          v => apply('Orientation', () => { s.orientation = v; this.app.relayout(); })),
        checkField('Facing pages (spreads)', s.facingPages, v => apply('Facing pages', () => { s.facingPages = v; this.doc.rebuildSpreads(); this.app.relayout(); })),
        el('div', { class: 'row grid2' },
          numberField('Cols', s.columns.count, v => apply('Columns', () => { s.columns.count = Math.max(1, Math.round(v)); this.app.requestDraw(); }), { step: 1, min: 1 }),
          numberField('Gutter', fmt(s.columns.gutter, u), v => apply('Gutter', () => { s.columns.gutter = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
        ),
      ]),
      section('Margins & Bleed', [
        el('div', { class: 'opt-label' }, 'Margins'),
        el('div', { class: 'row grid2' },
          numberField('Top', fmt(s.margin.top, u), v => apply('Margin', () => { s.margin.top = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField('Bottom', fmt(s.margin.bottom, u), v => apply('Margin', () => { s.margin.bottom = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField(s.facingPages ? 'Inside' : 'Left', fmt(s.margin.inside, u), v => apply('Margin', () => { s.margin.inside = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField(s.facingPages ? 'Outside' : 'Right', fmt(s.margin.outside, u), v => apply('Margin', () => { s.margin.outside = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
        ),
        el('div', { class: 'opt-label' }, 'Bleed (exports TrimBox)'),
        el('div', { class: 'row grid2' },
          numberField('Top', fmt(s.bleed.top, u), v => apply('Bleed', () => { s.bleed.top = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField('Bottom', fmt(s.bleed.bottom, u), v => apply('Bleed', () => { s.bleed.bottom = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField('Inside', fmt(s.bleed.inside, u), v => apply('Bleed', () => { s.bleed.inside = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
          numberField('Outside', fmt(s.bleed.outside, u), v => apply('Bleed', () => { s.bleed.outside = toPt(v, u); this.app.requestDraw(); }), { step: 1 }),
        ),
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => apply('Bleed 3mm', () => { const b = toPt(3, 'mm'); s.bleed = { top: b, bottom: b, inside: b, outside: b }; this.app.relayout(); }) }, 'Set 3 mm bleed'),
        ),
      ]),
      section('View', [
        selectField('Units', this.app.view.unit, Object.entries(UNIT_LABELS).map(([k, v]) => ({ value: k, label: v })),
          v => { this.app.view.unit = v; this.refreshAll(); this.app.updateStatus(); }),
        checkField('Frame edges', this.app.view.showFrameEdges, v => { this.app.view.showFrameEdges = v; this.app.requestDraw(); }),
        checkField('Guides & margins', this.app.view.showGuides, v => { this.app.view.showGuides = v; this.app.requestDraw(); }),
        checkField('Baseline grid', this.app.view.showBaselineGrid, v => { this.app.view.showBaselineGrid = v; this.app.requestDraw(); }),
        checkField('Snap to guides', this.app.view.snapGuides, v => { this.app.view.snapGuides = v; }),
        numberField('Snap strength', this.app.view.snapStrength ?? 10, v => { this.app.view.snapStrength = Math.max(1, Math.min(40, v)); }, { step: 1, min: 1, max: 40, suffix: 'px' }),
        el('div', { class: 'opt-label' }, 'Hold Alt while dragging to bypass snapping.'),
      ]),
      el('div', { class: 'empty-state' }, 'Select an object to edit its properties,\nor use a tool to create one.'),
    );
  }

  transformSection(f, count) {
    const u = this.app.view.unit;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.renderer.invalidate(); this.app.requestDraw(); };
    const tf = (key, node) => { node.dataset.tf = key; return node; };
    return section(count > 1 ? `Transform (${count} objects)` : 'Transform', [
      el('div', { class: 'row grid2' },
        tf('x', numberField('X', fmt(f.x, u), v => apply('Move', () => f.x = toPt(v, u)), { step: 1 })),
        tf('y', numberField('Y', fmt(f.y, u), v => apply('Move', () => f.y = toPt(v, u)), { step: 1 })),
        tf('w', numberField('W', fmt(f.w, u), v => apply('Resize', () => f.w = Math.max(1, toPt(v, u))), { step: 1 })),
        tf('h', numberField('H', fmt(f.h, u), v => apply('Resize', () => f.h = Math.max(1, toPt(v, u))), { step: 1 })),
      ),
      el('div', { class: 'row grid2' },
        tf('rotation', numberField('∠', f.props.rotation || 0, v => apply('Rotate', () => f.props.rotation = v), { step: 1, suffix: '°' })),
        numberField('Shear', f.props.shear || 0, v => apply('Shear', () => f.props.shear = v), { step: 1, suffix: '°' }),
      ),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => apply('Flip H', () => f.props.flipH = !f.props.flipH) }, 'Flip H'),
        el('button', { class: 'btn sm', onclick: () => apply('Flip V', () => f.props.flipV = !f.props.flipV) }, 'Flip V'),
        el('button', { class: 'btn sm', onclick: () => apply('Reset', () => { f.props.rotation = 0; f.props.shear = 0; f.props.flipH = false; f.props.flipV = false; }) }, 'Reset'),
      ),
    ]);
  }

  appearanceSection(f) {
    const p = f.props;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.requestDraw(); };
    return section('Appearance', [
      el('div', { class: 'row' },
        el('span', { class: 'opt-label', style: { minWidth: '30px' } }, 'Fill'),
        this.colorButton(p.fill, c => apply('Fill', () => p.fill = c)),
        el('span', { class: 'opt-label', style: { minWidth: '38px' } }, 'Stroke'),
        this.colorButton(p.stroke, c => apply('Stroke', () => p.stroke = c)),
      ),
      el('div', { class: 'row grid2' },
        numberField('Weight', p.strokeWeight ?? 1, v => apply('Stroke weight', () => p.strokeWeight = Math.max(0, v)), { step: 0.25 }),
        selectField('Dash', p.dash || 'solid', ['solid', 'dashed', 'dotted', 'dash-dot', 'long-dash'], v => apply('Dash', () => p.dash = v)),
      ),
      el('div', { class: 'row grid2' },
        selectField('Cap', p.strokeCap || 'butt', ['butt', 'round', 'square'], v => apply('Cap', () => p.strokeCap = v)),
        selectField('Join', p.strokeJoin || 'miter', ['miter', 'round', 'bevel'], v => apply('Join', () => p.strokeJoin = v)),
      ),
      el('div', { class: 'row grid2' },
        numberField('Radius', fromPt(p.cornerRadius || 0, 'pt'), v => apply('Corner radius', () => p.cornerRadius = Math.max(0, v)), { step: 1 }),
        numberField('Opacity', Math.round((p.opacity ?? 1) * 100), v => apply('Opacity', () => p.opacity = Math.max(0, Math.min(100, v)) / 100), { step: 5, suffix: '%' }),
      ),
      el('div', { class: 'row' },
        selectField('Blend', p.blendMode || 'normal', BLEND_OPTIONS, v => apply('Blend mode', () => p.blendMode = v)),
      ),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => this.gradientDialog(f) }, 'Gradient fill…'),
        el('button', { class: 'btn sm', onclick: () => this.shadowDialog(f) }, 'Drop shadow…'),
      ),
      el('div', { class: 'row grid2' },
        checkField('Locked', p.locked, v => apply('Lock', () => p.locked = v)),
        checkField('Visible', p.visible !== false, v => apply('Visibility', () => p.visible = v)),
        checkField('Printable', p.printable !== false, v => apply('Printable', () => p.printable = v)),
      ),
      textField('Name', p.name || '', v => apply('Name', () => p.name = v)),
    ]);
  }

  colorButton(color, onChange) {
    const btn = el('button', {
      class: 'btn sm',
      style: { display: 'flex', alignItems: 'center', gap: '5px', flex: '1' },
      onclick: (e) => this.colorMenu(e.currentTarget, color, onChange),
    },
      el('span', {
        style: {
          width: '14px', height: '14px', borderRadius: '2px', border: '1px solid var(--border-strong)',
          background: color && color.space !== 'none' ? cssColor(color) : '#fff', flex: 'none',
          position: 'relative', overflow: 'hidden',
        },
      }),
      el('span', { style: { fontSize: '10px' } }, color && color.space !== 'none' ? this.colorLabel(color) : 'None'),
    );
    return btn;
  }

  colorLabel(c) {
    if (!c || c.space === 'none') return 'None';
    if (c.space === 'rgb') return rgbToHex(c).toUpperCase();
    if (c.space === 'cmyk') return `${Math.round(c.c)},${Math.round(c.m)},${Math.round(c.y)},${Math.round(c.k)}`;
    if (c.space === 'spot') return c.name;
    if (c.space === 'gray') return `${Math.round(c.l)}%`;
    return c.space;
  }

  colorMenu(anchor, current, onChange) {
    const items = [{ group: true, label: 'Swatches' }];
    for (const sw of this.doc.data.swatches) {
      items.push({
        label: sw.name, checked: current && JSON.stringify(current) === JSON.stringify(sw.color),
        action: () => onChange(sw.color),
      });
    }
    items.push({ sep: true });
    items.push({ label: 'Custom colour…', icon: 'swatches', action: () => this.colorDialog(current, onChange) });
    items.push({ label: 'None', action: () => onChange(NONE) });
    showMenu(anchor, items);
  }

  /**
   * Colour editor. A single shared colour state is edited through whichever
   * representation is active (picker/hex, RGB, CMYK, HSL or spot), so switching
   * tabs never loses the colour and every control stays live.
   */
  colorDialog(current, onChange) {
    const state = {
      rgb: toRgb(current) || rgb(0, 0, 0),
      cmyk: current?.space === 'cmyk' ? { c: current.c, m: current.m, y: current.y, k: current.k } : rgbToCmyk(toRgb(current) || rgb(0, 0, 0)),
      mode: current?.space === 'cmyk' ? 'cmyk' : current?.space === 'spot' ? 'spot' : 'rgb',
      spotName: current?.name || 'Spot Colour',
      tint: current?.tint ?? 100,
      // Which space is authoritative: keeps CMYK values exact when typed.
      master: current?.space === 'cmyk' ? 'cmyk' : 'rgb',
    };

    const preview = el('div', { style: { height: '48px', borderRadius: '4px', border: '1px solid var(--border)' } });
    const readout = el('div', { class: 'opt-label', style: { fontFamily: 'var(--font-mono)' } });
    const fields = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } });

    const collect = () => {
      if (state.mode === 'spot') return spot(state.spotName, state.rgb, state.tint);
      if (state.mode === 'cmyk' || state.master === 'cmyk') {
        const c = state.cmyk;
        return cmyk(c.c, c.m, c.y, c.k);
      }
      const r = state.rgb;
      return rgb(Math.round(r.r), Math.round(r.g), Math.round(r.b));
    };

    const setRgb = (c, fromCmyk = false) => {
      state.rgb = { space: 'rgb', r: clamp(c.r, 0, 255), g: clamp(c.g, 0, 255), b: clamp(c.b, 0, 255) };
      if (!fromCmyk) { state.cmyk = rgbToCmyk(state.rgb); state.master = 'rgb'; }
      sync();
    };
    const setCmyk = (patch) => {
      state.cmyk = { ...state.cmyk, ...patch };
      for (const k of ['c', 'm', 'y', 'k']) state.cmyk[k] = clamp(state.cmyk[k], 0, 100);
      state.rgb = cmykToRgb(state.cmyk);
      state.master = 'cmyk';
      sync();
    };

    // Controls that must reflect state without being rebuilt (keeps focus).
    let hexInput, pickerInput, rgbInputs = {}, cmykInputs = {}, hslInputs = {};

    const sync = () => {
      const col = collect();
      preview.style.background = cssColor(col);
      const r = state.rgb, c = state.cmyk;
      readout.textContent = `${rgbToHex(r).toUpperCase()}  ·  rgb(${Math.round(r.r)}, ${Math.round(r.g)}, ${Math.round(r.b)})  ·  cmyk(${round(c.c, 1)}, ${round(c.m, 1)}, ${round(c.y, 1)}, ${round(c.k, 1)})`;
      const setV = (inp, v) => { if (inp && document.activeElement !== inp) inp.value = String(v); };
      setV(hexInput, rgbToHex(r).toUpperCase());
      setV(pickerInput, rgbToHex(r));
      setV(rgbInputs.r, Math.round(r.r)); setV(rgbInputs.g, Math.round(r.g)); setV(rgbInputs.b, Math.round(r.b));
      setV(cmykInputs.c, round(c.c, 1)); setV(cmykInputs.m, round(c.m, 1));
      setV(cmykInputs.y, round(c.y, 1)); setV(cmykInputs.k, round(c.k, 1));
      const hsl = rgbToHsl(r);
      setV(hslInputs.h, Math.round(hsl.h)); setV(hslInputs.s, Math.round(hsl.s)); setV(hslInputs.l, Math.round(hsl.l));
    };

    const buildFields = () => {
      clear(fields);
      rgbInputs = {}; cmykInputs = {}; hslInputs = {};

      // Hex + native picker are always available, in every mode.
      pickerInput = el('input', { type: 'color', value: rgbToHex(state.rgb), title: 'System colour picker' });
      pickerInput.addEventListener('input', () => setRgb(hexToRgb(pickerInput.value)));
      hexInput = el('input', {
        type: 'text', value: rgbToHex(state.rgb).toUpperCase(), placeholder: '#RRGGBB',
        style: { fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }, spellcheck: 'false',
      });
      const commitHex = () => {
        const parsed = parseHexLoose(hexInput.value);
        if (parsed) setRgb(parsed);
        else hexInput.value = rgbToHex(state.rgb).toUpperCase();
      };
      hexInput.addEventListener('change', commitHex);
      hexInput.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { commitHex(); hexInput.blur(); } });
      fields.append(el('div', { class: 'row' },
        pickerInput,
        el('div', { class: 'field', style: { flex: '1' } }, el('label', {}, 'Hex'), hexInput),
      ));

      if (state.mode === 'rgb' || state.mode === 'spot') {
        const mk = (key, label) => {
          const nf = numberField(label, Math.round(state.rgb[key]), v => setRgb({ ...state.rgb, [key]: v }), { min: 0, max: 255, step: 1 });
          rgbInputs[key] = nf.querySelector('input');
          return nf;
        };
        fields.append(el('div', { class: 'row grid3' }, mk('r', 'R'), mk('g', 'G'), mk('b', 'B')));
        const hsl = rgbToHsl(state.rgb);
        const mkH = (key, label, max, val) => {
          const nf = numberField(label, val, v => {
            const cur = rgbToHsl(state.rgb);
            cur[key] = key === 'h' ? ((v % 360) + 360) % 360 : clamp(v, 0, 100);
            setRgb(hslToRgb(cur.h, cur.s, cur.l));
          }, { min: 0, max, step: 1 });
          hslInputs[key] = nf.querySelector('input');
          return nf;
        };
        fields.append(el('div', { class: 'opt-label' }, 'HSL'));
        fields.append(el('div', { class: 'row grid3' },
          mkH('h', 'H', 360, Math.round(hsl.h)), mkH('s', 'S', 100, Math.round(hsl.s)), mkH('l', 'L', 100, Math.round(hsl.l))));
      }

      if (state.mode === 'cmyk' || state.mode === 'spot') {
        const mk = (key, label) => {
          const nf = numberField(label, round(state.cmyk[key], 1), v => setCmyk({ [key]: v }), { min: 0, max: 100, step: 1 });
          cmykInputs[key] = nf.querySelector('input');
          return nf;
        };
        fields.append(el('div', { class: 'opt-label' }, 'Process CMYK'));
        fields.append(el('div', { class: 'row grid4' }, mk('c', 'C'), mk('m', 'M'), mk('y', 'Y'), mk('k', 'K')));
      }

      if (state.mode === 'spot') {
        fields.append(textField('Name', state.spotName, v => { state.spotName = v; sync(); }));
        fields.append(numberField('Tint', state.tint, v => { state.tint = clamp(v, 0, 100); sync(); }, { min: 0, max: 100, suffix: '%' }));
        fields.append(el('div', { class: 'diag warn' }, icon('info', 12),
          el('div', { class: 'msg' }, 'Typst has no spot-colour separations. Export uses the alternate colour shown here.')));
      }
      sync();
    };

    const tabs = segmented([
      { value: 'rgb', label: 'RGB / Hex' }, { value: 'cmyk', label: 'CMYK' }, { value: 'spot', label: 'Spot' },
    ], state.mode, v => { state.mode = v; if (v === 'cmyk') state.master = 'cmyk'; else if (v === 'rgb') state.master = 'rgb'; buildFields(); });

    const body = el('div', {}, tabs, preview, readout, fields);
    buildFields();

    const m = modal({
      title: 'Colour', content: body,
      footer: [
        el('button', {
          class: 'btn', onclick: () => {
            const col = collect();
            this.doc.transaction('Add swatch', () => this.doc.data.swatches.push({
              id: uid('sw'), name: state.mode === 'spot' ? state.spotName : rgbToHex(toRgb(col)).toUpperCase(),
              color: col, kind: state.mode === 'spot' ? 'spot' : 'process',
            }));
            this.refreshAll();
            toast('Swatch added', 'ok');
          },
        }, 'Add to Swatches'),
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => { onChange(collect()); m.close(); } }, 'Apply'),
      ],
    });
  }

  gradientDialog(f) {
    const g = f.props.gradient ? structuredClone(f.props.gradient) : makeGradient('linear', 0, rgb(76, 141, 255), rgb(192, 79, 214));
    const body = el('div', {});
    const preview = el('div', { style: { height: '52px', borderRadius: '4px', border: '1px solid var(--border)' } });
    const stopsWrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const rebuild = () => {
      preview.style.background = `linear-gradient(${(g.angle || 0) + 90}deg, ${g.stops.map(s => `${cssColor(s.color)} ${s.at * 100}%`).join(', ')})`;
      clear(stopsWrap);
      g.stops.forEach((s, i) => {
        stopsWrap.append(el('div', { class: 'row' },
          this.colorButton(s.color, c => { s.color = c; rebuild(); }),
          numberField('at', Math.round(s.at * 100), v => { s.at = Math.max(0, Math.min(100, v)) / 100; rebuild(); }, { suffix: '%' }),
          el('button', { class: 'btn sm', onclick: () => { if (g.stops.length > 2) { g.stops.splice(i, 1); rebuild(); } } }, '×'),
        ));
      });
    };
    body.append(
      segmented([{ value: 'linear', label: 'Linear' }, { value: 'radial', label: 'Radial' }, { value: 'conic', label: 'Conic' }], g.type, v => { g.type = v; rebuild(); }),
      numberField('Angle', g.angle || 0, v => { g.angle = v; rebuild(); }, { suffix: '°' }),
      preview, stopsWrap,
      el('button', { class: 'btn sm', onclick: () => { g.stops.push({ at: 1, color: rgb(255, 255, 255) }); rebuild(); } }, '+ Add stop'),
    );
    rebuild();
    const m = modal({
      title: 'Gradient Fill', content: body,
      footer: [
        el('button', { class: 'btn', onclick: () => { this.doc.transaction('Remove gradient', () => { delete f.props.gradient; }); this.app.requestDraw(); m.close(); } }, 'Remove'),
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Gradient', () => { f.props.gradient = g; f.props.fill = NONE; }); this.app.requestDraw(); m.close(); } }, 'Apply'),
      ],
    });
  }

  shadowDialog(f) {
    const s = f.props.shadow ? { ...f.props.shadow } : { dx: 3, dy: 3, blur: 6, color: rgb(0, 0, 0), opacity: 0.4 };
    const body = el('div', {},
      el('div', { class: 'row grid2' },
        numberField('X', s.dx, v => s.dx = v), numberField('Y', s.dy, v => s.dy = v)),
      el('div', { class: 'row grid2' },
        numberField('Blur', s.blur, v => s.blur = v), numberField('Opacity', Math.round(s.opacity * 100), v => s.opacity = v / 100, { suffix: '%' })),
      el('div', { class: 'row' }, el('span', { class: 'opt-label' }, 'Colour'), this.colorButton(s.color, c => s.color = c)),
      el('div', { class: 'diag warn' }, icon('warning', 13), el('div', { class: 'msg' }, 'Typst has no native drop shadow. Export approximates it with an offset, tinted duplicate shape behind the object.')),
    );
    const m = modal({
      title: 'Drop Shadow', content: body,
      footer: [
        el('button', { class: 'btn', onclick: () => { this.doc.transaction('Remove shadow', () => f.props.shadow = null); this.app.requestDraw(); m.close(); } }, 'Remove'),
        el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Shadow', () => f.props.shadow = s); this.app.requestDraw(); m.close(); } }, 'Apply'),
      ],
    });
  }

  textFrameSection(f) {
    const t = f.text;
    const u = this.app.view.unit;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.renderer.invalidate(); this.app.requestDraw(); };
    return section('Text Frame Options', [
      el('div', { class: 'row grid2' },
        numberField('Cols', t.columns || 1, v => apply('Columns', () => t.columns = Math.max(1, Math.round(v))), { min: 1 }),
        numberField('Gutter', fmt(t.gutter ?? 12, u), v => apply('Gutter', () => t.gutter = toPt(v, u))),
      ),
      el('div', { class: 'opt-label' }, 'Inset spacing'),
      el('div', { class: 'row grid4' },
        numberField('T', fmt(t.inset.top, u), v => apply('Inset', () => t.inset.top = toPt(v, u))),
        numberField('R', fmt(t.inset.right, u), v => apply('Inset', () => t.inset.right = toPt(v, u))),
        numberField('B', fmt(t.inset.bottom, u), v => apply('Inset', () => t.inset.bottom = toPt(v, u))),
        numberField('L', fmt(t.inset.left, u), v => apply('Inset', () => t.inset.left = toPt(v, u))),
      ),
      selectField('Vertical align', t.verticalAlign || 'top', ['top', 'center', 'bottom', 'justify'], v => apply('V-align', () => t.verticalAlign = v)),
      selectField('First baseline', t.firstBaseline || 'ascent', ['ascent', 'capHeight', 'xHeight', 'leading', 'fixed'], v => apply('First baseline', () => t.firstBaseline = v)),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => this.app.threadFrom(f.id) }, 'Thread text…'),
        el('button', { class: 'btn sm', onclick: () => this.app.fitFrameToText(f.id) }, 'Fit frame to text'),
      ),
    ]);
  }

  typographySection(f) {
    const story = this.doc.story(f.storyId);
    if (!story?.blocks?.length) return el('div', {});
    const block = story.blocks[this.app.editBlockIndex || 0] || story.blocks[0];
    const p = this.doc.blockPara(block);
    const run = block.runs?.[0] || {};
    const c = this.doc.runChar(block, run);
    const applyP = (label, fn) => { this.doc.transaction(label, () => fn(block.paraOverrides ||= {})); this.app.renderer.invalidate(); this.app.requestDraw(); };
    const applyC = (label, fn) => {
      // A live text selection wins: format only what is selected.
      if (this.app.applyCharToSelection(fn)) return;
      this.doc.transaction(label, () => {
        for (const r of block.runs) { r.attrs ||= {}; fn(r.attrs); }
      });
      this.app.renderer.invalidate(); this.app.requestDraw();
    };
    return el('div', {},
      section('Character', [
        selectField('Font', c.font, fontFamilies(), v => applyC('Font', a => a.font = v)),
        el('div', { class: 'row grid2' },
          numberField('Size', c.size, v => applyC('Size', a => a.size = Math.max(0.5, v)), { step: 0.5 }),
          selectField('Weight', c.weight, [100, 200, 300, 400, 500, 600, 700, 800, 900].map(w => ({ value: w, label: String(w) })), v => applyC('Weight', a => a.weight = Number(v))),
        ),
        el('div', { class: 'row' },
          segmented([
            { value: 'bold', icon: 'bold', tip: 'Bold' },
            { value: 'italic', icon: 'italic', tip: 'Italic' },
            { value: 'underline', icon: 'underline', tip: 'Underline' },
            { value: 'strike', icon: 'strike', tip: 'Strikethrough' },
            { value: 'smallcaps', icon: 'smallcaps', tip: 'Small caps' },
            { value: 'super', icon: 'super', tip: 'Superscript' },
            { value: 'sub', icon: 'sub', tip: 'Subscript' },
          ], null, v => {
            if (v === 'bold') applyC('Bold', a => a.weight = a.weight >= 700 ? 400 : 700);
            else if (v === 'italic') applyC('Italic', a => a.style = a.style === 'italic' ? 'normal' : 'italic');
            else if (v === 'underline') applyC('Underline', a => a.underline = !a.underline);
            else if (v === 'strike') applyC('Strike', a => a.strike = !a.strike);
            else if (v === 'smallcaps') applyC('Small caps', a => a.case = a.case === 'smallcaps' ? 'normal' : 'smallcaps');
            else if (v === 'super') applyC('Superscript', a => a.position = a.position === 'super' ? 'normal' : 'super');
            else if (v === 'sub') applyC('Subscript', a => a.position = a.position === 'sub' ? 'normal' : 'sub');
          }, true),
        ),
        el('div', { class: 'row' }, el('span', { class: 'opt-label', style: { minWidth: '30px' } }, 'Colour'), this.colorButton(c.fill, col => applyC('Text colour', a => a.fill = col))),
        el('div', { class: 'row grid2' },
          numberField('Tracking', c.tracking || 0, v => applyC('Tracking', a => a.tracking = v), { step: 0.1 }),
          numberField('Leading', p.leadingMode === 'pt' ? p.leading : p.leading, v => applyP('Leading', o => { o.leading = v; }), { step: 0.05 }),
        ),
        el('div', { class: 'row grid2' },
          numberField('H scale', c.hScale ?? 100, v => applyC('H scale', a => a.hScale = v), { suffix: '%' }),
          numberField('V scale', c.vScale ?? 100, v => applyC('V scale', a => a.vScale = v), { suffix: '%' }),
        ),
        el('div', { class: 'row grid2' },
          numberField('Baseline', c.baselineShift || 0, v => applyC('Baseline shift', a => a.baselineShift = v), { step: 0.5 }),
          numberField('Skew', c.skew || 0, v => applyC('Skew', a => a.skew = v), { suffix: '°' }),
        ),
        selectField('Case', c.case || 'normal', ['normal', 'upper', 'lower', 'smallcaps', 'title'], v => applyC('Case', a => a.case = v)),
        el('div', { class: 'row grid2' },
          checkField('Kerning', c.kerning !== false, v => applyC('Kerning', a => a.kerning = v)),
          checkField('Ligatures', c.ligatures !== false, v => applyC('Ligatures', a => a.ligatures = v)),
        ),
        textField('OpenType', (c.opentype || []).join(','), v => applyC('OpenType', a => a.opentype = v.split(',').map(x => x.trim()).filter(Boolean))),
      ]),
      section('Paragraph', [
        segmented([
          { value: 'left', icon: 'alignLeft', tip: 'Align left' },
          { value: 'center', icon: 'alignCenter', tip: 'Align centre' },
          { value: 'right', icon: 'alignRight', tip: 'Align right' },
          { value: 'justify', icon: 'alignJustify', tip: 'Justify' },
        ], p.align, v => applyP('Alignment', o => o.align = v), true),
        el('div', { class: 'row grid2' },
          numberField('First indent', p.firstIndent || 0, v => applyP('First indent', o => o.firstIndent = v)),
          numberField('Left', p.leftIndent || 0, v => applyP('Left indent', o => o.leftIndent = v)),
        ),
        el('div', { class: 'row grid2' },
          numberField('Before', p.spaceBefore || 0, v => applyP('Space before', o => o.spaceBefore = v)),
          numberField('After', p.spaceAfter || 0, v => applyP('Space after', o => o.spaceAfter = v)),
        ),
        el('div', { class: 'row grid2' },
          checkField('Hyphenate', p.hyphenate !== false, v => applyP('Hyphenate', o => o.hyphenate = v)),
          selectField('Composer', p.composer || 'paragraph', [{ value: 'paragraph', label: 'Paragraph' }, { value: 'single-line', label: 'Single-line' }], v => applyP('Composer', o => o.composer = v)),
        ),
        selectField('Outline level', p.outlineLevel || 0, [0, 1, 2, 3, 4, 5, 6].map(l => ({ value: l, label: l === 0 ? 'Body text' : `Heading ${l}` })), v => applyP('Outline level', o => o.outlineLevel = Number(v))),
        selectField('List', p.bullet?.kind || 'none', [{ value: 'none', label: 'None' }, { value: 'bullet', label: 'Bulleted' }, { value: 'number', label: 'Numbered' }, { value: 'term', label: 'Term list' }],
          v => applyP('List', o => o.bullet = v === 'none' ? null : { kind: v, marker: '•', numbering: '1.' })),
        el('div', { class: 'row grid2' },
          numberField('Drop cap', p.dropCapLines || 0, v => applyP('Drop cap', o => o.dropCapLines = Math.max(0, Math.round(v))), { min: 0 }),
          checkField('Keep w/ next', p.keepWithNext, v => applyP('Keep', o => o.keepWithNext = v)),
        ),
      ]),
    );
  }

  imageSection(f) {
    const ip = f.image;
    const asset = f.assetId ? this.doc.asset(f.assetId) : null;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.requestDraw(); };
    const rows = [];
    if (asset) {
      const effPpi = asset.w ? Math.round(asset.w / (f.w / 72)) : 0;
      rows.push(el('div', { class: 'row' }, el('span', { class: 'opt-label' }, asset.name),
        el('span', { class: 'tag ' + (effPpi < 150 ? 'warn' : 'ok') }, `${effPpi} ppi`)));
      rows.push(el('div', { class: 'opt-label' }, `${asset.w}×${asset.h} px · ${(asset.mime || '').replace('image/', '')}`));
    }
    return section('Image', [
      ...rows,
      selectField('Fitting', ip.fit || 'contain', [
        { value: 'contain', label: 'Fit content proportionally' },
        { value: 'cover', label: 'Fill frame proportionally' },
        { value: 'stretch', label: 'Stretch to fill' },
      ], v => apply('Fitting', () => ip.fit = v)),
      el('div', { class: 'row grid2' },
        selectField('X', ip.alignX || 'center', ['left', 'center', 'right'], v => apply('Align', () => ip.alignX = v)),
        selectField('Y', ip.alignY || 'center', ['top', 'center', 'bottom'], v => apply('Align', () => ip.alignY = v)),
      ),
      textField('Alt text', ip.alt || '', v => apply('Alt text', () => ip.alt = v)),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => this.app.placeImage(f.id) }, 'Replace image…'),
        el('button', { class: 'btn sm', onclick: () => apply('Fit frame', () => { if (asset) { const ar = asset.w / asset.h; f.h = f.w / ar; } }) }, 'Fit frame to image'),
      ),
    ]);
  }

  polygonSection(f) {
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.requestDraw(); };
    return section('Polygon', [
      el('div', { class: 'row grid2' },
        numberField('Sides', f.sides ?? 5, v => apply('Sides', () => { f.sides = Math.max(3, Math.round(v)); f.points = starPoints(f.w, f.h, f.sides, (f.inset ?? 100) / 100); })),
        numberField('Star inset', f.inset ?? 100, v => apply('Inset', () => { f.inset = Math.max(1, Math.min(100, v)); f.points = starPoints(f.w, f.h, f.sides ?? 5, f.inset / 100); }), { suffix: '%' }),
      ),
    ]);
  }

  tableSection(f) {
    const t = f.table;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.requestDraw(); };
    return section('Table', [
      el('div', { class: 'row grid2' },
        numberField('Rows', t.rows, v => apply('Rows', () => t.rows = Math.max(1, Math.round(v)))),
        numberField('Cols', t.cols, v => apply('Cols', () => t.cols = Math.max(1, Math.round(v)))),
      ),
      el('div', { class: 'row grid2' },
        numberField('Header', t.headerRows, v => apply('Header rows', () => t.headerRows = Math.max(0, Math.round(v)))),
        numberField('Footer', t.footerRows, v => apply('Footer rows', () => t.footerRows = Math.max(0, Math.round(v)))),
      ),
      numberField('Cell inset', t.insets ?? 4, v => apply('Inset', () => t.insets = v)),
      el('button', { class: 'btn sm', onclick: () => this.app.editTable(f.id) }, 'Edit cells…'),
    ]);
  }

  mathSection(f) {
    const ta = el('textarea', { rows: 4 }, f.math?.source || '');
    ta.addEventListener('change', () => { this.doc.transaction('Equation', () => f.math.source = ta.value); this.app.requestDraw(); });
    ta.addEventListener('keydown', e => e.stopPropagation());
    return section('Equation (Typst math)', [
      ta,
      checkField('Display mode', f.math?.display !== false, v => { this.doc.transaction('Math mode', () => f.math.display = v); }),
      el('div', { class: 'opt-label' }, 'Exports as native Typst math — fully editable in the .typ source.'),
    ]);
  }

  alignSection(sel) {
    if (sel.length < 1) return el('div', {});
    const act = (kind) => this.app.alignFrames(sel, kind);
    const btn = (label, kind, tip) => { const b = el('button', { class: 'btn sm', onclick: () => act(kind) }, label); attachTooltip(b, tip); return b; };
    return section('Align & Distribute', [
      el('div', { class: 'btn-row' },
        btn('⇤', 'left', 'Align left'), btn('⇔', 'hcenter', 'Align horizontal centres'), btn('⇥', 'right', 'Align right'),
        btn('⇡', 'top', 'Align top'), btn('⇕', 'vcenter', 'Align vertical centres'), btn('⇣', 'bottom', 'Align bottom'),
      ),
      el('div', { class: 'btn-row' },
        btn('↔', 'distributeH', 'Distribute horizontally'), btn('↕', 'distributeV', 'Distribute vertically'),
        btn('▣', 'pageCenter', 'Centre on page'),
      ),
    ]);
  }

  exportNoteSection(f) {
    const notes = [];
    if (f.props.shadow) notes.push('Drop shadow → offset duplicate shape');
    const blended = (f.props.opacity ?? 1) < 1 || (f.props.blendMode && f.props.blendMode !== 'normal');
    if ((f.props.opacity ?? 1) < 1) notes.push('Opacity → applied to the PDF after compiling (Typst source keeps a // pk: comment)');
    if (f.props.blendMode && f.props.blendMode !== 'normal') notes.push('Blend mode → applied to the PDF after compiling (Typst has none)');
    if (blended && (f.type === 'image' || f.props.gradient)) notes.push(f.type === 'image' ? 'Images export without blend/opacity' : 'Gradient fills export without blend/opacity');
    if (f.type === 'text' && f.text?.columns > 1) notes.push('Columns → explicit placed column boxes');
    if (!notes.length) return el('div', {});
    return section('Export Workarounds', [
      ...notes.map(n => el('div', { class: 'diag ok' }, icon('check', 12), el('div', { class: 'msg' }, n))),
    ], { collapsed: true });
  }

  /* -------------------------------- pages -------------------------------- */

  render_pages() {
    const d = this.doc.data;
    const wrap = el('div', {});
    const thumbs = el('div', { class: 'page-thumbs' });
    d.pages.forEach((p, i) => {
      const size = this.doc.pageSize(p);
      const sheet = el('div', { class: 'sheet', style: { aspectRatio: `${size.w}/${size.h}` } });
      const cv = el('canvas', { width: 60, height: Math.round(60 * size.h / size.w) });
      sheet.append(cv);
      const master = this.doc.master(p.master);
      if (master) sheet.append(el('div', { class: 'master-tag' }, master.prefix || ''));
      const t = el('div', {
        class: 'thumb' + (this.doc.spreadOfPage(p.id) === this.app.view.spreadIndex ? ' selected' : ''),
        onclick: () => { this.app.view.spreadIndex = this.doc.spreadOfPage(p.id); this.app.fitSpread(); this.refreshAll(); },
        oncontextmenu: (e) => {
          e.preventDefault();
          showMenu(e.currentTarget, [
            { label: 'Insert page after', action: () => this.doc.transaction('Insert page', () => this.doc.addPage(i)) || this.refreshAll() },
            { label: 'Duplicate page', action: () => { this.doc.transaction('Duplicate page', () => this.doc.duplicatePage(p.id)); this.refreshAll(); this.app.relayout(); } },
            { label: 'Delete page', disabled: d.pages.length <= 1, action: () => { this.doc.transaction('Delete page', () => this.doc.removePage(p.id)); this.app.view.spreadIndex = 0; this.refreshAll(); this.app.relayout(); } },
            { sep: true },
            { label: 'Apply master…', action: () => this.applyMasterDialog(p) },
            { label: 'Page attributes…', action: () => this.pageAttrsDialog(p) },
          ]);
        },
      }, sheet, el('div', { class: 'num' }, p.label || String(p.number)));
      thumbs.append(t);
      this.drawThumb(cv, p);
    });
    wrap.append(
      section('Pages', [
        thumbs,
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => { this.doc.transaction('Add page', () => this.doc.addPage()); this.refreshAll(); this.app.relayout(); } }, '+ Page'),
          el('button', { class: 'btn sm', onclick: () => this.insertPagesDialog() }, 'Insert…'),
        ),
      ]),
      section('Master Pages', [
        el('div', { class: 'list' }, ...d.masters.map(m => el('div', {
          class: 'list-item',
          onclick: () => this.app.editMaster(m.id),
        }, el('span', { class: 'name' }, `${m.prefix} — ${m.name}`), el('span', { class: 'meta' }, `${m.frames.length} items`)))),
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => this.newMasterDialog() }, '+ Master'),
          el('button', { class: 'btn sm', onclick: () => this.app.exitMaster() }, 'Exit master'),
        ),
      ]),
    );
    return wrap;
  }

  drawThumb(canvas, page) {
    const ctx = canvas.getContext('2d');
    const size = this.doc.pageSize(page);
    const s = canvas.width / size.w;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save(); ctx.scale(s, s);
    for (const f of this.doc.framesOn(page, { includeHidden: false })) {
      if (f.type === 'text') {
        ctx.fillStyle = '#c8ccd2';
        const lines = Math.max(1, Math.floor(f.h / 12));
        for (let i = 0; i < lines; i++) ctx.fillRect(f.x + 2, f.y + 4 + i * 12, Math.max(2, f.w - 4 - (i === lines - 1 ? f.w * 0.3 : 0)), 3);
      } else if (f.type === 'image') {
        ctx.fillStyle = '#dde1e6'; ctx.fillRect(f.x, f.y, f.w, f.h);
      } else if (f.type === 'line') {
        ctx.strokeStyle = '#aab'; ctx.lineWidth = 2; ctx.beginPath();
        ctx.moveTo(f.x, f.y); ctx.lineTo(f.x + f.w, f.y + f.h); ctx.stroke();
      } else {
        ctx.fillStyle = f.props.fill && f.props.fill.space !== 'none' ? cssColor(f.props.fill) : '#e6e9ed';
        if (f.type === 'ellipse') { ctx.beginPath(); ctx.ellipse(f.x + f.w / 2, f.y + f.h / 2, f.w / 2, f.h / 2, 0, 0, 7); ctx.fill(); }
        else ctx.fillRect(f.x, f.y, f.w, f.h);
      }
    }
    ctx.restore();
  }

  insertPagesDialog() {
    let count = 1, where = 'after';
    const body = el('div', {},
      numberField('Pages', count, v => count = Math.max(1, Math.round(v)), { min: 1 }),
      selectField('Insert', where, [{ value: 'after', label: 'After current page' }, { value: 'end', label: 'At end of document' }], v => where = v),
    );
    const m = modal({
      title: 'Insert Pages', content: body,
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Insert pages', () => { for (let i = 0; i < count; i++) this.doc.addPage(where === 'end' ? this.doc.pages.length - 1 : this.app.currentPageIndex()); }); m.close(); this.refreshAll(); this.app.relayout(); } }, 'Insert')],
    });
  }

  applyMasterDialog(page) {
    const items = [{ label: '[None]', action: () => { this.doc.transaction('Apply master', () => page.master = null); this.app.relayout(); this.refreshAll(); } }];
    for (const m of this.doc.data.masters) items.push({ label: `${m.prefix} — ${m.name}`, action: () => { this.doc.transaction('Apply master', () => page.master = m.id); this.app.relayout(); this.refreshAll(); } });
    const anchor = el('div', { style: { position: 'fixed', left: '50%', top: '120px' } });
    document.body.append(anchor);
    showMenu(anchor, items);
    setTimeout(() => anchor.remove(), 100);
  }

  pageAttrsDialog(page) {
    const u = this.app.view.unit;
    const size = this.doc.pageSize(page);
    let w = size.w, h = size.h, label = page.label;
    const body = el('div', {},
      el('div', { class: 'row grid2' },
        numberField('W', fmt(w, u), v => w = toPt(v, u)),
        numberField('H', fmt(h, u), v => h = toPt(v, u))),
      textField('Label', label, v => label = v),
      el('div', { class: 'opt-label' }, 'Leave size unchanged to inherit the document setup.'),
    );
    const m = modal({
      title: 'Page Attributes', content: body,
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Page attributes', () => { page.width = w; page.height = h; page.label = label; }); m.close(); this.refreshAll(); this.app.relayout(); } }, 'Apply')],
    });
  }

  newMasterDialog() {
    let name = 'B-Master', prefix = 'B';
    const body = el('div', {}, textField('Name', name, v => name = v), textField('Prefix', prefix, v => prefix = v));
    const m = modal({
      title: 'New Master Page', content: body,
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('New master', () => this.doc.data.masters.push({ id: uid('master'), name, prefix, basedOn: null, frames: [], overrides: [] })); m.close(); this.refreshAll(); } }, 'Create')],
    });
  }

  /* -------------------------------- layers -------------------------------- */

  render_layers() {
    const d = this.doc.data;
    const apply = (label, fn) => { this.doc.transaction(label, fn); this.app.requestDraw(); this.refreshAll(); };
    const list = el('div', { class: 'list' });
    [...d.layers].reverse().forEach(l => {
      const row = el('div', { class: 'list-item' + (this.app.activeLayer === l.id ? ' selected' : '') },
        el('span', { class: 'eye', onclick: (e) => { e.stopPropagation(); apply('Layer visibility', () => l.visible = !l.visible); } }, icon(l.visible ? 'eye' : 'eyeOff', 13)),
        el('span', { class: 'eye', onclick: (e) => { e.stopPropagation(); apply('Layer lock', () => l.locked = !l.locked); } }, icon(l.locked ? 'lock' : 'unlock', 13)),
        el('span', { style: { width: '8px', height: '8px', borderRadius: '2px', background: l.color, flex: 'none' } }),
        el('span', { class: 'name', onclick: () => { this.app.activeLayer = l.id; this.refreshAll(); } }, l.name),
        el('span', { class: 'meta' }, String(this.countOnLayer(l.id))),
      );
      row.addEventListener('dblclick', () => {
        let name = l.name;
        const mm = modal({
          title: 'Layer Options', content: textField('Name', name, v => name = v),
          footer: [el('button', { class: 'btn primary', onclick: () => { apply('Rename layer', () => l.name = name); mm.close(); } }, 'OK')],
        });
      });
      list.append(row);
    });
    return el('div', {}, section('Layers', [
      list,
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => apply('New layer', () => d.layers.push({ id: uid('layer'), name: `Layer ${d.layers.length + 1}`, visible: true, locked: false, printable: true, color: ['#4c8dff', '#c04fd6', '#3fb950', '#e8a33d'][d.layers.length % 4] })) }, '+ Layer'),
        el('button', { class: 'btn sm', onclick: () => { if (d.layers.length > 1) apply('Delete layer', () => { const i = d.layers.findIndex(l => l.id === this.app.activeLayer); const id = d.layers[i].id; d.layers.splice(i, 1); for (const p of d.pages) p.frames = p.frames.filter(f => f.layer !== id); this.app.activeLayer = d.layers[0].id; }); } }, 'Delete'),
        el('button', { class: 'btn sm', onclick: () => apply('Move up', () => { const i = d.layers.findIndex(l => l.id === this.app.activeLayer); if (i < d.layers.length - 1) { [d.layers[i], d.layers[i + 1]] = [d.layers[i + 1], d.layers[i]]; } }) }, '↑'),
        el('button', { class: 'btn sm', onclick: () => apply('Move down', () => { const i = d.layers.findIndex(l => l.id === this.app.activeLayer); if (i > 0) { [d.layers[i], d.layers[i - 1]] = [d.layers[i - 1], d.layers[i]]; } }) }, '↓'),
      ),
    ]));
  }

  countOnLayer(id) {
    let n = 0;
    for (const p of this.doc.pages) n += p.frames.filter(f => f.layer === id).length;
    return n;
  }

  /* ------------------------------- swatches ------------------------------- */

  render_swatches() {
    const d = this.doc.data;
    const grid = el('div', { class: 'swatch-grid' });
    for (const sw of d.swatches) {
      const node = el('div', {
        class: 'swatch' + (sw.color.space === 'none' ? ' none' : '') + (sw.kind === 'spot' ? ' spot' : ''),
        style: sw.color.space !== 'none' ? { background: cssColor(sw.color) } : {},
        onclick: () => this.app.setFillColor(sw.color),
        oncontextmenu: (e) => {
          e.preventDefault();
          showMenu(e.currentTarget, [
            { label: 'Edit swatch…', action: () => this.colorDialog(sw.color, c => { this.doc.transaction('Edit swatch', () => sw.color = c); this.refreshAll(); this.app.requestDraw(); }) },
            { label: 'Duplicate', action: () => { this.doc.transaction('Duplicate swatch', () => d.swatches.push({ ...structuredClone(sw), id: uid('sw'), name: sw.name + ' copy' })); this.refreshAll(); } },
            { label: 'Delete', disabled: ['sw_none', 'sw_paper', 'sw_black'].includes(sw.id), action: () => { this.doc.transaction('Delete swatch', () => { const i = d.swatches.indexOf(sw); d.swatches.splice(i, 1); }); this.refreshAll(); } },
          ]);
        },
      });
      attachTooltip(node, sw.name + (sw.kind === 'spot' ? ' (spot)' : ''));
      grid.append(node);
    }
    return el('div', {}, section('Swatches', [
      grid,
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => this.colorDialog(rgb(120, 120, 120), c => { this.doc.transaction('New swatch', () => d.swatches.push({ id: uid('sw'), name: this.colorLabel(c), color: c, kind: c.space === 'spot' ? 'spot' : 'process' })); this.refreshAll(); }) }, '+ Swatch'),
        el('button', { class: 'btn sm', onclick: () => this.harmonyDialog() }, 'Harmony…'),
      ),
      el('div', { class: 'opt-label' }, 'Click to set fill · right-click for options'),
      this.hexQuickEntry(),
    ]),
    section('Colour Info', [this.colorInfo()]));
  }

  /** Type a hex value to set the fill of the selection (or the default fill). */
  hexQuickEntry() {
    const input = el('input', {
      type: 'text', placeholder: '#4C8DFF', spellcheck: 'false',
      style: { fontFamily: 'var(--font-mono)', textTransform: 'uppercase' },
    });
    const applyHex = () => {
      const c = parseHexLoose(input.value);
      if (!c) { toast('Enter a hex colour like #4C8DFF or #f80', 'warn'); return; }
      this.app.setFillColor(c);
      input.value = rgbToHex(c).toUpperCase();
    };
    input.addEventListener('change', applyHex);
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') applyHex(); });
    const btn = el('button', { class: 'btn sm', onclick: applyHex }, 'Set');
    return el('div', { class: 'row' },
      el('div', { class: 'field', style: { flex: '1' } }, el('label', {}, 'Hex'), input), btn);
  }

  colorInfo() {
    const c = this.app.currentFill;
    if (!c || c.space === 'none') return el('div', { class: 'opt-label' }, 'No fill selected');
    const rgbv = toRgb(c), cm = c.space === 'cmyk' ? c : rgbToCmyk(rgbv);
    const white = rgb(255, 255, 255), black = rgb(0, 0, 0);
    return el('div', {},
      el('div', { style: { height: '32px', borderRadius: '3px', background: cssColor(c), border: '1px solid var(--border)' } }),
      el('div', { class: 'opt-label' }, `RGB ${Math.round(rgbv.r)}, ${Math.round(rgbv.g)}, ${Math.round(rgbv.b)} · ${rgbToHex(rgbv).toUpperCase()}`),
      el('div', { class: 'opt-label' }, `CMYK ${Math.round(cm.c)}, ${Math.round(cm.m)}, ${Math.round(cm.y)}, ${Math.round(cm.k)}`),
      el('div', { class: 'opt-label' }, `Contrast vs white ${contrastRatio(c, white).toFixed(2)}:1 · vs black ${contrastRatio(c, black).toFixed(2)}:1`),
    );
  }

  harmonyDialog() {
    const base = toRgb(this.app.currentFill) || rgb(76, 141, 255);
    const mk = (name, angles) => ({ name, colors: angles.map(a => {
      const hsl = rgbToHslLocal(base);
      return hslToRgbLocal((hsl.h + a) % 360, hsl.s, hsl.l);
    }) });
    const sets = [mk('Complementary', [0, 180]), mk('Triadic', [0, 120, 240]), mk('Analogous', [0, 30, 60]), mk('Split', [0, 150, 210]), mk('Tetradic', [0, 90, 180, 270])];
    const swatchRow = (s) => el('div', { class: 'row' }, ...s.colors.map(c => el('div', {
      style: { flex: '1', height: '30px', background: cssColor(c), borderRadius: '3px', cursor: 'default', border: '1px solid var(--border)' },
      onclick: () => {
        this.doc.transaction('Add harmony', () => {
          for (const cc of s.colors) {
            this.doc.data.swatches.push({ id: uid('sw'), name: rgbToHex(cc).toUpperCase(), color: cc, kind: 'process' });
          }
        });
        this.refreshAll();
        toast(`Added ${s.name} palette`, 'ok');
      },
    })));
    const body = el('div', {}, ...sets.map(s => el('div', {},
      el('div', { class: 'opt-label' }, s.name),
      swatchRow(s),
    )));
    modal({ title: 'Colour Harmonies', content: body });
  }

  /* -------------------------------- styles -------------------------------- */

  render_styles() {
    const d = this.doc.data;
    const mkList = (arr, kind) => el('div', { class: 'list' }, ...arr.map(s => el('div', {
      class: 'list-item',
      onclick: () => this.app.applyStyle(kind, s.id),
      ondblclick: () => this.styleDialog(kind, s),
      oncontextmenu: (e) => {
        e.preventDefault();
        showMenu(e.currentTarget, [
          { label: 'Edit style…', action: () => this.styleDialog(kind, s) },
          { label: 'Duplicate', action: () => { this.doc.transaction('Duplicate style', () => arr.push({ ...structuredClone(s), id: uid(kind), name: s.name + ' copy' })); this.refreshAll(); } },
          { label: 'Redefine from selection', action: () => this.app.redefineStyle(kind, s.id) },
          { label: 'Delete', disabled: arr.length <= 1, action: () => { this.doc.transaction('Delete style', () => arr.splice(arr.indexOf(s), 1)); this.refreshAll(); } },
        ]);
      },
    }, el('span', { class: 'name' }, s.name), s.basedOn ? el('span', { class: 'meta' }, '↳') : null)));
    return el('div', {},
      section('Paragraph Styles', [
        mkList(d.paraStyles, 'ps'),
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => this.app.createStyleFromSelection('ps') }, '+ From selection'),
        ),
      ]),
      section('Character Styles', [
        mkList(d.charStyles, 'cs'),
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => this.app.createStyleFromSelection('cs') }, '+ From selection'),
        ),
      ]),
      el('div', { class: 'empty-state' }, 'Click to apply · double-click to edit.\nStyles export as reusable Typst functions.'),
    );
  }

  styleDialog(kind, style) {
    const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
    let name = style.name, basedOn = style.basedOn;
    const attrs = structuredClone(style.attrs || {});
    const body = el('div', {});
    body.append(textField('Name', name, v => name = v));
    body.append(selectField('Based on', basedOn || '', [{ value: '', label: '[No parent]' }].concat(arr.filter(s => s.id !== style.id).map(s => ({ value: s.id, label: s.name }))), v => basedOn = v || null));
    if (kind === 'ps') {
      const p = { ...defaultPara(), ...attrs };
      body.append(
        selectField('Alignment', p.align, ['left', 'center', 'right', 'justify'], v => attrs.align = v),
        el('div', { class: 'row grid2' },
          numberField('Leading', p.leading, v => attrs.leading = v, { step: 0.05 }),
          numberField('First indent', p.firstIndent, v => attrs.firstIndent = v)),
        el('div', { class: 'row grid2' },
          numberField('Before', p.spaceBefore, v => attrs.spaceBefore = v),
          numberField('After', p.spaceAfter, v => attrs.spaceAfter = v)),
        checkField('Hyphenate', p.hyphenate, v => attrs.hyphenate = v),
      );
    } else {
      const c = { ...defaultChar(), ...attrs };
      body.append(
        selectField('Font', c.font, fontFamilies(), v => attrs.font = v),
        el('div', { class: 'row grid2' },
          numberField('Size', c.size, v => attrs.size = v, { step: 0.5 }),
          selectField('Weight', c.weight, [300, 400, 600, 700, 900].map(String), v => attrs.weight = Number(v))),
        selectField('Style', c.style, ['normal', 'italic'], v => attrs.style = v),
        numberField('Tracking', c.tracking, v => attrs.tracking = v, { step: 0.1 }),
        selectField('Case', c.case, ['normal', 'upper', 'lower', 'smallcaps', 'title'], v => attrs.case = v),
      );
    }
    const m = modal({
      title: kind === 'ps' ? 'Paragraph Style' : 'Character Style', content: body,
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Edit style', () => { style.name = name; style.basedOn = basedOn; style.attrs = attrs; }); m.close(); this.refreshAll(); this.app.renderer.invalidate(); this.app.requestDraw(); } }, 'Apply')],
    });
  }

  /* --------------------------------- links --------------------------------- */

  render_links() {
    const assets = Object.values(this.doc.data.assets);
    if (!assets.length) return el('div', { class: 'empty-state' }, 'No placed images yet.\nUse File ▸ Place or the image frame tool.');
    const list = el('div', { class: 'list' }, ...assets.map(a => {
      const uses = this.doc.allFrames().filter(({ frame }) => frame.assetId === a.id);
      const eff = uses.length ? Math.round(a.w / (uses[0].frame.w / 72)) : 0;
      return el('div', { class: 'list-item', onclick: () => { if (uses[0]) this.app.setSelection([uses[0].frame.id]); } },
        el('span', { class: 'name' }, a.name),
        el('span', { class: 'tag ' + (eff && eff < 150 ? 'warn' : 'ok') }, eff ? `${eff}ppi` : 'unused'));
    }));
    return el('div', {}, section('Links', [list,
      el('div', { class: 'opt-label' }, `${assets.length} asset(s) embedded in the document.`),
      el('button', { class: 'btn sm', onclick: () => this.app.placeImage() }, 'Place image…'),
    ]));
  }

  /* --------------------------------- story --------------------------------- */

  render_story() {
    const sel = this.app.selection[0];
    const f = sel ? this.doc.findFrame(sel)?.frame : null;
    if (!f || f.type !== 'text') return el('div', { class: 'empty-state' }, 'Select a text frame to edit its story.');
    const story = this.doc.story(f.storyId);
    const wrap = el('div', {});
    const blocks = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    story.blocks.forEach((b, i) => {
      const ta = el('textarea', { rows: 4 }, b.runs.map(r => r.text).join(''));
      ta.addEventListener('change', () => {
        this.doc.transaction('Edit story', () => { b.runs = [{ id: uid('run'), text: ta.value, charStyle: null, attrs: b.runs[0]?.attrs || {} }]; });
        this.app.renderer.invalidate(); this.app.requestDraw();
      });
      ta.addEventListener('keydown', e => e.stopPropagation());
      const p = this.doc.blockPara(b);
      blocks.append(el('div', {},
        el('div', { class: 'row' },
          el('span', { class: 'opt-label' }, `¶${i + 1}`),
          selectField('', b.paraStyle, this.doc.data.paraStyles.map(s => ({ value: s.id, label: s.name })),
            v => { this.doc.transaction('Style', () => b.paraStyle = v); this.app.renderer.invalidate(); this.app.requestDraw(); }),
        ),
        ta,
      ));
    });
    wrap.append(section('Story Editor', [
      blocks,
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn sm', onclick: () => { this.doc.transaction('Add paragraph', () => story.blocks.push(this.doc.makeBlock())); this.refreshAll(); this.app.renderer.invalidate(); this.app.requestDraw(); } }, '+ Paragraph'),
        el('button', { class: 'btn sm', onclick: () => this.app.insertLorem(f.id) }, 'Insert placeholder text'),
      ),
      el('div', { class: 'opt-label' }, `Thread: ${(story.frameChain || []).length} frame(s)`),
    ]));
    return wrap;
  }

  /* ------------------------------- preflight ------------------------------- */

  render_preflight() {
    const issues = this.app.preflight();
    const wrap = el('div', {});
    const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } });
    if (!issues.length) list.append(el('div', { class: 'diag ok' }, icon('check', 13), el('div', { class: 'msg' }, 'No issues found. Document is ready to export.')));
    for (const is of issues) {
      list.append(el('div', {
        class: 'diag ' + (is.level === 'error' ? 'err' : 'warn'),
        onclick: () => { if (is.frameId) { this.app.setSelection([is.frameId]); this.app.requestDraw(); } },
        style: { cursor: is.frameId ? 'default' : 'auto' },
      }, icon(is.level === 'error' ? 'warning' : 'info', 13),
        el('div', {}, el('div', { class: 'msg' }, is.message), is.hint ? el('div', { class: 'hint' }, is.hint) : null)));
    }
    wrap.append(section(`Preflight — ${issues.length} issue(s)`, [
      list,
      el('button', { class: 'btn sm', onclick: () => this.refreshAll() }, 'Re-check'),
    ]));
    return wrap;
  }
}

/* local HSL helpers to avoid a circular import in the harmony dialog */
function rgbToHslLocal(c) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  const l = (mx + mn) / 2;
  return { h, s: (d ? d / (1 - Math.abs(2 * l - 1)) : 0) * 100, l: l * 100 };
}
function hslToRgbLocal(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgb(f(0) * 255, f(8) * 255, f(4) * 255);
}
/** Accept "#abc", "abc", "#aabbcc", "aabbcc" (and 8-digit with alpha ignored). */
function parseHexLoose(input) {
  let h = String(input || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(h)) return null;
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  else if (h.length === 4) h = h.slice(0, 3).split('').map(c => c + c).join('');
  else if (h.length === 8) h = h.slice(0, 6);
  else if (h.length !== 6) return null;
  const n = parseInt(h, 16);
  return rgb((n >> 16) & 255, (n >> 8) & 255, n & 255);
}
