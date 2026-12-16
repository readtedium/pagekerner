/**
 * English hyphenation with the same automaton Typst uses, so on-screen break points agree with the
 * exported document. The lookup is a port of the `hypher` crate 0.1.8 (MIT OR Apache-2.0); the data
 * below is its `tries/en.bin`, built from the hyph-utf8 US-English patterns:
 *
 *   Copyright (C) 1990, 2004, 2005 Gerard D.C. Kuiken. Copying and distribution of this file, with or
 *   without modification, are permitted in any medium without royalty provided the copyright notice
 *   and this notice are preserved.
 */

const TRIE_BASE64 =
  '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' +
  'y0F526BCLmzZt//8QW/bpENlaXn/9f/82evFAkEuYW9zdNmi2r/Z4doO//bDA+Jjc3Tw+dK82q1BYdLXIXL8wgJBZXXZvP/9oAvCQi5o4cX//cEB8XPZ' +
  'aqAaEiFz/SFh/SFy/VAuYWNkZWdpa2xub3N0dXlm4az/V/9l/2//eP+K/7bZVdlV4az/yP/b/+f/7tlV//1CZXLSTdxYQXLVX0NhZWnSXf/80lpDaGlv' +
  '2RrZEtmnygJBLmdsbW5wcnN0ddkF/+Haptmd/+zeP9UT2iX/9vu3QXPXMSFh/CFy/cEB4WPZckFl8oXFAkFlaGlyddH///P/9v/82RWgDEJCZHTY/f/9' +
  'Q2Fladky6Cz/+SF19sICsWJj0dbZx6AMYkRkZmxz0gfZu//92btBadiZoAyDxAHxZHN0etXT2R/kgf/9Qmdu0afkpaAaMiFj/SFv/SF2/SFl/ckBkWFk' +
  'ZWdpbW91cv+71a7/x//U/9vZFv/q2Yz//UNncnPYT9iG0ZTBDLJo2HzBAZFy2HZCbnDYcNF1QmFv2QX/+URiZHN02GLRT9gj7b5BYeddwQIRbd9xwgHx' +
  'aXnbPdihQm5z1njYmMIF0mFl50f/+UFh7QhFYWVpbHLZuthb2FvULv/8wQIRc9fnTy5hY2VmaGlrbG1vcHN0deAt/5L/nP+i2RH/r/+22Q7/w+7+/8f/' +
  'zf/d/+r/+qAM0kYuYmdtbnTXpdE62MX//dgj2CNCYWnX1NeVQWHZLCFt/KECMWn9ogJBcnPt+0Fs04qhAkFp/MICAmFr17HZXsEBkW3YhqARAiFy/SFh' +
  '/SFy/SFl/cgCsWFjZ2xtb3Nu11H/4teT2HvXsd+o/+v//aAM80Jtbv/91zNCYXnrDNc3Q2FkbNtO1yjXZ0lhZWhpb3J0dXr/dv+c/6f/yv/o/+/XG//2' +
  '5o9CLnPqTuv7Q2xuctc93JT/+UNsb3TXpdb5111CZW/W59nIQnJ0//nqLKMCQWVpb97o+UF02MQhbvxDYWlv4u/P9f/9WmFiY2RlZmdoaWprbG1ub3Bx' +
  'cnN0dXZ3eHl6+in6Z/rU+zD7afud+/DXOvwO/BHWvPxN/Kj9Z/23/ez+Ev5a/ub/odhd/+bg7Nnz1rz/9kFxz5xBZf0LIW78oQIxYf1BYdEbIXX8owLh' +
  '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' +
  'urRDZWlw//mw6rDqQXPuo0RhZWl0tRGw3P/8sdVCbXTGOLmXQmVpt97AzUJpb7DTt51CcHO+7bC6QW+5KENoeXK4V7gY//xCYWW4DsJmT2JjZWZrbG1u' +
  'b3Byc3R2eP96/4H/k/+c/6P/qf+0/8L/z//W/93/5P/v//mwtkRhbnJ0uGG3uLf4t7+gIjIhaf0hbP0hdf3FArFlaGlvYf/n0Irkvbem//1EY2Zvc7BF' +
  'sEW4NrGuQm92sDiwOEJuc7ArsCvEB0JlaW95/+X/8v/5uaPBArF0vffBAiFysBVBaecTIWT8Qi5htuT//cQCEWNyc3b/7P/5txSy5MECsWG2xsECsWLO' +
  'KcgEImFjZWhpb3B3/8u3T//l//T/+sPeuFi2ukFotRRCY2f//Le4Q2Jub7cPzCuv2ENpbHmxRa+wt6fHArFiZGVnbHN2toivrNkvtvv/9soat51BaLSy' +
  'IXD8Q2lvZbbc//39wkFv/bhGYWVpcnNo/7j/v//T//K7jv/8Qmxuzuy2f0FwxknCAoFrdK+CsnRIYWVnaW1uc3S2a//sxXe7a//z//fRFtKRQWy3scYC' +
  'MWxucnN5aa/8toq2w7aDtor//EJjdrZ1ryZDZWlv/+T/+bZuQWfinUNjbnS2ev/8tiRBY7ZHIXP8WGFiY2RlZmdoaWprbG1ub3Byc3R1dnd5evoy+ob6' +
  'qvrL+8T7+/we/DD8+bZP/T/9bP2U/cb+Yv6p/tb/Gv+B/6j/4bdy/+///UNrcnS3f7GWtgZCY3ewWa7UIXP5RWFtb3Rl1xWuo7V/rqP//UJjZLafrtCg' +
  'IlMhbP0haf0hcv2hArFh/UFvxd5DYWl1tVP//K6JQW+9T8oCgWJjaWxucHR1dnfEq/+ytzH/xv/W/+n/8q5p//y3MaAP4iF0/UFy88uhAFFl/EFvtJxE' +
  'bnB2dP/w//euVv/8Q2Rpc7YZtPm2GUF6tg8hdPygIoIhZ/0hbv0haf0hZP0hb/3DANFvaXK19v/r//2gEAIhZP2gIqIhdP0hdP1DZW5100v/9P/9QmVp' +
  'rgG10UNmcHWt098a2y1BLrMYIXL8IWX9IXD9IWH9QWixUiF0/ElhZWhpbG91cnn/g/+Q/7P/zv/Y/9+2Kv/2//3CAjFzd62WrbSgECJCb3T//bWcwg1C' +
  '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';

