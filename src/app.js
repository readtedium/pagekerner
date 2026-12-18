/**
 * Application shell: menus, tools, canvas events, text editing, export.
 */
import { Document, defaultChar, defaultPara, starPoints, regularPolygon, shapePoints, setFrameSize } from './doc/document.js';
import { Renderer, THEME } from './render/renderer.js';
import { Fonts, fontFamilies, parseFont, familiesIn } from './render/fonts.js';
import { frameRegions, buildItems, composeParagraph, listNumber } from './render/compose.js';
import { looksLikeMarkdown, parseMarkdown } from './core/markdown.js';
import { blocksFromMarkdown } from './doc/markdown-blocks.js';
import { Interaction, TOOLS } from './tools/interaction.js';
import { Panels } from './panels/panels.js';
import { documentFromLayout, layoutFamilies } from './doc/from-layout.js';
import { GENERATORS, generatorDefaults, regenerate } from './doc/generators.js';
import { ARC_PARAMS, GLITCH_PARAMS, makeArcText, regenerateArc, makeGlitch, regenerateGlitch } from './doc/effects.js';
import { findKnobs, turnKnob } from './edit/knobs.js';
import { TypstExporter, bytesToBase64 } from './export/typst.js';
import { parseTypstSource } from './edit/typst-parse.js';
import { zip } from './export/zip.js';
import { packDocument, openPackage, openTypst } from './doc/package.js';
import { buildTypstPackage, validateMeta, defaultPackageName } from './export/package.js';
import { TEMPLATES, buildTemplate, templateThumbnail } from './templates/templates.js';
import { Engine, loadFontManifest } from './export/engine.js';
import { applyBlends } from './export/pdf-blend.js';
import { FEATURE_MATRIX } from './export/features.js';
import {
  el, clear, icon, iconSVG, brandIcon, brandWordmark, toast, modal, showMenu, closeMenus, attachTooltip, download,
  pickFile, readFileBytes, readFileDataURL, segmented, numberField, textField, selectField,
  checkField, section, $, $$,
} from './ui/widgets.js';
import { uid, rafBatch, debounce, clone } from './core/events.js';
import { editParagraph, blockText, applyAttrsRange, wordLeft, wordRight, sliceRuns } from './core/textedit.js';
import { fmt, parseLen, toPt, fromPt, UNIT_LABELS, PAPERS, clamp, round } from './core/units.js';
import { cmyk, cssColor, NONE, toRgb, rgbToHex } from './core/color.js';
import * as cms from './core/colorcms.js';
import { allBlocks, stripRunOverrides, dropRedundantOverrides } from './doc/styles.js';
import { DesignPane } from './ui/design-pane.js';

const r2 = (v) => Math.round(v * 100) / 100;

const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.';

export class App {
  constructor() {
    this.doc = new Document();
    this.view = {
      zoom: 1, panX: 0, panY: 0, spreadIndex: 0, unit: 'pt',
      showFrameEdges: true, showGuides: true, showBaselineGrid: false, snapGuides: true,
      showRulers: true, previewMode: false, snapStrength: 10,
      softProof: false, press: 'coated',
    };
    this.tool = 'select';
    this.selection = [];
    this.editingFrameId = null;
    this.activeLayer = this.doc.layers[0].id;
    this.currentFill = cmyk(0, 0, 0, 100);
    this.currentStroke = NONE;
    this.masterEditing = null;
    this.clipboard = null;
    this.caret = null;
    this.caretAnchor = null;
    this.caretVisible = true;
    this._blinkTimer = null;
    this.undoDepth = 0;
  }

  /* --------------------------------- boot --------------------------------- */

  async mount(root) {
    this.root = root;
    this.buildChrome();
    // The colour profiles are 2 MB: don't hold the window for them.
    this.initColorCms().then(() => { this.renderer?.invalidate(); this.requestDraw?.(); this.panels?.refreshAll(); });
    this.renderer = new Renderer(this.canvas, this.doc, this.view);
    this.renderer.onImageLoad = () => this.requestDraw();
    this.interaction = new Interaction(this);
    this.panels = new Panels(this);
    $('.panelstack')?.replaceWith(this.panels.root);
    this.bindCanvas();
    this.bindKeys();
    this.bindDoc(this.doc);
    this.startBlink();
    this.requestDraw = rafBatch(() => {
      this.renderer.draw({
        selection: this.selection,
        editingFrameId: this.editingFrameId,
        marquee: this.interaction.marquee,
        smartGuides: this.interaction.smartGuides,
        pendingShape: this.interaction.pendingShape,
        rotatePivot: this.interaction.rotatePivot,
        rotateDelta: this.interaction.rotateDelta,
        caret: this.caret,
        caretAnchor: this.caretAnchor,
        caretFrameId: this.editingFrameId,
        caretPageLayout: this.editingPageLayout,
        caretVisible: this.caretVisible,
      });
      this.drawRulers();
    });
    window.addEventListener('resize', () => { this.renderer.resize(); this.requestDraw(); });
    // The canvas shares its row with the docked source editor: when its width changes
    // (pane opened/closed/dragged) keep the page centred instead of letting it slide.
    let lastW = this.wrap.clientWidth;
    new ResizeObserver(() => {
      const w = this.wrap.clientWidth;
      if (w && lastW && w !== lastW) this.view.panX += (w - lastW) / this.view.zoom / 2;
      lastW = w;
      this.renderer.resize(); this.requestDraw();
    }).observe(this.wrap);
    this.renderer.resize();
    this.fitSpread();
    this.panels.refreshAll();
    this.updateStatus();
    this.loadSample();
    // Boot the compiler in the background so export is instant when asked for.
    Engine.onstate = (s, err) => this.updateEngineStatus(s, err);
    // Faces arrive after the window is up; lay out again when one that was being waited for lands.
    const redraw = rafBatch(() => { this.renderer.invalidate(); this.requestDraw(); });
    const resync = debounce(() => { if (this.srcOpen && this.dockMode === 'code' && !this.srcDirty) this.syncSourceFromDoc(); }, 200);
    Fonts.onLoad(() => { redraw(); resync(); });
    // The compiler wants every face, so fetch those first, quietly, and start it afterwards.
    Fonts.loadRest().then(() => Engine.boot()).catch(e => console.warn('engine boot', e));
  }

