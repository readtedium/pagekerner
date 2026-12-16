/** DOM helpers, icons, menus, modals, toasts. No framework. */

export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    n.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return n;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const clear = n => { while (n.firstChild) n.removeChild(n.firstChild); return n; };

/* --------------------------------- icons --------------------------------- */

const P = d => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;
const F = d => `<path d="${d}" fill="currentColor"/>`;

export const ICONS = {
  select: F('M4 2l7 16 2.2-6.2L19 9.5z'),
  directSelect: P('M5 3l6 14 1.8-5.2L18 10zM13 13l4 4'),
  text: P('M4 5V3h12v2M10 3v14M7 17h6'),
  typeOnPath: P('M3 14c4-8 10-8 14 0M6 6V4h8v2M10 4v6'),
  rect: P('M3 4h14v12H3z'),
  ellipse: P('M10 4c3.9 0 7 2.7 7 6s-3.1 6-7 6-7-2.7-7-6 3.1-6 7-6z'),
  polygon: P('M10 3l7 5-2.7 8H5.7L3 8z'),
  line: P('M3 17L17 3'),
  pen: P('M4 16l9-9 3 3-9 9H4zM13 7l2-2 3 3-2 2'),
  pencil: P('M3 17l1-4 9-9 3 3-9 9zM12 5l3 3'),
  frame: P('M3 4h14v12H3zM3 4l14 12M17 4L3 16'),
  image: P('M3 4h14v12H3zM3 13l4-4 3 3 3-4 4 5'),
  hand: P('M6 10V5.5a1.2 1.2 0 012.4 0V10m0-1V4.2a1.2 1.2 0 012.4 0V10m0-.5V5.4a1.2 1.2 0 012.4 0V11m0-1.2a1.2 1.2 0 012.4 0v4.4c0 2.4-1.8 4.4-4.4 4.4h-1.4c-2 0-3.2-1-4-2.4L4.6 12c-.5-.9.2-2 1.4-1.6z'),
  zoom: P('M8.5 3a5.5 5.5 0 104 9.3L17 17M6 8.5h5M8.5 6v5'),
  eyedropper: P('M13 3l4 4-2 2-1-1-6 6-3 1 1-3 6-6-1-1z'),
  measure: P('M2 12h16M4 10v4M8 10v4M12 10v4M16 10v4'),
  scissors: P('M6 6l10 10M6 16L16 6M5 4.5a1.8 1.8 0 100 3.6 1.8 1.8 0 000-3.6zM5 12.9a1.8 1.8 0 100 3.6 1.8 1.8 0 000-3.6z'),
  table: P('M3 4h14v12H3zM3 8h14M3 12h14M8 4v12M13 4v12'),
  math: P('M4 4h7l-4 6 4 6H4M13 8l4 8M17 8l-4 8'),
  eye: P('M1.5 10S4.5 4.5 10 4.5 18.5 10 18.5 10 15.5 15.5 10 15.5 1.5 10 1.5 10zM10 7.6A2.4 2.4 0 1010 12.4 2.4 2.4 0 0010 7.6z'),
  eyeOff: P('M3 3l14 14M8.2 8.3A2.4 2.4 0 0010 12.4c.6 0 1.2-.2 1.6-.6M6.2 6.4C3.6 7.9 1.5 10 1.5 10s3 5.5 8.5 5.5c1.6 0 3-.5 4.2-1.2M10 4.5c5.5 0 8.5 5.5 8.5 5.5s-.8 1.5-2.3 3'),
  lock: P('M5 9h10v7H5zM7 9V6.5a3 3 0 016 0V9'),
  unlock: P('M5 9h10v7H5zM7 9V6.5a3 3 0 015.8-1'),
  plus: P('M10 4v12M4 10h12'),
  minus: P('M4 10h12'),
  trash: P('M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10'),
  copy: P('M7 7h9v9H7zM4 13V4h9'),
  chevDown: P('M5 8l5 5 5-5'),
  chevRight: P('M8 5l5 5-5 5'),
  alignLeft: P('M3 5h14M3 10h9M3 15h12'),
  alignCenter: P('M3 5h14M5.5 10h9M4 15h12'),
  alignRight: P('M3 5h14M8 10h9M5 15h12'),
  alignJustify: P('M3 5h14M3 10h14M3 15h14'),
  bold: F('M6 3h5.2c2.3 0 3.8 1.2 3.8 3.2 0 1.4-.8 2.4-2 2.9 1.6.4 2.6 1.6 2.6 3.2 0 2.2-1.7 3.7-4.3 3.7H6zm2.4 2v3.2h2.4c1.1 0 1.8-.6 1.8-1.6S11.9 5 10.8 5zm0 5v3.6h2.7c1.3 0 2-.6 2-1.8s-.7-1.8-2-1.8z'),
  italic: F('M8 3h7l-.4 1.8h-2.3l-2.4 10.4h2.3L11.8 17h-7l.4-1.8h2.3l2.4-10.4H7.6z'),
  underline: P('M6 3v7a4 4 0 008 0V3M4 17h12'),
  strike: P('M3 10h14M6 6.5C6 4.6 7.8 3.5 10 3.5s3.8 1 4 2.5M14 13c0 2-1.8 3.5-4 3.5S6 15.4 6 13.5'),
  smallcaps: F('M2 5h6v1.6H5.9V15H4.1V6.6H2zM9 8h5v1.4h-1.7V15h-1.6V9.4H9z'),
  super: F('M2 5h5v1.5H5.3V15H3.7V6.5H2zM11 4h3.2c1.2 0 2 .7 2 1.8 0 .8-.4 1.3-1.2 2L13 9.4h3.3V11H10.6V9.6l2.6-2.4c.4-.4.6-.7.6-1 0-.5-.3-.8-.9-.8h-1.9z'),
  sub: F('M2 4h5v1.5H5.3V14H3.7V5.5H2zM11 9h3.2c1.2 0 2 .7 2 1.8 0 .8-.4 1.3-1.2 2L13 14.4h3.3V16H10.6v-1.4l2.6-2.4c.4-.4.6-.7.6-1 0-.5-.3-.8-.9-.8h-1.9z'),
  link: P('M8 12l4-4M7 9L5.5 10.5a2.8 2.8 0 004 4L11 13M13 11l1.5-1.5a2.8 2.8 0 00-4-4L9 7'),
  layers: P('M10 3l7 4-7 4-7-4zM3 11l7 4 7-4M3 14.5l7 4 7-4'),
  pages: P('M5 3h7l3 3v11H5zM12 3v3h3'),
  swatches: P('M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z'),
  styles: P('M4 4h12M4 8h8M4 12h12M4 16h6'),
  export: P('M10 3v9M6.5 8.5L10 12l3.5-3.5M4 14v3h12v-3'),
  settings: P('M10 7.2A2.8 2.8 0 1010 12.8 2.8 2.8 0 0010 7.2zM10 2.5l1 2 2.2-.6 1.4 1.4-.6 2.2 2 1v2l-2 1 .6 2.2-1.4 1.4-2.2-.6-1 2h-2l-1-2-2.2.6-1.4-1.4.6-2.2-2-1v-2l2-1-.6-2.2L5.8 3.9l2.2.6 1-2z'),
  check: P('M4 10l4 4 8-8'),
  x: P('M5 5l10 10M15 5L5 15'),
  warning: P('M10 3l7.5 13H2.5zM10 8v4M10 14v.5'),
  info: P('M10 2.5a7.5 7.5 0 100 15 7.5 7.5 0 000-15zM10 9v5M10 6.2v.4'),
  refresh: P('M16 6.5A6.5 6.5 0 103.6 12M16 3v4h-4'),
  grid: P('M3 3h14v14H3zM3 8h14M3 13h14M8 3v14M13 3v14'),
  thread: P('M3 5h6v6H3zM11 9h6v6h-6zM9 8h2v3'),
  group: P('M3 3h6v6H3zM11 11h6v6h-6zM9 6h5v5'),
  ungroup: P('M3 3h5v5H3zM12 12h5v5h-5zM9 9l2 2'),
  bringFront: P('M6 6h8v8H6zM3 3h5v5M12 12h5v5'),
  sendBack: P('M3 3h8v8H3zM9 9h8v8H9z'),
  rotate: P('M15 8A6 6 0 104.5 12M15 4v4h-4'),
  flipH: P('M10 3v14M6 6L3 10l3 4zM14 6l3 4-3 4z'),
  flipV: P('M3 10h14M6 6l4-3 4 3zM6 14l4 3 4-3z'),
  distribute: P('M3 4v12M17 4v12M8 7h4v6H8z'),
  book: P('M3 4h6a2 2 0 012 2v10a2 2 0 00-2-2H3zM17 4h-6a2 2 0 00-2 2v10a2 2 0 012-2h6z'),
  code: P('M7 6l-4 4 4 4M13 6l4 4-4 4M11 4l-2 12'),
  pdf: P('M5 3h7l3 3v11H5zM12 3v3h3M7.5 13v-3h1a1 1 0 010 2h-1M11 13v-3h1.5M11 11.5h1.2'),
  save: P('M4 4h10l2 2v10H4zM7 4v4h6V4M7 16v-4h6v4'),
  folder: P('M3 5h5l1.5 2H17v9H3z'),
  undo: P('M7 7L3.5 10.5 7 14M3.5 10.5H12a4.5 4.5 0 010 9h-2'),
  redo: P('M13 7l3.5 3.5L13 14M16.5 10.5H8a4.5 4.5 0 000 9h2'),
};

