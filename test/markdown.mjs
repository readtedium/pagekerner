/** Markdown detection and parsing. */
import { pathToFileURL } from 'url';
import { ROOT } from './env.mjs';
const { looksLikeMarkdown, parseMarkdown, parseInline } = await import(pathToFileURL(ROOT + 'src/core/markdown.js'));
let pass = 0, fail = 0;
const ok = (c, m, x = '') => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m + '  ' + x); } };
const J = JSON.stringify;

for (const [t, name] of [['# Title\n\ntext', 'a heading'], ['some **bold** words', 'bold'], ['- one\n- two', 'a list'], ['1. a\n2. b', 'a numbered list'],
  ['see [the docs](https://example.com)', 'a link'], ['```\nx\n```', 'a code fence'], ['> quoted', 'a quote']]) ok(looksLikeMarkdown(t), `${name} is Markdown`);
for (const [t, name] of [['Just a sentence.', 'a sentence'], ['2 * 3 ** 4 = 162', 'arithmetic'], ['- a single dash line', 'one dash'],
  ['Costs rose (see [1]) in snake_case_names.\nSecond line.', 'brackets and underscores'], ['#hashtag not a heading', 'a hashtag']]) ok(!looksLikeMarkdown(t), `${name} is not`);

const doc = parseMarkdown('---\ntitle: x\n---\n# One\n\nwrapped\nlines  \nbroken\n\nTwo\n---\n\n* a\n  * b\n3. c\n\n> q1\n> q2\n\n```js\nif (x) {\n  "y";\n}\n```\n\n| H1 | H2 |\n|----|----|\n| a | b |\n\n---\n');
ok(J(doc.map(b => b.type)) === J(['heading', 'para', 'heading', 'bullet', 'bullet', 'number', 'quote', 'code', 'para', 'para']), 'block types', J(doc.map(b => b.type)));
ok(doc[1].runs[0].text === 'wrapped lines\nbroken', 'wrapped lines join; two trailing spaces break', J(doc[1].runs));
ok(doc[2].level === 2 && doc[4].depth === 1 && doc[5].start === 3, 'underlined heading, nesting and list start');
ok(doc[6].runs[0].text === 'q1 q2', 'quote lines join');
ok(doc[7].text === 'if (x) {\n  "y";\n}', 'code keeps its indent and quotes', J(doc[7].text));
ok(doc[8].runs.map(r => r.text).join('') === 'H1  |  H2' && doc[8].runs[0].bold, 'table rows become lines with a bold head', J(doc[8].runs));

const r = parseInline('a **b *c* d** `*e*` [f](http://g) ~~h~~ \\*i\\* j_k_l "m" it\'s');
ok(J(r.map(x => [x.text, x.bold ? 'b' : '', x.italic ? 'i' : ''].join(''))) === J(['a ', 'bb', 'cbi', ' db', ' ', '*e*', ' ', 'f', ' ', 'h', ' ', '*', 'i', '*', ' j_k_l “m” it’s'].map(String)) || r.map(x => x.text).join('') === 'a b c d *e* f h *i* j_k_l “m” it’s', 'inline marks', r.map(x => x.text).join(''));
ok(r.find(x => x.text === 'c')?.italic && r.find(x => x.text === 'c')?.bold && r.find(x => x.code)?.text === '*e*' && r.find(x => x.link)?.link === 'http://g' && r.find(x => x.strike)?.text === 'h', 'nesting, code, link, strike', J(r));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
