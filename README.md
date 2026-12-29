# CalTrack

**A calorie and macro tracker that reads Israeli nutrition labels from a photo.**

Israeli nutrition labels are in Hebrew, with a per-100 g column laid out differently from US labels. Point your phone at a label, and CalTrack pulls out the per-100 g calories, protein, carbs and fat, checks that the numbers add up, and logs them. It's an installable web app (PWA) that runs in the browser, and your data stays on your phone unless you turn on the optional Claude connector.

**[Try it live](https://caltrack83.netlify.app)** (made for a phone screen).

![CalTrack: marking a label for scanning, the daily view, and the weekly budget](docs/images/screens.png)

_Screens show sample data._

## Highlights

- **Two ways to read a label.** Claude vision with structured JSON output reads Hebrew labels reliably for about 1 cent per scan. A free, fully offline path runs Tesseract.js on the phone.
- **An image pipeline for messy photos.** You drag four corners onto the table, and the app flattens it into a straight-on rectangle. It then straightens skew, thresholds out glare and shadow, and erases grid lines before OCR.
- **Finds rows by their Hebrew names** (אנרגיה, חלבונים, סך הפחמימות, סך השומנים), so row order on the label doesn't matter.
- **Validates its own output.** A calorie check (kcal ≈ 4P + 4C + 9F) picks between candidate readings and repairs dropped decimal points ("33" becomes 3.3). It leaves a value blank rather than guess.
- **Learns from your corrections.** It remembers what it misread and what you saved. Scanning the same product again fills in your fixes, and digit swaps you've corrected before are tried automatically.
- **7,000+ foods offline.** The full USDA SR Legacy database is bundled as JSON, built from USDA's CSV export by a Python script (`tools/build_usda.py`). Search needs no API and no connection.
- **Daily, weekly and weight tracking.** Macro targets that always sum to your calorie goal, a weekly calorie budget that tells you what to eat for the rest of the week, and a weight log with trend lines and a 7-day average.
- **A Claude connector.** An optional remote MCP server lets you tell Claude what you ate and have it logged. The phone still works offline: both sides send per-item changes, so edits made at the same time are merged.

## Tech

Vanilla JavaScript (ES modules), HTML and CSS, with no framework and no build step. localStorage for data, a service worker for offline use, Tesseract.js for on-device OCR, the Anthropic API for vision, and Python for the data build. Netlify Functions and Netlify Blobs for the optional connector. Deployed on Netlify. About 3,700 lines of JS and Python.

## Project layout

| File | What it does |
| --- | --- |
| `js/app.js` | UI, state and rendering |
| `js/scan.js` | Image cleanup, label extraction (Claude or Tesseract) and the Hebrew label parser |
| `js/learn.js` | Remembers corrections and applies them to later scans |
| `js/search.js` | Search across saved foods, history and the USDA database |
| `js/foods.js` | Built-in reference foods, including a ground-beef fat-% model |
| `js/store.js` | localStorage persistence |
| `js/model.js` | Meal, entry and target rules shared by the app and the connector |
| `js/ops.js`, `js/sync.js` | Per-item changes, and sending them to the online copy |
| `netlify/functions/` | The connector: sync API, sign-in (OAuth) and MCP server |
| `netlify/lib/` | Online storage and the tools Claude can use |
| `tools/build_usda.py` | Builds `data/usda-sr.json` from the USDA CSV download |
| `PLAN.md` | Full design notes and data sources |

---

**Using the app**

Mobile web app for tracking calories and macros. It runs in the browser, and data stays on your phone unless you turn on the Claude connector.

## Run it locally
**Quick test on your phone (same Wi-Fi):**
```
cd ~/Developer/CalTrack
python3 -m http.server 8000
```
Then open `http://<your-mac-ip>:8000` on the phone. Find the IP with `ipconfig getifaddr en0`.

**Permanent (recommended):** connect the repo to Netlify. (Any static host works too, without the Claude connector.)
Open the HTTPS URL in Safari, then Share → **Add to Home Screen**. It then works like an app and opens offline.

## Claude connector
Ask Claude things like "log two eggs and a coffee for breakfast", "move yesterday's lunch to today" or "add 300 calories to today's target".

1. In CalTrack, open **Settings → Claude connector** and tap **Turn on**, then **Get a connect code**.
2. In Claude, add a custom connector with the address shown (`https://<your-site>/mcp`) and connect.
3. Type the code on the page that opens.

Claude can read your days, search foods, log, change, copy and delete entries, edit My Foods, set the calories and macros of the usual goal or of one day, and log weight. Changes show up in the app when it is open and online.

It's off by default. Turning it on keeps a copy of your meals, foods, targets and weights in the site's Netlify Blobs storage. The API key and scanner corrections are never sent. **Disconnect Claude** ends its access, and **Turn off and delete online copy** removes the copy. The log on your phone stays either way.

To run the connector locally, use `npx netlify dev`.

## Label scanning
- **Claude (recommended):** paste an API key from https://console.anthropic.com in Settings. It reads Hebrew labels reliably for about 1¢ per scan. The key stays on this device.
- **Offline (free):** runs on the phone. Crop tightly to the table; it finds rows by their Hebrew names and checks calories against the macros. Glare, steep angles or curved cartons can still cause blanks, so use Retry, Re-crop, or type the numbers in.

Either way you confirm the numbers before anything is saved. Every scanned product is kept in **My Foods**, so you scan each product once.

When you fix a scanned number before saving, the app remembers it: the same product fills in your corrected values next time, and misreads you've fixed repeatedly are tried automatically.

## Food search
The search box on **Add** looks through your saved foods, everything you've logged before, and the full USDA SR Legacy database (7,000+ foods), which is bundled in `data/usda-sr.json`. That makes it free with no API key, and it works offline. To rebuild the database, see `tools/build_usda.py`.

## Meals and copying
Entries are grouped into Breakfast / Lunch / Dinner / Snacks. Copy single items or whole meals from any other day, and copies stay editable.

**Planning ahead:** on Today, tap › to go to tomorrow and beyond. Add or copy meals there, and use **Adjust** to change that day's calories in advance. Tap the date to come back to today. When the day arrives, tick each food as you eat it. The Week tab can go to future weeks too. It shows planned calories separately from what you've eaten.

**Eaten or planned:** each food on Today has a circle to tap once you've eaten it. The switch at the top changes the calories, macros and meal totals between **Eaten** (ticked foods only) and **All entries**. New foods start unticked, except on past days, where they start as eaten. The Week tab counts ticked foods only and shows the rest of today and the days ahead as planned.

See `PLAN.md` for the design and data sources.

## Targets
In Settings, type your daily calories and the grams of protein, carbs and fat you want, then tap **Save targets**. The macros have to add up to the calories (protein and carbs count 4 kcal/g, fat 9; up to 5 kcal of rounding is fine). If they don't, the app says how far off they are and offers to change the calories or scale the macros to fit.

**One-day changes:** on Today, tap **Adjust** next to the calories to change that day's calories and macros, for example after a workout. If you only change the calories, the macros scale to match. Other days keep the usual target. It works for future days too. The Week tab uses each day's own target.

## Hebrew label words
The macro boxes on manual entry and scan review show the Hebrew row name in parentheses: Calories (אנרגיה), Protein (חלבונים), Carbs (סך הפחמימות), Fat (סך השומנים).

## Weight
The **Weight** card on Today logs your body weight for the day you're viewing (use ‹ › to fill in past days). Switch between kg and lb at any time; weights are stored in kg and converted for display. The card shows the change since your last weigh-in, a trend line (pick 7 days, 14 days, 30 days, 90 days, 6 months, 1 year or all time) with the change over that range, and a 7-day average. Tap a point on the chart to see its date and weight. A weight you enter for today also saves the time; tap the time to change it, or to add one to a past day. The chart bubble shows it too. Clear the box to remove that day's weight. Weights are included in Export/Import.

**Carrying:** under the weight box, save things you sometimes weigh in with (phone, wallet, shoes…) and their weight. Tick the ones you have on the scale and type the scale reading. The app saves your body weight with those items taken off, and shows the math under the box. Ticking or unticking later recalculates that day. New days start with nothing ticked. Removing an item does not change days already logged.

## Week
The **Week** tab adds up calories for the week. The weekly goal is your daily calorie target times the days you count, plus or minus any one-day changes. It shows how far over or under you are on finished days, and the kcal/day to eat for the rest of the week (today included) to land on the weekly goal. Untick days you did not log so they are left out. Past days with nothing logged start unticked. Pick the first day of the week in Settings (Sunday by default).

**Containers:** wherever you enter grams (any food, manual entry, scan review, ground beef), open **Container** to save bowls and plates with their empty weight. Tick the ones on the scale and type the full scale reading. The container weight is taken off, and the line under it shows the math. Ticks start empty each time.

**Quick calories:** on Add, tap **+ Quick calories** to log just a calorie number with no macros. It has chips for common drinks (tap a chip again to count another) and a count stepper. Items you name show up as chips next time and in Recent.
