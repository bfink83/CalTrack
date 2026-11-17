// Nutrition-label scanning.
//  - Claude vision (when an API key is set): reads the label and returns structured
//    per-100 g values.
//  - Offline (free): Tesseract.js with image cleanup (straighten, black/white, erase
//    table lines), Hebrew row names matched to numbers by position.
// Either way the result goes to an editable review form before anything is saved.

const ANTHROPIC_SDK_URLS = [
  'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.4.0/+esm',
  'https://esm.sh/@anthropic-ai/sdk@1.4.0',
];
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

// ---------- image loading / cropping ----------------------------------------

/** Decode a photo at full resolution (browsers apply EXIF rotation for <img>). */
export function loadImage(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve({ img: el, url });
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not open that image.'));
    };
    el.src = url;
  });
}

/** Crop (rect in natural pixels; null = whole image) and cap the long side. Accepts an <img> or a canvas. */
export function cropToCanvas(img, rect, maxSide = 2400) {
  // <img> has naturalWidth; a canvas only has width (using naturalWidth here made the preview blank).
  const r = rect || { x: 0, y: 0, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  const k = Math.min(1, maxSide / Math.max(r.w, r.h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(r.w * k));
  c.height = Math.max(1, Math.round(r.h * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return c;
}

/** Homography (3×3, h33 = 1) mapping 4 `from` points onto 4 `to` points. */
function homography(from, to) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i];
    const [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}

/**
 * Cut out a four-cornered area (e.g. a label photographed at an angle) and flatten it
 * into a straight-on rectangle. `quad` = [TL, TR, BR, BL] as [x, y] in natural pixels;
 * null = whole image.
 */
export function warpQuad(img, quad, maxSide = 2400) {
  if (!quad) return cropToCanvas(img, null, maxSide);
  const NW = img.naturalWidth || img.width;
  const NH = img.naturalHeight || img.height;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let H = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const k = Math.min(1, maxSide / Math.max(W, H));
  W = Math.max(1, Math.round(W * k));
  H = Math.max(1, Math.round(H * k));

  // Only decode the quad's bounding box, at about the output resolution (saves phone memory).
  const xs = quad.map((p) => p[0]);
  const ys = quad.map((p) => p[1]);
  const bx = Math.max(0, Math.floor(Math.min(...xs)));
  const by = Math.max(0, Math.floor(Math.min(...ys)));
  const bw = Math.max(1, Math.min(NW, Math.ceil(Math.max(...xs))) - bx);
  const bh = Math.max(1, Math.min(NH, Math.ceil(Math.max(...ys))) - by);
  const s = Math.min(1, (maxSide * 1.25) / Math.max(bw, bh));
  const sw = Math.max(2, Math.round(bw * s));
  const sh = Math.max(2, Math.round(bh * s));
  const sc = document.createElement('canvas');
  sc.width = sw;
  sc.height = sh;
  const sg = sc.getContext('2d');
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(img, bx, by, bw, bh, 0, 0, sw, sh);
  const src = sg.getImageData(0, 0, sw, sh).data;

  const h = homography([[0, 0], [W, 0], [W, H], [0, H]], quad.map(([x, y]) => [(x - bx) * s, (y - by) * s]));
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const og = out.getContext('2d');
  const id = og.createImageData(W, H);
  const o = id.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const den = h[6] * x + h[7] * y + 1;
      const u = (h[0] * x + h[1] * y + h[2]) / den;
      const v = (h[3] * x + h[4] * y + h[5]) / den;
      const i = (y * W + x) * 4;
      o[i + 3] = 255;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) {
        o[i] = o[i + 1] = o[i + 2] = 255;
        continue;
      }
      const fx = u - x0;
      const fy = v - y0;
      const p00 = (y0 * sw + x0) * 4;
      const p01 = p00 + sw * 4;
      for (let c = 0; c < 3; c++) {
        o[i + c] = (src[p00 + c] * (1 - fx) + src[p00 + 4 + c] * fx) * (1 - fy) + (src[p01 + c] * (1 - fx) + src[p01 + 4 + c] * fx) * fy;
      }
    }
  }
  og.putImageData(id, 0, 0);
  return out;
}

/** JPEG base64 (≤1568 px long side) for the Claude API. */
export function canvasToBase64(canvas) {
  const k = Math.min(1, 1568 / Math.max(canvas.width, canvas.height));
  let c = canvas;
  if (k < 1) {
    c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k);
    c.height = Math.round(canvas.height * k);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  }
  return c.toDataURL('image/jpeg', 0.88).split(',')[1];
}

// ---------- Claude vision ---------------------------------------------------

const LABEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['found', 'name', 'basis', 'kcal', 'protein', 'carbs', 'fat', 'sugar', 'fiber', 'sodium', 'notes'],
  properties: {
    found: { type: 'boolean', description: 'true if a nutrition table was readable' },
    name: { type: 'string', description: 'Product name in English (transliterate/translate if Hebrew); empty if unknown' },
    basis: { type: 'string', enum: ['100g', '100ml'] },
    kcal: { type: 'number' },
    protein: { type: 'number' },
    carbs: { type: 'number' },
    fat: { type: 'number' },
    sugar: { type: ['number', 'null'] },
    fiber: { type: ['number', 'null'] },
    sodium: { type: ['number', 'null'], description: 'mg' },
    notes: { type: 'string', description: 'Anything uncertain, e.g. blurry digits; empty if none' },
  },
};

