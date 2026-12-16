/** Turn parsed Markdown into paragraphs that use this document's styles, adding the styles it lacks. */
import { uid } from '../core/events.js';

export const CODE_FONT = 'JetBrains Mono';

export function blocksFromMarkdown(doc, items, { bodyStyle } = {}) {
  const styles = () => doc.data.paraStyles;
  const named = name => styles().find(s => s.name.toLowerCase() === name.toLowerCase());
  const body = named('Body') || doc.paraStyle(bodyStyle) || styles()[0];
  const bodyAttrs = doc.resolveParaStyle(body.id);
  const bodySize = bodyAttrs.charAttrs?.size || 10;
  const add = (name, attrs, extra = {}) => {
    const style = { id: uid('ps'), name, basedOn: body.id, nextStyle: body.id, attrs, ...extra };
    styles().push(style);
    return style;
  };
  const heading = level => {
    const scale = [2.2, 1.6, 1.3, 1.1, 1, 1][level - 1];
    return named(`Heading ${level}`) || add(`Heading ${level}`, {
      align: 'left', firstIndent: 0, outlineLevel: level, spaceBefore: level === 1 ? 0 : Math.round(bodySize * 0.8), spaceAfter: Math.round(bodySize * 0.6),
      leading: 0.4, charAttrs: { size: Math.round(bodySize * scale), weight: 700 },
    });
  };
  const quote = () => named('Block Quote') || add('Block Quote', {
    align: 'left', firstIndent: 0, leftIndent: 14, spaceAfter: bodyAttrs.spaceAfter || 6, charAttrs: { style: 'italic' },
  });
  const code = () => named('Code') || add('Code', {
    align: 'left', firstIndent: 0, hyphenate: false, leftIndent: 8, spaceAfter: bodyAttrs.spaceAfter || 6,
    charAttrs: { font: CODE_FONT, size: Math.round(bodySize * 0.85 * 2) / 2, weight: 400, style: 'normal' },
  });

  const run = r => {
    const attrs = {};
    if (r.bold) attrs.weight = 700;
    if (r.italic) attrs.style = 'italic';
    if (r.strike) attrs.strike = true;
    if (r.link) attrs.link = r.link;
    if (r.code) Object.assign(attrs, { font: CODE_FONT, size: Math.round(bodySize * 0.9 * 2) / 2 });
    return { id: uid('run'), text: r.text, charStyle: null, attrs };
  };

  return items.map(item => {
    const style = item.type === 'heading' ? heading(item.level) : item.type === 'quote' ? quote() : item.type === 'code' ? code() : body;
    const block = doc.makeBlock(style.id);
    block.paraOverrides = {};
    const runs = item.type === 'code' ? [{ id: uid('run'), text: item.text, charStyle: null, attrs: {} }] : item.runs.map(run);
    block.runs = runs.length ? runs : [{ id: uid('run'), text: '', charStyle: null, attrs: {} }];
    if (item.type === 'bullet' || item.type === 'number') {
      block.paraOverrides = {
        bullet: { kind: item.type, marker: '•', numbering: '1.', ...(item.start > 1 ? { start: item.start } : {}) },
        firstIndent: 0, leftIndent: item.depth * 14, spaceAfter: 2,
      };
    }
    return block;
  });
}