export function icon(name, size = 16) {
  const body = ICONS[name] || ICONS.info;
  const span = document.createElement('span');
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;
  return span;
}

export function iconSVG(name, size = 16) {
  return `<svg viewBox="0 0 20 20" width="${size}" height="${size}">${ICONS[name] || ICONS.info}</svg>`;
}

/* Original PageKerner mark: a folded page seen face-on — two page faces
   meeting at a central fold, with a red spine marking the crease. Glyph-only,
   so it can't be mistaken for another app's logo. */
const BRAND_GLYPH =
  '<polygon points="15,7.5 6,11.5 6,26.5 15,24.5" fill="#e6e8eb"/>' +
  '<polygon points="17,7.5 26,11.5 26,26.5 17,24.5" fill="#8a9098"/>' +
  '<rect x="15" y="7.5" width="2" height="17" fill="#d6182c"/>';
export function brandIcon(size = 16) {
  const span = document.createElement('span');
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true">${BRAND_GLYPH}</svg>`;
  return span;
}
export const BRAND_SVG_INNER = BRAND_GLYPH;

/* Wordmark: Besley italic with per-pair kerning tuned for "PageKerner".
   The capital transitions (P→a, e→K, K→e) are tightened so spacing reads
   optically even across the whole word instead of leaving the capitals loose. */
