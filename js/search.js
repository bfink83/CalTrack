// Food search: your own foods + everything you've logged before + the USDA SR Legacy
// database (7,000+ foods, bundled in data/usda-sr.json so it's free and works offline).

import * as store from './store.js';
import { BUILTIN_FOODS } from './foods.js';

let usda = null; // { source, cats, foods: [[name, cat, kcal, p, c, f, portions]] }
let usdaLoading = null;

export function loadUsda(url = 'data/usda-sr.json') {
  if (usda) return Promise.resolve(usda);
  if (!usdaLoading) {
    usdaLoading = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('Could not load the USDA food list');
        return r.json();
      })
      .then((d) => {
        usda = d;
        // Pre-split names once for fast searching.
        usda.words = d.foods.map((f) => words(f[0]));
        return usda;
      })
      .catch((e) => {
        usdaLoading = null;
        throw e;
      });
  }
  return usdaLoading;
}

const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}%.]+/gu, ' ').trim().split(' ').filter(Boolean);

/** Lower is better; null = no match. Every query word must start some word of the name. */
function matchScore(qWords, nameWords) {
  if (!qWords.length) return null;
  let score = 0;
  for (let qi = 0; qi < qWords.length; qi++) {
    const q = qWords[qi];
    // Plurals: "apple" should find "Apples", "tomatoes" should find "tomato".
    const stem = q.length > 3 ? q.replace(/(es|s)$/, '') : q;
    let at = nameWords.findIndex((w) => w === q || w.startsWith(q) || (stem !== q && w.startsWith(stem)));
    if (at < 0) return null;
    score += at; // matches near the front of the name rank higher
    if (qi === 0 && at === 0) score -= 5;
  }
  return score + nameWords.length * 0.4;
}

export function searchUsda(query, limit = 40) {
  if (!usda) return [];
  const q = words(query);
  const wantsCooked = q.some((w) => /^(cook|roast|boil|fri|fry|grill|bake|steam|brais)/.test(w));
  const hits = [];
  for (let i = 0; i < usda.foods.length; i++) {
    let s = matchScore(q, usda.words[i]);
    if (s == null) continue;
    const name = usda.words[i];
    if (!wantsCooked && name.includes('raw')) s -= 2; // plain "chicken thigh" → raw first
    hits.push([s, i]);
  }
  hits.sort((a, b) => a[0] - b[0]);
  return hits.slice(0, limit).map(([, i]) => usdaFood(i));
}

export function usdaFood(i) {
  if (!usda?.foods[i]) return null;
  const [name, cat, kcal, protein, carbs, fat, portions] = usda.foods[i];
  return {
    key: 'usda:' + i,
    name,
    basis: '100g',
    per100: { kcal, protein, carbs, fat },
    portions,
    source: `USDA FDC (SR Legacy) · ${usda.cats[cat]}`,
    kind: 'usda',
  };
}

/**
 * Unique foods from past logs, most recent first, with the last amount used.
 * Old "quick add" entries (totals only) become 1-serving foods.
 */
export function historyFoods(limit = 400) {
  return foodsFromLogs(store.logDates(), store.getLog, limit);
}

/** The same for any set of days: dates newest first, getLog(date) → entries. */
export function foodsFromLogs(dates, getLog, limit = 400) {
  const seen = new Map();
  for (const date of dates) {
    const entries = getLog(date).slice().sort((a, b) => (b.time || 0) - (a.time || 0));
    for (const e of entries) {
      const k = e.name.toLowerCase().trim();
      if (seen.has(k)) continue;
      seen.set(k, fromEntry(e, date));
      if (seen.size >= limit) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

export function fromEntry(e, date) {
  const hasPer = e.per100 && e.grams;
  const unit = hasPer ? e.unit || 'g' : 'unit';
  return {
    key: 'hist:' + e.name.toLowerCase(),
    name: e.name,
    basis: unit === 'unit' ? 'unit' : unit === 'ml' ? '100ml' : '100g',
    per100: hasPer ? e.per100 : { kcal: e.kcal, protein: e.protein, carbs: e.carbs, fat: e.fat },
    portions: e.portions || null,
    unitName: e.unitName || (hasPer ? null : 'serving'),
    lastAmount: hasPer ? { grams: e.grams, portion: e.portion || null, qty: e.qty || null } : { grams: 1 },
    lastDate: date,
    ...(e.kcalOnly ? { kcalOnly: true } : {}),
    kind: 'history',
  };
}

export function myFoods() {
  return store.getFoods().map((f) => ({ ...f, key: 'mine:' + f.id, kind: 'mine' }));
}

export function builtinFoods() {
  return BUILTIN_FOODS.map((f) => ({ ...f, key: 'builtin:' + f.id, basis: '100g', kind: 'builtin' }));
}

/** Your foods (saved + history + built-ins) matching the query, deduplicated by name. */
export function searchLocal(query, limit = 30) {
  // Saved foods win over history entries of the same name (they carry edits).
  return rankFoods(query, [...myFoods(), ...builtinFoods(), ...historyFoods()], limit);
}

/** Foods matching the query, best first. On a repeated name the earlier one in the list wins. */
export function rankFoods(query, foods, limit = 30) {
  const q = words(query);
  const byName = new Map();
  for (const f of foods) {
    const k = f.name.toLowerCase().trim();
    const s = matchScore(q, words(f.name));
    if (s == null) continue;
    const prev = byName.get(k);
    if (prev) {
      if (!prev.food.lastDate && f.lastDate) prev.food = { ...prev.food, lastDate: f.lastDate, lastAmount: prev.food.lastAmount || f.lastAmount };
      continue;
    }
    byName.set(k, { s: s - (f.lastDate ? 1 : 0), food: f });
  }
  return [...byName.values()].sort((a, b) => a.s - b.s).slice(0, limit).map((x) => x.food);
}
