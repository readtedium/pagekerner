/**
 * Color management: real ICC profile conversion for screen and press.
 *
 * Screen: vendored sRGB v4 matrix-shaper profile (primaries + parametric TRCs).
 * Press: vendored JapanColor2011Coated v2.4 LUT profile (A2B0 / B2A0 CLUTs).
 *
 * The LUT evaluator follows Little-CMS's NOOPTIMIZE sequential pipeline:
 * curves -> CLUT -> curves with 16-bit fixed-point table/CLUT interpolation,
 * Lab/XYZ PCS stages, and the v4<->v2 Lab scaling stage used for Lut16 tags.
 */

const D50 = { x: 0.9642, y: 1.0, z: 0.8249 };
const MAX_ENCODEABLE_XYZ = 1.0 + 32767.0 / 32768.0;
const INP_ADJ = 1.0 / MAX_ENCODEABLE_XYZ;
const OUTP_ADJ = MAX_ENCODEABLE_XYZ;
const V4_TO_V2 = 65280.0 / 65535.0;
const V2_TO_V4 = 65535.0 / 65280.0;
const LAB_LIMIT = (24.0 / 116.0) ** 3;
const LAB_LIMIT_1 = 24.0 / 116.0;

/* ---------- small math ---------- */
function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!det) return null;
  const id = 1 / det;
  return [
    (e * i - f * h) * id, (c * h - b * i) * id, (b * f - c * e) * id,
    (f * g - d * i) * id, (a * i - c * g) * id, (c * d - a * f) * id,
    (d * h - e * g) * id, (b * g - a * h) * id, (a * e - b * d) * id,
  ];
}
function mulVec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function clamp255(v) { return Math.max(0, Math.min(255, Math.round(v))); }
function clampByte(v) { return Math.max(0, Math.min(255, Math.round(v))); }

/* ---------- Lab <-> XYZ (absolute D50, lcms rules) ---------- */
function fLab(t) { return t <= LAB_LIMIT ? (841.0 / 108.0) * t + 16.0 / 116.0 : Math.cbrt(t); }
function fLab1(t) { return t <= LAB_LIMIT_1 ? (108.0 / 841.0) * (t - 16.0 / 116.0) : t * t * t; }
function xyzToLab(xyz) {
  const fx = fLab(xyz.x / D50.x), fy = fLab(xyz.y / D50.y), fz = fLab(xyz.z / D50.z);
  return { L: 116.0 * fy - 16.0, a: 500.0 * (fx - fy), b: 200.0 * (fy - fz) };
}
function labToXyz(lab) {
  const y = (lab.L + 16.0) / 116.0;
  const x = y + 0.002 * lab.a;
  const z = y - 0.005 * lab.b;
  return { x: fLab1(x) * D50.x, y: fLab1(y) * D50.y, z: fLab1(z) * D50.z };
}

/* ---------- 16-bit fixed helpers (lcms cmsintrp.c) ---------- */
function toFixedDomain(a) { return a + Math.floor((a + 0x7fff) / 0xffff); }
function s32(x) { return x | 0; }
function quickSaturateWord(d) {
  d += 0.5;
  if (d <= 0) return 0;
  if (d >= 65535.0) return 0xffff;
  return Math.floor(d);
}
function linearInterpFixed(a, l, h) {
  // cmsUInt32Number dif = (uint32)(h-l)*a + 0x8000; dif = (dif>>16)+l; return (u16)dif;
  const dif = (Math.imul(h - l, a) + 0x8000) >>> 0;
  return (((dif >>> 16) + l) & 0xffff);
}
function from16To8(v) { return ((v * 65281 + 8388608) >>> 24) & 0xff; }
function floatToU8(v) { return from16To8(quickSaturateWord(v * 65535.0)); }
function f32(v) { return Math.fround(v); }