const PROMPT = `This photo shows a food product's nutrition label, most likely Israeli (Hebrew: "ערכים תזונתיים").
Extract the values for the 100 g (or 100 ml) column — header like "ל-100 גרם" / "ב-100 גרם" / "100 מ"ל".
Do NOT use the per-serving column ("למנה" / "ליחידה").
Hebrew terms: אנרגיה (קלוריות) = calories (kcal, ignore kJ/קילוג'ול); חלבונים = protein; פחמימות = total carbohydrates;
מתוכן סוכרים = of which sugars; שומנים = total fat (not the "מתוכם" sub-rows: רווי/טראנס); סיבים תזונתיים = fiber; נתרן = sodium (mg).
Row order differs between labels (newer labels list fat, cholesterol and sodium before carbs), so match rows by their names, not position.
Values like "פחות מ-0.5" / "<0.5" count as 0. If the label only shows per-serving values, convert to per 100 g using the serving size and say so in notes.
If no nutrition table is readable, set found=false and zeros.`;

async function loadAnthropic() {
  let lastErr;
  for (const url of ANTHROPIC_SDK_URLS) {
    try {
      return (await import(url)).default;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error('Could not load the Claude SDK (are you offline?). ' + (lastErr?.message || ''));
}

export async function scanWithClaude(base64, apiKey) {
  const Anthropic = await loadAnthropic();
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  let response;
  try {
    response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: LABEL_SCHEMA } },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64 } },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude rejected the API key — check it in Settings.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('This API key is not allowed to use that model.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Rate limited by Claude — wait a moment and retry.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Claude — check your connection.');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude error ${e.status ?? ''}: ${e.message}`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude declined to read this image.');
  if (response.stop_reason === 'max_tokens') throw new Error('Claude ran out of room reading the label — try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const data = JSON.parse(text);
  if (!data.found) throw new Error(data.notes || 'No nutrition table found in the photo.');
  return {
    name: data.name || '',
    basis: data.basis,
    per100: { kcal: data.kcal, protein: data.protein, carbs: data.carbs, fat: data.fat },
    notes: data.notes || '',
    engine: 'Claude',
  };
}

// ---------- Offline OCR -----------------------------------------------------

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the offline reader (it needs internet the first time).'));
    document.head.appendChild(s);
  });
}

// Workers are kept for the session so retries don't reload the language data.
const workers = {};
async function getWorker(lang) {
  if (!workers[lang]) {
    workers[lang] = window.Tesseract.createWorker(lang, 1).catch((e) => {
      delete workers[lang];
      throw e;
    });
  }
  return workers[lang];
}

/** Image-cleanup settings. "Retry" moves to the next one. */
export const OFFLINE_VARIANTS = [
  { width: 1800, win: 40, C: 12, lines: true },
  { width: 2200, win: 25, C: 8, lines: true },
  { width: 1500, win: 60, C: 16, lines: true },
  { width: 1800, win: 40, C: 10, lines: false },
];

function grayFrom(src, W, H, angle = 0) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = 'high';
  g.translate(W / 2, H / 2);
  g.rotate(angle);
  g.drawImage(src, -W / 2, -H / 2, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return gray;
}

/** Local-mean threshold: copes with shadows and glare. Returns 1 = ink. */
function binarize(gray, W, H, win, C) {
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 1; y <= H; y++) {
    let row = 0;
    for (let x = 1; x <= W; x++) {
      row += gray[(y - 1) * W + x - 1];
      I[y * (W + 1) + x] = I[(y - 1) * (W + 1) + x] + row;
    }
  }
  const r = Math.max(4, Math.round(W / win));
  const bin = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(W, x + r + 1);
      const s = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
      bin[y * W + x] = gray[y * W + x] < s / ((x1 - x0) * (y1 - y0)) - C ? 1 : 0;
    }
  }
  return bin;
}

/** Erase long horizontal/vertical runs (table grid lines). */
function eraseLines(bin, W, H) {
  const hMin = Math.round(W * 0.07);
  const vMin = Math.round(H * 0.09);
  const kill = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let s = -1;
    for (let x = 0; x <= W; x++) {
      const on = x < W && bin[y * W + x];
      if (on && s < 0) s = x;
      if (!on && s >= 0) {
        if (x - s >= hMin) for (let i = s; i < x; i++) kill[y * W + i] = 1;
        s = -1;
      }
    }
  }
  for (let x = 0; x < W; x++) {
    let s = -1;
    for (let y = 0; y <= H; y++) {
      const on = y < H && bin[y * W + x];
      if (on && s < 0) s = y;
      if (!on && s >= 0) {
        if (y - s >= vMin) for (let i = s; i < y; i++) kill[i * W + x] = 1;
        s = -1;
      }
    }
  }
  for (let i = 0; i < W * H; i++) if (kill[i]) bin[i] = 0;
}

/** Skew angle (radians) that makes text rows horizontal: maximise row-profile sharpness. */
function estimateSkew(bin, W, H) {
  const pts = [];
  for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) if (bin[y * W + x]) pts.push(x, y);
  let best = 0;
  let bestScore = -1;
  const off = W;
  const bins = new Float64Array(H + 2 * W);
  for (let deg = -10; deg <= 10; deg += 0.25) {
    const t = Math.tan((deg * Math.PI) / 180);
    bins.fill(0);
    for (let i = 0; i < pts.length; i += 2) bins[Math.round(pts[i + 1] - pts[i] * t) + off]++;
    let score = 0;
    for (let i = 0; i < bins.length; i++) score += bins[i] * bins[i];
    if (score > bestScore) {
      bestScore = score;
      best = deg;
    }
  }
  return (-best * Math.PI) / 180;
}

/**
 * Is this light text on a dark background? Split the brightness histogram in two (Otsu);
 * text is always the minority, so if the bright side is the minority, the text is light.
 * Exported for testing.
 */
export function isLightOnDark(gray) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, Math.round(gray[i])))]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  let bright = 0;
  for (let i = 0; i < gray.length; i++) if (gray[i] > thr) bright++;
  return bright / total < 0.42;
}

/** Straighten + clean the image for OCR. Returns a black-on-white canvas. */
export function cleanForOcr(src, v = OFFLINE_VARIANTS[0]) {
  const W = v.width;
  const H = Math.round((src.height * W) / src.width);
  // White text on a dark background (e.g. black snack bags): flip to dark-on-light first,
  // since the cleanup and Tesseract both expect dark text.
  const first = grayFrom(src, W, H);
  const invert = isLightOnDark(first);
  const gray = (angle) => {
    const g = angle ? grayFrom(src, W, H, angle) : first;
    if (invert) for (let i = 0; i < g.length; i++) g[i] = 255 - g[i];
    return g;
  };
  let bin = binarize(gray(0), W, H, v.win, v.C);
  const angle = estimateSkew(bin, W, H);
  if (Math.abs(angle) > 0.003) bin = binarize(gray(angle), W, H, v.win, v.C);
  if (v.lines) eraseLines(bin, W, H);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const id = g.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const p = bin[i] ? 0 : 255;
    id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = p;
    id.data[i * 4 + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  return c;
}

const linesOf = (data) => (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
const box = (b) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 });

/**
 * Read a label offline (free, on-device). If the numbers don't add up, it automatically
 * tries one more cleanup setting and keeps the better result. `attempt` lets Retry
 * continue with settings not yet tried. Unreadable values are left blank, never guessed.
 */
export async function scanOffline(canvas, { attempt = 0, onStatus, autoTries = 2 } = {}) {
  let best = null;
  let next = attempt;
  for (let i = 0; i < autoTries; i++) {
    const prefix = i ? 'Second try: ' : '';
    const r = await readOnce(canvas, next, (m) => onStatus?.(prefix + m));
    next++;
    const score = (x) => (x.energyOk ? 10 : 0) + x.found;
    if (!best || score(r) > score(best)) best = r;
    if (best.energyOk) break;
  }
  return { ...best, nextAttempt: next };
}

async function readOnce(canvas, attempt, onStatus) {
  onStatus?.('Loading offline reader…');
  await loadScript(TESSERACT_URL);
  const variant = OFFLINE_VARIANTS[attempt % OFFLINE_VARIANTS.length];
  onStatus?.('Cleaning up the photo…');
  await new Promise((r) => setTimeout(r, 30)); // let the status paint
  const clean = cleanForOcr(canvas, variant);
  const W = clean.width;
  const H = clean.height;

  onStatus?.('Finding the rows…');
  const heb = await getWorker('heb');
  await heb.setParameters({ tessedit_pageseg_mode: '4' });
  const hebData = (await heb.recognize(clean, {}, { blocks: true, text: true })).data;

  onStatus?.('Reading numbers…');
  const eng = await getWorker('eng');
  const engWords = [];
  await eng.setParameters({ tessedit_char_whitelist: '' });
  for (const psm of ['11', '4']) {
    await eng.setParameters({ tessedit_pageseg_mode: psm });
    const d = (await eng.recognize(clean, {}, { blocks: true })).data;
    for (const l of linesOf(d)) for (const w of l.words) engWords.push({ text: w.text, bbox: box(w.bbox) });
  }

  const hebLines = linesOf(hebData).map((l) => ({
    text: l.text,
    bbox: box(l.bbox),
    words: l.words.map((w) => ({ text: w.text, bbox: box(w.bbox) })),
  }));
  let layout = parseLabel(hebLines, engWords, W, H);

  // Second look at row names: if a target row is missing, re-read each unnamed row's Hebrew
  // as a single line (much more accurate than whole-page reading) and classify it again.
  const wanted = ['kcal', 'protein', 'carbs', 'fat'];
  if (wanted.some((k) => !layout.targets[k]) && layout.colX != null) {
    onStatus?.('Double-checking row names…');
    await heb.setParameters({ tessedit_pageseg_mode: '7' });
    let changed = false;
    const left = Math.min(W - 20, layout.colX + W * 0.06);
    const found = new Set(Object.keys(layout.targets));
    for (const a of layout.anchors) {
      if (a.key) continue;
      if (wanted.every((k) => found.has(k))) break;
      // Try the row band as placed, then nudged up/down (rows near a border often read empty),
      // single-line mode first, then block mode.
      const tries = [[0, '7'], [-0.2, '7'], [0.2, '7'], [0, '6']];
      for (const [shift, psm] of tries) {
        const top = Math.max(0, a.cy + shift * layout.rowH - layout.rowH * 0.45);
        const height = Math.min(layout.rowH * 0.9, H - top);
        if (height < 10) continue;
        const rect = { left: Math.round(left), top: Math.round(top), width: Math.round(W - left), height: Math.round(height) };
        await heb.setParameters({ tessedit_pageseg_mode: psm });
        const text = (await heb.recognize(clean, { rectangle: rect })).data.text.replace(/\s+/g, ' ').trim();
        const words = text.split(' ').filter((t) => (t.match(/[א-ת]/g) || []).length >= 3);
        if (!words.length) continue;
        const bbox = { x0: a.x0, x1: a.x0 + 1, y0: a.cy - 1, y1: a.cy + 1 };
        const { key } = classifyRow(words.map((t) => ({ text: t, bbox })));
        if (key && !found.has(key)) {
          // Replace that line's words with the clearer reading (keeping its position).
          hebLines[a.lineIndex] = { ...hebLines[a.lineIndex], words: words.map((t) => ({ text: t, bbox })) };
          found.add(key);
          changed = true;
        }
        break; // got readable Hebrew for this row: done with it, whether or not it's a target
      }
    }
    if (changed) layout = parseLabel(hebLines, engWords, W, H);
  }

  // Every reading per field is kept; the calorie check picks the consistent combination.
  const readings = {};
  for (const [k, n] of Object.entries(layout.picked)) readings[k] = [{ v: n.v, dot: n.dot }];

  // Second look: read every row's slice of the number column as a single digits-only line.
  // Target rows feed the readings; all rows feed the tap-to-fill chips (top to bottom).
  const rowNums = []; // { cy, key, n }
  // Ink map of the cleaned image (1 = black), for the decimal-point hunter.
  const px = clean.getContext('2d').getImageData(0, 0, W, H).data;
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = px[i * 4] < 128 ? 1 : 0;
  if (layout.colX != null) {
    onStatus?.('Double-checking each row…');
    await eng.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789.,' });
    try {
      for (const a of layout.anchors) {
        const key = a.key && layout.targets[a.key] === a ? a.key : null;
        const left = Math.max(0, layout.colX - W * 0.11);
        const right = Math.min(a.x0 - 5, layout.colX + W * 0.11, W);
        if (right - left < 20) continue;
        // Centre the band on the actual line of ink in the number column nearest this row
        // (the Hebrew word's position can be off by part of a row); fall back to the estimate.
        // Two bands: the line of ink actually found nearest this row, and the band estimated
        // from the Hebrew word's position. Each works on labels where the other misses.
        const guess = a.cy - layout.offset;
        const bands = [];
        const found = numberBand(ink, W, H, Math.round(left), Math.round(right), guess, layout.rowH);
        if (found) bands.push(found);
        const eh = layout.rowH * 0.85;
        if (!found || Math.abs(found.top + found.height / 2 - guess) > eh * 0.15) bands.push({ top: guess - eh / 2, height: eh });
        // Three reading modes (single line, single word, raw line) per band. Lone or slanted
        // digits often read right in only one of them. Target rows keep every distinct reading
        // and let the calorie check choose; other rows (chips) take the first one.
        let first = null;
        const tries = [];
        for (const bd of bands) {
          const top = Math.max(0, bd.top);
          const height = Math.min(bd.height, H - top);
          if (height < 10) continue;
          const rect = { left: Math.round(left), top: Math.round(top), width: Math.round(right - left), height: Math.round(height) };
          for (const psm of ['7', '8', '13']) tries.push([rect, psm]);
        }
        for (const [rect, psm] of tries) {
          if (first && !key) break;
          await eng.setParameters({ tessedit_pageseg_mode: psm });
          const data = (await eng.recognize(clean, { rectangle: rect }, { blocks: true, text: true })).data;
          let n = parseNumber(data.text);
          if (!n) continue;
          if (!n.dot && key !== 'kcal' && /^0\d+$/.test(n.s)) {
            // "05" / "02": a number never starts with 0 unless it's 0.something whose dot was lost.
            if (key) addReading(readings, key, n);
            const t = '0.' + n.s.slice(1);
            n = { v: Number(t), dot: true, s: t };
          }
          if (!n.dot && key !== 'kcal') {
            // Read without a decimal point: look for a dot between its digits.
            // The dot-less reading stays as a fallback; the calorie check decides between them.
            const symbols = linesOf(data).flatMap((l) => l.words.flatMap((w) => (w.symbols || []).map((s) => ({ text: s.text, bbox: box(s.bbox) }))));
            const dotted = findDecimal(symbols, n, ink, W, H, rect);
            if (dotted) {
              if (key) addReading(readings, key, n);
              n = dotted;
            }
          }
          if (!first) first = n;
          if (key) addReading(readings, key, n);
        }
        if (!first) continue;
        rowNums.push({ cy: a.cy, key, n: first });
      }
    } finally {
      await eng.setParameters({ tessedit_char_whitelist: '' });
    }
  }

  const { values, energyOk } = resolveValues(readings);
  // Chips: each row's number in label order (target rows show the checked value).
  const labelNumbers = rowNums
    .sort((x, y) => x.cy - y.cy)
    .map((r) => (r.key && values[r.key] != null ? values[r.key] : r.n.v))
    .filter((v, i, arr) => i === 0 || v !== arr[i - 1]);
  const fields = ['kcal', 'protein', 'carbs', 'fat'];
  const missing = fields.filter((k) => values[k] == null);
  return {
    name: '',
    basis: /מ\s*["״”“'׳`]{1,2}\s*ל|מיליליטר|\bml\b/i.test(hebData.text) ? '100ml' : '100g',
    per100: Object.fromEntries(fields.map((k) => [k, values[k] ?? ''])),
    found: fields.length - missing.length,
    rowsSeen: Object.keys(layout.targets),
    notes: missing.length
      ? `Couldn't read: ${missing.map(label).join(', ')}. Tap Retry, or type them in.`
      : energyOk
        ? 'The numbers add up (calories match the macros). Give them a quick check.'
        : "Calories don't match the macros, so something may be misread. Check each number, or tap Retry.",
    energyOk,
    engine: 'Offline reader',
    labelNumbers: labelNumbers.length ? labelNumbers : layout.columnNums,
    cleaned: clean, // canvas: what the reader actually looked at (shown on request)
  };
}

