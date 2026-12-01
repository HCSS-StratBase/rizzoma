---
doc_id: rizzoma-wiki-ver-gates-sweeps-and-deployment
title: "Verification & Deployment — Visual Sweep Gates, Handbuild Acceptance, and VPS Topology"
version: 1.1.0
status: active
owner: Stephan De Spiegeleire (SDS)
last_verified: 2026-11-07
source_branch: feature/native-fractal-port
source_commit: 6cf6fc7a
edges:
  - type: requires
    target: ../subsystems/blb-and-editor-invariants.md
  - type: requires
    target: ../subsystems/server-collab-and-storage.md
  - type: elaborates
    target: ../decisions/contradictions-and-lint-findings.md
  - type: elaborates
    target: ../subsystems/legacy-visual-parity.md
---

# Verification & Deployment — Visual Sweep Gates, Handbuild Acceptance, and VPS Topology

**¶1** □ Modernized Rizzoma enforces a **screenshot-and-evidence verification chain** (`docs/VISUAL_SCREENSHOT_SWEEP.md:1-26`) paired with a two-lane live/staging Hetzner VPS topology (`STATUS.md:18-25`). No UI or fractal-rendering change may be declared complete from unit tests or code inspection alone. (`docs/GITHUB_DOCUMENTATION_SPINE.md`, which the earlier revision cited here, is about documentation synchronization, not screenshot verification; it is not a source for this page.)

**¶1a** ◇ **Re-verification note (2026-11-07, HEAD `6cf6fc7a`)**: scripts were read; the parity gate and `wiki_lint.py` were actually **run** this session (results below); `handbuild_acceptance.mjs`, `visual-feature-sweep.mjs`, vitest and the VPS were **not** run or contacted. VPS facts come from `STATUS.md` / `docs/VPS_DEPLOYMENT.md` only and are unverified live.

---

## 1. VPS Deployment & Gate Topology (`Continuant` — `graph TD`)

```mermaid
graph TD
    subgraph HETZNER["Hetzner VPS (138.201.62.161 — per STATUS.md:18-25, not contacted this session)"]
        NGINX["Host nginx reverse proxy (HTTPS)"]
        PROD_FE["Live: nohup vite :3000 (138-201-62-161.nip.io, tree rizzoma_260612)"]
        PROD_BE["Live: nohup tsx :8000"]
        DEV_FE["Staging: vite :3100 (dev.138-201-62-161.nip.io, tree rizzoma_merge)"]
        DEV_BE["Staging: tsx :8100"]
        DOCKER_DB["Docker: CouchDB + Redis only (STATUS.md:24)"]
    end

    subgraph VER_SUITES["Verification & Gate Scripts (scripts/)"]
        GEN_STATUS["scripts/gen_status.mjs writes STATUS.md only (gen_status.mjs:137)"]
        HB_ACC["scripts/handbuild_acceptance.mjs (gate() checks)"]
        VIS_SWEEP["scripts/visual-feature-sweep.mjs"]
        VIS_COV["scripts/visual-feature-coverage.mjs"]
        PAR_GATE["scripts/check-rizzoma-parity-gate.mjs"]
        WIKI_LINT["scripts/wiki_lint.py (wiki + security audit, then wiki_coverage.py)"]
    end

    NGINX -->|138-201-62-161.nip.io| PROD_FE
    NGINX -->|/api and /socket.io| PROD_BE
    NGINX -->|dev.138-201-62-161.nip.io| DEV_FE
    NGINX -->|dev /api| DEV_BE
    PROD_BE --> DOCKER_DB
    DEV_BE --> DOCKER_DB
    HB_ACC -->|HB_BASE default is the LIVE nip.io host| PROD_FE
    VIS_SWEEP -->|captures PNGs from| PROD_FE
    VIS_COV -->|audits| VIS_SWEEP
    PAR_GATE -->|checks artifacts of| VIS_COV
    PAR_GATE -->|checks artifacts of| HB_ACC
```

