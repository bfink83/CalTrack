// What Claude can do with a CalTrack log. Each tool's run(args, log) works on a Log (below);
// mcp.mjs loads it, and saves it if anything changed.

import { round1, BUILTIN_FOODS } from '../../js/foods.js';
import { MEALS, MACROS, addsUp, dayTarget, gramsFor, macroKcal, makeEntry, mealForHour, isEaten, scaleTargets, splitOf, startsEaten, totals } from '../../js/model.js';
import { foodsFromLogs, loadUsda, rankFoods, searchUsda, usdaFood } from '../../js/search.js';
import { DEFAULT_SETTINGS, uid } from '../../js/store.js';
import { Refusal } from './data.mjs';

/** A user's synced data, with the same shapes as the app's localStorage (see CLAUDE.md). */
export class Log {
  constructor(data) {
    this.data = data;
    this.changed = false;
  }

  get(key, fallback) { return structuredClone(this.data.docs[key]?.v ?? fallback); }
  set(key, v) {
    if (!this.changed) this.data.rev++;
    this.changed = true;
    this.data.docs[key] = { rev: this.data.rev, v };
  }

  /** Set or (with undefined) clear one date in a { date: value } key. */
  setDate(key, date, value) {
    const { [date]: _old, ...rest } = this.get(key, {});
    this.set(key, value === undefined ? rest : { ...rest, [date]: value });
  }

  entries(date) { return this.get('log.' + date, []); }
  dates() { return Object.keys(this.data.docs).filter((k) => k.startsWith('log.')).map((k) => k.slice(4)).sort().reverse(); }
  get usual() { return this.get('settings', {}).targets || DEFAULT_SETTINGS.targets; }
  targets(date) {
    const { kcal, protein, carbs, fat } = dayTarget(this.usual, this.get('dayAdjust', {})[date], this.get('dayTargets', {})[date]);
    return { kcal, protein, carbs, fat };
  }

  /** The user's own clock, not the server's. */
  clock(at = Date.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: this.data.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), time: `${p.hour}:${p.minute}` };
  }
  mealOf(e) { return MEALS.includes(e.meal) ? e.meal : mealForHour(this.clock(e.time || Date.now()).hour); }

  foods() {
    return [
      ...this.get('foods', []).map((f) => ({ ...f, key: 'mine:' + f.id, kind: 'mine' })),
      ...BUILTIN_FOODS.map((f) => ({ ...f, key: 'builtin:' + f.id, basis: '100g', kind: 'builtin' })),
      ...foodsFromLogs(this.dates(), (d) => this.entries(d)),
    ];
  }
}

// ---------- checking what Claude sent ----------------------------------------
const fail = (msg) => { throw new Refusal(msg); };

function dateArg(v, log, name = 'date') {
  if (v == null) return log.clock().date;
  const [y, m, d] = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').map(Number) : fail(`${name} must look like 2026-01-31.`);
  const real = new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === v;
  return real ? v : fail(`${v} is not a real date.`);
}
function numArg(v, name, min, max) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(`${name} must be a number from ${min} to ${max}.`);
  return v;
}
function textArg(v, name) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= 200 ? s : fail(`${name} must be text of 1 to 200 characters.`);
}
const mealArg = (v) => (MEALS.includes(v) ? v : fail(`meal must be one of ${MEALS.join(', ')}.`));
const listArg = (v, name) => (Array.isArray(v) && v.length && v.length <= 50 ? v : fail(`${name} must be a list of 1 to 50 items.`));

/** Whether an entry on this day is eaten. fallback = when Claude didn't say. */
function eatenArg(v, date, log, fallback) {
  const { date: today } = log.clock();
  if (v == null) return date <= today && fallback;
  if (typeof v !== 'boolean') fail('eaten must be true or false.');
  return v && date > today ? fail('Food on a future day is planned, so it cannot be eaten yet.') : v;
}