const label = (k) => ({ kcal: 'calories', protein: 'protein', carbs: 'carbs', fat: 'fat' }[k]);

/**
 * Decimal-point hunter. Tesseract often drops the small dot in "4.3" on bold/condensed fonts.
 * Works on the cleaned (black/white) image itself rather than Tesseract's letter boxes (which
 * swallow the dot): find the separate ink shapes around the number. Digits are tall shapes; a
 * decimal point is a small, squarish shape sitting on the baseline between two of them. If the
 * tall shapes match the digit count, the dot's position says where the point goes.
 * Returns a dotted reading, or null if there's no single clear dot. Exported for testing.
 */
export function findDecimal(symbols, n, ink, W, H, area) {
  const digitsStr = n.s ?? String(n.v);
  if (!/^\d{2,5}$/.test(digitsStr)) return null;
  // Search area: around Tesseract's digit boxes if it gave any, else the given strip.
  const boxes = symbols.filter((s) => /^\d$/.test(s.text)).map((s) => s.bbox);
  let r = area;
  if (boxes.length) {
    const x0 = Math.min(...boxes.map((b) => b.x0));
    const x1 = Math.max(...boxes.map((b) => b.x1));
    const y0 = Math.min(...boxes.map((b) => b.y0));
    const y1 = Math.max(...boxes.map((b) => b.y1));
    const h = y1 - y0;
    r = { left: x0 - h * 0.4, top: y0 - h * 0.25, width: x1 - x0 + h * 0.8, height: h * 1.5 };
  }
  if (!r) return null;
  const X0 = Math.max(0, Math.floor(r.left));
  const Y0 = Math.max(0, Math.floor(r.top));
  const X1 = Math.min(W - 1, Math.ceil(r.left + r.width));
  const Y1 = Math.min(H - 1, Math.ceil(r.top + r.height));

  // Connected ink shapes (8-neighbour) inside the search area.
  const seen = new Uint8Array((X1 - X0 + 1) * (Y1 - Y0 + 1));
  const idx = (x, y) => (y - Y0) * (X1 - X0 + 1) + (x - X0);
  const shapes = [];
  for (let y = Y0; y <= Y1; y++) {
    for (let x = X0; x <= X1; x++) {
      if (!ink[y * W + x] || seen[idx(x, y)]) continue;
      const s = { x0: x, x1: x, y0: y, y1: y, n: 0 };
      const stack = [x, y];
      seen[idx(x, y)] = 1;
      while (stack.length) {
        const cy = stack.pop();
        const cx = stack.pop();
        s.n++;
        if (cx < s.x0) s.x0 = cx;
        if (cx > s.x1) s.x1 = cx;
        if (cy < s.y0) s.y0 = cy;
        if (cy > s.y1) s.y1 = cy;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < X0 || nx > X1 || ny < Y0 || ny > Y1 || !ink[ny * W + nx] || seen[idx(nx, ny)]) continue;
            seen[idx(nx, ny)] = 1;
            stack.push(nx, ny);
          }
      }
      shapes.push(s);
    }
  }
  const height = (s) => s.y1 - s.y0 + 1;
  const width = (s) => s.x1 - s.x0 + 1;
  const tallest = Math.max(0, ...shapes.map(height));
  if (tallest < 8) return null;
  // Digits: tall shapes. Ignore shapes touching the search-area edge (neighbouring text, lines).
  const digits = shapes.filter((s) => height(s) >= tallest * 0.6).sort((a, b) => a.x0 - b.x0);
  if (digits.length !== digitsStr.length) return null; // shapes don't match the reading: don't guess
  const Hd = median(digits.map(height));
  const baseline = median(digits.map((s) => s.y1));
  const dots = shapes.filter((s) => {
    const cx = (s.x0 + s.x1) / 2;
    return (
      height(s) <= Hd * 0.3 &&
      width(s) <= Hd * 0.35 &&
      height(s) >= Hd * 0.06 &&
      s.n >= Math.max(3, (Hd * 0.06) ** 2) &&
      Math.abs(s.y1 - baseline) <= Hd * 0.15 && // sits on the baseline
      width(s) / height(s) < 2.2 && // squarish, not a dash
      cx > digits[0].x1 && cx < digits[digits.length - 1].x0 // between digits
    );
  });
  if (dots.length !== 1) return null; // none, or ambiguous
  const dcx = (dots[0].x0 + dots[0].x1) / 2;
  const before = digits.filter((d) => (d.x0 + d.x1) / 2 < dcx).length;
  if (before < 1 || before >= digitsStr.length) return null;
  const t = digitsStr.slice(0, before) + '.' + digitsStr.slice(before);
  return { v: Number(t), dot: true, s: t, found: 'dot' };
}

