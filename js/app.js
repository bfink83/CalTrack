import { groundBeefPer100, scaleBy, round1, BEEF_MIN_FAT, BEEF_MAX_FAT } from './foods.js';
import * as store from './store.js';
import { MEALS, MACROS, mealForHour, num, totals, startsEaten, isEaten, makeEntry, macroKcal, addsUp, splitOf, scaleTargets, dayTarget } from './model.js';
import * as sync from './sync.js';
import { loadImage, cropToCanvas, warpQuad, canvasToBase64, scanWithClaude, scanOffline, energyCheck } from './scan.js';
import { loadUsda, searchUsda, searchLocal, historyFoods, fromEntry, myFoods, builtinFoods } from './search.js';
import { applyLearning, recordCorrection, learnStats, resetLearning } from './learn.js';

// ---------- state -----------------------------------------------------------
let settings = store.getSettings();
let viewDate = store.todayKey();
let followToday = true;
let lastToday = viewDate; // the calendar day at the last check, to notice when a new day starts
let beefState = 'raw';

const mealForTime = (t = Date.now()) => mealForHour(new Date(t).getHours());
let currentMeal = mealForTime();
const mealOf = (e) => (MEALS.includes(e.meal) ? e.meal : mealForTime(e.time || Date.now()));

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Hebrew row names as printed on Israeli labels, shown next to the macro boxes.
const HE = { kcal: 'אנרגיה', protein: 'חלבונים', carbs: 'סך הפחמימות', fat: 'סך השומנים' };
const heLbl = (en, k, id = '') => `<span class="lbl"><span${id ? ` id="${id}"` : ''}>${en}</span> (<bdi lang="he" dir="rtl">${HE[k]}</bdi>)</span>`;
const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });

