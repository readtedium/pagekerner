/** Minimal observable store + event bus. No framework, no dependencies. */

export class Emitter {
  constructor() { this._h = new Map(); }
  on(evt, fn) {
    if (!this._h.has(evt)) this._h.set(evt, new Set());
    this._h.get(evt).add(fn);
    return () => this.off(evt, fn);
  }
  off(evt, fn) { this._h.get(evt)?.delete(fn); }
  emit(evt, payload) {
    const set = this._h.get(evt);
    if (set) for (const fn of [...set]) { try { fn(payload); } catch (e) { console.error(`[emit ${evt}]`, e); } }
    const all = this._h.get('*');
    if (all) for (const fn of [...all]) { try { fn({ type: evt, payload }); } catch (e) { console.error(e); } }
  }
}

let _seq = 0;
export const uid = (prefix = 'id') => `${prefix}_${(++_seq).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Deep clone that tolerates the plain-data document model. */
export const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => deepEqual(a[k], b[k]));
}

/** rAF-coalesced callback: many calls in one frame produce one invocation. */
export function rafBatch(fn) {
  let queued = false;
  return (...args) => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fn(...args); });
  };
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}