/* ---------- ICC parsing ---------- */
function asDataView(buf) {
  if (buf instanceof DataView) return buf;
  if (buf instanceof ArrayBuffer) return new DataView(buf);
  if (ArrayBuffer.isView(buf)) return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return new DataView(buf);
}
function readSig(dv, o) {
  return String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
}
function readFixed(dv, o) { return dv.getInt32(o, false) / 65536.0; }
function readXYZ(dv, off) {
  return { x: readFixed(dv, off + 8), y: readFixed(dv, off + 12), z: readFixed(dv, off + 16) };
}
function readTagTable(dv) {
  const n = dv.getUint32(128, false);
  const tags = {};
  for (let i = 0; i < n; i++) {
    const o = 132 + i * 12;
    const sig = readSig(dv, o);
    tags[sig] = { offset: dv.getUint32(o + 4, false), size: dv.getUint32(o + 8, false) };
  }
  return tags;
}
function parseCurve(dv, tag) {
  const off = tag.offset;
  const sig = readSig(dv, off);
  if (sig === 'curv') {
    const count = dv.getUint32(off + 8, false);
    if (count === 0) return { kind: 'param', type: 1, params: [1.0] };
    if (count === 1) {
      const g = dv.getUint16(off + 12, false) / 256.0;
      return { kind: 'param', type: 1, params: [g] };
    }
    const table = new Uint16Array(count);
    for (let i = 0; i < count; i++) table[i] = dv.getUint16(off + 12 + 2 * i, false);
    return { kind: 'tab', table };
  }
  if (sig === 'para') {
    const func = dv.getUint16(off + 8, false);
    const counts = [1, 3, 4, 5, 7];
    const n = counts[func];
    if (n === undefined) throw new Error('unsupported parametric curve type ' + func);
    const params = new Array(n).fill(0);
    for (let i = 0; i < n; i++) params[i] = readFixed(dv, off + 12 + 4 * i);
    return { kind: 'param', type: func + 1, params };
  }
  throw new Error('unsupported curve tag type ' + sig);
}
function reverseCurve(curve) {
  if (curve.kind === 'param') return { kind: 'param', type: -curve.type, params: curve.params };
  // Sampled reverse (cmsReverseToneCurveEx with 4096 points).
  const src = curve.table;
  const n = 4096, domain = src.length - 1;
  const table = new Uint16Array(n);
  const ascending = src[0] < src[domain];
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const y = (i * 65535.0) / (n - 1);
    let j = -1;
    if (ascending) {
      for (let k = domain - 1; k >= 0; --k) {
        const v0 = src[k], v1 = src[k + 1];
        if (v0 <= v1 ? (y >= v0 && y <= v1) : (y >= v1 && y <= v0)) { j = k; break; }
      }
    } else {
      for (let k = 0; k < domain; k++) {
        const v0 = src[k], v1 = src[k + 1];
        if (v0 <= v1 ? (y >= v0 && y <= v1) : (y >= v1 && y <= v0)) { j = k; break; }
      }
    }
    if (j >= 0) {
      const x1 = src[j], x2 = src[j + 1];
      const y1 = (j * 65535.0) / domain, y2 = ((j + 1) * 65535.0) / domain;
      if (x1 === x2) {
        table[i] = quickSaturateWord(ascending ? y2 : y1);
        continue;
      }
      a = (y2 - y1) / (x2 - x1);
      b = y2 - a * x2;
    }
    table[i] = quickSaturateWord(a * y + b);
  }
  return { kind: 'tab', table };
}

