# CalTrack — Plan

> Original design doc. For the current feature set, data model and working notes, see `CLAUDE.md`.

A mobile-first web app (installable to the home screen) that logs calories and macros
(protein / carbs / fat) per day. No backend, no build step: static files, data stored on the device.

## 1. Goals
1. **Scan an Israeli nutrition label** (ערכים תזונתיים ל-100 גרם) with the phone camera,
   extract per-100 g values, let the user confirm/correct them, enter grams eaten, log it.
2. **Built-in meats** with hard-coded USDA FoodData Central values (no label needed).
3. **Ground beef with a fat-% input** — macros recompute live from the fat percentage.
4. Daily totals vs. user-set targets; history of past days.

## 2. Architecture
| File | Role |
|---|---|
| `index.html` | App shell, three tabs: Today · Add · Settings |
| `styles.css` | Mobile-first styles, light/dark, safe-area insets |
| `js/app.js` | UI, state, rendering, event wiring |
| `js/store.js` | localStorage persistence (log by date, saved foods, settings) |
| `js/foods.js` | Hard-coded USDA reference foods + ground-beef fat-% model |
| `js/scan.js` | Image resize → label extraction (Claude vision, or offline Tesseract fallback) → Hebrew label parser |
| `manifest.webmanifest`, `sw.js`, `icon.svg` | PWA install + offline shell |