/**
 * Find the line of ink (a number) in the column [left, right] nearest to y = `cy`.
 * Uses the row-by-row ink count; leftover bits of vertical table lines are treated as
 * background. Returns { top, height } with padding, or null.
 */
function numberBand(ink, W, H, left, right, cy, rowH) {
  const y0 = Math.max(0, Math.round(cy - rowH * 1.1));
  const y1 = Math.min(H - 1, Math.round(cy + rowH * 1.1));
  const prof = [];
  for (let y = y0; y <= y1; y++) {
    let c = 0;
    for (let x = left; x < right; x++) c += ink[y * W + x];
    prof.push(c);
  }
  const base = median(prof) ?? 0;
  const thr = base + Math.max(4, (right - left) * 0.012);
  const segs = [];
  let s = -1;
  let gap = 0;
  for (let i = 0; i <= prof.length; i++) {
    const on = i < prof.length && prof[i] > thr;
    if (on) {
      if (s < 0) s = i;
      gap = 0;
    } else if (s >= 0 && ++gap > 3) {
      segs.push([s, i - gap]);
      s = -1;
      gap = 0;
    }
  }
  if (s >= 0) segs.push([s, prof.length - 1]);
  const ok = segs
    .map(([a, b]) => ({ top: y0 + a, bot: y0 + b }))
    // A real number line is shorter than a row; taller means neighbouring rows merged.
    .filter((g) => g.bot - g.top >= rowH * 0.18 && g.bot - g.top <= rowH * 0.8);
  if (!ok.length) return null;
  const best = ok.reduce((p, q) => (Math.abs((q.top + q.bot) / 2 - cy) < Math.abs((p.top + p.bot) / 2 - cy) ? q : p));
  if (Math.abs((best.top + best.bot) / 2 - cy) > rowH * 0.75) return null;
  const pad = (best.bot - best.top) * 0.2 + 4;
  return { top: best.top - pad, height: best.bot - best.top + 2 * pad };
}