/* ---------- curve evaluation ---------- */
function evalParametric(type, P, R) {
  let e, Val, disc;
  switch (type) {
    case 1:
      if (R < 0) Val = Math.abs(P[0] - 1.0) < 1e-12 ? R : 0;
      else Val = Math.pow(R, P[0]);
      break;
    case -1:
      if (R < 0) Val = Math.abs(P[0] - 1.0) < 1e-12 ? R : 0;
      else Val = Math.abs(P[0]) < 1e-12 ? Infinity : Math.pow(R, 1 / P[0]);
      break;
    case 2:
      if (Math.abs(P[1]) < 1e-12) Val = 0;
      else {
        disc = -P[2] / P[1];
        if (R >= disc) { e = P[1] * R + P[2]; Val = e > 0 ? Math.pow(e, P[0]) : 0; }
        else Val = 0;
      }
      break;
    case -2:
      if (Math.abs(P[0]) < 1e-12 || Math.abs(P[1]) < 1e-12) Val = 0;
      else {
        if (R < 0) Val = 0;
        else Val = (Math.pow(R, 1 / P[0]) - P[2]) / P[1];
        if (Val < 0) Val = 0;
      }
      break;
    case 3:
      if (Math.abs(P[1]) < 1e-12) Val = 0;
      else {
        disc = -P[2] / P[1];
        if (disc < 0) disc = 0;
        if (R >= disc) { e = P[1] * R + P[2]; Val = e > 0 ? Math.pow(e, P[0]) + P[3] : 0; }
        else Val = P[3];
      }
      break;
    case -3:
      if (Math.abs(P[0]) < 1e-12 || Math.abs(P[1]) < 1e-12) Val = 0;
      else {
        if (R >= P[3]) {
          e = R - P[3];
          Val = e > 0 ? (Math.pow(e, 1 / P[0]) - P[2]) / P[1] : 0;
        } else Val = -P[2] / P[1];
      }
      break;
    case 4:
      if (R >= P[4]) {
        e = P[1] * R + P[2];
        Val = e > 0 ? Math.pow(e, P[0]) : 0;
      } else Val = R * P[3];
      break;
    case -4:
      e = P[1] * P[4] + P[2];
      disc = e < 0 ? 0 : Math.pow(e, P[0]);
      if (R >= disc) {
        if (Math.abs(P[0]) < 1e-12 || Math.abs(P[1]) < 1e-12) Val = 0;
        else Val = (Math.pow(R, 1.0 / P[0]) - P[2]) / P[1];
      } else {
        Val = Math.abs(P[3]) < 1e-12 ? 0 : R / P[3];
      }
      break;
    case 5:
      if (R >= P[4]) {
        e = P[1] * R + P[2];
        Val = e > 0 ? Math.pow(e, P[0]) + P[5] : P[5];
      } else Val = R * P[3] + P[6];
      break;
    case -5:
      disc = P[1] * P[4] + P[2];
      disc = disc < 0 ? 0 : Math.pow(disc, P[0]) + P[5];
      if (R >= disc) {
        e = R - P[5];
        Val = e > 0 ? (Math.pow(e, 1.0 / P[0]) - P[2]) / P[1] : 0;
      } else {
        Val = (R - P[6]) / P[3];
      }
      break;
    default:
      return 0;
  }
  return Val;
}
function evalCurve(curve, v) {
  if (curve.kind === 'param') return f32(evalParametric(curve.type, curve.params, v));
  // Tabulated 16-bit curve: cmsEvalToneCurveFloat -> u16 quantize, fixed lerp, /65535
  const table = curve.table;
  const domain = table.length - 1;
  const In = quickSaturateWord(v * 65535.0);
  let Out;
  if (In === 0xffff || domain === 0) Out = table[domain];
  else {
    let val3 = domain * In;
    val3 = toFixedDomain(val3);
    const cell0 = val3 >> 16;
    const rest = val3 & 0xffff;
    Out = linearInterpFixed(rest, table[cell0], table[cell0 + 1]);
  }
  return f32(Out / 65535.0);
}

