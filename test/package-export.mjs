/**
 * Export as Typst package: the generated package installs into a Typst package folder, a consumer
 * document compiles against it, `typst init` makes a starter from it, and a style looks identical
 * in the package and in the document it came from.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import { ROOT as root, TYPST, work } from './env.mjs';

globalThis.document = { fonts: { add() {} } };
globalThis.FontFace = class { async load() {} };
globalThis.fetch = async (u) => {
  const b = readFileSync(root + u);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString()), text: async () => b.toString() };
};
const F = await import(pathToFileURL(root + 'src/render/fonts.js')); await F.Fonts.load();
const D = await import(pathToFileURL(root + 'src/doc/document.js'));
const E = await import(pathToFileURL(root + 'src/export/typst.js'));
const K = await import(pathToFileURL(root + 'src/export/package.js'));
const Z = await import(pathToFileURL(root + 'src/doc/package.js'));
const COL = await import(pathToFileURL(root + 'src/core/color.js'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const d = new D.Document(D.Document.blankData({ facingPages: true }));
d.data.meta.title = 'Brand Kit'; d.data.meta.author = 'Ada Lovelace';
d.data.setup.margin = { top: 20, bottom: 25, inside: 30, outside: 15 };
d.data.paraStyles.push(
  { id: 'ps_h1', name: 'Heading 1', basedOn: null, nextStyle: null, attrs: { align: 'left', leading: 0.4, charAttrs: { font: 'Work Sans', size: 24, weight: 700, fill: COL.cmyk(90, 60, 0, 10) } } },
  { id: 'ps_body', name: 'Body', basedOn: null, nextStyle: null, attrs: { align: 'justify', leading: 0.65, hyphenate: true, firstIndent: 12, charAttrs: { font: 'Libertinus Serif', size: 10 } } },
  { id: 'ps_h1b', name: 'heading 1', basedOn: null, nextStyle: null, attrs: { align: 'center', charAttrs: { size: 30 } } });
d.data.charStyles.push({ id: 'cs_em', name: 'Emphasis', basedOn: null, attrs: { style: 'italic', weight: 600 } });
d.data.swatches.push({ id: 'sw_brand', name: 'Brand Blue', color: COL.cmyk(90, 60, 0, 10), kind: 'process' });

const meta = { name: 'brand-kit', version: '0.1.0', license: 'MIT', authors: ['Ada Lovelace'], description: 'Brand styles', year: 2026 };

console.log('--- validation');
ok(K.validateMeta({ ...meta, name: 'Brand Kit' }).length === 1 && K.validateMeta({ ...meta, version: '1.0' }).length === 1 && K.validateMeta({ ...meta, license: '' }).length === 1 && !K.validateMeta(meta).length,
  'bad name, version and license are reported; good metadata passes');
ok(K.defaultPackageName(d) === 'brand-kit', 'the default name comes from the title');
let threw = false; try { K.buildTypstPackage(d, { ...meta, name: 'No Good' }); } catch (e) { threw = true; }
ok(threw, 'building with invalid metadata throws');

console.log('--- contents');
const pkg = K.buildTypstPackage(d, meta);
const names = pkg.files.map(f => f.name).sort();
ok(names.join() === ['brand-kit/0.1.0/LICENSE', 'brand-kit/0.1.0/README.md', 'brand-kit/0.1.0/lib.typ', 'brand-kit/0.1.0/template/main.typ', 'brand-kit/0.1.0/typst.toml'].join(), `files: ${names.map(n => n.replace('brand-kit/0.1.0/', '')).join(', ')}`);
const get = (n) => pkg.files.find(f => f.name === 'brand-kit/0.1.0/' + n).data;
ok(/^name = "brand-kit"$/m.test(get('typst.toml')) && /^version = "0.1.0"$/m.test(get('typst.toml')) && /^license = "MIT"$/m.test(get('typst.toml')) && /\[template\]/.test(get('typst.toml')), 'typst.toml has the package fields and a [template] section');
ok(/Copyright \(c\) 2026 Ada Lovelace/.test(get('LICENSE')), 'the MIT LICENSE names the author');
ok(pkg.styles.join() === 'ps-basic-paragraph,ps-heading-1,ps-body,ps-heading-1-2,cs-emphasis', `style functions get clean, unique names (${pkg.styles.join(', ')})`);
ok(!/ps-heading-1-[0-9a-f]{4}\b/.test(get('lib.typ')) || /ps-heading-1-2/.test(get('lib.typ')), 'no internal id suffixes leak into the names');
const lib = get('lib.typ');
const top = [...lib.matchAll(/^#let ([\w-]+)/gm)].map(m => m[1]);
const builtins = ['red', 'blue', 'green', 'black', 'white', 'yellow', 'text', 'par', 'page', 'heading', 'title', 'strong', 'emph', 'link', 'quote'];
ok(!top.some(n => builtins.includes(n)), `top-level names cannot shadow Typst built-ins (${top.join(', ')})`);
ok(/#let swatches = \(/.test(lib) && /brand-blue: cmyk\(/.test(lib) && !/^\s*(none|registration):/m.test(lib), 'swatches are one dictionary (no None / Registration)');
ok(pkg.warnings.length === 0, `no warnings (${pkg.warnings.join('; ') || 'none'})`);
const other = K.buildTypstPackage(d, { ...meta, license: 'Apache-2.0' });
ok(!other.files.some(f => /LICENSE$/.test(f.name)) && other.warnings.some(w => /LICENSE/.test(w)), 'a non-MIT license is recorded, with a warning to add the text');

console.log('--- installs and compiles with the real Typst');
if (!TYPST) { console.log('  (skipped: no typst binary)'); }
else {
  const dir = work('pkg-export-' + process.pid);   // fresh each run: typst init refuses an existing folder
  const pkgs = dir + '/packages/local';
  mkdirSync(pkgs, { recursive: true });
  const unzipped = await Z.readZip(pkg.zip, { lookThroughFolder: false });       // the zip itself is what a user would unzip into packages/local/
  for (const [n, data] of unzipped) { mkdirSync(dirname(`${pkgs}/${n}`), { recursive: true }); writeFileSync(`${pkgs}/${n}`, data); }
  ok(unzipped.has('brand-kit/0.1.0/typst.toml'), 'the zip unpacks to <name>/<version>/ (drop into packages/local/)');
  const tc = (src, out, args = []) => {
    writeFileSync(dir + '/doc.typ', src);
    return execFileSync(TYPST, ['compile', '--ignore-system-fonts', '--font-path', root + 'vendor/fonts', '--package-path', dir + '/packages', ...args, dir + '/doc.typ', out], { stdio: 'pipe' });
  };
  try {
    tc(`#import "${pkg.import}": *\n#show: template\n#ps-heading-1[Hello]\n#ps-body[Body text with #cs-emphasis[emphasis].]\n#box(width: 1em, height: 1em, fill: swatches.brand-blue)`, dir + '/consumer.pdf');
    ok(true, 'a consumer document imports the package and uses styles, swatches and the template');
  } catch (e) { ok(false, 'consumer compile: ' + String(e.stderr || e.message).slice(0, 300)); }
  try {
    execFileSync(TYPST, ['init', '--package-path', dir + '/packages', pkg.import, dir + '/starter'], { stdio: 'pipe' });
    const main = readFileSync(dir + '/starter/main.typ', 'utf8');
    ok(/#import "@local\/brand-kit:0\.1\.0": \*/.test(main) && /#ps-heading-1\[Heading 1\]/.test(main), '`typst init` creates a starter that shows every style');
    execFileSync(TYPST, ['compile', '--ignore-system-fonts', '--font-path', root + 'vendor/fonts', '--package-path', dir + '/packages', dir + '/starter/main.typ', dir + '/starter.pdf'], { stdio: 'pipe' });
    ok(true, 'the starter compiles');
  } catch (e) { ok(false, 'typst init / starter: ' + String(e.stderr || e.message).slice(0, 300)); }

  // A style must look the same in the package as in the document it came from.
  try {
    const ex = new E.TypstExporter(d, {});
    const styleDefs = ex.styleFunctions();
    const docName = /#let (ps-body-\w+)\(body\)/.exec(styleDefs)[1];
    const docName2 = /#let (ps-heading-1-\w+)\(body\)/.exec(styleDefs)[1];
    const text = '[A paragraph of sample text that is long enough to wrap onto more than one line, so that hyphenation, justification and the first-line indent all show. #lorem(18)]';
    const header = '#set page(width: 160mm, height: 90mm, margin: 10mm)\n#set text(font: ("Libertinus Serif"), size: 10pt)\n';
    tc(header + styleDefs + `\n#${docName2}[Title]\n#${docName}${text}`, dir + '/a.png', ['--ppi', '60']);
    tc(`#import "${pkg.import}": *\n#set page(width: 160mm, height: 90mm, margin: 10mm)\n#set text(font: ("Libertinus Serif"), size: 10pt)\n#ps-heading-1[Title]\n#ps-body${text}`, dir + '/b.png', ['--ppi', '60']);
    ok(readFileSync(dir + '/a.png').equals(readFileSync(dir + '/b.png')), 'a style renders pixel-identically in the package and in the document it came from');
  } catch (e) { ok(false, 'parity compile: ' + String(e.stderr || e.message).slice(0, 300)); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
