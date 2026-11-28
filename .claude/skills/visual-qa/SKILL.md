---
name: visual-qa
description: Look at the v2 front end the way a visitor would — capture pages with headless Chromium at several viewports and tiers, then read the screenshots. Use after any change to layout, typography, shaders or animation in web/, and before saying a visual change works.
---

# Visual QA for `web/`

Type-checking says nothing about how a page looks. After a visual change, capture it and read the images.

## Loop

1. Make sure the dev server runs: `cd web && pnpm dev --port 3200` (background).
2. Capture with `node scripts/shot.mjs <url> <outDir> [--mobile] [--w n --h n] "<actions>"`. Put `<outDir>` in the session scratchpad, not in the repo.
3. Read the PNGs. Fix what is wrong. Capture again.

Actions are comma-separated and run in order: `wait:<ms>`, `draw` (sweeps the mouse across the page), `move:<x>:<y>`, `click:<x>:<y>`, `scroll:<px>`, `shot:<name>`, `fps`. The script prints console errors and page errors at the end — an empty tail means none.

```bash
node scripts/shot.mjs "http://localhost:3200/?tier=high" "$OUT" \
  "wait:3000,shot:first,draw,wait:500,shot:after-input,scroll:1000,wait:2500,shot:further"
node scripts/shot.mjs "http://localhost:3200/?tier=medium" "$OUT" --mobile \
  "wait:6000,shot:phone"
```

## What to cover

| Axis | Values |
|---|---|
| Viewport | desktop 1440×900 (default), phone 390×844 (`--mobile`), and one wide or short size when layout is fluid |
| Tier | `?tier=high`, `?tier=medium`, `?tier=low` — the low tier is what reduced-motion and GPU-less visitors get |
| State | first paint, after the intro, after interaction (`draw`, `click`), each scrolled section, mid-transition |

## Reading the results honestly

- Headless Chromium renders WebGL in software, at about 10 frames per second. Simulations run in slow motion: wait several seconds before a shot, and expect more ink or less-settled particles than a real GPU shows. Judge composition, legibility, colour and overlap — not speed or quantity.
- A click that does nothing usually means another element sits on top of the target; a positioned section later in the DOM covers an absolutely positioned header.
- Check text over moving backgrounds at its worst moment (ink under copy, bright particles under labels), not only at rest.
- Compare what you see with the "Design rules" in `CLAUDE.md`: a screenshot that could belong to any other site is a failed one, however clean.
- Final sign-off on motion needs a real browser on real hardware: say so when only headless captures were made.
