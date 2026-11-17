# CalTrack — Plan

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
- **Fallback: Tesseract.js** fully on-device when no API key is set. Two passes: Hebrew finds the
  rows (אנרגיה, חלבונים, פחמימות, שומנים; skips מתוכם sub-rows), English reads the digits (Tesseract's
  Hebrew model misreads numbers). Numbers are matched to rows by vertical position, and the per-100 g
  column is the one under the header containing "100". Values it can't place are left blank, not guessed.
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
- `caltrack.settings` → `{targets:{kcal,protein,carbs,fat}, apiKey, ocrMode}`
- `caltrack.foods` → saved label foods `[{id,name,per100:{kcal,protein,carbs,fat}, basis}]`
- `caltrack.log.YYYY-MM-DD` → `[{id,time,name,grams,kcal,protein,carbs,fat}]` (values pre-computed at log time)
- Export/import JSON backup in Settings.

## 6. UI
- **Today**: date switcher (‹ ›), calorie ring + three macro bars vs. targets, entry list (tap to edit grams / delete).
- **Add**: big "Scan label" button · ground-beef card (fat-% slider + number, raw/cooked, grams, live preview) ·
  built-in meats list · My Foods list · manual entry. Every add path ends in a grams input with live macro preview.
- **Settings**: targets, Claude API key, scan mode, backup export/import, data-source notes.

## 7. Verification (done)
- Beef model vs. USDA raw 95/5…70/30: within 1 kcal and 0.1 g protein at every point.
- Offline OCR on a rendered Hebrew label: 105 kcal / 11 P / 3.5 C / 5 F (correct per-100 g column, not per-serving).
- Puppeteer at 390×844: scan → review → log → My Foods → Today totals; beef/built-in/manual logging; no console errors.
- Claude path: SDK loads from CDN in the browser, bad key shows "Claude rejected the API key" and offers offline/manual.

## 8. Run / deploy
- Local: `python3 -m http.server 8000` → open `http://<mac-ip>:8000` on the phone (same Wi-Fi).
- Permanent: drag the folder onto Netlify Drop / GitHub Pages (HTTPS enables offline install).