/* ---------- mft1 / mft2 LUT parsing ---------- */
function diagMatrix(v) { return [v, 0, 0, 0, v, 0, 0, 0, v]; }
function makeClut(nIn, nOut, grid, table) {
  const opta = [nOut];
  for (let i = 1; i < nIn; i++) opta[i] = opta[i - 1] * grid;
  return {
    type: 'clut', nIn, nOut, grid, domain: grid - 1, table, opta,
    trilinear: false,
  };
}
function parseLutTag(dv, tag) {
  const off = tag.offset;
  const sig = readSig(dv, off);
  const nIn = dv.getUint8(off + 8);
  const nOut = dv.getUint8(off + 9);
  const grid = dv.getUint8(off + 10);
  const mat = [];
  for (let i = 0; i < 9; i++) mat.push(readFixed(dv, off + 12 + 4 * i));
  const isIdentity = mat[0] === 1 && mat[4] === 1 && mat[8] === 1 &&
    mat[1] === 0 && mat[2] === 0 && mat[3] === 0 && mat[5] === 0 && mat[6] === 0 && mat[7] === 0;
  const clutCount = Math.pow(grid, nIn) * nOut;

  if (sig === 'mft1') {
    let p = off + 48;
    const stages = [];
    if (nIn === 3 && !isIdentity) stages.push({ type: 'matrix', mat });
    const inCurves = [];
    for (let c = 0; c < nIn; c++) {
      const t = new Uint16Array(256);
      for (let i = 0; i < 256; i++) t[i] = dv.getUint8(p + i) * 257;
      p += 256;
      inCurves.push({ kind: 'tab', table: t });
    }
    stages.push({ type: 'curves', curves: inCurves });
    const table = new Uint16Array(clutCount);
    for (let i = 0; i < clutCount; i++) table[i] = dv.getUint8(p + i) * 257;
    p += clutCount;
    stages.push(makeClut(nIn, nOut, grid, table));
    const outCurves = [];
    for (let c = 0; c < nOut; c++) {
      const t = new Uint16Array(256);
      for (let i = 0; i < 256; i++) t[i] = dv.getUint8(p + i) * 257;
      p += 256;
      outCurves.push({ kind: 'tab', table: t });
    }
    stages.push({ type: 'curves', curves: outCurves });
    return { originalType: 'mft1', stages };
  }

  if (sig === 'mft2') {
    const inEntries = dv.getUint16(off + 48, false);
    const outEntries = dv.getUint16(off + 50, false);
    let p = off + 52;
    const stages = [];
    const inCurves = [];
    for (let c = 0; c < nIn; c++) {
      const t = new Uint16Array(inEntries);
      for (let i = 0; i < inEntries; i++) t[i] = dv.getUint16(p + 2 * i, false);
      p += inEntries * 2;
      inCurves.push({ kind: 'tab', table: t });
    }
    stages.push({ type: 'curves', curves: inCurves });
    const table = new Uint16Array(clutCount);
    for (let i = 0; i < clutCount; i++) table[i] = dv.getUint16(p + 2 * i, false);
    p += clutCount * 2;
    stages.push(makeClut(nIn, nOut, grid, table));
    const outCurves = [];
    for (let c = 0; c < nOut; c++) {
      const t = new Uint16Array(outEntries);
      for (let i = 0; i < outEntries; i++) t[i] = dv.getUint16(p + 2 * i, false);
      p += outEntries * 2;
      outCurves.push({ kind: 'tab', table: t });
    }
    stages.push({ type: 'curves', curves: outCurves });
    if (nIn === 3 && !isIdentity) stages.push({ type: 'matrix', mat });
    return { originalType: 'mft2', stages };
  }
  throw new Error('unsupported LUT tag type ' + sig);
}

