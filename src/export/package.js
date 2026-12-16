/**
 * Export the document's design system as a Typst package other projects can import.
 *
 *   <name>/<version>/
 *     typst.toml          package manifest (+ [template] so `typst init` works)
 *     lib.typ             swatches, page-setup, template(), one function per paragraph / character style
 *     template/main.typ   a starter document: a specimen of every style
 *     README.md  LICENSE
 *
 * The zip is laid out so unzipping it into Typst's `packages/local/` folder installs it.
 * Page *content* (placed frames) is not part of a package: it is positioned absolutely and cannot
 * flow into someone else's document. What carries over is what a design system is made of.
 *
 * Pure module: no DOM. Reuses the exporter's own style code, so a style behaves identically in the
 * document and in the package.
 */
import { TypstExporter, escStr, SC_SYNTH_DEF } from './typst.js';
import { zip } from './zip.js';
import { typColor } from '../core/color.js';
import { typLen } from '../core/units.js';
import { defaultChar } from '../doc/document.js';

export const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const VERSION_RE = /^\d+\.\d+\.\d+$/;

const slug = (s, fallback) => String(s || '').normalize('NFKD').replace(/[^\x00-\x7F]/g, '').replace(/[^A-Za-z0-9]+/g, '-')
  .replace(/^-|-$/g, '').toLowerCase() || fallback;

/** Unique, readable identifiers: `ps-heading-1`, a second one becomes `ps-heading-1-2`. */
function namer(prefix) {
  const used = new Set();
  return (name) => {
    const base = `${prefix}-${slug(name, 'style')}`;
    let id = base, n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    return id;
  };
}

const toml = (v) => JSON.stringify(String(v));

/** Check the manifest fields; returns a list of readable problems (empty when fine). */
export function validateMeta(m) {
  const errs = [];
  if (!NAME_RE.test(m.name || '')) errs.push('The package name must be lowercase letters, digits and single hyphens, starting with a letter (like "my-style-kit").');
  if (!VERSION_RE.test(m.version || '')) errs.push('The version must look like 0.1.0.');
  if (!String(m.license || '').trim()) errs.push('Choose a license (an SPDX id such as MIT).');
  return errs;
}

export function defaultPackageName(doc) {
  const s = slug(doc.data.meta.title, 'style-kit');
  return /^[a-z]/.test(s) ? s : 'doc-' + s;
}

