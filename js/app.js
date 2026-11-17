import { BUILTIN_FOODS, groundBeefPer100, scale, round1, BEEF_MIN_FAT, BEEF_MAX_FAT } from './foods.js';
import * as store from './store.js';
import { loadImage, cropToCanvas, canvasToBase64, scanWithClaude, scanOffline, energyCheck } from './scan.js';

// ---------- state -----------------------------------------------------------
let settings = store.getSettings();
let viewDate = store.todayKey();
let followToday = true;
let beefState = 'raw';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });

// ---------- navigation ------------------------------------------------------
function showView(name) {
  $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  $('.topbar').style.visibility = name === 'settings' ? 'hidden' : 'visible';
  window.scrollTo(0, 0);
  if (name === 'add') renderAdd();
}
$$('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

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
  if (!document.hidden && followToday && viewDate !== store.todayKey()) {
    viewDate = store.todayKey();
    renderAll();
  }
});

function dateText(key) {
  const today = store.todayKey();
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (key === today) return 'Today';
  if (key === store.todayKey(y)) return 'Yesterday';
  const [yy, mm, dd] = key.split('-').map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

// ---------- today view ------------------------------------------------------
const RING_C = 2 * Math.PI * 52;

function totals(entries) {
  return entries.reduce(
    (t, e) => ({ kcal: t.kcal + e.kcal, protein: t.protein + e.protein, carbs: t.carbs + e.carbs, fat: t.fat + e.fat }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 },
  );
}

function renderToday() {
  $('#dateLabel').textContent = dateText(viewDate);
  $('#nextDay').disabled = viewDate >= store.todayKey();

  const entries = store.getLog(viewDate);
  const t = totals(entries);
  const tg = settings.targets;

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

  const list = $('#entryList');
  list.innerHTML = entries
    .map(
      (e) => `<li data-id="${e.id}">
        <div class="li-main">
          <div class="li-name">${esc(e.name)}</div>
          <div class="li-sub">${e.grams ? `${fmt(e.grams)} ${e.unit || 'g'} · ` : ''}<span class="dot p"></span>${fmt(e.protein)}P<span class="dot c"></span>${fmt(e.carbs)}C<span class="dot f"></span>${fmt(e.fat)}F</div>
        </div>
        <div class="li-kcal">${Math.round(e.kcal)} <small>kcal</small></div>
      </li>`,
    )
    .join('');
  $('#emptyLog').hidden = entries.length > 0;
  $$('li', list).forEach((li) => li.addEventListener('click', () => editEntrySheet(li.dataset.id)));
}

// ---------- logging ---------------------------------------------------------
function addEntry(entry) {
  const entries = store.getLog(viewDate);
  entries.push({ id: store.uid(), time: Date.now(), ...entry });
  store.saveLog(viewDate, entries);
  renderToday();
  toast(`Logged ${entry.name} · ${Math.round(entry.kcal)} kcal`);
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

function entryFrom(name, per100, grams, unit = 'g') {
  return { name, per100, grams: num(grams), unit, ...scale(per100, grams) };
}

// ---------- add view --------------------------------------------------------
function renderAdd() {
  const addingTo = $('#addingTo');
  addingTo.hidden = viewDate === store.todayKey();
  addingTo.textContent = `Adding to ${dateText(viewDate)}`;

  const mode = effectiveScanMode();
  $('#scanModeHint').textContent =
    mode === 'claude' ? 'Photo of the ערכים תזונתיים table · read by Claude' : 'Photo of the ערכים תזונתיים table · offline OCR';

  $('#builtinList').innerHTML = BUILTIN_FOODS.map(
    (f) => `<li data-id="${f.id}"><div class="li-main"><div class="li-name">${esc(f.name)}</div>
      <div class="li-sub">per 100 g · ${f.per100.kcal} kcal · ${fmt(f.per100.protein)}P ${fmt(f.per100.carbs)}C ${fmt(f.per100.fat)}F</div></div></li>`,
  ).join('');
  $$('#builtinList li').forEach((li) =>
    li.addEventListener('click', () => {
      const f = BUILTIN_FOODS.find((x) => x.id === li.dataset.id);
      amountSheet({
        name: f.name,
        per100: f.per100,
        sub: f.source,
        chips: f.id === 'egg-whole' ? [[50, '1 egg'], [100, '2 eggs'], [150, '3 eggs'], [200, '4 eggs']] : undefined,
      });
    }),
  );

  const foods = store.getFoods();
  $('#myFoodList').innerHTML = foods
    .map((f) => {
      const u = f.basis === '100ml' ? 'ml' : 'g';
      return `<li data-id="${f.id}"><div class="li-main"><div class="li-name">${esc(f.name)}</div>
        <div class="li-sub">per 100 ${u} · ${Math.round(f.per100.kcal)} kcal · ${fmt(f.per100.protein)}P ${fmt(f.per100.carbs)}C ${fmt(f.per100.fat)}F</div></div></li>`;
    })
    .join('');
  $('#emptyFoods').hidden = foods.length > 0;
  $$('#myFoodList li').forEach((li) => li.addEventListener('click', () => myFoodSheet(li.dataset.id)));

  renderBeef();
}

// ground beef card
const beefFat = $('#beefFat');
const beefRange = $('#beefFatRange');
const beefGrams = $('#beefGrams');
beefFat.value = beefRange.value = settings.lastBeefFat;

function beefFatValue() {
  return Math.min(BEEF_MAX_FAT, Math.max(BEEF_MIN_FAT, num(beefFat.value) || settings.lastBeefFat));
}

function renderBeef() {
  const fat = beefFatValue();
  const per100 = groundBeefPer100(fat, beefState === 'cooked');
  $('#beefPer100').textContent = `${100 - fat}/${fat} ${beefState} · per 100 g: ${per100.kcal} kcal · ${per100.protein} g protein · ${per100.fat} g fat`;
  const g = num(beefGrams.value);
  $('#beefPreview').innerHTML = previewHtml(scale(per100, g));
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
  const g = num(beefGrams.value);
  if (!g) return;
  addEntry(entryFrom(`Ground beef ${100 - fat}/${fat} (${beefState})`, groundBeefPer100(fat, beefState === 'cooked'), g));
  settings.lastBeefFat = fat;
  store.saveSettings(settings);
  beefGrams.value = '';
  renderBeef();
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
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) dismissSheet();
});

