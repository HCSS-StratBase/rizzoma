---
doc_id: rizzoma-wiki-sub-legacy-visual-parity
title: "Legacy Visual Parity — 2026-11-07 Chrome, Blip Edit Mode, and the Pixel-Comparison Tooling"
version: 1.0.0
status: active
owner: Stephan De Spiegeleire (SDS)
last_verified: 2026-11-07
source_branch: feature/native-fractal-port
source_commit: a4d4d583
edges:
  - type: requires
    target: ../subsystems/blb-and-editor-invariants.md
  - type: requires
    target: ../verification/gates-sweeps-and-deployment.md
  - type: elaborates
    target: ../subsystems/native-render-port.md
---

# Legacy Visual Parity — 2026-11-07 Chrome, Blip Edit Mode, and the Pixel-Comparison Tooling

**¶1** □ Between commit `54626e77` (2026-11-06 21:42, the wiki's own binding commit) and `a4d4d583` (2026-11-07 15:37) 21 commits landed on `feature/native-fractal-port`; `git diff --stat 54626e77..HEAD` reports 253 files changed (3,021 insertions, 1,641 deletions), a large share of them legacy sprite images added under `public/s/img/`. Their purpose: make the modern UI match the original Rizzoma's chrome and blip interaction. This page records what changed and where. It was written from the commit list and file reads, not from a fresh visual run.

**¶2** ◇ The handoff entries of 2026-11-07 describe this work as "100% parity". That claim is **not verified by this wiki**; the pixel-gate evidence lives in `screenshots/` and the scripts in §3 are the way to re-check it.

---

## 1. Components touched (`Continuant` — `graph TD`)

```mermaid
graph TD
    APP["RizzomaApp.tsx / main.tsx / RizzomaLayout.tsx (shell)"]
    NAV["NavigationPanel.tsx + .css (left rail, search width)"]
    LIST["RizzomaTopicsList.css (topic rows)"]
    DETAIL["RizzomaTopicDetail.tsx (wave header, title, toolbar)"]
    TIPS["TipsBox.tsx (shortcuts box, new)"]
    RIGHT["RightToolsPanel.tsx + .css (right rail)"]
    BLIP["blip/RizzomaBlip.tsx (edit/read state)"]
    MENU["blip/BlipMenu.tsx (read toolbar + edit ribbon + Done bar)"]
    NATIVE["native/NativeWaveView.tsx + .css (fold buttons, guidelines)"]
    SPRITES["public/s/img/* (legacy sprites, new)"]
    APP --> NAV
    APP --> DETAIL
    APP --> RIGHT
    NAV --> LIST
    NAV --> TIPS
    DETAIL --> BLIP
    BLIP --> MENU
    DETAIL --> NATIVE
    MENU --> SPRITES
    NATIVE --> SPRITES
```

**¶3** □ Blip state lives in `src/client/components/blip/RizzomaBlip.tsx`. All blips start collapsed by default, as in the original (`src/client/components/blip/RizzomaBlip.tsx:339`). Entering edit mode goes through `handleStartEdit` (`src/client/components/blip/RizzomaBlip.tsx:1030`), which a content click also triggers (`src/client/components/blip/RizzomaBlip.tsx:1076`). Commit `25f4f492` fixed a temporal-dead-zone `ReferenceError` on that callback.

**¶4** □ `BlipMenu` (`src/client/components/blip/BlipMenu.tsx:60`) renders the read toolbar, the edit ribbon and the bottom **Done** control, whose title is "Done, switch to read mode (Ctrl+E, Shift+Enter)" (`src/client/components/blip/BlipMenu.tsx:497`).

**¶5** □ `TipsBox` is a new component (`src/client/components/TipsBox.tsx:4`) for the shortcuts box in the left rail, matching the legacy layout (commit `230bca83`).

**¶6** ▷ Per-commit intent, taken from commit subjects only: `0c50a727` fold-button geometry and `plus_minus` sprite; `92746e01` BlipMenu and top chrome; `7b8299aa` wave header, topics list, TipTap paragraph styling; `73cd7a10` search container 301px; `1322eb71` blip edit mode, wave-panel ribbon, bottom done bar, range-selection menu; `597f767c` single clean bullet, click-to-edit, auto-bulleting, hidden blips default; `a4d4d583` auto-bulleting in all view modes.

---

## 2. How a parity change is verified (`Occurrent` — `graph LR`)

```mermaid
graph LR
    EDIT["Edit CSS/TSX"] --> CAP["capture-exact-legacy-viewport.mjs (1119x817 @1.5x)"]
    CAP --> CMP["deep_visual_comparison.py (8 zones)"]
    CMP --> ZOOM["build_zoomed_parity_comparisons.py (4 components)"]
    ZOOM --> SWEEP["visual:sweep -> visual:coverage -> parity:gate"]
    SWEEP --> LIVE["verify-full-parity-live.mjs (live VPS URL)"]
    LIVE --> LOOK["Eyes-on screenshot at 1366 and 1600"]
```

---

## 3. Tooling added or changed

| Script | What it does (from its own header) |
|---|---|
| `scripts/capture-exact-legacy-viewport.mjs` | Playwright capture at viewport 1119x817, device scale 1.5, against the live app URL. |
| `scripts/deep_visual_comparison.py` | Compares legacy vs modern across 8 zones Z1–Z8 (left strip, list header, list rows, wave header toolbar, title/meta, folded BLB outlines, bottom shortcuts box, right tools panel). |
| `scripts/build_zoomed_parity_comparisons.py` | Side-by-side sheets for blip read toolbar, blip edit ribbon, topic header toolbar, topics list row. |
| `scripts/analyze_bullets.py` | Finds dark bullet clusters in the left 70 px strip of a screenshot. |
| `scripts/verify-full-parity-live.mjs` | Playwright run against `https://138-201-62-161.nip.io/?layout=rizzoma`, with goto retries. |
| `scripts/visual-feature-sweep.mjs`, `scripts/handbuild_acceptance.mjs`, `scripts/check-rizzoma-parity-gate.mjs` | Existing gates, edited for the new selectors (commits `478d46c0`, `f3a4365c`, `3de65e73`, `3cfdd07a`). |

**¶7** ◇ Compatibility rule learned in these commits: the sweep tests find buttons by selector, so restyling the chrome must keep the old selectors (commits `478d46c0`, `b8d631ce`, `f3a4365c`).

**¶8** ▷ Not yet recorded here: which of the 240 rows of `RIZZOMA_FEATURES_STATUS.md` changed status, and a post-change `parity:gate` result. Re-run the gate and file the numbers in `log.md`.

---

## 4. 2026-11-08 Structural Forensic Fixes for Discrepancies in Topic Pane

**¶9** □ On 2026-11-08, user review of screenshot `2026-11-08_00-27-53.png` identified 7 critical visual and behavioral discrepancies from the original Rizzoma UI (`original-rizzoma-src/` and `screenshots/260714-legacy-reference-archive/`):
1. **Child Blips Uncollapsed in Topic Root**:
   - *Original CoffeeScript*: `blip/blip_thread.coffee` executes `@initFold(true)`, ensuring all child threads start folded (`isFolded() == true`).
   - *Modern Defect*: In `RizzomaBlip.tsx`, an explicit condition `isTopicRoot ? listChildren.map(...) : ...` bypassed all fold checks and rendered full `<RizzomaBlip>` components for root children, forcing reply inputs, child chrome, and author badges (`[jan] Nov 2026`) into the main viewport.
   - *Fix*: Removed root bypass. All child blips respect `expandedBlips?.has(childBlip.id)`. Unexpanded blips render strictly as collapsed rows (`[+] <label>`).
2. **Elevated Cross/Diamond Bullets**:
   - *Original CSS*: `editor/renderer.coffee` / `static/css/blip.css` used standard `<li>` bullet discs with `BULLETED_LIST_START_PADDING = 22px`.
   - *Modern Defect*: `RizzomaBlip.css` rendered pseudo-element `::before` using Arial unicode character `•` with `top: 0; line-height: 22px;`. Arial's bullet glyph sits high in the em-box, floating 9px above the 22px line height baseline and anti-aliasing into a diamond/cross shape.
   - *Fix*: Replaced unicode glyph with a mathematically centered 5px disc (`width: 5px; height: 5px; border-radius: 50%; background: #333333; position: absolute; left: 5px; top: 9px;`).
3. **Double Markers on Collapsed Rows**:
   - *Modern Defect*: Collapsed blips showed a bullet disc on the left and a fold toggle on the right (`• Title [+]`).
   - *Fix*: Reordered to authentic legacy layout: `[+] Title` on the left, and suppressed `.blip-bullet` entirely on `.blip-collapsed-row`.
4. **Authentic Two-State Toolbar and Bottom Done Bar**:
   - *Original CoffeeScript*: `blip/menu/template.coffee` pairs `.read-only-menu` and `.edit-menu`. The edit ribbon exposes full formatting tools, `is-folded-by-default` toggle, and a green `Done` button (`Ctrl+E`, `Shift+Enter`).
   - *Fix*: Standardized 2-state toolbar in `BlipMenu.tsx`, restored bottom Done bar, and wired `Hidden` toggle to both blips and root topic menu.


## 5. 2026-12-17 Dark theme and the sun/moon toggle (not in the original)

**¶10** □ SDS asked (16 Dec 2026) for a moon and sun toggle on production, immediately left of the topic gear, which sits left of the avatar column. The original rizzoma.com had no dark mode, so this is a deliberate addition, not a parity item. `ThemeToggle` (`src/client/components/ThemeToggle.tsx:28`) is a round icon button (`data-testid="theme-toggle"`, `aria-label`/`title` "Switch to dark mode" or "Switch to light mode", the icon shows the mode a click switches to); it is rendered just before the gear menu (`src/client/components/RizzomaTopicDetail.tsx:2180`). `applyTheme` (`src/client/components/ThemeToggle.tsx:13`) sets `data-theme` on `<html>` and stores the choice in localStorage key `rizzoma-theme`; a `storage` listener (`src/client/components/ThemeToggle.tsx:38`) keeps other tabs in step. `public/theme-init.js` runs as a blocking script in `<head>` of `src/client/index.html` and `src/client/settings.html` (an external file, because the CSP has no inline scripts), so the first paint already has the saved or `prefers-color-scheme` theme.

**¶11** □ Since release f744bae4 (17 Dec 2026; live as 9c9070dd with the notice-contrast follow-up) the dark theme is a designed house-navy palette (RUBASE_WEB_STANDARD H2 tokens), replacing the first version's filter inversion. Tokens sit on `html[data-theme='dark']` (`src/client/styles/theme.css:16`): page #0d1f3c, panels #1a3761, raised #23467a, text #e8edf3, secondary #a9bfd4 and #82a0bc, gold #dbad50 for the caret, selection, focus ring, the selected topic row (`src/client/styles/theme.css:64`), the active rail tab and the edit ribbon. Every other colour comes from a generated stylesheet: `scripts/gen-dark-theme.mjs` (`generate`, `scripts/gen-dark-theme.mjs:206`) walks all client stylesheets and emits a colour-only twin of each rule scoped to `html[data-theme='dark']` in `src/client/styles/theme-dark.generated.css`; neutral and slate surfaces map onto the navy ramp by luminance (`mapBackground`, `scripts/gen-dark-theme.mjs:101`), the bright Rizzoma blue becomes #2b5590, and text is lifted to at least 4.5:1 on the panel (`mapText`, `scripts/gen-dark-theme.mjs:115`). Dark legacy sprite icons get a hue-preserving light filter and the colours under that filter are written as pre-images (`spritePreimage`, `scripts/gen-dark-theme.mjs:165`); the [+] markers (`plus_minus.png`) and the green Next button keep their colours. After changing any stylesheet run `node scripts/gen-dark-theme.mjs`; `src/tests/client.themeDarkPalette.test.ts` fails when the generated file is stale or a selector escapes the dark scope, so light mode cannot change. Measured live in dark (1366 and 390 px): body text 10.1:1, toolbar 8.0:1, links 8.8:1, calendar notice 8.85:1. Evidence: releases f744bae4 and 9c9070dd each passed all nine release suites with parity:gate (23 composites read and pixel-compared with the previous release: light mode unchanged); `scripts/theme-capture.mjs` captures light, dark, dark after reload, the gear menu, the share dialog and edit mode at 1366 and 390 px and prints a WCAG contrast report. Not themed by design: the toggle exists only in the topic toolbar (the sign-in page and the settings page follow the saved choice but have no button).

## 6. 2026-12-18 Mind map behaves like rizzoma.com

**¶12** □ SDS asked (18 Dec 2026) whether the mind map was right; topic AICA (254 blips) was captured in both apps at every expansion step. The map of release 998a8e65 opened all 254 cards at once, cut every card to about three lines in short mode (`max-height: 3.8em`, so the AICA root lost "Research design" and "Progress"), had one toggle per card, put children in creation order and showed no green [+] for unread content beneath a line. PR #226 (squash ee82171a) rewrites `src/client/components/MindMapView.tsx` to the original's behaviour: the map starts folded (only the root card); every line that anchors blips (`data-blip-thread` markers, read with `parseMindMapLines`, nested list items as their own indented lines) has its own [+]/(−); the blips of an open line appear in a column beside the card, joined to that line by a tapered grey wedge (an SVG overlay measured after layout, `useWedges`), and the card is centred on that column as in the original; children keep the parent's line order; replies without an anchor sit behind one toggle at the card's foot; a line's [+] is green while anything beneath it is unread (`hasUnreadBeneath`; dark mode keeps it green, `src/client/styles/theme.css`); short mode shortens labels only. Open lines survive the short/expanded switch; phones get 170 px cards. Clicking a card still opens the blip in the text view, because the legacy click was not measured. Guard: `src/tests/client.mindMapView.test.tsx` (9 tests, all failing on 998a8e65); tester case G10 now checks the folded start.

**¶13** □ Follow-up (18 Dec 2026, release c5693b27, PR #228): in dark mode the right-rail short / expanded switches looked identical. The generated dark rule for every switch button (`html[data-theme='dark'] .mindmap-view-switch-buttons button`, specificity 0,2,2) outranked the light `.active` rule (0,2,1), so both had the raised fill #23467a. Two hand rules in `src/client/styles/theme.css` now style the switch in dark mode:
- the active button gets page navy, a gold label and an inset 2px gold outline (`var(--rz-gold)`), matching the other gold active states (selected topic row, active rail tab, edit ribbon, focus ring);
- the inactive button stays raised navy with a muted label.

Light mode is unchanged (#304E69 active, #9FA8B3 inactive). The switch is not part of the phone layout. Test: `src/tests/client.mindMapModeSwitch.test.ts`.