const MIT = (year, holder) => `MIT License

Copyright (c) ${year} ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

/**
 * Build the package. meta: { name, version, license, authors: [string], description, year? }.
 * Returns { zip: Uint8Array, files: [{name, data}], root, import, styles, swatches, fonts, warnings }.
 */
export function buildTypstPackage(doc, meta) {
  const errs = validateMeta(meta);
  if (errs.length) throw new Error(errs[0]);
  const d = doc.data, s = d.setup;
  const ex = new TypstExporter(doc, {});
  const warnings = [];
  const spec = `@local/${meta.name}:${meta.version}`;
  const root = `${meta.name}/${meta.version}`;

  /* swatches: a dictionary, never top-level names, so `import *` cannot shadow red, blue, black… */
  const swNames = namer('');
  const swatches = [];
  for (const sw of d.swatches) {
    if (!sw.color || sw.kind === 'none' || sw.kind === 'registration') continue;
    const key = swNames(sw.name).replace(/^-/, '');
    swatches.push({ key, name: sw.name, code: typColor(sw.color) });
  }

  /* styles */
  const psName = namer('ps'), csName = namer('cs');
  const para = [], chr = [];
  for (const st of d.paraStyles) {
    const p = doc.resolveParaStyle(st.id);
    const sets = ex.parSets(p);
    const ta = ex.textArgs({ ...defaultChar(), ...(p.charAttrs || {}) });
    if (ta) sets.push(`set text(${ta})`);
    if (p.outlineLevel > 0) sets.push(ex.headingShow(p));
    para.push({ id: psName(st.name), name: st.name,
      code: `#let ${'%ID%'}(body) = {${sets.length ? '\n  ' + sets.join('\n  ') + '\n' : ''}  body\n}` });
  }
  for (const st of d.charStyles) {
    if (!Object.keys(st.attrs || {}).length) continue;
    const c = doc.resolveCharStyle(st.id);
    chr.push({ id: csName(st.name), name: st.name, code: `#let ${'%ID%'}(body) = text(${ex.textArgs(c)})[#body]` });
  }
  const fill = (x) => x.code.replace('%ID%', x.id);
  const fonts = ex.fontList();

  /* page setup, as a dictionary so it can be spread into `set page(..page-setup)` */
  const L = (v) => typLen(v, 'mm');
  const m = s.margin;
  const margin = s.facingPages
    ? `(top: ${L(m.top)}, bottom: ${L(m.bottom)}, inside: ${L(m.inside)}, outside: ${L(m.outside)})`
    : `(top: ${L(m.top)}, bottom: ${L(m.bottom)}, left: ${L(m.inside)}, right: ${L(m.outside)})`;
  const pageArgs = [`width: ${L(s.width)}`, `height: ${L(s.height)}`, `margin: ${margin}`];
  const b = s.bleed || {};
  if (b.top || b.bottom || b.inside || b.outside) pageArgs.push(`bleed: (top: ${L(b.top)}, bottom: ${L(b.bottom)}, left: ${L(b.inside)}, right: ${L(b.outside)})`);
  if (s.facingPages) pageArgs.push(`binding: ${s.binding === 'right' ? 'right' : 'left'}`);
  if (s.pageNumbering && s.pageNumbering !== 'none') pageArgs.push(`numbering: "${escStr(s.pageNumbering)}"`);

  const lang = d.meta.locale || 'en';
  const title = d.meta.title || meta.name;
  const lib = [
    `// ${title} — a Typst style kit exported from PageKerner.`,
    `//`,
    `//   #import "${spec}": *`,
    `//   #show: template`,
    `//   #${para[0] ? para[0].id : 'ps-body'}[Your text]`,
    '',
    `/// Swatches. Use them as \`swatches.${swatches[0]?.key || 'name'}\`; they live in one dictionary so importing \`*\` never shadows Typst's own colors.`,
    `#let swatches = (`,
    ...swatches.map(x => `  ${x.key}: ${x.code},`),
    `)`,
    '',
    `/// The document's page: size, margins, bleed, binding, numbering. Use it as \`set page(..page-setup)\`.`,
    `#let page-setup = (${pageArgs.join(', ')})`,
    '',
    `/// Fonts the styles ask for. They are not bundled with the package; install them or Typst will fall back.`,
    `#let fonts = (${fonts.map(f => `"${escStr(f)}"`).join(', ')}${fonts.length === 1 ? ',' : ''})`,
    '',
    `/// The whole look in one line: \`#show: template\`. Page setup plus the base text and paragraph defaults.`,
    `#let template(body) = {`,
    `  set page(..page-setup)`,
    `  set text(font: fonts, size: 10pt, lang: "${escStr(lang)}")`,
    `  set par(justify: false, leading: 0.65em)`,
    `  body`,
    `}`,
    ...(ex.needsSynthCaps() ? ['', SC_SYNTH_DEF] : []),
    '',
    `// ── Paragraph styles ──`,
    ...para.map(x => `/// ${x.name}\n${fill(x)}`),
    '',
    `// ── Character styles ──`,
    ...chr.map(x => `/// ${x.name}\n${fill(x)}`),
    '',
  ].join('\n');

  const sample = para.map(x => `#${x.id}[${x.name}]`).join('\n\n');
  const chrSample = chr.map(x => `#${x.id}[${x.name}]`).join(' · ');
  const template = [
    `// A starter for the "${title}" style kit. Created with: typst init ${spec}`,
    `#import "${spec}": *`,
    `#show: template`,
    '',
    sample || '// (this document has no paragraph styles yet)',
    chrSample ? `\nCharacter styles: ${chrSample}` : '',
    '',
    swatches.length ? `#v(1em)\n#for (name, c) in swatches [#box(width: 1.2em, height: 1.2em, fill: c, baseline: 20%) #name #h(1em)]` : '',
    '',
  ].join('\n');

  const authors = (meta.authors || []).map(a => String(a).trim()).filter(Boolean);
  const manifest = [
    `[package]`,
    `name = ${toml(meta.name)}`,
    `version = ${toml(meta.version)}`,
    `entrypoint = "lib.typ"`,
    ...(authors.length ? [`authors = [${authors.map(toml).join(', ')}]`] : []),
    `license = ${toml(meta.license)}`,
    `description = ${toml(meta.description || `${title}: paragraph and character styles, swatches and page setup`)}`,
    `compiler = "0.12.0"`,
    '',
    `[template]`,
    `path = "template"`,
    `entrypoint = "main.typ"`,
    '',
  ].join('\n');

  const readme = [
    `# ${title}`,
    '',
    `A Typst style kit exported from PageKerner: ${para.length} paragraph style${para.length === 1 ? '' : 's'}, ${chr.length} character style${chr.length === 1 ? '' : 's'}, ${swatches.length} swatches and the page setup.`,
    '',
    '## Install',
    '',
    `Unzip into Typst's local package folder, so that this folder ends up at \`local/${meta.name}/${meta.version}\`:`,
    '',
    '- Linux: `~/.local/share/typst/packages/`',
    '- macOS: `~/Library/Application Support/typst/packages/`',
    '- Windows: `%APPDATA%\\typst\\packages\\`',
    '',
    '## Use',
    '',
    '```typ',
    `#import "${spec}": *`,
    '#show: template',
    '',
    para[0] ? `#${para[0].id}[${para[0].name}]` : '// …',
    '```',
    '',
    `Or start from the sample document: \`typst init ${spec} my-document\`.`,
    '',
    '## Contents',
    '',
    ...para.map(x => `- \`${x.id}\`: paragraph style "${x.name}"`),
    ...chr.map(x => `- \`${x.id}\`: character style "${x.name}"`),
    '- `swatches`: ' + (swatches.length ? swatches.map(x => `\`${x.key}\``).join(', ') : '(none)'),
    '- `page-setup`, `template`, `fonts`',
    '',
    '## Fonts',
    '',
    'Packages cannot bundle fonts. The styles use: ' + (fonts.join(', ') || '(none)') + '. Install them, or point Typst at a folder with `--font-path`.',
    '',
    '## Publishing',
    '',
    `The sample imports from \`@local\`. To publish to Typst Universe, change it to \`@preview\`, add a template thumbnail, and follow the Universe submission guide.`,
    '',
  ].join('\n');

  const holder = authors[0] || 'the authors';
  const files = [
    { name: `${root}/typst.toml`, data: manifest },
    { name: `${root}/lib.typ`, data: lib },
    { name: `${root}/template/main.typ`, data: template },
    { name: `${root}/README.md`, data: readme },
  ];
  if (meta.license === 'MIT') files.push({ name: `${root}/LICENSE`, data: MIT(meta.year || new Date().getFullYear(), holder) });
  else warnings.push(`Add a LICENSE file for "${meta.license}" before sharing the package; only MIT text is generated.`);
  if (!para.length) warnings.push('This document has no paragraph styles, so the package only carries swatches and page setup.');
  if (!authors.length) warnings.push('No author given; add one to typst.toml before publishing.');

  return { zip: zip(files), files, root, import: spec, styles: [...para, ...chr].map(x => x.id), swatches: swatches.map(x => x.key), fonts, warnings };
}