/** Add a reading for a field unless the same value (and dot-ness) is already there. */
function addReading(readings, key, n) {
  const list = (readings[key] ||= []);
  if (!list.some((r) => r.v === n.v && r.dot === n.dot)) list.push(n);
}

function parseNumber(text) {
  const toks = String(text).replace(/,/g, '.').match(/\d{1,4}(?:\.\d{1,2})?/g);
  if (!toks) return null;
  const t = toks.find((x) => x.includes('.')) || toks[0];
  return { v: Number(t), dot: t.includes('.'), s: t };
}

/** Default pick when calories can't arbitrate: a dotted reading, else the longest. */
function primary(list) {
  return list.reduce((a, b) => {
    if (b.dot !== a.dot) return b.dot ? b : a;
    return String(b.v).length > String(a.v).length ? b : a;
  });
}

/**
 * Choose values so that calories ≈ 4·protein + 4·carbs + 9·fat. Candidates are every
 * reading of each field, plus decimal-point repairs ("33" → 3.3, "495" → 4.95) for
 * readings without a dot. At most two repairs; the match must be within 10%.
 * Exported for testing.
 */
export function resolveValues(readings) {
  const values = {};
  for (const [k, list] of Object.entries(readings)) if (list?.length) values[k] = primary(list).v;
  // Impossible per 100 g → misread; when the calorie check can't fix it, leave it blank.
  const unresolved = () => {
    // Even without all four values: one macro can't supply more calories than the total.
    // E.g. 60 kcal with protein "33" (=132 kcal) must be 3.3. Only for readings without a dot.
    const per = { protein: 4, carbs: 4, fat: 9 };
    if (values.kcal > 0) {
      for (const k of Object.keys(per)) {
        if (values[k] == null || primary(readings[k]).dot) continue;
        let v = values[k];
        for (let n = 0; n < 2 && v * per[k] > values.kcal * 1.1 && v >= 10; n++) v /= 10;
        values[k] = v * per[k] > values.kcal * 1.1 ? undefined : round2(v);
        if (values[k] === undefined) delete values[k];
      }
    }
    for (const k of Object.keys(values)) if (values[k] > (k === 'kcal' ? 900 : 100)) delete values[k];
    return { values, energyOk: false };
  };
  const fields = ['kcal', 'protein', 'carbs', 'fat'];
  if (!fields.every((k) => values[k] != null)) return unresolved();

  const cands = (k) => {
    const out = [];
    const p = primary(readings[k]);
    for (const r of readings[k]) {
      const alt = r === p ? 0 : 1;
      out.push({ v: r.v, fix: 0, alt });
      if (k !== 'kcal' && !r.dot && r.v >= 10) {
        out.push({ v: r.v / 10, fix: 1, alt });
        out.push({ v: r.v / 100, fix: 1, alt });
      }
      // (Single digits are not shifted: "1" → 0.1 would let rounding on labels pick wrong
      // values. A lost "0." shows up as "05", which the reader already turns into 0.5.)
    }
    return out;
  };
  let best = null;
  for (const K of cands('kcal')) {
    if (!(K.v > 0)) continue;
    for (const P of cands('protein'))
      for (const C of cands('carbs'))
        for (const F of cands('fat')) {
          const fixes = P.fix + C.fix + F.fix;
          if (fixes > 2) continue;
          const raw = Math.abs(4 * P.v + 4 * C.v + 9 * F.v - K.v) / K.v;
          const score = raw + fixes * 0.03 + (K.alt + P.alt + C.alt + F.alt) * 0.005;
          if (!best || score < best.score) best = { K, P, C, F, raw, score };
        }
  }
  if (!best || best.raw > 0.1) return unresolved();
  return {
    values: { kcal: best.K.v, protein: round2(best.P.v), carbs: round2(best.C.v), fat: round2(best.F.v) },
    energyOk: true,
  };
}