const DEFAULT_CHIPS = [[50], [100], [150], [200], [250]];

/** Grams input + live preview. Used for built-ins, My Foods, and editing entries. */
function amountSheet({ name, per100, sub = '', unit = 'g', chips = DEFAULT_CHIPS, initialGrams = '', confirmText = 'Log it', onConfirm, extraButtons = '' }) {
  const root = openSheet(`
    <h3>${esc(name)}</h3>
    <p class="sub">${esc(sub) || `per 100 ${unit}: ${Math.round(per100.kcal)} kcal · ${fmt(per100.protein)}P ${fmt(per100.carbs)}C ${fmt(per100.fat)}F`}</p>
    <label class="field"><span>Amount (${unit})</span>
      <input type="number" id="amtGrams" inputmode="decimal" min="0" value="${esc(initialGrams)}" placeholder="0" /></label>
    <div class="chips">${chips.map(([g, label]) => `<button class="chip" data-g="${g}">${label || g + ' ' + unit}</button>`).join('')}</div>
    <div class="preview" id="amtPreview"></div>
    <button class="btn primary" id="amtOk">${esc(confirmText)}</button>
    ${extraButtons}`);
  const input = $('#amtGrams', root);
  const update = () => {
    $('#amtPreview', root).innerHTML = previewHtml(scale(per100, num(input.value)));
    $('#amtOk', root).disabled = num(input.value) <= 0;
  };
  input.addEventListener('input', update);
  $$('.chip', root).forEach((c) =>
    c.addEventListener('click', () => {
      input.value = c.dataset.g;
      update();
    }),
  );
  $('#amtOk', root).addEventListener('click', () => {
    const g = num(input.value);
    if (!g) return;
    if (onConfirm) onConfirm(g);
    else addEntry(entryFrom(name, per100, g, unit));
    closeSheet();
  });
  update();
  setTimeout(() => input.focus(), 250);
  return root;
}

function myFoodSheet(id) {
  const f = store.getFoods().find((x) => x.id === id);
  if (!f) return;
  const unit = f.basis === '100ml' ? 'ml' : 'g';
  const root = amountSheet({
    name: f.name,
    per100: f.per100,
    unit,
    extraButtons: `<div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="foodEdit">Edit values</button>
      <button class="btn danger" id="foodDel">Delete food</button></div>`,
  });
  $('#foodEdit', root).addEventListener('click', () => reviewSheet({ prefill: f, editingId: f.id }));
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
  const del = `<button class="btn danger wide" id="entryDel">Delete entry</button>`;
  let root;
  if (e.per100 && e.grams) {
    root = amountSheet({
      name: e.name,
      per100: e.per100,
      unit: e.unit || 'g',
      initialGrams: e.grams,
      confirmText: 'Save',
      onConfirm: (g) => updateEntry(id, { grams: g, ...scale(e.per100, g) }),
      extraButtons: del,
    });
  } else {
    root = manualSheet({ prefill: e, onSave: (v) => updateEntry(id, v), extraButtons: del });
  }
  $('#entryDel', root).addEventListener('click', () => {
    deleteEntry(id);
    closeSheet();
  });
}

