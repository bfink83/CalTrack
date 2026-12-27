// Rules shared by the app and the Claude connector (netlify/functions/mcp.mjs), so a meal or a
// target comes out the same whichever one writes it. No DOM and no storage in here.

import { scaleBy } from './foods.js';

export const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];

export function mealForHour(h) {
  if (h >= 4 && h < 11) return 'Breakfast';
  if (h >= 11 && h < 16) return 'Lunch';
  if (h >= 18 && h < 23) return 'Dinner';
  return 'Snacks';
}

export const num = (v) => {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

export function totals(entries) {
  return entries.reduce(
    (t, e) => ({ kcal: t.kcal + e.kcal, protein: t.protein + e.protein, carbs: t.carbs + e.carbs, fat: t.fat + e.fat }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 },
  );
}

/**
 * Build a log entry. amount = { grams, portion?, qty? }: grams is the base amount
 * (g, ml, or number of units for per-unit foods).
 */
export function makeEntry(food, amount) {
  const unit = food.basis === 'unit' ? 'unit' : food.basis === '100ml' ? 'ml' : 'g';
  return {
    name: food.name,
    per100: food.per100,
    basis: food.basis || '100g',
    unit,
    grams: num(amount.grams),
    portion: amount.portion || null,
    qty: amount.qty || null,
    portions: food.portions || null,
    unitName: food.unitName || null,
    ...(food.kcalOnly ? { kcalOnly: true } : {}),
    ...scaleBy(food.per100, amount.grams, unit),
  };
}

// ---------- targets ---------------------------------------------------------
// Macro targets are a % split of the calorie target (always totals 100), so the
// gram targets always add back up to the calories.
export const MACROS = ['protein', 'carbs', 'fat'];
export const KCAL_PER_G = { protein: 4, carbs: 4, fat: 9 };

/** The % split of saved targets. */
export function splitOf(t) {
  const sp = t.split;
  if (sp && MACROS.every((m) => Number.isFinite(sp[m])) && MACROS.reduce((a, m) => a + sp[m], 0) === 100) return { ...sp };
  // Older saves only have grams: take their calorie ratio.
  const kc = MACROS.map((m) => (t[m] || 0) * KCAL_PER_G[m]);
  const sum = kc.reduce((a, b) => a + b, 0);
  if (!sum) return { protein: 30, carbs: 40, fat: 30 };
  const p = Math.round((kc[0] / sum) * 100);
  const c = Math.round((kc[1] / sum) * 100);
  return { protein: p, carbs: c, fat: 100 - p - c };
}

/** Grams from calories + split. Fat takes the rounding remainder so the total lands within a few kcal. */
export function gramsFor(kcal, split) {
  const protein = Math.round((kcal * split.protein) / 100 / 4);
  const carbs = Math.round((kcal * split.carbs) / 100 / 4);
  const fat = Math.max(0, Math.round((kcal - protein * 4 - carbs * 4) / 9));
  return { protein, carbs, fat: split.fat ? fat : 0 };
}

/** One day's targets: the usual ones plus that day's ±kcal, at the same % split. */
export function adjustedTargets(targets, adj) {
  if (!adj) return targets;
  const kcal = Math.max(0, targets.kcal + adj);
  return { kcal, ...gramsFor(kcal, splitOf(targets)) };
}