/** Target macros in grams, or null if none were given. They have to add up to the calories. */
function macrosArg(a, kcal) {
  const given = MACROS.filter((m) => a[m] != null);
  if (!given.length) return null;
  if (given.length < 3) fail('Give protein, carbs and fat together, in grams.');
  const t = { kcal, ...Object.fromEntries(MACROS.map((m) => [m, Math.round(numArg(a[m], m, 0, 2500))])) };
  const sum = macroKcal(t);
  if (!addsUp(t)) fail(`${t.protein} g protein, ${t.carbs} g carbs and ${t.fat} g fat make ${sum} kcal, ${Math.abs(sum - kcal)} ${sum > kcal ? 'over' : 'short of'} ${kcal}. Change the macros or kcal so they match (4 kcal per gram of protein and carbs, 9 of fat). Nothing was changed.`);
  return t;
}

const BASIS = { g: '100g', ml: '100ml', unit: 'unit' };
const UNIT = { '100g': 'g', '100ml': 'ml', unit: 'unit' };

/**
 * Nutrition as the app stores it: per 100 g/ml, or per one unit.
 * Left-out macros mean a calories-only item, which the app only has for units.
 */
function nutritionArg(n, unit, amount) {
  if (!n || typeof n !== 'object') fail('nutrition is needed: { kcal, protein, carbs, fat, per }.');
  const base = unit === 'unit' ? 'unit' : '100';
  if (n.per !== base && !(n.per === 'total' && amount)) fail(`nutrition.per must be "${base}"${amount ? ' or "total"' : ''} when the unit is ${unit}.`);
  const given = MACROS.filter((m) => n[m] != null);
  if (given.length && given.length < 3) fail('Give protein, carbs and fat together, or leave all three out for calories only.');
  if (!given.length && unit !== 'unit') fail('Calories without macros only work with unit "unit". Use that, or add protein, carbs and fat.');
  const k = n.per === 'total' ? (unit === 'unit' ? 1 : 100) / amount : 1;
  const max = unit === 'unit' || n.per === 'total' ? 20000 : 1000;
  const per100 = { kcal: Math.round(numArg(n.kcal, 'nutrition.kcal', 0, max) * k * 10) / 10 };
  for (const m of MACROS) per100[m] = given.length ? Math.round(numArg(n[m], `nutrition.${m}`, 0, max) * k * 100) / 100 : 0;
  return { per100, ...(given.length ? {} : { kcalOnly: true }) };
}

async function findFood(id, log) {
  if (/^usda:\d+$/.test(id)) {
    await log.loadUsda();
    return usdaFood(Number(id.slice(5))) || fail(`No food ${id}.`);
  }
  return log.foods().find((f) => f.key === id) || fail(`No food ${id}. Use an id from search_foods.`);
}

async function entryFrom(x, log) {
  if (!x || typeof x !== 'object') fail('Each entry must be an object.');
  const amount = numArg(x.amount, 'amount', 0.01, 100000);
  if (x.food_id != null) {
    const food = await findFood(String(x.food_id), log);
    const unit = UNIT[food.basis || '100g'];
    if (x.unit && x.unit !== unit) fail(`${food.name} is measured in ${unit}${food.unitName ? ` (${food.unitName})` : ''}, not ${x.unit}. Convert the amount, or log it with your own nutrition.`);
    return makeEntry(food, { grams: amount });
  }
  const unit = Object.hasOwn(BASIS, x.unit) ? x.unit : fail('unit must be g, ml or unit.');
  const food = { name: textArg(x.name, 'name'), basis: BASIS[unit], ...nutritionArg(x.nutrition, unit, amount) };
  if (unit === 'unit') food.unitName = x.unit_name ? textArg(x.unit_name, 'unit_name') : 'serving';
  return makeEntry(food, { grams: amount });
}

// ---------- what Claude reads back --------------------------------------------
const tidy = (t) => ({ kcal: Math.round(t.kcal), protein: round1(t.protein), carbs: round1(t.carbs), fat: round1(t.fat) });

const showEntry = (e, eaten) => ({
  id: e.id,
  name: e.name,
  eaten,
  amount: e.unit === 'unit' ? `${e.grams} × ${e.unitName || 'serving'}` : `${e.grams} ${e.unit || 'g'}`,
  ...(e.kcalOnly ? { kcal: e.kcal, macros: 'not tracked' } : tidy(e)),
});