export function brandWordmark() {
  const span = document.createElement('span');
  span.className = 'wordmark';
  span.innerHTML =
    '<span>P</span><span class="kp">a</span><span>g</span><span>e</span>' +
    '<span class="ek">K</span><span class="ke">e</span><span>r</span><span>n</span><span>e</span><span>r</span>';
  return span;
}

/* -------------------------------- tooltips -------------------------------- */

let tipEl = null, tipTimer = null;
export function attachTooltip(node, text, shortcut = '') {
  node.addEventListener('mouseenter', () => {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      removeTip();
      tipEl = el('div', { class: 'tooltip' }, text, shortcut ? el('span', { class: 'key' }, shortcut) : null);
      document.body.append(tipEl);
      const r = node.getBoundingClientRect();
      const tr = tipEl.getBoundingClientRect();
      let left = r.left + r.width / 2 - tr.width / 2;
      let top = r.bottom + 6;
      if (top + tr.height > innerHeight - 4) top = r.top - tr.height - 6;
      left = Math.max(4, Math.min(innerWidth - tr.width - 4, left));
      tipEl.style.left = left + 'px';
      tipEl.style.top = top + 'px';
    }, 420);
  });
  node.addEventListener('mouseleave', () => { clearTimeout(tipTimer); removeTip(); });
  node.addEventListener('mousedown', () => { clearTimeout(tipTimer); removeTip(); });
}
function removeTip() { tipEl?.remove(); tipEl = null; }

