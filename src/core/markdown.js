/**
 * Markdown, read into a flat list of paragraphs: what a page layout has styles for. Not a full
 * CommonMark implementation; anything it does not recognise comes through as text.
 *
 *   { type: 'heading', level, runs } | { type: 'para' | 'quote', runs }
 *   { type: 'bullet' | 'number', depth, runs } | { type: 'code', text }
 *   runs: [{ text, bold?, italic?, strike?, code?, link? }]
 */

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const FENCE = /^ {0,3}(```|~~~)/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const RULE = /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const TABLE_DIVIDER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** Whether pasted text is Markdown, as opposed to prose that merely contains a dash or an asterisk. */
export function looksLikeMarkdown(text) {
  const t = String(text);
  const count = re => (t.match(re) || []).length;
  return /^ {0,3}#{1,6}[ \t]+\S/m.test(t)
    || count(/^ {0,3}(```|~~~)/gm) >= 2
    || /\[[^\]\n]+\]\((https?:|mailto:|#|\/|\.)[^)\s]*\)/.test(t)
    || /(^|[\s(])(\*\*|__)(?=\S)[^\n]*?\S\2(?=[\s).,;:!?]|$)/m.test(t)
    || count(/^[ \t]*[-*+][ \t]+\S/gm) >= 2
    || count(/^[ \t]*\d{1,9}\.[ \t]+\S/gm) >= 2
    || count(/^ {0,3}>[ \t]\S/gm) >= 1;
}

/** Straight quotes to curly ones, as Typst would set them, so the canvas and the PDF agree. */
function smartQuotes(s, before = '') {
  return s.replace(/["']/g, (q, i) => {
    const prev = i ? s[i - 1] : before;
    const opening = !prev || /[\s([{—–-]/.test(prev);
    return q === '"' ? (opening ? '“' : '”') : (opening ? '‘' : '’');
  });
}

const INLINE = [
  { re: /^\\([\\`*_{}[\]()#+\-.!~>|])/, run: m => ({ literal: m[1] }) },
  { re: /^(`+)([\s\S]*?[^`])\1(?!`)/, run: m => ({ literal: m[2].replace(/^ (.*) $/, '$1'), code: true }) },
  { re: /^!\[([^\]]*)\]\([^)]*\)/, run: m => ({ literal: m[1] }) },
  { re: /^\[((?:[^\]\\]|\\.)+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/, inner: m => m[1], run: m => ({ link: m[2] }) },
  { re: /^<((?:https?:|mailto:)[^>\s]+)>/, run: m => ({ literal: m[1], link: m[1] }) },
  { re: /^(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/, inner: m => m[2], run: () => ({ bold: true, italic: true }) },
  { re: /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/, inner: m => m[2], run: () => ({ bold: true }) },
  { re: /^~~(?=\S)([\s\S]*?\S)~~/, inner: m => m[1], run: () => ({ strike: true }) },
  { re: /^\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/, inner: m => m[1], run: () => ({ italic: true }) },
  { re: /^_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])/u, inner: m => m[1], run: () => ({ italic: true }), atWordStart: true },
];

export function parseInline(src, marks = {}) {
  const runs = [];
  let plain = '';
  const emit = (text, extra) => { if (text) runs.push({ text, ...marks, ...extra }); };
  const flush = () => { emit(smartQuotes(plain, runs.at(-1)?.text.at(-1))); plain = ''; };
  for (let i = 0; i < src.length;) {
    const rest = src.slice(i);
    let hit = null;
    if (/^[\\`!\[<*_~]/.test(rest)) {
      for (const rule of INLINE) {
        if (rule.atWordStart && i && /[\p{L}\p{N}]/u.test(src[i - 1])) continue;
        const m = rule.re.exec(rest);
        if (m) { hit = { rule, m }; break; }
      }
    }
    if (!hit) {
      // Take a run of delimiter characters whole, so "a ** b" is not half-read.
      const lump = /^([*_~`])\1*/.exec(rest)?.[0] || rest[0];
      plain += lump; i += lump.length; continue;
    }
    flush();
    const { literal, ...extra } = hit.rule.run(hit.m);
    if (hit.rule.inner) runs.push(...parseInline(hit.rule.inner(hit.m), { ...marks, ...extra }));
    else emit(literal, extra);
    i += hit.m[0].length;
  }
  flush();
  return runs;
}

/** Join wrapped source lines: a space, unless the line asked for a break (two spaces or a backslash). */
function joinLines(lines) {
  return lines.reduce((out, line, i) => {
    const hard = /( {2,}|\\)$/.test(line) && i < lines.length - 1;
    const text = line.replace(/^[ \t]+/, '').replace(/([ \t]+|\\)$/, '');
    return out + text + (i < lines.length - 1 ? (hard ? '\n' : ' ') : '');
  }, '');
}

export function parseMarkdown(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n');
  const out = [];
  let i = 0, para = [];
  const flush = () => { if (para.length) out.push({ type: 'para', runs: parseInline(joinLines(para)) }); para = []; };
  // front matter
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) i = end + 1; }
  // lines that belong to the list item or quote above them
  const continuation = () => lines[i] != null && lines[i].trim() && !HEADING.test(lines[i]) && !ITEM.test(lines[i]) && !QUOTE.test(lines[i]) && !FENCE.test(lines[i]) && !RULE.test(lines[i]);
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { flush(); i++; continue; }
    if ((m = FENCE.exec(line))) {
      flush();
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) body.push(lines[i]);
      i++;
      // Typesetting collapses ordinary spaces at the start of a line; no-break spaces keep the indent.
      out.push({ type: 'code', text: body.join('\n').replace(/\t/g, '    ').replace(/ /g, (s, at, all) => (/(^|\n)[  ]*$/.test(all.slice(0, at)) ? ' ' : ' ')) });
    } else if ((m = HEADING.exec(line))) {
      flush(); out.push({ type: 'heading', level: m[1].length, runs: parseInline(m[2]) }); i++;
    } else if (para.length && /^ {0,3}(=+|-+)[ \t]*$/.test(line)) {      // underlined heading
      out.push({ type: 'heading', level: line.trim()[0] === '=' ? 1 : 2, runs: parseInline(joinLines(para)) }); para = []; i++;
    } else if (RULE.test(line)) {
      flush(); i++;
    } else if (line.includes('|') && TABLE_DIVIDER.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('-')) {
      flush();
      const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const row = (text, head) => ({ type: 'para', runs: cells(text).flatMap((c, n) => [...(n ? [{ text: '  |  ' }] : []), ...parseInline(c, head ? { bold: true } : {})]) });
      out.push(row(line, true));
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) out.push(row(lines[i], false));
    } else if ((m = ITEM.exec(line))) {
      flush();
      const depth = Math.min(4, Math.floor(m[1].replace(/\t/g, '    ').length / 2));
      const body = [m[3].replace(/^\[ \][ \t]+/, '☐ ').replace(/^\[[xX]\][ \t]+/, '☒ ')];
      for (i++; continuation() && /^[ \t]/.test(lines[i]); i++) body.push(lines[i]);
      const start = parseInt(m[2], 10);
      out.push({ type: start >= 0 ? 'number' : 'bullet', depth, ...(start > 1 ? { start } : {}), runs: parseInline(joinLines(body)) });
    } else if ((m = QUOTE.exec(line))) {
      flush();
      const body = [];
      for (; i < lines.length && (m = QUOTE.exec(lines[i])); i++) body.push(m[1]);
      for (const part of body.join('\n').split(/\n[ \t]*\n/)) if (part.trim()) out.push({ type: 'quote', runs: parseInline(joinLines(part.split('\n'))) });
    } else { para.push(line); i++; }
  }
  flush();
  return out;
}
