// Device-local persistence (localStorage). Every access is guarded so the app
// still runs (in-memory) if storage is blocked.

import { kindOf, diff, mergeOps, applyOp } from './ops.js';
import { startsEaten } from './model.js';

const mem = new Map();
const PREFIX = 'caltrack.';

function get(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return mem.has(key) ? mem.get(key) : fallback;
  }
}

/** Save a value the user changed. With Claude sync on, the change is also queued to send. */
function set(key, value) {
  if (kindOf(key) && getSync()) {
    const op = diff(key, get(key, null), value);
    if (op) {
      const queue = getQueue();
      put('syncQueue', { ...queue, [key]: mergeOps(queue[key], op) });
      queueMicrotask(() => onLocalChange());
    }
  }
  put(key, value);
}

function put(key, value) {
  mem.set(key, value);
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* storage unavailable — keep in memory */ }
}

export const DEFAULT_SETTINGS = {
  targets: { kcal: 2200, protein: 180, carbs: 200, fat: 76 },
  apiKey: '',
  ocrMode: 'auto', // auto | claude | offline
  lastBeefFat: 15,
  weightUnit: 'kg', // kg | lb
  weightRange: '30', // days shown in the weight trend, or 'all'
  weekStart: 0, // 0 = Sunday, 1 = Monday, 6 = Saturday
  dayView: 'eaten', // what the top of Today adds up: eaten | all
};

export function getSettings() {
  const s = get('settings', {});
  return { ...DEFAULT_SETTINGS, ...s, targets: { ...DEFAULT_SETTINGS.targets, ...(s.targets || {}) } };
}
export function saveSettings(s) { set('settings', s); }

export function getFoods() { return get('foods', []); }
export function saveFoods(list) { set('foods', list); }

export function getLog(date) { return get('log.' + date, []); }
export function saveLog(date, entries) { set('log.' + date, entries); }

function allKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
    }
  } catch {
    out.push(...mem.keys());
  }
  return out;
}

/** Every date that has a log, newest first. */
export function logDates() {
  return allKeys().filter((k) => k.startsWith('log.')).map((k) => k.slice(4)).sort().reverse();
}

/**
 * Give entries saved before the eaten check box (or restored from an old backup) an answer, so one that
 * isn't ticked today doesn't turn into eaten tomorrow.
 */
export function stampEaten() {
  const today = todayKey();
  for (const date of logDates()) {
    const entries = getLog(date);
    if (entries.every((e) => 'eaten' in e)) continue;
    saveLog(date, entries.map((e) => ('eaten' in e ? e : { ...e, eaten: startsEaten(date, today) })));
  }
}

/** Body weight log: { 'YYYY-MM-DD': kg }. Always stored in kg. */
export function getWeights() { return get('weights', {}); }
export function setWeight(date, kg) {
  const w = { ...getWeights() };
  const out = {};
  for (const [d, v] of Object.entries(w)) if (d !== date) out[d] = v;
  if (kg > 0) out[date] = Math.round(kg * 1000) / 1000;
  set('weights', out);
}

/** Days you ticked or unticked on the Week tab: { date: true | false }. Missing = automatic. */
export function getWeekInclude() { return get('weekInclude', {}); }
export function setWeekInclude(date, on) { set('weekInclude', { ...getWeekInclude(), [date]: on }); }

/**
 * Per-day change to the calorie target (extra activity, a rest day…): { date: ±kcal }.
 * Kept as a difference, so it still applies if the usual target in Settings changes. Missing = usual target.
 */
export function getDayAdjust() { return get('dayAdjust', {}); }

/** Days with their own calories and macros: { date: { kcal, protein, carbs, fat } }. Wins over dayAdjust. */
export function getDayTargets() { return get('dayTargets', {}); }

/** Set one day's target: a ±kcal change, or exact calories and macros. Neither = back to usual. */
export function setDayTarget(date, { change = 0, exact = null } = {}) {
  const { [date]: _change, ...changes } = getDayAdjust();
  const { [date]: _exact, ...exacts } = getDayTargets();
  if (exact) exacts[date] = exact;
  else if (change) changes[date] = change;
  set('dayAdjust', changes);
  set('dayTargets', exacts);
}