function showDay(log, date) {
  const entries = log.entries(date);
  const { date: today } = log.clock();
  const total = tidy(totals(entries));
  const eaten = tidy(totals(entries.filter((e) => isEaten(e, date, today))));
  const target = log.targets(date);
  const leftAfter = (t) => tidy(Object.fromEntries(['kcal', ...MACROS].map((k) => [k, target[k] - t[k]])));
  const kg = log.get('weights', {})[date];
  const change = target.kcal - log.usual.kcal;
  return {
    date,
    today,
    ...(date > today ? { note: 'A future day: these meals are planned, not eaten yet.' } : {}),
    meals: Object.fromEntries(MEALS.map((m) => [m, entries.filter((e) => log.mealOf(e) === m).map((e) => showEntry(e, isEaten(e, date, today)))]).filter(([, l]) => l.length)),
    target,
    eaten,
    left_after_eaten: leftAfter(eaten),
    all_entries: total,
    left_after_all_entries: leftAfter(total),
    ...(change ? { target_change_vs_usual: change } : {}),
    ...(log.get('dayTargets', {})[date] ? { target_macros: 'set for this day' } : {}),
    ...(kg ? { weight_kg: kg } : {}),
  };
}

const showFood = (f) => ({
  food_id: f.key,
  name: f.name,
  measured_in: UNIT[f.basis || '100g'],
  ...(f.unitName ? { unit_name: f.unitName } : {}),
  [f.basis === 'unit' ? 'per_unit' : 'per_100']: f.kcalOnly ? { kcal: f.per100.kcal } : f.per100,
  ...(f.portions?.length ? { portions_in_grams: Object.fromEntries(f.portions) } : {}),
  ...(f.lastDate ? { last_logged: f.lastDate, last_amount: f.lastAmount.grams } : {}),
});

function showGoal(log) {
  const { kcal, protein, carbs, fat } = log.usual;
  return { kcal, protein, carbs, fat, split_percent: splitOf(log.usual) };
}