// Row names, matched fuzzily: Tesseract often drops or swaps a Hebrew letter
// ("קלוריות" → "קורות", "השומנים" → "השמניום").
const KEYWORDS = {
  kcal: ['אנרגיה', 'קלוריות', 'קקל'],
  fat: ['שומנים', 'השומנים', 'שומן'],
  carbs: ['פחמימות', 'הפחמימות'],
  protein: ['חלבונים', 'חלבון'],
};
// Sub-rows and other rows that must never be mistaken for the targets.
const OTHER_WORDS = ['מתוכם', 'מתוכן', 'רוויות', 'רווי', 'טראנס', 'חומצות', 'כולסטרול', 'נתרן', 'סוכרים', 'סידן', 'סיבים', 'תזונתיים', 'תזונתי', 'סימון', 'ערכים', 'ויטמין', 'ברזל', 'אשלגן', 'כפיות', 'סידן', 'קלציום'];

const FINALS = { 'ם': 'מ', 'ן': 'נ', 'ץ': 'צ', 'ף': 'פ', 'ך': 'כ' };
const normHeb = (s) => s.replace(/[^א-ת]/g, '').replace(/[םןץףך]/g, (c) => FINALS[c]);

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Similarity 0..1 of an OCR'd word to a keyword; also checks pieces of run-together words. */
function similarity(word, key) {
  const w = normHeb(word);
  const k = normHeb(key);
  if (w.length < 3) return 0;
  let best = 1 - lev(w, k) / Math.max(w.length, k.length);
  for (let len = k.length - 1; len <= k.length + 1; len++) {
    if (len < 3 || len >= w.length) continue;
    for (let i = 0; i + len <= w.length; i++) best = Math.max(best, 1 - lev(w.slice(i, i + len), k) / Math.max(len, k.length));
  }
  return best;
}