/* ---------- 16-bit CLUT interpolation ---------- */
function tetraValue(table, base, X0, X1, Y0, Y1, Z0, Z1, rx, ry, rz, out) {
  const i000 = base + X0 + Y0 + Z0 + out;
  const i100 = base + X1 + Y0 + Z0 + out;
  const i010 = base + X0 + Y1 + Z0 + out;
  const i110 = base + X1 + Y1 + Z0 + out;
  const i001 = base + X0 + Y0 + Z1 + out;
  const i101 = base + X1 + Y0 + Z1 + out;
  const i011 = base + X0 + Y1 + Z1 + out;
  const i111 = base + X1 + Y1 + Z1 + out;
  const c0 = table[i000];
  let c1 = 0, c2 = 0, c3 = 0;
  if (rx >= ry && ry >= rz) {
    c1 = table[i100] - c0;
    c2 = table[i110] - table[i100];
    c3 = table[i111] - table[i110];
  } else if (rx >= rz && rz >= ry) {
    c1 = table[i100] - c0;
    c2 = table[i111] - table[i101];
    c3 = table[i101] - table[i100];
  } else if (rz >= rx && rx >= ry) {
    c1 = table[i101] - table[i001];
    c2 = table[i111] - table[i101];
    c3 = table[i001] - c0;
  } else if (ry >= rx && rx >= rz) {
    c1 = table[i110] - table[i010];
    c2 = table[i010] - c0;
    c3 = table[i111] - table[i110];
  } else if (ry >= rz && rz >= rx) {
    c1 = table[i111] - table[i011];
    c2 = table[i010] - c0;
    c3 = table[i011] - table[i010];
  } else if (rz >= ry && ry >= rx) {
    c1 = table[i111] - table[i011];
    c2 = table[i011] - table[i001];
    c3 = table[i001] - c0;
  }
  const Rest = s32(c1 * rx + c2 * ry + c3 * rz + 0x8001);
  const adj = s32(Rest + (Rest >> 16)) >> 16;
  return (c0 + adj) & 0xffff;
}
function eval4Inputs16(st, In, Out) {
  const table = st.table, opta = st.opta, domain = st.domain, nOut = st.nOut;
  const fk = toFixedDomain(In[0] * domain);
  const fx = toFixedDomain(In[1] * domain);
  const fy = toFixedDomain(In[2] * domain);
  const fz = toFixedDomain(In[3] * domain);
  const k0 = fk >> 16, x0 = fx >> 16, y0 = fy >> 16, z0 = fz >> 16;
  const rk = fk & 0xffff, rx = fx & 0xffff, ry = fy & 0xffff, rz = fz & 0xffff;
  const K0 = opta[3] * k0;
  const K1 = K0 + (In[0] === 0xffff ? 0 : opta[3]);
  const X0 = opta[2] * x0;
  const X1 = X0 + (In[1] === 0xffff ? 0 : opta[2]);
  const Y0 = opta[1] * y0;
  const Y1 = Y0 + (In[2] === 0xffff ? 0 : opta[1]);
  const Z0 = opta[0] * z0;
  const Z1 = Z0 + (In[3] === 0xffff ? 0 : opta[0]);
  for (let out = 0; out < nOut; out++) {
    const t1 = tetraValue(table, K0, X0, X1, Y0, Y1, Z0, Z1, rx, ry, rz, out);
    const t2 = tetraValue(table, K1, X0, X1, Y0, Y1, Z0, Z1, rx, ry, rz, out);
    Out[out] = linearInterpFixed(rk, t1, t2);
  }
}
function makeLerp16() {
  return (a, l, h) => {
    const prod = Math.imul(h - l, a);
    const rounded = s32(prod + 0x8000) >> 16;
    return (l + rounded) & 0xffff;
  };
}
function evalTrilinear16(st, In, Out) {
  const table = st.table, opta = st.opta, domain = st.domain, nOut = st.nOut;
  const fx = toFixedDomain(In[0] * domain);
  const fy = toFixedDomain(In[1] * domain);
  const fz = toFixedDomain(In[2] * domain);
  const x0 = fx >> 16, y0 = fy >> 16, z0 = fz >> 16;
  const rx = fx & 0xffff, ry = fy & 0xffff, rz = fz & 0xffff;
  const X0 = opta[2] * x0;
  const X1 = X0 + (In[0] === 0xffff ? 0 : opta[2]);
  const Y0 = opta[1] * y0;
  const Y1 = Y0 + (In[1] === 0xffff ? 0 : opta[1]);
  const Z0 = opta[0] * z0;
  const Z1 = Z0 + (In[2] === 0xffff ? 0 : opta[0]);
  const lerp = makeLerp16();
  for (let out = 0; out < nOut; out++) {
    const d000 = table[X0 + Y0 + Z0 + out];
    const d001 = table[X0 + Y0 + Z1 + out];
    const d010 = table[X0 + Y1 + Z0 + out];
    const d011 = table[X0 + Y1 + Z1 + out];
    const d100 = table[X1 + Y0 + Z0 + out];
    const d101 = table[X1 + Y0 + Z1 + out];
    const d110 = table[X1 + Y1 + Z0 + out];
    const d111 = table[X1 + Y1 + Z1 + out];
    const dx00 = lerp(rx, d000, d100);
    const dx01 = lerp(rx, d001, d101);
    const dx10 = lerp(rx, d010, d110);
    const dx11 = lerp(rx, d011, d111);
    const dxy0 = lerp(ry, dx00, dx10);
    const dxy1 = lerp(ry, dx01, dx11);
    Out[out] = lerp(rz, dxy0, dxy1);
  }
}
function evalTetra16(st, In, Out) {
  const table = st.table, opta = st.opta, domain = st.domain, nOut = st.nOut;
  const fx = toFixedDomain(In[0] * domain);
  const fy = toFixedDomain(In[1] * domain);
  const fz = toFixedDomain(In[2] * domain);
  const x0 = fx >> 16, y0 = fy >> 16, z0 = fz >> 16;
  const rx = fx & 0xffff, ry = fy & 0xffff, rz = fz & 0xffff;
  const X0 = opta[2] * x0;
  const X1 = X0 + (In[0] === 0xffff ? 0 : opta[2]);
  const Y0 = opta[1] * y0;
  const Y1 = Y0 + (In[1] === 0xffff ? 0 : opta[1]);
  const Z0 = opta[0] * z0;
  const Z1 = Z0 + (In[2] === 0xffff ? 0 : opta[0]);
  for (let out = 0; out < nOut; out++) {
    Out[out] = tetraValue(table, 0, X0, X1, Y0, Y1, Z0, Z1, rx, ry, rz, out);
  }
}