**¶1b** ◇ Two corrections to the earlier diagram: (a) `handbuild_acceptance.mjs` defaults `HB_BASE` to `https://138-201-62-161.nip.io` (the live host), not staging (`scripts/handbuild_acceptance.mjs:34`); (b) the "`rizzoma-dev.service`" systemd unit named earlier does not appear in `STATUS.md` or `docs/VPS_DEPLOYMENT.md` — the latter mentions an nginx vhost `rizzoma-dev.conf` (`VPS_DEPLOYMENT.md:76`) — and is unverified. `docs/VPS_DEPLOYMENT.md:10-12` and `:76` describe the dev and public vhosts as proxying to `127.0.0.1:3000/8000`, whereas `STATUS.md:22-23` puts staging on `:3100/:8100`; the two documents disagree (both dated July) and I could not check the server.

---

## 2. Verification & Promotion Pipeline (`Occurrent` — `graph LR`)

```mermaid
graph LR
    EDIT_CODE["Edit code in /mnt/c/Rizzoma"] --> UNIT_TEST["npm test (vitest, package.json:20)"]
    UNIT_TEST --> HANDBUILD["node scripts/handbuild_acceptance.mjs (HB_RENDER=react|native)"]
    HANDBUILD --> SWEEP["npm run visual:sweep -> visual:coverage -> parity:gate (package.json:42-44)"]
    SWEEP --> GEN_STAT["node scripts/gen_status.mjs (no npm alias; rewrites STATUS.md)"]
    GEN_STAT --> WIKI_CHK["python3 scripts/wiki_lint.py"]
    WIKI_CHK --> PROMOTE["Deploy to staging -> verify -> promote to live (per STATUS.md; not executed here)"]
```

---

## 3. Verification Gates & Scripts