let trie = null;
function data() {
  trie ||= Uint8Array.from(atob(TRIE_BASE64), c => c.charCodeAt(0));
  return trie;
}

/** Decode the automaton state stored at `addr`. */
function stateAt(d, addr) {
  let pos = addr;
  const head = d[pos++];
  const stride = (head >> 5) & 3;
  let count = head & 31;
  if (count === 31) count = d[pos++];
  let levels = 0, nLevels = 0;
  if (head >> 7) {
    levels = (d[pos] << 4) | (d[pos + 1] >> 4);
    nLevels = d[pos + 1] & 15;
    pos += 2;
  }
  return { addr, stride, count, trans: pos, targets: pos + count, levels, nLevels };
}

function transition(d, s, byte) {
  for (let i = 0; i < s.count; i++) {
    if (d[s.trans + i] !== byte) continue;
    let p = s.targets + s.stride * i, delta = 0;
    for (let k = 0; k < s.stride; k++) delta = delta * 256 + d[p + k];
    // one and two byte offsets are two's complement; three byte offsets are biased
    if (s.stride === 3) delta -= 1 << 23;
    else if (d[p] & 128) delta -= 256 ** s.stride;
    return stateAt(d, s.addr + delta);
  }
  return null;
}

const cache = new Map();

/** Character offsets in `word` where it may be hyphenated. */
export function hyphenPoints(word, lang = 'en', minLeft = 2, minRight = 3) {
  if (!/^en/i.test(lang)) return [];
  const key = `${minLeft}|${minRight}|${word}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const chars = [...word];
  const encoder = new TextEncoder();
  const lower = chars.map(c => {
    const l = c.toLowerCase();
    return l.length === c.length && encoder.encode(l).length === encoder.encode(c).length ? l : c;
  }).join('');
  const dotted = encoder.encode(`.${lower}.`);
  const bytes = chars.map(c => encoder.encode(c).length);
  const sum = list => list.reduce((a, b) => a + b, 0);
  const min = 1 + sum(bytes.slice(0, Math.max(1, minLeft)));
  const max = dotted.length - 1 - sum(bytes.slice(-Math.max(1, minRight)));
  const levels = new Uint8Array(dotted.length);

  const d = data();
  const root = stateAt(d, ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 0);
  for (let start = 0; start < dotted.length; start++) {
    if ((dotted[start] & 0xc0) === 0x80) continue;            // inside a multi-byte character
    let s = root;
    for (let i = start; i < dotted.length; i++) {
      s = transition(d, s, dotted[i]);
      if (!s) break;
      let split = start;
      for (let k = 0; k < s.nLevels; k++) {
        const packed = d[s.levels + k];
        split += Math.floor(packed / 10);
        if (split >= min && split <= max) levels[split] = Math.max(levels[split], packed % 10);
      }
    }
  }

  const result = [];
  let at = 1;                                                 // byte offset in `dotted`
  for (let i = 0; i < chars.length - 1; i++) {
    at += bytes[i];
    if (levels[at] % 2 === 1) result.push(i + 1);
  }
  if (cache.size > 20000) cache.clear();
  cache.set(key, result);
  return result;
}
