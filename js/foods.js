// Reference nutrition data — USDA FoodData Central (SR Legacy), values per 100 g.
// https://fdc.nal.usda.gov/

export const BUILTIN_FOODS = [
  {
    id: 'chicken-thigh-raw',
    name: 'Chicken thigh (skinless, raw)',
    source: 'USDA FDC — Chicken, broilers or fryers, dark meat, thigh, meat only, raw',
    per100: { kcal: 121, protein: 19.66, carbs: 0, fat: 4.12 },
  },
  {
    id: 'chicken-thigh-cooked',
    name: 'Chicken thigh (skinless, cooked)',
    source: 'USDA FDC — Chicken, broilers or fryers, dark meat, thigh, meat only, cooked, roasted',
    per100: { kcal: 179, protein: 24.76, carbs: 0, fat: 8.15 },
  },
  {
    id: 'chicken-breast-raw',
    name: 'Chicken breast (skinless, raw)',
    source: 'USDA FDC — Chicken, broilers or fryers, breast, meat only, raw',
    per100: { kcal: 120, protein: 22.5, carbs: 0, fat: 2.62 },
  },
  {
    id: 'chicken-breast-cooked',
    name: 'Chicken breast (skinless, cooked)',
    source: 'USDA FDC — Chicken, broilers or fryers, breast, meat only, cooked, roasted',
    per100: { kcal: 165, protein: 31.02, carbs: 0, fat: 3.57 },
  },
  {
    id: 'egg-whole',
    name: 'Egg, whole (≈50 g each, no shell)',
    source: 'USDA FDC — Egg, whole, raw, fresh',
    per100: { kcal: 143, protein: 12.56, carbs: 0.72, fat: 9.51 },
    portions: [['1 large egg', 50]],
  },
];

// ---- Ground beef -----------------------------------------------------------
// RAW: USDA raw ground beef entries (95/5, 93/7, 90/10, 85/15, 80/20, 75/25, 70/30)
// are linear in fat %. Fit: protein = 22.82 − 0.282·F, kcal = 98 + 7.8·F, carbs = 0.
//   5% → 137 kcal / 21.4 g P   (USDA 137 / 21.41)
//  15% → 215 kcal / 18.6 g P   (USDA 215 / 18.59)
//  20% → 254 kcal / 17.2 g P   (USDA 254 / 17.17)
//  30% → 332 kcal / 14.4 g P   (USDA 332 / 14.35)
//
// COOKED (pan-browned crumbles, fat drained in cooking): USDA anchors
//   93/7  → 209 kcal, 28.9 g P, 9.5 g F
//   70/30 → 270 kcal, 25.6 g P, 17.9 g F
// linearly interpolated, clamped to that range. Approximate — how much fat
// renders out varies, so weighing raw is more accurate.

const COOKED_ANCHORS = [
  { f: 7, kcal: 209, protein: 28.9, fat: 9.5 },
  { f: 30, kcal: 270, protein: 25.6, fat: 17.9 },
];

export const BEEF_MIN_FAT = 3;
export const BEEF_MAX_FAT = 30;

export function groundBeefPer100(fatPct, cooked = false) {
  const F = Math.min(BEEF_MAX_FAT, Math.max(BEEF_MIN_FAT, Number(fatPct) || 0));
  if (!cooked) {
    return {
      kcal: round1(98 + 7.8 * F),
      protein: round1(22.82 - 0.282 * F),
      carbs: 0,
      fat: round1(F),
    };
  }
  const [a, b] = COOKED_ANCHORS;
  const t = Math.min(1, Math.max(0, (F - a.f) / (b.f - a.f)));
  const lerp = (x, y) => x + (y - x) * t;
  return {
    kcal: round1(lerp(a.kcal, b.kcal)),
    protein: round1(lerp(a.protein, b.protein)),
    carbs: 0,
    fat: round1(lerp(a.fat, b.fat)),
  };
}

/**
 * Values for an amount. `per100` holds values per the food's basis: per 100 g/ml normally,
 * or per 1 unit when unit === 'unit' (e.g. "1 sandwich" with no known weight).
 */
export function scaleBy(per100, amount, unit = 'g') {
  return scale(per100, unit === 'unit' ? (Number(amount) || 0) * 100 : amount);
}

export function scale(per100, grams) {
  const k = (Number(grams) || 0) / 100;
  return {
    kcal: Math.round(per100.kcal * k),
    protein: round1(per100.protein * k),
    carbs: round1(per100.carbs * k),
    fat: round1(per100.fat * k),
  };
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}