function manualSheet({ prefill = {}, onSave, extraButtons = '' } = {}) {
  const root = openSheet(`
    <h3>${prefill.name ? 'Edit entry' : 'Manual entry'}</h3>
    <p class="sub">Enter totals for what you ate.</p>
    <label class="field"><span>Name</span><input id="mName" value="${esc(prefill.name || '')}" placeholder="e.g. Restaurant salad" /></label>
    <div class="field-grid">
      <label class="field"><span>Calories</span><input type="number" inputmode="decimal" id="mKcal" value="${prefill.kcal ?? ''}" /></label>
      <label class="field"><span>Protein g</span><input type="number" inputmode="decimal" id="mP" value="${prefill.protein ?? ''}" /></label>
      <label class="field"><span>Carbs g</span><input type="number" inputmode="decimal" id="mC" value="${prefill.carbs ?? ''}" /></label>
      <label class="field"><span>Fat g</span><input type="number" inputmode="decimal" id="mF" value="${prefill.fat ?? ''}" /></label>
    </div>
    <button class="btn primary" id="mOk">${prefill.name ? 'Save' : 'Log it'}</button>
    ${extraButtons}`);
  $('#mOk', root).addEventListener('click', () => {
    const v = {
      name: $('#mName', root).value.trim() || 'Quick add',
      kcal: Math.round(num($('#mKcal', root).value)),
      protein: round1(num($('#mP', root).value)),
      carbs: round1(num($('#mC', root).value)),
      fat: round1(num($('#mF', root).value)),
    };
    if (onSave) onSave(v);
    else addEntry({ ...v, grams: null, per100: null });
    closeSheet();
  });
  setTimeout(() => $('#mName', root).focus(), 250);
  return root;
}
$('#manualBtn').addEventListener('click', () => manualSheet());

// ---------- scanning --------------------------------------------------------
// Flow: photo → crop to the table → read (Claude or offline) → review → log.
// Every step has Cancel; failed or doubtful reads offer Retry / Re-crop / type by hand.
function effectiveScanMode() {
  if (settings.ocrMode === 'offline') return 'offline';
  if (settings.ocrMode === 'claude') return 'claude';
  return settings.apiKey ? 'claude' : 'offline';
}

let scan = null; // { img, url, rect, canvas, thumb, mode, attempt, token }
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

/** Drag a box around the nutrition table. */
function cropSheet() {
  const root = openSheet(`
    <h3>Frame the nutrition table</h3>
    <p class="sub">Drag the box or its corners so it covers just the table (row names and numbers).</p>
    <div class="crop-stage" id="cropStage">
      <img src="${scan.url}" alt="Label photo" draggable="false" />
      <div class="crop-box" id="cropBox">
        <span class="crop-h nw" data-h="nw"></span><span class="crop-h ne" data-h="ne"></span>
        <span class="crop-h sw" data-h="sw"></span><span class="crop-h se" data-h="se"></span>
      </div>
    </div>
    <button class="btn primary" id="cropOk">Read label</button>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="cropAll">Use whole photo</button>
      <button class="btn ghost" id="cropCancel">Cancel</button>
    </div>`);
  const stage = $('#cropStage', root);
  const boxEl = $('#cropBox', root);
  const imgEl = $('img', stage);
  let b = null; // box in displayed px

  const draw = () => Object.assign(boxEl.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
  const init = () => {
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    if (scan.rect) {
      const k = W / scan.img.naturalWidth;
      b = { x: scan.rect.x * k, y: scan.rect.y * k, w: scan.rect.w * k, h: scan.rect.h * k };
    } else {
      b = { x: W * 0.1, y: H * 0.15, w: W * 0.8, h: H * 0.6 };
    }
    draw();
  };
  if (imgEl.complete && imgEl.clientWidth) init();
  else imgEl.addEventListener('load', init, { once: true });

  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (!b) return;
    const handle = e.target.dataset?.h;
    if (!handle && e.target !== boxEl) return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    drag = { handle, sx: e.clientX, sy: e.clientY, start: { ...b } };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const W = imgEl.clientWidth;
    const H = imgEl.clientHeight;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    const s = drag.start;
    const MIN = 40;
    let { x, y, w, h } = s;
    if (!drag.handle) {
      x = Math.min(Math.max(0, s.x + dx), W - s.w);
      y = Math.min(Math.max(0, s.y + dy), H - s.h);
    } else {
      if (drag.handle.includes('w')) {
        x = Math.min(Math.max(0, s.x + dx), s.x + s.w - MIN);
        w = s.x + s.w - x;
      }
      if (drag.handle.includes('e')) w = Math.min(Math.max(MIN, s.w + dx), W - s.x);
      if (drag.handle.includes('n')) {
        y = Math.min(Math.max(0, s.y + dy), s.y + s.h - MIN);
        h = s.y + s.h - y;
      }
      if (drag.handle.includes('s')) h = Math.min(Math.max(MIN, s.h + dy), H - s.y);
    }
    b = { x, y, w, h };
    draw();
  });
  const stop = () => (drag = null);
  stage.addEventListener('pointerup', stop);
  stage.addEventListener('pointercancel', stop);

  $('#cropOk', root).addEventListener('click', () => {
    if (!b) return;
    const k = scan.img.naturalWidth / imgEl.clientWidth;
    scan.rect = { x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k };
    startScan();
  });
  $('#cropAll', root).addEventListener('click', () => {
    scan.rect = null;
    startScan();
  });
  $('#cropCancel', root).addEventListener('click', endScan);
}

