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
- **Offline:** free, runs on the phone (Tesseract OCR). It works on clear, flat, well-lit labels, but expect blanks or misreads on curved packaging.

Either way you confirm the numbers before anything is saved. Every scanned product is kept in **My Foods**, so you scan each product once.

See `PLAN.md` for the design and data sources.