// ---------- navigation ------------------------------------------------------
function showView(name) {
  $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  $('.topbar').style.visibility = name === 'settings' ? 'hidden' : 'visible';
  $('.topbar').style.display = name === 'week' ? 'none' : ''; // Week has its own week-by-week bar
  $('main').scrollTop = 0;
  if (name === 'add') renderAdd();
  if (name === 'week') renderWeek();
  if (name === 'today') renderWeight(); // chart is sized to the card, which has no width while hidden
  if (name === 'settings') renderSettings();
}
$$('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

// Only <main> scrolls (see the app-shell note in styles.css). iOS can still shift the whole
// page to show a focused field above the keyboard and not always shift it back: undo that
// once the keyboard closes, so the tab bar and sheets stay where they belong.
function resetPageShift() {
  if (window.scrollY || document.documentElement.scrollTop || document.body.scrollTop) {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }
}
document.addEventListener('focusout', () => setTimeout(() => {
  const a = document.activeElement;
  if (!a || !a.matches('input, select, textarea')) resetPageShift(); // focus left all fields: keyboard closed
}, 100));
window.visualViewport?.addEventListener('resize', () => {
  // Keyboard fully closed (viewport back to full height).
  if (window.visualViewport.height >= window.innerHeight - 1) resetPageShift();
});

function shiftDay(delta) {
  const [y, m, d] = viewDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  viewDate = store.todayKey(dt);
  followToday = viewDate === store.todayKey();
  renderAll();
}
$('#prevDay').addEventListener('click', () => shiftDay(-1));
$('#nextDay').addEventListener('click', () => shiftDay(1));
$('#dateLabel').addEventListener('click', () => {
  viewDate = store.todayKey();
  followToday = true;
  renderAll();
});
document.addEventListener('visibilitychange', () => {
  const today = store.todayKey();
  if (document.hidden || today === lastToday) return;
  // New day since the app was last open. Leave a day that was being planned, so meals aren't
  // logged to it by mistake; a past day stays open.
  if (followToday || viewDate > lastToday) {
    viewDate = today;
    followToday = true;
  }
  lastToday = today;
  renderAll();
});

function dateText(key) {
  const today = store.todayKey();
  if (key === today) return 'Today';
  if (key === dayBefore(today)) return 'Yesterday';
  if (dayBefore(key) === today) return 'Tomorrow';
  const [yy, mm, dd] = key.split('-').map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function dayBefore(key) {
  const [y, m, d] = key.split('-').map(Number);
  return store.todayKey(new Date(y, m - 1, d - 1));
}

const isFuture = (key) => key > store.todayKey();

// ---------- today view ------------------------------------------------------
const RING_C = 2 * Math.PI * 52;

/** "150 g", "2 × medium (364 g)", "1 serving". */
function amountText(e) {
  if (!e.grams) return '';
  if (e.unit === 'unit') return `${fmt(e.grams)} ${plural(e.unitName || 'serving', e.grams)}`;
  if (e.portion && e.qty) return `${fmt(e.qty)} × ${portionName(e.portion.label).replace(/\s*\(.*?\)/g, '')} (${fmt(e.grams)} ${e.unit || 'g'})`;
  return `${fmt(e.grams)} ${e.unit || 'g'}`;
}
const portionName = (label) => String(label).replace(/^1 /, '');
/** "drink" → "drinks", "glass" → "glasses". Multi-word names ("slice of bread") are left alone. */
const plural = (word, n) => (n === 1 || /\s/.test(word) || /s$/.test(word) && !/(ss|us)$/.test(word) ? word
  : /(s|sh|ch|x|z)$/.test(word) ? word + 'es' : word + 's');

function entryLi(e) {
  const amt = amountText(e);
  const eaten = isEaten(e, viewDate, store.todayKey());
  return `<li data-id="${e.id}"${eaten ? '' : ' class="planned"'}>
    ${isFuture(viewDate) ? '' : `<button class="eat" type="button" role="checkbox" aria-checked="${eaten}" aria-label="Eaten: ${esc(e.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>`}
    <div class="li-main">
      <div class="li-name">${esc(e.name)}</div>
      <div class="li-sub">${amt ? esc(amt) + ' · ' : ''}${e.kcalOnly ? 'calories only' : `<span class="dot p"></span>${fmt(e.protein)}P<span class="dot c"></span>${fmt(e.carbs)}C<span class="dot f"></span>${fmt(e.fat)}F`}</div>
    </div>
    <div class="li-kcal">${Math.round(e.kcal)} <small>kcal</small></div>
  </li>`;
}

// ---------- weight ----------------------------------------------------------
const LB = 0.45359237;
const toUnit = (kg) => (settings.weightUnit === 'lb' ? kg / LB : kg);
const fromUnit = (v) => (settings.weightUnit === 'lb' ? v * LB : v);
const wFmt = (kg) => toUnit(kg).toFixed(1);
const W_RANGES = [
  { id: '7', days: 7, long: 'Last 7 days' },
  { id: '14', days: 14, long: 'Last 14 days' },
  { id: '30', days: 30, long: 'Last 30 days' },
  { id: '90', days: 90, long: 'Last 90 days' },
  { id: '180', days: 182, long: 'Last 6 months' },
  { id: '365', days: 365, long: 'Last year' },
  { id: 'all', days: 0, long: 'All time' },
];
/** 'HH:MM' → "7:42 AM" or "07:42", whichever the phone uses. */
const timeText = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const timeNow = () => {
  const t = new Date();
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
const shortDate = (key) => {
  const [yy, mm, dd] = key.split('-').map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: yy === new Date().getFullYear() ? undefined : 'numeric' });
};

// Tapped point on the trend chart. The bubble belongs to one view of the chart (day + range).
let wChart = null; // geometry of the chart as last drawn
let wTip = null; // { date, id }
function drawWeightTip() {
  const g = $('#wTip');
  if (!g) return;
  const p = wTip && wTip.id === wChart.id && wChart.pts.find((q) => q.date === wTip.date);
  if (!p) {
    wTip = null;
    g.innerHTML = '';
    return;
  }
  const thisYear = p.date.slice(0, 4) === String(new Date().getFullYear());
  const day = keyToDate(p.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: thisYear ? undefined : 'numeric' });
  g.innerHTML = `<circle class="pick" cx="${p.x}" cy="${p.y}" r="5.5" /><rect rx="10" />
    <text class="tip-w">${esc(p.text)}</text><text class="tip-d">${esc(p.time ? `${day} · ${timeText(p.time)}` : day)}</text>`;
  const [wText, dText] = $$('text', g);
  const w = Math.max(wText.getBBox().width, dText.getBBox().width) + 22;
  const h = 44;
  const gap = 12;
  // Centred above the point, clear of the finger and the line; it may overlap the row above the chart.
  const left = Math.min(Math.max(p.x - w / 2, 0), wChart.W - w);
  const top = p.y - gap - h;
  const box = $('rect', g);
  for (const [k, v] of Object.entries({ x: left, y: top, width: w, height: h })) box.setAttribute(k, v);
  wText.setAttribute('x', left + w / 2);
  wText.setAttribute('y', top + 19);
  dText.setAttribute('x', left + w / 2);
  dText.setAttribute('y', top + 35);
}
$('#wSpark').addEventListener('click', (e) => {
  if (!wChart) return;
  // Dots are too small for a finger, so take the weigh-in nearest the tap (left to right).
  const r = $('#wSpark').getBoundingClientRect();
  const x = (e.clientX - r.left) * (wChart.W / r.width);
  const near = wChart.pts.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
  const same = wTip?.date === near.date;
  wTip = !same && Math.abs(near.x - x) <= 30 ? { date: near.date, id: wChart.id } : null;
  drawWeightTip();
});
// pointerdown, because iOS doesn't send clicks for taps on plain page areas.
document.addEventListener('pointerdown', (e) => {
  if (!wTip || $('#wSpark').contains(e.target)) return;
  wTip = null;
  drawWeightTip();
});

function renderWeight() {
  const unit = settings.weightUnit === 'lb' ? 'lb' : 'kg';
  const weights = store.getWeights();
  const dates = Object.keys(weights).sort();
  const kg = weights[viewDate];
  $$('#wUnitSeg .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.unit === unit);
    b.setAttribute('aria-checked', String(b.dataset.unit === unit));
  });
  $('#wUnitLabel').textContent = unit;
  const input = $('#wInput');
  const weighIn = store.getWeighIns()[viewDate];
  // The box shows what the scale read; the body weight (minus carried items) drives everything else.
  const scale = kg ? weighIn?.scale ?? kg : 0;
  if (document.activeElement !== input) input.value = scale ? wFmt(scale) : '';
  renderCarry(kg, scale, unit);
  $('#wTimeRow').hidden = !kg;
  $('#wTimeText').textContent = weighIn?.time ? timeText(weighIn.time) : 'Add time';
  if (document.activeElement !== $('#wTime')) $('#wTime').value = weighIn?.time || '';

  // Change since the previous weigh-in before this day.
  const prev = dates.filter((d) => d < viewDate).pop();
  const delta = $('#wDelta');
  if (kg && prev) {
    const r = Math.round((toUnit(kg) - toUnit(weights[prev])) * 10) / 10;
    const sign = r > 0 ? '+' : r < 0 ? '−' : '±';
    delta.innerHTML = `<b class="${r > 0 ? 'up' : r < 0 ? 'down' : ''}">${sign}${Math.abs(r).toFixed(1)} ${unit}</b><small>since ${esc(dateText(prev))}</small>`;
  } else if (!kg && prev) {
    delta.innerHTML = `<small>Last: ${wFmt(weights[prev])} ${unit}<br>${esc(dateText(prev))}</small>`;
  } else delta.innerHTML = '';

  // Trend: weigh-ins in the chosen range ending on the viewed day.
  const [y, m, d] = viewDate.split('-').map(Number);
  const dayNum = (k) => { const [yy, mm, dd] = k.split('-').map(Number); return Math.round(new Date(yy, mm - 1, dd).getTime() / 864e5); };
  const range = W_RANGES.find((r) => r.id === settings.weightRange) || W_RANGES[2];
  const past = dates.filter((k) => k <= viewDate);
  // "All" spans from the first weigh-in; at least a week so a few points don't stretch edge to edge.
  const span = range.days || Math.max(7, past.length ? dayNum(viewDate) - dayNum(past[0]) + 1 : 7);
  const start = store.todayKey(new Date(y, m - 1, d - (span - 1)));
  const pts = past.filter((k) => k >= start);
  $$('#wRange .chip').forEach((c) => c.classList.toggle('on', c.dataset.r === range.id));
  $('#wRange').hidden = past.length < 2;
  const spark = $('#wSpark');
  const foot = $('#wFoot');
  if (pts.length >= 2) {
    const d0 = dayNum(start);
    const vals = pts.map((k) => toUnit(weights[k]));
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi - lo < 1) { const mid = (hi + lo) / 2; lo = mid - 0.5; hi = mid + 0.5; }
    // Round grid values: the smallest "nice" step giving at most 4 bands.
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((s) => (Math.ceil(hi / s) - Math.floor(lo / s)) <= 4) || 100;
    lo = Math.floor(lo / step + 1e-9) * step;
    hi = Math.ceil(hi / step - 1e-9) * step;
    if (hi - lo < step * 2) hi = lo + step * 2;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
    const dec = step < 1 ? 1 : 0;

    // Drawn at the card's real pixel width so the numbers aren't stretched.
    const W = Math.max(240, Math.round(spark.parentElement.clientWidth - 32) || 340);
    const H = 150;
    const padL = 40, padR = 10, padT = 8, padB = 22;
    const X = (k) => padL + (span > 1 ? (dayNum(k) - d0) / (span - 1) : 1) * (W - padL - padR);
    const Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const xy = pts.map((k, i) => [X(k).toFixed(1), Y(vals[i]).toFixed(1)]);

    // Date labels: start, middle and end of the range.
    const dayKey = (n) => store.todayKey(new Date(y, m - 1, d - (span - 1) + n));
    const xKeys = [dayKey(0), dayKey(Math.round((span - 1) / 2)), viewDate];
    const xLbl = (k) => keyToDate(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

    const dots = pts.length <= 45; // dots per weigh-in on shorter ranges; long ones just the line
    spark.setAttribute('viewBox', `0 0 ${W} ${H}`);
    spark.style.height = H + 'px';
    spark.innerHTML =
      ticks.map((v) => `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" />
        <text class="ylbl" x="${padL - 6}" y="${Y(v).toFixed(1)}">${v.toFixed(dec)}</text>`).join('') +
      xKeys.map((k, i) => `<line class="grid v" x1="${X(k).toFixed(1)}" x2="${X(k).toFixed(1)}" y1="${padT}" y2="${H - padB}" />
        <text class="xlbl" x="${X(k).toFixed(1)}" y="${H - 6}" text-anchor="${['start', 'middle', 'end'][i]}">${esc(xLbl(k))}</text>`).join('') +
      `<polyline points="${xy.map((p) => p.join(',')).join(' ')}" />` +
      xy.map(([x, yv], i) => (pts[i] === viewDate
        ? `<circle cx="${x}" cy="${yv}" r="4.5" class="now" />`
        : dots ? `<circle cx="${x}" cy="${yv}" r="3" />` : '')).join('') +
      '<g id="wTip"></g>';
    spark.removeAttribute('hidden');
    const weighIns = store.getWeighIns();
    wChart = { W, id: `${viewDate}|${range.id}`, pts: pts.map((k, i) => ({ date: k, x: X(k), y: Y(vals[i]), text: `${vals[i].toFixed(1)} ${unit}`, time: weighIns[k]?.time })) };
    drawWeightTip();
    const change = Math.round((vals[vals.length - 1] - vals[0]) * 10) / 10;
    const changeTxt = `${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change).toFixed(1)}`;
    const wkStart = store.todayKey(new Date(y, m - 1, d - 6));
    const wk = pts.filter((k) => k >= wkStart);
    const avg = wk.length ? ` · 7-day avg ${(wk.reduce((a, k) => a + toUnit(weights[k]), 0) / wk.length).toFixed(1)}` : '';
    foot.textContent = `${range.days ? range.long : `Since ${shortDate(pts[0])}`}: ${changeTxt} ${unit} (${Math.min(...vals).toFixed(1)}–${Math.max(...vals).toFixed(1)})${avg}`;
  } else {
    spark.setAttribute('hidden', '');
    spark.innerHTML = '';
    wChart = null;
    foot.textContent = !dates.length
      ? 'Log your weight each day to see the trend.'
      : past.length >= 2 ? `Fewer than 2 weigh-ins in the ${range.long.toLowerCase()}. Pick a longer range.` : '';
  }
}
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!$('#view-today').hidden) renderWeight(); }, 150);
});
$$('#wRange .chip').forEach((c) => c.addEventListener('click', () => {
  settings.weightRange = c.dataset.r;
  store.saveSettings(settings);
  renderWeight();
}));
// ----- carried items (phone, wallet…) deducted from the scale reading -----
// Ticks for a day with no weigh-in yet; they reset when you change day.
let pendingCarry = { date: null, ids: new Set() };
function checkedCarry() {
  const w = store.getWeighIns()[viewDate];
  if (w && store.getWeights()[viewDate]) return new Set(w.items.map((i) => i.id));
  if (pendingCarry.date !== viewDate) pendingCarry = { date: viewDate, ids: new Set() };
  return pendingCarry.ids;
}
/** Items to list for this day: saved ones, plus any removed since that this day still counts. */
function carryRows() {
  const saved = store.getCarryItems();
  const w = store.getWeighIns()[viewDate];
  const gone = (w?.items || []).filter((i) => !saved.some((s) => s.id === i.id)).map((i) => ({ ...i, gone: true }));
  return [...saved, ...gone];
}
const carriedKg = (items) => items.reduce((a, i) => a + i.kg, 0);

/**
 * Save the day from a scale reading and the ticked items. scaleKg 0 clears the day.
 * The day keeps the time it already has unless a new one ('HH:MM') is given.
 */
function saveWeighIn(scaleKg, ids, time = store.getWeighIns()[viewDate]?.time) {
  if (!(scaleKg > 0)) {
    store.setWeight(viewDate, 0);
    store.setWeighIn(viewDate, null);
    return true;
  }
  const items = carryRows().filter((i) => ids.has(i.id)).map(({ id, name, kg }) => ({ id, name, kg }));
  const net = scaleKg - carriedKg(items);
  if (net <= 0) {
    toast('Carried items weigh more than the scale reading');
    return false;
  }
  store.setWeighIn(viewDate, { scale: Math.round(scaleKg * 1000) / 1000, items, ...(time ? { time } : {}) });
  store.setWeight(viewDate, net);
  pendingCarry = { date: viewDate, ids: new Set(ids) };
  return true;
}

function renderCarry(kg, scale, unit) {
  const checked = checkedCarry();
  const rows = carryRows();
  const on = rows.filter((i) => checked.has(i.id));
  const off = carriedKg(on);
  $('#wItems').innerHTML = rows.map((i) => `<li>
    <label class="check"><input type="checkbox" data-id="${esc(i.id)}"${checked.has(i.id) ? ' checked' : ''} />
      <span class="w-item-name">${esc(i.name)}</span></label>
    <span class="w-item-kg">${wFmt(i.kg)} ${unit}</span>
    ${i.gone ? '<span class="w-item-x"></span>' : `<button class="w-item-x" type="button" data-del="${esc(i.id)}" aria-label="Remove ${esc(i.name)}">×</button>`}
  </li>`).join('');
  $('#wCarrySum').textContent = off ? `−${wFmt(off)} ${unit}` : rows.length ? `${rows.length} item${rows.length === 1 ? '' : 's'}` : '';
  $('#wCarrySum').classList.toggle('on', off > 0);
  $('#wItemKg').placeholder = unit;
  const net = $('#wNet');
  if (kg && scale && Math.abs(scale - kg) > 0.0005) {
    net.innerHTML = `Body weight <b>${wFmt(kg)} ${unit}</b> · scale ${wFmt(scale)} − ${wFmt(scale - kg)} carried`;
    net.hidden = false;
  } else if (!kg && off) {
    net.textContent = `${wFmt(off)} ${unit} will be taken off the weight you enter.`;
    net.hidden = false;
  } else net.hidden = true;
}

$('#wItems').addEventListener('change', (e) => {
  const id = e.target.dataset?.id;
  if (!id) return;
  const ids = new Set(checkedCarry());
  if (e.target.checked) ids.add(id);
  else ids.delete(id);
  const weights = store.getWeights();
  if (weights[viewDate]) {
    // Already weighed in today: recompute the body weight from the same scale reading.
    const scale = store.getWeighIns()[viewDate]?.scale ?? weights[viewDate];
    if (!saveWeighIn(scale, ids)) e.target.checked = !e.target.checked;
  } else pendingCarry = { date: viewDate, ids };
  renderWeight();
});
$('#wItems').addEventListener('click', (e) => {
  const id = e.target.dataset?.del;
  if (!id) return;
  const item = store.getCarryItems().find((i) => i.id === id);
  if (!item || !confirm(`Remove “${item.name}” from your items? Days already logged keep their weights.`)) return;
  store.saveCarryItems(store.getCarryItems().filter((i) => i.id !== id));
  checkedCarry();
  pendingCarry.ids.delete(id);
  renderWeight();
});
function addCarryItem() {
  const name = $('#wItemName').value.trim();
  const v = num($('#wItemKg').value);
  if (!name) return $('#wItemName').focus();
  if (!(v > 0)) return $('#wItemKg').focus();
  store.saveCarryItems([...store.getCarryItems(), { id: store.uid(), name, kg: Math.round(fromUnit(v) * 1000) / 1000 }]);
  $('#wItemName').value = '';
  $('#wItemKg').value = '';
  $('#wItemKg').blur();
  renderWeight();
  toast(`Added ${name}. Tick it when you have it on the scale.`);
}
$('#wItemAdd').addEventListener('click', addCarryItem);
$('#wItemName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#wItemKg').focus(); } });
$('#wItemKg').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCarryItem(); } });

$('#wInput').addEventListener('change', (e) => {
  const v = num(e.target.value);
  // A reading typed today was taken now. For a past day the time isn't known, so it's left alone.
  const time = viewDate === store.todayKey() ? timeNow() : undefined;
  if (!saveWeighIn(v > 0 ? fromUnit(v) : 0, checkedCarry(), time)) return;
  renderWeight();
  const kg = store.getWeights()[viewDate];
  const carried = store.getWeighIns()[viewDate]?.items.length;
  toast(!kg ? 'Weight cleared'
    : carried ? `Saved ${wFmt(kg)} ${settings.weightUnit === 'lb' ? 'lb' : 'kg'} body weight for ${dateText(viewDate)}`
    : `Weight saved for ${dateText(viewDate)}`);
});
$('#wTime').addEventListener('change', (e) => {
  const kg = store.getWeights()[viewDate];
  if (!kg) return;
  const { time, ...rec } = store.getWeighIns()[viewDate] || { scale: kg, items: [] };
  store.setWeighIn(viewDate, e.target.value ? { ...rec, time: e.target.value } : rec);
  renderWeight();
});
// Phones open their time wheel on tap; desktop browsers only do so from the (invisible) clock icon.
$('#wTime').addEventListener('click', (e) => {
  if (!matchMedia('(hover: hover)').matches) return;
  try { e.target.showPicker(); } catch { /* not supported: type the time */ }
});
$('#wInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$$('#wUnitSeg .seg-btn').forEach((b) => b.addEventListener('click', () => {
  settings.weightUnit = b.dataset.unit;
  store.saveSettings(settings);
  renderWeight();
}));

function renderToday() {
  const planning = isFuture(viewDate);
  $('.card.weight').hidden = planning; // no weigh-ins ahead of time
  renderWeight();
  $('#dateLabel').textContent = dateText(viewDate);

  const entries = store.getLog(viewDate);
  // A future day has nothing eaten, so it always adds up everything and has no switch.
  const all = planning || settings.dayView === 'all';
  const counts = (e) => all || isEaten(e, viewDate, store.todayKey());
  $('#daySeg').hidden = planning;
  $$('#daySeg .seg-btn').forEach((b) => {
    const on = b.dataset.v === (all ? 'all' : 'eaten');
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const t = totals(entries.filter(counts));
  const tg = targetsFor(viewDate);
  const adj = tg.kcal - settings.targets.kcal;
  const custom = Boolean(store.getDayTargets()[viewDate]);
  $('#adjustBtn').textContent = adj ? signed(adj) : custom ? 'Custom' : 'Adjust';
  $('#adjustBtn').classList.toggle('on', adj !== 0 || custom);
  $('#adjustBtn').setAttribute('aria-label', adj ? `Target adjusted by ${signed(adj)} kcal. Change it` : custom ? 'This day has its own macros. Change them' : "Adjust this day's target");

  const left = Math.round(tg.kcal - t.kcal);
  $('#kcalLeft').textContent = Math.abs(left).toLocaleString();
  $('#kcalLeftLabel').textContent = left >= 0 ? 'kcal left' : 'kcal over';
  $('#kcalEaten').textContent = Math.round(t.kcal).toLocaleString();
  $('#kcalTarget').textContent = tg.kcal.toLocaleString();
  const ring = $('#ringFg');
  ring.style.strokeDasharray = RING_C;
  ring.style.strokeDashoffset = RING_C * (1 - Math.min(1, tg.kcal ? t.kcal / tg.kcal : 0));
  ring.classList.toggle('over', left < 0);

  for (const m of ['protein', 'carbs', 'fat']) {
    const el = $(`.macro[data-m="${m}"]`);
    $('.macro-val', el).textContent = `${fmt(t[m])} / ${tg[m]} g`;
    $('.bar-fill', el).style.width = Math.min(100, tg[m] ? (t[m] / tg[m]) * 100 : 0) + '%';
  }

  const isToday = viewDate === store.todayKey();
  $('#meals').innerHTML = MEALS.map((meal) => {
    const list = entries.filter((e) => mealOf(e) === meal);
    const mt = totals(list.filter(counts));
    return `<section class="meal" data-meal="${meal}">
      <div class="meal-head">
        <h2 class="section-title">${meal}${list.length ? ` <small>${Math.round(mt.kcal)} kcal · ${fmt(mt.protein)}P ${fmt(mt.carbs)}C ${fmt(mt.fat)}F</small>` : ''}</h2>
        <div class="meal-actions">
          ${list.length && !isToday ? `<button class="mini" data-act="copyToday">Copy to today</button>` : ''}
          <button class="mini" data-act="add" aria-label="Add to ${meal}">+ Add</button>
        </div>
      </div>
      ${list.length ? `<ul class="list">${list.map(entryLi).join('')}</ul>` : ''}
    </section>`;
  }).join('');
  $('#emptyLog').hidden = entries.length > 0;
  $('#emptyLogText').textContent = planning ? 'Nothing planned yet.' : 'Nothing logged yet.';
  $$('#meals li').forEach((li) => {
    li.addEventListener('click', () => editEntrySheet(li.dataset.id));
    $('.eat', li)?.addEventListener('click', (ev) => {
      ev.stopPropagation(); // the rest of the row opens the entry
      updateEntry(li.dataset.id, { eaten: ev.currentTarget.getAttribute('aria-checked') !== 'true' });
    });
  });
  $$('#meals .meal').forEach((sec) => {
    const meal = sec.dataset.meal;
    $('[data-act="add"]', sec).addEventListener('click', () => {
      currentMeal = meal;
      showView('add');
    });
    $('[data-act="copyToday"]', sec)?.addEventListener('click', () => {
      const list = store.getLog(viewDate).filter((e) => mealOf(e) === meal);
      copyEntries(list, store.todayKey(), meal);
    });
  });
}

$$('#daySeg .seg-btn').forEach((b) => b.addEventListener('click', () => {
  settings.dayView = b.dataset.v;
  store.saveSettings(settings);
  renderToday();
}));

// ---------- targets: calories and macro boxes ---------------------------------
const MACRO_NAMES = { protein: 'Protein', carbs: 'Carbs', fat: 'Fat' };

/**
 * Mounts a calories box and a box of grams per macro into `slot`, with a check that they add up.
 * follow(kcal), if given, fills in the macros when the calories change, until a macro is typed by hand.
 * onChange(ok) runs on every change; ok = all four are filled in and add up.
 */
function targetForm(slot, { label, chips = [], follow = null, onChange }) {
  slot.innerHTML = `
    <label class="field"><span>${esc(label)}</span>
      <input type="number" inputmode="numeric" min="0" data-k="kcal" enterkeyhint="done" /></label>
    ${chips.length ? `<div class="chips">${chips.map((n) => `<button class="chip" type="button" data-n="${n}">${signed(n)}</button>`).join('')}</div>` : ''}
    <div class="macro-boxes">${MACROS.map((m) => `<label class="field" data-m="${m}"><span>${MACRO_NAMES[m]} (g)</span>
      <input type="number" inputmode="numeric" min="0" data-k="${m}" enterkeyhint="done" /><small></small></label>`).join('')}</div>
    <div class="split-bar" aria-hidden="true">${MACROS.map((m) => `<i data-m="${m}"></i>`).join('')}</div>
    <p class="macro-check" role="status"></p>
    <div class="macro-fix" hidden>
      <button class="btn" type="button" data-fix="kcal"></button>
      <button class="btn" type="button" data-fix="macros"></button>
    </div>`;
  const box = (k) => $(`input[data-k="${k}"]`, slot);
  const KEYS = ['kcal', ...MACROS];
  let base = null; // the saved targets being shown
  let typed = false; // a macro was typed by hand
  const value = () => Object.fromEntries(KEYS.map((k) => [k, Math.round(num(box(k).value))]));
  const filled = () => KEYS.every((k) => box(k).value.trim() !== '') && value().kcal > 0;
  const ok = () => filled() && addsUp(value());
  const fill = (t) => { for (const k of KEYS) box(k).value = t[k]; };
  const update = () => {
    const t = value();
    const sum = macroKcal(t);
    const split = splitOf(t);
    for (const m of MACROS) {
      $(`.field[data-m="${m}"] small`, slot).textContent = `${split[m]}%`;
      $(`.split-bar i[data-m="${m}"]`, slot).style.flexGrow = split[m];
    }
    const off = sum - t.kcal;
    const check = $('.macro-check', slot);
    const bad = filled() && !ok();
    check.classList.toggle('bad', bad);
    check.textContent = !filled() ? 'Fill in calories and all three macros.'
      : bad ? `These macros make ${kcalFmt(sum)} kcal, ${kcalFmt(Math.abs(off))} ${off > 0 ? 'over' : 'short of'} ${kcalFmt(t.kcal)}.`
        : `Adds up: these macros make ${kcalFmt(sum)} kcal.`;
    $('.macro-fix', slot).hidden = !bad || !sum;
    $('[data-fix="kcal"]', slot).textContent = `Set calories to ${kcalFmt(sum)}`;
    $('[data-fix="macros"]', slot).textContent = `Fit macros to ${kcalFmt(t.kcal)}`;
    onChange(ok());
  };
  const kcalChanged = () => {
    if (follow && !typed) fill({ ...follow(value().kcal), kcal: box('kcal').value });
    update();
  };
  box('kcal').addEventListener('input', kcalChanged);
  for (const m of MACROS) box(m).addEventListener('input', () => { typed = true; update(); });
  $$('input', slot).forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); }));
  $$('.chip', slot).forEach((c) => c.addEventListener('click', () => {
    box('kcal').value = Math.max(0, value().kcal + Number(c.dataset.n)); // tap again to add more
    kcalChanged();
  }));
  $('[data-fix="kcal"]', slot).addEventListener('click', () => { box('kcal').value = macroKcal(value()); update(); });
  $('[data-fix="macros"]', slot).addEventListener('click', () => { fill(scaleTargets(value(), value().kcal)); update(); });
  return {
    value,
    /** Show saved targets. byHand = the macros were chosen, so changing the calories leaves them alone. */
    set(t, byHand = false) {
      base = t;
      typed = byHand;
      fill(t);
      update();
    },
    changed: () => base !== null && KEYS.some((k) => box(k).value !== String(base[k])),
  };
}

// ---------- target for one day ----------------------------------------------
/** Calories and macro grams for a date: its own if set, otherwise the usual ones plus that day's change. */
function targetsFor(date) {
  return dayTarget(settings.targets, store.getDayAdjust()[date], store.getDayTargets()[date]);
}

function adjustSheet() {
  const date = viewDate;
  const usual = settings.targets;
  const custom = Boolean(store.getDayTargets()[date]);
  const usualAt = (kcal) => dayTarget(usual, kcal - usual.kcal);
  const root = openSheet(`
    <h3>Adjust target</h3>
    <p class="sub">${esc(dateText(date))} only. Your usual target is ${kcalFmt(usual.kcal)} kcal.</p>
    <div id="dtForm"></div>
    <p class="hint">Changing the calories scales the macros to match, until you type your own.</p>
    <button class="btn primary" id="dtSave">Save</button>
    ${custom || store.getDayAdjust()[date] ? '<button class="btn ghost wide" id="dtReset">Back to usual target</button>' : ''}`);
  const form = targetForm($('#dtForm', root), {
    label: 'Calories for this day',
    chips: [-300, -200, -100, 100, 200, 300, 500],
    follow: usualAt,
    onChange: (ok) => { $('#dtSave', root).disabled = !ok; },
  });
  form.set(targetsFor(date), custom);
  const save = (t) => {
    const scaled = usualAt(t.kcal);
    // Only macros that differ from the usual mix are kept for the day; a plain ±kcal still follows the usual target.
    store.setDayTarget(date, MACROS.every((m) => t[m] === scaled[m]) ? { change: t.kcal - usual.kcal } : { exact: t });
    closeSheet();
    renderToday();
    toast(`${dateText(date)}: target is ${kcalFmt(t.kcal)} kcal`);
  };
  $('#dtSave', root).addEventListener('click', () => save(form.value()));
  $('#dtReset', root)?.addEventListener('click', () => {
    store.setDayTarget(date);
    closeSheet();
    renderToday();
    toast(`${dateText(date)}: back to ${kcalFmt(usual.kcal)} kcal`);
  });
}
$('#adjustBtn').addEventListener('click', adjustSheet);

// ---------- logging ---------------------------------------------------------
function addEntry(entry, { date = viewDate, quiet = false } = {}) {
  const entries = store.getLog(date);
  const meal = entry.meal || currentMeal;
  const today = store.todayKey();
  entries.push({ ...entry, id: store.uid(), time: Date.now(), meal, eaten: startsEaten(date, today) });
  store.saveLog(date, entries);
  renderToday();
  if (!quiet) toast(`${date > today ? 'Planned' : date === today ? 'Added' : 'Logged'} ${entry.name} · ${Math.round(entry.kcal)} kcal → ${meal}`);
}

function updateEntry(id, patch) {
  const entries = store.getLog(viewDate).map((e) => (e.id === id ? { ...e, ...patch } : e));
  store.saveLog(viewDate, entries);
  renderToday();
}

function deleteEntry(id) {
  store.saveLog(viewDate, store.getLog(viewDate).filter((e) => e.id !== id));
  renderToday();
  toast('Entry removed');
}

/** Copies are independent entries: change their amounts without touching the original day. */
function copyEntries(list, toDate, meal) {
  if (!list.length) return;
  const entries = store.getLog(toDate);
  const eaten = startsEaten(toDate, store.todayKey()); // the original's tick isn't copied
  for (const e of list) entries.push({ ...e, id: store.uid(), time: Date.now(), meal: meal || mealOf(e), eaten });
  store.saveLog(toDate, entries);
  renderToday();
  const where = toDate === viewDate ? '' : ` to ${dateText(toDate).toLowerCase()}`;
  toast(list.length === 1 ? `Copied ${list[0].name}${where}` : `Copied ${list.length} items${where}`);
}

// ---------- add view --------------------------------------------------------
let addQuery = '';

function foodSubline(f) {
  const p = f.per100;
  const per = f.basis === 'unit' ? `per ${f.unitName || 'serving'}` : `per 100 ${f.basis === '100ml' ? 'ml' : 'g'}`;
  const last = f.lastAmount && f.lastDate ? ` · last: ${amountText({ ...f.lastAmount, unit: f.basis === 'unit' ? 'unit' : f.basis === '100ml' ? 'ml' : 'g', unitName: f.unitName })}` : '';
  return `${per} · ${Math.round(p.kcal)} kcal · ${f.kcalOnly ? 'calories only' : `${fmt(p.protein)}P ${fmt(p.carbs)}C ${fmt(p.fat)}F`}${last}`;
}

// ---------- quick calories (no macros) ---------------------------------------
// Rough per-drink values; tap a chip to fill it in, tap again to count another.
const QUICK_PRESETS = [
  { name: 'Beer (330 ml)', kcal: 145, unit: 'drink' },
  { name: 'Pint of beer (500 ml)', kcal: 215, unit: 'drink' },
  { name: 'Glass of wine (150 ml)', kcal: 125, unit: 'glass' },
  { name: 'Shot (40 ml)', kcal: 95, unit: 'shot' },
  { name: 'Cocktail', kcal: 200, unit: 'drink' },
  { name: 'Hard seltzer (330 ml)', kcal: 100, unit: 'can' },
];

function quickSheet() {
  // Your own calories-only items, newest first, ahead of the presets.
  const mine = historyFoods(400).filter((f) => f.kcalOnly && f.name !== 'Quick calories').slice(0, 8)
    .map((f) => ({ name: f.name, kcal: Math.round(f.per100.kcal), unit: f.unitName || 'serving' }));
  const chips = [...mine, ...QUICK_PRESETS.filter((p) => !mine.some((m) => m.name.toLowerCase() === p.name.toLowerCase()))];
  const root = openSheet(`
    <h3>Quick calories</h3>
    <p class="sub">Just the calories, no macros. Handy for drinks or when you don't feel like fully tracking. Logs to ${esc(currentMeal)}.</p>
    <div class="chips" id="qChips">${chips.map((c, i) => `<button class="chip" type="button" data-i="${i}">${esc(c.name)} <small>${c.kcal}</small></button>`).join('')}</div>
    <div class="field-row">
      <label class="field"><span>Calories each</span><input type="number" inputmode="numeric" id="qKcal" min="0" placeholder="0" /></label>
      <div class="field"><span>How many</span>
        <div class="stepper">
          <button type="button" id="qMinus" aria-label="One fewer">−</button>
          <input type="number" inputmode="decimal" id="qCount" min="0" value="1" aria-label="How many" />
          <button type="button" id="qPlus" aria-label="One more">+</button>
        </div>
      </div>
    </div>
    <label class="field"><span>Name <small>(optional)</small></span><input id="qName" placeholder="e.g. Beer, Snack at the party" autocomplete="off" /></label>
    <p class="q-total" id="qTotal"></p>
    <button class="btn primary" id="qOk">Log it</button>`);
  let unit = 'serving';
  let picked = null;
  const kcalEl = $('#qKcal', root);
  const countEl = $('#qCount', root);
  const nameEl = $('#qName', root);
  const update = () => {
    const kcal = num(kcalEl.value);
    const n = num(countEl.value);
    const total = Math.round(kcal * n);
    $('#qTotal', root).innerHTML = total ? `Adds <b>${total.toLocaleString()} kcal</b>${n !== 1 ? ` (${fmt(n)} × ${Math.round(kcal)})` : ''}` : '';
    $('#qOk', root).disabled = !(total > 0);
    $$('#qChips .chip', root).forEach((c) => c.classList.toggle('on', Number(c.dataset.i) === picked));
  };
  $('#qChips', root).addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const i = Number(chip.dataset.i);
    const c = chips[i];
    if (picked === i) countEl.value = String(num(countEl.value) + 1); // tap again = one more
    else {
      picked = i;
      kcalEl.value = c.kcal;
      nameEl.value = c.name;
      countEl.value = '1';
      unit = c.unit;
    }
    update();
  });
  const step = (d) => { countEl.value = String(Math.max(1, num(countEl.value) + d)); update(); };
  $('#qMinus', root).addEventListener('click', () => step(-1));
  $('#qPlus', root).addEventListener('click', () => step(1));
  // Typing your own number or name means it's no longer the preset.
  kcalEl.addEventListener('input', () => { picked = null; unit = 'serving'; update(); });
  nameEl.addEventListener('input', () => { picked = null; update(); });
  countEl.addEventListener('input', update);
  $('#qOk', root).addEventListener('click', () => {
    const kcal = num(kcalEl.value);
    const n = num(countEl.value);
    if (!(kcal * n > 0)) return;
    const food = {
      name: nameEl.value.trim() || 'Quick calories',
      basis: 'unit',
      unitName: unit,
      kcalOnly: true,
      per100: { kcal: Math.round(kcal), protein: 0, carbs: 0, fat: 0 },
    };
    addEntry(makeEntry(food, { grams: n }));
    closeSheet();
    renderAdd();
  });
  update();
  setTimeout(() => kcalEl.focus(), 250);
}
$('#quickBtn').addEventListener('click', quickSheet);

/** Render a tappable food list; tapping opens the amount sheet. */
function fillFoodList(ul, foods) {
  ul.innerHTML = foods
    .map((f, i) => `<li data-i="${i}"><div class="li-main"><div class="li-name">${esc(f.name)}</div>
      <div class="li-sub">${esc(foodSubline(f))}</div></div></li>`)
    .join('');
  $$('li', ul).forEach((li) => li.addEventListener('click', () => openFood(foods[Number(li.dataset.i)])));
}

function openFood(f) {
  if (f.kind === 'mine') return myFoodSheet(f.id);
  foodSheet(f);
}

function renderAdd() {
  const addingTo = $('#addingTo');
  addingTo.hidden = viewDate === store.todayKey();
  addingTo.textContent = `${isFuture(viewDate) ? 'Planning' : 'Adding to'} ${dateText(viewDate)}`;
  $$('#mealSeg .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.meal === currentMeal);
    b.setAttribute('aria-checked', b.dataset.meal === currentMeal);
  });

  const mode = effectiveScanMode();
  $('#scanModeHint').textContent =
    mode === 'claude' ? 'Photo of the ערכים תזונתיים table · read by Claude' : 'Photo of the ערכים תזונתיים table · offline OCR';

  $('#foodSearch').value = addQuery;
  renderSearch();

  const recent = historyFoods(20);
  fillFoodList($('#recentList'), recent);
  $('#recentFold').hidden = !recent.length;
  $('#recentCount').textContent = recent.length ? `(${recent.length})` : '';
  const mine = myFoods();
  fillFoodList($('#myFoodList'), mine);
  $('#emptyFoods').hidden = mine.length > 0;
  $('#mineCount').textContent = mine.length ? `(${mine.length})` : '';
  const basics = builtinFoods();
  fillFoodList($('#builtinList'), basics);
  $('#basicsCount').textContent = `(${basics.length})`;
  renderBeef();
}

// Collapsible sections on Add; which ones are folded is remembered on this device.
{
  let folded = {};
  try {
    folded = JSON.parse(localStorage.getItem('caltrack.ui.folded') || '{}');
  } catch { /* storage unavailable */ }
  $$('details.fold').forEach((d) => {
    if (folded[d.dataset.fold]) d.open = false;
    d.addEventListener('toggle', () => {
      folded[d.dataset.fold] = !d.open;
      try {
        localStorage.setItem('caltrack.ui.folded', JSON.stringify(folded));
      } catch { /* ignore */ }
    });
  });
}

$$('#mealSeg .seg-btn').forEach((b) =>
  b.addEventListener('click', () => {
    currentMeal = b.dataset.meal;
    renderAdd();
  }),
);

let searchTimer;
$('#foodSearch').addEventListener('input', (e) => {
  addQuery = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderSearch, 120);
});
$('#foodSearch').addEventListener('focus', () => loadUsda().catch(() => {}));
$('#searchClear').addEventListener('click', () => {
  addQuery = '';
  $('#foodSearch').value = '';
  renderSearch();
});

function renderSearch() {
  const q = addQuery.trim();
  $('#addBrowse').hidden = Boolean(q);
  $('#addResults').hidden = !q;
  $('#searchClear').hidden = !q;
  if (!q) return;
  const local = searchLocal(q, 20);
  fillFoodList($('#localResults'), local);
  $('#localTitle').hidden = !local.length;
  const usdaUl = $('#usdaResults');
  const status = $('#usdaStatus');
  const show = () => {
    const hits = searchUsda(q, 40);
    fillFoodList(usdaUl, hits);
    status.textContent = hits.length ? '' : local.length ? '' : `No matches for “${q}”. Try fewer or simpler words (e.g. “cottage cheese”, “rice cooked”).`;
    status.hidden = !status.textContent;
  };
  loadUsda()
    .then(() => addQuery.trim() === q && show())
    .catch((err) => {
      status.textContent = err.message;
      status.hidden = false;
    });
  if (!$('#usdaResults').children.length) {
    status.textContent = 'Loading USDA foods…';
    status.hidden = false;
  }
}

// ground beef card
const beefFat = $('#beefFat');
const beefRange = $('#beefFatRange');
const beefGrams = $('#beefGrams');
// mountTare is a function declaration (hoisted); its store calls only run at use time.
const beefTare = mountTare($('#beefTare'), () => renderBeef());
beefFat.value = beefRange.value = settings.lastBeefFat;

function beefFatValue() {
  return Math.min(BEEF_MAX_FAT, Math.max(BEEF_MIN_FAT, num(beefFat.value) || settings.lastBeefFat));
}

function renderBeef() {
  const fat = beefFatValue();
  const per100 = groundBeefPer100(fat, beefState === 'cooked');
  $('#beefPer100').textContent = `${100 - fat}/${fat} ${beefState} · per 100 g: ${per100.kcal} kcal · ${per100.protein} g protein · ${per100.fat} g fat`;
  const g = beefTare.net(num(beefGrams.value));
  $('#beefPreview').innerHTML = previewHtml(scaleBy(per100, g));
  $('#beefLog').disabled = g <= 0;
  $('#beefHint').textContent =
    beefState === 'cooked'
      ? 'Cooked values are approximate (fat drains during cooking). Weighing raw is more accurate.'
      : 'Weigh the beef before cooking. This is the most accurate option.';
}

beefFat.addEventListener('input', () => {
  beefRange.value = beefFatValue();
  renderBeef();
});
beefFat.addEventListener('change', () => {
  beefFat.value = beefFatValue();
  renderBeef();
});
beefRange.addEventListener('input', () => {
  beefFat.value = beefRange.value;
  renderBeef();
});
beefGrams.addEventListener('input', renderBeef);
$$('.beef .seg-btn').forEach((b) =>
  b.addEventListener('click', () => {
    beefState = b.dataset.state;
    $$('.beef .seg-btn').forEach((x) => {
      x.classList.toggle('active', x === b);
      x.setAttribute('aria-checked', x === b);
    });
    renderBeef();
  }),
);
$('#beefLog').addEventListener('click', () => {
  const fat = beefFatValue();
  const g = beefTare.net(num(beefGrams.value));
  if (!g) return;
  const food = { name: `Ground beef ${100 - fat}/${fat} (${beefState})`, basis: '100g', per100: groundBeefPer100(fat, beefState === 'cooked') };
  addEntry(makeEntry(food, { grams: g }));
  settings.lastBeefFat = fat;
  store.saveSettings(settings);
  beefGrams.value = '';
  beefTare.reset();
  renderBeef();
  renderAdd();
});

function previewHtml(v) {
  return `<div><b>${Math.round(v.kcal)}</b><span>kcal</span></div>
    <div><b>${fmt(v.protein)}</b><span>protein</span></div>
    <div><b>${fmt(v.carbs)}</b><span>carbs</span></div>
    <div><b>${fmt(v.fat)}</b><span>fat</span></div>`;
}

// ---------- sheets ----------------------------------------------------------
function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheetBackdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#sheet').scrollTop = 0;
  return $('#sheetBody');
}
function closeSheet() {
  $('#sheet').hidden = true;
  $('#sheetBackdrop').hidden = true;
  document.body.style.overflow = '';
  $('#sheetBody').innerHTML = '';
}
// Dismissing a sheet during a scan cancels the scan too.
const dismissSheet = () => (scan ? endScan() : closeSheet());
$('#sheetBackdrop').addEventListener('click', () => dismissSheet());
$('#sheetClose').addEventListener('click', () => dismissSheet());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) dismissSheet();
});

// ----- containers (bowl, plate…) taken off a gram reading, like Carrying on the weight card -----
/**
 * Mounts a fold-out "Container" list into `slot`. Ticks start empty each time.
 * net(v) returns grams of food (v minus ticked containers) and updates the note;
 * show(false) hides it (e.g. when measuring in ml or portions) and stops deducting.
 */
function mountTare(slot, onChange) {
  const ticked = new Set();
  let active = true;
  let lastTyped = 0;
  slot.classList.add('w-carry', 'tare');
  const sum = () => (active ? store.getContainers().filter((c) => ticked.has(c.id)).reduce((a, c) => a + c.g, 0) : 0);
  const render = () => {
    const list = store.getContainers();
    for (const id of [...ticked]) if (!list.some((c) => c.id === id)) ticked.delete(id);
    const off = sum();
    slot.innerHTML = `<summary><span>Container</span> <small class="${off ? 'on' : ''}">${off ? `−${fmt(off)} g` : list.length ? `${list.length} saved` : ''}</small><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>
      <p class="hint">Weighing the food in a bowl or on a plate? Tick it and its weight is taken off the grams you type.</p>
      <ul class="w-items">${list.map((c) => `<li>
        <label class="check"><input type="checkbox" data-id="${esc(c.id)}"${ticked.has(c.id) ? ' checked' : ''} /> <span class="w-item-name">${esc(c.name)}</span></label>
        <span class="w-item-kg">${fmt(c.g)} g</span>
        <button class="w-item-x" type="button" data-del="${esc(c.id)}" aria-label="Remove ${esc(c.name)}">×</button></li>`).join('')}</ul>
      <div class="w-add">
        <input class="t-name" placeholder="Container, e.g. Blue bowl" autocomplete="off" enterkeyhint="next" />
        <input class="t-g" type="number" inputmode="decimal" min="0" placeholder="g" enterkeyhint="done" />
        <button class="btn t-add" type="button">Add</button>
      </div>
      <p class="tare-net" hidden></p>`;
    note();
  };
  const note = () => {
    const el = $('.tare-net', slot);
    const off = sum();
    if (!el) return;
    el.hidden = !(off && lastTyped);
    if (off && lastTyped) {
      const food = lastTyped - off;
      el.innerHTML = food > 0
        ? `Food <b>${fmt(food)} g</b> · scale ${fmt(lastTyped)} − ${fmt(off)} container`
        : `The container weighs more than ${fmt(lastTyped)} g. Type the full scale reading, container included.`;
      el.classList.toggle('warn', food <= 0);
    }
  };
  const add = () => {
    const name = $('.t-name', slot).value.trim();
    const g = num($('.t-g', slot).value);
    if (!name) return $('.t-name', slot).focus();
    if (!(g > 0)) return $('.t-g', slot).focus();
    const c = { id: store.uid(), name, g: round1(g) };
    store.saveContainers([...store.getContainers(), c]);
    ticked.add(c.id); // you're adding it because it's on the scale now
    render();
    slot.open = true;
    onChange();
    toast(`Saved ${name}`);
  };
  slot.addEventListener('change', (e) => {
    const id = e.target.dataset?.id;
    if (!id) return;
    if (e.target.checked) ticked.add(id);
    else ticked.delete(id);
    render();
    slot.open = true;
    onChange();
  });
  slot.addEventListener('click', (e) => {
    if (e.target.closest('.t-add')) return add();
    const id = e.target.dataset?.del;
    if (!id) return;
    const c = store.getContainers().find((x) => x.id === id);
    if (!c || !confirm(`Remove “${c.name}” from your containers?`)) return;
    store.saveContainers(store.getContainers().filter((x) => x.id !== id));
    ticked.delete(id);
    render();
    slot.open = true;
    onChange();
  });
  slot.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.classList.contains('t-name')) { e.preventDefault(); $('.t-g', slot).focus(); }
    if (e.target.classList.contains('t-g')) { e.preventDefault(); add(); }
  });
  // Typing in the add-container boxes shouldn't count as editing the amount.
  slot.addEventListener('input', (e) => e.stopPropagation());
  // Containers may have been added or removed in another sheet: refresh when opened.
  slot.addEventListener('toggle', () => {
    const typing = document.activeElement?.matches?.('.t-name, .t-g') && slot.contains(document.activeElement);
    if (slot.open && !typing) render();
  });
  render();
  return {
    net(v) {
      lastTyped = v;
      note();
      return Math.max(0, round1(v - sum()));
    },
    show(on) {
      active = on;
      slot.hidden = !on;
    },
    reset() {
      ticked.clear();
      lastTyped = 0;
      render();
    },
  };
}
const tareSlot = () => '<details class="tare-slot"></details>';

const GRAM_CHIPS = [50, 100, 150, 200, 250];
const COUNT_CHIPS = [0.5, 1, 2, 3];

/**
 * Amount sheet for any food: grams/ml, or a portion ("1 medium apple"), or units for per-unit foods.
 * initial = { grams, portion?, qty? } (e.g. when editing an entry or re-logging from history).
 */
function foodSheet(food, { initial = food.lastAmount, confirmText = 'Log it', onConfirm, extraButtons = '', mealPicker = false, meal } = {}) {
  const base = food.basis === 'unit' ? 'unit' : food.basis === '100ml' ? 'ml' : 'g';
  const modes = base === 'unit'
    ? [{ id: 'unit', label: food.unitName || 'serving', grams: null }]
    : [{ id: 'base', label: base, grams: null }, ...(food.portions || []).map(([label, g], i) => ({ id: 'p' + i, label: `${portionName(label)} (${fmt(g)} ${base})`, raw: label, grams: g }))];
  let modeId = modes[0].id;
  let amt = '';
  if (initial) {
    const pi = initial.portion ? modes.findIndex((m) => m.raw === initial.portion.label) : -1;
    if (pi > 0) {
      modeId = modes[pi].id;
      amt = initial.qty ?? '';
    } else amt = initial.grams ?? '';
  }
  const root = openSheet(`
    <h3>${esc(food.name)}</h3>
    <p class="sub">${esc(foodSubline({ ...food, lastAmount: null }))}${food.source ? `<br>${esc(food.source)}` : ''}</p>
    <div class="amount-row">
      <label class="field"><span>Amount</span>
        <input type="number" id="amtVal" inputmode="decimal" min="0" value="${esc(amt)}" placeholder="0" /></label>
      ${modes.length > 1
        ? `<label class="field"><span>Measured in</span><select id="amtMode">${modes.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('')}</select></label>`
        : `<div class="field unit-tag"><span>&nbsp;</span><b>${esc(modes[0].label)}</b></div>`}
    </div>
    <div class="chips" id="amtChips"></div>
    ${tareSlot()}
    ${mealPicker ? `<label class="field"><span>Meal</span><select id="amtMeal">${MEALS.map((m) => `<option${m === meal ? ' selected' : ''}>${m}</option>`).join('')}</select></label>` : ''}
    <div class="preview" id="amtPreview"></div>
    <button class="btn primary" id="amtOk">${esc(confirmText)}</button>
    ${extraButtons}`);
  const input = $('#amtVal', root);
  const modeSel = $('#amtMode', root);
  if (modeSel) modeSel.value = modeId;
  const current = () => modes.find((m) => m.id === (modeSel ? modeSel.value : modeId));
  // Containers only make sense when typing a weight in grams.
  const tare = mountTare($('.tare-slot', root), () => update());
  const amount = () => {
    const m = current();
    const v = num(input.value);
    tare.show(m.id === 'base' && base === 'g');
    if (m.grams) return { grams: round1(v * m.grams), portion: { label: m.raw, grams: m.grams }, qty: v };
    return { grams: m.id === 'base' && base === 'g' ? tare.net(v) : v };
  };
  const chips = () => {
    const m = current();
    const list = m.id === 'base' ? GRAM_CHIPS : COUNT_CHIPS;
    $('#amtChips', root).innerHTML = list.map((g) => `<button class="chip" type="button" data-g="${g}">${m.id === 'base' ? `${g} ${base}` : g}</button>`).join('');
    $$('#amtChips .chip', root).forEach((c) =>
      c.addEventListener('click', () => {
        input.value = c.dataset.g;
        update();
      }),
    );
  };
  const update = () => {
    const a = amount();
    $('#amtPreview', root).innerHTML = previewHtml(scaleBy(food.per100, a.grams, base === 'unit' ? 'unit' : base));
    $('#amtOk', root).disabled = a.grams <= 0;
  };
  input.addEventListener('input', update);
  modeSel?.addEventListener('change', () => {
    if (current().grams && !num(input.value)) input.value = 1;
    chips();
    update();
  });
  $('#amtOk', root).addEventListener('click', () => {
    const a = amount();
    if (!(a.grams > 0)) return;
    const chosenMeal = $('#amtMeal', root)?.value;
    if (onConfirm) onConfirm(a, chosenMeal);
    else {
      addEntry(makeEntry(food, a));
      addQuery = '';
      renderAdd();
    }
    closeSheet();
  });
  chips();
  update();
  setTimeout(() => input.focus(), 250);
  return root;
}

function myFoodSheet(id) {
  const f = myFoods().find((x) => x.id === id);
  if (!f) return;
  const last = historyFoods().find((h) => h.name.toLowerCase() === f.name.toLowerCase());
  const root = foodSheet(f, {
    initial: last?.lastAmount,
    extraButtons: `<div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="foodEdit">Edit food</button>
      <button class="btn danger" id="foodDel">Delete food</button></div>`,
  });
  $('#foodEdit', root).addEventListener('click', () => foodEditor({ food: f }));
  $('#foodDel', root).addEventListener('click', () => {
    store.saveFoods(store.getFoods().filter((x) => x.id !== id));
    closeSheet();
    renderAdd();
    toast('Food deleted');
  });
}

function editEntrySheet(id) {
  const e = store.getLog(viewDate).find((x) => x.id === id);
  if (!e) return;
  const food = fromEntry(e, viewDate);
  const isToday = viewDate === store.todayKey();
  const root = foodSheet(food, {
    initial: food.lastAmount,
    confirmText: 'Save',
    mealPicker: true,
    meal: mealOf(e),
    onConfirm: (a, meal) => {
      const unit = food.basis === 'unit' ? 'unit' : food.basis === '100ml' ? 'ml' : 'g';
      updateEntry(id, {
        meal,
        grams: a.grams,
        portion: a.portion || null,
        qty: a.qty || null,
        ...(e.per100 && e.grams ? {} : { per100: food.per100, unit: 'unit', unitName: food.unitName, basis: 'unit' }),
        ...scaleBy(food.per100, a.grams, unit),
      });
    },
    extraButtons: `
      <div class="btn-row" style="margin-top:10px">
        <button class="btn ghost" id="entryValues">Edit values</button>
        ${isToday ? '' : '<button class="btn ghost" id="entryCopy">Copy to today</button>'}
      </div>
      <button class="btn danger wide" id="entryDel" style="margin-top:0">Delete entry</button>`,
  });
  $('#entryValues', root).addEventListener('click', () => foodEditor({ food, entryId: id }));
  $('#entryCopy', root)?.addEventListener('click', () => {
    copyEntries([e], store.todayKey(), mealOf(e));
    closeSheet();
  });
  $('#entryDel', root).addEventListener('click', () => {
    deleteEntry(id);
    closeSheet();
  });
}

/**
 * Create or edit a food by hand.
 *  - new (no args): enter values per 100 g / 100 ml / 1 unit, log it, optionally save it to My Foods
 *  - { food }: edit a saved food
 *  - { food, entryId }: fix the values of a logged entry (amount stays the same)
 */
function foodEditor({ food = null, entryId = null } = {}) {
  const editingFood = Boolean(food && !entryId);
  const editingEntry = Boolean(entryId);
  const f = food || { name: '', basis: '100g', per100: { kcal: '', protein: '', carbs: '', fat: '' } };
  const unitPortion = f.portions?.find(([l]) => /^1 /.test(l));
  const unitName = f.basis === 'unit' ? f.unitName || '' : unitPortion ? portionName(unitPortion[0]) : '';
  const unitWeight = unitPortion ? unitPortion[1] : '';
  const v = (x) => (x === '' || x == null ? '' : round1(Number(x)));
  const root = openSheet(`
    <h3>${editingFood ? 'Edit food' : editingEntry ? 'Edit values' : 'Manual entry'}</h3>
    <p class="sub">${editingEntry ? 'Fix the values; the amount you ate stays the same.' : 'Enter the values from the package, a website, or your own estimate.'}</p>
    <label class="field"><span>Name</span><input id="mName" value="${esc(f.name)}" placeholder="e.g. Banana, Protein bar, Shakshuka" /></label>
    <label class="field"><span>Values are for</span>
      <select id="mBasis">
        <option value="100g">100 g</option>
        <option value="100ml">100 ml</option>
        <option value="unit">1 whole unit (1 apple, 1 bar, 1 serving…)</option>
      </select></label>
    <div class="field-row">
      <label class="field"><span>Unit name <small id="mUnitOpt">(optional)</small></span><input id="mUnit" value="${esc(unitName)}" placeholder="e.g. banana, slice" /></label>
      <label class="field" id="mWeightF"><span>1 unit weighs (g)</span><input type="number" inputmode="decimal" id="mWeight" value="${esc(unitWeight)}" placeholder="optional" /></label>
    </div>
    <div class="field-grid">
      <label class="field">${heLbl('Calories', 'kcal', 'mKcalL')}<input type="number" inputmode="decimal" id="mKcal" value="${v(f.per100.kcal)}" /></label>
      <label class="field">${heLbl('Protein g', 'protein')}<input type="number" inputmode="decimal" id="mP" value="${v(f.per100.protein)}" /></label>
      <label class="field">${heLbl('Carbs g', 'carbs')}<input type="number" inputmode="decimal" id="mC" value="${v(f.per100.carbs)}" /></label>
      <label class="field">${heLbl('Fat g', 'fat')}<input type="number" inputmode="decimal" id="mF" value="${v(f.per100.fat)}" /></label>
    </div>
    <p class="warn" id="mWarn" hidden></p>
    ${editingFood || editingEntry ? '' : `
    <div class="amount-row">
      <label class="field"><span>Amount eaten</span><input type="number" inputmode="decimal" id="mAmt" placeholder="0" /></label>
      <label class="field"><span>Measured in</span><select id="mAmtMode"></select></label>
    </div>
    ${tareSlot()}
    <div class="preview" id="mPreview"></div>
    <label class="check"><input type="checkbox" id="mSave" /> Save to My Foods for next time</label>`}
    <button class="btn primary" id="mOk">${editingFood || editingEntry ? 'Save' : 'Log it'}</button>
    ${editingFood || editingEntry ? '' : '<button class="btn ghost wide" id="mSaveOnly" style="margin-top:10px">Save to My Foods without logging</button>'}
    <button class="btn ghost wide" id="mCancel" style="margin-top:10px">Cancel</button>`);
  $('#mCancel', root).addEventListener('click', closeSheet);
  const basisSel = $('#mBasis', root);
  basisSel.value = f.basis || '100g';

  const read = () => {
    const basis = basisSel.value;
    const unit = $('#mUnit', root).value.trim();
    const weight = num($('#mWeight', root).value);
    const per100 = {
      kcal: Math.round(num($('#mKcal', root).value)),
      protein: round1(num($('#mP', root).value)),
      carbs: round1(num($('#mC', root).value)),
      fat: round1(num($('#mF', root).value)),
    };
    const out = { name: $('#mName', root).value.trim() || 'Quick add', basis, per100 };
    if (basis === 'unit') {
      out.unitName = unit || 'serving';
      out.portions = null;
    } else {
      out.unitName = null;
      // Keep other saved portions; replace the "1 <unit>" one.
      const others = (f.portions || []).filter(([l]) => l !== unitPortion?.[0]);
      out.portions = unit && weight ? [[`1 ${unit}`, weight], ...others] : others.length ? others : null;
    }
    return out;
  };
  const sync = () => {
    const basis = basisSel.value;
    const isUnit = basis === 'unit';
    $('#mWeightF', root).hidden = isUnit;
    $('#mUnitOpt', root).textContent = isUnit ? '' : '(optional)';
    $('#mKcalL', root).textContent = isUnit ? 'kcal / unit' : 'Calories';
    const food = read();
    const w = energyCheck(food.per100);
    $('#mWarn', root).hidden = !w;
    $('#mWarn', root).textContent = w;
    const modeSel = $('#mAmtMode', root);
    if (!modeSel) return;
    const opts = isUnit
      ? [['unit', food.unitName]]
      : [['base', basis === '100ml' ? 'ml' : 'g'], ...(food.portions || []).map(([l, g], i) => ['p' + i, `${portionName(l)} (${fmt(g)} g)`])];
    const prev = modeSel.value;
    modeSel.innerHTML = opts.map(([id, l]) => `<option value="${id}">${esc(l)}</option>`).join('');
    if (opts.some(([id]) => id === prev)) modeSel.value = prev;
    const a = amount(food);
    $('#mPreview', root).innerHTML = previewHtml(scaleBy(food.per100, a.grams, isUnit ? 'unit' : 'g'));
    $('#mOk', root).disabled = !(a.grams > 0);
  };
  const tareEl = $('.tare-slot', root);
  const tare = tareEl ? mountTare(tareEl, () => sync()) : null;
  const amount = (food) => {
    const v = num($('#mAmt', root).value);
    const m = $('#mAmtMode', root).value;
    const grams = m === 'base' && food.basis === '100g';
    tare?.show(grams);
    if (m && m.startsWith('p')) {
      const [label, g] = food.portions[Number(m.slice(1))];
      return { grams: round1(v * g), portion: { label, grams: g }, qty: v };
    }
    return { grams: grams && tare ? tare.net(v) : v };
  };
  $$('input, select', root).forEach((el) => { if (!el.closest('.tare-slot')) el.addEventListener('input', sync); });
  sync();

  const saveFood = (food) => {
    const foods = store.getFoods();
    const match = editingFood ? foods.find((x) => x.id === f.id) : foods.find((x) => x.name.toLowerCase() === food.name.toLowerCase());
    if (match) Object.assign(match, food);
    else foods.unshift({ id: store.uid(), ...food });
    store.saveFoods(foods);
  };

  $('#mOk', root).addEventListener('click', () => {
    const food = read();
    if (editingFood) {
      saveFood(food);
      toast('Food updated');
    } else if (editingEntry) {
      const e = store.getLog(viewDate).find((x) => x.id === entryId);
      if (e) {
        // Keep the amount: same grams, or same count of units/portions.
        const unit = food.basis === 'unit' ? 'unit' : food.basis === '100ml' ? 'ml' : 'g';
        const sameKind = (e.unit || 'g') === unit || (!e.per100 && unit === 'unit');
        const grams = sameKind ? e.grams || 1 : unit === 'unit' ? 1 : 100;
        // A calories-only entry stays that way unless macros were filled in.
        const kcalOnly = Boolean(e.kcalOnly) && !(food.per100.protein || food.per100.carbs || food.per100.fat);
        updateEntry(entryId, { ...makeEntry(food, { grams, portion: sameKind ? e.portion : null, qty: sameKind ? e.qty : null }), meal: e.meal, kcalOnly });
      }
      toast('Entry updated');
    } else {
      const a = amount(food);
      if (!(a.grams > 0)) return;
      if ($('#mSave', root).checked) saveFood(food);
      addEntry(makeEntry(food, a));
    }
    closeSheet();
    renderAdd();
  });
  $('#mSaveOnly', root)?.addEventListener('click', () => {
    saveFood(read());
    closeSheet();
    renderAdd();
    toast('Saved to My Foods');
  });
  if (!editingFood && !editingEntry) setTimeout(() => $('#mName', root).focus(), 250);
  return root;
}
$('#manualBtn').addEventListener('click', () => foodEditor());
$('#manualBtn2').addEventListener('click', () => {
  const r = foodEditor();
  $('#mName', r).value = addQuery.trim();
});

/** Copy single items or whole meals from another day into the day being viewed. */
function copySheet(fromDate = dayBefore(viewDate)) {
  // Days up to the one being viewed (or today), so meals planned further ahead don't push out recent days.
  const latest = isFuture(viewDate) ? viewDate : store.todayKey();
  const recentDays = store.logDates().filter((d) => d !== viewDate && d <= latest && store.getLog(d).length).slice(0, 7);
  const root = openSheet(`
    <h3>Copy from another day</h3>
    <p class="sub">Into ${esc(dateText(viewDate))}. Copies are separate entries — change their amounts afterwards without touching the original day.</p>
    ${recentDays.length ? `<div class="chips">${recentDays.map((d) => `<button class="chip${d === fromDate ? ' on' : ''}" type="button" data-d="${d}">${esc(dateText(d))}</button>`).join('')}</div>` : ''}
    <div class="field-row">
      <label class="field"><span>From day</span><input type="date" id="cpDate" value="${fromDate}" /></label>
      <label class="field"><span>Put into</span><select id="cpMeal"><option value="">Same meal</option>${MEALS.map((m) => `<option>${m}</option>`).join('')}</select></label>
    </div>
    <div id="cpList"></div>
    <button class="btn ghost wide" id="cpDone">Done</button>`);
  const list = $('#cpList', root);
  const render = () => {
    const date = $('#cpDate', root).value;
    $$('.chips .chip', root).forEach((c) => c.classList.toggle('on', c.dataset.d === date));
    const entries = date ? store.getLog(date) : [];
    if (!entries.length) {
      list.innerHTML = `<p class="empty">Nothing logged on ${esc(date ? dateText(date) : 'that day')}.</p>`;
      return;
    }
    list.innerHTML = MEALS.map((meal) => {
      const items = entries.filter((e) => mealOf(e) === meal);
      if (!items.length) return '';
      return `<div class="meal-head"><h2 class="section-title">${meal} <small>${Math.round(totals(items).kcal)} kcal</small></h2>
          <button class="mini" data-meal="${meal}">Copy whole meal</button></div>
        <ul class="list">${items.map((e) => `<li data-id="${e.id}"><div class="li-main"><div class="li-name">${esc(e.name)}</div>
          <div class="li-sub">${esc(amountText(e))}${amountText(e) ? ' · ' : ''}${Math.round(e.kcal)} kcal</div></div>
          <span class="li-add" aria-hidden="true">+</span></li>`).join('')}</ul>`;
    }).join('');
    const target = () => $('#cpMeal', root).value || null;
    $$('button[data-meal]', list).forEach((b) =>
      b.addEventListener('click', () => {
        copyEntries(entries.filter((e) => mealOf(e) === b.dataset.meal), viewDate, target() || b.dataset.meal);
        b.textContent = 'Copied ✓';
      }),
    );
    $$('li', list).forEach((li) =>
      li.addEventListener('click', () => {
        const e = entries.find((x) => x.id === li.dataset.id);
        copyEntries([e], viewDate, target() || mealOf(e));
        li.classList.add('copied');
        $('.li-add', li).textContent = '✓';
      }),
    );
  };
  $('#cpDate', root).addEventListener('change', render);
  $$('.chips .chip', root).forEach((c) =>
    c.addEventListener('click', () => {
      $('#cpDate', root).value = c.dataset.d;
      render();
    }),
  );
  $('#cpDone', root).addEventListener('click', closeSheet);
  render();
}
$('#copyDayBtn').addEventListener('click', () => copySheet());

// ---------- scanning --------------------------------------------------------
// Flow: photo → crop to the table → read (Claude or offline) → review → log.
// Every step has Cancel; failed or doubtful reads offer Retry / Re-crop / type by hand.
function effectiveScanMode() {
  if (settings.ocrMode === 'offline') return 'offline';
  if (settings.ocrMode === 'claude') return 'claude';
  return settings.apiKey ? 'claude' : 'offline';
}

let scan = null; // { img, url, quad, canvas, thumb, mode, attempt }
let scanToken = 0;

function endScan() {
  scanToken++;
  if (scan?.url) URL.revokeObjectURL(scan.url);
  scan = null;
  closeSheet();
}

$('#scanInput').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  ev.target.value = '';
  if (!file) return;
  const mode = effectiveScanMode();
  if (mode === 'claude' && !settings.apiKey) {
    toast('Add your Claude API key in Settings first');
    showView('settings');
    return;
  }
  try {
    const { img, url } = await loadImage(file);
    if (scan?.url) URL.revokeObjectURL(scan.url);
    scan = { img, url, mode, attempt: 0 };
    cropSheet();
  } catch (e) {
    toast(e.message);
  }
});

/** Drag four dots onto the table's corners (any shape — angled photos get flattened). */
function cropSheet() {
  const root = openSheet(`
    <h3>Mark the nutrition table</h3>
    <p class="sub">Drag each dot onto a corner of the table. Include the Hebrew row names and the numbers, and leave out the Arabic part.</p>
    <div class="crop-stage" id="cropStage">
      <img src="${scan.url}" alt="Label photo" draggable="false" />
      <svg class="crop-svg" id="cropSvg"><path class="crop-mask" fill-rule="evenodd" /><polygon class="crop-poly" /></svg>
      <span class="crop-h" data-i="0"></span><span class="crop-h" data-i="1"></span>
      <span class="crop-h" data-i="2"></span><span class="crop-h" data-i="3"></span>
      <div class="loupe" id="loupe" hidden></div>
    </div>
    <button class="btn primary" id="cropOk">Read label</button>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="cropAll">Use whole photo</button>
      <button class="btn ghost" id="cropCancel">Cancel</button>
    </div>`);
  const stage = $('#cropStage', root);
  const imgEl = $('img', stage);
  const svg = $('#cropSvg', root);
  const handles = $$('.crop-h', stage);
  let pts = null; // [TL, TR, BR, BL] in displayed px

  const draw = () => {
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    $('.crop-mask', svg).setAttribute('d', `M0,0H${W}V${H}H0Z M${pts.map((p) => p.join(',')).join(' L')}Z`);
    $('.crop-poly', svg).setAttribute('points', pts.map((p) => p.join(',')).join(' '));
    handles.forEach((h, i) => Object.assign(h.style, { left: pts[i][0] + 'px', top: pts[i][1] + 'px' }));
  };
  const init = () => {
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    if (scan.quad) {
      const k = W / scan.img.naturalWidth;
      pts = scan.quad.map(([x, y]) => [x * k, y * k]);
    } else {
      pts = [[W * 0.15, H * 0.2], [W * 0.85, H * 0.2], [W * 0.85, H * 0.75], [W * 0.15, H * 0.75]];
    }
    draw();
  };
  if (imgEl.complete && imgEl.clientWidth) init();
  else imgEl.addEventListener('load', init, { once: true });

  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (!pts) return;
    const r = stage.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let idx = e.target.dataset?.i != null ? Number(e.target.dataset.i) : -1;
    if (idx < 0) {
      // A touch near a dot grabs it (fingers are imprecise); inside the shape moves the whole shape.
      let best = 0;
      pts.forEach((p, i) => {
        if (Math.hypot(p[0] - x, p[1] - y) < Math.hypot(pts[best][0] - x, pts[best][1] - y)) best = i;
      });
      if (Math.hypot(pts[best][0] - x, pts[best][1] - y) < 36) idx = best;
      else if (!inside(x, y)) return;
    }
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    drag = { idx, sx: e.clientX, sy: e.clientY, start: pts.map((p) => [...p]) };
    if (idx >= 0) showLoupe(pts[idx]);
  });

  // Magnifier (like Apple Notes' scanner): shows the area under the dragged corner, zoomed,
  // above the finger so the finger doesn't hide it.
  const loupe = $('#loupe', root);
  const LOUPE = 120;
  const ZOOM = 3;
  function showLoupe([x, y]) {
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    Object.assign(loupe.style, {
      backgroundImage: `url("${scan.url}")`,
      backgroundSize: `${W * ZOOM}px ${H * ZOOM}px`,
      backgroundPosition: `${-(x * ZOOM - LOUPE / 2)}px ${-(y * ZOOM - LOUPE / 2)}px`,
      left: `${Math.min(W - LOUPE, Math.max(0, x - LOUPE / 2))}px`,
      top: `${y > LOUPE + 40 ? y - LOUPE - 40 : y + 40}px`, // above the finger; below if no room
    });
    loupe.hidden = false;
  }

  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    let dx = e.clientX - drag.sx;
    let dy = e.clientY - drag.sy;
    if (drag.idx >= 0) {
      const [x, y] = drag.start[drag.idx];
      pts[drag.idx] = [Math.min(W, Math.max(0, x + dx)), Math.min(H, Math.max(0, y + dy))];
      showLoupe(pts[drag.idx]);
    } else {
      const xs = drag.start.map((p) => p[0]);
      const ys = drag.start.map((p) => p[1]);
      dx = Math.min(Math.max(dx, -Math.min(...xs)), W - Math.max(...xs));
      dy = Math.min(Math.max(dy, -Math.min(...ys)), H - Math.max(...ys));
      pts = drag.start.map(([x, y]) => [x + dx, y + dy]);
    }
    draw();
  });
  const stop = () => {
    if (!drag) return;
    drag = null;
    loupe.hidden = true;
    pts = orderCorners(pts); // untangle if dots were dragged past each other
    draw();
  };
  stage.addEventListener('pointerup', stop);
  stage.addEventListener('pointercancel', stop);

  $('#cropOk', root).addEventListener('click', () => {
    if (!pts) return;
    const k = scan.img.naturalWidth / imgEl.clientWidth;
    scan.quad = orderCorners(pts).map(([x, y]) => [x * k, y * k]);
    startScan();
  });
  $('#cropAll', root).addEventListener('click', () => {
    scan.quad = null;
    startScan();
  });
  $('#cropCancel', root).addEventListener('click', endScan);
}

/** Corners in TL, TR, BR, BL order, even if the user dragged them past each other. */
function orderCorners(p) {
  const cx = p.reduce((s, q) => s + q[0], 0) / 4;
  const cy = p.reduce((s, q) => s + q[1], 0) / 4;
  const sorted = [...p].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let start = 0;
  sorted.forEach((q, i) => {
    if (q[0] + q[1] < sorted[start][0] + sorted[start][1]) start = i;
  });
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

function startScan() {
  scan.canvas = warpQuad(scan.img, scan.quad);
  const t = cropToCanvas(scan.canvas, null, 900);
  scan.thumb = t.toDataURL('image/jpeg', 0.75);
  scan.attempt = 0;
  runScan();
}

async function runScan() {
  const token = ++scanToken;
  const { mode } = scan;
  const root = openSheet(`
    <img class="sheet-photo" src="${scan.thumb}" alt="Cropped label" />
    <div class="spinner"></div>
    <p class="center" id="scanStatus">${mode === 'claude' ? 'Reading label with Claude…' : 'Starting offline reader… (first time downloads ~15 MB)'}</p>
    <button class="btn ghost wide" id="scanCancel">Cancel</button>`);
  $('#scanCancel', root).addEventListener('click', endScan);
  const status = (m) => {
    const s = $('#scanStatus', root);
    if (s && token === scanToken) s.textContent = m;
  };
  try {
    let result;
    if (mode === 'claude') {
      result = await scanWithClaude(canvasToBase64(scan.canvas), settings.apiKey);
    } else {
      result = await scanOffline(scan.canvas, { attempt: scan.attempt, onStatus: status });
      scan.attempt = result.nextAttempt;
      if (!result.found) {
        if (token === scanToken) failSheet("Couldn't read any numbers from this photo.", result.cleaned);
        return;
      }
    }
    if (token !== scanToken) return; // cancelled
    reviewSheet({ prefill: result, photo: scan.thumb, fromScan: true });
  } catch (e) {
    if (token !== scanToken) return;
    failSheet(e.message || 'Scan failed');
  }
}

/** "Show what the reader saw": the cleaned-up image the offline reader worked from. */
function seenToggle(root, canvas) {
  const slot = $('#seenSlot', root);
  if (!slot || !canvas) return;
  slot.innerHTML = `<button class="linkbtn" type="button">Show what the reader saw</button><img class="seen-img" alt="Cleaned image used by the reader" hidden />`;
  const btn = $('button', slot);
  const img = $('img', slot);
  btn.addEventListener('click', () => {
    if (!img.src) img.src = canvas.toDataURL('image/png');
    img.hidden = !img.hidden;
    btn.textContent = img.hidden ? 'Show what the reader saw' : 'Hide what the reader saw';
  });
}

function failSheet(message, cleaned) {
  const other = scan.mode === 'claude' ? 'offline' : settings.apiKey ? 'claude' : null;
  const r = openSheet(`
    <img class="sheet-photo" src="${scan.thumb}" alt="Cropped label" />
    <h3>Couldn't read the label</h3>
    <p class="warn">${esc(message)}</p>
    <div id="seenSlot"></div>
    <p class="hint">Tips: put the dots on the table's corners (Hebrew names + numbers, not the Arabic), hold the phone square to the label, and avoid glare.</p>
    <div class="btn-row">
      <button class="btn primary" id="failRetry" style="width:auto">Retry</button>
      <button class="btn ghost" id="failRecrop">Re-crop</button>
    </div>
    ${other ? `<button class="btn ghost wide" id="failOther" style="margin-top:0">Try ${other === 'claude' ? 'Claude' : 'the offline reader'} instead</button>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="failManual">Type values in</button>
      <button class="btn ghost" id="failCancel">Cancel</button>
    </div>`);
  seenToggle(r, cleaned);
  $('#failRetry', r).addEventListener('click', runScan);
  $('#failRecrop', r).addEventListener('click', cropSheet);
  $('#failOther', r)?.addEventListener('click', () => {
    scan.mode = other;
    scan.attempt = 0;
    runScan();
  });
  $('#failManual', r).addEventListener('click', () =>
    reviewSheet({ prefill: { name: '', basis: '100g', per100: { kcal: '', protein: '', carbs: '', fat: '' } }, photo: scan.thumb, fromScan: true }),
  );
  $('#failCancel', r).addEventListener('click', endScan);
}


/** Editable per-100 values from a scan (or typed in after a failed scan) + grams → log. */
function reviewSheet({ prefill, photo, fromScan = false }) {
  // What the scanner itself read — kept so the corrections you make can be learned.
  const rawRead = { ...prefill.per100 };
  const learned = fromScan ? applyLearning(rawRead, prefill.labelNumbers) : null;
  const p = learned ? learned.per100 : prefill.per100;
  const name = learned?.name && !prefill.name ? learned.name : prefill.name;
  const root = openSheet(`
    ${photo ? `<img class="sheet-photo" src="${photo}" alt="Label photo" />` : ''}
    <h3>Check the label values</h3>
    ${prefill.engine ? `<p class="sub">Read by ${esc(prefill.engine)}. Fix anything that's off — the app remembers your fixes.</p>` : ''}
    ${learned ? `<p class="okmsg" id="rLearned">${esc(learned.note)} <button class="linkbtn" type="button" id="rUndoLearn">Use what was read instead</button></p>` : ''}
    ${prefill.notes && !learned ? `<p class="${prefill.energyOk ? 'okmsg' : 'warn'}">${esc(prefill.notes)}</p>` : ''}
    <div id="seenSlot"></div>
    <label class="field"><span>Product name</span><input id="rName" value="${esc(name)}" placeholder="e.g. Tnuva cottage 5%" /></label>
    <label class="field"><span>Values are per</span>
      <select id="rBasis"><option value="100g">100 g</option><option value="100ml">100 ml</option></select></label>
    <div class="field-grid">
      <label class="field">${heLbl('Calories', 'kcal')}<input type="number" inputmode="decimal" id="rKcal" value="${p.kcal ?? ''}" /></label>
      <label class="field">${heLbl('Protein g', 'protein')}<input type="number" inputmode="decimal" id="rP" value="${p.protein ?? ''}" /></label>
      <label class="field">${heLbl('Carbs g', 'carbs')}<input type="number" inputmode="decimal" id="rC" value="${p.carbs ?? ''}" /></label>
      <label class="field">${heLbl('Fat g', 'fat')}<input type="number" inputmode="decimal" id="rF" value="${p.fat ?? ''}" /></label>
    </div>
    ${prefill.labelNumbers?.length ? `<div class="numpick" id="rNums">
      <span>Numbers on the label, top to bottom. Tap a box above, then its number:</span>
      <div class="chips">${prefill.labelNumbers.map((n) => `<button class="chip" type="button" data-v="${n}">${n}</button>`).join('')}</div>
    </div>` : ''}
    <p class="warn" id="rWarn" hidden></p>
    <label class="check"><input type="checkbox" id="rSave" checked /> Save to My Foods</label>
    <label class="field"><span id="rAmtLabel">Amount eaten (g)</span>
      <input type="number" inputmode="decimal" id="rGrams" placeholder="0" /></label>
    ${tareSlot()}
    <div class="preview" id="rPreview"></div>
    <button class="btn primary" id="rOk">Log it</button>
    <button class="btn ghost wide" id="rSaveOnly" style="margin-top:10px">Save to My Foods without logging</button>
    ${fromScan ? `<div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="rRetry">Retry</button>
      <button class="btn ghost" id="rRecrop">Re-crop</button>
      <button class="btn ghost" id="rCancel">Cancel</button></div>` : ''}`);

  $('#rBasis', root).value = prefill.basis === '100ml' ? '100ml' : '100g';
  const boxes = { kcal: '#rKcal', protein: '#rP', carbs: '#rC', fat: '#rF' };
  const read = () => ({
    name: $('#rName', root).value.trim() || 'Scanned food',
    basis: $('#rBasis', root).value,
    per100: Object.fromEntries(Object.entries(boxes).map(([k, s]) => [k, num($(s, root).value)])),
  });
  const tare = mountTare($('.tare-slot', root), () => update());
  // Amount eaten, with any ticked containers taken off (grams only).
  const eaten = () => {
    const inGrams = $('#rBasis', root).value !== '100ml';
    tare.show(inGrams);
    const v = num($('#rGrams', root).value);
    return inGrams ? tare.net(v) : v;
  };
  const update = () => {
    const v = read();
    const w = energyCheck(v.per100);
    $('#rWarn', root).hidden = !w;
    $('#rWarn', root).textContent = w;
    const unit = v.basis === '100ml' ? 'ml' : 'g';
    $('#rAmtLabel', root).textContent = `Amount eaten (${unit})`;
    const g = eaten();
    $('#rPreview', root).innerHTML = previewHtml(scaleBy(v.per100, g));
    $('#rOk', root).disabled = g <= 0;
  };
  $$('input, select', root).forEach((el) => { if (!el.closest('.tare-slot')) el.addEventListener('input', update); });
  $('#rUndoLearn', root)?.addEventListener('click', () => {
    for (const [k, s] of Object.entries(boxes)) $(s, root).value = rawRead[k] ?? '';
    $('#rLearned', root).remove();
    update();
  });

  // Tap-to-fill: the selected macro box (default: first empty one) takes the tapped number.
  const macroBoxes = Object.values(boxes).map((s) => $(s, root));
  let target = macroBoxes.find((b) => b.value === '') || null;
  const mark = () => macroBoxes.forEach((b) => b.classList.toggle('picking', b === target && $('#rNums', root) != null));
  macroBoxes.forEach((b) => b.addEventListener('focus', () => ((target = b), mark())));
  $$('#rNums .chip', root).forEach((chip) =>
    chip.addEventListener('click', () => {
      if (!target) target = macroBoxes.find((b) => b.value === '') || macroBoxes[0];
      // Dropped decimal point? A macro can't supply more calories than the food has:
      // fat "43" at 80 kcal (= 387 kcal) must be 4.3.
      let v = Number(chip.dataset.v);
      const perGram = [0, 4, 4, 9][macroBoxes.indexOf(target)];
      const kcal = num(macroBoxes[0].value);
      if (perGram && kcal > 0 && !chip.dataset.v.includes('.') && v * perGram > kcal * 1.1) {
        const orig = v;
        while (v >= 10 && v * perGram > kcal * 1.1) v = Math.round((v / 10) * 100) / 100;
        if (v * perGram <= kcal * 1.1) toast(`Adjusted ${orig} → ${v} (a missing decimal point)`);
        else v = orig;
      }
      target.value = String(v);
      target.dispatchEvent(new Event('input'));
      target = macroBoxes.find((b) => b.value === '') || null; // move on to the next empty box
      mark();
    }),
  );
  mark();
  update();

  const saveFood = (v) => {
    const foods = store.getFoods();
    const match = foods.find((f) => f.name.toLowerCase() === v.name.toLowerCase());
    if (match) Object.assign(match, v);
    else foods.unshift({ id: store.uid(), ...v });
    store.saveFoods(foods);
  };
  const learn = (v) => {
    if (fromScan) recordCorrection(rawRead, v.per100, v.name, prefill.labelNumbers);
  };

  $('#rOk', root).addEventListener('click', () => {
    const v = read();
    const g = eaten();
    if (!g) return;
    learn(v);
    if ($('#rSave', root).checked) saveFood(v);
    addEntry(makeEntry(v, { grams: g }));
    if (fromScan) endScan();
    else closeSheet();
    renderAdd();
  });
  if (fromScan) {
    seenToggle(root, prefill.cleaned);
    $('#rRetry', root).addEventListener('click', runScan);
    $('#rRecrop', root).addEventListener('click', cropSheet);
    $('#rCancel', root).addEventListener('click', endScan);
  }
  $('#rSaveOnly', root).addEventListener('click', () => {
    const v = read();
    learn(v);
    saveFood(v);
    if (fromScan) endScan();
    else closeSheet();
    renderAdd();
    toast('Saved to My Foods');
  });
}

// ---------- week ------------------------------------------------------------
// Weekly goal = the calorie targets of the days you count, added up (a day adjusted on Today
// brings its own target). Over/under so far is
// spread across the counted days that are left, so one big day can be evened out.
// Only entries ticked as eaten count. Unticked ones for today and the days ahead are shown as planned.
let weekOffset = 0; // 0 = this week, -1 = last week, 1 = next week, …
const keyToDate = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const kcalFmt = (n) => Math.round(n).toLocaleString();
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${kcalFmt(Math.abs(n))}`;

function weekDays() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - ((start.getDay() - Number(settings.weekStart || 0) + 7) % 7) + weekOffset * 7);
  return Array.from({ length: 7 }, (_, i) => store.todayKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
}

function weekData() {
  const today = store.todayKey();
  const overrides = store.getWeekInclude();
  const target = settings.targets.kcal;
  const days = weekDays().map((k) => {
    const entries = store.getLog(k);
    const eatenList = entries.filter((e) => isEaten(e, k, today));
    const when = k < today ? 'past' : k === today ? 'today' : 'future';
    const kcal = totals(when === 'future' ? entries : eatenList).kcal;
    const unticked = entries.length - eatenList.length;
    const planned = when === 'past' ? 0 : totals(entries).kcal - totals(eatenList).kcal;
    const logged = when === 'future' ? entries.length > 0 : eatenList.length > 0;
    const auto = when === 'past' ? logged : true;
    return { k, kcal, planned, unticked, target: targetsFor(k).kcal, logged, when, on: overrides[k] ?? auto };
  });
  const counted = days.filter((d) => d.on);
  const goal = counted.reduce((a, d) => a + d.target, 0);
  const eaten = counted.reduce((a, d) => a + (d.when === 'future' ? 0 : d.kcal), 0);
  const planned = counted.reduce((a, d) => a + d.planned, 0);
  const past = counted.filter((d) => d.when === 'past');
  const pastDiff = past.reduce((a, d) => a + d.kcal - d.target, 0);
  const ahead = counted.filter((d) => d.when !== 'past'); // today + rest of week
  // Finished days' over/under is shared equally across today and the days ahead, on top of each day's own target.
  const shift = ahead.length ? -pastDiff / ahead.length : null;
  const aimFor = (d) => Math.max(0, Math.round(d.target + shift));
  // The headline number is for a usual day, unless every day left has the same (adjusted) target.
  const mixed = ahead.some((d) => d.target !== ahead[0].target);
  const planTarget = ahead.length && !mixed ? ahead[0].target : target;
  const perDay = shift == null ? null : planTarget + shift;
  const adjusted = counted.filter((d) => d.target !== target).length;
  return { days, counted, goal, eaten, planned, past, pastDiff, ahead, perDay, planTarget, mixed, aimFor, adjusted, target, today };
}

function renderWeek() {
  const w = weekData();
  const first = keyToDate(w.days[0].k);
  const last = keyToDate(w.days[6].k);
  const range = `${first.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString(undefined, { month: first.getMonth() === last.getMonth() ? undefined : 'short', day: 'numeric' })}`;
  $('#wkLabel').textContent = weekOffset === 0 ? 'This week' : weekOffset === -1 ? 'Last week' : weekOffset === 1 ? 'Next week' : range;
  $('#wkLabel').title = range;

  const left = w.goal - w.eaten;
  $('#wkEaten').textContent = kcalFmt(w.eaten);
  $('#wkGoal').textContent = kcalFmt(w.goal);
  $('#wkLeft').textContent = kcalFmt(Math.abs(left));
  $('#wkLeftL').textContent = left >= 0 ? 'Left' : 'Over';
  $('#wkLeft').classList.toggle('over', left < 0);
  $('#wkBar').style.width = Math.min(100, w.goal ? (w.eaten / w.goal) * 100 : 0) + '%';
  $('#wkBar').classList.toggle('over', left < 0);
  $('#wkCount').textContent = `${w.counted.length} of 7 · goal ${kcalFmt(w.target)}/day${w.adjusted ? `, ${w.adjusted} adjusted` : ''}`;

  const bal = $('#wkBalance');
  if (!w.counted.length) bal.textContent = 'No days counted. Tick at least one day below.';
  else if (w.past.length) {
    const d = Math.round(w.pastDiff);
    bal.innerHTML = `${w.ahead.length ? 'So far' : 'For the week'}: <b class="${d > 0 ? 'over' : 'under'}">${kcalFmt(Math.abs(d))} kcal ${d > 0 ? 'over' : d < 0 ? 'under' : 'on target'}</b> across ${w.past.length} finished day${w.past.length === 1 ? '' : 's'}.`;
  } else if (w.adjusted) bal.textContent = `Week goal is ${kcalFmt(w.goal)} across ${w.counted.length} day${w.counted.length === 1 ? '' : 's'}, including your adjusted day${w.adjusted === 1 ? '' : 's'}. No finished days yet.`;
  else bal.textContent = `Week goal is ${kcalFmt(w.target)} × ${w.counted.length} day${w.counted.length === 1 ? '' : 's'}. No finished days yet.`;
  if (w.planned) bal.insertAdjacentHTML('beforeend', ` <b>${kcalFmt(w.planned)} kcal planned</b>, not counted as eaten yet.`);

  const plan = $('#wkPlan');
  if (w.perDay != null && w.past.length) {
    const per = Math.round(w.perDay);
    const todayRow = w.ahead.find((d) => d.when === 'today');
    const steep = per < w.planTarget * 0.75;
    const todayAim = todayRow ? w.aimFor(todayRow) : 0;
    plan.innerHTML = `<div class="wk-per"><span>To land on your weekly goal, eat about</span>
      <b>${kcalFmt(Math.max(0, per))} kcal/day</b>
      <span>for the ${w.ahead.length} day${w.ahead.length === 1 ? '' : 's'} left${todayRow ? ', including today' : ''} (${signed(per - w.planTarget)} vs ${w.planTarget === w.target ? 'your usual' : 'the adjusted'} ${kcalFmt(w.planTarget)})${w.mixed ? '. Days you adjusted keep their change on top.' : ''}</span></div>
      ${todayRow ? `<p class="wk-today">Today: ${kcalFmt(todayRow.kcal)} eaten · <b>${kcalFmt(Math.abs(todayAim - todayRow.kcal))} ${todayAim - todayRow.kcal >= 0 ? 'left' : 'over'}</b> of today's ${kcalFmt(todayAim)}</p>` : ''}
      ${per <= 0 ? '<p class="warn">The week\'s goal is already used up. Eating around your normal target for the rest of the week is a sensible way to recover.</p>'
        : steep ? '<p class="warn">That\'s a steep cut. It\'s fine to spread part of it into next week or simply get back to your normal target.</p>' : ''}`;
    plan.hidden = false;
  } else plan.hidden = true;

  $('#wkDays').innerHTML = w.days.map((d) => {
    const dt = keyToDate(d.k);
    const name = d.when === 'today' ? 'Today' : dt.toLocaleDateString(undefined, { weekday: 'long' });
    const none = d.unticked ? 'Nothing ticked as eaten' : 'Nothing logged';
    let sub;
    if (!d.on) sub = d.logged ? `${kcalFmt(d.kcal)} kcal ${d.when === 'future' ? 'planned ' : ''}· not counted` : d.when === 'future' ? 'Not counted' : `${none} · not counted`;
    else if (d.when === 'past') sub = d.logged ? `${signed(d.kcal - d.target)} vs ${kcalFmt(d.target)}` : none;
    else if (d.when === 'today') sub = w.past.length ? `${kcalFmt(d.kcal)} of ${kcalFmt(w.aimFor(d))} (catch-up)` : `${kcalFmt(d.kcal)} of ${kcalFmt(d.target)}`;
    else if (d.logged) sub = `Planned ${kcalFmt(d.kcal)} of ${kcalFmt(w.aimFor(d))}${w.past.length ? ' (catch-up)' : ''}`;
    else sub = w.past.length ? `Aim for about ${kcalFmt(w.aimFor(d))}` : `Goal ${kcalFmt(d.target)}`;
    if (d.when === 'today' && d.planned) sub += ` · ${kcalFmt(d.planned)} planned`;
    if (d.when === 'past' && d.logged && d.unticked) sub += ` · ${d.unticked} not ticked`;
    if (d.on && d.target !== w.target) sub += ` · ${signed(d.target - w.target)} adjusted`;
    const over = d.on && d.when === 'past' && d.logged && d.kcal > d.target;
    return `<li class="${d.on ? '' : 'off'}">
      <input type="checkbox" class="wk-check" data-k="${d.k}"${d.on ? ' checked' : ''} aria-label="Count ${esc(name)}" />
      <button class="wk-open" type="button" data-k="${d.k}">
        <span class="li-name">${esc(name)} <small>${dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small></span>
        <span class="li-sub ${over ? 'over' : ''}">${esc(sub)}</span>
      </button>
      <span class="li-kcal">${d.logged || d.when !== 'future' ? `${kcalFmt(d.kcal)} <small>kcal</small>` : ''}</span>
    </li>`;
  }).join('');
}

$('#wkDays').addEventListener('change', (e) => {
  const k = e.target.dataset?.k;
  if (!k) return;
  store.setWeekInclude(k, e.target.checked);
  renderWeek();
});
$('#wkDays').addEventListener('click', (e) => {
  const btn = e.target.closest('.wk-open');
  if (btn) {
    viewDate = btn.dataset.k;
    followToday = viewDate === store.todayKey();
    renderToday();
    showView('today');
    return;
  }
  // Tapping anywhere else on the row toggles it, like a checklist.
  const li = e.target.closest('li');
  if (li && e.target.type !== 'checkbox') {
    const cb = $('.wk-check', li);
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
$('#wkPrev').addEventListener('click', () => { weekOffset -= 1; renderWeek(); });
$('#wkNext').addEventListener('click', () => { weekOffset += 1; renderWeek(); });
$('#wkLabel').addEventListener('click', () => { weekOffset = 0; renderWeek(); });

// ---------- settings --------------------------------------------------------
const goalForm = targetForm($('#goalForm'), {
  label: 'Calories',
  onChange: (ok) => { $('#goalSave').disabled = !ok || !goalForm.changed(); },
});
$('#goalSave').addEventListener('click', () => {
  settings.targets = goalForm.value();
  store.saveSettings(settings);
  goalForm.set(settings.targets);
  renderToday();
  toast('Daily targets saved');
});

function renderSettings() {
  if (!goalForm.changed()) goalForm.set(settings.targets); // keep numbers that aren't saved yet
  $('#apiKey').value = settings.apiKey;
  $('#ocrMode').value = settings.ocrMode;
  $('#weekStart').value = String(settings.weekStart ?? 0);
  const s = learnStats();
  $('#learnStats').textContent = s.scans
    ? `Remembered ${s.scans} scan${s.scans === 1 ? '' : 's'} (${s.corrected} corrected by you)${s.patterns ? `, ${s.patterns} repeated misread pattern${s.patterns === 1 ? '' : 's'} learned` : ''}.`
    : 'Nothing learned yet. Scan a label and fix any wrong numbers before saving.';
}
$('#apiKey').addEventListener('change', (e) => {
  settings.apiKey = e.target.value.trim();
  store.saveSettings(settings);
  toast(settings.apiKey ? 'API key saved on this device' : 'API key removed');
});
$('#weekStart').addEventListener('change', (e) => {
  settings.weekStart = Number(e.target.value);
  store.saveSettings(settings);
});
$('#ocrMode').addEventListener('change', (e) => {
  settings.ocrMode = e.target.value;
  store.saveSettings(settings);
});
$('#learnReset').addEventListener('click', () => {
  resetLearning();
  renderSettings();
  toast('Scanner corrections forgotten');
});
$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([store.exportAll()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `caltrack-backup-${store.todayKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#importInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    store.importAll(await file.text());
    store.stampEaten(); // older backups have no eaten ticks
    settings = store.getSettings();
    goalForm.set(settings.targets);
    renderAll();
    toast('Backup imported');
  } catch (err) {
    toast('Import failed: ' + err.message);
  }
});

// ---------- Claude connector --------------------------------------------------
const CC_STATUS = {
  syncing: 'On. Syncing…',
  offline: 'On. Can’t reach the server right now. Changes are saved here and will sync later.',
  lost: 'The online copy is gone, so sync has stopped. Your log on this phone is fine. Turn this off and on again to restart.',
};
function renderConnector() {
  const { state, claude } = sync.status;
  const on = state !== 'off';
  $('#ccOn').hidden = $('#ccOffNote').hidden = on;
  $('#ccActions').hidden = $('#ccStatus').hidden = !on;
  $('#ccCode').hidden = state === 'lost';
  $('#ccCode').textContent = claude ? 'Get another connect code' : 'Get a connect code';
  $('#ccDisconnect').hidden = !claude || state === 'lost';
  const day = (t) => dateText(store.todayKey(new Date(t))).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase());
  $('#ccStatus').textContent = CC_STATUS[state]
    || (claude ? `Claude is connected${claude.lastUsed ? `. Last used ${day(claude.lastUsed)}` : ''}.` : 'On. Claude isn’t connected yet.');
}

/** Run a connector action with its button off, and say so if it fails. */
async function ccRun(btn, fn) {
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    toast(err.status ? err.message : 'Couldn’t reach the server. Check your connection.');
  } finally {
    btn.disabled = false;
    renderConnector();
  }
}

function connectSheet(code) {
  const copyRow = (text, cls = '') => `<div class="cc-copy"><code class="${cls}">${esc(text)}</code><button class="btn" type="button" data-copy="${esc(text)}">Copy</button></div>`;
  const root = openSheet(`
    <h3>Connect Claude</h3>
    <ol class="cc-steps">
      <li>In Claude, open <b>Settings</b>, then <b>Connectors</b>, and add a custom connector with this address:${copyRow(location.origin + '/mcp')}</li>
      <li>Choose <b>Connect</b>. On the CalTrack page that opens, enter this code:${copyRow(code, 'cc-code')}</li>
    </ol>
    <p class="hint">The code works once, for 10 minutes. Only type it on a page you opened from Claude.</p>
    <button class="btn primary" id="ccDone">Done</button>`);
  $$('[data-copy]', root).forEach((b) => b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      toast('Copied');
    } catch {
      toast('Couldn’t copy. Press and hold the text instead.');
    }
  }));
  $('#ccDone', root).addEventListener('click', closeSheet);
}
$('#ccOn').addEventListener('click', (e) => ccRun(e.target, sync.turnOn));
$('#ccCode').addEventListener('click', (e) => ccRun(e.target, async () => connectSheet(await sync.connectCode())));
$('#ccDisconnect').addEventListener('click', (e) => ccRun(e.target, async () => {
  await sync.disconnect();
  toast('Claude can no longer open your log');
}));
$('#ccOff').addEventListener('click', (e) => ccRun(e.target, async () => {
  await sync.turnOff();
  toast('Online copy deleted. Your log is still on this phone.');
}));

/** Claude changed something: show it, without redrawing a field that is being typed in. */
function showRemoteChanges() {
  settings = store.getSettings();
  renderToday();
  if (!$('#view-week').hidden) renderWeek();
  if (document.activeElement?.matches('input, select, textarea')) return;
  if (!$('#view-add').hidden) renderAdd();
  if (!$('#view-settings').hidden) renderSettings();
}

// ---------- misc ------------------------------------------------------------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

function renderAll() {
  renderToday();
  renderSettings();
  if (!$('#view-add').hidden) renderAdd();
  if (!$('#view-week').hidden) renderWeek();
}

store.stampEaten();
renderAll();
renderBeef();
renderConnector();
sync.start({ remote: showRemoteChanges, status: renderConnector });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
