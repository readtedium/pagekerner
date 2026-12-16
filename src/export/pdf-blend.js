/**
 * Blend modes and opacity for Typst PDFs.
 *
 * Typst has no blend modes (and no alpha on CMYK colours), but its PDFs are plain: classic xref
 * table, one resources dict per page, DeviceCMYK colour operators quantised to 1/255. So blended
 * objects are exported to Typst with a unique *sentinel* colour, and after compiling this module
 * rewrites the PDF:
 *
 *   sentinel `c m y k k`   ->   `/GSn gs <real colour>`        (and `K` for strokes)
 *
 * where /GSn is a new ExtGState carrying /BM and /ca /CA. The edit is a standard PDF *incremental
 * update* (new object versions + xref section appended), so nothing else in the file moves.
 *
 * The exporter owns the sentinel table; see TypstExporter.exportForPdf().
 */

const enc = new TextEncoder();
const latin1 = new TextDecoder('latin1');

/** PDF blend-mode names for our `blendMode` values. */
export const PDF_BLEND = {
  multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten',
  'color-dodge': 'ColorDodge', 'color-burn': 'ColorBurn', 'hard-light': 'HardLight', 'soft-light': 'SoftLight',
  difference: 'Difference', exclusion: 'Exclusion', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};

/** Sentinel CMYK bytes for table index i. Stays clear of anything a UI colour is likely to produce. */
export function sentinelBytes(i, salt = 0) {
  return [i & 255, (i >> 8) & 255, (0xA5 + salt * 7) & 255, 0x01];
}