/* --------------------------------- menus --------------------------------- */

let openMenu = null;
export function closeMenus() { openMenu?.remove(); openMenu = null; $$('.menu-item.open').forEach(n => n.classList.remove('open')); }

export function showMenu(anchor, items, opts = {}) {
  closeMenus();
  const dd = el('div', { class: 'dropdown' });
  for (const it of items) {
    if (it.sep) { dd.append(el('div', { class: 'sep' })); continue; }
    if (it.label && it.group) { dd.append(el('div', { class: 'group-label' }, it.label)); continue; }
    const row = el('div', {
      class: 'mi' + (it.disabled ? ' disabled' : ''),
      onclick: (e) => { e.stopPropagation(); closeMenus(); it.action?.(); },
    },
      it.icon ? icon(it.icon, 13) : (it.checked != null ? el('span', { style: { width: '13px', display: 'inline-flex' } }, it.checked ? icon('check', 13) : null) : null),
      el('span', {}, it.label),
      it.shortcut ? el('span', { class: 'shortcut' }, it.shortcut) : null,
    );
    dd.append(row);
  }
  document.body.append(dd);
  const r = anchor.getBoundingClientRect();
  const dr = dd.getBoundingClientRect();
  let left = opts.alignRight ? r.right - dr.width : r.left;
  let top = opts.below === false ? r.top - dr.height : r.bottom + 2;
  left = Math.max(4, Math.min(innerWidth - dr.width - 4, left));
  top = Math.max(4, Math.min(innerHeight - dr.height - 4, top));
  dd.style.left = left + 'px'; dd.style.top = top + 'px';
  openMenu = dd;
  if (opts.markOpen) anchor.classList.add('open');
  return dd;
}

document.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.contains(e.target) && !e.target.closest('.menu-item')) closeMenus();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });

/* --------------------------------- modals --------------------------------- */

