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

// ---------- eaten or planned --------------------------------------------------
// Each entry has eaten: true | false, ticked by the user. Entries from before the check box existed have
// neither until stampEaten() in store.js fills it in: past days count as eaten, today and later don't.
/** What a new entry starts as. Food added to a day that is over was eaten; anything else is ticked later. */
export const startsEaten = (date, today) => date < today;
/** Nothing on a future day is eaten yet. */
export const isEaten = (e, date, today) => date <= today && (e.eaten ?? startsEaten(date, today));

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
// A target is calories plus grams of each macro, all chosen by the user. The grams have to add up
// to the calories, give or take what rounding to whole grams can cause.
export const MACROS = ['protein', 'carbs', 'fat'];
export const KCAL_PER_G = { protein: 4, carbs: 4, fat: 9 };
const MACRO_SLACK = 5; // kcal

export const macroKcal = (t) => MACROS.reduce((a, m) => a + (t[m] || 0) * KCAL_PER_G[m], 0);
export const addsUp = (t) => Math.abs(macroKcal(t) - t.kcal) <= MACRO_SLACK;

/** Each macro's share of the macro calories, in whole % (totals 100). For display. */
export function splitOf(t) {
  const sum = macroKcal(t);
  if (!sum) return { protein: 0, carbs: 0, fat: 0 };
  const protein = Math.round((t.protein * 400) / sum);
  const carbs = Math.min(100 - protein, Math.round((t.carbs * 400) / sum));
  return { protein, carbs, fat: 100 - protein - carbs };
}

/** Grams from calories + % split. Fat takes the rounding remainder so the total lands within a few kcal. */
export function gramsFor(kcal, split) {
  const protein = Math.round((kcal * split.protein) / 100 / 4);
  const carbs = Math.round((kcal * split.carbs) / 100 / 4);
  const fat = Math.max(0, Math.round((kcal - protein * 4 - carbs * 4) / 9));
  return { protein, carbs, fat: split.fat ? fat : 0 };
}

/** The same mix of macros at a different calorie total. */
export function scaleTargets(t, kcal) {
  const sum = macroKcal(t);
  if (!sum) return { kcal, protein: 0, carbs: 0, fat: 0 };
  const share = (m) => (t[m] * KCAL_PER_G[m] * 100) / sum;
  return { kcal, ...gramsFor(kcal, { protein: share('protein'), carbs: share('carbs'), fat: share('fat') }) };
}

/**
 * One day's targets. exact = calories and macros set for that day, used as they are.
 * Otherwise the usual ones plus that day's ±kcal, with the macros scaled to match.
 */
export function dayTarget(usual, change, exact) {
  if (exact) return exact;
  return change ? scaleTargets(usual, Math.max(0, usual.kcal + change)) : usual;
}
