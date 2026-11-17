// Nutrition-label scanning.
//  - Claude vision (when an API key is set): reads the Israeli label and returns
//    structured per-100 g values.
//  - Offline fallback: Tesseract.js (Hebrew + English) + a regex parser.
// Either way the result goes to an editable review form before anything is saved.

const ANTHROPIC_SDK_URLS = [
  'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.4.0/+esm',
  'https://esm.sh/@anthropic-ai/sdk@1.4.0',
];
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

// ---------- image prep ------------------------------------------------------

/** Downscale to ≤1568 px on the long edge and re-encode as JPEG. */
export async function prepareImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not open that image.'));
      el.src = url;
    });
    const MAX = 1568;
    const ratio = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * ratio);
    const h = Math.round(img.naturalHeight * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    const dataUrl = await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.readAsDataURL(blob);
    });
    return { blob, base64: String(dataUrl).split(',')[1], dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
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
    s.onerror = () => reject(new Error('Could not load the offline OCR engine (needs internet the first time).'));
    document.head.appendChild(s);
  });
}

/** Upscale small images (Tesseract wants ~30px+ glyphs) and convert to grayscale. */
async function ocrCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(3, Math.max(1, 1400 / bmp.width));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

const linesOf = (data) => (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));

/**
 * Two OCR passes: Hebrew (psm 4) finds which row is which; English (psm 4) reads the
 * digits far more reliably. Numbers are assigned to rows by vertical overlap, and the
 * per-100 column is the one under the header containing "100".
 */
export async function scanOffline(blob, onProgress) {
  await loadScript(TESSERACT_URL);
  const canvas = await ocrCanvas(blob);
  const run = async (lang, base) => {
    const w = await window.Tesseract.createWorker(lang, 1, {
      logger: (m) => {
        if (onProgress && m.status === 'recognizing text') onProgress(base + m.progress / 2);
      },
    });
    try {
      await w.setParameters({ tessedit_pageseg_mode: '4', preserve_interword_spaces: '1' });
      return (await w.recognize(canvas, {}, { blocks: true, text: true })).data;
    } finally {
      await w.terminate();
    }
  };
  const heb = await run('heb', 0);
  const eng = await run('eng', 0.5);

  const engWords = linesOf(eng).flatMap((l) => l.words);
  const fromRows = matchRows(
    linesOf(heb).map((l) => ({ text: l.text, bbox: l.bbox })),
    engWords.map((w) => ({ text: w.text, bbox: w.bbox })),
    canvas.width,
  );
  const parsed = {};
  for (const k of ['kcal', 'protein', 'carbs', 'fat']) parsed[k] = fromRows[k] ?? null;
  if (parsed.kcal == null && parsed.protein != null && parsed.carbs != null && parsed.fat != null) {
    parsed.kcal = Math.round(parsed.protein * 4 + parsed.carbs * 4 + parsed.fat * 9);
  }
  const missing = ['kcal', 'protein', 'carbs', 'fat'].filter((k) => parsed[k] == null);
  return {
    name: '',
    basis: /מ"ל|מ״ל/.test(heb.text) || /\bml\b/i.test(eng.text) ? '100ml' : '100g',
    per100: {
      kcal: parsed.kcal ?? '',
      protein: parsed.protein ?? '',
      carbs: parsed.carbs ?? '',
      fat: parsed.fat ?? '',
    },
    notes: missing.length
      ? `Offline scan couldn't read: ${missing.join(', ')}. Please fill them in from the label.`
      : 'Offline scan: check each number against the label.',
    engine: 'Offline OCR',
  };
}

const ROWS = [
  ['kcal', /אנרגי|קלורי|קק"?ל/],
  ['protein', /חלבו/],
  ['carbs', /פחמימ/],
  ['fat', /שומנ|שומן/],
];
const SUB_ROW = /מתוכ|רוו|טראנס|סוכר/;

/** Pure function (testable): Hebrew row lines + English word boxes → per-100 values. */
export function matchRows(hebLines, engWords, width = 1400) {
  const nums = engWords
    .map((w) => ({ ...w, t: w.text.replace(/[()|,]/g, (c) => (c === ',' ? '.' : '')) }))
    .filter((w) => /^\d{1,4}(\.\d{1,2})?$/.test(w.t))
    .map((w) => ({ v: Number(w.t), cx: (w.bbox.x0 + w.bbox.x1) / 2, cy: (w.bbox.y0 + w.bbox.y1) / 2 }));

  // Column x of the per-100 header (a word containing "100" on a header-ish line).
  const header = engWords.find((w) => /100/.test(w.text) && !/^\d{1,4}(\.\d+)?$/.test(w.text.replace(/[(),]/g, '')));
  const headerX = header ? (header.bbox.x0 + header.bbox.x1) / 2 : null;

  const out = {};
  for (const line of hebLines) {
    if (SUB_ROW.test(line.text)) continue;
    const row = ROWS.find(([, re]) => re.test(line.text));
    if (!row || out[row[0]] != null) continue;
    const { y0, y1 } = line.bbox;
    const pad = (y1 - y0) * 0.35;
    const inRow = nums.filter((n) => n.cy >= y0 - pad && n.cy <= y1 + pad);
    if (!inRow.length) continue;
    if (headerX != null) {
      const pick = inRow.reduce((a, b) => (Math.abs(b.cx - headerX) < Math.abs(a.cx - headerX) ? b : a));
      // Too far from the per-100 header → probably the per-serving column; leave blank.
      if (Math.abs(pick.cx - headerX) < width * 0.1) out[row[0]] = pick.v;
    } else {
      out[row[0]] = inRow.reduce((a, b) => (b.cx > a.cx ? b : a)).v; // RTL: first column next to the label
    }
  }
  return out;
}

/** Sanity check: label kcal vs. 4/4/9 estimate. Returns a warning string or ''. */
export function energyCheck(p) {
  const est = p.protein * 4 + p.carbs * 4 + p.fat * 9;
  if (!p.kcal || !est) return '';
  const diff = Math.abs(est - p.kcal) / Math.max(p.kcal, est);
  return diff > 0.2
    ? `Heads-up: macros imply ~${Math.round(est)} kcal but calories say ${p.kcal}. Check the numbers.`
    : '';
}
