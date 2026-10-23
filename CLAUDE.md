# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Shared rules (copied from `coco-hq/CLAUDE.md`; edit it there, then copy it to every repo)

- Read `coco-hq/CLAUDE.md` and `coco-hq/NOW.md` first; `NOW.md` decides what to work on. Record decisions and next steps in coco-hq (small commits to `main`, pull first).
- Be concise with Michael: short bullets, a recommendation instead of a survey. End each answer with a short "Siguientes pasos" list.
- Estimate effort as Claude Code doing all the work; list separately what only Michael can do (accounts, payments, a real phone, his Mac).
- Code changes go through PRs. Run the specs for what you changed before the PR; CI runs the full suite.
- Keep the webapp and the Chrome extension in sync: an interface change in one goes in the other too, unless it doesn't make sense there (say why).
- Deploys: Railway redeploys the API on every push to `main`; the webapp only ships via `./bin/deploy` from Michael's Mac. Ask before large refactors, schema or dependency changes, or deleting code.

## What this is

"Coco Capture": a Chrome extension (Manifest V3, plain JS, no dependencies, no build step). Select a word on any page → AI Dictionary popover → add it to your list or deck. It's the capture shortcut for the webapp's `/ai-dictionary`, not a replacement. `README.md` (Spanish) has the file-by-file design, the endpoints it calls, and known gaps; keep it up to date when those change.

## Commands

```bash
# Load: chrome://extensions → Developer mode → Load unpacked → this folder
# After editing: ↻ on the extension in chrome://extensions, then reload the tab
# Syntax check (there are no tests; this is the "specs" step before a PR)
for f in background.js content.js render.js popup.js; do node --check "$f"; done
```

For local testing, set "Servidores" to `http://localhost:3001` (API) and `http://localhost:3000` (webapp) **before** logging in. A new API host also needs adding to `host_permissions` in `manifest.json`.

Clicking through the UI needs a real Chrome with the extension loaded, which Claude can't do in a cloud session: list it as a step for Michael.

## Keeping it in sync with the webapp

`render.js` is the plain-JS twin of the webapp's `src/Components/AiDictionary/ResultView` (and its pieces). It's shared by the page popover (`content.js`) and the toolbar popup (`popup.js`). When the result's content, order, labels or buttons change in one, change the other in the same task.

## Releases

Bump `version` in `manifest.json` for each Chrome Web Store upload. Michael owns the developer account, screenshots and submission.
