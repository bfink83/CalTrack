// Learning from your corrections. Not neural-network training — a memory of what the
// scanner read vs. what you saved, used two ways on the next scan:
//  1. Same product again: if a new reading matches an old one, fill in your corrected values.
//  2. Repeated misreads: digit swaps (e.g. it keeps reading 8 where the label says 3) and
//     dropped decimal points you've fixed before are tried when the calories don't add up.

import * as store from './store.js';
import { energyCheck } from './scan.js';

const FIELDS = ['kcal', 'protein', 'carbs', 'fat'];
const MAX_SCANS = 300;
const close = (a, b) => a != null && b != null && a !== '' && b !== '' && Math.abs(a - b) <= Math.max(0.15, Math.abs(b) * 0.03);
const asNum = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => String(Math.round(v * 100) / 100);

/** Call when the user saves values that came from a scan. */
export function recordCorrection(read, final, name, labelNumbers = []) {
  if (!read || !final || (!FIELDS.some((k) => asNum(read[k]) != null) && !labelNumbers?.length)) return;
  const L = store.getLearn();
  const r = {};
  const f = {};
  let changed = false;
  for (const k of FIELDS) {
    r[k] = asNum(read[k]);
    f[k] = asNum(final[k]);
    if (r[k] !== f[k]) changed = true;
    if (r[k] == null || f[k] == null || r[k] === f[k]) continue;
    // Dropped / misplaced decimal point (43 → 4.3).
    for (const d of [10, 100]) {
      if (Math.abs(r[k] / d - f[k]) < 1e-6) L.shifts[k + '/' + d] = (L.shifts[k + '/' + d] || 0) + 1;
    }
    // One digit misread, same length (8.3 → 3.3).
    const a = str(r[k]);
    const b = str(f[k]);
    if (a.length === b.length) {
      const diffs = [...a].map((c, i) => [c, b[i]]).filter(([x, y]) => x !== y);
      if (diffs.length === 1 && /\d/.test(diffs[0][0]) && /\d/.test(diffs[0][1])) {
        const key = diffs[0][0] + '>' + diffs[0][1];
        L.digits[key] = (L.digits[key] || 0) + 1;
      }
    }
  }
  const nums = (labelNumbers || []).map(Number).filter(Number.isFinite).slice(0, 30);
  L.scans.unshift({ read: r, final: f, name, changed, nums, t: Date.now() });
  L.scans = L.scans.slice(0, MAX_SCANS);
  store.saveLearn(L);
}

export function learnStats() {
  const L = store.getLearn();
  return {
    scans: L.scans.length,
    corrected: L.scans.filter((s) => s.changed).length,
    patterns: Object.values(L.digits).filter((n) => n >= 2).length + Object.values(L.shifts).filter((n) => n >= 2).length,
  };
}

export function resetLearning() {
  store.saveLearn({ scans: [], digits: {}, shifts: {} });
}

/**
 * Improve a fresh scan result using past corrections.
 * Returns { per100, name, note } or null when nothing applies.
 */
export function applyLearning(per100, labelNumbers = []) {
  const L = store.getLearn();
  const read = Object.fromEntries(FIELDS.map((k) => [k, asNum(per100[k])]));
  const known = FIELDS.filter((k) => read[k] != null);

  // 1. Same product: ≥3 of the values match an earlier scan's reading (or its corrected values).
  if (known.length >= 3) {
    for (const s of L.scans) {
      const hits = known.filter((k) => close(read[k], s.read[k]) || close(read[k], s.final[k])).length;
      if (hits >= 3 && FIELDS.every((k) => s.final[k] != null)) {
        const same = FIELDS.every((k) => close(read[k], s.final[k]));
        if (same) return null; // already right
        return { per100: { ...s.final }, name: s.name, note: `Looks like ${s.name || 'a product'} you scanned before — filled in the values you saved then.` };
      }
    }
  }

  // 1b. Same product by fingerprint: the numbers in the label's number column largely match
  // (works even when the reader couldn't tell which row a number belongs to).
  const nums = (labelNumbers || []).map(Number).filter(Number.isFinite);
  if (nums.length >= 4) {
    for (const s of L.scans) {
      if (!s.nums || s.nums.length < 4 || !FIELDS.every((k) => s.final[k] != null)) continue;
      const pool = [...s.nums];
      let matched = 0;
      for (const n of nums) {
        const i = pool.indexOf(n);
        if (i >= 0) {
          matched++;
          pool.splice(i, 1);
        }
      }
      if (matched >= 4 && matched / Math.max(nums.length, s.nums.length) >= 0.7) {
        if (FIELDS.every((k) => close(read[k], s.final[k]))) return null;
        return { per100: { ...s.final }, name: s.name, note: `Looks like ${s.name || 'a product'} you scanned before — filled in the values you saved then.` };
      }
    }
  }

  // 2. Learned misreads, only when the numbers don't add up.
  if (known.length < 4 || !energyCheck(read)) return null;
  const options = [];
  for (const k of FIELDS) {
    const v = read[k];
    for (const d of [10, 100]) {
      if (k !== 'kcal' && (L.shifts[k + '/' + d] || 0) >= 2 && v >= 10) options.push({ k, v: v / d, why: 'decimal point' });
    }
    const s = str(v);
    for (const [pair, n] of Object.entries(L.digits)) {
      if (n < 2) continue;
      const [from, to] = pair.split('>');
      for (let i = 0; i < s.length; i++) {
        if (s[i] !== from) continue;
        const nv = Number(s.slice(0, i) + to + s.slice(i + 1));
        if (Number.isFinite(nv)) options.push({ k, v: nv, why: `${from}→${to}`, n });
      }
    }
  }
  // Single fixes first, most-seen patterns first.
  options.sort((a, b) => (b.n || 0) - (a.n || 0));
  for (const o of options) {
    const trial = { ...read, [o.k]: o.v };
    if (!energyCheck(trial)) {
      const label = { kcal: 'calories', protein: 'protein', carbs: 'carbs', fat: 'fat' }[o.k];
      return { per100: trial, note: `Changed ${label} ${read[o.k]} → ${o.v} (a misread you've corrected before: ${o.why}).` };
    }
  }
  return null;
}
