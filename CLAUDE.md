# CalTrack: notes for Claude

Mobile calorie and macro tracker, installed on an iPhone 15 Pro Max as a home-screen web app (PWA).
Static files, **no build step**. Everything is stored in the browser's localStorage, and that is the main copy.
The only backend is the optional Claude connector (Netlify Functions + Blobs), off until turned on in Settings.
The user is in Israel and scans Hebrew nutrition labels.

`PLAN.md` has the original design (label scanner, USDA data, ground-beef model). It is older than
this file. Where they disagree, this file is current.

## Working on it

- **Run locally:** `python3 -m http.server 8765` in the repo root, open `http://localhost:8765`.
  The Claude connector needs the functions too: `npx netlify dev`.
- **Deploy:** `netlify.toml` publishes the repo root as-is. `main` is what the user's phone gets.
- **Release checklist (every user-visible change):**
  1. Bump `CACHE` in `sw.js` (`caltrack-vN` → `vN+1`) so installed phones pick up the update.
  2. Add a line to `README.md` for new features.
  3. Commit and push the working branch. In past sessions the user asked for finished features
     to be pushed to `main` too. Confirm that with them in a new session rather than assuming it.
- **Testing:** Playwright + Chromium with `devices['iPhone 15 Pro Max']`. Seed data straight into
  localStorage (`caltrack.log.YYYY-MM-DD`, `caltrack.weights`, …), reload, drive the UI, assert on
  stored values and take screenshots. Use `page.clock.install({ time })` to pin dates (week tab,
  meal-by-time). WebKit isn't installed in the cloud sandbox, so iOS-only Safari bugs can't be
  reproduced there: say so when a fix targets one.
- No tests or linter are committed. Code style: plain ES modules, 2-space indent, small helpers,
  `$`/`$$` query helpers, `esc()` on every interpolated string in HTML templates.

## iPhone / Safari rules (learned the hard way)

- **App shell: the window never scrolls.** `body` is a full-height flex column: `.topbar`, `main`
  (the only scroll container) and `.tabbar`. A `position: fixed` tab bar over a scrolling page got
  stuck mid-screen and sheets opened off-screen on iOS. Don't reintroduce window scrolling. Scroll
  `main` (e.g. `$('main').scrollTop = 0`). `resetPageShift()` undoes iOS keyboard shifts.
- Inputs and selects: font-size ≥ 16px (stops zoom), `appearance: none`, fixed 48px height,
  `min-width: 0` in grids. Native selects and date inputs otherwise size themselves differently.
- SVG elements have no `.hidden` property: use `setAttribute('hidden', '')` / `removeAttribute`.
- `accent-color` doesn't style range sliders on iOS.
- Charts are drawn at the card's real pixel width (no `preserveAspectRatio="none"`, which squashes
  text) and redrawn on resize and when returning to Today.

## Features (as of Dec 2026)

**Today:** date switcher (past and future days), calorie ring and macro bars, **Adjust** (one-day change to calories and macros:
`targetsFor(date)` is the target to use anywhere a day is involved), meals (Breakfast/Lunch/Dinner/Snacks), copy
from another day, **Weight card**:
- kg/lb toggle (stored in kg), change since last weigh-in.
- Trend chart with grid lines, y-axis values and dates. Range chips 7D/14D/30D/90D/6M/1Y/All.
  Tapping the chart shows a bubble with the date and weight of the nearest weigh-in.
- **Carrying**: saved items (phone, wallet…). Tick what's on the scale and it's subtracted.
  `weighIns[date] = { scale, items, time? }` keeps the raw reading. `weights[date]` is body weight.
  New days start unticked.
- **Weigh-in time**: typing a reading for today stamps the current time (retyping restamps it).
  Past days get none until the user adds one. It shows in the card and the chart bubble.

**Planning ahead:** future days work like any other day: entries, Adjust, copy. The weight card is hidden there.
Reopening the app on a new day leaves a future day and returns to Today.

**Eaten or planned:** every entry has `eaten`, ticked with the circle on its row. `isEaten()` / `startsEaten()` in `js/model.js` are the rules: new entries
start unticked, except on past days (nobody plans the past), and nothing on a future day is eaten. The switch at the top of Today (`settings.dayView`)
picks Eaten or All entries for the ring, macros and meal totals. The Week tab always uses eaten. Future days have no ticks or switch.
`store.stampEaten()` fills in entries from before this existed: past days = eaten, today and later = not.