const num = (n) => (Math.round(n * 1e5) / 1e5).toString();

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}
async function deflate(bytes) {
  const cs = new CompressionStream('deflate');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

/** Real colour -> PDF colour operator string (fill `fill=true` or stroke). */
function colorOp(real, fill) {
  if (real.space === 'rgb') return `${num(real.r / 255)} ${num(real.g / 255)} ${num(real.b / 255)} ${fill ? 'rg' : 'RG'}`;
  if (real.space === 'gray') return `${num(real.l / 100)} ${fill ? 'g' : 'G'}`;
  return `${num(real.c / 100)} ${num(real.m / 100)} ${num(real.y / 100)} ${num(real.k / 100)} ${fill ? 'k' : 'K'}`;
}

/**
 * @param {Uint8Array} pdf       compiled PDF (classic xref, as produced by Typst)
 * @param {Array} table          entries { bytes:[c,m,y,k], real:{space,...}, blend, alpha } — index = sentinel id
 * @returns {Promise<{pdf: Uint8Array, patched: number, objects: number}>} patched = colour operators rewritten
 */
export async function applyBlends(pdf, table) {
  if (!table?.length) return { pdf, patched: 0, objects: 0 };
  const text = latin1.decode(pdf);

  // --- find the last xref/trailer ---
  const sx = text.lastIndexOf('startxref');
  if (sx < 0) throw new Error('pdf-blend: no startxref');
  const prev = parseInt(text.slice(sx + 9).trim(), 10);
  const tr = text.lastIndexOf('trailer');
  if (tr < 0 || !/xref/.test(text.slice(prev, prev + 8))) throw new Error('pdf-blend: unsupported xref (not a classic table)');
  const trailer = text.slice(tr + 7, sx);
  const size = parseInt(/\/Size\s+(\d+)/.exec(trailer)?.[1], 10);
  if (!size) throw new Error('pdf-blend: no /Size in trailer');

  const objAt = (n) => {
    const m = new RegExp(`(?:^|[\\r\\n])${n} 0 obj`).exec(text);
    if (!m) return null;
    const start = m.index + (m[0][0] === '\n' || m[0][0] === '\r' ? 1 : 0);
    const end = text.indexOf('endobj', start);
    return { start, end, body: text.slice(start, end) };
  };

  // Sentinel lookup: "c,m,y,k" bytes -> table entry.
  const bySentinel = new Map(table.map((e, i) => [e.bytes.join(','), { ...e, i }]));

  // --- pages -> resources + content streams ---
  const pages = [...text.matchAll(/(\d+) 0 obj\s*<<([^]*?)>>\s*endobj/g)]
    .filter(m => /\/Type\s*\/Page(?![a-z])/.test(m[2]))
    .map(m => ({ n: +m[1], dict: m[2] }));

  const newObjs = [];          // { n, data: Uint8Array|string }
  let nextNum = size;
  const gsNums = new Map();    // gs key -> object number
  const gsFor = (blend, alpha) => {
    const key = `${blend}|${alpha}`;
    if (!gsNums.has(key)) {
      const n = nextNum++;
      gsNums.set(key, n);
      newObjs.push({ n, data: `${n} 0 obj\n<</Type/ExtGState/BM/${blend}/ca ${num(alpha)}/CA ${num(alpha)}/AIS false>>\nendobj\n` });
    }
    return gsNums.get(key);
  };

  let patched = 0;
  const resourceAdds = new Map();   // resources obj number -> Map(name -> gs obj number)

  for (const page of pages) {
    const cm = /\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/.exec(page.dict);
    const rm = /\/Resources\s*(\d+)\s+0\s+R/.exec(page.dict);
    if (!cm || !rm) continue;                       // inline /Resources: not produced by Typst
    const contentRefs = [...cm[1].matchAll(/(\d+)\s+0\s+R/g)].map(m => +m[1]);
    const resNum = +rm[1];
    const used = new Map();                         // gs name -> number, for this page's resources

    for (const cn of contentRefs) {
      const o = objAt(cn);
      if (!o) continue;
      const sm = /<<([^]*?)>>\s*stream\r?\n/.exec(o.body);
      if (!sm) continue;
      const dataStart = o.start + sm.index + sm[0].length;
      const dataEnd = text.indexOf('endstream', dataStart);
      let raw = pdf.subarray(dataStart, dataEnd);
      // Trim the single EOL before `endstream`.
      if (raw[raw.length - 1] === 0x0a) raw = raw.subarray(0, raw.length - (raw[raw.length - 2] === 0x0d ? 2 : 1));
      const flate = /\/FlateDecode/.test(sm[1]);
      const content = latin1.decode(flate ? await inflate(raw) : raw);

      let changed = 0;
      const out = content.replace(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) ([kK])(?![A-Za-z])/g, (all, c, m, y, k, op) => {
        const key = [c, m, y, k].map(v => Math.round(parseFloat(v) * 255)).join(',');
        const e = bySentinel.get(key);
        if (!e) return all;
        changed++;
        const gsn = gsFor(e.blend, e.alpha);
        const name = `GSb${gsn}`;
        used.set(name, gsn);
        return `/${name} gs ${colorOp(e.real, op === 'k')}`;
      });
      if (!changed) continue;
      patched += changed;
      const body = enc.encode(out);
      const packed = flate ? await deflate(body) : body;
      const hdr = sm[1].replace(/\/Length\s+\d+/, `/Length ${packed.length}`);
      newObjs.push({ n: cn, data: concat(enc.encode(`${cn} 0 obj\n<<${hdr}>>\nstream\n`), packed, enc.encode('\nendstream\nendobj\n')) });
    }
    if (used.size) {
      const cur = resourceAdds.get(resNum) || new Map();
      for (const [k, v] of used) cur.set(k, v);
      resourceAdds.set(resNum, cur);
    }
  }

  if (!patched) return { pdf, patched: 0, objects: 0 };

  // --- resources: add the ExtGState entries ---
  for (const [rn, adds] of resourceAdds) {
    const o = objAt(rn);
    let body = o.body.replace(/^\d+ 0 obj\s*/, '').replace(/\s*$/, '');
    const entries = [...adds].map(([name, n]) => `/${name} ${n} 0 R`).join('');
    if (/\/ExtGState\s*<</.test(body)) body = body.replace(/\/ExtGState\s*<</, m => m + entries);
    else if (/\/ExtGState\s*\d+\s+0\s+R/.test(body)) throw new Error('pdf-blend: indirect /ExtGState not supported');
    else body = body.replace(/>>\s*$/, `/ExtGState<<${entries}>>>>`);
    newObjs.push({ n: rn, data: `${rn} 0 obj\n${body}\nendobj\n` });
  }

  // --- incremental update ---
  const parts = [pdf];
  if (pdf[pdf.length - 1] !== 0x0a) parts.push(enc.encode('\n'));
  let offset = parts.reduce((a, p) => a + p.length, 0);
  const entries = [];
  for (const o of newObjs.sort((a, b) => a.n - b.n)) {
    const bytes = typeof o.data === 'string' ? enc.encode(o.data) : o.data;
    entries.push({ n: o.n, offset });
    parts.push(bytes);
    offset += bytes.length;
  }
  // xref subsections: group consecutive object numbers.
  let xref = 'xref\n';
  for (let i = 0; i < entries.length;) {
    let j = i; while (j + 1 < entries.length && entries[j + 1].n === entries[j].n + 1) j++;
    xref += `${entries[i].n} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) xref += `${String(entries[k].offset).padStart(10, '0')} 00000 n \n`;
    i = j + 1;
  }
  const keep = ['Root', 'Info', 'ID'].map(k => new RegExp(`/${k}\\s*(\\[[^\\]]*\\]|\\d+\\s+0\\s+R)`).exec(trailer)).filter(Boolean).map(m => m[0]).join('');
  const newSize = Math.max(size, nextNum);
  xref += `trailer\n<</Size ${newSize}${keep}/Prev ${prev}>>\nstartxref\n${offset}\n%%EOF\n`;
  parts.push(enc.encode(xref));
  return { pdf: concat(...parts), patched, objects: newObjs.length };
}

function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((a, b) => a + b.length, 0));
  let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