/** Which row a line of Hebrew words names: { key, at } (key null = some other row). Exported for testing. */
export function classifyRow(words) {
  let target = null;
  let other = 0;
  for (const w of words) {
    for (const o of OTHER_WORDS) other = Math.max(other, similarity(w.text, o));
    for (const [k, list] of Object.entries(KEYWORDS)) {
      for (const kw of list) {
        const s = similarity(w.text, kw);
        if (!target || s > target.s) target = { key: k, s, at: w };
      }
    }
  }
  if (!target || target.s < 0.6 || (other >= 0.75 && other >= target.s)) return { key: null, at: words[0] };
  return { key: target.key, at: target.at };
}

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Pure function: OCR'd Hebrew lines + English word boxes → table layout and first readings.
 * Rows are identified by their Hebrew names, so row order on the label doesn't matter.
 */
export function parseLabel(hebLines, engWords, W, H) {
  // 1. Numbers (strict: only stray bars/dashes may surround the digits; "(0)" is noise from Hebrew text).
  const nums = [];
  for (const w of engWords) {
    const t = w.text.trim().replace(/^[|_\-–:;'"`.]+|[|_\-–:;'"`]+$/g, '').replace(',', '.');
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) continue;
    const n = { v: Number(t), dot: t.includes('.'), cx: (w.bbox.x0 + w.bbox.x1) / 2, cy: (w.bbox.y0 + w.bbox.y1) / 2 };
    const dup = nums.find((m) => Math.abs(m.cx - n.cx) < 40 && Math.abs(m.cy - n.cy) < 25);
    if (!dup) nums.push(n);
    else if (n.dot && !dup.dot) Object.assign(dup, n);
  }

  // 2. Row anchors: every Hebrew line with real words; y from the keyword word when possible.
  const anchors = [];
  hebLines.forEach((line, lineIndex) => {
    const words = line.words.filter((w) => (w.text.match(/[א-ת]/g) || []).length >= 3);
    if (!words.length) return;
    const { key, at } = classifyRow(words);
    anchors.push({ key, lineIndex, cy: (at.bbox.y0 + at.bbox.y1) / 2, x0: at.bbox.x0 });
  });
  anchors.sort((a, b) => a.cy - b.cy);
  const rowH = median(anchors.slice(1).map((a, i) => a.cy - anchors[i].cy).filter((g) => g > 8)) || H / 12;

  // 3. Per-100 column header: a "100" near the top that has numbers lined up below it.
  //    (On some labels "100" is just part of the title sentence, far from the numbers.)
  const header = nums.find(
    (n) => n.v === 100 && n.cy < H * 0.25 && nums.filter((m) => m !== n && m.cy > n.cy && Math.abs(m.cx - n.cx) < W * 0.08).length >= 2,
  );

  // 4. Each number joins its nearest row (numbers sit left of the Hebrew row name).
  const byRow = new Map();
  const offsets = [];
  for (const n of nums) {
    if (n === header) continue;
    let best = null;
    for (const a of anchors) {
      if (n.cx > a.x0 + 10) continue;
      const d = Math.abs(a.cy - n.cy);
      if (!best || d < best.d) best = { a, d };
    }
    if (!best || best.d > rowH * 0.6) continue;
    if (!byRow.has(best.a)) byRow.set(best.a, []);
    byRow.get(best.a).push(n);
    offsets.push(best.a.cy - n.cy);
  }

  // 5. First anchor of each kind wins (total fat comes before its "of which" rows).
  const targets = {};
  for (const a of anchors) if (a.key && !targets[a.key]) targets[a.key] = a;
  // Without a header, the number column is where most row numbers line up.
  let colGuess = header ? header.cx : null;
  if (colGuess == null) {
    const assigned = [...byRow.values()].flat();
    let bestGroup = [];
    for (const n of assigned) {
      const group = assigned.filter((m) => Math.abs(m.cx - n.cx) < W * 0.06);
      if (group.length > bestGroup.length) bestGroup = group;
    }
    if (bestGroup.length >= 3) colGuess = median(bestGroup.map((m) => m.cx));
  }
  // A header can sit off-centre over its column; lined-up numbers give a tight column.
  const colTol = header ? W * 0.15 : W * 0.08;
  const picked = {};
  for (const [key, a] of Object.entries(targets)) {
    const cands = byRow.get(a) || [];
    if (!cands.length) continue;
    const pick =
      colGuess != null
        ? cands.reduce((p, q) => (Math.abs(q.cx - colGuess) < Math.abs(p.cx - colGuess) ? q : p))
        : cands.reduce((p, q) => (q.cx > p.cx ? q : p)); // right-most = first column after the name
    if (colGuess != null && Math.abs(pick.cx - colGuess) > colTol) continue;
    picked[key] = pick;
  }

  // Column x for the row-by-row second look.
  const colX = median(Object.values(picked).map((p) => p.cx)) ?? colGuess;
  // Every number in the column, top to bottom (one per row) — offered as tap-to-fill chips.
  const columnNums =
    colGuess == null
      ? []
      : [...byRow.entries()]
          .sort((x, y) => x[0].cy - y[0].cy)
          .map(([, c]) => c.filter((n) => Math.abs(n.cx - colGuess) < colTol).sort((m, n) => Math.abs(m.cx - colGuess) - Math.abs(n.cx - colGuess))[0])
          .filter(Boolean)
          .map((n) => n.v);
  return { picked, targets, anchors, rowH, offset: median(offsets) ?? 0, colX, columnNums };
}

const round2 = (n) => Math.round(n * 100) / 100;

/** Sanity check: label kcal vs. 4/4/9 estimate. Returns a warning string or ''. */
export function energyCheck(p) {
  const est = p.protein * 4 + p.carbs * 4 + p.fat * 9;
  if (!p.kcal || !est) return '';
  const diff = Math.abs(est - p.kcal) / Math.max(p.kcal, est);
  return diff > 0.2
    ? `Heads-up: macros imply ~${Math.round(est)} kcal but calories say ${p.kcal}. Check the numbers.`
    : '';
}