export function modal({ title, content, footer, wide = false, onClose }) {
  const back = el('div', { class: 'modal-backdrop' });
  const box = el('div', { class: 'modal' + (wide ? ' wide' : '') });
  const close = () => { back.remove(); onClose?.(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  box.append(
    el('header', {}, title, el('div', { class: 'spacer' }), el('span', { class: 'close', onclick: close }, icon('x', 14))),
    el('div', { class: 'content' }, content),
  );
  if (footer) box.append(el('footer', {}, footer));
  back.append(box);
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  return { close, box, back };
}

/* --------------------------------- toasts --------------------------------- */

let toastStack = null;
export function toast(message, kind = 'info', ms = 3600) {
  if (!toastStack) { toastStack = el('div', { class: 'toast-stack' }); document.body.append(toastStack); }
  const t = el('div', { class: 'toast ' + (kind === 'info' ? '' : kind) }, message);
  toastStack.append(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .2s'; setTimeout(() => t.remove(), 220); }, ms);
  return t;
}

/* ------------------------------ form controls ------------------------------ */

export function numberField(label, value, onChange, { step = 1, min, max, suffix = '', width } = {}) {
  const input = el('input', {
    type: 'number', value: String(value), step: String(step),
    ...(min != null ? { min: String(min) } : {}), ...(max != null ? { max: String(max) } : {}),
    ...(width ? { style: { width } } : {}),
  });
  input.addEventListener('change', () => onChange(parseFloat(input.value)));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { input.blur(); }
    e.stopPropagation();
  });
  // Scrub: drag the label to change the value.
  const lab = el('label', {}, label);
  if (label) {
    lab.style.cursor = 'ew-resize';
    lab.addEventListener('mousedown', e => {
      e.preventDefault();
      const startX = e.clientX, startV = parseFloat(input.value) || 0;
      const move = ev => {
        const dv = (ev.clientX - startX) * step * (ev.shiftKey ? 10 : 1);
        const nv = startV + dv;
        input.value = String(Math.round(nv * 1000) / 1000);
        onChange(parseFloat(input.value));
      };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    });
  }
  return el('div', { class: 'field' }, label ? lab : null, input, suffix ? el('span', { class: 'opt-label' }, suffix) : null);
}

export function textField(label, value, onChange, opts = {}) {
  const input = el('input', { type: 'text', value: value ?? '', ...opts });
  input.addEventListener('change', () => onChange(input.value));
  input.addEventListener('keydown', e => e.stopPropagation());
  return el('div', { class: 'field' }, label ? el('label', {}, label) : null, input);
}

export function selectField(label, value, options, onChange) {
  const sel = el('select', {}, ...options.map(o => {
    const val = typeof o === 'object' ? o.value : o;
    const txt = typeof o === 'object' ? o.label : o;
    return el('option', { value: String(val), ...(String(val) === String(value) ? { selected: true } : {}) }, txt);
  }));
  sel.addEventListener('change', () => onChange(sel.value));
  return el('div', { class: 'field' }, label ? el('label', {}, label) : null, sel);
}

export function checkField(label, checked, onChange) {
  const cb = el('input', { type: 'checkbox', ...(checked ? { checked: true } : {}) });
  cb.addEventListener('change', () => onChange(cb.checked));
  return el('label', { class: 'field', style: { cursor: 'default' } }, cb, el('span', { style: { fontSize: '11px', color: 'var(--text-dim)' } }, label));
}

export function segmented(options, value, onChange, iconsMode = false) {
  const wrap = el('div', { class: 'seg' + (iconsMode ? ' icons' : '') });
  for (const o of options) {
    const b = el('button', {
      class: o.value === value ? 'on' : '',
      onclick: () => { onChange(o.value); $$('button', wrap).forEach(x => x.classList.remove('on')); b.classList.add('on'); },
    }, iconsMode ? icon(o.icon || o.value, 13) : (o.label ?? o.value));
    if (o.tip) attachTooltip(b, o.tip);
    wrap.append(b);
  }
  return wrap;
}

export function section(title, content, { collapsed = false, actions = null } = {}) {
  const sec = el('div', { class: 'panel-section' + (collapsed ? ' collapsed' : '') });
  const head = el('header', {}, el('span', { class: 'chev' }, '▼'), title, el('div', { style: { flex: '1' } }), actions);
  head.addEventListener('click', e => { if (e.target.closest('button')) return; sec.classList.toggle('collapsed'); });
  sec.append(head, el('div', { class: 'section-content' }, content));
  return sec;
}

export function download(filename, data, mime = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function pickFile(accept = '*/*', multiple = false) {
  return new Promise(resolve => {
    const input = el('input', { type: 'file', accept, ...(multiple ? { multiple: true } : {}), style: { display: 'none' } });
    input.addEventListener('change', () => { resolve(multiple ? [...input.files] : input.files[0]); input.remove(); });
    document.body.append(input); input.click();
  });
}

export const readFileBytes = f => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(new Uint8Array(r.result));
  r.onerror = rej;
  r.readAsArrayBuffer(f);
});

export const readFileDataURL = f => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = rej;
  r.readAsDataURL(f);
});