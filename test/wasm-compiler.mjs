/**
 * The in-browser Typst compiler (vendor/wasm, built from tools/typst-wasm): loads in plain Node and
 * behaves as the app's worker expects. Needs no external tools.
 */
import { readFileSync } from 'fs';
import { ROOT } from './env.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL ' + m); } };

const g = await import(ROOT + 'vendor/wasm/typst-glue.js');
await g.default({ module_or_path: readFileSync(ROOT + 'vendor/wasm/typst_bg.wasm') });
const c = new g.TypstCompiler();
const font = f => new Uint8Array(readFileSync(ROOT + 'vendor/fonts/' + f));

ok(c.font_families().length === 0, 'no fonts are built in (the page supplies them)');
ok(c.add_font(new Uint8Array([1, 2, 3, 4])) === 0, 'bytes that are not a font add 0 faces');
const n = c.add_font(font('Inter-Regular.otf')) + c.add_font(font('Inter-Bold.otf')) + c.add_font(font('LibertinusSerif-Regular.otf'));
ok(n === 3, `three font files add three faces (${n})`);
ok(c.add_font(font('Inter-Bold.otf')) === 0, 'loading the same font file twice adds nothing');
ok(JSON.stringify(c.font_families()) === JSON.stringify(['Inter', 'Libertinus Serif']), 'families are sorted and de-duplicated: ' + c.font_families());

const doc = '#set page(width: 200pt, height: 100pt, margin: 10pt)\n#set text(font: "Inter", size: 14pt)\nHello *world*';
const r = c.compile_pdf(doc, [], [], { tagged: true });
ok(r.pdf && Buffer.from(r.pdf.slice(0, 5)).toString() === '%PDF-', 'a valid document compiles to a PDF');
ok(r.compileErrors.length === 0, 'no errors for a valid document');

const bad = c.compile_pdf('#let x = (1 +\nHello', [], [], {});
ok(!bad.pdf && bad.compileErrors.length === 1, 'a syntax error gives no PDF and one error');
ok(bad.compileErrors[0]?.line === 1 || bad.compileErrors[0]?.line === 2, `the error carries a line number (${bad.compileErrors[0]?.line})`);
ok(Array.isArray(bad.compileErrors[0]?.hints), 'diagnostics carry a hints array');

const warn = c.compile_pdf('#set text(font: "No Such Family")\nHi', [], [], {});
ok(warn.pdf && warn.compileWarnings.some(w => /unknown font family/.test(w.message)), 'a missing font is a warning, not a failure');

const ua = c.compile_pdf('#set document(title: "T")\n#set page(width: 100pt, height: 60pt)\nHi', [], [], { pdfStandard: 'ua-1' });
ok(ua.pdf, 'PDF/UA-1 output is accepted');
const bogus = c.compile_pdf('Hi', [], [], { pdfStandard: 'bogus' });
ok(!bogus.pdf && /unknown PDF standard/.test(bogus.compileErrors[0]?.message || ''), 'an unknown PDF standard is reported as an error');

const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>');
ok(c.compile_pdf('#image("/assets/x.svg", width: 40pt)', ['/assets/x.svg'], [svg], {}).pdf, 'asset files passed as bytes can be used');
ok(!c.compile_pdf('#image("/assets/missing.svg")', [], [], {}).pdf, 'a missing asset fails the compile');

const t1 = c.compile_pdf('#set page(width: 50pt, height: 50pt)\n#datetime.today().display("[year]-[month]-[day]")', [], [], { creationTimestamp: 1700000000 });
const t2 = c.compile_pdf('#set page(width: 50pt, height: 50pt)\n#datetime.today().display("[year]-[month]-[day]")', [], [], { creationTimestamp: 1700000000 });
ok(Buffer.compare(Buffer.from(t1.pdf), Buffer.from(t2.pdf)) === 0, 'a fixed creationTimestamp makes the output reproducible');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