// ---------- the tools ----------------------------------------------------------
const DATE = { type: 'string', description: "YYYY-MM-DD in the user's time zone. Left out = today." };
const MEAL = { type: 'string', enum: MEALS };
const EATEN = { type: 'boolean', description: 'true if the user has eaten it, false if it is only planned. Not possible on a future day.' };
const IDS = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50, description: 'Entry ids from get_day.' };
const NUTRITION = {
  type: 'object',
  description: 'Calories (kcal) and macros (grams). Give all three macros, or leave all three out to log calories only (unit "unit" only).',
  properties: {
    kcal: { type: 'number' }, protein: { type: 'number' }, carbs: { type: 'number' }, fat: { type: 'number' },
    per: { type: 'string', enum: ['100', 'unit', 'total'], description: '"100" = per 100 g or ml, like a nutrition label. "unit" = for one unit. "total" = for the whole amount being logged.' },
  },
  required: ['kcal', 'per'],
};
const GRAMS = {
  protein: { type: 'number', description: 'Grams. Give all three macros or none.' },
  carbs: { type: 'number', description: 'Grams.' },
  fat: { type: 'number', description: 'Grams.' },
};
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const READ = { readOnlyHint: true, openWorldHint: false };
const ADD = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const CHANGE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: 'get_day',
    title: 'See a day',
    description: 'One day in the log: meals with entry ids and whether each is eaten or only planned, the calorie and macro target, totals and what is left (for eaten food, and for all entries), and weight.',
    annotations: READ,
    inputSchema: schema({ date: DATE }),
    run: (a, log) => showDay(log, dateArg(a.date, log)),
  },
  {
    name: 'get_history',
    title: 'See many days',
    description: 'Totals (eaten, and all entries including ones only planned), target and weight for each day in a range of up to 92 days, plus the usual daily goal. Days with nothing logged and no weight are left out.',
    annotations: READ,
    inputSchema: schema({ from: { ...DATE, description: 'First day, YYYY-MM-DD.' }, to: { ...DATE, description: 'Last day, YYYY-MM-DD. Left out = today.' } }, ['from']),
    run(a, log) {
      const from = dateArg(a.from ?? fail('from is needed.'), log, 'from');
      const to = dateArg(a.to, log, 'to');
      const span = (Date.parse(to) - Date.parse(from)) / 86400000;
      if (span < 0 || span > 91) fail('Ask for 1 to 92 days, with from before to.');
      const weights = log.get('weights', {});
      const { date: today } = log.clock();
      const days = [];
      for (let i = 0; i <= span; i++) {
        const date = new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10);
        const entries = log.entries(date);
        if (!entries.length && !weights[date]) continue;
        days.push({
          date,
          ...(entries.length ? { eaten: tidy(totals(entries.filter((e) => isEaten(e, date, today)))), all_entries: tidy(totals(entries)), target_kcal: log.targets(date).kcal } : {}),
          ...(weights[date] ? { weight_kg: weights[date] } : {}),
        });
      }
      return { today, usual_goal: showGoal(log), days };
    },
  },
  {
    name: 'search_foods',
    title: 'Search foods',
    description: "Find foods to log: the user's saved My Foods, things they logged before, and the USDA database (generic foods, in English). Prefer the user's own foods when they match. With no query, lists My Foods.",
    annotations: READ,
    inputSchema: schema({ query: { type: 'string', description: 'A few words from the name. Every word must match, so keep it short.' } }),
    async run(a, log) {
      const query = String(a.query ?? '').trim();
      if (!query) return { my_foods: log.foods().filter((f) => f.kind === 'mine').slice(0, 200).map(showFood) };
      await log.loadUsda();
      return { yours: rankFoods(query, log.foods(), 15).map(showFood), usda: searchUsda(query, 15).map(showFood) };
    },
  },
  {
    name: 'add_entries',
    title: 'Log food',
    description: 'Log one or more foods to a day (future days are for planning). Set eaten to true when the user says they ate it, false when they are planning. For each, give a food_id from search_foods with an amount, or a name, unit, amount and nutrition of your own. When you estimate nutrition, tell the user it is an estimate.',
    annotations: ADD,
    inputSchema: schema({
      date: DATE,
      meal: { ...MEAL, description: 'Left out = by the time of day now.' },
      eaten: { ...EATEN, description: EATEN.description + ' Applies to all these entries. Left out = planned, or eaten on a past day.' },
      entries: {
        type: 'array', minItems: 1, maxItems: 50,
        items: schema({
          food_id: { type: 'string', description: 'From search_foods. Then name, unit and nutrition are not needed.' },
          name: { type: 'string' },
          amount: { type: 'number', description: 'Grams, ml, or number of units.' },
          unit: { type: 'string', enum: ['g', 'ml', 'unit'], description: '"unit" counts whole things: 1 sandwich, 2 beers.' },
          unit_name: { type: 'string', description: 'With unit "unit": what one is called, such as slice or drink.' },
          nutrition: NUTRITION,
        }, ['amount']),
      },
    }, ['entries']),
    async run(a, log) {
      const date = dateArg(a.date, log);
      const meal = a.meal == null ? mealForHour(log.clock().hour) : mealArg(a.meal);
      const eaten = eatenArg(a.eaten, date, log, startsEaten(date, log.clock().date));
      const added = [];
      for (const x of listArg(a.entries, 'entries')) added.push({ ...(await entryFrom(x, log)), id: uid(), time: Date.now(), meal, eaten });
      log.set('log.' + date, [...log.entries(date), ...added]);
      return { added: added.map((e) => showEntry(e, eaten)), meal, day: summary(log, date) };
    },
  },
  {
    name: 'update_entry',
    title: 'Change a logged food',
    description: 'Change a logged entry: whether it was eaten, its amount, meal, name, day or nutrition. Only what you give changes.',
    annotations: CHANGE,
    inputSchema: schema({
      date: { ...DATE, description: 'The day the entry is on now. Left out = today.' },
      entry_id: { type: 'string', description: 'From get_day.' },
      amount: { type: 'number', description: "New amount, in the entry's own unit." },
      eaten: EATEN,
      meal: MEAL,
      name: { type: 'string' },
      nutrition: NUTRITION,
      move_to_date: { type: 'string', description: 'YYYY-MM-DD, to move it to another day.' },
    }, ['entry_id']),
    run(a, log) {
      const date = dateArg(a.date, log);
      const entries = log.entries(date);
      const i = entries.findIndex((e) => e.id === a.entry_id);
      if (i < 0) fail(`No entry ${a.entry_id} on ${date}. Use get_day to see the ids.`);
      let e = entries[i];
      if (a.amount != null || a.nutrition != null) {
        // Entries from early versions of the app only have totals: treat them as one serving.
        const old = e.per100 && e.grams ? e : { ...e, basis: 'unit', unit: 'unit', grams: 1, unitName: 'serving', per100: { kcal: e.kcal, protein: e.protein, carbs: e.carbs, fat: e.fat } };
        const amount = a.amount == null ? old.grams : numArg(a.amount, 'amount', 0.01, 100000);
        const values = a.nutrition == null ? { per100: old.per100, ...(old.kcalOnly ? { kcalOnly: true } : {}) } : nutritionArg(a.nutrition, old.unit || 'g', amount);
        const { kcalOnly: _was, ...rest } = e;
        // "2 × medium" no longer describes a new amount, so only an unchanged one keeps its portion.
        const portion = amount === old.grams ? { portion: old.portion, qty: old.qty } : {};
        e = { ...rest, ...makeEntry({ name: e.name, basis: old.basis, portions: old.portions, unitName: old.unitName, ...values }, { grams: amount, ...portion }) };
      }
      if (a.meal != null) e = { ...e, meal: mealArg(a.meal) };
      if (a.name != null) e = { ...e, name: textArg(a.name, 'name') };
      const to = a.move_to_date == null ? date : dateArg(a.move_to_date, log, 'move_to_date');
      e = { ...e, eaten: eatenArg(a.eaten, to, log, isEaten(e, date, log.clock().date)) };
      if (to === date) log.set('log.' + date, entries.with(i, e));
      else {
        log.set('log.' + date, entries.filter((x) => x.id !== e.id));
        log.set('log.' + to, [...log.entries(to), { ...e, meal: log.mealOf(e) }]);
      }
      return { entry: { ...showEntry(e, e.eaten), meal: log.mealOf(e) }, day: summary(log, to) };
    },
  },
  {
    name: 'copy_entries',
    title: 'Copy food to another day',
    description: 'Copy a whole day, one meal, or chosen entries to another day. The originals stay. Copies start as planned, or eaten on a past day.',
    annotations: ADD,
    inputSchema: schema({
      from_date: { ...DATE, description: 'YYYY-MM-DD.' },
      to_date: DATE,
      meal: { ...MEAL, description: 'Copy only this meal.' },
      entry_ids: { ...IDS, description: 'Copy only these entries.' },
      to_meal: { ...MEAL, description: 'Put the copies in this meal. Left out = same meal as before.' },
    }, ['from_date']),
    run(a, log) {
      const from = dateArg(a.from_date ?? fail('from_date is needed.'), log, 'from_date');
      const to = dateArg(a.to_date, log, 'to_date');
      let list = log.entries(from);
      if (a.meal != null) list = list.filter((e) => log.mealOf(e) === mealArg(a.meal));
      if (a.entry_ids != null) list = pick(list, a.entry_ids, from);
      if (!list.length) fail(`Nothing to copy from ${from}.`);
      const toMeal = a.to_meal == null ? null : mealArg(a.to_meal);
      const eaten = startsEaten(to, log.clock().date);
      const copies = list.map((e) => ({ ...e, id: uid(), time: Date.now(), meal: toMeal || log.mealOf(e), eaten }));
      log.set('log.' + to, [...log.entries(to), ...copies]);
      return { copied: copies.map((e) => showEntry(e, eaten)), day: summary(log, to) };
    },
  },
  {
    name: 'delete_entries',
    title: 'Delete logged food',
    description: 'Delete entries from a day. This cannot be undone.',
    annotations: CHANGE,
    inputSchema: schema({ date: DATE, entry_ids: IDS }, ['entry_ids']),
    run(a, log) {
      const date = dateArg(a.date, log);
      const gone = pick(log.entries(date), a.entry_ids, date);
      log.set('log.' + date, log.entries(date).filter((e) => !gone.some((g) => g.id === e.id)));
      return { deleted: gone.map((e) => showEntry(e, isEaten(e, date, log.clock().date))), day: summary(log, date) };
    },
  },
  {
    name: 'save_food',
    title: 'Save to My Foods',
    description: 'Add a food to My Foods, or change a saved one by giving its food_id. Nutrition is per 100 g/ml, or per unit. Entries already logged do not change.',
    annotations: CHANGE,
    inputSchema: schema({
      food_id: { type: 'string', description: 'A "mine:" id from search_foods, to change that food. Left out = add a new one.' },
      name: { type: 'string' },
      unit: { type: 'string', enum: ['g', 'ml', 'unit'], description: 'How it is measured.' },
      unit_name: { type: 'string', description: 'With unit "unit": what one is called.' },
      nutrition: { ...NUTRITION, properties: { ...NUTRITION.properties, per: { type: 'string', enum: ['100', 'unit'] } } },
    }),
    run(a, log) {
      const foods = log.get('foods', []);
      const i = a.food_id == null ? -1 : foods.findIndex((f) => 'mine:' + f.id === a.food_id);
      if (a.food_id != null && i < 0) fail(`No saved food ${a.food_id}. Only "mine:" ids can be changed.`);
      const old = foods[i];
      const name = a.name == null && old ? old.name : textArg(a.name, 'name');
      if (!old && foods.some((f) => f.name.toLowerCase() === name.toLowerCase())) fail(`${name} is already in My Foods. Give its food_id to change it.`);
      const unit = a.unit == null && old ? UNIT[old.basis || '100g'] : Object.hasOwn(BASIS, a.unit) ? a.unit : fail('unit must be g, ml or unit.');
      if (old && BASIS[unit] !== (old.basis || '100g') && a.nutrition == null) fail('Changing the unit needs new nutrition too.');
      const { kcalOnly: _was, ...kept } = old || { id: uid() };
      const values = a.nutrition == null && old ? { per100: old.per100, ...(old.kcalOnly ? { kcalOnly: true } : {}) } : nutritionArg(a.nutrition, unit);
      const food = { ...kept, name, basis: BASIS[unit], ...values };
      if (unit !== 'unit') delete food.unitName;
      else food.unitName = a.unit_name == null ? food.unitName || 'serving' : textArg(a.unit_name, 'unit_name');
      log.set('foods', old ? foods.with(i, food) : [food, ...foods]);
      return { saved: showFood({ ...food, key: 'mine:' + food.id }) };
    },
  },
  {
    name: 'delete_food',
    title: 'Delete from My Foods',
    description: 'Remove a saved food from My Foods. Days it was logged on do not change. This cannot be undone.',
    annotations: CHANGE,
    inputSchema: schema({ food_id: { type: 'string', description: 'A "mine:" id from search_foods.' } }, ['food_id']),
    run(a, log) {
      const foods = log.get('foods', []);
      const food = foods.find((f) => 'mine:' + f.id === a.food_id) || fail(`No saved food ${a.food_id}. Only "mine:" ids can be deleted.`);
      log.set('foods', foods.filter((f) => f !== food));
      return { deleted: showFood({ ...food, key: a.food_id }) };
    },
  },
  {
    name: 'set_daily_goal',
    title: 'Change the usual daily goal',
    description: 'Change the usual goal for every day: calories, macros, or both. Macros in grams must add up to the calories (protein and carbs 4 kcal per gram, fat 9, within 5 kcal). With kcal alone, the macros scale to match. For a single day use set_day_target.',
    annotations: CHANGE,
    inputSchema: schema({
      kcal: { type: 'number', description: 'Left out = stays as it is.' },
      ...GRAMS,
      split_percent: {
        ...schema({ protein: { type: 'integer' }, carbs: { type: 'integer' }, fat: { type: 'integer' } }, MACROS),
        description: 'Instead of grams: share of calories, whole numbers that add up to 100.',
      },
    }),
    run(a, log) {
      const usual = log.usual;
      const kcal = a.kcal == null ? usual.kcal : Math.round(numArg(a.kcal, 'kcal', 500, 10000));
      let targets = macrosArg(a, kcal);
      if (a.split_percent != null) {
        if (targets) fail('Give macros in grams or split_percent, not both.');
        const split = Object.fromEntries(MACROS.map((m) => [m, Math.round(numArg(a.split_percent[m], m, 0, 100))]));
        if (MACROS.reduce((s, m) => s + split[m], 0) !== 100) fail('The split must add up to 100.');
        targets = { kcal, ...gramsFor(kcal, split) };
      }
      if (!targets && a.kcal == null) fail('Give kcal, macros, or both.');
      const before = showGoal(log);
      log.set('settings', { ...log.get('settings', {}), targets: targets || scaleTargets(usual, kcal) });
      return { before, now: showGoal(log) };
    },
  },
  {
    name: 'set_day_target',
    title: "Change one day's target",
    description: "Change one day's target, for example after a workout. The usual goal and other days stay the same. Give kcal or change, macros in grams, or both. Macros must add up to the day's calories (protein and carbs 4 kcal per gram, fat 9, within 5 kcal). Without macros, the usual ones scale to match and replace any set for that day. Or give reset alone.",
    annotations: CHANGE,
    inputSchema: schema({
      date: DATE,
      kcal: { type: 'number', description: "The day's new target. Give this or change, not both. Macros without either keep the day's current calories." },
      change: { type: 'number', description: 'Difference from the usual goal, such as 300 or -200. It replaces any earlier change for that day.' },
      ...GRAMS,
      reset: { type: 'boolean', description: 'true = back to the usual goal.' },
    }),
    run(a, log) {
      const date = dateArg(a.date, log);
      const usual = log.usual.kcal;
      const macros = MACROS.some((m) => a[m] != null);
      if (a.reset ? a.kcal != null || a.change != null || macros : a.kcal != null && a.change != null) fail('Give kcal or change, not both, and nothing else with reset.');
      if (!a.reset && a.kcal == null && a.change == null && !macros) fail('Give kcal, change, macros or reset.');
      let kcal = usual;
      let exact = null;
      if (!a.reset) {
        const wanted = a.kcal ?? (a.change == null ? log.targets(date).kcal : usual + numArg(a.change, 'change', -10000, 10000));
        kcal = Math.round(numArg(wanted, "The day's target", 500, 10000));
        exact = macrosArg(a, kcal);
      }
      log.setDate('dayAdjust', date, exact ? undefined : kcal - usual || undefined);
      log.setDate('dayTargets', date, exact || undefined);
      return { date, target: log.targets(date), usual_kcal: usual };
    },
  },
  {
    name: 'log_weight',
    title: 'Log weight',
    description: "Record body weight for a day, in kg (1 lb = 0.4536 kg). Replaces that day's weigh-in if there is one.",
    annotations: CHANGE,
    inputSchema: schema({ date: DATE, kg: { type: 'number' } }, ['kg']),
    run(a, log) {
      const date = dateArg(a.date, log);
      const now = log.clock();
      if (date > now.date) fail('Weight can only be logged for today or earlier.');
      const kg = Math.round(numArg(a.kg, 'kg', 20, 400) * 1000) / 1000;
      const replaced = log.get('weights', {})[date];
      log.setDate('weights', date, kg);
      log.setDate('weighIns', date, { scale: kg, items: [], ...(date === now.date ? { time: now.time } : {}) });
      return { date, weight_kg: kg, ...(replaced ? { replaced_kg: replaced } : {}) };
    },
  },
];

function pick(entries, ids, date) {
  return listArg(ids, 'entry_ids').map((id) => entries.find((e) => e.id === id) || fail(`No entry ${id} on ${date}. Use get_day to see the ids.`));
}

function summary(log, date) {
  const { meals: _meals, today: _today, ...rest } = showDay(log, date);
  return rest;
}

export { loadUsda };