/* ---------- pipeline evaluation ---------- */
function evalMatrixStage(st, cur) {
  const m = st.mat;
  const out = new Array(3);
  for (let i = 0; i < 3; i++) {
    const t = cur[0] * m[i * 3] + cur[1] * m[i * 3 + 1] + cur[2] * m[i * 3 + 2];
    out[i] = f32(t);
  }
  return out;
}
function evalXYZ2LabStage(cur) {
  const X = cur[0] * MAX_ENCODEABLE_XYZ;
  const Y = cur[1] * MAX_ENCODEABLE_XYZ;
  const Z = cur[2] * MAX_ENCODEABLE_XYZ;
  const fx = fLab(X / D50.x), fy = fLab(Y / D50.y), fz = fLab(Z / D50.z);
  const L = 116.0 * fy - 16.0;
  const a = 500.0 * (fx - fy);
  const b = 200.0 * (fy - fz);
  return [f32(L / 100.0), f32((a + 128.0) / 255.0), f32((b + 128.0) / 255.0)];
}
function evalLab2XYZStage(cur) {
  const Lab = { L: cur[0] * 100.0, a: cur[1] * 255.0 - 128.0, b: cur[2] * 255.0 - 128.0 };
  const xyz = labToXyz(Lab);
  return [
    f32(xyz.x / MAX_ENCODEABLE_XYZ),
    f32(xyz.y / MAX_ENCODEABLE_XYZ),
    f32(xyz.z / MAX_ENCODEABLE_XYZ),
  ];
}
function runStages(stages, input) {
  let cur = input;
  for (const st of stages) {
    if (st.type === 'curves') {
      const out = new Array(cur.length);
      for (let i = 0; i < cur.length; i++) out[i] = evalCurve(st.curves[i], cur[i]);
      cur = out;
    } else if (st.type === 'matrix') {
      cur = evalMatrixStage(st, cur);
    } else if (st.type === 'xyz2lab') {
      cur = evalXYZ2LabStage(cur);
    } else if (st.type === 'lab2xyz') {
      cur = evalLab2XYZStage(cur);
    } else if (st.type === 'clut') {
      const nIn = st.nIn, nOut = st.nOut;
      const In16 = new Uint16Array(nIn);
      for (let i = 0; i < nIn; i++) In16[i] = quickSaturateWord(cur[i] * 65535.0);
      const Out16 = new Uint16Array(nOut);
      if (nIn === 4) eval4Inputs16(st, In16, Out16);
      else if (st.trilinear) evalTrilinear16(st, In16, Out16);
      else evalTetra16(st, In16, Out16);
      const out = new Array(nOut);
      for (let i = 0; i < nOut; i++) out[i] = f32(Out16[i] / 65535.0);
      cur = out;
    }
  }
  return cur;
}

/* ---------- screen (sRGB ICC profile) ---------- */
let screen = null;
const pressProfiles = {};
let pressOrder = [];

export function initColorCms(buf) {
  const dv = asDataView(buf);
  const tags = readTagTable(dv);
  const xyz = sig => readXYZ(dv, tags[sig].offset);
  const r = xyz('rXYZ'), g = xyz('gXYZ'), b = xyz('bXYZ');
  // Columns are the primaries; matrix maps linear RGB -> XYZ.
  const mat = [r.x, g.x, b.x, r.y, g.y, b.y, r.z, g.z, b.z];
  const inv = inv3(mat);
  const trc = [parseCurve(dv, tags.rTRC), parseCurve(dv, tags.gTRC), parseCurve(dv, tags.bTRC)];
  const invTrc = trc.map(reverseCurve);
  screen = {
    mat, inv, white: xyz('wtpt'), trc, invTrc,
    inMat: mat.map(v => v * INP_ADJ),
    outMat: inv.map(v => v * OUTP_ADJ),
  };
  screen.inputStages = [
    { type: 'curves', curves: trc },
    { type: 'matrix', mat: screen.inMat },
  ];
  screen.outputStages = [
    { type: 'matrix', mat: screen.outMat },
    { type: 'curves', curves: invTrc },
  ];
  return screen;
}