function startScan() {
  scan.canvas = cropToCanvas(scan.img, scan.rect);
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
      if (!result.found) throw new Error("Couldn't read any numbers from this photo.");
    }
    if (token !== scanToken) return; // cancelled
    reviewSheet({ prefill: result, photo: scan.thumb, fromScan: true });
  } catch (e) {
    if (token !== scanToken) return;
    failSheet(e.message || 'Scan failed');
  }
}

function failSheet(message) {
  const other = scan.mode === 'claude' ? 'offline' : settings.apiKey ? 'claude' : null;
  const r = openSheet(`
    <img class="sheet-photo" src="${scan.thumb}" alt="Cropped label" />
    <h3>Couldn't read the label</h3>
    <p class="warn">${esc(message)}</p>
    <p class="hint">Tips: fill the box with just the table, hold the phone flat-on to the carton, and avoid glare.</p>
    <div class="btn-row">
      <button class="btn primary" id="failRetry" style="width:auto">Retry</button>
      <button class="btn ghost" id="failRecrop">Re-crop</button>
    </div>
    ${other ? `<button class="btn ghost wide" id="failOther" style="margin-top:0">Try ${other === 'claude' ? 'Claude' : 'the offline reader'} instead</button>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="failManual">Type values in</button>
      <button class="btn ghost" id="failCancel">Cancel</button>
    </div>`);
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

/** Editable per-100 values (from a scan or an existing food) + grams → log. */
function reviewSheet({ prefill, photo, editingId, fromScan = false }) {
  const p = prefill.per100;
  const editing = Boolean(editingId);
  const root = openSheet(`
    ${photo ? `<img class="sheet-photo" src="${photo}" alt="Label photo" />` : ''}
    <h3>${editing ? 'Edit food' : 'Check the label values'}</h3>
    ${prefill.engine ? `<p class="sub">Read by ${esc(prefill.engine)}. Fix anything that's off.</p>` : ''}
    ${prefill.notes ? `<p class="${prefill.energyOk ? 'okmsg' : 'warn'}">${esc(prefill.notes)}</p>` : ''}
    <label class="field"><span>Product name</span><input id="rName" value="${esc(prefill.name)}" placeholder="e.g. Tnuva cottage 5%" /></label>
    <label class="field"><span>Values are per</span>
      <select id="rBasis"><option value="100g">100 g</option><option value="100ml">100 ml</option></select></label>
    <div class="field-grid">
      <label class="field"><span>Calories</span><input type="number" inputmode="decimal" id="rKcal" value="${p.kcal}" /></label>
      <label class="field"><span>Protein g</span><input type="number" inputmode="decimal" id="rP" value="${p.protein}" /></label>
      <label class="field"><span>Carbs g</span><input type="number" inputmode="decimal" id="rC" value="${p.carbs}" /></label>
      <label class="field"><span>Fat g</span><input type="number" inputmode="decimal" id="rF" value="${p.fat}" /></label>
    </div>
    <p class="warn" id="rWarn" hidden></p>
    ${editing ? '' : `
    <label class="check"><input type="checkbox" id="rSave" checked /> Save to My Foods</label>
    <label class="field"><span id="rAmtLabel">Amount eaten (g)</span>
      <input type="number" inputmode="decimal" id="rGrams" placeholder="0" /></label>
    <div class="preview" id="rPreview"></div>`}
    <button class="btn primary" id="rOk">${editing ? 'Save food' : 'Log it'}</button>
    ${editing ? '' : '<button class="btn ghost wide" id="rSaveOnly" style="margin-top:10px">Save to My Foods without logging</button>'}
    ${fromScan ? `<div class="btn-row" style="margin-top:10px">
      <button class="btn ghost" id="rRetry">Retry</button>
      <button class="btn ghost" id="rRecrop">Re-crop</button>
      <button class="btn ghost" id="rCancel">Cancel</button></div>` : ''}`);

  $('#rBasis', root).value = prefill.basis === '100ml' ? '100ml' : '100g';
  const read = () => ({
    name: $('#rName', root).value.trim() || 'Scanned food',
    basis: $('#rBasis', root).value,
    per100: {
      kcal: num($('#rKcal', root).value),
      protein: num($('#rP', root).value),
      carbs: num($('#rC', root).value),
      fat: num($('#rF', root).value),
    },
  });
  const update = () => {
    const v = read();
    const w = energyCheck(v.per100);
    $('#rWarn', root).hidden = !w;
    $('#rWarn', root).textContent = w;
    if (!editing) {
      const unit = v.basis === '100ml' ? 'ml' : 'g';
      $('#rAmtLabel', root).textContent = `Amount eaten (${unit})`;
      const g = num($('#rGrams', root).value);
      $('#rPreview', root).innerHTML = previewHtml(scale(v.per100, g));
      $('#rOk', root).disabled = g <= 0;
    }
  };
  $$('input, select', root).forEach((el) => el.addEventListener('input', update));
  update();

  const saveFood = (v) => {
    const foods = store.getFoods();
    const match = editingId
      ? foods.find((f) => f.id === editingId)
      : foods.find((f) => f.name.toLowerCase() === v.name.toLowerCase());
    if (match) Object.assign(match, v);
    else foods.unshift({ id: store.uid(), ...v });
    store.saveFoods(foods);
  };

  $('#rOk', root).addEventListener('click', () => {
    const v = read();
    if (editing) {
      saveFood(v);
      closeSheet();
      renderAdd();
      toast('Food updated');
      return;
    }
    const g = num($('#rGrams', root).value);
    if (!g) return;
    if ($('#rSave', root).checked) saveFood(v);
    addEntry(entryFrom(v.name, v.per100, g, v.basis === '100ml' ? 'ml' : 'g'));
    if (fromScan) endScan();
    else closeSheet();
    renderAdd();
  });
  if (fromScan) {
    $('#rRetry', root).addEventListener('click', runScan);
    $('#rRecrop', root).addEventListener('click', cropSheet);
    $('#rCancel', root).addEventListener('click', endScan);
  }
  $('#rSaveOnly', root)?.addEventListener('click', () => {
    saveFood(read());
    if (fromScan) endScan();
    else closeSheet();
    renderAdd();
    toast('Saved to My Foods');
  });
}

// ---------- settings --------------------------------------------------------
const tInputs = { kcal: '#tKcal', protein: '#tProtein', carbs: '#tCarbs', fat: '#tFat' };
function renderSettings() {
  for (const [k, sel] of Object.entries(tInputs)) $(sel).value = settings.targets[k];
  $('#apiKey').value = settings.apiKey;
  $('#ocrMode').value = settings.ocrMode;
}
for (const [k, sel] of Object.entries(tInputs)) {
  $(sel).addEventListener('change', (e) => {
    settings.targets[k] = Math.round(num(e.target.value));
    store.saveSettings(settings);
    renderToday();
  });
}
$('#apiKey').addEventListener('change', (e) => {
  settings.apiKey = e.target.value.trim();
  store.saveSettings(settings);
  toast(settings.apiKey ? 'API key saved on this device' : 'API key removed');
});
$('#ocrMode').addEventListener('change', (e) => {
  settings.ocrMode = e.target.value;
  store.saveSettings(settings);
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
    settings = store.getSettings();
    renderAll();
    toast('Backup imported');
  } catch (err) {
    toast('Import failed: ' + err.message);
  }
});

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
}

renderAll();
renderBeef();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
