# CalTrack

Mobile web app for tracking calories and macros. It runs entirely in the browser, and data stays on your phone.

## Run it
**Quick test on your phone (same Wi-Fi):**
```
cd ~/Developer/CalTrack
python3 -m http.server 8000
```
Then open `http://<your-mac-ip>:8000` on the phone. Find the IP with `ipconfig getifaddr en0`.

**Permanent (recommended):** drag this folder onto https://app.netlify.com/drop, or push it to GitHub Pages.
Open the HTTPS URL in Safari, then Share → **Add to Home Screen**. It then works like an app and opens offline.

## Label scanning
- **Claude (recommended):** paste an API key from https://console.anthropic.com in Settings. It reads Hebrew labels reliably for about 1¢ per scan. The key stays on this device.
- **Offline (free):** runs on the phone. Crop tightly to the table; it finds rows by their Hebrew names and checks calories against the macros. Glare, steep angles or curved cartons can still cause blanks, so use Retry, Re-crop, or type the numbers in.

Either way you confirm the numbers before anything is saved. Every scanned product is kept in **My Foods**, so you scan each product once.

When you fix a scanned number before saving, the app remembers it: the same product fills in your corrected values next time, and misreads you've fixed repeatedly are tried automatically.

## Food search
The search box on **Add** looks through your saved foods, everything you've logged before, and the full USDA SR Legacy database (7,000+ foods), which is bundled in `data/usda-sr.json`. That makes it free with no API key, and it works offline. To rebuild the database, see `tools/build_usda.py`.

## Meals and copying
Entries are grouped into Breakfast / Lunch / Dinner / Snacks. Copy single items or whole meals from any other day, and copies stay editable.

**Planning ahead:** on Today, tap › to go to tomorrow and beyond. Add or copy meals there, and use **Adjust** to change that day's calories in advance. Tap the date to come back to today. When the day arrives, planned meals count as eaten, so change or delete anything you didn't have. The Week tab can go to future weeks too. It shows planned calories separately from what you've eaten.

See `PLAN.md` for the design and data sources.

## Targets
In Settings, set daily calories, then use the three sliders to split them between protein, carbs and fat. The split always totals 100%, so the gram targets add up to the calorie target (protein and carbs count 4 kcal/g, fat 9).

**One-day changes:** on Today, tap **Adjust** next to the calories to raise or lower that day's target, for example after a workout. The macro goals scale with it at the same % split. Other days keep the usual target. It works for future days too. The Week tab uses each day's own target.

## Hebrew label words
The macro boxes on manual entry and scan review show the Hebrew row name in parentheses: Calories (אנרגיה), Protein (חלבונים), Carbs (סך הפחמימות), Fat (סך השומנים).

## Weight
The **Weight** card on Today logs your body weight for the day you're viewing (use ‹ › to fill in past days). Switch between kg and lb at any time; weights are stored in kg and converted for display. The card shows the change since your last weigh-in, a trend line (pick 7 days, 14 days, 30 days, 90 days, 6 months, 1 year or all time) with the change over that range, and a 7-day average. Tap a point on the chart to see its date and weight. A weight you enter for today also saves the time; tap the time to change it, or to add one to a past day. The chart bubble shows it too. Clear the box to remove that day's weight. Weights are included in Export/Import.

**Carrying:** under the weight box, save things you sometimes weigh in with (phone, wallet, shoes…) and their weight. Tick the ones you have on the scale and type the scale reading. The app saves your body weight with those items taken off, and shows the math under the box. Ticking or unticking later recalculates that day. New days start with nothing ticked. Removing an item does not change days already logged.

## Week
The **Week** tab adds up calories for the week. The weekly goal is your daily calorie target times the days you count, plus or minus any one-day changes. It shows how far over or under you are on finished days, and the kcal/day to eat for the rest of the week (today included) to land on the weekly goal. Untick days you did not log so they are left out. Past days with nothing logged start unticked. Pick the first day of the week in Settings (Sunday by default).

**Containers:** wherever you enter grams (any food, manual entry, scan review, ground beef), open **Container** to save bowls and plates with their empty weight. Tick the ones on the scale and type the full scale reading. The container weight is taken off, and the line under it shows the math. Ticks start empty each time.

**Quick calories:** on Add, tap **+ Quick calories** to log just a calorie number with no macros. It has chips for common drinks (tap a chip again to count another) and a count stepper. Items you name show up as chips next time and in Recent.