/** Device RGB (0..255) -> absolute XYZ (D50 for the vendored sRGB profile). */
export function rgbToXyz(c) {
  if (!screen) throw new Error('color cms not initialised');
  const lin = [
    evalCurve(screen.trc[0], clampByte(c.r) / 255),
    evalCurve(screen.trc[1], clampByte(c.g) / 255),
    evalCurve(screen.trc[2], clampByte(c.b) / 255),
  ];
  const v = mulVec(screen.mat, lin);
  return { x: v[0], y: v[1], z: v[2] };
}
/** Absolute XYZ -> device RGB (0..255). */
export function xyzToRgb(xyz) {
  if (!screen) throw new Error('color cms not initialised');
  const lin = mulVec(screen.inv, [xyz.x, xyz.y, xyz.z]);
  const out = [
    evalCurve(screen.invTrc[0], lin[0]),
    evalCurve(screen.invTrc[1], lin[1]),
    evalCurve(screen.invTrc[2], lin[2]),
  ];
  return {
    r: clamp255(out[0] * 255),
    g: clamp255(out[1] * 255),
    b: clamp255(out[2] * 255),
  };
}
/** Device RGB -> Lab D50. */
export function rgbToLab(c) { return xyzToLab(rgbToXyz(c)); }
/** Lab D50 -> device RGB. */
export function labToRgb(lab) { return xyzToRgb(labToXyz(lab)); }

/* ---------- press ICC profile (JapanColor2011Coated) ---------- */
export function initPressCms(buf, name = 'coated') {
  const dv = asDataView(buf);
  const tags = readTagTable(dv);
  const pcs = readSig(dv, 20);
  const a2bTag = tags.A2B0 || tags.AToB0;
  const b2aTag = tags.B2A0 || tags.BToA0;
  if (!a2bTag || !b2aTag) throw new Error('press profile lacks A2B0/B2A0 LUT tags');
  const a2b = parseLutTag(dv, a2bTag);
  if (a2b.originalType === 'mft2' && pcs === 'Lab ') {
    a2b.stages.push({ type: 'matrix', mat: diagMatrix(V2_TO_V4) });
  }
  const b2a = parseLutTag(dv, b2aTag);
  if (pcs === 'Lab ') {
    for (const st of b2a.stages) if (st.type === 'clut') st.trilinear = true;
    if (b2a.originalType === 'mft2') {
      b2a.stages.unshift({ type: 'matrix', mat: diagMatrix(V4_TO_V2) });
    }
  }
  const prof = {
    name,
    pcs,
    white: tags.wtpt ? readXYZ(dv, tags.wtpt.offset) : D50,
    a2bStages: a2b.stages,
    b2aStages: b2a.stages,
  };
  pressProfiles[name] = prof;
  if (!pressOrder.includes(name)) pressOrder.push(name);
  return prof;
}
export function pressProfile(name = 'coated') {
  return pressProfiles[name] || pressProfiles.coated || pressProfiles[pressOrder[0]] || null;
}
function requirePress(name) {
  return pressProfile(name);
}
function cmykBytesToRgbBytes(bytes, name) {
  const prof = requirePress(name);
  if (!prof || !screen) throw new Error('color cms not initialised');
  const input = [
    f32((bytes[0] * 257) / 65535.0),
    f32((bytes[1] * 257) / 65535.0),
    f32((bytes[2] * 257) / 65535.0),
    f32((bytes[3] * 257) / 65535.0),
  ];
  let v = runStages(prof.a2bStages, input);
  v = evalLab2XYZStage(v);
  v = runStages(screen.outputStages, v);
  return [floatToU8(v[0]), floatToU8(v[1]), floatToU8(v[2])];
}
function rgbBytesToCmykBytes(bytes, name) {
  const prof = requirePress(name);
  if (!prof || !screen) throw new Error('color cms not initialised');
  const input = [
    f32((bytes[0] * 257) / 65535.0),
    f32((bytes[1] * 257) / 65535.0),
    f32((bytes[2] * 257) / 65535.0),
  ];
  let v = runStages(screen.inputStages, input);
  v = evalXYZ2LabStage(v);
  v = runStages(prof.b2aStages, v);
  return [floatToU8(v[0]), floatToU8(v[1]), floatToU8(v[2]), floatToU8(v[3])];
}
function pctToByte(p) { return clampByte(clamp(Number(p) || 0, 0, 100) * 2.55); }

