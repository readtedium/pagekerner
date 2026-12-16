/**
 * No-code "Design" view for the docked editor: type styles as cards.
 * Everything here edits the same style objects the Typst source is generated
 * from, so changes appear on the canvas instantly and show up in the Code tab.
 * Users never touch markup: pick a font, a size, a colour — every paragraph
 * that uses the style follows.
 */
import { el, clear, toast, modal, textField, segmented } from './widgets.js';
import { fontFamilies } from '../render/fonts.js';
import { cssColor, toRgb } from '../core/color.js';
import { uid } from '../core/events.js';
import { defaultChar } from '../doc/document.js';
import {
  FACE_KEYS, blocksUsing, followStyle, lockIn, overrideCount, resolvedStyle,
} from '../doc/styles.js';

const WEIGHTS = [[300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extra bold'], [900, 'Black']];
const weightName = w => (WEIGHTS.find(x => x[0] === Number(w)) || [0, String(w)])[1];
const CASES = [['normal', 'Normal'], ['upper', 'ALL CAPS'], ['lower', 'lowercase'], ['smallcaps', 'Small caps'], ['title', 'Title Case']];

export class DesignPane {
  constructor(app, root) {
    this.app = app;
    this.root = root;
    this.open = new Set();          // expanded card keys ("ps:<id>")
    this.busy = false;              // true while this pane is itself editing the doc
    this.lockTarget = null;         // style id chosen in the lock-in bar ('__new' = new style)
  }

  get doc() { return this.app.doc; }

  /** Re-render unless the change came from this pane (it repaints its own cards). */
  refresh() {
    if (this.busy) return;
    this.render();
  }

  render() {
    const keepScroll = this.root.scrollTop;
    clear(this.root);
    const d = this.doc.data;
    this.root.append(
      el('div', { class: 'ds-intro' },
        el('b', {}, 'Type styles. '),
        'Set a font, size and colour once — every paragraph using the style updates. Nothing here needs code.'),
      this.lockBar(),
      el('div', { class: 'ds-section' }, 'Paragraph styles'),
      ...d.paraStyles.map(st => this.card('ps', st)),
      el('button', { class: 'btn sm ds-new', onclick: () => this.newStyle('ps') }, '+ New paragraph style'),
      el('div', { class: 'ds-section' }, 'Character styles'),
      el('div', { class: 'ds-hint' }, 'For words inside a paragraph — emphasis, labels, links.'),
      ...d.charStyles.filter((_, i) => i > 0).map(st => this.card('cs', st)),
      el('button', { class: 'btn sm ds-new', onclick: () => this.newStyle('cs') }, '+ New character style'),
    );
    this.root.scrollTop = keepScroll;
  }

  /* ------------------------------ lock in ------------------------------ */

  /** The paragraph the user is working on, if a text frame is selected. */
  selectedBlock() {
    const fid = this.app.selection[0];
    const f = fid ? this.doc.findFrame(fid)?.frame : null;
    if (f?.type !== 'text') return null;
    const blocks = this.doc.story(f.storyId)?.blocks || [];
    return blocks[Math.min(this.app.editBlockIndex || 0, blocks.length - 1)] || null;
  }

  lockBar() {
    const bar = el('div', { class: 'ds-lock' });
    this.paintLockBar(bar);
    this.lockBarEl = bar;
    return bar;
  }

  paintLockBar(bar = this.lockBarEl) {
    if (!bar) return;
    clear(bar);
    const block = this.selectedBlock();
    if (!block) {
      bar.append(el('div', { class: 'ds-lock-title' }, 'Lock in a look'),
        el('div', { class: 'ds-hint' }, 'Select a text frame (or click into a paragraph) and you can save exactly how it looks as a style.'));
      return;
    }
    const cur = block.paraStyle;
    const target = this.lockTarget && (this.lockTarget === '__new' || this.doc.paraStyle(this.lockTarget)) ? this.lockTarget : cur;
    const sel = el('select', {},
      ...this.doc.data.paraStyles.map(s => el('option', { value: s.id, ...(s.id === target ? { selected: true } : {}) }, s.name + (s.id === cur ? ' (current)' : ''))),
      el('option', { value: '__new', ...(target === '__new' ? { selected: true } : {}) }, 'New style…'));
    sel.addEventListener('change', () => { this.lockTarget = sel.value; });
    const dom = this.doc.runChar(block, block.runs?.[0] || {});
    const others = target === '__new' ? 0 : blocksUsing(this.doc, target).filter(b => b !== block).length;
    const note = others ? el('div', { class: 'ds-hint ds-note' }, `Heads-up: ${others} other paragraph${others === 1 ? '' : 's'} using “${this.doc.paraStyle(target).name}” will change to match. Choose “New style…” to keep them as they are.`) : '';
    const text = (block.runs || []).map(r => r.text).join('').trim();
    const snippet = text.length > 44 ? text.slice(0, 44) + '…' : text;
    bar.append(
      el('div', { class: 'ds-lock-title' }, 'Lock in this paragraph’s look'),
      el('div', { class: 'ds-hint' }, el('i', {}, `“${snippet}”`), ` is ${dom.font} ${weightName(dom.weight).toLowerCase()} ${dom.size}pt. Save it into a style so it can be reused and changed in one place.`),
      el('div', { class: 'ds-lock-row' }, sel,
        el('button', { class: 'btn primary sm', onclick: () => this.doLockIn(sel.value) }, 'Lock in')),
      note);
    sel.addEventListener('change', () => this.paintLockBar(bar));
  }

  doLockIn(targetId) {
    const block = this.selectedBlock();
    if (!block) return;
    const run = (style, isNew) => {
      this.busy = true;
      try { this.doc.transaction(isNew ? 'New style from selection' : 'Lock in style', () => {
        if (isNew) this.doc.data.paraStyles.push(style);
        lockIn(this.doc, block, style);
      }); } finally { this.busy = false; }
      this.open.add('ps:' + style.id);
      this.lockTarget = null;
      this.afterEdit();
      this.render();
      toast(`Locked in “${style.name}” — ${blocksUsing(this.doc, style.id).length} paragraph(s) follow it`, 'ok');
    };
    if (targetId === '__new') {
      let name = `Style ${this.doc.data.paraStyles.length}`;
      const m = modal({
        title: 'New paragraph style', content: textField('Name', name, v => name = v),
        footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
          el('button', { class: 'btn primary', onclick: () => { m.close(); run({ id: uid('ps'), name: (name || '').trim() || 'Style', basedOn: null, nextStyle: null, attrs: {} }, true); } }, 'Create & lock in')],
      });
    } else run(this.doc.paraStyle(targetId), false);
  }

  /* -------------------------------- cards -------------------------------- */

  /** Effective look of a style for display. */
  look(kind, st) {
    if (kind === 'ps') return resolvedStyle(this.doc, st.id);
    return { ...defaultChar(), ...this.doc.resolveCharStyle(st.id) };
  }

  paintSample(node, kind, st) {
    const c = this.look(kind, st);
    const px = Math.max(12, Math.min(28, c.size * 1.2));
    Object.assign(node.style, {
      fontFamily: `"${c.font}", serif`, fontWeight: String(c.weight), fontStyle: c.style === 'italic' ? 'italic' : 'normal',
      fontSize: px + 'px', letterSpacing: (c.tracking || 0) + 'px', color: c.fill && c.fill.space !== 'none' ? cssColor(c.fill) : 'inherit',
      textTransform: c.case === 'upper' ? 'uppercase' : c.case === 'lower' ? 'lowercase' : c.case === 'title' ? 'capitalize' : 'none',
      fontVariant: c.case === 'smallcaps' ? 'small-caps' : 'normal',
    });
    node.textContent = st.name;
    // Text prints on paper: preview on a light swatch, or a dark one for pale type.
    const { r, g, b } = c.fill && c.fill.space !== 'none' ? toRgb(c.fill) : { r: 0, g: 0, b: 0 };
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    node.style.background = lum > 0.75 ? '#26292f' : '#f4f1ea';
  }

  metaText(kind, st) {
    const c = this.look(kind, st);
    return `${c.font} · ${weightName(c.weight)}${c.style === 'italic' ? ' italic' : ''} · ${c.size}pt`;
  }

  card(kind, st) {
    const key = `${kind}:${st.id}`;
    const isOpen = this.open.has(key);
    const card = el('div', { class: 'ds-card' + (isOpen ? ' open' : '') });
    const sample = el('div', { class: 'ds-sample' });
    const meta = el('div', { class: 'ds-meta' });
    const badges = el('div', { class: 'ds-badges' });
    const paint = () => {
      this.paintSample(sample, kind, st);
      meta.textContent = this.metaText(kind, st);
      clear(badges);
      if (kind === 'ps') {
        const n = blocksUsing(this.doc, st.id).length;
        const ov = overrideCount(this.doc, st.id);
        badges.append(el('span', { class: 'ds-badge' }, `${n} paragraph${n === 1 ? '' : 's'}`));
        if (ov) badges.append(el('span', { class: 'ds-badge warn', title: 'These paragraphs have their own formatting and will not follow this style' }, `${ov} overridden`));
      }
    };
    paint();
    card._paint = paint;
    const head = el('div', { class: 'ds-head', onclick: () => {
      if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
      this.render();
    } },
      el('div', { class: 'ds-head-main' }, sample, meta, badges),
      el('button', { class: 'btn sm', title: 'Apply this style to the selected text', onclick: (e) => { e.stopPropagation(); this.applyTo(kind, st); } }, 'Apply'));
    card.append(head);
    if (isOpen) card.append(this.controls(kind, st, paint));
    return card;
  }

  /** Read/write one type setting on a style, then repaint. */
  edit(kind, st, label, mutate, repaint) {
    this.busy = true;
    try { this.doc.transaction(label, () => mutate(st)); } finally { this.busy = false; }
    this.afterEdit();
    repaint?.();
  }

  afterEdit() {
    this.app.renderer.invalidate();
    this.app.requestDraw();
    this.app.panels?.refreshAll?.();
  }

  controls(kind, st, repaint) {
    const c = this.look(kind, st);
    const para = kind === 'ps' ? this.doc.resolveParaStyle(st.id) : null;
    const setChar = (k, v) => this.edit(kind, st, 'Edit style', s => {
      s.attrs ||= {};
      if (kind === 'ps') s.attrs.charAttrs = { ...(s.attrs.charAttrs || {}), [k]: v };
      else s.attrs[k] = v;
    }, repaint);
    const setPara = (k, v) => this.edit(kind, st, 'Edit style', s => { s.attrs ||= {}; s.attrs[k] = v; }, repaint);
    const body = el('div', { class: 'ds-body' });
    const row = (...kids) => el('div', { class: 'ds-row' }, ...kids);
    const labeled = (label, node) => el('label', { class: 'ds-field' }, el('span', {}, label), node);

    // Name
    body.append(labeled('Name', (() => {
      const i = el('input', { type: 'text', value: st.name });
      i.addEventListener('keydown', e => e.stopPropagation());
      i.addEventListener('change', () => { const v = i.value.trim(); if (v) this.edit(kind, st, 'Rename style', s => { s.name = v; }, () => this.render()); });
      return i;
    })()));

    // Font — each option set in its own typeface.
    const fontSel = el('select', { class: 'ds-font' }, ...fontFamilies().map(f =>
      el('option', { value: f, style: { fontFamily: `"${f}", serif` }, ...(f === c.font ? { selected: true } : {}) }, f)));
    fontSel.style.fontFamily = `"${c.font}", serif`;
    fontSel.addEventListener('change', () => { fontSel.style.fontFamily = `"${fontSel.value}", serif`; setChar('font', fontSel.value); });
    body.append(labeled('Typeface', fontSel));

    const weightSel = el('select', {}, ...WEIGHTS.map(([w, n]) => el('option', { value: w, ...(w === Number(c.weight) ? { selected: true } : {}) }, n)));
    weightSel.addEventListener('change', () => setChar('weight', Number(weightSel.value)));
    body.append(row(
      labeled('Size (pt)', numField(c.size, v => setChar('size', Math.max(1, v)), 0.5)),
      labeled('Weight', weightSel),
      labeled('Italic', toggle(c.style === 'italic', on => setChar('style', on ? 'italic' : 'normal'))),
    ));

    const caseSel = el('select', {}, ...CASES.map(([v, n]) => el('option', { value: v, ...(v === c.case ? { selected: true } : {}) }, n)));
    caseSel.addEventListener('change', () => setChar('case', caseSel.value));
    body.append(row(
      labeled('Colour', this.app.panels.colorButton(c.fill, col => { setChar('fill', col); this.render(); })),
      labeled('Tracking (pt)', numField(c.tracking || 0, v => setChar('tracking', v), 0.1)),
      labeled('Case', caseSel),
    ));

    if (kind === 'ps') {
      body.append(
        el('div', { class: 'ds-sub' }, 'Paragraph'),
        row(labeled('Align', segmented([
          { value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }, { value: 'justify', label: 'Justify' },
        ], para.align, v => setPara('align', v)))),
        row(
          labeled('Line spacing (em)', numField(para.leading, v => setPara('leading', v), 0.05)),
          labeled('First-line indent', numField(para.firstIndent, v => setPara('firstIndent', v), 1)),
        ),
        row(
          labeled('Space before', numField(para.spaceBefore || 0, v => setPara('spaceBefore', v), 1)),
          labeled('Space after', numField(para.spaceAfter || 0, v => setPara('spaceAfter', v), 1)),
          labeled('Hyphenate', toggle(para.hyphenate !== false, on => setPara('hyphenate', on))),
        ),
      );
      const ov = overrideCount(this.doc, st.id);
      if (ov) {
        body.append(el('div', { class: 'ds-warn' },
          el('span', {}, `${ov} paragraph${ov === 1 ? ' has' : 's have'} their own formatting, so style changes don’t reach ${ov === 1 ? 'it' : 'them'}.`),
          el('button', { class: 'btn sm', onclick: () => {
            this.busy = true;
            try { this.doc.transaction('Make paragraphs follow style', () => followStyle(this.doc, st.id)); } finally { this.busy = false; }
            this.afterEdit(); this.render();
          } }, 'Make them follow')));
      }
      const others = this.doc.data.paraStyles.filter(s => s.id !== st.id);
      const based = el('select', {}, el('option', { value: '' }, '— none —'),
        ...others.map(s => el('option', { value: s.id, ...(s.id === st.basedOn ? { selected: true } : {}) }, s.name)));
      based.addEventListener('change', () => this.edit(kind, st, 'Style parent', s => { s.basedOn = based.value || null; }, () => this.render()));
      body.append(labeled('Inherits from', based));
    }

    body.append(el('div', { class: 'ds-actions' },
      el('button', { class: 'btn sm', onclick: () => this.duplicate(kind, st) }, 'Duplicate'),
      el('button', { class: 'btn sm danger', onclick: () => this.remove(kind, st) }, 'Delete')));
    return body;
  }

  /* ------------------------------ operations ------------------------------ */

  applyTo(kind, st) {
    const frames = this.app.selection.map(id => this.doc.findFrame(id)?.frame).filter(f => f?.type === 'text');
    if (!frames.length) { toast('Select a text frame first, then Apply', 'warn'); return; }
    this.busy = true;
    try {
      this.doc.transaction('Apply style', () => {
        for (const f of frames) for (const b of this.doc.story(f.storyId)?.blocks || []) {
          if (kind === 'ps') {
            b.paraStyle = st.id; b.paraOverrides = {};
            for (const r of b.runs || []) if (r.attrs) for (const k of FACE_KEYS) delete r.attrs[k];
          } else for (const r of b.runs || []) r.charStyle = st.id;
        }
      });
    } finally { this.busy = false; }
    this.afterEdit(); this.render(); this.paintLockBar();
  }

  newStyle(kind) {
    const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
    const st = kind === 'ps'
      ? { id: uid('ps'), name: `Style ${arr.length}`, basedOn: this.doc.data.paraStyles[0]?.id || null, nextStyle: null, attrs: {} }
      : { id: uid('cs'), name: `Style ${arr.length}`, basedOn: null, attrs: { size: 10 } };
    this.busy = true;
    try { this.doc.transaction('New style', () => arr.push(st)); } finally { this.busy = false; }
    this.open.add(`${kind}:${st.id}`);
    this.afterEdit(); this.render();
  }

  duplicate(kind, st) {
    const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
    const copy = { ...structuredClone(st), id: uid(kind), name: st.name + ' copy' };
    this.busy = true;
    try { this.doc.transaction('Duplicate style', () => arr.splice(arr.indexOf(st) + 1, 0, copy)); } finally { this.busy = false; }
    this.open.add(`${kind}:${copy.id}`);
    this.afterEdit(); this.render();
  }

  remove(kind, st) {
    const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
    if (kind === 'ps' && arr.length <= 1) { toast('A document needs at least one paragraph style', 'warn'); return; }
    const used = kind === 'ps' ? blocksUsing(this.doc, st.id).length : 0;
    const go = () => {
      this.busy = true;
      try {
        this.doc.transaction('Delete style', () => {
          const i = arr.indexOf(st);
          arr.splice(i, 1);
          if (kind === 'ps') { const to = arr[Math.max(0, i - 1)].id; for (const b of blocksUsing(this.doc, st.id)) b.paraStyle = to; }
          else for (const s of Object.values(this.doc.data.stories)) for (const b of s.blocks) for (const r of b.runs || []) if (r.charStyle === st.id) r.charStyle = null;
        });
      } finally { this.busy = false; }
      this.open.delete(`${kind}:${st.id}`);
      this.afterEdit(); this.render();
    };
    if (!used) { go(); return; }
    const m = modal({
      title: 'Delete style', content: el('div', {}, `“${st.name}” is used by ${used} paragraph${used === 1 ? '' : 's'}. They will switch to the previous style in the list.`),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => { m.close(); go(); } }, 'Delete')],
    });
  }
}

/* ------------------------------- tiny widgets ------------------------------- */

function numField(value, onChange, step) {
  const i = el('input', { type: 'number', value: String(Math.round(value * 1000) / 1000), step: String(step) });
  i.addEventListener('change', () => { const v = parseFloat(i.value); if (!Number.isNaN(v)) onChange(v); });
  i.addEventListener('keydown', e => { if (e.key === 'Enter') i.blur(); e.stopPropagation(); });
  return i;
}

function toggle(on, onChange) {
  const b = el('button', { class: 'ds-toggle' + (on ? ' on' : ''), type: 'button' }, on ? 'On' : 'Off');
  b.addEventListener('click', () => { on = !on; b.classList.toggle('on', on); b.textContent = on ? 'On' : 'Off'; onChange(on); });
  return b;
}