### 3.1 `scripts/handbuild_acceptance.mjs` (the hand-build behavioural gate)
- **¶2** □ [`scripts/handbuild_acceptance.mjs`](file:///mnt/c/Rizzoma/scripts/handbuild_acceptance.mjs) drives a real Chromium (Playwright) through creating a topic, typing a root label, pressing real `Control+Enter` to descend to `HB_DEPTH` levels (default 10) with sibling-line branches at depth 3 and 6 (`:114-138`), reloading to assert the tree renders **collapsed** and a fold affordance exists (`:174-177`), asserting every authored label persists and every authored body is `<ul><li>` (`:206`, `:224`), and finally that a **second browser context** sees the whole fractal (`:256`). Usage and env (`HB_BASE`, `HB_OUT`, `HB_DEPTH`, `HB_RENDER`) are at `:21-26`, `:34-37`. Exit code 0 only if every `gate()` passed (`:263-270`).
- **¶2a** □ **Check count**: the earlier revision, `STATUS`-style prose and the Phase-5 gate all say "28 checks". Counting `gate(` call sites at the default `HB_DEPTH=10`: one root-typing check (`:113`) + 2 per level for levels 2..10 (`:120`, `:126`; 9 levels = 18) + 2 sibling-branch checks (`:136`, depths 3 and 6) + 5 post-reload checks (`:174`, `:177`, `:206`, `:224`, `:256`) = **26**, plus an extra failing `gate` only if the root *Edit* button is missing (`:105`). I could not derive 28 from the script and did not run it; treat "28" as **unverified / probably stale**.
- **¶3** ◇ `HB_RENDER=native` runs the same script against the native path; the native path is reachable only with `?render=native` **and** the build flag (`src/client/components/RizzomaTopicDetail.tsx:1293-1301`). Phase 5 cutover is gated on that run passing (`docs/NATIVE_RENDER_PORT_PLAN.md:172-188`). Evidence folders exist on disk: `screenshots/260714-handbuild-acceptance-react/` (47 PNGs; files rewritten 2026-11-07 01:25) and `...-native/` (35 files; folder mtime 2026-11-06 23:23). Whether those runs passed was **not read** this session.
- **¶3a** □ Recent edits (2026-11-07): `3de65e73` filters fold buttons to visible ones (`offsetParent !== null`) and waits for `.blip-thread, .blip-thread-marker` on client 2; `3cfdd07a` makes the edit-entry step robust (clicks `.blip-collapsed-row`, waits for `blip-menu-read-surface`, then `blip-menu-edit`) — these change how the single-active menu is entered, not what is asserted.

### 3.2 Three-Layer Visual Parity Gate (`visual:sweep` → `visual:coverage` → `parity:gate`)
- **¶4** □ Documented in `docs/VISUAL_SCREENSHOT_SWEEP.md:1-26`:
  1. `npm run visual:sweep` (`scripts/visual-feature-sweep.mjs`, `package.json:42`): Playwright signs in, creates a fixture topic, captures screenshots into a new `screenshots/<YYMMDDHHMM>-feature-sweep/` folder and writes `manifest.md` / `manifest.json`. The earlier "133 screenshots across desktop/mobile and light/dark" is **not supported**: the 10 sweep folders of 2026-11-06/07 record 29, 45, 29, 45, 2, 44, 9, 39, 44 and 0 captures (manifests read this session); the old doc cites 42 primary captures for 2026-04-24 (`VISUAL_SCREENSHOT_SWEEP.md:32`); `STATUS.md:32` says 44 gates.
  2. `npm run visual:coverage` (`scripts/visual-feature-coverage.mjs`, `package.json:43`): maps rows parsed from `RIZZOMA_FEATURES_STATUS.md` (manifests say "Documented rows parsed: 200, screenshot-valid 159") to evidence in the sweep folder and writes `coverage.md`. The earlier claim "verifies every `[BOTH]` and `[NEW]` item in `docs/BLB.md`" is not what the docs or the manifests say.
  3. `npm run parity:gate` (`scripts/check-rizzoma-parity-gate.mjs`, `package.json:44`): exits 0 immediately if no UI-touching commit or working-tree change exists today (`:71-72`); otherwise requires **all** of: legacy reference archive of at least 150 PNGs and 150 notes (`:74-93`); a newest `*-feature-sweep` folder (chosen **by name**, `:96`) whose mtime is not older than today's latest UI commit (`:104-107`), with `manifest.md` showing equal pass/total gates (`:109-118`) and `coverage.md` with zero `screenshot_gap` rows (`:120-145`); hand-build evidence of at least 20 PNGs, newest by mtime (since `3cfdd07a`), not older than the latest UI commit (`:151-175`); at least 16 comparison PNGs in `legacy-current-comparisons/` and a `PARITY_AUDIT.md` with required section markers (`:176-205`).
- **¶4a** □ **Measured gate result (run this session, `node scripts/check-rizzoma-parity-gate.mjs`)**: **FAILED** with five errors — `coverage.md` missing in `screenshots/2611070351-feature-sweep`; that sweep is older than today's latest UI-touching commit; hand-build folder `260714-handbuild-acceptance-react` is older than that commit; 0 comparison PNGs (need 16); no `PARITY_AUDIT.md`. Measured context printed by the gate: legacy PNGs 150 / notes 151 (floor 150), manifest "rows=200, captures=0, pass=0/0", hand-build 47 PNGs. The newest sweep by name (`2611070351`, commit `1322eb71`) is an **aborted run**: its manifest records "Sweep aborted: page.goto: Timeout 30000ms exceeded" and 0 captures. Note the gate treats `0 / 0` as "all gates passing" (`passLine[1] !== passLine[2]` is false for `0`/`0`, `:115`), so an aborted run is only caught by the other checks.
- **¶4b** □ **Per-run record** (read from each `manifest.md`; commit and gate counts): `2611062200` 45/45 @`3de65e73`, comparisons dir 25 files; `2611070026` 29/29 @`92746e01`; `2611070028` 29/29 @`b8d631ce`; `2611070030` 45/45 @`b8d631ce`, 25 comparison files; `2611070144` 2/2 @`7b8299aa`; `2611070145` 44/44 @`7b8299aa`, 25 comparison files; `2611070246` 9/9 @`230bca83`; `2611070248` 39/39 @`478d46c0`; `2611070251` 44/44 @`f3a4365c`, 1 comparison file; `2611070351` 0/0 aborted @`1322eb71`. No complete sweep exists for any commit after `f3a4365c` (the later commits `1322eb71` … `6cf6fc7a` are therefore **not covered** by a passing sweep). I did not look at the PNGs; this page makes no visual-parity claim (see [`legacy-visual-parity.md`](../subsystems/legacy-visual-parity.md) ¶2).
- **¶4c** □ Sweep tooling changed on 2026-11-07: `c11a034b` makes the playback step click the gear toggle then the playback button; `178cd6e3` / `1322eb71` add `scripts/build_zoomed_parity_comparisons.py`, `scripts/capture-exact-legacy-viewport.mjs`, `scripts/deep_visual_comparison.py`; `a4d4d583` adds `scripts/verify-full-parity-live.mjs` and `scripts/analyze_bullets.py`.

### 3.3 Auto-Generated Status Spine (`scripts/gen_status.mjs`)
- **¶5** □ [`scripts/gen_status.mjs`](file:///mnt/c/Rizzoma/scripts/gen_status.mjs) writes **`STATUS.md` only** (`gen_status.mjs:137-138`), from git, the latest sweep / audit and the native-port sources. The earlier revision's `npm run status:gen` and `docs/data/status.json` do not exist (`package.json` has no such script; `docs/data/` is absent); run `node scripts/gen_status.mjs` (`STATUS.md:3`). Never hand-edit it. **`STATUS.md` is stale**: generated 2026-07-16 for `12984319` (`STATUS.md:7`, `:14`), it still says the native path is "READ-ONLY … no Edit button" (`:44`) and lists the latest sweep as `260714-1600-feature-sweep` (`:31`); it has not been regenerated since the 2026-11-07 commits.

### 3.4 Pre-Edit Hook Gate (`rizzoma-app-docs-gate.sh`)
- **¶6** □ Agents editing the app are gated by `~/.claude/hooks/rizzoma-app-docs-gate.sh` (WSL path `/home/stephan/.claude/hooks/`; file exists, mtime 2026-11-07; **its own header calls it gate #34**, the earlier "#47" is unverified). It denies `Edit` / `Write` / `MultiEdit` on `/mnt/c/Rizzoma/src/*` and `/mnt/c/Rizzoma/scripts/*.mjs`, and `Bash` commands mentioning `rizzoma_260612`, `rizzoma_merge` or `feature/native-fractal-port`, until five docs have been read this session: `ORIGINAL_FRACTAL_LOGIC_AND_WHY_OURS_DOESNT_MATCH.md`, `NATIVE_RENDER_PORT_PLAN.md`, `VISUAL_SCREENSHOT_SWEEP.md`, `BLB.md`, `ARCHITECTURE.md` (hook lines 28-35 for scope, 57-65 for the doc list). The earlier list (`CLAUDE.md`, `STATUS.md`, `GITHUB_DOCUMENTATION_SPINE.md`) was wrong. A second, repo-local Stop hook `.claude/hooks/visual-sweep-gate.sh` calls `npm run parity:gate` (`docs/VISUAL_SCREENSHOT_SWEEP.md:21`; the hook file is modified, uncommitted, in the working tree).

### 3.5 Wiki lint
- **¶7** □ `scripts/wiki_lint.py` is a thin wrapper around `/mnt/g/My Drive/claude-hooks/tools/wiki_and_security_audit.py` (`:11-14` also accepts the Windows `G:` path). The working tree carries an uncommitted change (`scripts/wiki_lint.py`) that also runs `scripts/wiki_coverage.py` after the audit and exits non-zero if either fails; commit `90b9ac38` made it run on Windows. The run result for this re-verification is in `wiki/log.md`.

### 3.6 Wiki-first hook for every agent CLI
- **¶8** □ One script, `scripts/wiki_first_hook.py`, blocks code access (read, search, edit) until `wiki/index.md` was read in the session, injects the wiki index at session start, and on turn end blocks once if code was edited but no wiki page was. It runs in five dialects selected by `--cli`; the project config files that call it are `.claude/settings.json` (Claude Code, and Grok through its Claude-settings compatibility), `.gemini/settings.json`, `.codex/hooks.json` and `.agents/hooks.json` (Antigravity `agy`).
- **¶9** ◇ **Tested** on 2026-11-08 by feeding documented payloads for each dialect to the script under Windows Python and WSL Python: 26 of 26 behaviour checks passed (block before the index, allow after it, wiki edits exempt, outside-repo ignored, end-of-turn block fires once). **Not tested**: a live session in Grok, Gemini, Codex or `agy`; each loads project hooks only after its own folder-trust step (Grok `/hooks-trust`, Codex `/hooks`, `agy` `/hooks`, Gemini folder trust), which is the user's to grant. Codex has no read tool, so there the gate inspects shell command text and is a heuristic. `agy` gets a deny but no end-of-turn check (its Stop output format is undocumented).

### 3.7 Where the tests actually run (measured 2026-11-08)
- **¶10** □ The repo has 56 unit test files (47 `.test.ts`, 9 `.test.tsx`) with about 249 `it`/`test` calls (static count), plus the visual sweep, the parity gate, two browser smoke tests, a Cypress script and `handbuild_acceptance.mjs`. Before 2026-11-08 nothing ran them on the working branch: the CI workflow triggered only on `main`, `master`, `feature/rizzoma-core-features` or pull requests, GitHub showed no CI run after 2026-07-13, and no local hook ran any check. The last recorded full unit pass is "146/146" in a 2026-02-10 commit message.
- **¶11** ◇ Changes made: CI now also triggers on pushes to `feature/native-fractal-port`; the parity gate treats a `0/0` gate line as a failure (an aborted sweep used to count as passing); a tracked `scripts/git-hooks/pre-push`, installed by `scripts/install-git-hooks.sh`, runs the parity gate before every push (warn-only unless `RIZZOMA_PREPUSH_STRICT=1`). The gate still FAILS today: the latest sweep shows 0 captures and 0/0 gates and has no written visual analysis.
- **¶12** ◇ Unit tests could not be run on this machine: on Windows Node, vitest dies on a missing `@rollup/rollup-win32-x64-msvc` module because `node_modules` was installed for Linux; under WSL from `/mnt/c` all 56 files failed at worker start-up ("Timeout waiting for worker to respond", 242 s), the slow-drive problem an earlier commit tried to patch with longer timeouts. A pass or fail count therefore exists only from CI or a Linux-side checkout; none was obtained here.

### 3.8 Tester-scenarios regression suite (2026-11-19)
- **¶13** □ `npm run test:tester-scenarios` (`test-tester-scenarios.mjs`, cases in `scripts/tester-scenarios/cases/`, driver `scripts/tester-scenarios/lib.mjs`) behaves like a colleague: it signs in as fixture users, drives the real UI with real key events and a real clipboard, reloads, and judges what the server stored and what a second browser context sees. Every case also fails on unexpected console errors, page errors, 4xx/5xx responses and server-log errors. Families: A nesting and typing, B edit modes, C data safety, D invite and people, E images and files, F time and authorship, G features that worked, I phone and PWA, K keyboard, L BLB fractal, N navigation, Q native-path guard, R repository and performance, S server contract, T toolbar, W real-time, X gadgets and store. Parameters: `RIZZOMA_BASE_URL`, `RIZZOMA_RENDER=react|native|both`, `SUITE_FAMILIES`, `SUITE_CASES`, `RIZZOMA_SERVER_LOG`, `COUCHDB_URL`; it needs a real CouchDB (pouchdb-server lacks Mango features the app uses).
- **¶14** □ Coverage gate: `npm run test:scenarios-coverage` parses the documented rows of `RIZZOMA_FEATURES_STATUS.md` and fails when a row has no case; it writes `TESTERS_FEATURE_MATRIX.md`. A new documented feature cannot be added without a case. The mapping of the tester's report to cases is `TESTERS_COVERAGE.md`.
- **¶15** □ Render paths: the suite runs on the React path. `?render=native` is an opt-in unfinished port that users cannot reach (`src/client/components/RizzomaTopicDetail.tsx:1850-1860`); its UI cases are reported N/A with that reason, and case Q01 fails if native becomes the default or reachable through the app. `HB_RENDER=native node scripts/handbuild_acceptance.mjs` remains the native gate.
- **¶16** □ Contract corrections made with evidence: rows 3.6 and 3.7 (blockquote and code block are not part of a blip: the original has none, BLB imposes bullets), 20.9 and 20.31 (a CouchDB backup exists on the VPS, `wiki/log.md` 17 Nov paragraph 44), 20.11 and 20.32 (`src/static` was removed in January). Product defects the suite found and fixed: pending child autosave lost on unmount, clear formatting undone by the normaliser, Paste enabled only on the blip that was cut, Paste as reply ignoring other blips, topic search ignoring blip text, `DELETE /api/comments/:id` shadowed by the topic-comments router, `tasks/by-blip` answering 500 for a deleted blip, no Inbox/All/By me filter, topic activity-time revision conflicts, declared image and PDF uploads not signature-checked, `Origin: null` accepted by CORS.

### 3.9 Suites before every deploy: the isolated test server and the receipt (2026-12-01)
- **¶17** □ Since 1 Dec 2026 no release reaches a lane without a passing suite receipt for its exact commit. Run `scripts/suites-testserver.sh --sha <full sha>` from a Linux checkout (node 22 from nvm, not the Windows npx). It builds the release with `deploy-vps.sh --build-only` (no lane touched), starts it on the isolated test server, runs `test:collab`, `test:follow-green`, `test:toolbar-inline` (Chromium), `visual:sweep`, `visual:coverage` and `handbuild_acceptance`, builds at least 16 parity comparison sheets (`scripts/build_parity_comparisons.py`), and runs `parity:gate` only when `src/client` changed since the live green release (it needs a written audit, `--parity-audit <file>`). The receipt goes to `/var/lib/rizzoma-suites/receipts/<sha>.json` on the VPS and to `screenshots/<stamp>-suites-<sha8>/receipt.json` locally; a fail verdict exits 7.
- **¶18** □ The test server, permanent but stopped between runs: Docker `rizzoma-sweep-couch` (127.0.0.1:5994, database `rizzoma_sweep`) and `rizzoma-sweep-redis` (6394) on the VPS, env `/etc/rizzoma/sweeptest.env` (port 8199), a transient unit `rizzoma-sweep.service` running as user `rizzoma` from the release directory, fixture users sweep-a, sweep-b and sweep-obs @example.test with the password in `/root/sweeptest/user.pw` (never printed). Locally the runner opens an ssh tunnel for 8199 and 5994 (with `ControlMaster=no`; a multiplexed tunnel exits at once) and `scripts/forwarded-proto-proxy.mjs` on 8198, which adds `X-Forwarded-Proto: https` so production-mode Secure cookies work. The smokes seed accounts directly in CouchDB, so the runner points `COUCHDB_URL`/`COUCHDB_DB` at the test database. Local ports 8198, 8199 and 5994 must be free; the runner refuses and names the holder otherwise.
- **¶19** □ Enforcement: `scripts/deploy-vps.sh` refuses the lane without the VPS receipt (override `--skip-suites "<reason of 20+ characters>"`, logged to `/var/lib/rizzoma-suites/overrides.log`), and claude-hooks gate #214 denies the deploy command, and any manual lane switch, without a local passing receipt (override marker `RIZZOMA-LANE-OK: <reason>`). `scripts/verify_surface4.mjs` was retired (its checks are covered by the sweep and hand-build acceptance).
- **¶20** □ One run at a time (PR 188, 1 Dec 2026): the runner takes a local `flock` and `/run/rizzoma-suites.lock` on the VPS for the whole run and waits up to 30 minutes for either; two runs at once had stopped the shared test server under each other. The smokes seed accounts in the test CouchDB through the tunnel (`COUCHDB_URL`/`COUCHDB_DB` read from the root-only test env, never printed). Sweep and hand-build output are written to `screenshots/<stamp>-feature-sweep` and `screenshots/<stamp>-handbuild-acceptance-react`, where `parity:gate` looks. When `src/client` changed, read every comparison sheet of a first run, write the audit (Verdict, Measured counts, Severe failures, Legacy/current comparisons, screenshot gaps) and rerun with `--parity-audit <file>`.