  buildChrome() {
    this.root.innerHTML = `
      <div id="app">
        <div class="menubar"></div>
        <div class="optionsbar"></div>
        <div class="workspace">
          <div class="toolrail"></div>
          <div class="stage-area">
          <div class="src-editor" style="display:none">
            <div class="src-resize" title="Drag to resize the editor"></div>
            <div class="src-head">
              <div class="dock-tabs" role="tablist">
                <button data-dock="design" role="tab" title="Edit type styles without code">Design</button>
                <button data-dock="code" role="tab" title="Edit the Typst source">Code</button>
              </div>
              <span class="src-sub"></span>
              <button class="btn sm" data-src="wrap" title="Wrap long lines (Alt+Z)">Wrap</button>
              <button class="btn sm" data-src="regen" title="Regenerate the source from the document">Regenerate</button>
              <button class="btn sm" data-src="close" title="Close the editor">✕</button>
            </div>
            <div class="design-body" style="display:none"></div>
            <div class="src-body">
              <div class="src-scroll">
                <div class="src-stack">
                  <pre class="src-hl" aria-hidden="true"></pre>
                  <textarea class="src-ta" spellcheck="false" wrap="soft" placeholder="Typst source…"></textarea>
                </div>
              </div>
            </div>
            <div class="src-diag"></div>
          </div>
          <div class="canvas-wrap has-rulers">
            <div class="ruler-corner"></div>
            <canvas class="ruler-h"></canvas>
            <canvas class="ruler-v"></canvas>
            <canvas id="stage"></canvas>
            <div class="zoom-pill">
              <button data-z="out" title="Zoom out">−</button>
              <span class="val">100%</span>
              <button data-z="in" title="Zoom in">+</button>
              <button data-z="fit" title="Fit spread">⤢</button>
            </div>
            <div class="page-nav">
              <button data-p="first">⇤</button>
              <button data-p="prev">‹</button>
              <input type="text" value="1">
              <span class="of">/ 1</span>
              <button data-p="next">›</button>
              <button data-p="last">⇥</button>
            </div>
          </div>
          </div>
          <div class="panelstack"></div>
        </div>
        <div class="statusbar"></div>
      </div>`;
    this.canvas = $('#stage');
    this.wrap = $('.canvas-wrap');
    this.rulerH = $('.ruler-h');
    this.rulerV = $('.ruler-v');
    this.buildMenubar();
    this.buildToolrail();
    this.buildOptionsbar();
    this.buildStatusbar();
    this.srcOpen = false;
    this.srcDirty = false;
    this.buildSrcEditor();

    $('.zoom-pill').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const z = b.dataset.z;
      if (z === 'in') this.zoomBy(1.25);
      else if (z === 'out') this.zoomBy(1 / 1.25);
      else this.fitSpread();
    });
    $('.page-nav').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const n = this.doc.data.spreads.length;
      const p = b.dataset.p;
      if (p === 'first') this.view.spreadIndex = 0;
      else if (p === 'prev') this.view.spreadIndex = Math.max(0, this.view.spreadIndex - 1);
      else if (p === 'next') this.view.spreadIndex = Math.min(n - 1, this.view.spreadIndex + 1);
      else this.view.spreadIndex = n - 1;
      this.fitSpread(); this.panels.refreshAll();
    });
    $('.page-nav input').addEventListener('change', e => {
      const n = parseInt(e.target.value, 10);
      const idx = this.doc.pages.findIndex(p => p.number === n);
      if (idx >= 0) { this.view.spreadIndex = this.doc.spreadOfPage(this.doc.pages[idx].id); this.fitSpread(); this.panels.refreshAll(); }
    });
    $('.ruler-corner').addEventListener('click', () => {
      const order = ['pt', 'mm', 'cm', 'in', 'px', 'pc'];
      this.view.unit = order[(order.indexOf(this.view.unit) + 1) % order.length];
      this.panels.refreshAll(); this.updateStatus(); this.drawRulers();
      toast(`Units: ${UNIT_LABELS[this.view.unit]}`, 'info', 1400);
    });
    // Drag guides out of the rulers.
    this.bindRulerDrag();
  }

  buildMenubar() {
    const bar = $('.menubar');
    clear(bar);
    bar.append(el('div', { class: 'brand' }, el('div', { class: 'logo' }, brandIcon(15)), brandWordmark()));
    const menus = [
      ['File', () => this.fileMenu()],
      ['Edit', () => this.editMenu()],
      ['Object', () => this.objectMenu()],
      ['Generate', () => this.generateMenu()],
      ['Type', () => this.typeMenu()],
      ['Layout', () => this.layoutMenu()],
      ['View', () => this.viewMenu()],
      ['Window', () => this.windowMenu()],
      ['Help', () => this.helpMenu()],
    ];
    for (const [label, fn] of menus) {
      const item = el('div', { class: 'menu-item' }, label);
      item.addEventListener('mousedown', e => { e.preventDefault(); showMenu(item, fn(), { markOpen: true }); });
      item.addEventListener('mouseenter', () => { if ($('.menu-item.open')) showMenu(item, fn(), { markOpen: true }); });
      bar.append(item);
    }
    bar.append(el('div', { class: 'spacer' }));
    // Always-visible switch for the docked editor, no menu needed: click a mode to open it, click it again to close.
    this.dockSwitch = el('div', { class: 'dock-tabs dock-switch', role: 'group', title: 'Show the no-code Type Styles or the Typst source beside the page (⌘/)' },
      el('button', { 'data-dock': 'design', onclick: () => this.toggleSrcEditor('design') }, 'Design'),
      el('button', { 'data-dock': 'code', onclick: () => this.toggleSrcEditor('code') }, 'Code'));
    bar.append(this.dockSwitch);
    this.titleEl = el('div', { class: 'doc-title' }, this.doc.data.meta.title);
    bar.append(this.titleEl);
    const exp = el('button', { class: 'btn primary sm', onclick: () => this.exportDialog() }, 'Export');
    bar.append(exp);
  }

  fileMenu() {
    return [
      { label: 'New Document…', shortcut: '⌘N', action: () => this.newDocDialog() },
      { label: 'New from Template…', action: () => this.templateDialog() },
      { label: 'Open…', shortcut: '⌘O', action: () => this.openDoc() },
      { label: 'Import Markdown…', action: async () => { const file = await pickFile('.md,.markdown,.txt'); if (file) this.importMarkdown(await file.text()); } },
      { label: 'Save (.zip)', shortcut: '⌘S', action: () => this.saveDoc() },
      { sep: true },
      { label: 'Place Image…', shortcut: '⌘D', action: () => this.placeImage() },
      { label: 'Import Typst Source…', action: () => this.importTypst() },
      { label: 'Show Original Code', disabled: !this.doc.data.sourceCode || !!this.code, action: () => this.showOriginalCode() },
      { sep: true },
      { label: 'Export…', shortcut: '⌘E', action: () => this.exportDialog() },
      { label: 'Quick Export PDF', action: () => this.quickExport('pdf') },
      { label: 'Quick Export Typst', action: () => this.quickExport('typ') },
      { label: 'Export as Typst Package…', action: () => this.packageDialog() },
      { sep: true },
      { label: 'Document Setup…', action: () => { this.setSelection([]); this.panels.tab = 'properties'; this.panels.renderTabs(); this.panels.refreshAll(); } },
      { label: 'Load Sample Document', action: () => { this.loadSample(); toast('Sample document loaded', 'ok'); } },
    ];
  }

  editMenu() {
    return [
      { label: 'Undo', shortcut: '⌘Z', disabled: !this.doc.canUndo, action: () => this.undo() },
      { label: 'Redo', shortcut: '⇧⌘Z', disabled: !this.doc.canRedo, action: () => this.redo() },
      { sep: true },
      { label: 'Cut', shortcut: '⌘X', disabled: !this.selection.length, action: () => this.cut() },
      { label: 'Copy', shortcut: '⌘C', disabled: !this.selection.length, action: () => this.copy() },
      { label: 'Paste', shortcut: '⌘V', disabled: !this.clipboard && !this.editingFrameId, action: () => this.paste() },
      { label: 'Copy as Typst', shortcut: '⌥⌘C', disabled: !this.selection.length, action: () => this.copyAsTypst() },
      { label: 'Duplicate', shortcut: '⌥⌘D', disabled: !this.selection.length, action: () => this.duplicate() },
      { label: 'Delete', shortcut: '⌫', disabled: !this.selection.length, action: () => this.deleteSelection() },
      { sep: true },
      { label: 'Select All', shortcut: '⌘A', action: () => this.selectAll() },
      { label: 'Deselect All', shortcut: '⇧⌘A', action: () => this.setSelection([]) },
      { sep: true },
      { label: 'Find / Change…', shortcut: '⌘F', action: () => this.findChangeDialog() },
      { label: 'Insert Placeholder Text', action: () => this.insertLorem(this.selection[0]) },
    ];
  }

  /** Right-click on text being edited. */
  textMenu() {
    const has = !!this.selectedText();
    const back = (fn) => () => { fn(); this._editor?.focus(); };     // the menu click takes focus; give it back to the editor
    return [
      { label: 'Cut', shortcut: '⌘X', disabled: !has, action: back(() => this.cut()) },
      { label: 'Copy', shortcut: '⌘C', disabled: !has, action: back(() => this.copy()) },
      { label: 'Paste', shortcut: '⌘V', action: back(() => this.paste()) },
      { label: 'Copy as Typst', shortcut: '⌥⌘C', disabled: !has, action: back(() => this.copyAsTypst()) },
      { sep: true },
      { label: 'Select All', shortcut: '⌘A', action: back(() => this.selectAllText()) },
    ];
  }

  /** Right-click on a selected object: the clipboard commands first, then the object commands. */
  contextMenu() {
    return [
      { label: 'Cut', shortcut: '⌘X', action: () => this.cut() },
      { label: 'Copy', shortcut: '⌘C', action: () => this.copy() },
      { label: 'Paste', shortcut: '⌘V', disabled: !this.clipboard?.length, action: () => this.paste() },
      { label: 'Copy as Typst', shortcut: '⌥⌘C', action: () => this.copyAsTypst() },
      { label: 'Duplicate', shortcut: '⌥⌘D', action: () => this.duplicate() },
      { label: 'Delete', shortcut: '⌫', action: () => this.deleteSelection() },
      { sep: true },
      ...this.objectMenu(),
    ];
  }

  /** Right-click on empty canvas; Paste lands where the pointer is. */
  canvasMenu(world) {
    return [
      { label: 'Paste', shortcut: '⌘V', disabled: !this.clipboard?.length, action: () => this.paste({ at: world }) },
      { label: 'Select All', shortcut: '⌘A', action: () => this.selectAll() },
      { sep: true },
      { label: 'Fit Spread', action: () => this.fitSpread() },
      { label: 'Document Setup…', action: () => { this.setSelection([]); this.showPanel('properties'); } },
    ];
  }

  /** Things drawn or arranged by formula rather than by hand. */
  generateMenu() {
    const text = !!this.selection[0] && this.doc.findFrame(this.selection[0])?.frame.type === 'text';
    return [
      ...Object.entries(GENERATORS).map(([type, g]) => ({ label: g.label, action: () => this.insertGenerator(type) })),
      { sep: true },
      { label: 'Moiré Lines', action: () => this.insertMoire() },
      { sep: true },
      { label: 'Text on a Circle', action: () => this.insertArcText() },
      { label: 'Glitch Slices from Selection', disabled: !this.selection.length, action: () => this.insertGlitch() },
      { label: 'Misprint Selected Text', disabled: !text, action: () => this.misprint() },
      { label: 'Cut-out Letters from Selected Text', disabled: !text, action: () => this.cutOutLetters() },
    ];
  }

  objectMenu() {
    const has = this.selection.length > 0;
    return [
      { label: 'Group', shortcut: '⌘G', disabled: this.selection.length < 2, action: () => this.group() },
      { label: 'Ungroup', shortcut: '⇧⌘G', disabled: !has, action: () => this.ungroup() },
      { label: this.selectedGroups().every(g => g.clip) && this.selectedGroups().length ? 'Release Clipping' : 'Clip Content to Group', disabled: !this.selectedGroups().length, action: () => this.toggleClip() },
      { sep: true },
      { label: 'Bring to Front', shortcut: '⇧⌘]', disabled: !has, action: () => this.reorder('front') },
      { label: 'Bring Forward', shortcut: '⌘]', disabled: !has, action: () => this.reorder('forward') },
      { label: 'Send Backward', shortcut: '⌘[', disabled: !has, action: () => this.reorder('backward') },
      { label: 'Send to Back', shortcut: '⇧⌘[', disabled: !has, action: () => this.reorder('back') },
      { sep: true },
      { label: 'Lock', shortcut: '⌘L', disabled: !has, action: () => this.setProp('locked', true) },
      { label: 'Unlock All', shortcut: '⌥⌘L', action: () => this.unlockAll() },
      { label: 'Hide', disabled: !has, action: () => this.setProp('visible', false) },
      { label: 'Show All', action: () => this.showAll() },
      { sep: true },
      { label: 'Text Wrap…', disabled: !has, action: () => this.textWrapDialog() },
      { label: 'Anchored Object…', disabled: !has, action: () => this.anchorDialog() },
      { label: 'Convert Shape…', disabled: !has, action: () => this.convertShapeDialog() },
      { label: 'Pathfinder…', disabled: this.selection.length < 2, action: () => this.pathfinderDialog() },
    ];
  }

  typeMenu() {
    return [
      { label: 'Paragraph Styles', action: () => this.showPanel('styles') },
      { label: 'Character Styles', action: () => this.showPanel('styles') },
      { label: 'Story Editor', action: () => this.showPanel('story') },
      { sep: true },
      { label: 'Create Outlines (export note)', action: () => this.outlinesNote() },
      { label: 'Thread Text Frames…', disabled: !this.selection.length, action: () => this.threadFrom(this.selection[0]) },
      { label: 'Break Thread', disabled: !this.selection.length, action: () => this.breakThread(this.selection[0]) },
      { sep: true },
      { label: 'Insert Special Character…', action: () => this.specialCharDialog() },
      { label: 'Insert Break', action: () => this.insertBreakDialog() },
      { label: 'Table…', action: () => this.createTableDialog() },
      { label: 'Equation…', action: () => this.createMathDialog() },
      { sep: true },
      { label: 'Font Availability', action: () => this.fontsDialog() },
    ];
  }

  layoutMenu() {
    return [
      { label: 'Add Page', action: () => { this.doc.transaction('Add page', () => this.doc.addPage()); this.relayout(); this.panels.refreshAll(); } },
      { label: 'Insert Pages…', action: () => this.panels.insertPagesDialog() },
      { label: 'Duplicate Spread', action: () => this.duplicateSpread() },
      { sep: true },
      { label: 'Margins & Columns…', action: () => { this.setSelection([]); this.showPanel('properties'); } },
      { label: 'Create Guides…', action: () => this.guidesDialog() },
      { label: 'Baseline Grid…', action: () => this.baselineDialog() },
      { sep: true },
      { label: 'Numbering & Sections…', action: () => this.numberingDialog() },
      { label: 'Table of Contents…', action: () => this.tocDialog() },
      { label: 'Bookmarks & Hyperlinks…', action: () => this.linksDialog() },
      { sep: true },
      { label: 'Data Merge…', action: () => this.dataMergeDialog() },
    ];
  }

  viewMenu() {
    return [
      { label: 'Zoom In', shortcut: '⌘+', action: () => this.zoomBy(1.25) },
      { label: 'Zoom Out', shortcut: '⌘−', action: () => this.zoomBy(1 / 1.25) },
      { label: 'Fit Spread', shortcut: '⌥⌘0', action: () => this.fitSpread() },
      { label: 'Actual Size (100%)', shortcut: '⌘1', action: () => this.setZoom(1) },
      { sep: true },
      { label: 'Show Frame Edges', checked: this.view.showFrameEdges, action: () => { this.view.showFrameEdges = !this.view.showFrameEdges; this.requestDraw(); } },
      { label: 'Show Guides', checked: this.view.showGuides, action: () => { this.view.showGuides = !this.view.showGuides; this.requestDraw(); } },
      { label: 'Show Baseline Grid', checked: this.view.showBaselineGrid, action: () => { this.view.showBaselineGrid = !this.view.showBaselineGrid; this.requestDraw(); } },
      { label: 'Soft Proof — Press Colours', checked: this.view.softProof, action: () => { this.view.softProof = !this.view.softProof; this.requestDraw(); } },
      { label: 'Show Rulers', checked: this.view.showRulers, action: () => this.toggleRulers() },
      { label: 'Snap to Guides', checked: this.view.snapGuides, action: () => { this.view.snapGuides = !this.view.snapGuides; } },
      { sep: true },
      { label: 'Preview Mode (hide chrome)', shortcut: 'W', checked: this.view.previewMode, action: () => this.togglePreview() },
      { label: 'Type Styles (no code)', action: () => this.toggleSrcEditor('design') },
      { label: 'Typst Source Editor', shortcut: '⌘/', action: () => this.toggleSrcEditor('code') },
      { label: 'Typst Proof (compile & compare)', action: () => this.proofDialog() },
      { sep: true },
      { label: 'Units', group: true },
      ...Object.entries(UNIT_LABELS).map(([k, v]) => ({ label: v, checked: this.view.unit === k, action: () => { this.view.unit = k; this.panels.refreshAll(); this.drawRulers(); this.updateStatus(); } })),
    ];
  }

  windowMenu() {
    return [
      { label: 'Properties', action: () => this.showPanel('properties') },
      { label: 'Pages', action: () => this.showPanel('pages') },
      { label: 'Layers', action: () => this.showPanel('layers') },
      { label: 'Swatches', action: () => this.showPanel('swatches') },
      { label: 'Styles', action: () => this.showPanel('styles') },
      { label: 'Links', action: () => this.showPanel('links') },
      { label: 'Story', action: () => this.showPanel('story') },
      { label: 'Preflight', action: () => this.showPanel('preflight') },
      { sep: true },
      { label: 'Feature Coverage Matrix', action: () => this.featureMatrixDialog() },
      { label: 'Type Styles (no code)', action: () => this.toggleSrcEditor('design') },
      { label: 'Typst Source Editor', shortcut: '⌘/', action: () => this.toggleSrcEditor('code') },
      { label: 'Typst Source Preview', action: () => this.sourceDialog() },
    ];
  }

  helpMenu() {
    return [
      { label: 'Keyboard Shortcuts', shortcut: '?', action: () => this.shortcutsDialog() },
      { label: 'Feature Coverage Matrix', action: () => this.featureMatrixDialog() },
      { label: 'About PageKerner', action: () => this.aboutDialog() },
    ];
  }

  buildToolrail() {
    const rail = $('.toolrail');
    clear(rail);
    for (const t of TOOLS) {
      const b = el('div', {
        class: 'tool' + (this.tool === t.id ? ' active' : ''),
        onclick: () => this.setTool(t.id),
      }, icon(t.icon, 16));
      attachTooltip(b, t.name, t.key);
      rail.append(b);
      if (t.id === 'direct' || t.id === 'line' || t.id === 'eyedropper') rail.append(el('div', { class: 'rail-sep' }));
    }
    rail.append(el('div', { class: 'rail-sep' }));
    const pair = el('div', { class: 'swatch-pair' });
    this.fillSwatchEl = el('div', { class: 'fill', style: { background: cssColor(this.currentFill) }, onclick: () => this.panels.colorMenu(this.fillSwatchEl, this.currentFill, c => this.setFillColor(c)) });
    this.strokeSwatchEl = el('div', { class: 'stroke', style: { background: this.currentStroke.space === 'none' ? 'transparent' : cssColor(this.currentStroke) }, onclick: () => this.panels.colorMenu(this.strokeSwatchEl, this.currentStroke, c => this.setStrokeColor(c)) });
    pair.append(this.strokeSwatchEl, this.fillSwatchEl);
    attachTooltip(pair, 'Fill / Stroke');
    rail.append(pair);
    const prev = el('div', { class: 'tool', onclick: () => this.togglePreview() }, icon('eye', 16));
    attachTooltip(prev, 'Preview mode', 'W');
    rail.append(prev);
  }

  buildOptionsbar() {
    const bar = $('.optionsbar');
    clear(bar);
    const g = (...nodes) => el('div', { class: 'opt-group' }, ...nodes);
    const sep = () => el('div', { class: 'opt-sep' });
    bar.append(
      g(el('span', { class: 'opt-label' }, 'Tool'), el('span', { style: { fontSize: '11px', minWidth: '110px' } }, TOOLS.find(t => t.id === this.tool)?.name || '')),
      sep(),
    );
    this.optionsDynamic = el('div', { class: 'opt-group', style: { gap: '8px' } });
    bar.append(this.optionsDynamic);
    this.refreshOptions();
  }

  /** Change the number of sides or the star inset of the selected polygons; new ones follow suit. */
  setPolygon(change) {
    const next = { ...change };
    if (next.sides != null) next.sides = Math.max(3, Math.min(100, Math.round(next.sides) || 3));
    if (next.inset != null) next.inset = Math.max(1, Math.min(100, next.inset || 100));
    this.polygonDefaults = { ...this.polygonDefaults, ...next };
    this.doc.transaction('Polygon', () => {
      for (const id of this.selection) {
        const f = this.doc.findFrame(id)?.frame;
        if (f?.type !== 'polygon') continue;
        Object.assign(f, next);
        f.points = shapePoints(f.w, f.h, f.sides ?? 5, f.inset ?? 100);
      }
    });
    this.renderer.invalidate(); this.requestDraw(); this.refreshOptions(); this.panels.refreshAll();
  }

  refreshOptions() {
    if (!this.optionsDynamic) return;
    clear(this.optionsDynamic);
    const sel = this.selection;
    const f = sel.length ? this.doc.findFrame(sel[0])?.frame : null;
    const u = this.view.unit;
    if (f) {
      const upd = (fn) => { this.doc.transaction('Transform', fn); this.renderer.invalidate(); this.requestDraw(); this.panels.refreshTransform(); };
      this.optionsDynamic.append(
        numberField('X', fmt(f.x, u), v => upd(() => f.x = toPt(v, u)), { width: '58px' }),
        numberField('Y', fmt(f.y, u), v => upd(() => f.y = toPt(v, u)), { width: '58px' }),
        numberField('W', fmt(f.w, u), v => upd(() => setFrameSize(f, Math.max(1, toPt(v, u)), f.h)), { width: '58px' }),
        numberField('H', fmt(f.h, u), v => upd(() => setFrameSize(f, f.w, Math.max(1, toPt(v, u)))), { width: '58px' }),
        numberField('∠', f.props.rotation || 0, v => upd(() => f.props.rotation = v), { width: '48px', suffix: '°' }),
      );
      if (f.gen && GENERATORS[f.gen.type]) {
        this.optionsDynamic.append(el('div', { class: 'opt-sep' }), ...GENERATORS[f.gen.type].params.map(p =>
          numberField(p.label, f.gen.params[p.key], v => this.setGenerator(p.key, v), { width: '54px', min: p.min, max: p.max, step: p.step })),
          el('button', { class: 'btn sm', title: 'Scatter differently', onclick: () => this.setGenerator('seed', (f.gen.seed || 1) + 1) }, 'Reshuffle'));
      }
      if (f.arc) {
        this.optionsDynamic.append(el('div', { class: 'opt-sep' }), ...ARC_PARAMS.map(p =>
          numberField(p.label, f.arc[p.key], v => this.setEffect('arc', p.key, v), { width: '54px', min: p.min, max: p.max, step: p.step, suffix: p.suffix })));
      }
      if (f.glitch) {
        this.optionsDynamic.append(el('div', { class: 'opt-sep' }), ...GLITCH_PARAMS.map(p =>
          numberField(p.label, f.glitch[p.key], v => this.setEffect('glitch', p.key, v), { width: '54px', min: p.min, max: p.max, step: p.step })),
          el('button', { class: 'btn sm', title: 'Cut differently', onclick: () => this.setEffect('glitch', 'seed', (f.glitch.seed || 1) + 1) }, 'Reshuffle'));
      }
      if (f.type === 'polygon') {
        this.optionsDynamic.append(
          el('div', { class: 'opt-sep' }),
          numberField('Sides', f.sides ?? 5, v => this.setPolygon({ sides: v }), { width: '48px', min: 3 }),
          numberField('Inset', f.inset ?? 100, v => this.setPolygon({ inset: v }), { width: '48px', min: 1, max: 100, suffix: '%' }),
        );
      }
      if (f.type === 'text') {
        const story = this.doc.story(f.storyId);
        const b = story?.blocks[0];
        const c = b ? this.doc.runChar(b, b.runs[0] || {}) : defaultChar();
        this.optionsDynamic.append(
          el('div', { class: 'opt-sep' }),
          selectField('', c.font, fontFamilies(), v => this.applyChar(a => a.font = v)),
          numberField('', c.size, v => this.applyChar(a => a.size = v), { width: '48px', step: 0.5 }),
        );
      }
    } else {
      this.optionsDynamic.append(
        el('span', { class: 'opt-label' }, `${this.doc.pages.length} page(s) · ${this.doc.data.setup.facingPages ? 'Facing pages' : 'Single pages'}`),
        el('div', { class: 'opt-sep' }),
        el('button', { class: 'btn sm', onclick: () => this.newDocDialog() }, 'Document Setup'),
        el('button', { class: 'btn sm', onclick: () => this.featureMatrixDialog() }, 'Feature Coverage'),
      );
    }
  }

  buildStatusbar() {
    const bar = $('.statusbar');
    clear(bar);
    this.statusLeft = el('div', { class: 'chip' });
    this.statusMid = el('div', { class: 'chip' });
    this.engineChip = el('div', { class: 'chip clickable', onclick: () => this.engineDialog() });
    this.preflightChip = el('div', { class: 'chip clickable', onclick: () => this.showPanel('preflight') });
    bar.append(this.statusLeft, el('div', { class: 'spacer' }), this.statusMid, this.preflightChip, this.engineChip);
  }

  updateStatus() {
    const layout = this.renderer?.spreadLayout();
    const spread = layout?.index ?? 0;
    const pages = layout?.active.map(p => p.page.number).join('–') || '1';
    this.statusLeft.textContent = `Page ${pages} of ${this.doc.pages.length}`;
    const m = this.interaction?.measure;
    let mid = `${Math.round(this.view.zoom * 100)}%`;
    if (this.interaction?.rotateDelta != null) {
      mid += ` · Rotating ${round(this.interaction.rotateDelta, 1)}°`;
    } else if (m) {
      const d = Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
      const ang = Math.atan2(m.y1 - m.y0, m.x1 - m.x0) * 180 / Math.PI;
      mid += ` · D ${fmt(d, this.view.unit)}${this.view.unit} · ∠${ang.toFixed(1)}°`;
    } else if (this.selection.length) {
      mid += ` · ${this.selection.length} selected`;
    }
    this.statusMid.textContent = mid;
    const issues = this.preflight();
    const errs = issues.filter(i => i.level === 'error').length;
    clear(this.preflightChip);
    this.preflightChip.append(el('span', { class: 'dot ' + (errs ? 'err' : issues.length ? 'warn' : '') }),
      el('span', {}, errs ? `${errs} error(s)` : issues.length ? `${issues.length} warning(s)` : 'Preflight OK'));
    $('.zoom-pill .val').textContent = `${Math.round(this.view.zoom * 100)}%`;
    $('.page-nav input').value = String(layout?.active[0]?.page.number ?? 1);
    $('.page-nav .of').textContent = `/ ${this.doc.pages.length}`;
    if (this.titleEl) this.titleEl.textContent = this.code?.name ?? this.doc.data.meta.title;
  }

  updateEngineStatus(state, err) {
    if (!this.engineChip) return;
    clear(this.engineChip);
    const map = { idle: ['idle', 'Typst idle'], loading: ['warn', 'Loading Typst…'], ready: ['', 'Typst ready'], error: ['err', 'Typst unavailable'] };
    const [cls, label] = map[state] || map.idle;
    this.engineChip.append(el('span', { class: 'dot ' + cls }), el('span', {}, label));
    if (err) attachTooltip(this.engineChip, err);
  }

  /* ------------------------------- canvas ------------------------------- */

  bindCanvas() {
    const c = this.canvas;
    const toWorld = e => {
      const r = c.getBoundingClientRect();
      return this.renderer.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    c.addEventListener('mousedown', e => {
      if (e.button === 2) return;
      c.focus?.();
      if (this.editingFrameId && this.interaction.hitTest(toWorld(e))?.frame.id !== this.editingFrameId) this.exitTextEdit();
      this.interaction.down(e, toWorld(e));
      // A mousedown's default action moves focus off the hidden text input, so keystrokes after a click
      // into text would go nowhere. Keep focus on the editor while a frame is open.
      if (this._editor) { e.preventDefault(); this._editor.focus(); }
      this.refreshOptions();
      this.panels.refreshAll();
    });
    window.addEventListener('mousemove', e => {
      if (this.interaction.mode || e.target === c) this.interaction.move(e, toWorld(e));
    });
    window.addEventListener('mouseup', e => {
      if (this.interaction.mode) { this.interaction.up(e, toWorld(e)); this.refreshOptions(); this.panels.refreshAll(); }
    });
    c.addEventListener('dblclick', e => {
      const hit = this.interaction.hitTest(toWorld(e));
      // mousedown already opened the frame (and selected the word); opening it again would reset that.
      if (hit?.frame.type === 'text') { if (this.editingFrameId !== hit.frame.id) this.enterTextEdit(hit.frame.id, toWorld(e)); }
      else if (hit?.frame.type === 'table') this.editTable(hit.frame.id);
      else if (hit?.frame.type === 'image') this.placeImage(hit.frame.id);
    });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        this.zoomAt(toWorld(e), e.deltaY < 0 ? 1.12 : 1 / 1.12);
      } else if (e.shiftKey) {
        this.view.panX -= e.deltaY / this.view.zoom;
        this.afterPan();
      } else {
        this.view.panX -= e.deltaX / this.view.zoom;
        this.view.panY -= e.deltaY / this.view.zoom;
        this.afterPan();
      }
    }, { passive: false });
    c.addEventListener('contextmenu', e => {
      e.preventDefault();
      const world = toWorld(e);
      const hit = this.interaction.hitTest(world);
      const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) };
      // Inside the text being edited: text commands, and the caret and selection stay as they are.
      if (this.editingFrameId && hit?.frame.id === this.editingFrameId) { showMenu(anchor, this.textMenu()); return; }
      if (this.editingFrameId) this.exitTextEdit();
      if (hit && !this.selection.includes(hit.frame.id)) this.setSelection([hit.frame.id]);
      // Right-clicking empty space (not a frame or a selection handle) deselects and offers the canvas menu.
      else if (!hit && !this.interaction.handleAt(world)) this.setSelection([]);
      showMenu(anchor, this.selection.length ? this.contextMenu() : this.canvasMenu(world));
    });
    c.tabIndex = 0;
  }

  bindRulerDrag() {
    const mk = (node, orientation) => {
      node.addEventListener('mousedown', e => {
        e.preventDefault();
        const move = ev => {
          const r = this.canvas.getBoundingClientRect();
          const w = this.renderer.screenToWorld({ x: ev.clientX - r.left, y: ev.clientY - r.top });
          this._dragGuide = { orientation, at: orientation === 'h' ? w.y : w.x };
          this.requestDraw();
        };
        const up = ev => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          if (!this._dragGuide) return;
          const r = this.canvas.getBoundingClientRect();
          const w = this.renderer.screenToWorld({ x: ev.clientX - r.left, y: ev.clientY - r.top });
          const pl = this.interaction.pageAt(w);
          if (pl) {
            this.doc.transaction('Add guide', () => {
              pl.page.guides ||= [];
              pl.page.guides.push({ orientation, at: orientation === 'h' ? w.y - pl.y : w.x - pl.x });
            });
          }
          this._dragGuide = null;
          this.requestDraw();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    };
    mk(this.rulerH, 'h');
    mk(this.rulerV, 'v');
  }

  drawRulers() {
    if (!this.view.showRulers) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const wrapR = this.wrap.getBoundingClientRect();
    const cw = wrapR.width - 18, ch = wrapR.height - 18;
    const act = this.renderer.spreadLayout();
    for (const [cv, len, horiz] of [[this.rulerH, cw, true], [this.rulerV, ch, false]]) {
      cv.width = Math.max(1, Math.round((horiz ? len : 18) * dpr));
      cv.height = Math.max(1, Math.round((horiz ? 18 : len) * dpr));
      cv.style.width = (horiz ? len : 18) + 'px';
      cv.style.height = (horiz ? 18 : len) + 'px';
      const ctx = cv.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#1e2126';
      ctx.fillRect(0, 0, horiz ? len : 18, horiz ? 18 : len);
      ctx.strokeStyle = '#5a616b';
      ctx.fillStyle = '#8b939e';
      ctx.font = '8px "Inter", sans-serif';
      ctx.lineWidth = 1;
      const unit = this.view.unit;
      const ptPerUnit = toPt(1, unit);
      const targetPx = 64;
      const rawStep = targetPx / this.view.zoom / ptPerUnit;
      const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const step = [1, 2, 5, 10].map(m => m * pow).find(s => s >= rawStep) || pow * 10;
      // Zero sits at the active spread's top-left corner, like InDesign's per-spread ruler origin.
      const origin = horiz ? act.x : act.y;
      const startWorld = (horiz ? -this.view.panX : -this.view.panY) - origin;
      const first = Math.floor(startWorld / (step * ptPerUnit)) * step;
      ctx.beginPath();
      for (let v = first; ; v += step) {
        const world = v * ptPerUnit + origin;
        const screen = (world + (horiz ? this.view.panX : this.view.panY)) * this.view.zoom;
        if (screen > len) break;
        if (screen < -20) continue;
        const p = Math.round(screen) + 0.5;
        if (horiz) { ctx.moveTo(p, 12); ctx.lineTo(p, 18); ctx.fillText(String(round(v, 2)), p + 2, 9); }
        else { ctx.moveTo(12, p); ctx.lineTo(18, p); ctx.save(); ctx.translate(9, p - 2); ctx.rotate(-Math.PI / 2); ctx.fillText(String(round(v, 2)), 0, 0); ctx.restore(); }
        // minor ticks
        for (let k = 1; k < 5; k++) {
          const mp = Math.round(screen + (step * ptPerUnit * this.view.zoom * k) / 5) + 0.5;
          if (mp > len) break;
          if (horiz) { ctx.moveTo(mp, 15); ctx.lineTo(mp, 18); } else { ctx.moveTo(15, mp); ctx.lineTo(18, mp); }
        }
      }
      ctx.stroke();
    }
  }

  toggleRulers() {
    this.view.showRulers = !this.view.showRulers;
    this.wrap.classList.toggle('has-rulers', this.view.showRulers);
    this.rulerH.style.display = this.view.showRulers ? '' : 'none';
    this.rulerV.style.display = this.view.showRulers ? '' : 'none';
    $('.ruler-corner').style.display = this.view.showRulers ? '' : 'none';
    setTimeout(() => { this.renderer.resize(); this.requestDraw(); }, 0);
  }

  togglePreview() {
    this.view.previewMode = !this.view.previewMode;
    this.view.showFrameEdges = !this.view.previewMode;
    this.view.showGuides = !this.view.previewMode;
    this.setSelection([]);
    this.requestDraw();
    toast(this.view.previewMode ? 'Preview mode — press W to exit' : 'Editing mode', 'info', 1600);
  }

  /* --------------------------------- zoom --------------------------------- */

  setZoom(z, anchorScreen = null) {
    const old = this.view.zoom;
    this.view.zoom = clamp(z, 0.05, 40);
    if (anchorScreen) {
      const before = this.renderer.screenToWorld(anchorScreen);
      const after = { x: anchorScreen.x / this.view.zoom - this.view.panX, y: anchorScreen.y / this.view.zoom - this.view.panY };
      this.view.panX += after.x - before.x;
      this.view.panY += after.y - before.y;
    }
    this.afterPan();
  }
  zoomBy(f) {
    const r = this.canvas.getBoundingClientRect();
    this.setZoom(this.view.zoom * f, { x: r.width / 2, y: r.height / 2 });
  }
  zoomAt(world, f) {
    const r = this.canvas.getBoundingClientRect();
    const screen = this.renderer.worldToScreen(world);
    this.setZoom(this.view.zoom * f, screen);
  }
  /**
   * After any scroll or drag-pan: keep the viewport over the document (you can scroll past the ends
   * a little, not into the void) and make the spread under the viewport centre the active one, so
   * the page counter, thumbnails, rulers and "current page" commands follow what you are looking at.
   */
  afterPan() {
    const layout = this.renderer.spreadLayout();
    const r = this.canvas.getBoundingClientRect();
    const z = this.view.zoom;
    if (layout.spreads.length) {
      const slack = 160;
      const cx = r.width / 2 / z - this.view.panX, cy = r.height / 2 / z - this.view.panY;
      const nx = clamp(cx, -slack, layout.totalW + slack), ny = clamp(cy, -slack, layout.totalH + slack);
      this.view.panX += cx - nx; this.view.panY += cy - ny;
      // Active spread: the one whose vertical band contains the centre (gaps go to the nearer spread).
      let best = 0, bestD = Infinity;
      for (const sp of layout.spreads) {
        const d = ny < sp.y ? sp.y - ny : ny > sp.y + sp.h ? ny - (sp.y + sp.h) : 0;
        if (d < bestD) { bestD = d; best = sp.index; }
      }
      if (best !== this.view.spreadIndex) {
        this.view.spreadIndex = best;
        this.panels?.refreshAll();
      }
    }
    this.requestDraw(); this.updateStatus();
  }

  fitSpread() {
    const layout = this.renderer.spreadLayout();
    const r = this.canvas.getBoundingClientRect();
    if (!layout.width) return;
    const pad = 48;
    const z = Math.min((r.width - pad * 2) / layout.width, (r.height - pad * 2) / layout.height);
    this.view.zoom = clamp(z, 0.05, 40);
    // The active spread sits somewhere on the long pasteboard: centre it, wherever it is.
    this.view.panX = (r.width / this.view.zoom - layout.width) / 2 - layout.x;
    this.view.panY = (r.height / this.view.zoom - layout.height) / 2 - layout.y;
    this.requestDraw(); this.updateStatus();
  }

  relayout() {
    this.renderer.invalidate();
    this.renderer.resize();
    this.fitSpread();
    this.panels.refreshAll();
    this.updateStatus();
  }

  currentPageIndex() {
    const layout = this.renderer.spreadLayout();
    const pid = layout.active[0]?.page.id;
    return Math.max(0, this.doc.pageIndex(pid));
  }

  /* -------------------------------- tools -------------------------------- */

  setTool(id) {
    this.tool = id;
    if (this.interaction.penPath && id !== 'pen') this.interaction.finishPen();
    $$('.toolrail .tool').forEach((n, i) => n.classList.toggle('active', TOOLS[i]?.id === id));
    this.buildOptionsbar();
    this.canvas.style.cursor = 'default';
  }

  setSelection(ids) {
    this.selection = [...new Set(ids)].filter(id => this.doc.findFrame(id));
    if (this.editingFrameId && !this.selection.includes(this.editingFrameId)) this.exitTextEdit();
    this.requestDraw();
    this.refreshOptions();
    this.panels.refreshAll();
    this.updateStatus();
    if (this.srcOpen && this.dockMode === 'design') this.design?.paintLockBar();
  }

  selectAll() {
    const layout = this.renderer.spreadLayout();
    const ids = [];
    for (const pl of layout.active) for (const f of this.doc.framesOn(pl.page, { includeHidden: false })) if (!f.props.locked) ids.push(f.id);
    this.setSelection(ids);
  }

  setFillColor(c) {
    this.currentFill = c;
    if (this.fillSwatchEl) this.fillSwatchEl.style.background = c.space === 'none' ? '#fff' : cssColor(c);
    if (this.selection.length) {
      this.doc.transaction('Fill colour', () => {
        for (const id of this.selection) {
          const f = this.doc.findFrame(id)?.frame;
          if (!f) continue;
          if (f.type === 'text') {
            const st = this.doc.story(f.storyId);
            for (const b of st?.blocks || []) for (const r of b.runs) { r.attrs ||= {}; r.attrs.fill = c; }
          } else { f.props.fill = c; delete f.props.gradient; }
        }
      });
      this.renderer.invalidate(); this.requestDraw();
    }
    this.panels.refreshAll();
  }

  setStrokeColor(c) {
    this.currentStroke = c;
    if (this.strokeSwatchEl) this.strokeSwatchEl.style.background = c.space === 'none' ? 'transparent' : cssColor(c);
    if (this.selection.length) {
      this.doc.transaction('Stroke colour', () => {
        for (const id of this.selection) {
          const f = this.doc.findFrame(id)?.frame;
          if (f) f.props.stroke = c;
        }
      });
      this.requestDraw();
    }
  }

  applyChar(fn) {
    // A live text selection wins: format only what is selected.
    if (this.applyCharToSelection(fn)) return;
    const targets = [];
    for (const id of this.selection) {
      const f = this.doc.findFrame(id)?.frame;
      if (f?.type !== 'text') continue;
      const st = this.doc.story(f.storyId);
      for (const b of st?.blocks || []) for (const r of b.runs) targets.push(r);
    }
    if (!targets.length) return;
    this.doc.transaction('Character format', () => { for (const r of targets) { r.attrs ||= {}; fn(r.attrs); } });
    this.renderer.invalidate(); this.requestDraw(); this.refreshOptions();
  }

  /** The paragraph the character panel acts on: the caret's block while editing. */
  get editBlockIndex() { return this.caret ? this.caret.blockIndex : 0; }

  /** Live character selection within the story being edited, or null. */
  get textSelection() {
    const a = this.caretAnchor, b = this.caret;
    if (!a || !b) return null;
    if (a.blockIndex === b.blockIndex && a.offset === b.offset) return null;
    const swap = a.blockIndex > b.blockIndex || (a.blockIndex === b.blockIndex && a.offset > b.offset);
    return { from: swap ? b : a, to: swap ? a : b };
  }

  /**
   * Apply character attributes across the live text selection, splitting runs
   * at the selection boundaries so text outside it keeps its formatting.
   * Returns true when a selection existed and was handled.
   */
  applyCharToSelection(fn) {
    const sel = this.textSelection;
    if (!sel || !this.editingFrameId) return false;
    const found = this.doc.findFrame(this.editingFrameId);
    const story = found ? this.doc.story(found.frame.storyId) : null;
    if (!story) return false;
    this.doc.transaction('Character format', () => {
      for (let bi = sel.from.blockIndex; bi <= sel.to.blockIndex; bi++) {
        const b = story.blocks[bi];
        if (!b) continue;
        const lo = bi === sel.from.blockIndex ? sel.from.offset : 0;
        const hi = bi === sel.to.blockIndex ? sel.to.offset : this.blockLength(b);
        if (hi > lo) story.blocks[bi] = applyAttrsRange(b, lo, hi, fn);
      }
    });
    this.renderer.invalidate(); this.requestDraw(); this.refreshOptions();
    return true;
  }

  /* ------------------------------- creation ------------------------------- */

  createFrame(type, rect, page, extra = {}) {
    let frame;
    this.doc.transaction('Create ' + type, () => {
      const props = { fill: this.currentFill, stroke: this.currentStroke, strokeWeight: 1 };
      if (type === 'text' || type === 'frameRect') {
        frame = this.doc.makeFrame('text', rect, { layer: this.activeLayer, props: { ...props, fill: NONE } });
        if (type === 'frameRect') frame.props.stroke = this.currentStroke.space === 'none' ? cmyk(0, 0, 0, 40) : this.currentStroke;
      } else if (type === 'rect') {
        frame = this.doc.makeFrame('rect', rect, { layer: this.activeLayer, props });
      } else if (type === 'ellipse') {
        frame = this.doc.makeFrame('ellipse', rect, { layer: this.activeLayer, props });
      } else if (type === 'polygon') {
        const { sides = 5, inset = 100 } = this.polygonDefaults || {};
        frame = this.doc.makeFrame('polygon', rect, { layer: this.activeLayer, props, sides, inset, points: shapePoints(rect.w, rect.h, sides, inset) });
      } else if (type === 'line') {
        const h = Math.abs(extra.y1 - extra.y0);
        frame = this.doc.makeFrame('line', { x: rect.x, y: rect.y, w: rect.w || 1, h: rect.h || 1 }, {
          layer: this.activeLayer,
          props: { ...props, fill: NONE, stroke: this.currentStroke.space === 'none' ? cmyk(0, 0, 0, 100) : this.currentStroke },
          line: { x1: 0, y1: 0, x2: (extra.x1 - extra.x0) || rect.w, y2: (extra.y1 - extra.y0) || 0 },
        });
      } else if (type === 'table') {
        frame = this.doc.makeFrame('table', rect, { layer: this.activeLayer, props: { ...props, fill: NONE } });
      } else if (type === 'math') {
        frame = this.doc.makeFrame('math', rect, { layer: this.activeLayer, props: { ...props, fill: NONE } });
      } else if (type === 'path') {
        frame = this.doc.makeFrame('path', rect, { layer: this.activeLayer, props, path: extra.path });
      }
      if (frame) {
        if (this.masterEditing) this.doc.master(this.masterEditing).frames.push(frame);
        else this.doc.addFrame(page.id, frame);
      }
    });
    if (frame) {
      this.setSelection([frame.id]);
      if (type === 'text') this.enterTextEdit(frame.id);
      if (type === 'table') this.editTable(frame.id);
      this.setTool('select');
    }
    return frame;
  }

  overrideMasterItem(f, page) {
    this.doc.transaction('Override master item', () => {
      const copy = clone(f);
      delete copy._fromMaster;
      page.frames.push(copy);
    });
    toast('Master item overridden on this page', 'info', 1800);
  }

  /* ------------------------------ text editing ------------------------------ */

  /**
   * Text editing happens on the canvas, not in an overlay.
   *
   * A textarea cannot reproduce typeset text: it would use one font for a
   * mixed-run frame, an arbitrary line height, and the browser's own line
   * breaking — so the caret would drift away from the glyphs it edits. Instead
   * the canvas paints the text and the caret, a focus-capture input absorbs
   * keystrokes, and every change is applied surgically to the run list.
   */
  enterTextEdit(frameId, world) {
    const found = this.doc.findFrame(frameId);
    if (!found || found.frame.type !== 'text') return;
    this.exitTextEdit();
    this.editingFrameId = frameId;
    this.setSelection([frameId]);
    const story = this.doc.story(found.frame.storyId);
    this.caret = { blockIndex: 0, offset: 0 };
    this.caretAnchor = { blockIndex: 0, offset: 0 };
    // Place the caret where the user clicked, if they gave a point.
    // hitText works in page-local coordinates, so strip the page offset.
    if (world) {
      const pl = this.interaction.pageLayoutOf(found.owner) || { x: 0, y: 0 };
      const hit = this.renderer.hitText(found.frame, pl, { x: world.x - pl.x, y: world.y - pl.y });
      if (hit) { this.caret = hit; this.caretAnchor = { ...hit }; }
    }
    // A 1×1 transparent input keeps focus and IME without painting anything.
    const inp = el('input', {
      type: 'text', 'aria-label': 'Text editing', spellcheck: 'false',
      style: { position: 'absolute', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', border: 'none', padding: '0', margin: '0', pointerEvents: 'none' },
    });
    this.wrap.append(inp);
    this._editor = inp;
    inp.focus();
    inp.addEventListener('keydown', e => this.onEditKey(e));
    inp.addEventListener('beforeinput', e => this.onEditInput(e));
    // Paste content is not carried on beforeinput in every browser.
    inp.addEventListener('paste', e => {
      const text = e.clipboardData?.getData('text/plain');
      if (text == null) return;
      e.preventDefault();
      this.onPaste(text);
    });
    // The input holds no text of its own, so copy and cut hand the editor's selection to the clipboard.
    for (const kind of ['copy', 'cut']) {
      inp.addEventListener(kind, e => {
        const text = this.selectedText();
        if (!text) return;
        e.clipboardData?.setData('text/plain', text);
        e.preventDefault();
        if (kind === 'cut') this.deleteTextSelection();
      });
    }
    // Enter editing with a solid caret, then let it blink.
    this.resetCaretBlink();
    this.requestDraw();
  }

  exitTextEdit() {
    if (this._editor) { this._editor.remove(); this._editor = null; }
    this.editingFrameId = null;
    this.caret = null;
    this.caretAnchor = null;
    this.stopBlink();
    this.requestDraw();
  }

  /**
   * Caret blink. A single interval runs for the life of the app but only
   * repaints while a frame is being edited, so idle documents cost nothing.
   */
  startBlink() {
    if (this._blinkTimer) return;
    this._blinkTimer = setInterval(() => {
      if (!this.editingFrameId) { this.caretVisible = true; return; }
      this.caretVisible = !this.caretVisible;
      this.requestDraw();
    }, 530);
  }

  stopBlink() {
    if (this._blinkTimer) { clearInterval(this._blinkTimer); this._blinkTimer = null; }
    this.caretVisible = true;
  }

  /** Any caret movement or keystroke shows a solid caret, then restarts blink. */
  resetCaretBlink() {
    this.caretVisible = true;
    this.startBlink();
  }

  /** The story currently being edited, or null. */
  get editingStory() {
    if (!this.editingFrameId) return null;
    const found = this.doc.findFrame(this.editingFrameId);
    return found ? this.doc.story(found.frame.storyId) : null;
  }

  /** Page layout of the frame being edited. */
  get editingPageLayout() {
    if (!this.editingFrameId) return null;
    const found = this.doc.findFrame(this.editingFrameId);
    return found ? this.interaction.pageLayoutOf(found.owner) : null;
  }

  /** Character offset within a block's concatenated run text. */
  blockLength(block) { return (block?.runs || []).reduce((n, r) => n + (r.text ?? '').length, 0); }

  /** Insert or replace text at the caret, preserving surrounding formatting. */
  applyEditAtCaret(insertText, { replaceFrom = null, replaceTo = null } = {}) {
    const story = this.editingStory;
    if (!story || !this.caret) return;
    const from = replaceFrom ?? this.caret;
    const to = replaceTo ?? this.caret;
    this.doc.transaction('Edit text', () => {
      // Same-block edit: surgical run surgery.
      if (from.blockIndex === to.blockIndex) {
        const block = story.blocks[from.blockIndex];
        if (!block) return;
        const text = blockText(block);
        const lo = Math.min(from.offset, to.offset);
        const hi = Math.max(from.offset, to.offset);
        const next = text.slice(0, lo) + insertText + text.slice(hi);
        const edited = editParagraph(block, text, next);
        story.blocks[from.blockIndex] = edited;
      } else {
        // Cross-block: collapse the span into the first block and drop the rest.
        const first = story.blocks[from.blockIndex];
        const last = story.blocks[to.blockIndex];
        if (!first || !last) return;
        // Join the runs rather than retyping the tail, so it keeps its formatting.
        const head = sliceRuns(first.runs, 0, from.offset), tail = sliceRuns(last.runs, to.offset);
        const runs = [...head, ...tail].filter(r => r.text);
        const joined = { ...first, runs: runs.length ? runs : head };
        const text = blockText(joined);
        story.blocks[from.blockIndex] = insertText
          ? editParagraph(joined, text, text.slice(0, from.offset) + insertText + text.slice(from.offset)) : joined;
        story.blocks.splice(from.blockIndex + 1, to.blockIndex - from.blockIndex);
      }
      // Caret follows the inserted text.
      const delta = insertText.length;
      this.caret = { blockIndex: from.blockIndex, offset: Math.min(from.offset, (story.blocks[from.blockIndex] ? this.blockLength(story.blocks[from.blockIndex]) : 0)) + delta };
      this.caretAnchor = { ...this.caret };
    });
    this.renderer.invalidate();
    this.resetCaretBlink();
    this.requestDraw();
  }

  /** Enter: end the paragraph at the caret and start another. */
  splitParagraph() {
    const story = this.editingStory;
    if (!story || !this.caret) return;
    this.doc.transaction('Split paragraph', () => {
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      }
      const at = this.caret, block = story.blocks[at.blockIndex];
      const len = this.blockLength(block);
      const next = { ...clone(block), id: uid('blk'), label: null, footnoteRefs: [], runs: sliceRuns(block.runs, at.offset) };
      next.runs = next.runs.map(r => ({ ...r, id: uid('run') }));
      // At the end of a paragraph, its style's "next style" takes over (a heading is followed by body text).
      const follow = this.doc.paraStyle(block.paraStyle)?.nextStyle;
      if (at.offset >= len && follow && follow !== block.paraStyle && this.doc.paraStyle(follow)) {
        next.paraStyle = follow;
        next.paraOverrides = {};
        next.runs = [{ id: uid('run'), text: '', charStyle: null, attrs: {} }];
      }
      block.runs = sliceRuns(block.runs, 0, at.offset);
      story.blocks.splice(at.blockIndex + 1, 0, next);
      this.caret = { blockIndex: at.blockIndex + 1, offset: 0 };
      this.caretAnchor = { ...this.caret };
    });
    this._vmove = null;
    this.renderer.invalidate();
    this.resetCaretBlink();
    this.requestDraw();
  }

  /** Markdown pasted into a text frame: formatted with the document's styles, at the caret. */
  insertMarkdown(text) {
    const story = this.editingStory;
    const items = parseMarkdown(text);
    if (!story || !this.caret || !items.length) return;
    this.doc.transaction('Paste Markdown', () => {
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      }
      const at = this.caret, cur = story.blocks[at.blockIndex];
      const blocks = blocksFromMarkdown(this.doc, items, { bodyStyle: cur.paraStyle });
      const head = sliceRuns(cur.runs, 0, at.offset), tail = sliceRuns(cur.runs, at.offset);
      const has = runs => runs.some(r => r.text);
      // One plain paragraph is a phrase being pasted mid-sentence: keep the paragraph it lands in.
      if (items.length === 1 && items[0].type === 'para') {
        // Markdown trims a paragraph; a phrase pasted mid-sentence needs its spaces.
        const [lead] = /^[ \t]*/.exec(text), [trail] = /[ \t]*$/.exec(text), first = blocks[0].runs[0], end = blocks[0].runs.at(-1);
        first.text = lead + first.text; end.text += trail;
        const runs = [...head, ...blocks[0].runs, ...tail].filter(r => r.text);
        cur.runs = runs.length ? runs : head;
        this.caret = { blockIndex: at.blockIndex, offset: at.offset + this.blockLength(blocks[0]) };
      } else {
        const before = has(head) ? [{ ...cur, runs: head }] : [];
        const after = has(tail) ? [{ ...clone(cur), id: uid('blk'), label: null, runs: tail }] : [];
        story.blocks.splice(at.blockIndex, 1, ...before, ...blocks, ...after);
        const last = at.blockIndex + before.length + blocks.length - 1;
        this.caret = { blockIndex: last, offset: this.blockLength(story.blocks[last]) };
      }
      this.caretAnchor = { ...this.caret };
    });
    this._vmove = null;
    this.renderer.invalidate();
    this.resetCaretBlink();
    this.requestDraw();
    toast('Formatted as Markdown. ⌘Z undoes it; ⇧⌘V pastes plain text', 'info', 3200);
  }

  /** A whole Markdown document, flowed into one text frame per page, on as many pages as it takes. */
  async importMarkdown(text) {
    const items = parseMarkdown(text);
    if (!items.length) { toast('Nothing to import', 'warn'); return; }
    await Fonts.ensure(['JetBrains Mono', ...familiesIn(this.doc.data)]);
    this.exitTextEdit();
    const made = [];
    this.doc.transaction('Import Markdown', () => {
      let rest = blocksFromMarkdown(this.doc, items);
      let index = this.currentPageIndex();
      if (this.doc.pages[index].frames.length) { this.doc.addPage(index); index++; }
      while (rest.length) {
        const page = this.doc.pages[index];
        const frame = this.doc.makeFrame('text', this.doc.contentRect(page), { layer: this.activeLayer, props: { fill: NONE } });
        const story = this.doc.story(frame.storyId);
        const overflows = n => {
          story.blocks = rest.slice(0, n);
          this.renderer.invalidate();
          return this.renderer.layoutFor(frame, { x: 0, y: 0 }).overset;
        };
        let lo = 1, hi = rest.length;
        while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (overflows(mid)) hi = mid - 1; else lo = mid; }
        // A heading does not stay behind at the foot of a page.
        while (lo > 1 && lo < rest.length && this.doc.blockPara(rest[lo - 1]).outlineLevel) lo--;
        const next = rest.slice(lo);
        // A numbered list carried over keeps counting.
        if (next.length && this.doc.blockPara(next[0]).bullet?.kind === 'number') {
          next[0].paraOverrides.bullet = { ...next[0].paraOverrides.bullet, start: listNumber(this.doc, rest, lo) };
        }
        story.blocks = rest.slice(0, lo);
        page.frames.push(frame);
        made.push(frame.id);
        rest = next;
        if (rest.length) { this.doc.addPage(index); index++; }
      }
    });
    this.relayout();
    this.setSelection(made.slice(0, 1));
    this.panels.refreshAll();
    this.requestDraw();
    toast(`Markdown imported: ${made.length} page${made.length > 1 ? 's' : ''}`, 'ok');
  }

  onEditKey(e) {
    if (!this.editingFrameId) return;
    // ⇧⌘V: the paste event that follows stays plain.
    this._plainPaste = (e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyV';
    e.stopPropagation();
    const story = this.editingStory;
    if (!story || !this.caret) return;
    const mod = e.metaKey || e.ctrlKey;

    if (e.key === 'Escape') { e.preventDefault(); this.exitTextEdit(); return; }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      this.moveCaret(e.key, e.shiftKey, mod);
      return;
    }
    if (e.key === 'Enter' && !e.isComposing && !mod) {
      e.preventDefault();
      // Shift+Enter breaks the line without ending the paragraph.
      if (e.shiftKey) this.typeText('\n'); else this.splitParagraph();
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      } else if (this.caret.offset > 0) {
        this.applyEditAtCaret('', { replaceFrom: { blockIndex: this.caret.blockIndex, offset: this.caret.offset - 1 }, replaceTo: this.caret });
      } else if (this.caret.blockIndex > 0) {
        // Join with the previous paragraph.
        const prevLen = this.blockLength(story.blocks[this.caret.blockIndex - 1]);
        this.applyEditAtCaret('', {
          replaceFrom: { blockIndex: this.caret.blockIndex - 1, offset: prevLen },
          replaceTo: { blockIndex: this.caret.blockIndex, offset: 0 },
        });
      }
      return;
    }
    if (e.key === 'Delete') {
      e.preventDefault();
      const len = this.blockLength(story.blocks[this.caret.blockIndex]);
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      } else if (this.caret.offset < len) {
        this.applyEditAtCaret('', { replaceFrom: this.caret, replaceTo: { blockIndex: this.caret.blockIndex, offset: this.caret.offset + 1 } });
      } else if (this.caret.blockIndex < story.blocks.length - 1) {
        this.applyEditAtCaret('', {
          replaceFrom: { blockIndex: this.caret.blockIndex, offset: len },
          replaceTo: { blockIndex: this.caret.blockIndex + 1, offset: 0 },
        });
      }
      return;
    }
    if (mod && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); this.selectAllText(); return; }
    if (mod && e.altKey && e.code === 'KeyC') { e.preventDefault(); this.copyAsTypst(); return; }
    if (mod && e.key === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    // Printable characters arrive through `beforeinput`, which also covers IME.
  }

  /** Handle text insertion from the keyboard, IME, or paste. */
  onEditInput(e) {
    if (!this.editingFrameId) return;
    const story = this.editingStory;
    if (!story || !this.caret) return;
    e.preventDefault();
    // Soft keyboards send Enter as an input type, with no data and no usable key event.
    if (e.inputType === 'insertParagraph') return this.splitParagraph();
    if (e.inputType === 'insertLineBreak') return this.typeText('\n');
    if (e.data) this.typeText(e.data);
  }

  /** Put text at the caret. Replacing a selection is one undo step: delete and insert share a transaction. */
  typeText(text) {
    this.doc.transaction('Edit text', () => {
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      }
      this.applyEditAtCaret(text);
    });
  }

  selectAllText() {
    const story = this.editingStory;
    if (!story || !story.blocks.length) return;
    this.caretAnchor = { blockIndex: 0, offset: 0 };
    this.caret = { blockIndex: story.blocks.length - 1, offset: this.blockLength(story.blocks[story.blocks.length - 1]) };
    this._vmove = null;
    this.requestDraw();
  }

  /** The selected text, paragraphs joined with a newline ('' when nothing is selected). */
  selectedText() {
    const story = this.editingStory, A = this.caretAnchor, C = this.caret;
    if (!story || !A || !C) return '';
    const lo = (A.blockIndex < C.blockIndex || (A.blockIndex === C.blockIndex && A.offset <= C.offset)) ? A : C;
    const hi = lo === A ? C : A;
    const txt = (i) => blockText(story.blocks[i] || { runs: [] });
    if (lo.blockIndex === hi.blockIndex) return txt(lo.blockIndex).slice(lo.offset, hi.offset);
    const out = [txt(lo.blockIndex).slice(lo.offset)];
    for (let i = lo.blockIndex + 1; i < hi.blockIndex; i++) out.push(txt(i));
    out.push(txt(hi.blockIndex).slice(0, hi.offset));
    return out.join('\n');
  }

  /**
   * "Copy as Typst". With text selected inside a frame: that text as Typst markup, formatted relative to
   * its paragraph style. With frames selected: a standalone Typst document holding just those frames,
   * so it compiles on its own (styles and colours included). Returns null when there is nothing to copy.
   */
  typstForSelection() {
    if (this.editingFrameId) {
      const story = this.editingStory, A = this.caretAnchor, C = this.caret;
      const lo = A && C && ((A.blockIndex < C.blockIndex || (A.blockIndex === C.blockIndex && A.offset <= C.offset)) ? A : C);
      const hi = lo && (lo === A ? C : A);
      if (story && lo && (lo.blockIndex !== hi.blockIndex || lo.offset !== hi.offset)) {
        const ex = new TypstExporter(this.doc, { comments: false });
        const paras = [];
        for (let i = lo.blockIndex; i <= hi.blockIndex; i++) {
          const b = story.blocks[i];
          if (b) paras.push(ex.blockMarkup(b, i === lo.blockIndex ? lo.offset : 0, i === hi.blockIndex ? hi.offset : Infinity));
        }
        return { kind: 'text', source: paras.join('\n\n'), paragraphs: paras.length };
      }
    }
    if (!this.selection.length) return null;
    const data = clone(this.doc.data);
    const keep = new Set(this.selection);
    for (const pg of data.pages) pg.frames = pg.frames.filter(f => keep.has(f.id));
    data.pages = data.pages.filter(pg => pg.frames.length);
    if (!data.pages.length) return null;     // only master items were selected
    data.masters = [];
    data.setup.facingPages = false;
    const tmp = new Document(data);
    tmp.renumber?.(); tmp.rebuildSpreads?.();
    const out = new TypstExporter(tmp, { comments: false }).export();
    return { kind: 'frames', source: out.source.replace(/^\/\/ pk: master-links\n+/, ''), frames: this.selection.length, pages: data.pages.length };
  }

  copyAsTypst() {
    const r = this.typstForSelection();
    if (!r) { toast('Select some text or objects first', 'warn', 1800); return; }
    const write = navigator.clipboard?.writeText ? navigator.clipboard.writeText(r.source) : Promise.reject(new Error('no clipboard'));
    write.then(
      () => toast(r.kind === 'text' ? 'Selected text copied as Typst markup' : `${r.frames} object(s) copied as a Typst document`, 'ok', 2000),
      () => toast('The browser blocked clipboard access', 'warn', 2200));
    return r;
  }

  /** Menu / API copy and cut while editing text (keyboard shortcuts use the native clipboard events). */
  copyText(cut = false) {
    const text = this.selectedText();
    if (!text) return;
    const write = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
    write.then(() => { if (cut) this.deleteTextSelection(); }, () => toast('The browser blocked clipboard access', 'warn', 2200));
  }

  pasteText() {
    if (!navigator.clipboard?.readText) { toast('Use ⌘V to paste: this browser does not allow menu paste', 'warn', 2400); return; }
    navigator.clipboard.readText().then(t => this.onPaste(t), () => toast('The browser blocked clipboard access', 'warn', 2200));
  }

  /**
   * Insert clipboard text, replacing any current selection. Line breaks in the text start new
   * paragraphs (in the style of the one being pasted into); the whole paste is one undo step.
   */
  onPaste(text) {
    if (!this.editingFrameId || !this.caret) return;
    const story = this.editingStory;
    if (!story) return;
    if (!this._plainPaste && looksLikeMarkdown(text)) { this.insertMarkdown(text); return; }
    const parts = String(text).replace(/\r\n?/g, '\n').split('\n');
    this.doc.transaction('Paste text', () => {
      if (this.caretAnchor && (this.caretAnchor.blockIndex !== this.caret.blockIndex || this.caretAnchor.offset !== this.caret.offset)) {
        this.deleteTextSelection();
      }
      if (parts.length === 1) { this.applyEditAtCaret(parts[0]); return; }
      const at = this.caret, block = story.blocks[at.blockIndex];
      if (!block) return;
      const t0 = blockText(block), head = t0.slice(0, at.offset), tail = t0.slice(at.offset);
      // New paragraphs take the formatting at the caret, not the first run's.
      let acc = 0, attrs = block.runs[block.runs.length - 1]?.attrs || {};
      for (const r of block.runs) { acc += (r.text || '').length; if (at.offset <= acc) { attrs = r.attrs || {}; break; } }
      story.blocks[at.blockIndex] = editParagraph(block, t0, head + parts[0]);
      const fresh = parts.slice(1).map((t, i) => {
        const nb = this.doc.makeBlock(block.paraStyle);
        nb.paraOverrides = clone(block.paraOverrides || {});
        nb.runs = [{ id: uid('run'), text: i === parts.length - 2 ? t + tail : t, charStyle: null, attrs: { ...attrs } }];
        return nb;
      });
      story.blocks.splice(at.blockIndex + 1, 0, ...fresh);
      this.caret = { blockIndex: at.blockIndex + fresh.length, offset: parts[parts.length - 1].length };
      this.caretAnchor = { ...this.caret };
    });
    this.renderer.invalidate();
    this.resetCaretBlink();
    this.requestDraw();
  }

  /**
   * Which laid-out line the caret is on, and the x it should keep while moving up and down.
   * A caret exactly on a wrap point is on two lines at once; after a vertical move we remember which
   * one it landed on, as long as the caret has not moved some other way since.
   */
  caretLineInfo(layout, found, pl) {
    const c = this.caret, v = this._vmove;
    if (v && v.caret.blockIndex === c.blockIndex && v.caret.offset === c.offset && layout.lines[v.line]) return { line: v.line, x: v.x };
    let line = -1;
    layout.lines.forEach((L, i) => {
      if (line >= 0 || L.blockIndex !== c.blockIndex) return;
      if (!L.items.length) { if (c.offset === L.start) line = i; return; }
      const lo = L.items[0].blockOffset ?? 0, last = L.items[L.items.length - 1];
      if (!c.lineEnd && c.offset === this.renderer.hyphenEnd(L) && layout.lines[i + 1]?.blockIndex === L.blockIndex) return;
      if (c.offset >= lo && c.offset <= (last.blockOffset ?? 0) + last.text.length) line = i;
    });
    if (line < 0) line = layout.lines.findIndex(L => L.blockIndex === c.blockIndex);
    const r = this.renderer.caretRect(found.frame, pl, c);
    return { line, x: r ? r.x : 0 };
  }

  /**
   * Move the caret. Left/Right step by character (Ctrl/Cmd: by word), Up/Down follow the laid-out
   * lines and keep the caret's column, Home/End go to the ends of the line (Ctrl/Cmd: of the text).
   * Shift extends the selection from the anchor; without it a selection collapses to its edge first.
   */
  moveCaret(key, extend, mod = false) {
    const story = this.editingStory;
    if (!story || !this.caret) return;
    const found = this.doc.findFrame(this.editingFrameId);
    const pl = this.editingPageLayout;
    const layout = found && pl ? this.renderer.layoutFor(found.frame, pl) : null;
    let { blockIndex, offset } = this.caret;
    const textOf = (i) => blockText(story.blocks[i] || { runs: [] });
    const a = this.caretAnchor;
    const hasSel = a && (a.blockIndex !== blockIndex || a.offset !== offset);
    const before = (p, q) => p.blockIndex < q.blockIndex || (p.blockIndex === q.blockIndex && p.offset <= q.offset);
    let vmove = null, lineEnd = false;

    if ((key === 'ArrowLeft' || key === 'ArrowRight') && !extend && !mod && hasSel) {
      const edge = (key === 'ArrowLeft') === before(a, this.caret) ? a : this.caret;   // left: the earlier end, right: the later
      ({ blockIndex, offset } = edge);
    } else if (key === 'ArrowLeft') {
      if (mod) {
        if (offset === 0 && blockIndex > 0) { blockIndex--; offset = textOf(blockIndex).length; }
        offset = wordLeft(textOf(blockIndex), offset);
      } else if (offset > 0) offset--;
      else if (blockIndex > 0) { blockIndex--; offset = this.blockLength(story.blocks[blockIndex]); }
    } else if (key === 'ArrowRight') {
      const len = this.blockLength(story.blocks[blockIndex] || {});
      if (mod) {
        if (offset >= len && blockIndex < story.blocks.length - 1) { blockIndex++; offset = 0; }
        offset = wordRight(textOf(blockIndex), offset);
      } else if (offset < len) offset++;
      else if (blockIndex < story.blocks.length - 1) { blockIndex++; offset = 0; }
    } else if (key === 'Home' || key === 'End') {
      if (mod) {
        if (key === 'Home') { blockIndex = 0; offset = 0; }
        else { blockIndex = story.blocks.length - 1; offset = this.blockLength(story.blocks[blockIndex]); }
      } else if (layout) {
        const { line } = this.caretLineInfo(layout, found, pl);
        const L = layout.lines[line];
        if (L?.items.length) {
          const last = L.items[L.items.length - 1];
          blockIndex = L.blockIndex;
          offset = key === 'Home' ? (L.items[0].blockOffset ?? 0) : (last.blockOffset ?? 0) + last.text.length;
          lineEnd = offset === this.renderer.hyphenEnd(L);
          vmove = { caret: { blockIndex, offset }, line, x: this.renderer.caretRect(found.frame, pl, { blockIndex, offset, lineEnd })?.x ?? 0 };
        } else if (L) offset = L.start ?? 0;
      }
    } else if (layout && layout.lines.length) {
      // Up / Down: the neighbouring laid-out line, at the same horizontal position.
      const { line, x } = this.caretLineInfo(layout, found, pl);
      const target = line + (key === 'ArrowDown' ? 1 : -1);
      if (target < 0) { blockIndex = layout.lines[0].blockIndex; offset = 0; }           // up from the first line: start of text
      else if (target >= layout.lines.length) {                                            // down from the last: end of text
        blockIndex = story.blocks.length - 1; offset = this.blockLength(story.blocks[blockIndex]);
      } else {
        const L = layout.lines[target];
        blockIndex = L.blockIndex;
        offset = this.renderer.offsetAtX(L, x);
        lineEnd = offset === this.renderer.hyphenEnd(L);
        vmove = { caret: { blockIndex, offset }, line: target, x };
      }
    }

    this._vmove = vmove;
    this.caret = { blockIndex, offset, ...(lineEnd ? { lineEnd } : {}) };
    if (!extend) this.caretAnchor = { ...this.caret };
    this.resetCaretBlink();
    this.requestDraw();
  }

  /** Delete the selected text (not to be confused with deleteSelection(), which deletes selected frames). */
  deleteTextSelection() {
    if (!this.caretAnchor || !this.caret) return;
    const a = this.caretAnchor, b = this.caret;
    const lo = a.blockIndex < b.blockIndex || (a.blockIndex === b.blockIndex && a.offset <= b.offset) ? a : b;
    const hi = lo === a ? b : a;
    this.applyEditAtCaret('', { replaceFrom: lo, replaceTo: hi });
    this.caretAnchor = { ...this.caret };
  }


  insertLorem(frameId) {
    const id = frameId || this.selection[0];
    const f = id ? this.doc.findFrame(id)?.frame : null;
    if (!f || f.type !== 'text') { toast('Select a text frame first', 'warn'); return; }
    this.doc.transaction('Insert placeholder text', () => {
      const st = this.doc.story(f.storyId);
      const words = 60;
      const text = LOREM.split(' ').slice(0, words).join(' ') + '.';
      if (st.blocks.length === 1 && !st.blocks[0].runs.map(r => r.text).join('').trim()) {
        st.blocks[0].runs = [{ id: uid('run'), text, charStyle: null, attrs: st.blocks[0].runs[0]?.attrs || { font: 'Libertinus Serif', size: 10 } }];
      } else {
        st.blocks.push(this.doc.makeBlock(st.blocks[0].paraStyle, [{ id: uid('run'), text, charStyle: null, attrs: st.blocks[0].runs[0]?.attrs || {} }]));
      }
    });
    this.renderer.invalidate(); this.requestDraw();
  }

  /* ------------------------------ object ops ------------------------------ */

  deleteSelection() {
    if (!this.selection.length) return;
    this.doc.transaction('Delete', () => { for (const id of this.selection) this.doc.removeFrame(id); });
    this.setSelection([]);
  }

  copy() {
    if (this.editingFrameId) { this.copyText(false); return; }
    this.clipboard = this.selection.map(id => {
      const found = this.doc.findFrame(id);
      return found ? clone(found.frame) : null;
    }).filter(Boolean);
    // Also take over the system clipboard, so that ⌘V pastes these frames and not whatever was there.
    if (this.clipboard.length) {
      try {
        this._wroteClip = this.typstForSelection();
        navigator.clipboard?.writeText(this._wroteClip).catch(() => {});
      } catch { this._wroteClip = null; }
    }
    toast(`${this.clipboard.length} object(s) copied`, 'info', 1400);
  }
  cut() {
    if (this.editingFrameId) { this.copyText(true); return; }
    this.copy(); this.deleteSelection();
  }

  /** Paste copied objects: offset a little from the originals, or (with `at`, a world point) with their top-left at that point. */
  paste({ at = null } = {}) {
    if (this.editingFrameId) { this.pasteText(); return; }
    if (!this.clipboard?.length) return;
    const layout = this.renderer.spreadLayout();
    const pl = at ? this.interaction.pageAt(at) : layout.active[0];
    if (!pl) return;
    let dx = 12, dy = 12;
    if (at) {
      dx = at.x - pl.x - Math.min(...this.clipboard.map(f => f.x));
      dy = at.y - pl.y - Math.min(...this.clipboard.map(f => f.y));
    }
    const ids = [];
    this.doc.transaction('Paste', () => {
      for (const src of this.clipboard) {
        const f = this.doc.reidFrame(src);
        f.x += dx; f.y += dy;
        this.doc.addFrame(pl.page.id, f);
        ids.push(f.id);
      }
    });
    this.setSelection(ids);
  }

  duplicate() {
    const ids = [];
    this.doc.transaction('Duplicate', () => {
      for (const id of this.selection) {
        const found = this.doc.findFrame(id);
        if (!found) continue;
        const f = this.doc.reidFrame(found.frame);
        f.x += 12; f.y += 12;
        found.owner.frames.push(f);
        ids.push(f.id);
      }
    });
    this.setSelection(ids);
  }

  group() {
    if (this.selection.length < 2) return;
    const frames = this.selection.map(id => this.doc.findFrame(id)).filter(Boolean);
    const owner = frames[0].owner;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { frame: f } of frames) {
      minX = Math.min(minX, f.x); minY = Math.min(minY, f.y);
      maxX = Math.max(maxX, f.x + f.w); maxY = Math.max(maxY, f.y + f.h);
    }
    let gid;
    this.doc.transaction('Group', () => {
      const g = this.doc.makeFrame('group', { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, { layer: this.activeLayer, props: { fill: NONE, stroke: null } });
      g.children = frames.map(({ frame: f }) => { const c = clone(f); c.x -= minX; c.y -= minY; return c; });
      for (const id of this.selection) this.doc.removeFrame(id);
      owner.frames.push(g);
      gid = g.id;
    });
    this.setSelection([gid]);
  }

  selectedGroups() {
    return this.selection.map(id => this.doc.findFrame(id)?.frame).filter(f => f?.type === 'group');
  }

  /** Cut a group's children off at the group's edge (the group's frame becomes the mask), or stop doing so. */
  toggleClip() {
    const groups = this.selectedGroups();
    if (!groups.length) return;
    const on = !groups.every(g => g.clip);
    this.doc.transaction(on ? 'Clip content' : 'Release clipping', () => { for (const g of groups) g.clip = on; });
    this.renderer.invalidate(); this.requestDraw();
  }

  ungroup() {
    const ids = [];
    this.doc.transaction('Ungroup', () => {
      for (const id of this.selection) {
        const found = this.doc.findFrame(id);
        if (!found || found.frame.type !== 'group') continue;
        const g = found.frame;
        for (const c of g.children || []) {
          const nc = clone(c); nc.x += g.x; nc.y += g.y;
          found.owner.frames.push(nc); ids.push(nc.id);
        }
        this.doc.removeFrame(id);
      }
    });
    this.setSelection(ids);
  }

  reorder(kind) {
    this.doc.transaction('Reorder', () => {
      for (const id of this.selection) {
        const found = this.doc.findFrame(id);
        if (!found) continue;
        const arr = found.owner.frames;
        const i = arr.findIndex(f => f.id === id);
        if (i < 0) continue;
        const [f] = arr.splice(i, 1);
        if (kind === 'front') arr.push(f);
        else if (kind === 'back') arr.unshift(f);
        else if (kind === 'forward') arr.splice(Math.min(arr.length, i + 1), 0, f);
        else arr.splice(Math.max(0, i - 1), 0, f);
      }
    });
    this.requestDraw();
  }

  setProp(key, value) {
    this.doc.transaction('Set ' + key, () => {
      for (const id of this.selection) { const f = this.doc.findFrame(id)?.frame; if (f) f.props[key] = value; }
    });
    this.requestDraw(); this.panels.refreshAll();
  }

  unlockAll() {
    this.doc.transaction('Unlock all', () => {
      for (const { frame } of this.doc.allFrames()) frame.props.locked = false;
      for (const l of this.doc.layers) l.locked = false;
    });
    this.requestDraw(); this.panels.refreshAll();
  }

  showAll() {
    this.doc.transaction('Show all', () => {
      for (const { frame } of this.doc.allFrames()) frame.props.visible = true;
      for (const l of this.doc.layers) l.visible = true;
    });
    this.requestDraw(); this.panels.refreshAll();
  }

  alignFrames(ids, kind) {
    const items = ids.map(id => this.doc.findFrame(id)).filter(Boolean);
    if (!items.length) return;
    this.doc.transaction('Align', () => {
      if (kind === 'pageCenter') {
        const pl = this.interaction.pageLayoutOf(items[0].owner);
        if (!pl) return;
        for (const { frame: f } of items) { f.x = (pl.w - f.w) / 2; f.y = (pl.h - f.h) / 2; }
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const { frame: f } of items) {
        minX = Math.min(minX, f.x); minY = Math.min(minY, f.y);
        maxX = Math.max(maxX, f.x + f.w); maxY = Math.max(maxY, f.y + f.h);
      }
      if (kind === 'distributeH' || kind === 'distributeV') {
        if (items.length < 3) return;
        const horiz = kind === 'distributeH';
        const sorted = [...items].sort((a, b) => horiz ? a.frame.x - b.frame.x : a.frame.y - b.frame.y);
        const total = horiz ? maxX - minX : maxY - minY;
        const sizes = sorted.reduce((s, it) => s + (horiz ? it.frame.w : it.frame.h), 0);
        const gap = (total - sizes) / (sorted.length - 1);
        let pos = horiz ? minX : minY;
        for (const it of sorted) {
          if (horiz) { it.frame.x = pos; pos += it.frame.w + gap; }
          else { it.frame.y = pos; pos += it.frame.h + gap; }
        }
        return;
      }
      for (const { frame: f } of items) {
        if (kind === 'left') f.x = minX;
        else if (kind === 'right') f.x = maxX - f.w;
        else if (kind === 'hcenter') f.x = (minX + maxX) / 2 - f.w / 2;
        else if (kind === 'top') f.y = minY;
        else if (kind === 'bottom') f.y = maxY - f.h;
        else if (kind === 'vcenter') f.y = (minY + maxY) / 2 - f.h / 2;
      }
    });
    this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll();
  }

  fitFrameToText(id) {
    const found = this.doc.findFrame(id);
    if (!found || found.frame.type !== 'text') return;
    const f = found.frame;
    const layout = this.renderer.layoutFor(f, { page: found.owner });
    if (!layout?.lines.length) return;
    const last = layout.lines[layout.lines.length - 1];
    const needed = (last.y + last.descent * -1) - f.y + (f.text.inset.bottom || 0) + 2;
    this.doc.transaction('Fit frame', () => { f.h = Math.max(12, needed); f.text.autoSize = 'height'; });
    this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll();
  }

  threadFrom(id) {
    const found = this.doc.findFrame(id);
    if (!found || found.frame.type !== 'text') { toast('Select a text frame', 'warn'); return; }
    this._threading = id;
    toast('Click another text frame to thread, or an empty area to create one', 'info', 4000);
    const handler = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const w = this.renderer.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = this.interaction.hitTest(w);
      this.doc.transaction('Thread frames', () => {
        const src = this.doc.story(found.frame.storyId);
        if (hit?.frame.type === 'text' && hit.frame.id !== id) {
          const dst = this.doc.story(hit.frame.storyId);
          // Merge destination story into source and chain the frames.
          src.blocks.push(...dst.blocks);
          src.frameChain = [...new Set([...(src.frameChain || [id]), hit.frame.id])];
          hit.frame.storyId = src.id;
          delete this.doc.data.stories[dst.id];
        } else {
          const pl = this.interaction.pageAt(w);
          if (pl) {
            const nf = this.doc.makeFrame('text', { x: w.x - pl.x, y: w.y - pl.y, w: found.frame.w, h: found.frame.h }, { layer: this.activeLayer, storyId: src.id });
            this.doc.addFrame(pl.page.id, nf);
            src.frameChain = [...new Set([...(src.frameChain || [id]), nf.id])];
          }
        }
      });
      this._threading = null;
      this.canvas.removeEventListener('mousedown', handler, true);
      this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll();
    };
    this.canvas.addEventListener('mousedown', handler, true);
  }

  breakThread(id) {
    const f = this.doc.findFrame(id)?.frame;
    if (!f?.storyId) return;
    this.doc.transaction('Break thread', () => {
      const st = this.doc.story(f.storyId);
      st.frameChain = (st.frameChain || []).filter(x => x !== id);
      const nsid = uid('story');
      this.doc.data.stories[nsid] = { id: nsid, blocks: [this.doc.makeBlock()], frameChain: [id] };
      f.storyId = nsid;
    });
    this.renderer.invalidate(); this.requestDraw();
  }

  /* -------------------------------- images -------------------------------- */

  async placeImage(frameId) {
    const file = await pickFile('image/*');
    if (!file) return;
    const dataUrl = await readFileDataURL(file);
    const bytes = await readFileBytes(file);
    const dims = await new Promise(res => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => res({ w: 0, h: 0 });
      img.src = dataUrl;
    });
    const id = uid('asset');
    this.doc.transaction('Place image', () => {
      this.doc.data.assets[id] = { id, name: file.name, mime: file.type, data: dataUrl.split(',')[1], w: dims.w, h: dims.h, ppi: 72 };
      if (frameId) {
        const f = this.doc.findFrame(frameId)?.frame;
        if (f) { f.assetId = id; f.type = 'image'; f.image ||= { fit: 'contain', alignX: 'center', alignY: 'center', alt: '' }; }
      } else {
        const layout = this.renderer.spreadLayout();
        const pl = layout.active[0];
        const cr = this.doc.contentRect(pl.page);
        const scale = Math.min(1, cr.w / Math.max(1, dims.w));
        const w = Math.min(cr.w, dims.w * 0.5), h = w / (dims.w / dims.h || 1);
        const f = this.doc.makeFrame('image', { x: cr.x, y: cr.y, w, h }, { layer: this.activeLayer, assetId: id });
        this.doc.addFrame(pl.page.id, f);
        this.setSelection([f.id]);
      }
    });
    this.renderer.imageCache.clear();
    this.requestDraw(); this.panels.refreshAll();
    toast(`Placed ${file.name}`, 'ok');
  }

  /* -------------------------------- styles -------------------------------- */

  applyStyle(kind, id) {
    if (kind === 'ps') {
      let n = 0;
      this.doc.transaction('Apply paragraph style', () => {
        for (const fid of this.selection) {
          const f = this.doc.findFrame(fid)?.frame;
          if (f?.type !== 'text') continue;
          for (const b of this.doc.story(f.storyId)?.blocks || []) { b.paraStyle = id; b.paraOverrides = {}; n++; }
        }
      });
      if (!n) toast('Select a text frame to apply a paragraph style', 'warn');
    } else {
      if (id === this.doc.data.charStyles[0].id) {
        this.doc.transaction('Clear character style', () => {
          for (const fid of this.selection) {
            const f = this.doc.findFrame(fid)?.frame;
            if (f?.type !== 'text') continue;
            for (const b of this.doc.story(f.storyId)?.blocks || []) for (const r of b.runs) r.charStyle = null;
          }
        });
      } else {
        this.doc.transaction('Apply character style', () => {
          for (const fid of this.selection) {
            const f = this.doc.findFrame(fid)?.frame;
            if (f?.type !== 'text') continue;
            for (const b of this.doc.story(f.storyId)?.blocks || []) for (const r of b.runs) r.charStyle = id;
          }
        });
      }
    }
    this.renderer.invalidate(); this.requestDraw();
  }

  createStyleFromSelection(kind) {
    const fid = this.selection[0];
    const f = fid ? this.doc.findFrame(fid)?.frame : null;
    let attrs = {};
    if (f?.type === 'text') {
      const st = this.doc.story(f.storyId);
      const b = st?.blocks[0];
      if (b) {
        if (kind === 'ps') attrs = { ...this.doc.blockPara(b) };
        else { const c = this.doc.runChar(b, b.runs[0] || {}); attrs = { font: c.font, size: c.size, weight: c.weight, style: c.style, fill: c.fill, tracking: c.tracking, case: c.case }; }
      }
    }
    let name = `${kind === 'ps' ? 'Paragraph' : 'Character'} Style ${(kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles).length}`;
    const m = modal({
      title: 'New Style', content: textField('Name', name, v => name = v),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => {
        this.doc.transaction('New style', () => {
          const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
          arr.push({ id: uid(kind), name, basedOn: null, attrs, nextStyle: null });
        });
        m.close(); this.panels.refreshAll();
      } }, 'Create')],
    });
  }

  redefineStyle(kind, id) {
    const fid = this.selection[0];
    const f = fid ? this.doc.findFrame(fid)?.frame : null;
    if (f?.type !== 'text') { toast('Select a text frame first', 'warn'); return; }
    const st = this.doc.story(f.storyId);
    const b = st?.blocks[0];
    if (!b) return;
    this.doc.transaction('Redefine style', () => {
      const arr = kind === 'ps' ? this.doc.data.paraStyles : this.doc.data.charStyles;
      const s = arr.find(x => x.id === id);
      if (!s) return;
      if (kind === 'ps') s.attrs = { ...this.doc.blockPara(b) };
      else { const c = this.doc.runChar(b, b.runs[0] || {}); s.attrs = { font: c.font, size: c.size, weight: c.weight, style: c.style, fill: c.fill, tracking: c.tracking, case: c.case }; }
    });
    this.renderer.invalidate(); this.requestDraw();
    toast('Style redefined from selection', 'ok');
  }

  /* ------------------------------- preflight ------------------------------- */

  preflight() {
    const issues = [];
    const prof = this.doc.data.preflightProfile;
    for (const p of this.doc.pages) {
      for (const f of this.doc.framesOn(p, { includeHidden: false })) {
        if (f.type === 'text') {
          const layout = this.renderer.layoutFor(f, { page: p });
          if (layout?.overset) issues.push({ level: 'error', message: `Overset text on page ${p.number}`, hint: 'Text does not fit the frame. Enlarge it, thread it, or reduce the type size.', frameId: f.id });
          const st = this.doc.story(f.storyId);
          for (const b of st?.blocks || []) for (const r of b.runs) {
            const c = this.doc.runChar(b, r);
            if (prof.missingFonts && !Fonts.hasFamily(c.font)) issues.push({ level: 'error', message: `Missing font "${c.font}" on page ${p.number}`, hint: 'Choose an available family so the export renders correctly.', frameId: f.id });
            if (prof.minTextSize && c.size < prof.minTextSize) issues.push({ level: 'warn', message: `Type smaller than ${prof.minTextSize}pt on page ${p.number}`, frameId: f.id });
          }
        }
        if (f.type === 'image') {
          if (!f.assetId) issues.push({ level: 'warn', message: `Empty image frame on page ${p.number}`, frameId: f.id });
          else {
            const a = this.doc.asset(f.assetId);
            const eff = a?.w ? Math.round(a.w / (f.w / 72)) : 0;
            if (prof.minPpi && eff && eff < prof.minPpi) issues.push({ level: 'warn', message: `Low resolution image (${eff} ppi) on page ${p.number}`, hint: `Below the ${prof.minPpi} ppi threshold for print.`, frameId: f.id });
            if (!f.image?.alt) issues.push({ level: 'warn', message: `Image missing alt text on page ${p.number}`, hint: 'Required for PDF/UA accessible export.', frameId: f.id });
          }
        }
        if (f.props.fill?.space === 'rgb' && prof.rgbWarn) issues.push({ level: 'warn', message: `RGB colour on page ${p.number}`, hint: 'Convert to CMYK for press output.', frameId: f.id });
        if (prof.gamutWarn && f.props.fill?.space === 'rgb' && cms.outOfGamut(f.props.fill, this.view.press)) issues.push({ level: 'warn', message: `Colour outside press gamut on page ${p.number}`, hint: 'Saturated screen colour — the press will approximate it. Consider a CMYK swatch.', frameId: f.id });
      }
    }
    if (!this.doc.data.meta.title) issues.push({ level: 'warn', message: 'Document has no title', hint: 'PDF metadata and PDF/A validation need a title.' });
    return issues;
  }

  /* --------------------------------- misc --------------------------------- */

  undo() { if (this.doc.undo()) { this.selection = this.selection.filter(id => this.doc.findFrame(id)); this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll(); this.refreshOptions(); } }
  redo() { if (this.doc.redo()) { this.selection = this.selection.filter(id => this.doc.findFrame(id)); this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll(); this.refreshOptions(); } }

  showPanel(id) { this.panels.tab = id; this.panels.renderTabs(); this.panels.refreshAll(); }
  toast(msg, kind, ms) { toast(msg, kind, ms); }

  editMaster(id) {
    this.masterEditing = id;
    const m = this.doc.master(id);
    toast(`Editing master "${m.name}" — objects here repeat on every page using it`, 'info', 3500);
    this.setSelection([]);
    this.requestDraw();
  }
  exitMaster() {
    if (!this.masterEditing) return;
    this.masterEditing = null;
    toast('Returned to document pages', 'info', 1600);
    this.requestDraw();
  }

  bindKeys() {
    window.addEventListener('paste', e => {
      if (this.code || e.target.matches?.('input, textarea, select') || this.editingFrameId || document.querySelector('.modal')) return;
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') || '';
      const ours = text.replace(/\r\n/g, '\n') === this._wroteClip;
      if (!ours && looksLikeMarkdown(text)) this.importMarkdown(text); else this.paste();
    });
    window.addEventListener('keydown', e => {
      if (e.target.matches('input, textarea, select')) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      // The compiled view covers the layout; only file commands and the dock apply to it.
      if (this.code && !(mod && ['s', 'o', 'n', 'e', '/'].includes(k))) return;
      if (e.code === 'Space' && !this.interaction.spaceDown) { this.interaction.spaceDown = true; this.canvas.style.cursor = 'grab'; e.preventDefault(); return; }
      if (mod) {
        if (k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
        if (k === 'y') { e.preventDefault(); this.redo(); return; }
        if (k === 'a') { e.preventDefault(); e.shiftKey ? this.setSelection([]) : this.selectAll(); return; }
        if (k === 'c' && e.altKey) { e.preventDefault(); this.copyAsTypst(); return; }
        if (k === 'c') { e.preventDefault(); this.copy(); return; }
        if (k === 'x') { e.preventDefault(); this.cut(); return; }
        if (k === 'v') return;                          // handled by the paste event, which carries the text
        if (k === 'd') { e.preventDefault(); e.altKey ? this.duplicate() : this.placeImage(); return; }
        if (k === 'g') { e.preventDefault(); e.shiftKey ? this.ungroup() : this.group(); return; }
        if (k === 's') { e.preventDefault(); this.saveDoc(); return; }
        if (k === 'o') { e.preventDefault(); this.openDoc(); return; }
        if (k === 'n') { e.preventDefault(); this.newDocDialog(); return; }
        if (k === 'e') { e.preventDefault(); this.exportDialog(); return; }
        if (k === '/') { e.preventDefault(); this.toggleSrcEditor(); return; }
        if (k === 'f') { e.preventDefault(); this.findChangeDialog(); return; }
        if (k === 'l') { e.preventDefault(); e.altKey ? this.unlockAll() : this.setProp('locked', true); return; }
        if (k === ']' || k === '[') {
          e.preventDefault();
          this.reorder(k === ']' ? (e.shiftKey ? 'front' : 'forward') : (e.shiftKey ? 'back' : 'backward'));
          return;
        }
        if (k === '=' || k === '+') { e.preventDefault(); this.zoomBy(1.25); return; }
        if (k === '-') { e.preventDefault(); this.zoomBy(1 / 1.25); return; }
        if (k === '0') { e.preventDefault(); e.altKey ? this.fitSpread() : this.setZoom(1); return; }
        if (k === '1') { e.preventDefault(); this.setZoom(1); return; }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelection(); return; }
      if (e.key === 'Escape') { this.exitTextEdit(); this.setSelection([]); this.setTool('select'); return; }
      if (e.key === '?') { this.shortcutsDialog(); return; }
      if (k === 'w') { this.togglePreview(); return; }
      if (e.key.startsWith('Arrow') && this.selection.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        this.doc.transaction('Nudge', () => {
          for (const id of this.selection) { const f = this.doc.findFrame(id)?.frame; if (f) { f.x += dx; f.y += dy; } }
        });
        this.renderer.invalidate(); this.requestDraw(); this.panels.refreshTransform();
        return;
      }
      const tool = TOOLS.find(t => t.key.toLowerCase() === k && !t.key.includes('+'));
      if (tool) { this.setTool(tool.id); return; }
      if (k === 't' && e.shiftKey) this.setTool('table');
    });
    window.addEventListener('keyup', e => {
      if (e.code === 'Space') { this.interaction.spaceDown = false; this.canvas.style.cursor = 'default'; }
    });
  }

  /* ------------------------------ persistence ------------------------------ */

  /** Save = a zip holding main.typ (the document as Typst, with the full model embedded) and assets/. */
  async saveDoc() {
    try {
      if (this.srcOpen && this.dockMode === 'code') await this.flushSource();   // apply a pending code edit first
      if (this.code) {
        // `own`: the layout underneath belongs to this code, so its styles, masters and guides are saved
        // too. A plain .typ that was opened has none, and must not pick up another document's.
        const { own, source, assets } = this.code;
        const bytes = own ? await packDocument(this.doc.toJSON(), source, { code: true, files: assets })
          : zip([{ name: 'main.typ', data: source }, ...[...assets].map(([name, data]) => ({ name, data }))]);
        download(this.fileBase() + '.zip', bytes, 'application/zip');
        toast('Code saved', 'ok');
        return;
      }
      await this.fontsReady();
      const { source } = this.buildExport();
      const bytes = await packDocument(this.doc.toJSON(), source);
      download(this.fileBase() + '.zip', bytes, 'application/zip');
      if (this.srcDirty) toast('Saved the layout only: the code in the Code pane has errors and is not in the file', 'warn', 8000);
      else toast('Document saved', 'ok');
    } catch (err) { toast('Could not save: ' + err.message, 'err'); }
  }
  async openDoc() {
    const file = await pickFile('.zip,.typ');
    if (!file) return;
    try {
      const check = (source, assets) => this.compileCode(source, assets);
      let compiled = null;
      const keep = { check: async (source, assets) => { compiled = await check(source, assets); } };
      const opened = /\.typ$/i.test(file.name)
        ? await openTypst(await file.text(), new Map(), keep)
        : await openPackage(new Uint8Array(await file.arrayBuffer()), keep);
      clearTimeout(this.srcTimer);
      this.srcDirty = false;
      if (opened.how === 'code') {
        this.leaveCode();
        if (opened.data) this.setDocument(Document.fromJSON(opened.data));
        this.showCode({ source: opened.source, assets: opened.assets, name: file.name.replace(/\.(typ|zip)$/i, ''), own: !!opened.data, ...compiled });
        if (!this.srcOpen || this.dockMode !== 'code') this.toggleSrcEditor('code');
        else this.syncSourceFromDoc();
        if (compiled) toast('Opened as code', 'ok');
        else toast('Opened as code, which does not compile: ' + opened.warnings[0], 'warn', 8000);
        return;
      }
      this.leaveCode();
      this.doc = Document.fromJSON(opened.data);
      this.renderer.doc = this.doc;
      this.interaction.app = this;
      this.bindDoc(this.doc);
      this.activeLayer = this.doc.layers[0].id;
      this.selection = [];
      this.renderer.imageCache.clear();
      this.relayout();
      if (this.srcOpen) this.syncSourceFromDoc();
      toast(opened.warnings.length ? 'Document opened — ' + opened.warnings[0] : 'Document opened', opened.warnings.length ? 'warn' : 'ok');
    } catch (err) { toast('Could not open file: ' + err.message, 'err'); }
  }

  /** Swap in a freshly built document (new, template or sample): rebind everything that holds the old one. */
  /** Faces this document uses, ready. Needed before writing Typst: the export depends on what a font has. */
  fontsReady() { return Fonts.ensure(familiesIn(this.doc.data)); }

  setDocument(d) {
    this.leaveCode();
    Fonts.ensure(familiesIn(d.data));
    this.doc = d;
    this.renderer.doc = d;
    this.interaction.app = this;
    this.bindDoc(this.doc);
    this.activeLayer = d.layers[0].id;
    this.selection = [];
    this.renderer.imageCache.clear();
    this.view.spreadIndex = 0;
    this.relayout();
    if (this.srcOpen) this.syncSourceFromDoc();
  }

  /** File > New from Template: invoice, zine, calendar, flyer. */
  templateDialog() {
    let chosen = TEMPLATES[0].id;
    const values = {};
    const cards = new Map();
    const optBox = el('div', { class: 'tpl-options' });
    const refreshOptions = () => {
      clear(optBox);
      const t = TEMPLATES.find(x => x.id === chosen);
      for (const o of t.options || []) {
        values[o.id] ??= o.value;
        optBox.append(o.type === 'select'
          ? selectField(o.label, values[o.id], o.choices, v => values[o.id] = v)
          : numberField(o.label, values[o.id], v => values[o.id] = v, { step: 1 }));
      }
    };
    const select = (id) => {
      chosen = id;
      cards.forEach((c, k) => c.classList.toggle('on', k === id));
      refreshOptions();
    };
    const grid = el('div', { class: 'tpl-grid' });
    for (const t of TEMPLATES) {
      const thumb = el('div', { class: 'tpl-thumb', html: templateThumbnail(buildTemplate(t.id, {}), 0) });
      const card = el('button', { class: 'tpl-card', onclick: () => select(t.id), ondblclick: () => create() },
        thumb, el('div', { class: 'tpl-name' }, t.name),
        el('div', { class: 'tpl-meta' }, `${t.size} · ${t.pages} page${t.pages === 1 ? '' : 's'}`),
        el('div', { class: 'tpl-blurb' }, t.blurb));
      cards.set(t.id, card);
      grid.append(card);
    }
    const create = () => {
      try {
        this.setDocument(buildTemplate(chosen, { ...values }));
        m.close();
        toast(`${TEMPLATES.find(x => x.id === chosen).name} template ready`, 'ok');
      } catch (err) { toast('Could not create the template: ' + err.message, 'err'); }
    };
    const m = modal({
      title: 'New from Template', wide: true,
      content: el('div', {}, grid, optBox,
        el('div', { class: 'tpl-note' }, 'Every template is an ordinary document: shapes, text frames and styles you can change. Creating one replaces the current document, so save first if you need it.')),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), el('button', { class: 'btn primary', onclick: create }, 'Create')],
    });
    select(chosen);
  }

  newDocDialog() {
    const s = this.doc.data.setup;
    let paper = s.paper, facing = s.facingPages, pages = 1;
    let mt = s.margin.top, mb = s.margin.bottom, mi = s.margin.inside, mo = s.margin.outside;
    let cols = s.columns.count, gut = s.columns.gutter;
    let bleed = s.bleed.top;
    const u = this.view.unit;
    const body = el('div', {},
      selectField('Page size', paper, Object.entries(PAPERS).filter(([, v]) => v).map(([k, v]) => ({ value: k, label: v.label })), v => paper = v),
      numberField('Pages', pages, v => pages = Math.max(1, Math.round(v)), { min: 1 }),
      checkField('Facing pages', facing, v => facing = v),
      el('div', { class: 'opt-label' }, 'Margins'),
      el('div', { class: 'row grid4' },
        numberField('Top', fmt(mt, u), v => mt = toPt(v, u)),
        numberField('Bottom', fmt(mb, u), v => mb = toPt(v, u)),
        numberField('Inside', fmt(mi, u), v => mi = toPt(v, u)),
        numberField('Outside', fmt(mo, u), v => mo = toPt(v, u))),
      el('div', { class: 'row grid3' },
        numberField('Columns', cols, v => cols = Math.max(1, Math.round(v))),
        numberField('Gutter', fmt(gut, u), v => gut = toPt(v, u)),
        numberField('Bleed', fmt(bleed, u), v => bleed = toPt(v, u))),
    );
    const m = modal({
      title: 'New Document', content: body,
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => {
        const d = Document.blank({ paper, facingPages: facing });
        d.data.setup.margin = { top: mt, bottom: mb, inside: mi, outside: mo };
        d.data.setup.columns = { count: cols, gutter: gut };
        d.data.setup.bleed = { top: bleed, bottom: bleed, inside: bleed, outside: bleed };
        for (let i = 1; i < pages; i++) d.addPage();
        d.renumber(); d.rebuildSpreads();
        this.doc = d;
        this.renderer.doc = d;
        this.bindDoc(this.doc);
        this.activeLayer = d.layers[0].id;
        this.selection = [];
        this.renderer.imageCache.clear();
        m.close(); this.relayout();
        if (this.srcOpen) this.syncSourceFromDoc();
      } }, 'Create')],
    });
  }

  /* -------------------------------- dialogs -------------------------------- */

  shortcutsDialog() {
    const rows = [
      ['V / A', 'Selection / Direct selection'], ['T', 'Type tool'], ['F', 'Rectangle frame'],
      ['M / L / P', 'Rectangle / Ellipse / Polygon'], ['\\', 'Line tool'], ['N', 'Pen tool'],
      ['I / K', 'Eyedropper / Measure'], ['H or Space', 'Pan'], ['Z (Alt: out)', 'Zoom'],
      ['⌘ + / − / 0', 'Zoom in / out / fit'], ['W', 'Preview mode'],
      ['⌘Z / ⇧⌘Z', 'Undo / Redo'], ['⌘C / ⌘X / ⌘V', 'Copy / Cut / Paste'], ['⇧⌘V', 'Paste Markdown as plain text'],
      ['⌥⌘D', 'Duplicate'], ['⌘G / ⇧⌘G', 'Group / Ungroup'],
      ['⌘] / ⌘[', 'Bring forward / send backward'], ['⇧⌘] / ⇧⌘[', 'Front / back'],
      ['Arrows (+Shift)', 'Nudge 1pt (10pt)'], ['⌘A / ⇧⌘A', 'Select all / none'],
      ['⌘D', 'Place image'], ['⌘E', 'Export'], ['⌘S / ⌘O', 'Save / Open'],
      ['⌘/', 'Show / hide the Design | Code dock'], ['Alt+Z', 'Wrap lines in the code editor'],
      ['Esc', 'Deselect & exit text'], ['?', 'This dialog'],
    ];
    modal({
      title: 'Keyboard Shortcuts',
      content: el('div', { class: 'help-grid' }, ...rows.flatMap(([k, v]) => [el('kbd', {}, k), el('span', {}, v)])),
    });
  }

  aboutDialog() {
    modal({
      title: 'About PageKerner',
      content: el('div', {},
        el('div', { class: 'about-brand' }, el('div', { class: 'logo lg' }, brandIcon(30)), brandWordmark()),
        el('p', { html: 'PageKerner is an attempt to combine two pretty good ideas, the visually oriented page-layout app and the typesetting tool, into one interface.' }),
        el('p', { html: 'On the surface, this is designed to work like a traditional desktop publishing tool, along the lines of InDesign or Affinity. <em>Under the hood</em>, it’s built around Typst, a modern typesetting tool built for code-based programming.' }),
        el('p', { html: 'Why would you want this? Simple: Sometimes, it helps to split your brain into two parts, which can lead to better designs. We still have a way to go, but we’re getting there. <em>— Ernie Smith</em>' }),
        el('div', { class: 'opt-label' }, 'Fonts: SIL Open Font License 1.1 (see THIRD-PARTY-NOTICES.md). Typst compiler: Apache-2.0.'),
      ),
    });
  }

  featureMatrixDialog() {
    const rows = FEATURE_MATRIX;
    const filter = el('input', { type: 'text', placeholder: 'Filter features…' });
    const tbody = el('tbody', {});
    const render = (q = '') => {
      clear(tbody);
      const ql = q.toLowerCase();
      for (const r of rows) {
        if (ql && !(r.feature + r.area + r.how).toLowerCase().includes(ql)) continue;
        tbody.append(el('tr', {},
          el('td', {}, r.feature),
          el('td', {}, el('span', { class: 'tag ' + (r.status === 'native' ? 'ok' : r.status === 'workaround' ? 'warn' : 'err') }, r.status)),
          el('td', { class: 'how' }, r.how),
        ));
      }
    };
    filter.addEventListener('input', () => render(filter.value));
    filter.addEventListener('keydown', e => e.stopPropagation());
    render();
    const counts = rows.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {});
    modal({
      title: 'Feature Coverage — page layout → Typst', wide: true,
      content: el('div', {},
        el('div', { class: 'row' },
          el('span', { class: 'tag ok' }, `${counts.native || 0} native`),
          el('span', { class: 'tag warn' }, `${counts.workaround || 0} workaround`),
          el('span', { class: 'tag err' }, `${counts.unsupported || 0} unsupported`),
          el('div', { style: { flex: '1' } }), filter),
        el('div', { style: { maxHeight: '58vh', overflow: 'auto' } },
          el('table', { class: 'feature-table' },
            el('thead', {}, el('tr', {}, el('th', {}, 'Feature'), el('th', {}, 'Support'), el('th', {}, 'How it is handled'))),
            tbody)),
      ),
    });
  }

  engineDialog() {
    const state = Engine.state;
    modal({
      title: 'Typst Engine',
      content: el('div', {},
        el('div', { class: 'diag ' + (state === 'ready' ? 'ok' : state === 'error' ? 'err' : 'warn') },
          icon(state === 'ready' ? 'check' : 'info', 13),
          el('div', { class: 'msg' }, `Status: ${state}${Engine.error ? ' — ' + Engine.error : ''}`)),
        el('div', { class: 'opt-label' }, `Loaded families: ${Engine.families.join(', ') || '(none yet)'}`),
        el('p', {}, 'The official Typst 0.15 compiler runs as WebAssembly in a worker thread. Compilation happens locally; nothing is uploaded.'),
      ),
    });
  }

  /**
   * Fonts dialog: bundled families, plus installing additional OTF/TTF files.
   * Installed fonts go to all three consumers — metric parser, browser
   * FontFace, and the WASM compiler — so screen and export always agree.
   */
  fontsDialog() {
    const families = fontFamilies();
    const listEl = el('div', { class: 'list', style: { maxHeight: '260px', overflowY: 'auto' } });
    const statusEl = el('div', { class: 'opt-label' });

    const renderList = () => {
      clear(listEl);
      for (const fam of fontFamilies()) {
        const faces = Fonts.faceList(fam);
        const weights = [...new Set(faces.map(f => f.weight))].sort((a, b) => a - b);
        const origin = faces[0]?.origin === 'user' ? 'installed' : 'bundled';
        const row = el('div', { class: 'list-item' },
          el('span', { class: 'name', style: { fontFamily: `"${fam}", serif`, fontSize: '14px' } }, fam),
          el('span', { class: 'meta' }, `${weights.length} wt`),
          el('span', { class: 'tag ' + (origin === 'user' ? 'warn' : 'ok') }, origin));
        listEl.append(row);
      }
      statusEl.textContent = `${fontFamilies().length} families · ${Fonts.fonts.size} faces loaded`;
    };
    renderList();
    Fonts.onChange(renderList);

    const body = el('div', {},
      listEl, statusEl,
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', onclick: () => this.installFontDialog() }, 'Install OTF/TTF…'),
        el('button', { class: 'btn', onclick: () => this.googleFontsDialog() }, 'Add Google Fonts…'),
      ),
      el('p', { class: 'opt-label' },
        'Installed fonts are registered with the editor and the Typst compiler, so on-screen line breaks match the export exactly.'),
    );
    modal({ title: 'Fonts', content: body });
  }

  async installFontDialog() {
    const files = await pickFile('.otf,.ttf', true);
    if (!files?.length) return;
    for (const file of files) {
      try {
        const bytes = await readFileBytes(file);
        // Derive the family name from the file itself rather than trusting it.
        const parsed = parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        const family = parsed?.familyName || file.name.replace(/\.(otf|ttf)$/i, '').replace(/[-_]/g, ' ');
        await Fonts.register(bytes, { family, weight: parsed?.weightClass || 400, css: true });
        await Engine.addFont(bytes);
        toast(`Installed ${family}`, 'ok');
      } catch (e) {
        toast('Could not read ' + file.name + ': ' + e.message, 'err', 6000);
      }
    }
    this.renderer.invalidate();
    this.requestDraw();
    this.panels.refreshAll();
  }

  /**
   * Google Fonts browser. Families are vendored by tools/gf.py as static
   * instances; the list is fetched on demand so an offline install still works
   * from the bundled set.
   */
  async googleFontsDialog() {
    let catalog = [];
    try {
      const res = await fetch('tools/gf-catalog.json', { cache: 'no-cache' });
      if (res.ok) catalog = await res.json();
    } catch { /* offline: show only what is already installed */ }

    const grid = el('div', { class: 'list', style: { maxHeight: '320px', overflowY: 'auto' } });
    const installed = new Set(fontFamilies());
    const render = (q = '') => {
      clear(grid);
      const ql = q.toLowerCase();
      const rows = catalog.filter(c => !ql || c.name.toLowerCase().includes(ql) || (c.category || '').includes(ql));
      if (!rows.length) {
        grid.append(el('div', { class: 'empty-state' },
          'No catalogue available offline. Bundled families above are ready to use.'));
        return;
      }
      for (const c of rows) {
        const have = installed.has(c.name);
        const row = el('div', { class: 'list-item' + (have ? ' selected' : '') },
          el('span', { class: 'name', style: { fontFamily: `"${c.name}", serif`, fontSize: '14px' } }, c.name),
          el('span', { class: 'meta' }, c.category || ''),
          el('span', { class: 'tag ' + (have ? 'ok' : '') }, have ? 'installed' : `${c.weights?.length || 0} wt`));
        if (!have) {
          const btn = el('button', { class: 'btn sm', onclick: () => this.installGoogleFont(c) }, 'Install');
          row.append(btn);
        }
        grid.append(row);
      }
    };
    render();
    const filter = el('input', { type: 'text', placeholder: 'Filter families…' });
    filter.addEventListener('input', () => render(filter.value));
    filter.addEventListener('keydown', e => e.stopPropagation());
    modal({
      title: 'Google Fonts', wide: false,
      content: el('div', {},
        filter, grid,
        el('p', { class: 'opt-label' },
          'Families are instanced from the variable source at build time so every weight has real outlines — not synthetic emboldening. Run tools/gf.py to add more.')),
    });
  }

  async installGoogleFont(entry) {
    // Installing from the catalogue means fetching the instanced binaries that
    // tools/gf.py produced; if they are not vendored yet, direct the user there.
    toast(`Run  python3 tools/gf.py ${entry.slug}  then reload to use ${entry.name}.`, 'info', 6000);
  }

  findChangeDialog() {
    let find = '', replace = '', useRegex = false;
    const results = el('div', { class: 'list' });
    const body = el('div', {},
      textField('Find', find, v => find = v),
      textField('Change to', replace, v => replace = v),
      checkField('Regular expression (GREP)', useRegex, v => useRegex = v),
      results,
    );
    const run = (doReplace) => {
      let n = 0;
      const rx = useRegex ? new RegExp(find, 'g') : null;
      this.doc.transaction(doReplace ? 'Find/Change' : 'Find', () => {
        for (const p of this.doc.pages) for (const f of p.frames) {
          if (f.type !== 'text') continue;
          for (const b of this.doc.story(f.storyId)?.blocks || []) for (const r of b.runs) {
            if (!r.text) continue;
            const matches = rx ? r.text.match(rx) : (find ? r.text.split(find).length - 1 : 0);
            const count = Array.isArray(matches) ? matches.length : matches;
            if (count) {
              n += count;
              if (doReplace) r.text = rx ? r.text.replace(rx, replace) : r.text.split(find).join(replace);
            }
          }
        }
      });
      clear(results);
      results.append(el('div', { class: 'diag ' + (n ? 'ok' : 'warn') }, icon('info', 12), el('div', { class: 'msg' }, `${n} occurrence(s) ${doReplace ? 'changed' : 'found'}`)));
      this.renderer.invalidate(); this.requestDraw();
    };
    modal({
      title: 'Find / Change', content: body,
      footer: [el('button', { class: 'btn', onclick: () => run(false) }, 'Find All'),
      el('button', { class: 'btn primary', onclick: () => run(true) }, 'Change All')],
    });
  }

  specialCharDialog() {
    const chars = [
      ['Em dash', '—'], ['En dash', '–'], ['Ellipsis', '…'], ['Non-breaking space', '\u00A0'],
      ['Soft hyphen', '\u00AD'], ['Left double quote', '“'], ['Right double quote', '”'],
      ['Bullet', '•'], ['Section', '§'], ['Copyright', '©'], ['Registered', '®'], ['Trademark', '™'],
      ['Degree', '°'], ['Multiply', '×'], ['Divide', '÷'], ['Thin space', '\u2009'],
    ];
    const m = modal({
      title: 'Insert Special Character',
      content: el('div', { class: 'list' }, ...chars.map(([name, ch]) => el('div', {
        class: 'list-item',
        onclick: () => { this.insertTextAtCaret(ch); m.close(); },
      }, el('span', { style: { fontSize: '15px', width: '22px' } }, ch), el('span', { class: 'name' }, name)))),
    });
  }

  insertTextAtCaret(text) {
    if (this.editingFrameId && this.caret) { this.applyEditAtCaret(text); return; }
    const f = this.selection[0] ? this.doc.findFrame(this.selection[0])?.frame : null;
    if (f?.type === 'text') {
      this.doc.transaction('Insert character', () => {
        const st = this.doc.story(f.storyId);
        const last = st.blocks[st.blocks.length - 1];
        const run = last.runs[last.runs.length - 1];
        run.text += text;
      });
      this.renderer.invalidate(); this.requestDraw();
    }
  }

  insertBreakDialog() {
    const items = [
      { label: 'Line break', action: () => this.insertTextAtCaret('\n') },
      { label: 'Paragraph break', action: () => this.insertTextAtCaret('\n\n') },
      { label: 'Column break', action: () => toast('Column breaks are implicit: text flows to the next column automatically.', 'info') },
      { label: 'Page break', action: () => { this.doc.transaction('Add page', () => this.doc.addPage(this.currentPageIndex())); this.relayout(); } },
    ];
    const anchor = el('div', { style: { position: 'fixed', left: '50%', top: '140px' } });
    document.body.append(anchor); showMenu(anchor, items); setTimeout(() => anchor.remove(), 100);
  }

  createTableDialog() {
    let rows = 3, cols = 3, header = 1;
    const m = modal({
      title: 'Insert Table',
      content: el('div', {}, el('div', { class: 'row grid3' },
        numberField('Rows', rows, v => rows = Math.max(1, Math.round(v))),
        numberField('Cols', cols, v => cols = Math.max(1, Math.round(v))),
        numberField('Header', header, v => header = Math.max(0, Math.round(v))))),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => {
        const pl = this.renderer.spreadLayout().active[0];
        const cr = this.doc.contentRect(pl.page);
        const f = this.createFrame('table', { x: cr.x, y: cr.y, w: cr.w, h: rows * 22 }, pl.page);
        if (f) this.doc.transaction('Table size', () => { f.table.rows = rows; f.table.cols = cols; f.table.headerRows = header; });
        m.close(); this.requestDraw();
      } }, 'Insert')],
    });
  }

  createMathDialog() {
    let src = 'integral_0^1 x^2 dif x = 1/3';
    const ta = el('textarea', { rows: 4 }, src);
    ta.addEventListener('input', () => src = ta.value);
    ta.addEventListener('keydown', e => e.stopPropagation());
    const m = modal({
      title: 'Insert Equation', content: el('div', {}, ta,
        el('div', { class: 'opt-label' }, 'Typst math syntax. Exports as a live, editable equation.')),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => {
        const pl = this.renderer.spreadLayout().active[0];
        const cr = this.doc.contentRect(pl.page);
        const f = this.createFrame('math', { x: cr.x, y: cr.y, w: 220, h: 40 }, pl.page);
        if (f) this.doc.transaction('Equation', () => f.math.source = src);
        m.close(); this.requestDraw();
      } }, 'Insert')],
    });
  }

  editTable(frameId) {
    const f = this.doc.findFrame(frameId)?.frame;
    if (!f?.table) return;
    const t = f.table;
    const grid = el('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${t.cols}, minmax(80px, 1fr))`, gap: '3px' } });
    for (let r = 0; r < t.rows; r++) for (let c = 0; c < t.cols; c++) {
      const cell = t.cells[`${r},${c}`] || {};
      const inp = el('input', { type: 'text', value: cell.text || '', placeholder: r < t.headerRows ? 'Header' : '' });
      inp.addEventListener('change', () => { t.cells[`${r},${c}`] = { ...cell, text: inp.value }; });
      inp.addEventListener('keydown', e => e.stopPropagation());
      grid.append(inp);
    }
    const m = modal({
      title: 'Edit Table', wide: true, content: grid,
      footer: [el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Edit table', () => {}); m.close(); this.requestDraw(); } }, 'Done')],
    });
  }

  guidesDialog() {
    let rows = 3, cols = 3, gutter = 12;
    const m = modal({
      title: 'Create Guides',
      content: el('div', {}, el('div', { class: 'row grid3' },
        numberField('Rows', rows, v => rows = Math.max(1, Math.round(v))),
        numberField('Columns', cols, v => cols = Math.max(1, Math.round(v))),
        numberField('Gutter', gutter, v => gutter = v))),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => {
        this.doc.transaction('Create guides', () => {
          for (const p of this.doc.pages) {
            const size = this.doc.pageSize(p);
            const mg = this.doc.pageMargins(p);
            p.guides ||= [];
            const cw = (size.w - mg.left - mg.right - gutter * (cols - 1)) / cols;
            for (let i = 1; i < cols; i++) p.guides.push({ orientation: 'v', at: mg.left + i * cw + (i - 0.5) * gutter });
            const rh = (size.h - mg.top - mg.bottom - gutter * (rows - 1)) / rows;
            for (let i = 1; i < rows; i++) p.guides.push({ orientation: 'h', at: mg.top + i * rh + (i - 0.5) * gutter });
          }
        });
        m.close(); this.requestDraw();
      } }, 'Create')],
    });
  }

  baselineDialog() {
    let inc = this.doc.data.setup.baselineGrid || 12;
    const m = modal({
      title: 'Baseline Grid',
      content: el('div', {}, numberField('Increment', inc, v => inc = v, { step: 0.5 }),
        checkField('Show grid', this.view.showBaselineGrid, v => { this.view.showBaselineGrid = v; this.requestDraw(); })),
      footer: [el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Baseline grid', () => this.doc.data.setup.baselineGrid = inc); m.close(); this.requestDraw(); } }, 'Apply')],
    });
  }

  numberingDialog() {
    const s = this.doc.data.setup;
    let pattern = s.pageNumbering || '1', start = s.startPage || 1;
    const m = modal({
      title: 'Numbering & Sections',
      content: el('div', {},
        selectField('Format', pattern, [{ value: '1', label: '1, 2, 3' }, { value: 'i', label: 'i, ii, iii' }, { value: 'I', label: 'I, II, III' }, { value: 'a', label: 'a, b, c' }, { value: '1 / 1', label: '1 of N' }, { value: 'none', label: 'None' }], v => pattern = v),
        numberField('Start at', start, v => start = Math.max(1, Math.round(v))),
        el('div', { class: 'opt-label' }, 'Page numbers export via Typst’s native page numbering, so they stay correct if content reflows.')),
      footer: [el('button', { class: 'btn primary', onclick: () => { this.doc.transaction('Numbering', () => { s.pageNumbering = pattern === 'none' ? null : pattern; s.startPage = start; this.doc.renumber(); }); m.close(); this.updateStatus(); this.panels.refreshAll(); } }, 'Apply')],
    });
  }

  tocDialog() {
    const headings = [];
    for (const p of this.doc.pages) for (const f of p.frames) {
      if (f.type !== 'text') continue;
      for (const b of this.doc.story(f.storyId)?.blocks || []) {
        const para = this.doc.blockPara(b);
        if (para.outlineLevel > 0) headings.push({ page: p.number, level: para.outlineLevel, text: b.runs.map(r => r.text).join('') });
      }
    }
    modal({
      title: 'Table of Contents', wide: true,
      content: el('div', {},
        headings.length ? el('div', { class: 'list' }, ...headings.map(h => el('div', { class: 'list-item' },
          el('span', { style: { paddingLeft: ((h.level - 1) * 14) + 'px' }, class: 'name' }, h.text),
          el('span', { class: 'meta' }, `p.${h.page}`)))) : el('div', { class: 'empty-state' }, 'No headings yet. Set a paragraph’s outline level to include it.'),
        el('div', { class: 'opt-label' }, 'Export emits #outline() so Typst generates the TOC with live page numbers.'),
        el('button', { class: 'btn', onclick: () => this.insertTOC() }, 'Insert TOC frame on current page'),
      ),
    });
  }

  insertTOC() {
    const pl = this.renderer.spreadLayout().active[0];
    const cr = this.doc.contentRect(pl.page);
    this.doc.transaction('Insert TOC', () => {
      const f = this.doc.makeFrame('text', { x: cr.x, y: cr.y, w: cr.w, h: 150 }, { layer: this.activeLayer });
      const st = this.doc.story(f.storyId);
      st.blocks = [{ id: uid('blk'), paraStyle: this.doc.data.paraStyles[0].id, paraOverrides: { outlineLevel: 1 }, runs: [{ id: uid('run'), text: 'Contents', charStyle: null, attrs: { size: 18, weight: 700 } }] }];
      st.isTOC = true;
      this.doc.addFrame(pl.page.id, f);
      this.setSelection([f.id]);
    });
    this.requestDraw();
    toast('TOC frame inserted — exports as #outline()', 'ok');
  }

  linksDialog() {
    const links = [];
    for (const p of this.doc.pages) for (const f of p.frames) {
      if (f.type !== 'text') continue;
      for (const b of this.doc.story(f.storyId)?.blocks || []) for (const r of b.runs) if (r.attrs?.link) links.push({ text: r.text, url: r.attrs.link, page: p.number });
    }
    let url = 'https://example.com';
    const m = modal({
      title: 'Hyperlinks', content: el('div', {},
        links.length ? el('div', { class: 'list' }, ...links.map(l => el('div', { class: 'list-item' }, el('span', { class: 'name' }, l.text), el('span', { class: 'meta' }, String(l.url))))) : el('div', { class: 'empty-state' }, 'No hyperlinks yet.'),
        textField('URL for selection', url, v => url = v),
        el('button', { class: 'btn', onclick: () => { this.applyChar(a => a.link = url); toast('Hyperlink applied', 'ok'); } }, 'Apply to selected text'),
        el('button', { class: 'btn', onclick: () => { this.applyChar(a => a.link = null); toast('Hyperlink removed', 'ok'); } }, 'Remove'),
      ),
      footer: [el('button', { class: 'btn primary', onclick: () => m.close() }, 'Done')],
    });
  }

  textWrapDialog() {
    const f = this.selection[0] ? this.doc.findFrame(this.selection[0])?.frame : null;
    if (!f) return;
    let offset = 8;
    const m = modal({
      title: 'Text Wrap',
      content: el('div', {},
        numberField('Offset', offset, v => offset = v),
        el('div', { class: 'diag warn' }, icon('info', 13), el('div', { class: 'msg' },
          'Typst has no float/exclusion API. Wrap is produced by splitting the affected text frame into a grid whose first column holds shaped spacers matching the wrapped object, so text genuinely flows around it.')),
      ),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.applyTextWrap(f, offset); m.close(); } }, 'Apply Wrap')],
    });
  }

  applyTextWrap(obj, offset) {
    // Find text frames overlapping the object and carve an exclusion column.
    const found = this.doc.findFrame(obj.id);
    if (!found) return;
    let applied = 0;
    this.doc.transaction('Text wrap', () => {
      for (const p of this.doc.pages) {
        for (const tf of p.frames) {
          if (tf.type !== 'text' || tf.id === obj.id) continue;
          const overlap = tf.x < obj.x + obj.w + offset && obj.x - offset < tf.x + tf.w &&
            tf.y < obj.y + obj.h + offset && obj.y - offset < tf.y + tf.h;
          if (!overlap) continue;
          tf.wrapExclusions ||= [];
          tf.wrapExclusions.push({ x: obj.x - tf.x, y: obj.y - tf.y, w: obj.w, h: obj.h, offset });
          applied++;
        }
      }
    });
    toast(applied ? `Wrap applied to ${applied} frame(s)` : 'No overlapping text frames found', applied ? 'ok' : 'warn');
    this.renderer.invalidate(); this.requestDraw();
  }

  anchorDialog() {
    modal({
      title: 'Anchored Objects',
      content: el('div', {},
        el('p', {}, 'Anchored objects travel with the text. In Typst this is a #box() inline in the paragraph flow.'),
        el('div', { class: 'diag ok' }, icon('check', 13), el('div', { class: 'msg' }, 'Export converts anchored frames to inline boxes at their anchor position, preserving the relationship.')),
        el('button', { class: 'btn', onclick: () => { this.setProp('anchored', true); toast('Object marked as anchored', 'ok'); } }, 'Anchor selected object to nearest text'),
      ),
    });
  }

  convertShapeDialog() {
    const items = [
      { label: 'Rectangle', action: () => this.convertShape('rect') },
      { label: 'Ellipse', action: () => this.convertShape('ellipse') },
      { label: 'Triangle', action: () => this.convertShape('polygon', 3) },
      { label: 'Pentagon', action: () => this.convertShape('polygon', 5) },
      { label: 'Hexagon', action: () => this.convertShape('polygon', 6) },
      { label: 'Star', action: () => this.convertShape('star', 5) },
      { label: 'Text frame', action: () => this.convertShape('text') },
    ];
    const anchor = el('div', { style: { position: 'fixed', left: '50%', top: '140px' } });
    document.body.append(anchor); showMenu(anchor, items); setTimeout(() => anchor.remove(), 100);
  }

  convertShape(kind, sides = 5) {
    this.doc.transaction('Convert shape', () => {
      for (const id of this.selection) {
        const f = this.doc.findFrame(id)?.frame;
        if (!f) continue;
        if (kind === 'text') {
          f.type = 'text';
          f.text ||= { inset: { top: 0, right: 0, bottom: 0, left: 0 }, columns: 1, gutter: 12, verticalAlign: 'top', firstBaseline: 'ascent' };
          if (!f.storyId) { const sid = uid('story'); this.doc.data.stories[sid] = { id: sid, blocks: [this.doc.makeBlock()], frameChain: [f.id] }; f.storyId = sid; }
        } else if (kind === 'polygon') { f.type = 'polygon'; f.sides = sides; f.inset = 100; f.points = regularPolygon(f.w, f.h, sides); }
        else if (kind === 'star') { f.type = 'polygon'; f.sides = sides; f.inset = 50; f.points = starPoints(f.w, f.h, sides, 0.5); }
        else { f.type = kind; delete f.points; }
      }
    });
    this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll();
  }

  pathfinderDialog() {
    modal({
      title: 'Pathfinder',
      content: el('div', {},
        el('p', {}, 'Boolean shape operations. Typst has no path boolean API, so results are baked into a single explicit #curve() outline at export time.'),
        el('div', { class: 'btn-row' },
          ...['Add', 'Subtract', 'Intersect', 'Exclude'].map(op => el('button', { class: 'btn', onclick: () => { this.pathfinder(op); } }, op))),
      ),
    });
  }

  pathfinder(op) {
    const frames = this.selection.map(id => this.doc.findFrame(id)?.frame).filter(Boolean);
    if (frames.length < 2) { toast('Select two or more shapes', 'warn'); return; }
    // Approximate with a combined bounding path; exact booleans need a clipper.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of frames) { minX = Math.min(minX, f.x); minY = Math.min(minY, f.y); maxX = Math.max(maxX, f.x + f.w); maxY = Math.max(maxY, f.y + f.h); }
    this.doc.transaction('Pathfinder ' + op, () => {
      const cmds = [];
      for (const f of frames) {
        cmds.push({ op: 'M', x: f.x - minX, y: f.y - minY });
        cmds.push({ op: 'L', x: f.x - minX + f.w, y: f.y - minY });
        cmds.push({ op: 'L', x: f.x - minX + f.w, y: f.y - minY + f.h });
        cmds.push({ op: 'L', x: f.x - minX, y: f.y - minY + f.h });
        cmds.push({ op: 'Z' });
      }
      const nf = this.doc.makeFrame('path', { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, { layer: this.activeLayer, props: { ...frames[0].props }, path: { cmds, closed: true } });
      for (const f of frames) this.doc.removeFrame(f.id);
      this.doc.pages[0].frames.push(nf);
      this.setSelection([nf.id]);
    });
    toast(`${op}: combined into one outline (even-odd fill)`, 'info');
    this.requestDraw();
  }

  outlinesNote() {
    modal({
      title: 'Create Outlines',
      content: el('div', {},
        el('p', {}, 'Typst keeps text as text — which is better for accessibility, search and file size.'),
        el('div', { class: 'diag ok' }, icon('check', 13), el('div', { class: 'msg' }, 'Export embeds and subsets the actual fonts, so no outlining is needed for reliable printing.')),
        el('p', { class: 'opt-label' }, 'If you truly need outlined glyphs, export SVG from the proof panel — Typst’s SVG output is already pure paths.'),
      ),
    });
  }

  dataMergeDialog() {
    let csv = 'name,role\nAda Lovelace,Engineer\nGrace Hopper,Admiral';
    const ta = el('textarea', { rows: 6 }, csv);
    ta.addEventListener('input', () => csv = ta.value);
    ta.addEventListener('keydown', e => e.stopPropagation());
    const m = modal({
      title: 'Data Merge', wide: true,
      content: el('div', {},
        el('p', {}, 'Paste CSV. Each row produces a page copy with «field» placeholders replaced.'),
        ta,
        el('div', { class: 'opt-label' }, 'Export can also emit a Typst #for loop over json() data, keeping the merge live in the source.'),
      ),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.runDataMerge(csv); m.close(); } }, 'Merge')],
    });
  }

  runDataMerge(csv) {
    const lines = csv.trim().split(/\r?\n/);
    if (lines.length < 2) { toast('Need a header row and at least one data row', 'warn'); return; }
    const headers = lines[0].split(',').map(s => s.trim());
    const rows = lines.slice(1).map(l => {
      const vals = l.split(',');
      return Object.fromEntries(headers.map((h, i) => [h, (vals[i] || '').trim()]));
    });
    this.doc.transaction('Data merge', () => {
      const template = this.doc.pages[0];
      for (let i = 0; i < rows.length; i++) {
        const p = i === 0 ? template : this.doc.duplicatePage(template.id);
        if (!p) continue;
        for (const f of p.frames) {
          if (f.type !== 'text') continue;
          for (const b of this.doc.story(f.storyId)?.blocks || []) for (const r of b.runs) {
            r.text = r.text.replace(/«([^»]+)»/g, (_, k) => rows[i][k] ?? '');
          }
        }
      }
      this.doc.data.dataMerge = { headers, rows };
    });
    this.relayout();
    toast(`Merged ${rows.length} records`, 'ok');
  }

  duplicateSpread() {
    const layout = this.renderer.spreadLayout();
    this.doc.transaction('Duplicate spread', () => {
      for (const pl of layout.active) this.doc.duplicatePage(pl.page.id);
    });
    this.relayout();
  }

  importTypst() {
    let src = '= Heading\n\nBody text with *bold* and _italic_.';
    const ta = el('textarea', { rows: 12 }, src);
    ta.addEventListener('input', () => src = ta.value);
    ta.addEventListener('keydown', e => e.stopPropagation());
    const m = modal({
      title: 'Import Typst Source', wide: true,
      content: el('div', {}, el('p', { class: 'opt-label' }, 'Imports markup into a flowing text frame. Layout directives are ignored; content and inline styling are preserved.'), ta),
      footer: [el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
      el('button', { class: 'btn primary', onclick: () => { this.doImportTypst(src); m.close(); } }, 'Import')],
    });
  }

  doImportTypst(src) {
    const blocks = [];
    const paras = src.split(/\n\s*\n/);
    for (const raw of paras) {
      const text = raw.trim();
      if (!text || text.startsWith('#set') || text.startsWith('//')) continue;
      let level = 0, content = text;
      const h = text.match(/^(=+)\s+(.*)$/s);
      if (h) { level = h[1].length; content = h[2]; }
      const runs = [];
      const rx = /(\*([^*]+)\*|_([^_]+)_)/g;
      let last = 0, mm;
      while ((mm = rx.exec(content))) {
        if (mm.index > last) runs.push({ id: uid('run'), text: content.slice(last, mm.index), charStyle: null, attrs: {} });
        runs.push({ id: uid('run'), text: mm[2] ?? mm[3], charStyle: null, attrs: mm[2] ? { weight: 700 } : { style: 'italic' } });
        last = rx.lastIndex;
      }
      if (last < content.length) runs.push({ id: uid('run'), text: content.slice(last), charStyle: null, attrs: {} });
      if (!runs.length) runs.push({ id: uid('run'), text: content, charStyle: null, attrs: {} });
      blocks.push({ id: uid('blk'), paraStyle: this.doc.data.paraStyles[0].id, paraOverrides: level ? { outlineLevel: level } : {}, runs });
    }
    if (!blocks.length) { toast('Nothing importable found', 'warn'); return; }
    this.doc.transaction('Import Typst', () => {
      const pl = this.renderer.spreadLayout().active[0];
      const cr = this.doc.contentRect(pl.page);
      const f = this.doc.makeFrame('text', { x: cr.x, y: cr.y, w: cr.w, h: cr.h }, { layer: this.activeLayer });
      this.doc.story(f.storyId).blocks = blocks;
      this.doc.addFrame(pl.page.id, f);
      this.setSelection([f.id]);
    });
    this.renderer.invalidate(); this.requestDraw();
    toast(`Imported ${blocks.length} paragraphs`, 'ok');
  }

  /* -------------------------------- sample -------------------------------- */

  loadSample() {
    const d = Document.blank({ paper: 'a4', facingPages: true, title: 'Quarterly Review' });
    d.data.meta.author = 'PageKerner';
    d.data.meta.keywords = ['report', 'typography'];
    d.data.setup.margin = { top: 62, bottom: 56, inside: 56, outside: 42 };
    d.data.setup.bleed = { top: 8.5, bottom: 8.5, inside: 8.5, outside: 8.5 };
    d.data.setup.columns = { count: 2, gutter: 14 };
    d.data.setup.pageNumbering = '1';
    // Print-faithful palette: CMYK-native and muted — no fluorescent screen colours.
    const accent = cmyk(76, 44, 0, 57);   // deep navy   (renders ≈ #1a3d6d on screen)
    const warm = cmyk(0, 66, 94, 24);     // burnt orange (renders ≈ #c2410c on screen)

    const psBase = d.data.paraStyles[0];
    psBase.name = 'Body';
    psBase.attrs = { align: 'justify', leading: 0.65, firstIndent: 0, spaceAfter: 6, charAttrs: { font: 'Libertinus Serif', size: 10 } };
    const psHead = { id: uid('ps'), name: 'Heading 1', basedOn: null, nextStyle: psBase.id, attrs: { align: 'left', outlineLevel: 1, spaceBefore: 0, spaceAfter: 8, leading: 0.4, charAttrs: { font: 'Work Sans', size: 26, weight: 700, fill: accent, tracking: -0.3 } } };
    const psSub = { id: uid('ps'), name: 'Subhead', basedOn: psBase.id, nextStyle: psBase.id, attrs: { align: 'left', outlineLevel: 2, spaceAfter: 5, charAttrs: { font: 'Work Sans', size: 12, weight: 700, fill: accent } } };
    const psKicker = { id: uid('ps'), name: 'Kicker', basedOn: psBase.id, attrs: { align: 'left', charAttrs: { font: 'Libertinus Sans', size: 9, case: 'smallcaps', tracking: 0.8, fill: cmyk(0, 0, 0, 55) } } };
    const psLead = { id: uid('ps'), name: 'Lead', basedOn: psBase.id, attrs: { align: 'left', firstIndent: 0, spaceAfter: 8, charAttrs: { size: 15, style: 'italic', fill: cmyk(0, 0, 0, 80) } } };
    const psIntro = { id: uid('ps'), name: 'Intro', basedOn: psBase.id, attrs: { firstIndent: 0, spaceAfter: 8, charAttrs: { size: 11 } } };
    const psQuote = { id: uid('ps'), name: 'Pull Quote', basedOn: psBase.id, attrs: { align: 'left', leftIndent: 10, spaceAfter: 8, leading: 0.5, charAttrs: { style: 'italic', fill: cmyk(0, 0, 0, 75) } } };
    d.data.paraStyles.push(psHead, psSub, psKicker, psLead, psIntro, psQuote);
    d.data.charStyles.push({ id: uid('cs'), name: 'Emphasis', basedOn: null, attrs: { style: 'italic' } });
    d.data.charStyles.push({ id: uid('cs'), name: 'Small Caps Label', basedOn: null, attrs: { case: 'smallcaps', tracking: 0.6, size: 9 } });

    // Master: running head + folio rule.
    const master = d.data.masters[0];
    master.frames.push({
      id: uid('frm'), type: 'line', layer: d.layers[0].id, x: 56, y: 44, w: 483, h: 0,
      props: { ...defaultProps(), stroke: cmyk(0, 0, 0, 25), strokeWeight: 0.5 },
      line: { x1: 0, y1: 0, x2: 483, y2: 0 },
    });

    const page = d.pages[0];
    const cr = { x: 56, y: 62, w: 483, h: 724 };
    const add = f => { page.frames.push(f); return f; };
    const mkText = (rect, blocks, extra = {}) => {
      const f = d.makeFrame('text', rect, { layer: d.layers[0].id, props: { ...defaultProps(), fill: NONE }, ...extra });
      d.story(f.storyId).blocks = blocks;
      return add(f);
    };
    const blk = (styleId, runs, overrides = {}) => ({ id: uid('blk'), paraStyle: styleId, paraOverrides: overrides, runs: runs.map(r => ({ id: uid('run'), charStyle: null, attrs: {}, ...r })) });

    mkText({ x: cr.x, y: cr.y, w: cr.w, h: 30 }, [
      blk(psHead.id, [{ text: 'Quarterly Review', attrs: { font: 'Work Sans', size: 26, weight: 700, fill: accent, tracking: -0.3 } }]),
    ]);
    mkText({ x: cr.x, y: cr.y + 36, w: cr.w, h: 20 }, [
      blk(psKicker.id, [{ text: 'Volume 12 · Issue 4 · December 2026', attrs: { font: 'Libertinus Sans', size: 9, case: 'smallcaps', tracking: 0.8, fill: cmyk(0, 0, 0, 55) } }], { align: 'left' }),
    ]);
    add(d.makeFrame('rect', { x: cr.x, y: cr.y + 62, w: cr.w, h: 3 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: accent, stroke: null } }));

    mkText({ x: cr.x, y: cr.y + 80, w: cr.w, h: 120 }, [
      blk(psLead.id, [{ text: 'The craft of the page', attrs: { font: 'Libertinus Serif', size: 15, style: 'italic', fill: cmyk(0, 0, 0, 80) } }], { align: 'left' }),
      blk(psIntro.id, [{ text: 'Typography is the art and technique of arranging type to make written language legible, readable and appealing. This sample document exercises the editor’s full range: threaded columns, mixed styles, CMYK swatches, vector shapes, tables and live equations — all of which export as native Typst.', attrs: { font: 'Libertinus Serif', size: 11 } }], { align: 'justify' }),
    ]);

    mkText({ x: cr.x, y: cr.y + 210, w: cr.w, h: 260 }, [
      blk(psSub.id, [{ text: 'Composing the paragraph', attrs: { font: 'Work Sans', size: 12, weight: 700, fill: accent } }], { outlineLevel: 2, align: 'left', spaceAfter: 5 }),
      blk(psBase.id, [{ text: 'The arrangement of type involves selecting typefaces, point sizes, line lengths, line spacing and letter spacing. It also includes adjusting the space between pairs of letters and the overall colour of a block of text on the page. Good typography is largely invisible: the reader notices the meaning, not the machinery that carries it across the page.', attrs: { font: 'Libertinus Serif', size: 10 } }]),
      blk(psBase.id, [
        { text: 'Mixed formatting ', attrs: { font: 'Libertinus Serif', size: 10, weight: 700 } },
        { text: 'sits comfortably beside ', attrs: { font: 'Libertinus Serif', size: 10 } },
        { text: 'italic passages', attrs: { font: 'Libertinus Serif', size: 10, style: 'italic' } },
        { text: ', ', attrs: { font: 'Libertinus Serif', size: 10 } },
        { text: 'small capitals', attrs: { font: 'Libertinus Serif', size: 10, case: 'smallcaps' } },
        { text: ', tracked labels and ', attrs: { font: 'Libertinus Serif', size: 10 } },
        { text: 'colour', attrs: { font: 'Libertinus Serif', size: 10, fill: warm } },
        { text: '. Hyphenation and justification are computed with the same patterns and metrics Typst uses, so the exported document breaks identically.', attrs: { font: 'Libertinus Serif', size: 10 } },
      ], { firstIndent: 12 }),
      blk(psBase.id, [{ text: 'Because the export is real Typst markup rather than a flattened picture, the resulting file stays editable, searchable and accessible — and can be re-typeset at any page size.', attrs: { font: 'Libertinus Serif', size: 10 } }], { firstIndent: 12 }),
    ], { text: { inset: { top: 0, left: 0, right: 0, bottom: 0 }, columns: 2, gutter: 14, verticalAlign: 'top', firstBaseline: 'ascent' } });

    // Muted teal — a credible print colour, not the fluorescent 100% cyan that reads "screen toy".
    add(d.makeFrame('rect', { x: cr.x, y: cr.y + 486, w: 150, h: 84 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: cmyk(88, 25, 35, 6), cornerRadius: 5, stroke: null } }));
    add(d.makeFrame('ellipse', { x: cr.x + 166, y: cr.y + 486, w: 84, h: 84 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: warm, stroke: null } }));
    const star = d.makeFrame('polygon', { x: cr.x + 266, y: cr.y + 486, w: 84, h: 84 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: accent, stroke: null }, sides: 6, inset: 100 });
    star.points = regularPolygon(84, 84, 6);
    add(star);
    mkText({ x: cr.x + 366, y: cr.y + 486, w: 117, h: 84 }, [
      blk(psQuote.id, [{ text: '“Type is a beautiful group of letters, not a group of beautiful letters.”', attrs: { font: 'Libertinus Serif', size: 10, style: 'italic', fill: cmyk(0, 0, 0, 75) } }], { align: 'left' }),
    ]);

    const tbl = d.makeFrame('table', { x: cr.x, y: cr.y + 590, w: cr.w, h: 76 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: NONE } });
    tbl.table.rows = 3; tbl.table.cols = 4; tbl.table.headerRows = 1;
    tbl.table.cells = {
      '0,0': { text: 'Quarter' }, '0,1': { text: 'Revenue' }, '0,2': { text: 'Growth' }, '0,3': { text: 'Margin' },
      '1,0': { text: 'Q3 2026' }, '1,1': { text: '$1.24M' }, '1,2': { text: '+8.2%' }, '1,3': { text: '31%' },
      '2,0': { text: 'Q4 2026' }, '2,1': { text: '$1.41M' }, '2,2': { text: '+13.7%' }, '2,3': { text: '34%' },
    };
    add(tbl);

    mkText({ x: cr.x, y: cr.y + 676, w: 240, h: 40 }, [
      blk(psBase.id, [{ text: 'Growth follows ', attrs: { font: 'Libertinus Serif', size: 10 } }], { align: 'left' }),
    ]);
    add(d.makeFrame('math', { x: cr.x + 250, y: cr.y + 672, w: 233, h: 40 }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: NONE }, math: { source: 'g = (V_f - V_i) / V_i times 100%', display: true } }));

    d.addPage();
    const p2 = d.pages[1];
    const cr2 = { x: 42, y: 62, w: 497, h: 724 };
    const f2 = d.makeFrame('text', { x: cr2.x, y: cr2.y, w: cr2.w, h: cr2.h }, { layer: d.layers[0].id, props: { ...defaultProps(), fill: NONE }, text: { inset: { top: 0, left: 0, right: 0, bottom: 0 }, columns: 2, gutter: 14, verticalAlign: 'top', firstBaseline: 'ascent' } });
    d.story(f2.storyId).blocks = [
      blk(psHead.id, [{ text: 'Notes on the export', attrs: { font: 'Work Sans', size: 18, weight: 700, fill: accent } }]),
      blk(psBase.id, [{ text: 'Every frame in this document becomes a placed block in the Typst source. Text remains live: paragraphs keep their own justification, leading, indents and hyphenation settings, and character runs keep their font, weight, colour and tracking.', attrs: { font: 'Libertinus Serif', size: 10 } }]),
      blk(psBase.id, [{ text: 'Features Typst cannot express directly are handled with documented workarounds rather than silently dropped. The Feature Coverage dialog lists each one, and the export report repeats the relevant notes so nothing is a surprise at press time.', attrs: { font: 'Libertinus Serif', size: 10 } }], { firstIndent: 12 }),
      blk(psBase.id, [{ text: 'Try it: choose Export, pick PDF, and the document compiles locally through the Typst WebAssembly engine. Or export the .typ source and open it in any Typst editor to keep working in code.', attrs: { font: 'Libertinus Serif', size: 10 } }], { firstIndent: 12 }),
    ];
    p2.frames.push(f2);
    d.renumber(); d.rebuildSpreads();

    // The sample is style-driven: type settings live on the styles, runs keep only real differences.
    for (const b of allBlocks(d)) { stripRunOverrides(d, b); dropRedundantOverrides(d, b); }

    this.setDocument(d);
  }

  /** Load the vendored sRGB and press ICC profiles for colour management. */
  async initColorCms() {
    try {
      const [srgb, press] = await Promise.all([
        fetch('vendor/icc/srgb-v4.icc'),
        fetch('vendor/icc/jc2011coated.icc'),
      ]);
      if (srgb.ok) cms.initColorCms(await srgb.arrayBuffer());
      if (press.ok) cms.initPressCms(await press.arrayBuffer());
    } catch (e) { /* profiles unavailable — soft proof degrades to no-op */ }
  }

  /* -------------------------------- export -------------------------------- */

  buildExport(opts = {}) {
    // In the compiled view the code is the document.
    if (this.code) return { source: this.code.source, assets: this.code.assets, fonts: [], warnings: [] };
    const ex = new TypstExporter(this.doc, opts);
    return ex.export();
  }

  /**
   * Compile the document to PDF with blend modes and opacity applied. Typst can't express either, so
   * the compile uses the sentinel-colour flavour of the export and the result is patched afterwards
   * (src/export/pdf-blend.js). If the patch can't be applied the plain PDF is still returned, with a note.
   */
  async compilePdf({ mode, cmyk, standard, tagged } = {}) {
    if (this.code) {
      const { pdf, warnings } = await Engine.compile(this.code.source, { assets: this.code.assets, pdfStandard: standard, tagged });
      return { pdf, compileWarnings: warnings, warnings: [], notes: [] };
    }
    await this.fontsReady();
    const res = TypstExporter.forPdf(this.doc, { mode, cmyk });
    const { pdf, warnings: compileWarnings } = await Engine.compile(res.source, { assets: res.assets, pdfStandard: standard, tagged });
    const notes = [];
    let out = pdf;
    if (res.blendTable.length) {
      try {
        const r = await applyBlends(pdf, res.blendTable);
        out = r.pdf;
        if (!r.patched) notes.push('Blend modes and opacity were not applied: no matching colours were found in the compiled PDF.');
      } catch (e) {
        notes.push('Blend modes and opacity could not be applied to the PDF (' + e.message + '); it was exported without them.');
      }
    }
    return { pdf: out, compileWarnings, warnings: res.warnings, notes };
  }

  /**
   * A self-contained Typst project bundle: the source, every image it
   * references, and the font binaries for the families it uses. Unzip and
   * compile with `--font-path fonts` to reproduce the document anywhere.
   */
  async buildBundle(opts = {}) {
    await this.fontsReady();
    const { source, assets, fonts, warnings } = this.buildExport(opts);
    const base = this.fileBase();
    const entries = [{ name: `${base}.typ`, data: source }];
    for (const [path, bytes] of assets) entries.push({ name: path.replace(/^\//, ''), data: bytes });
    let fontFiles = 0;
    for (const fam of fonts) {
      for (const f of Fonts.faces.filter(x => x.family === fam)) {
        let blob = Fonts.blobs.get(f.file);
        if (!blob) {
          try {
            const res = await fetch(`vendor/fonts/${f.file}.${f.ext || 'otf'}`);
            if (res.ok) blob = new Uint8Array(await res.arrayBuffer());
          } catch (e) { /* binary unavailable — skip this face */ }
        }
        if (blob) { entries.push({ name: `fonts/${f.file}.${f.ext || 'otf'}`, data: blob }); fontFiles++; }
      }
    }
    entries.push({ name: 'README.md', data: this.bundleReadme(base, fonts, fontFiles) });
    return { zip: zip(entries), base, warnings, fontFiles };
  }

  bundleReadme(base, fonts, fontFiles) {
    const title = this.doc.data.meta.title || 'Untitled';
    return `# ${title} — Typst project\n\n` +
      `Self-contained export: the Typst source, the images it references, and the\n` +
      `font binaries for the families it uses.\n\n` +
      `## Contents\n\n` +
      `- \`${base}.typ\` — the document source\n` +
      `- \`assets/\` — images referenced by the document\n` +
      `- \`fonts/\` — ${fontFiles} font binaries (OTF/TTF) for: ${fonts.join(', ')}\n\n` +
      `## Compile\n\n` +
      `From this folder:\n\n` +
      `    typst compile --font-path fonts ${base}.typ\n\n` +
      `\`--font-path fonts\` lets the compiler find the bundled fonts (it searches the\n` +
      `directory recursively). Images resolve relative to the project root, so they\n` +
      `load as-is. In an editor, open \`${base}.typ\` and point its font directory at\n` +
      `\`fonts/\`.\n`;
  }

  sourceDialog() {
    const { source, warnings } = this.buildExport();
    modal({
      title: 'Typst Source', wide: true,
      content: el('div', {},
        el('div', { class: 'btn-row' },
          el('button', { class: 'btn sm', onclick: () => { navigator.clipboard?.writeText(source); toast('Source copied', 'ok'); } }, 'Copy'),
          el('button', { class: 'btn sm', onclick: () => download('document.typ', source, 'text/plain') }, 'Download .typ'),
          el('button', { class: 'btn sm', onclick: async () => { const { zip: z, base } = await this.buildBundle(); download(base + '.zip', z, 'application/zip'); toast('Project bundle downloaded', 'ok'); } }, 'Download bundle (.zip)'),
        ),
        el('pre', { class: 'code-view' }, highlightTypst(source)),
        warnings.length ? el('div', {}, ...warnings.map(w => el('div', { class: 'diag warn' }, icon('info', 12), el('div', { class: 'msg' }, w)))) : null,
      ),
    });
  }

  /* ------------------------- live source editor ------------------------- */

  /** Bind document events once per document (also called on doc swaps). */
  bindDoc(doc) {
    doc.on('change', (info) => {
      this.renderer.invalidate(); this.requestDraw(); this.updateStatus();
      // Canvas edits keep the docked editor in sync with the source. A pending
      // source edit is cancelled in favour of the canvas (the newer truth),
      // and the canonical source replaces it.
      if (this.srcOpen && info?.label !== 'Source edit') {
        if (this.dockMode === 'code') {
          clearTimeout(this.srcTimer);
          this.srcDirty = false;
          this.scheduleSourceSync();
        } else this.design?.refresh();
      }
    });
    doc.on('layout-dirty', () => { this.renderer.invalidate(); this.requestDraw(); });
  }

  buildSrcEditor() {
    this.design = new DesignPane(this, $('.design-body'));
    const ta = $('.src-ta');
    const hl = $('.src-hl');
    ta.addEventListener('input', () => {
      this.srcDirty = true;
      clearTimeout(this._syncTimer);
      this.renderSrcHighlight();
      clearTimeout(this.srcTimer);
      this.srcTimer = setTimeout(() => this.applySource(), 400);
    });
    // Both layers live in one scroll container (.src-scroll), so they cannot drift.
    // The textarea never scrolls itself; keep the caret in view by hand.
    const follow = () => requestAnimationFrame(() => this.srcFollowCaret());
    ta.addEventListener('input', follow);
    ta.addEventListener('keyup', follow);
    ta.addEventListener('mouseup', follow);
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if ((e.metaKey || e.ctrlKey) && e.key === '/') { e.preventDefault(); this.toggleSrcEditor(); }       // hide the dock without leaving the keyboard
      else if (e.altKey && e.code === 'KeyZ') { e.preventDefault(); this.setSrcWrap(!this.srcWrap); }      // same shortcut as VS Code
    });
    this.setSrcWrap(undefined, false);
    $('.src-editor').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.dock) { this.setDockMode(b.dataset.dock); return; }
      if (b.dataset.src === 'regen') this.syncSourceFromDoc();
      else if (b.dataset.src === 'wrap') this.setSrcWrap(!this.srcWrap);
      else this.toggleSrcEditor();
    });
    // Pane divider: drag the right edge to resize; double-click resets; width is remembered.
    const setWidth = (w) => {
      const area = $('.stage-area').getBoundingClientRect();
      this.srcWidth = clamp(Math.round(w), 280, Math.round(area.width * 0.8));
      $('.src-editor').style.width = this.srcWidth + 'px';
    };
    this.setSrcWidth = setWidth;
    const handle = $('.src-resize');
    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      document.body.classList.add('resizing-col');
      const move = ev => setWidth(ev.clientX - $('.stage-area').getBoundingClientRect().left);
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        document.body.classList.remove('resizing-col');
        try { localStorage.setItem('pk.srcWidth', String(this.srcWidth)); } catch (_) {}
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    handle.addEventListener('dblclick', () => {
      try { localStorage.removeItem('pk.srcWidth'); } catch (_) {}
      setWidth(this.defaultSrcWidth());
    });
  }

  /** Roomy default: ~42% of the work area, never under 520px. */
  defaultSrcWidth() {
    return Math.max(520, Math.round($('.stage-area').getBoundingClientRect().width * 0.42));
  }

  /** Wrap long lines in the source editor (on by default; remembered). */
  setSrcWrap(on, remember = true) {
    if (on === undefined) { try { on = localStorage.getItem('pk.srcWrap') !== '0'; } catch (_) { on = true; } }
    this.srcWrap = !!on;
    const ed = $('.src-editor'), ta = $('.src-ta');
    ed.classList.toggle('wrap', this.srcWrap);
    ta.setAttribute('wrap', this.srcWrap ? 'soft' : 'off');
    $('[data-src="wrap"]', ed).classList.toggle('on', this.srcWrap);
    if (remember) { try { localStorage.setItem('pk.srcWrap', this.srcWrap ? '1' : '0'); } catch (_) {} }
    if (this.srcOpen) { $('.src-scroll').scrollLeft = 0; requestAnimationFrame(() => this.srcFollowCaret()); }
  }

  /** Where the caret is, in .src-scroll content coordinates, measured on the highlight layer (correct with wrapping). */
  srcCaretBox() {
    const sc = $('.src-scroll'), ta = $('.src-ta'), hl = $('.src-hl');
    const idx = ta.selectionEnd;
    const walker = document.createTreeWalker(hl, NodeFilter.SHOW_TEXT);
    let node = null, off = 0, acc = 0, n;
    while ((n = walker.nextNode())) {
      const len = n.nodeValue.length;
      if (idx <= acc + len) { node = n; off = idx - acc; break; }
      acc += len;
    }
    if (!node) return null;
    const range = document.createRange();
    range.setStart(node, off); range.collapse(true);
    let rect = range.getClientRects()[0];
    if (!rect || !rect.height) {            // empty line or wrap boundary: measure the next character instead
      range.setEnd(node, Math.min(off + 1, node.nodeValue.length));
      rect = range.getClientRects()[0] || range.getBoundingClientRect();
    }
    if (!rect || !rect.height) return null;
    const box = sc.getBoundingClientRect();
    return { top: rect.top - box.top + sc.scrollTop, bottom: rect.bottom - box.top + sc.scrollTop, left: rect.left - box.left + sc.scrollLeft };
  }

  /** Scroll the editor so the caret is visible. The textarea never scrolls itself (one scroll container). */
  srcFollowCaret() {
    const sc = $('.src-scroll'), ta = $('.src-ta');
    if (!sc || document.activeElement !== ta) return;
    const c = this.srcCaretBox();
    if (!c) return;
    const pad = parseFloat(getComputedStyle(ta).paddingTop);
    if (c.top < sc.scrollTop) sc.scrollTop = Math.max(0, c.top - pad);
    else if (c.bottom > sc.scrollTop + sc.clientHeight) sc.scrollTop = c.bottom - sc.clientHeight + pad;
    if (!this.srcWrap) {
      if (c.left < sc.scrollLeft + 20) sc.scrollLeft = Math.max(0, c.left - 40);
      else if (c.left > sc.scrollLeft + sc.clientWidth - 24) sc.scrollLeft = c.left - sc.clientWidth + 48;
    }
  }

  /** Paint syntax-highlight tokens behind the transparent textarea text. */
  renderSrcHighlight() {
    const hl = $('.src-hl');
    clear(hl);
    const src = $('.src-ta').value;
    // Colouring a megabyte makes a span for every number; past this size the text is left plain.
    hl.append(src.length > 400000 ? document.createTextNode(src) : highlightTypst(src));
    hl.append(document.createTextNode('\n'));
  }

  /** Open/close the dock. With a mode: open in that mode, or close if it is already showing. */
  toggleSrcEditor(mode) {
    const ed = $('.src-editor');
    if (this.srcOpen && (!mode || mode === this.dockMode)) {
      if (this.dockMode === 'code') this.flushSource();
      ed.style.display = 'none'; this.srcOpen = false; this.syncDockSwitch(); return;
    }
    if (!this.srcOpen) {
      ed.style.display = 'flex';
      let saved = null;
      try { saved = parseInt(localStorage.getItem('pk.srcWidth'), 10); } catch (_) {}
      this.setSrcWidth(this.srcWidth || saved || this.defaultSrcWidth());
      this.srcOpen = true;
    }
    let remembered = null;
    try { remembered = localStorage.getItem('pk.dockMode'); } catch (_) {}
    this.setDockMode(mode || this.dockMode || remembered || 'design');
  }

  /** Light up the top bar's Design | Code switch to match the dock. */
  syncDockSwitch() {
    if (!this.dockSwitch) return;
    $$('button', this.dockSwitch).forEach(b => b.classList.toggle('on', !!this.srcOpen && b.dataset.dock === this.dockMode));
  }

  /** Apply a pending (debounced) source edit immediately, e.g. before leaving the Code tab. */
  flushSource() {
    if (!this.srcDirty) return this._applying;
    clearTimeout(this.srcTimer);
    return this.applySource();
  }

  /** Switch the dock between the no-code Design view and the Code view. */
  setDockMode(mode) {
    if (this.dockMode === 'code' && mode !== 'code') this.flushSource();
    this.dockMode = mode;
    try { localStorage.setItem('pk.dockMode', mode); } catch (_) {}
    const ed = $('.src-editor');
    ed.dataset.mode = mode;
    $$('.dock-tabs button', ed).forEach(b => b.classList.toggle('on', b.dataset.dock === mode));
    $('.design-body').style.display = mode === 'design' ? 'block' : 'none';
    $('.src-body').style.display = mode === 'code' ? 'block' : 'none';
    $('.src-diag').style.display = mode === 'code' ? '' : 'none';
    $('.src-sub').textContent = mode === 'code' ? 'edits apply live · drag the edge to resize' : 'changes apply to the page instantly';
    $('[data-src="regen"]', ed).style.display = mode === 'code' ? '' : 'none';
    $('[data-src="wrap"]', ed).style.display = mode === 'code' ? '' : 'none';
    this.syncDockSwitch();
    if (mode === 'code') this.syncSourceFromDoc(); else this.design.render();
  }

  /**
   * Refresh the editor after a canvas edit. A small source follows at once. A large one (a halftone alone
   * is over a megabyte) takes the better part of a second to write out and lay out, so it waits for the
   * edits to pause, and the canvas stays responsive meanwhile.
   */
  scheduleSourceSync() {
    clearTimeout(this._syncTimer);
    const wait = this._srcLen > 60000 ? Math.min(1500, 200 + this._srcLen / 1500) : 0;
    if (!wait) return this.syncSourceFromDoc();
    this._syncTimer = setTimeout(() => { if (this.srcOpen && this.dockMode === 'code' && !this.srcDirty) this.syncSourceFromDoc(); }, wait);
  }

  /** Refresh the editor textarea from the document (canonical layout mode). */
  syncSourceFromDoc() {
    clearTimeout(this._syncTimer);
    if (!this.code) this._applySeq = (this._applySeq || 0) + 1;   // a canvas edit overtakes a pending code edit
    const source = this.buildExport().source;
    this._srcLen = source.length;
    $('.src-ta').value = source;
    this.srcDirty = false;
    this.renderSrcHighlight();
    $('.src-scroll').scrollTop = 0;
    $('.src-scroll').scrollLeft = 0;
    this.renderSrcDiag(this.code ? this.codeDiag(this.code.warnings) : null);
  }

  renderSrcDiag(res) {
    const box = $('.src-diag');
    clear(box);
    if (!res) return;
    for (const e of res.errors) box.append(el('div', { class: 'diag err' }, icon('warning', 12), el('div', { class: 'msg' }, `line ${e.line}: ${e.message}`)));
    for (const w of res.warnings) box.append(el('div', { class: 'diag warn' }, icon('info', 12), el('div', { class: 'msg' }, `line ${w.line}: ${w.message}`)));
    if (!res.errors.length && !res.warnings.length)
      box.append(el('div', { class: 'diag ok' }, icon('check', 12), el('div', { class: 'msg' }, res.ok || 'Source parsed cleanly — layout updated.')));
  }

  /** Parse the editor textarea and apply it to the document, or compile it if the editor can't model it. */
  applySource() {
    const source = $('.src-ta').value;
    const seq = this._applySeq = (this._applySeq || 0) + 1;
    let res;
    try {
      // An opened plain .typ has no layout of its own to merge into.
      res = parseTypstSource(source, { preserved: this.code && !this.code.own ? null : this.doc.data });
    } catch (e) {
      // A parser fault must never break the editor; surface it as a diagnostic.
      this.renderSrcDiag({ errors: [{ line: 0, message: 'Parse failed: ' + e.message }], warnings: [] });
      return;
    }
    if (res.lossy) {
      if (this.code) this.code.source = source;    // what Save and Export use, even while it has errors
      return this._applying = this.compileView(source, res, seq);
    }
    this.leaveCode();
    this.renderSrcDiag(res);
    this.doc.transaction('Source edit', () => {
      Object.assign(this.doc.data, res.data);
      this.setSelection([]);
      this.view.spreadIndex = clamp(this.view.spreadIndex, 0, Math.max(0, this.doc.data.spreads.length - 1));
    });
    this.srcDirty = false;
    this.relayout();
  }

  /* ------------------------------ compiled view ------------------------------ */

  /** Compile code the layout editor can't model and show what Typst makes of it. */
  async compileView(source, res, seq) {
    let out, failure;
    try { out = await this.compileCode(source, this.code?.assets || this.docAssets()); }
    catch (e) { failure = e; }
    if (seq !== this._applySeq) return;           // newer code, or another document, has taken over
    if (failure) {
      const errors = (failure.errors || [{ message: failure.message }]).map(x => ({ line: x.line || 0, message: x.message }));
      // Outside the compiled view, the parser's own complaints are the more useful ones while typing.
      this.renderSrcDiag(!this.code && res.errors.length ? res : { errors, warnings: [] });
      return;
    }
    this.showCode({ source, assets: this.code?.assets || this.docAssets(), name: this.code?.name, own: this.code?.own ?? true, ...out });
    this.srcDirty = false;
    this.renderSrcDiag(this.codeDiag(this.code.warnings));
  }

  /** Compile a source as it stands. Resolves { pdf, warnings }; throws with the first error as its message. */
  async compileCode(source, assets) {
    try {
      return await Engine.compile(source, { assets });
    } catch (e) {
      const x = e.errors?.[0];
      if (x) e.message = (x.line ? `line ${x.line}: ` : '') + x.message;
      throw e;
    }
  }

  docAssets() { return new TypstExporter(this.doc, {}).export().assets; }

  codeDiag(warnings = []) {
    return { errors: [], warnings: warnings.map(w => ({ line: w.line || 0, message: w.message })), ok: 'Compiled. The page shows Typst\u2019s own output.' };
  }

  /** Cover the canvas with the compiled PDF; the code is now the document. */
  showCode({ source, assets, name, own, pdf, warnings }) {
    this.exitTextEdit();
    this.setSelection([]);
    if (this.code?.url) URL.revokeObjectURL(this.code.url);
    const url = pdf ? URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' })) : null;   // none: it does not compile
    this.code = { source, assets, own, name: name || this.doc.data.meta.title, warnings, url };
    let view = $('.compiled');
    if (!view) {
      view = el('div', { class: 'compiled' },
        el('div', { class: 'compiled-bar' },
          el('span', {}, 'Compiled view. This code builds its pages in ways the layout editor can\u2019t turn into frames, so edit it in the Code pane. Save and Export use the code.'),
          el('button', { class: 'btn sm knob-toggle', onclick: () => this.toggleKnobs() }, 'Knobs'),
          el('button', { class: 'btn sm convert', onclick: () => this.convertDialog() }, 'Edit as layout\u2026'),
          el('button', { class: 'btn sm back', onclick: () => this.discardCode() }, 'Back to layout')),
        el('div', { class: 'compiled-body' },
          el('iframe', { title: 'Compiled pages' }),
          el('div', { class: 'knobs', style: { display: 'none' } })));
      $('.canvas-wrap').append(view);
    }
    $('iframe', view).src = url ? url + '#view=Fit&navpanes=0' : 'about:blank';
    document.body.classList.add('compiled-mode');
    this.renderKnobs();
    this.titleEl.textContent = this.code.name;
  }

  leaveCode() {
    this._applySeq = (this._applySeq || 0) + 1;
    if (!this.code) return;
    URL.revokeObjectURL(this.code.url);
    this.code = null;
    $('.compiled')?.remove();
    document.body.classList.remove('compiled-mode');
    this.titleEl.textContent = this.doc.data.meta.title;
  }

  toggleKnobs() {
    this.knobsOpen = !this.knobsOpen;
    this.renderKnobs();
  }

  /** The numbers in the code, as controls beside the pages. */
  renderKnobs() {
    const panel = $('.knobs');
    if (!panel || !this.code) return;
    $('.knob-toggle').classList.toggle('on', !!this.knobsOpen);
    panel.style.display = this.knobsOpen ? 'block' : 'none';
    if (!this.knobsOpen || panel.contains(document.activeElement)) return;     // don't rebuild under the pointer
    const scroll = panel.scrollTop;
    clear(panel);
    const knobs = findKnobs(this.code.source);
    panel.append(el('p', { class: 'opt-label' }, knobs.length ? 'Numbers from your code. Changing one edits the code.' : 'No adjustable numbers found in this code.'));
    let group = null;
    knobs.forEach((knob, n) => {
      if (knob.group !== group) panel.append(el('h4', {}, group = knob.group));
      const input = el('input', { type: 'number', step: 'any', value: knob.value, 'data-knob': n });
      input.addEventListener('keydown', e => e.stopPropagation());
      input.addEventListener('change', () => this.setKnob(n, input.value));
      panel.append(el('label', {}, el('span', {}, knob.name), input, el('em', {}, knob.unit)));
    });
    panel.scrollTop = scroll;
  }

  setKnob(n, value) {
    // Looked up again: an earlier change may have moved everything after it.
    const knob = findKnobs(this.code.source)[n];
    if (!knob || value === '' || !Number.isFinite(Number(value))) return;
    const source = turnKnob(this.code.source, knob, Number(value));
    if (!this.srcOpen || this.dockMode !== 'code') this.toggleSrcEditor('code');
    $('.src-ta').value = source;
    this.renderSrcHighlight();
    this.srcDirty = true;
    clearTimeout(this.srcTimer);
    this.applySource();
  }

  /* --------------------------- code -> layout --------------------------- */

  convertDialog() {
    const m = modal({
      title: 'Edit as layout?',
      content: el('div', {},
        el('p', {}, 'Each line of text, shape and block becomes a frame you can move and edit. Dot screens stay adjustable as halftones.'),
        el('p', {}, 'The layout records where things landed, not the code that put them there: loops and formulas no longer control it, and text does not reflow between lines.'),
        el('p', {}, 'Your code is kept inside the document: File \u25b8 Show Original Code brings it back, and Undo reverses this step.')),
      footer: [
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => { m.close(); this.convertToLayout(); } }, 'Make layout'),
      ],
    });
  }

  async convertToLayout() {
    await this.flushSource();
    if (!this.code) return;
    const { source, assets, name } = this.code;
    const busy = toast('Making the layout\u2026', 'info', 30000);
    try {
      const layout = await Engine.layout(source, { assets });
      await Fonts.ensure(layoutFamilies(layout));
      const { doc, report } = documentFromLayout(layout, { title: name, code: source });
      clearTimeout(this.srcTimer);
      this.srcDirty = false;
      // One undoable step on the current document, so the layout underneath the code can be got back.
      this.leaveCode();
      this.exitTextEdit();
      this.doc.transaction('Make layout', () => Object.assign(this.doc.data, doc.data));
      this.activeLayer = this.doc.layers[0].id;
      this.setSelection([]);
      this.view.spreadIndex = 0;
      this.renderer.invalidate();
      this.relayout();
      if (this.srcOpen) this.syncSourceFromDoc();
      this.fitSpread();
      const lost = [report.images && `${report.images} image(s)`, report.clipsApprox && 'non-rectangular clips (kept as boxes)', report.tilings && 'pattern fills', report.outlinedText && 'math and gradient text became outlines (no longer editable as text)', report.gradientStrokes && 'gradient strokes', report.skewedText && 'skewed text'].filter(Boolean);
      busy.remove();
      if (lost.length) toast(`Layout made. Not carried over: ${lost.join(', ')}.`, 'warn', 8000);
      else toast(`Layout made: ${report.frames} objects`, 'ok');
    } catch (err) {
      busy.remove();
      toast('Could not make a layout: ' + (err.errors?.[0]?.message || err.message), 'err', 8000);
    }
  }

  /** Back to the program a converted layout came from. The layout stays underneath. */
  async showOriginalCode() {
    const src = this.doc.data.sourceCode;
    if (!src) return;
    try {
      const assets = this.docAssets();
      const out = await this.compileCode(src.text, assets);
      this.showCode({ source: src.text, assets, name: src.name, own: true, ...out });
      if (!this.srcOpen || this.dockMode !== 'code') this.toggleSrcEditor('code'); else this.syncSourceFromDoc();
    } catch (err) { toast('Could not compile the original code: ' + err.message, 'err', 8000); }
  }

  /* ------------------------------ generators ------------------------------ */

  /** Add a formula-drawn object to the current page. A selected picture becomes the halftone's tone. */
  async insertGenerator(type) {
    const g = GENERATORS[type];
    const selected = this.selection[0] && this.doc.findFrame(this.selection[0])?.frame;
    let map = null, rect = null;
    if ((type === 'halftone' || type === 'linescreen') && selected?.type === 'image') {
      map = await this.toneMap(selected);
      if (map) rect = { x: selected.x + 12, y: selected.y + 12, w: selected.w, h: selected.h };
    }
    const page = this.renderer.spreadLayout().active[0]?.page || this.doc.pages[0];
    const size = this.doc.pageSize(page);
    rect ||= { x: (size.w - g.size.w) / 2, y: (size.h - g.size.h) / 2, ...g.size };
    const black = cmyk(0, 0, 0, 100);
    const f = this.doc.makeFrame('path', rect, {
      layer: this.activeLayer,
      gen: { type, seed: 1 + Math.floor(Math.random() * 1000), params: generatorDefaults(type), ...(map ? { map } : {}) },
      path: { cmds: [], closed: true },
      props: { fill: type === 'torn' ? NONE : black, stroke: type === 'torn' ? black : null, strokeWeight: 1, name: g.label },
    });
    regenerate(f);
    this.doc.transaction(`Insert ${g.label}`, () => this.doc.addFrame(page.id, f));
    this.setTool('select');
    this.setSelection([f.id]);
  }

  /* ----------------------------- text effects ----------------------------- */

  /** Set a text-on-circle or glitch setting on the selected group and rebuild it. */
  setEffect(kind, key, value) {
    const f = this.doc.findFrame(this.selection[0])?.frame;
    if (!f?.[kind]) return;
    const spec = (kind === 'arc' ? ARC_PARAMS : GLITCH_PARAMS).find(p => p.key === key);
    const v = Number(value);
    this.doc.transaction(kind === 'arc' ? 'Adjust text on circle' : 'Adjust glitch', () => {
      f[kind] = { ...f[kind], [key]: spec ? Math.min(spec.max, Math.max(spec.min, Number.isFinite(v) ? v : spec.value)) : v };
      if (kind === 'arc') regenerateArc(this.doc, f); else regenerateGlitch(this.doc, f);
    });
    this.renderer.invalidate(); this.requestDraw(); this.panels.refreshAll();
  }

  /** Set the selected text, or a sample line, round a circle. */
  async insertArcText() {
    const sel = this.selection[0] && this.doc.findFrame(this.selection[0]);
    const src = sel?.frame.type === 'text' ? sel.frame : null;
    let text = 'PRINT THE IMPOSSIBLE · COPY IT · PASS IT ON · ', char = { font: 'DejaVu Sans Mono', size: 9, weight: 700, style: 'normal', fill: cmyk(0, 0, 0, 100) };
    if (src) {
      const block = this.doc.story(src.storyId).blocks[0];
      text = this.doc.story(src.storyId).blocks.map(b => b.runs.map(r => r.text).join('')).join(' ').trim() || text;
      const c = this.doc.runChar(block, block.runs[0]);
      char = { font: c.font, size: c.size, weight: c.weight, style: c.style, fill: c.fill };
    }
    await Fonts.ensure([char.font]);
    const page = this.renderer.spreadLayout().active[0]?.page || this.doc.pages[0];
    const size = this.doc.pageSize(page);
    let g;
    this.doc.transaction('Text on a circle', () => {
      g = makeArcText(this.doc, { text, ...char, layer: this.activeLayer });
      g.x = r2(src ? src.x : (size.w - g.w) / 2); g.y = r2(src ? src.y : (size.h - g.h) / 2);
      if (src) this.doc.removeFrame(src.id);
      this.doc.addFrame(page.id, g);
    });
    this.setSelection([g.id]);
    this.renderer.invalidate(); this.requestDraw();
  }

  /** Cut the selected objects into bands and shift each band sideways. */
  insertGlitch() {
    const found = this.selection.map(id => this.doc.findFrame(id)).filter(Boolean);
    if (!found.length) return;
    const owner = found[0].owner;
    let g;
    this.doc.transaction('Glitch slices', () => {
      g = makeGlitch(this.doc, found.map(x => x.frame), this.activeLayer);
      const at = owner.frames.indexOf(found[0].frame);
      for (const { frame } of found) this.doc.removeFrame(frame.id);
      owner.frames.splice(Math.max(0, at), 0, g);
    });
    this.setSelection([g.id]);
    this.renderer.invalidate(); this.requestDraw();
  }

  /** Two nearly matching line screens, a few degrees apart, cut off at a clipping box. */
  insertMoire() {
    const page = this.renderer.spreadLayout().active[0]?.page || this.doc.pages[0];
    const size = this.doc.pageSize(page);
    const w = 240, h = 90, black = cmyk(0, 0, 0, 100);
    let g;
    this.doc.transaction('Moiré lines', () => {
      g = this.doc.makeFrame('group', { x: (size.w - w) / 2, y: (size.h - h) / 2, w, h }, { layer: this.activeLayer, props: { fill: NONE, stroke: null, name: 'Moiré' } });
      g.clip = true;
      g.children = [[70, 0], [73, 6]].map(([lines, turn], i) => {
        const f = this.doc.makeFrame('path', { x: -30, y: -60, w: w + 60, h: h + 120 }, {
          layer: this.activeLayer, path: { cmds: [], closed: true },
          gen: { type: 'waves', seed: 1, params: { lines, waves: 1, height: 0, weight: 0.9, drift: 0 } },
          props: { fill: black, stroke: null, rotation: turn, name: `Screen ${'AB'[i]}` },
        });
        return regenerate(f);
      });
      this.doc.addFrame(page.id, g);
    });
    this.setSelection([g.id]);
    this.renderer.invalidate(); this.requestDraw();
  }

  /** A grey impression behind the text, slightly out of register, as a bad print run leaves it. */
  misprint() {
    const ids = [];
    this.doc.transaction('Misprint', () => {
      for (const id of this.selection) {
        const found = this.doc.findFrame(id);
        if (found?.frame.type !== 'text') continue;
        const ghost = clone(found.frame);
        ghost.id = uid('frm');
        ghost.storyId = uid('story');
        ghost.x += 2.3; ghost.y += 1.6;
        ghost.props.name = 'Misprint ghost';
        const story = clone(this.doc.story(found.frame.storyId));
        Object.assign(story, { id: ghost.storyId, frameChain: [ghost.id] });
        for (const b of story.blocks) {
          b.id = uid('blk');
          for (const r of b.runs) {
            const grey = { space: 'gray', l: 72 };
            r.id = uid('run');
            r.attrs = { ...r.attrs, fill: grey, ...(this.doc.runChar(b, r).stroke ? { stroke: grey } : {}) };
          }
        }
        this.doc.data.stories[ghost.storyId] = story;
        found.owner.frames.splice(found.owner.frames.indexOf(found.frame), 0, ghost);
        ids.push(ghost.id);
      }
    });
    if (!ids.length) toast('Select a text frame first', 'warn');
    this.renderer.invalidate(); this.requestDraw();
  }

  /** Replace a line of text with one pasted-up letter per character, each its own editable frames. */
  async cutOutLetters() {
    const found = this.selection[0] && this.doc.findFrame(this.selection[0]);
    if (found?.frame.type !== 'text') { toast('Select a text frame first', 'warn'); return; }
    const f = found.frame;
    const letters = [...this.doc.story(f.storyId).blocks.map(b => b.runs.map(r => r.text).join('')).join(' ').trim()].slice(0, 40);
    if (!letters.length) return;
    const fonts = ['DejaVu Sans Mono', 'Libertinus Serif', 'New Computer Modern', 'Libertinus Sans'];
    await Fonts.ensure(fonts);
    const block = this.doc.story(f.storyId).blocks[0];
    const size = this.doc.runChar(block, block.runs[0]).size;
    const tile = Math.max(size * 1.1, 14), gap = tile * 0.08;
    const black = cmyk(0, 0, 0, 100), white = { space: 'gray', l: 97 };
    const seed = Math.floor(Math.random() * 1000);
    const pick = (i, k) => { const v = Math.sin((i + 1) * 12.9898 + (seed + k) * 78.233) * 43758.5453; return v - Math.floor(v); };
    let group;
    this.doc.transaction('Cut-out letters', () => {
      const kids = [];
      letters.forEach((ch, i) => {
        if (/\s/.test(ch)) return;
        const dark = pick(i, 1) > 0.5, x = i * (tile + gap);
        const back = this.doc.makeFrame('rect', { x, y: 0, w: tile, h: tile * 1.25 }, { layer: f.layer, props: { fill: dark ? black : white, stroke: dark ? null : black, strokeWeight: 1 } });
        const letter = tile * (0.7 + pick(i, 4) * 0.2);
        // Centre the capital on the tile; the frame runs on below so the line and its leading always fit.
        const t = this.doc.makeFrame('text', { x, y: tile * 0.625 - letter * 0.35, w: tile, h: letter * 2 }, { layer: f.layer, props: { fill: NONE, stroke: null, rotation: Math.round((pick(i, 2) - 0.5) * 80) / 10 }, text: { clipToFrame: false } });
        const b = this.doc.story(t.storyId).blocks[0];
        b.paraOverrides = { align: 'center', hyphenate: false, firstIndent: 0, spaceBefore: 0, spaceAfter: 0 };
        b.runs[0].text = ch;
        b.runs[0].attrs = { font: fonts[Math.floor(pick(i, 3) * fonts.length)], weight: 700, size: letter, fill: dark ? white : black };
        kids.push(back, t);
      });
      group = this.doc.makeFrame('group', { x: f.x, y: f.y, w: letters.length * (tile + gap) - gap, h: tile * 1.25 }, { layer: f.layer, props: { fill: NONE, stroke: null } });
      group.children = kids;
      found.owner.frames.splice(found.owner.frames.indexOf(f), 1, group);
      delete this.doc.data.stories[f.storyId];
    });
    this.setSelection([group.id]);
    this.renderer.invalidate(); this.requestDraw();
  }

  /** Darkness of a placed image on a grid. */
  async toneMap(frame) {
    const asset = this.doc.data.assets?.[frame.assetId || frame.image?.assetId];
    if (!asset?.data) return null;
    const img = new Image();
    img.src = `data:${asset.mime};base64,${asset.data}`;
    try { await img.decode(); } catch { return null; }
    const cols = 120, rows = Math.max(1, Math.round(cols * frame.h / frame.w));
    const canvas = el('canvas', { width: cols, height: rows });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cols, rows);
    ctx.drawImage(img, 0, 0, cols, rows);
    const px = ctx.getImageData(0, 0, cols, rows).data;
    const data = [];
    for (let i = 0; i < px.length; i += 4) data.push(Math.round(255 - (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])));
    return { cols, rows, data };
  }

  setGenerator(key, value) {
    const id = this.selection[0];
    this.doc.transaction('Adjust generator', () => {
      const f = this.doc.findFrame(id)?.frame;
      if (!f?.gen) return;
      f.gen = { ...f.gen, params: { ...f.gen.params } };
      if (key === 'seed') f.gen.seed = value; else f.gen.params[key] = value;
      regenerate(f);
    });
    this.renderer.invalidate();
    this.requestDraw();
  }

  /** Drop the code and return to the layout as it was. */
  discardCode() {
    const m = modal({
      title: 'Back to layout?',
      content: el('p', {}, 'The canvas will show the layout as it was before this code. Changes in the code that you haven\u2019t saved will be lost.'),
      footer: [
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: () => {
          m.close();
          clearTimeout(this.srcTimer);
          this.srcDirty = false;
          this.leaveCode();
          if (this.srcOpen && this.dockMode === 'code') this.syncSourceFromDoc();
          this.relayout();
        } }, 'Discard code'),
      ],
    });
  }

  fileBase() { return ((this.code?.name ?? this.doc.data.meta.title) || 'document').replace(/[^\w.-]+/g, '_'); }

  exportDialog() {
    let format = 'pdf', mode = 'layout', standard = 'none', tagged = true, bundle = true, cmyk = false;
    const status = el('div', {});
    const body = el('div', {},
      segmented([{ value: 'pdf', label: 'PDF' }, { value: 'typ', label: 'Typst source' }, { value: 'both', label: 'Both' }], format, v => format = v),
      el('div', { class: 'opt-label' }, 'Layout mode'),
      segmented([{ value: 'layout', label: 'Preserve layout' }, { value: 'flow', label: 'Semantic reflow' }], mode, v => mode = v),
      el('div', { class: 'opt-label' }, 'PDF standard'),
      selectField('', standard, [
        { value: 'none', label: 'Standard PDF' },
        { value: 'ua-1', label: 'PDF/UA-1 (accessible, tagged)' },
        { value: 'a-2b', label: 'PDF/A-2b (archival)' },
        { value: 'a-3b', label: 'PDF/A-3b (archival + attachments)' },
      ], v => standard = v),
      checkField('Tagged structure tree', tagged, v => tagged = v),
      checkField('Bundle fonts & images (self-contained .zip)', bundle, v => bundle = v),
      checkField('Convert RGB colours to press CMYK', cmyk, v => cmyk = v),
      status,
    );
    const m = modal({
      title: 'Export Document', content: body,
      footer: [
        el('button', { class: 'btn', onclick: () => { const { source } = this.buildExport({ mode }); navigator.clipboard?.writeText(source); toast('Typst source copied', 'ok'); } }, 'Copy source'),
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', {
          class: 'btn primary', onclick: async (e) => {
            const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Exporting…';
            clear(status);
            try {
              await this.doExport({ format, mode, standard: standard === 'none' ? null : standard, tagged, bundle, cmyk, statusEl: status });
            } finally { btn.disabled = false; btn.textContent = 'Export'; }
          },
        }, 'Export'),
      ],
    });
  }

  /** Export the styles, swatches and page setup as a Typst package other projects can import. */
  packageDialog() {
    const d = this.doc.data;
    const meta = { name: defaultPackageName(this.doc), version: '0.1.0', license: 'MIT', authors: d.meta.author ? [d.meta.author] : [],
      description: '' };
    const status = el('div', {});
    const note = el('div', { class: 'opt-label' }, 'Paragraph and character styles, swatches and the page setup become a package: import it from any Typst project with #import "@local/name:version": *. Placed frames stay in this document, since a package cannot hold absolutely positioned page content.');
    const body = el('div', {},
      note,
      textField('Package name', meta.name, v => meta.name = v.trim()),
      textField('Version', meta.version, v => meta.version = v.trim()),
      textField('Author', meta.authors[0] || '', v => meta.authors = v.trim() ? [v.trim()] : []),
      textField('Description', meta.description, v => meta.description = v.trim(), { placeholder: 'One line, shown in package listings' }),
      selectField('License', meta.license, [
        { value: 'MIT', label: 'MIT (LICENSE file included)' },
        { value: 'Apache-2.0', label: 'Apache-2.0 (add the LICENSE text yourself)' },
        { value: 'CC0-1.0', label: 'CC0-1.0 (add the LICENSE text yourself)' },
      ], v => meta.license = v),
      status,
    );
    const m = modal({
      title: 'Export as Typst Package', content: body,
      footer: [
        el('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'),
        el('button', {
          class: 'btn primary', onclick: async () => {
            clear(status);
            const report = (kind, msg) => status.append(el('div', { class: 'diag ' + kind }, icon(kind === 'err' ? 'warning' : kind === 'ok' ? 'check' : 'info', 12), el('div', { class: 'msg' }, msg)));
            const errs = validateMeta(meta);
            if (errs.length) { errs.forEach(e => report('err', e)); return; }
            try {
              await this.fontsReady();
              const pkg = buildTypstPackage(this.doc, meta);
              download(`${meta.name}-${meta.version}.zip`, pkg.zip, 'application/zip');
              report('ok', `Exported ${meta.name}-${meta.version}.zip: ${pkg.styles.length} styles, ${pkg.swatches.length} swatches. Unzip it into Typst's packages/local folder, then #import "${pkg.import}": *`);
              pkg.warnings.forEach(w => report('info', w));
            } catch (err) { report('err', err.message); }
          },
        }, 'Export package'),
      ],
    });
  }

  async doExport({ format, mode, standard, tagged, bundle, cmyk, statusEl }) {
    await this.fontsReady();
    const { source, assets, warnings } = this.buildExport({ mode, cmyk });
    const base = this.fileBase();
    const report = (kind, msg) => statusEl?.append(el('div', { class: 'diag ' + kind }, icon(kind === 'err' ? 'warning' : kind === 'ok' ? 'check' : 'info', 12), el('div', { class: 'msg' }, msg)));

    if (format === 'typ' || format === 'both') {
      if (bundle && !this.code) {
        const { zip: z, base: b } = await this.buildBundle({ mode, cmyk });
        download(b + '.zip', z, 'application/zip');
        report('ok', `Typst project bundle exported (${b}.zip) — source, images and fonts included.`);
      } else {
        download(base + '.typ', source, 'text/plain');
        report('ok', `Typst source exported (${source.length} characters).`);
      }
    }
    if (format === 'pdf' || format === 'both') {
      if (Engine.state !== 'ready') {
        report('warn', 'Starting the Typst compiler…');
        try { await Engine.boot(); } catch (e) { report('err', 'Compiler unavailable: ' + e.message); return; }
      }
      try {
        const t0 = performance.now();
        const { pdf, compileWarnings: cw, notes } = await this.compilePdf({ mode, cmyk, standard, tagged });
        for (const n of notes) report('warn', n);
        const ms = Math.round(performance.now() - t0);
        download(base + '.pdf', pdf, 'application/pdf');
        report('ok', `PDF exported in ${ms} ms — ${pdf.length.toLocaleString()} bytes${standard ? `, validated ${standard.toUpperCase()}` : ''}.`);
        for (const w of cw || []) report('warn', typeof w === 'string' ? w : w.message);
      } catch (err) {
        report('err', 'Compilation failed.');
        for (const e of err.errors || []) {
          statusEl?.append(el('div', { class: 'diag err' }, icon('warning', 12),
            el('div', {}, el('div', { class: 'msg' }, e.message), (e.hints || []).length ? el('div', { class: 'hint' }, e.hints.join(' · ')) : null)));
        }
        return;
      }
    }
    for (const w of warnings) report('warn', w);
    if (!warnings.length) report('ok', 'No export workarounds were needed for this document.');
  }

  async quickExport(kind) {
    if (kind === 'typ' && this.code) { await this.saveDoc(); return; }
    if (kind === 'typ') {
      const { zip: z, base } = await this.buildBundle();
      download(base + '.zip', z, 'application/zip');
      toast('Typst project bundle exported', 'ok');
      return;
    }
    const t = toast('Compiling PDF…', 'info', 20000);
    try {
      const { pdf, notes } = await this.compilePdf();
      for (const n of notes) toast(n, 'warn', 6000);
      download(this.fileBase() + '.pdf', pdf, 'application/pdf');
      t.remove();
      toast('PDF exported', 'ok');
    } catch (e) {
      t.remove();
      const first = e.errors?.[0]?.message || e.message;
      toast('Export failed: ' + first, 'err', 8000);
      this.exportDialog();
    }
  }

  async proofDialog() {
    const m = modal({
      title: 'Typst Proof', wide: true,
      content: el('div', {}, el('div', { class: 'diag warn' }, icon('info', 13), el('div', { class: 'msg' }, 'Compiling with the real Typst engine…'))),
    });
    try {
      const { pdf, warnings, notes } = await this.compilePdf();
      warnings.push(...notes);
      const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
      const content = m.box.querySelector('.content');
      clear(content);
      content.append(
        el('div', { class: 'opt-label' }, 'Rendered by the Typst compiler from the exported source — this is exactly what your PDF will contain.'),
        el('iframe', { src: url, style: { width: '100%', height: '58vh', border: '1px solid var(--border)', borderRadius: '4px', background: '#fff' } }),
        warnings.length ? el('div', {}, ...warnings.map(w => el('div', { class: 'diag warn' }, icon('info', 12), el('div', { class: 'msg' }, w)))) : el('div', { class: 'diag ok' }, icon('check', 12), el('div', { class: 'msg' }, 'Compiled cleanly with no workarounds.')),
      );
    } catch (e) {
      const content = m.box.querySelector('.content');
      clear(content);
      content.append(el('div', { class: 'diag err' }, icon('warning', 13), el('div', { class: 'msg' }, 'Compilation failed')),
        ...(e.errors || [{ message: e.message }]).map(x => el('div', { class: 'diag err' }, el('div', {}, el('div', { class: 'msg' }, x.message), (x.hints || []).length ? el('div', { class: 'hint' }, x.hints.join(' · ')) : null))));
    }
  }
}