/** Bowls, plates and boxes you weigh food in: [{ id, name, g }]. */
export function getContainers() { return get('containers', []); }
export function saveContainers(list) { set('containers', list); }

/** Things you sometimes weigh in with (phone, wallet…): [{ id, name, kg }]. */
export function getCarryItems() { return get('carryItems', []); }
export function saveCarryItems(list) { set('carryItems', list); }

/**
 * What the scale read and what was carried, per day: { date: { scale: kg, items: [{ id, name, kg }], time? } }.
 * time is the local 'HH:MM' of the weigh-in; days logged before times were kept, or filled in later, have none.
 * Items are copied in so editing or removing an item later doesn't change past days.
 * The body weight (scale minus items) is what goes in getWeights().
 */
export function getWeighIns() { return get('weighIns', {}); }
export function setWeighIn(date, rec) {
  const out = {};
  for (const [d, v] of Object.entries(getWeighIns())) if (d !== date) out[d] = v;
  if (rec) out[date] = rec;
  set('weighIns', out);
}

export function getLearn() { return get('learn', { scans: [], digits: {}, shifts: {} }); }
export function saveLearn(v) { set('learn', v); }

// ---------- Claude sync (see js/sync.js) -------------------------------------
/** { id, secret, rev, keys } while sync is on. The secret is this device's key to its online copy. */
export function getSync() { return get('sync', null); }
export function saveSync(v) { put('sync', v); }

/** Changes not sent yet, { key: op }, and the batch being sent (kept until the server confirms it). */
export function getQueue() { return get('syncQueue', {}); }
export function getInflight() { return get('syncInflight', {}); }

let onLocalChange = () => {};
export function onQueued(fn) { onLocalChange = fn; }

/** Everything that syncs, as changes from nothing: what the first upload sends. */
export function queueEverything() {
  const queue = {};
  for (const key of allKeys()) {
    const op = kindOf(key) && diff(key, null, get(key, null));
    if (op) queue[key] = op;
  }
  put('syncInflight', {});
  put('syncQueue', { ...queue, settings: diff('settings', null, getSettings()) });
}

/** Move queued changes into the batch being sent, on top of any batch that never got confirmed. */
export function takeQueue() {
  const batch = getInflight();
  for (const [key, op] of Object.entries(getQueue())) batch[key] = mergeOps(batch[key], op);
  put('syncInflight', batch);
  put('syncQueue', {});
  return batch;
}
export function batchSent() { put('syncInflight', {}); }

export function clearSync() {
  put('syncQueue', {});
  put('syncInflight', {});
  put('sync', null);
}

/** Save the server's version of a key, keeping changes made here since. Returns true if it changed anything. */
export function saveRemote(key, value) {
  if (!kindOf(key)) return false;
  const pending = getQueue()[key];
  let next = pending ? applyOp(key, value, pending) : value;
  if (kindOf(key) === 'settings') next = { ...getSettings(), ...next };
  if (JSON.stringify(next) === JSON.stringify(key === 'settings' ? getSettings() : get(key, null))) return false;
  put(key, next);
  return true;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const isSyncKey = (k) => /^caltrack\.sync/.test(k);

export function exportAll() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      // The sync secret opens the online copy, so it stays out of backups like the API key does.
      if (k.startsWith(PREFIX) && k !== PREFIX + 'settings' && !isSyncKey(k)) out[k] = localStorage.getItem(k);
    }
    // Export settings without the API key.
    const s = getSettings();
    out[PREFIX + 'settings'] = JSON.stringify({ ...s, apiKey: '' });
  } catch { /* ignore */ }
  return JSON.stringify({ app: 'caltrack', version: 1, data: out }, null, 2);
}

export function importAll(json) {
  const parsed = JSON.parse(json);
  if (parsed.app !== 'caltrack' || !parsed.data) throw new Error('Not a CalTrack backup');
  const keepKey = getSettings().apiKey;
  for (const [k, v] of Object.entries(parsed.data)) {
    if (k.startsWith(PREFIX) && !isSyncKey(k)) set(k.slice(PREFIX.length), JSON.parse(v));
  }
  const s = getSettings();
  if (!s.apiKey && keepKey) saveSettings({ ...s, apiKey: keepKey });
}