**Add:** meal picker, search (My Foods, history, bundled USDA SR Legacy), label scan (Claude vision
with the user's own API key, or offline Tesseract), Manual entry, **Quick calories**, Recent,
ground beef card (fat % model), My Foods, Meats & basics.
- **Quick calories:** a calorie number with no macros (drinks). Entries are `basis: 'unit'` with
  zero macros and `kcalOnly: true` (shown as "calories only"). It has drink preset chips, and the
  user's own named items show up as chips.
- **Containers (tare):** `mountTare()` adds a "Container" fold under every grams input (amount
  sheet, manual entry, scan review, ground beef). Ticked containers are subtracted from the typed
  scale reading. It's hidden for ml, units and portions. Ticks start empty each time.
- Macro boxes show the Hebrew label words: Calories (אנרגיה), Protein (חלבונים),
  Carbs (סך הפחמימות), Fat (סך השומנים).

**Week tab:**
- Weekly goal = sum of the counted days' own targets (usual target ± `dayAdjust`). Catch-up is an equal
  shift on every day left, so an adjusted day keeps its change. The checklist of days lets the user drop days
  they didn't log. Past empty days start unticked. Overrides are in `weekInclude`.
- Goes to future weeks. Entries on future days, and unticked ones today, show as "planned" and stay out of Eaten, Left and the
  catch-up number.
- Shows over/under on finished days, and a **catch-up kcal/day** for the days left (today
  included), with a warning when it means more than a 25% cut.
- The week start (Sun/Mon/Sat) is set in Settings. The default is Sunday.

**Settings:**
- **Calories and a gram box per macro**, saved with a button. `addsUp()` in `js/model.js` is the check
  (within 5 kcal), used by Settings, the Adjust sheet (both mount `targetForm()`) and the connector.
  The user asked for this in place of the old linked % sliders.
- Week start, scan engine and API key, scanner learning, backup export/import.

## Claude connector

- **Flow:** the app (`js/sync.js`) keeps an online copy per user. Claude reads and writes it through the MCP server at `/mcp`.
  There are no accounts: turning it on makes a random id + secret on the device, and the user links Claude by typing a
  one-time code from Settings on the OAuth page.
- **`js/ops.js`:** both sides write per-item changes, never whole days, so simultaneous edits merge.
  A new localStorage key does not sync until it is added to `kindOf()`; raise `KEYS_VERSION` in `js/sync.js` with it. Save synced data through `set()` in `store.js`,
  which queues the change. Direct `localStorage` writes are not sent.
- **`js/model.js`** holds the meal, entry and target rules. The app and `netlify/lib/tools.mjs` both use it, so change them there.
- **Never sent:** API key, scan settings, `learn`. **Never exported:** `sync*` keys.
- **Sign-in only redirects to Claude** (fixed list in `oauth.mjs`). Don't loosen it: client ids aren't checked against anything.
- Every Blobs write goes through `update()` in `netlify/lib/data.mjs` (conditional on ETag, with retry).
  The local `BlobsServer` emulator isn't atomic, so parallel-write tests there can lose data that production wouldn't.
- Deploy previews share the site's Blobs store with production, but each app install has its own id.
- `package.json` exists only for `@netlify/blobs`. The two code-based rate limits (api, oauth) are all the free plan allows.

## Data (localStorage, all keys prefixed `caltrack.`)

| Key | Shape |
|---|---|
| `settings` | `{ targets: { kcal, protein, carbs, fat }, apiKey, ocrMode, lastBeefFat, weightUnit, weightRange, weekStart, dayView }` |
| `foods` | My Foods `[{ id, name, basis, per100, portions?, unitName? }]` |
| `log.YYYY-MM-DD` | entries `[{ id, time, meal, name, per100, basis, unit, grams, portion?, qty?, unitName?, kcalOnly?, eaten, kcal, protein, carbs, fat }]` (`grams` = g, ml or unit count) |
| `weights` | `{ date: kg }` body weight (after carried items) |
| `weighIns` | `{ date: { scale: kg, items: [{ id, name, kg }], time? } }` (`time` = local `HH:MM`; missing on older days) |
| `carryItems` | `[{ id, name, kg }]` |
| `containers` | `[{ id, name, g }]` |
| `dayAdjust` | `{ date: ±kcal }` change vs the usual target (missing = none). WHOOP could write here later |
| `dayTargets` | `{ date: { kcal, protein, carbs, fat } }` a day with its own macros. Wins over `dayAdjust`; a date is only in one of them |
| `weekInclude` | `{ date: true \| false }` (missing = automatic) |
| `learn` | scanner corrections |
| `sync`, `syncQueue`, `syncInflight` | Claude connector: `{ id, secret, rev, keys }`, changes to send, changes being sent |

Export/import copies every `caltrack.*` key except the API key and the `sync*` keys.

## Open items and ideas

- **WHOOP integration (proposed, not started).** WHOOP has an official OAuth API (cycles with
  calories burned, strain, recovery, sleep, workouts). It needs one Netlify Function to hold the
  client secret and proxy calls, because the browser can't keep the secret and likely can't call
  the API directly. The user would register an app at developer.whoop.com and put the client
  ID/secret in Netlify environment variables. Still waiting on the user to choose: show burned
  calories only, or also raise the daily target. Apple Health isn't an option: a web app can't
  read HealthKit.
- Option offered, not built: have Today's ring use the Week tab's adjusted (catch-up) target.
- The Container section in the **scan review** sheet is untested end-to-end: it needs a real
  label photo. Same component as the tested sheets.
- The iPhone scrolling fix (Dec 22) was verified in Chromium only. Ask the user whether it's fixed on
  the phone.