/** CMYK (0..1 fractions) -> press XYZ (absolute D50) via the ICC profile. */
export function cmykToPressXyz(cmyk, name = 'coated') {
  const prof = requirePress(name);
  if (!prof) throw new Error('press cms not initialised');
  const bytes = [
    clampByte((cmyk.c ?? cmyk[0] ?? 0) * 255),
    clampByte((cmyk.m ?? cmyk[1] ?? 0) * 255),
    clampByte((cmyk.y ?? cmyk[2] ?? 0) * 255),
    clampByte((cmyk.k ?? cmyk[3] ?? 0) * 255),
  ];
  const input = bytes.map(b => f32((b * 257) / 65535.0));
  let v = runStages(prof.a2bStages, input);
  v = evalLab2XYZStage(v);
  return {
    x: v[0] * MAX_ENCODEABLE_XYZ,
    y: v[1] * MAX_ENCODEABLE_XYZ,
    z: v[2] * MAX_ENCODEABLE_XYZ,
  };
}

/** Press XYZ (absolute D50) -> device RGB as the press would render it. */
export function pressXyzToRgb(xyz) {
  if (!screen) throw new Error('color cms not initialised');
  const encoded = [
    f32(xyz.x / MAX_ENCODEABLE_XYZ),
    f32(xyz.y / MAX_ENCODEABLE_XYZ),
    f32(xyz.z / MAX_ENCODEABLE_XYZ),
  ];
  const out = runStages(screen.outputStages, encoded);
  return { r: floatToU8(out[0]), g: floatToU8(out[1]), b: floatToU8(out[2]) };
}

/** RGB (0..255) -> press CMYK via the ICC profile; returns percent (0..100). */
export function rgbToPressCmyk(c, name = 'coated') {
  const prof = requirePress(name);
  if (!prof || !screen) throw new Error('color cms not initialised');
  const bytes = [clampByte(c.r), clampByte(c.g), clampByte(c.b)];
  const out = rgbBytesToCmykBytes(bytes, name);
  return {
    c: out[0] / 2.55,
    m: out[1] / 2.55,
    y: out[2] / 2.55,
    k: out[3] / 2.55,
  };
}

/** Soft proof: any device colour -> the sRGB colour the press reproduces. */
export function softProof(color, name = 'coated') {
  if (!color || color.space === 'none' || !screen) return color;
  const prof = requirePress(name);
  if (!prof) return color;
  let bytes;
  if (color.space === 'cmyk') {
    bytes = [pctToByte(color.c), pctToByte(color.m), pctToByte(color.y), pctToByte(color.k)];
  } else if (color.space === 'rgb') {
    const toCmyk = rgbBytesToCmykBytes([clampByte(color.r), clampByte(color.g), clampByte(color.b)], name);
    bytes = toCmyk;
  } else if (color.space === 'gray') {
    const k = clampByte((1 - clamp(Number(color.l) || 0, 0, 100) / 100) * 255);
    bytes = [0, 0, 0, k];
  } else {
    bytes = [0, 0, 0, 255];
  }
  const rgb = cmykBytesToRgbBytes(bytes, name);
  return { space: 'rgb', r: rgb[0], g: rgb[1], b: rgb[2] };
}

/** True if an RGB colour falls outside the press gamut (round-trip test). */
export function outOfGamut(color, name = 'coated') {
  if (!color || color.space === 'none' || !screen) return false;
  const prof = requirePress(name);
  if (!prof) return false;
  if (color.space === 'cmyk') return false;
  if (color.space !== 'rgb') return false;
  const orig = [clampByte(color.r), clampByte(color.g), clampByte(color.b)];
  const cmyk = rgbBytesToCmykBytes(orig, name);
  const back = cmykBytesToRgbBytes(cmyk, name);
  const d = Math.max(Math.abs(orig[0] - back[0]), Math.abs(orig[1] - back[1]), Math.abs(orig[2] - back[2]));
  return d > 6;
}

/** Approximate press-gamut containment for a D50 Lab colour. */
export function inPressGamut(lab, name = 'coated') {
  if (!screen) return true;
  const xyz = labToXyz(lab);
  const lin = mulVec(screen.inv, [xyz.x, xyz.y, xyz.z]);
  const eps = 1e-4;
  if (lin[0] < -eps || lin[0] > 1 + eps || lin[1] < -eps || lin[1] > 1 + eps || lin[2] < -eps || lin[2] > 1 + eps) return false;
  const rgb = xyzToRgb(xyz);
  return !outOfGamut({ space: 'rgb', ...rgb }, name);
}
