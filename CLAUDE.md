# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Shared rules

@../coco-hq/CLAUDE.md

The shared rules (talking to Michael, Siguientes pasos, estimating, specs before PR, webapp/extension sync, deploys) live in `coco-hq/CLAUDE.md`, imported above; coco-hq sits next to this repo. If it didn't load, read `../coco-hq/CLAUDE.md` before anything else (in the cloud, add coco-hq to the session).

## What this is

"Coco Capture": a Chrome extension (Manifest V3, plain JS, no dependencies, no build step). Select a word on any page → AI Dictionary popover → add it to your list or deck. It's the capture shortcut for the webapp's `/ai-dictionary`, not a replacement. `README.md` (Spanish) has the file-by-file design, the endpoints it calls, and known gaps; keep it up to date when those change.

## Commands

```bash
# Load: chrome://extensions → Developer mode → Load unpacked → this folder
# After editing: ↻ on the extension in chrome://extensions, then reload the tab
# Before a PR: syntax check, plus the sentence tests if you touched how content.js reads the page
for f in background.js content.js render.js popup.js; do node --check "$f"; done
bin/test   # test/sentence.html in Chromium (needs Playwright; without it, open that file in Chrome)
bin/test-popup   # custom cards in the real popup: loads the extension in Chromium against a fake API (port 3000 must be free)
```

The backend is the `coco` app (Rails 8), which serves the API and the web from one host. For local testing, set both "Servidores" fields to `http://localhost:3000` **before** logging in. A new API host also needs adding to `host_permissions` in `manifest.json`.

`bin/test-popup` drives the popup in a real Chromium with the extension loaded, also in a cloud session: a change to a popup flow gets a test there. How it looks in Michael's Chrome is still a step for him.

## Keeping it in sync with the webapp

`render.js` is the plain-JS twin of the webapp's `src/Components/AiDictionary/ResultView` (and its pieces). It's shared by the page popover (`content.js`) and the toolbar popup (`popup.js`). When the result's content, order, labels or buttons change in one, change the other in the same task.

UI text lives in `_locales/{en,es,fr}/messages.json` (read with `t()` from `render.js`, `data-i18n` in `popup.html`); its twin is `coco/config/locales/{en,es,fr}.yml`. A new string goes in both locales.

## Releases

Every PR that changes what ships (scripts, `popup.html`, `_locales`, `manifest.json`) bumps the patch number in `manifest.json` (0.3.1 → 0.3.2; a visible feature can bump the middle one); a PR that only touches docs or `bin/` doesn't. Skipped numbers are fine; the Web Store only rejects a version already uploaded, and Claude can't see which one that was. Then `bin/package` checks syntax and builds `../coco-capture-<version>.zip` with only the files the extension uses. A new file the extension loads must be added to the list in `bin/package`. Michael owns the developer account, screenshots and submission: upload the zip in the dashboard (Package → Upload new package).