## 3. Label scanning
- Capture: `<input type="file" accept="image/*" capture="environment">` (works on iOS/Android, no permissions code).
- Resize client-side to ≤1568 px long edge, JPEG — keeps API cost/latency low.
- **Primary: Claude vision** (`claude-opus-5-5`, official `@anthropic-ai/sdk` loaded as an ES module from a CDN,
  `dangerouslyAllowBrowser` — acceptable because the key is the user's own and lives only on their device).
  Structured output (`output_config.format` JSON schema) returns
  `{name, basis:"100g"|"100ml", kcal, protein, carbs, fat, sugar?, fiber?, sodium?, confidence}`.
  Prompt explains the Israeli label layout (per-100 g column vs. per-serving column, Hebrew terms).
  Server-side refusal fallback enabled (`fallbacks: "default"`).
- **Crop step first**: the user drags four dots onto the table's corners (Hebrew names + numbers, not the Arabic). Any four-sided shape works; the app flattens it into a straight-on rectangle, correcting angled photos.
- **Single-value decimal check**: even with blanks, a macro that alone would exceed the calories (e.g. protein 33 at 60 kcal) is corrected (3.3) or left blank.
- **"Show what the reader saw"** on result screens displays the cleaned image, for diagnosing failed reads.
- **Offline (free): Tesseract.js**, fully on-device after a one-time ~15 MB download.
  1. Cleanup: straighten (skew estimated from the row profile), local black/white threshold (handles
     glare and shadow), erase table grid lines.
  2. Hebrew pass finds the rows *by name* (אנרגיה, סך השומנים, סך הפחמימות, חלבונים; skips מתוכם / רוויות /
     טראנס / סוכרים / נתרן…), so row order on the label doesn't matter.
  3. English passes read the numbers; each joins its nearest row; per-100 column = under the "100" header.
  4. Second look: each target row's slice of the number column is re-read as one digits-only line.
  5. Calorie check (kcal ≈ 4P + 4C + 9F) picks among the readings and repairs dropped decimal points
     ("33" → 3.3), max two repairs, within 10%. If nothing fits, it tries the next cleanup setting automatically.
     Values it can't place are left blank, never guessed.
- **Retry / Cancel everywhere**: the failure screen and review screen offer Retry (next cleanup setting, or
  Claude again), Re-crop, Type values in, and Cancel (nothing is logged).
- **Review step is mandatory**: extracted per-100 g values are editable before saving.
- Scanned products are saved to **My Foods** so the same product is never scanned twice.

## 4. Built-in foods (USDA FoodData Central, SR Legacy, per 100 g)
| Food | kcal | P | C | F |
|---|---|---|---|---|
| Chicken thigh, meat only, raw | 121 | 19.66 | 0 | 4.12 |
| Chicken thigh, meat only, roasted | 179 | 24.76 | 0 | 8.15 |
| Chicken breast, meat only, raw | 120 | 22.50 | 0 | 2.62 |
| Chicken breast, meat only, roasted | 165 | 31.02 | 0 | 3.57 |
| Egg, whole, raw | 143 | 12.56 | 0.72 | 9.51 |

**Ground beef (raw)** — USDA raw entries 95/5 … 70/30 are linear in fat %:
`fat = F`, `protein = 22.82 − 0.282·F`, `kcal = 98 + 7.8·F`, carbs 0.
Checks: 5% → 137 kcal/21.4 P · 15% → 215/18.6 · 20% → 254/17.2 · 30% → 332/14.4 (matches USDA).
**Ground beef (cooked, pan-browned)** — piecewise interpolation between USDA anchors
93/7 (209 kcal, 28.9 P, 9.5 F) and 70/30 (270, 25.6, 17.9), clamped; flagged as approximate
(rendered fat varies). The UI recommends weighing raw.

## 5. Data model (localStorage)
- `caltrack.settings` → `{targets:{kcal,protein,carbs,fat}, apiKey, ocrMode, lastBeefFat}`
- `caltrack.foods` → My Foods `[{id, name, basis: '100g'|'100ml'|'unit', per100, portions?: [[label, grams]], unitName?}]`.
  `per100` holds values per the basis (per 1 unit when basis is `unit`).
- `caltrack.log.YYYY-MM-DD` → `[{id, time, meal, name, per100, basis, unit:'g'|'ml'|'unit', grams, portion?, qty?, kcal, protein, carbs, fat}]`.
  `grams` is the base amount (g, ml, or number of units). Entries are self-contained, so copies are independent.
  Old entries without `meal` are placed by time of day; old quick-adds without `per100` become "1 serving".
- `caltrack.learn` → scanner corrections `{scans:[{read, final, name, nums}], digits:{'8>3':n}, shifts:{'fat/10':n}}`.
- Export/import JSON backup in Settings (API key never exported).

## 6. UI
- **Today**: date switcher, calorie ring + macro bars, entries grouped into Breakfast / Lunch / Dinner / Snacks with
  per-meal totals and "+ Add". On past days each meal has "Copy to today". "Copy from another day" copies single
  items or whole meals into the viewed day (optionally into a different meal). Tap an entry to change amount, meal,
  or values, copy it to today, or delete it.
- **Add**: meal picker · search box (My Foods + everything logged before + built-ins, then the bundled USDA list) ·
  Scan label · Recent · ground-beef card · My Foods · Meats & basics · Manual entry.
  Amounts can be grams/ml or a portion ("2 × medium apple, 364 g") or units for per-unit foods.
- **Manual entry**: values per 100 g, 100 ml, or 1 whole unit; optional unit name/weight; optional save to My Foods.
- **Settings**: targets, Claude API key, scan mode, scanner learning (stats + forget), backup, data sources.

## 6b. Food search (free, offline)
`data/usda-sr.json` is the whole USDA SR Legacy database (7,283 foods after dropping baby/branded/QC categories;
kcal/protein/carbs/fat per 100 g + household portions), built by `tools/build_usda.py` from the official CSV
download. 863 KB (≈170 KB gzipped), fetched on first search and cached by the service worker. The live FDC API
was not used: it needs a key, DEMO_KEY allows ~10–30 requests/hour, and it was returning 502s when tested.

## 6c. Learning from corrections
Not reinforcement learning or model training: Tesseract can't be retrained in the browser. Instead, each saved scan
stores what was read vs. what the user saved. Next scan: (1) same product, by ≥3 matching values or by the set of
numbers in the label's number column, → fill in the saved values (with "Use what was read instead"); (2) if the
calories don't add up, try digit swaps / decimal shifts the user has corrected at least twice.

## 7. Verification (done)
- Beef model vs. USDA raw 95/5…70/30: within 1 kcal and 0.1 g protein at every point.
- Offline OCR on a rendered Hebrew label: 105 kcal / 11 P / 3.5 C / 5 F (correct per-100 g column, not per-serving).
- Offline OCR on a real Tnuva milk photo (new-format row order, Arabic column, tilt): 60 / 3.3 / 4.95 / 3, on first read and on Retry.
- Puppeteer at 390×844: scan → review → log → My Foods → Today totals; beef/built-in/manual logging; no console errors.
- Features (puppeteer 390×844): USDA search "apple" → 2 × medium = 364 g / 189 kcal; manual per-unit bar ×2 saved
  to My Foods; history search finds yesterday's rice with last amount; copy yesterday's lunch into Dinner and edit a
  copy without changing the original; legacy entry edit; learning: second scan of a corrected label refills the
  corrected values; repeated 8→3 fix applied when calories don't add up. No console errors.
- Claude path: SDK loads from CDN in the browser, bad key shows "Claude rejected the API key" and offers offline/manual.

## 8. Run / deploy
- Local: `python3 -m http.server 8000` → open `http://<mac-ip>:8000` on the phone (same Wi-Fi).
- Permanent: drag the folder onto Netlify Drop / GitHub Pages (HTTPS enables offline install).