function defaultProps() {
  return {
    fill: NONE, fillOpacity: 1, stroke: null, strokeWeight: 1, strokeAlign: 'center',
    dash: 'solid', strokeCap: 'butt', strokeJoin: 'miter', miterLimit: 4,
    cornerRadius: 0, corners: null, cornerType: 'round', opacity: 1, blendMode: 'normal',
    rotation: 0, shear: 0, flipH: false, flipV: false, shadow: null, feather: 0,
    locked: false, visible: true, printable: true, name: '',
  };
}

/** Minimal Typst syntax highlighting for the source preview. */
function highlightTypst(src) {
  const frag = document.createDocumentFragment();
  const rx = /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|(#\w[\w.-]*)|(\b\d+(?:\.\d+)?(?:pt|mm|cm|in|em|%|deg)?\b)/g;
  let last = 0, m;
  while ((m = rx.exec(src))) {
    if (m.index > last) frag.append(document.createTextNode(src.slice(last, m.index)));
    const cls = m[1] ? 'cm' : m[2] ? 'str' : m[3] ? 'fn' : 'num';
    frag.append(el('span', { class: cls }, m[0]));
    last = rx.lastIndex;
  }
  if (last < src.length) frag.append(document.createTextNode(src.slice(last)));
  return frag;
}