---
doc_id: rizzoma-wiki-sub-server-collab-and-storage
title: "Subsystem — Express 5 Server, CouchDB Mango Storage, and Y.js/Socket.IO Collaboration"
version: 1.0.0
status: active
owner: Stephan De Spiegeleire (SDS)
last_verified: 2026-11-29
source_branch: feat/hybrid-search
source_commit: 034206d2
edges:
  - type: requires
    target: native-render-port.md
  - type: elaborates
    target: ../verification/gates-sweeps-and-deployment.md
  - type: contradicts
    target: ../decisions/contradictions-and-lint-findings.md
---

# Subsystem — Express 5 Server, CouchDB Mango Storage, and Y.js/Socket.IO Collaboration

**¶1** □ The backend of modernized Rizzoma (`src/server/`) is an Express 5 TypeScript server (`src/server/app.ts:1-121`) backed by **CouchDB 3** for document storage (`src/server/lib/couch.ts:1-135`), **Socket.IO + Y.js** for real-time collaborative editing and presence (`src/server/lib/socket.ts:1-205`, `src/server/lib/yjsDocCache.ts:1-125`), and **Passport** (Local, Google OAuth 2.0, Facebook OAuth, SAML 2.0) for authentication (`src/server/routes/auth.ts:1-692`, `src/server/lib/saml.ts:1-120`).

---

## 1. Backend Component Topology (`Continuant` — `graph TD`)

```mermaid
graph TD
    subgraph EXPRESS["Express 5 Application (src/server/app.ts:45-121)"]
        APP["src/server/app.ts (HTTP + Session + CSRF + Helmet)"]
        R_AUTH["routes/auth.ts:1-692 (Local, Google, FB, SAML)"]
        R_TOPICS["routes/topics.ts:1-473 + routes/waves.ts:1-426"]
        R_BLIPS["routes/blips.ts:1-591 + routes/inlineComments.ts:1-169"]
        R_COLLAB["routes/editor.ts:1-313 + lib/socket.ts:20-205"]
        R_AUX["routes/mentions.ts, tasks.ts, notifications.ts, uploads.ts"]
    end

    subgraph LIB_SERVICES["Core Server Libraries (src/server/lib/)"]
        COUCH["lib/couch.ts:33-135 (Nano Client + ensureAllIndexes)"]
        YCACHE["lib/yjsDocCache.ts:121 (YjsDocCache CRDT State)"]
        PRES["lib/editorPresence.ts:16 (EditorPresenceManager)"]
        UNREAD["lib/unread.ts:47 (computeWaveUnreadCounts)"]
        VIRUS["lib/virusScan.ts:7 (ClamAV scanBuffer)"]
    end

    subgraph INFRA["Persistence & External Containers"]
        COUCHDB[("CouchDB :5984 (rizzoma DB)")]
        REDIS[("Redis :6379 (Docker container)")]
        MEMSTORE[("express-session MemoryStore (Active in app.ts)")]
    end

    APP --> R_AUTH
    APP --> R_TOPICS
    APP --> R_BLIPS
    APP --> R_COLLAB
    APP --> R_AUX
    R_TOPICS --> COUCH
    R_BLIPS --> COUCH
    R_BLIPS --> UNREAD
    R_COLLAB --> YCACHE
    R_COLLAB --> PRES
    R_AUX --> VIRUS
    COUCH --> COUCHDB
    APP -->|currently uses| MEMSTORE
    REDIS -.->|not wired to session| APP
```

---

## 2. Real-Time Blip Save, Y.js Sync & Unread Invalidation Flow (`Occurrent` — `graph LR`)

```mermaid
graph LR
    CLIENT_EDIT["Client Edits Blip (TipTap / Y.Doc)"] --> WS_EMIT["Socket.IO 'yjs-update' / 'editor:update' (socket.ts:20-165)"]
    WS_EMIT --> YCACHE_APPLY["yjsDocCache Applies Update & Broadcasts to Room (yjsDocCache.ts:1-121)"]
    CLIENT_EDIT --> HTTP_PUT["PUT /api/blips/:id (routes/blips.ts)"]
    HTTP_PUT --> COUCH_UPD["updateDoc(blipDoc) in CouchDB (couch.ts:123)"]
    COUCH_UPD --> UNREAD_INV["invalidateUnreadCache(userId) (unread.ts:141)"]
    UNREAD_INV --> WS_NOTIFY["emitEditorUpdate(waveId, blipId) (socket.ts:192)"]
```

---

## 3. Subsystem Deep Dive

### 3.1 CouchDB Mango Indexes & Document Model (`src/server/lib/couch.ts`)
- **¶2** □ `src/server/lib/couch.ts:1-135` wraps the `nano` CouchDB client. On server startup, `ensureAllIndexes()` (`src/server/lib/couch.ts:102-110`) ensures 13 Mango indexes (`INDEX_DEFINITIONS` at `src/server/lib/couch.ts:74-100`) covering `type`, `waveId`, `topicId`, `parentBlipId`, `createdAt`, `updatedAt`, `authorId`, `email`, and `userId`.
- **¶3** □ Core helper exports: `find()` (`couch.ts:53`), `findOne()` (`couch.ts:118`), `getDoc()` (`couch.ts:112`), `insertDoc()` (`couch.ts:47`), `updateDoc()` (`couch.ts:123`), and `deleteDoc()` (`couch.ts:130`).

### 3.2 Real-Time Collaboration (`src/server/lib/socket.ts`, `yjsDocCache.ts`, `editorPresence.ts`)
- **¶4** □ `initSocket(server, allowedOrigins)` (`src/server/lib/socket.ts:20-165`) attaches Socket.IO to the HTTP server and manages per-wave rooms (`wave:<waveId>`), per-blip Y.js binary state exchange (`yjsDocCache` at `src/server/lib/yjsDocCache.ts:121`), and active cursor/selection presence (`EditorPresenceManager` at `src/server/lib/editorPresence.ts:16`).
- **¶5** □ Whenever a blip is created, edited, or deleted via REST (`src/server/routes/blips.ts:1-591`), the route calls `emitEditorUpdate(waveId, blipId, payload)` (`src/server/lib/socket.ts:192`) so connected clients refresh or merge the updated blip tree.

### 3.3 Authentication & Session Store (`src/server/app.ts`, `src/server/routes/auth.ts`)
- **¶6** □ `src/server/routes/auth.ts:1-692` supports four authentication strategies:
  1. Email + bcrypt password (`src/server/lib/bcrypt.ts:13-20`).
  2. Google OAuth 2.0 (`/api/auth/google` and `/api/auth/google/callback`).
  3. Facebook OAuth (`/api/auth/facebook`).
  4. SAML 2.0 (`src/server/lib/saml.ts:22-115`).
- **¶7** □ **Known Session Persistence Gap (`STATUS.md:25`)**: Although Redis runs in Docker on `:6379` and `connect-redis` is installed, `src/server/app.ts` currently configures `express-session` with the default in-memory `MemoryStore`. Every restart of the `tsx` backend process on `:8000` invalidates active browser login cookies. This is tracked in [`wiki/decisions/contradictions-and-lint-findings.md`](../decisions/contradictions-and-lint-findings.md#¶4).

### 3.4 Unread Tracking & Upload Scanning (`src/server/lib/unread.ts`, `virusScan.ts`)
- **¶8** □ `computeWaveUnreadCounts()` (`src/server/lib/unread.ts:47-139`) computes per-wave `{ total, unread, read }` blip counts by comparing each blip's `updatedAt` timestamp against the user's `blipReadStatus` watermark document in CouchDB, caching results in memory until `invalidateUnreadCache(userId)` (`src/server/lib/unread.ts:141`) is called.
- **¶9** □ `src/server/routes/uploads.ts:1-94` pipes uploaded attachments through `scanBuffer(buffer)` (`src/server/lib/virusScan.ts:7-45`) before persisting files to local disk or S3-compatible object storage.


---

## 4. Search (added 29 Nov 2026) {#search}

**¶10** □ Search runs over **blips**, not topics. The topic-list search box sends the query to `GET /api/search` (`src/server/routes/search.ts`), which parses the query language (`src/server/search/queryParser.ts`), limits it to the topics the person may read, asks OpenSearch, and returns blip-level results with a highlighted snippet and the path inside the topic (`src/server/search/searchService.ts`). The client shows them in the original topic-row look and opens the topic on that blip (`src/client/components/SearchResults.tsx`). This replaced the case-insensitive Mango `$regex` over raw blip HTML in `src/server/routes/topics.ts` (200-blip cap, markup matched as text, no ranking) and the dev-only `GET /api/editor/search` with its two dev pages; all of those are removed.

### 4.1 Structure (`Continuant` — `graph TD`)

```mermaid
graph TD
    subgraph CLIENT["Client"]
        BOX["RizzomaTopicsList.tsx search box (300 ms debounce, ? help, x clear)"]
        RES["SearchResults.tsx rows: title, path, snippet with mark, avatar, date"]
        HELP["SearchHelp popover: the query language"]
    end
    subgraph SERVER["Rizzoma server (systemd rizzoma@green)"]
        ROUTE["routes/search.ts GET /api/search, GET /api/search/health"]
        PARSER["search/queryParser.ts parseQuery, toOpenSearch, filterClauses"]
        SERVICE["search/searchService.ts runSearch: access, keyword, vector, fusion, re-rank, recheck"]
        MASK_TS["shared/secretMasking.ts SECRET_PATTERNS, maskSecrets"]
        ACCESS["lib/access.ts buildAccessibleTopicSelector, resolveWaveAccess"]
    end
    subgraph SERVICES["services/search on the VPS"]
        OS[("rizzoma-opensearch 127.0.0.1:9201, index rizzoma_blips_v1, alias rizzoma_blips")]
        ML["rizzoma-search-ml.service 127.0.0.1:8791: bge-m3 embed, mMiniLM cross-encoder"]
        IDX["rizzoma-search-indexer.service indexer.py"]
        WD["rizzoma-search-watchdog.timer watchdog.py every 2 min"]
        MASK_PY["masking.py + secret_patterns.json exported from the TS list"]
        STATE[("/var/lib/rizzoma-search state.json, watchdog.json")]
    end
    COUCH[("CouchDB: topic and blip docs")]
    BOX --> ROUTE
    RES --> ROUTE
    ROUTE --> PARSER
    ROUTE --> SERVICE
    SERVICE --> ACCESS
    SERVICE --> MASK_TS
    SERVICE --> OS
    SERVICE --> ML
    IDX --> COUCH
    IDX --> MASK_PY
    IDX --> ML
    IDX --> OS
    IDX --> STATE
    WD --> STATE
    ROUTE --> STATE
```

### 4.2 A search, and an index update, start to finish (`Occurrent` — `graph LR`)

```mermaid
graph LR
    TYPE["person types, 300 ms pause"] --> PARSE["parseQuery: operators? filters?"]
    PARSE --> TOPICS["accessible topic ids, app rules"]
    TOPICS --> KW["keyword query filtered to those topics"]
    KW --> MODE{"plain words?"}
    MODE -->|no: operators| PAGE["page of word matches, exact total"]
    MODE -->|yes| VEC["embed query, vector search over passages"]
    VEC --> RRF["reciprocal rank fusion k=60"]
    RRF --> RR["re-rank top 12; meaning-only kept if logit >= 0"]
    RR --> PAGE
    PAGE --> RECHECK["resolveWaveAccess per topic again"]
    RECHECK --> SNIP["snippet: mark only, masked again"]
    SNIP --> SHOW["rows; click opens topic on the blip"]
```

```mermaid
graph LR
    CHANGE["CouchDB _changes longpoll"] --> BUILD["build_doc: visible text, path, tags, mentions, links"]
    BUILD --> MASKING["mask_secrets"]
    MASKING --> PASS["cut into passages that fit 512 tokens"]
    PASS --> EMB["embed every passage"]
    EMB --> BULK["bulk index, refresh"]
    BULK --> CKPT["checkpoint last_seq, heartbeat"]
    CKPT --> VALID["every 10 min: compare ids with CouchDB, repair"]
```

### 4.3 Query language (`src/server/search/queryParser.ts`)
- **¶11** □ Plain words match every word in any form (standard, English, Russian and Ukrainian analyzers on `text`, `topic_title`, `path`); quotes make a phrase; upper-case `AND`, `OR`, `NOT` and a leading `-` combine, brackets group; `a NEAR/5 b` (either order) and `a ONEAR/5 b` (in order) become OpenSearch `intervals` queries on every language field; `word*` is a prefix; `word~`, `~1` or `~2` is fuzzy. Lower-case and/or/not are ordinary words.
- **¶12** □ Filters: `author:`, `in:` (topic title), `tag:` (the `span[data-tag]` tags), `before:`/`after:` (YYYY, YYYY-MM or YYYY-MM-DD on the change date), `has:link|image|task|mention`, `is:unread` (the person's read docs, applied after the engine over at most 1,000 hits; the total is then marked as a lower bound), `mentions:me`. Filters do not count as operators. A query with any operator runs the keyword engine only; plain words (with or without filters) run hybrid. Bad syntax gives a warning above the results, never an error.

### 4.4 Ranking and counts (`src/server/search/searchService.ts`)
- **¶13** □ Hybrid: the top 100 keyword hits and the top 100 vector hits (`nested` knn over `passages.vec`, k=300, blips with no text excluded) are fused by reciprocal rank (k=60); the top 12 are re-scored by `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`. A blip that matches only by meaning is kept only when that re-ranker scores it at logit ≥ 0 (`SEARCH_MEANING_MIN_RERANK`). Measured on production on 29 Nov 2026 (`services/search/calibrate_meaning.py`): vector scores of nonsense queries (0.70–0.78) overlap those of sensible ones (0.69–0.87); re-ranker best-match logits separate them (sensible 6.1–8.8, nonsense −6.4 to 0.8).
- **¶14** □ No silent caps: the keyword total is exact (`track_total_hits`) with a topic count; hybrid shows how many word matches took part in the fused list and offers "show all N word matches", which reruns the words in keyword mode with ordinary paging. If the embedding service is down, hybrid degrades to keyword results with a visible warning; if only the re-ranker fails, meaning-only results are dropped and a warning says so.

### 4.5 Access and secrets
- **¶15** □ Two checks, both the app's own: the engine query is filtered to `buildAccessibleTopicSelector` topic ids, and every returned result's topic is checked again with `resolveWaveAccess(...).canRead` (`src/tests/server.searchAccess.test.ts` proves a private topic's blip returned by a stale index is dropped).
- **¶16** □ Secrets are masked before text reaches the index or the embedding model (`services/search/masking.py`) and again in every snippet (`maskSecrets` in `safeSnippet`). One pattern list, `src/shared/secretMasking.ts`, exported to `services/search/secret_patterns.json` by `scripts/search/export-secret-patterns.ts`; `src/tests/server.searchMasking.test.ts` fails if the copies differ. `services/search/secrets_inventory.py` lists where secrets sit (kind, topic, blip, host and database; never the value).

### 4.6 Services, health and limits
- **¶17** □ `scripts/search/install-vps-search.sh` installs `deploy/search/*` (see `deploy/search/README.md`; unit tests `services/search/test_search_services.py`). The indexer writes a heartbeat, `records_processed`, `progress_at` and `pending_changes`, validates the index against CouchDB every 10 minutes and repairs differences; the watchdog restarts a stale or stalled indexer at most three times an hour, counts restarts that did not help and then reports `attention`. `GET /api/search/health` returns 503 when the heartbeat is older than 3 minutes, validation failed or the watchdog is not `ok`.
- **¶18** □ Measured on the VPS CPU (4 threads, 29 Nov 2026, `services/search/bench_cpu.py`, `services/search/bench_rerank.py`): bge-m3 query embedding 120 ms p50, about 3.3 long passages per second for a backlog; the re-ranker 12 pairs at 192 tokens 453 ms p50 / 524 ms p95 (`BAAI/bge-reranker-v2-m3` took 9.5 s for 30 pairs and was rejected). The OpenSearch image is `services/search/opensearch/Dockerfile` (OpenSearch 2.18 + analysis-ukrainian), heap 1 GB.
- **¶19** ▷ Not yet: the original-Rizzoma archive (about 577,000 blips) is not in the app's database, so it is not searchable; embedding it on the VPS CPU would take about two days, so a bulk import should embed on the local GPU. A change to an ancestor's first line does not refresh the path stored on child blips until the child changes or the index is rebuilt. The re-ranker reads the first 192 tokens of each candidate.

## 5. Nightly refresh of imported topics (added 30 Nov 2026) {#import-refresh}

- **¶20** □ The 100 RuBase topics imported from the original rizzoma.com backups on 30 Nov 2026 stay current while the original remains the master: `scripts/refresh-rizzoma-imports.mjs` runs at 01:40 Europe/Amsterdam (`deploy/import-refresh/`, see `deploy/import-refresh/README.md`), after the 23:20 backup. Its per-topic logic is `src/server/lib/backupRefresh.ts` (tests `src/tests/server.backupRefresh.test.ts`): the JSON backup supplies the original blip ids, the HTML backup the content, both in the same depth-first order (count and minute-level timestamps checked, the HTML clock being Amsterdam wall time). The first run per topic records the original-id to app-id map and writes nothing; later runs keep mapped ids, give a new original reply the id `<topic>:ob:<original id>` (so an insertion shifts nothing; `planBlips` takes an `idFor`), write in `_bulk_docs` chunks of 100 (`bulkDocs` in `src/server/lib/couch.ts`) with three retries, leave new blips without read markers (unread) and remove read markers of blips whose text changed upstream.
- **¶21** □ Local edits win: a topic whose blips or body changed in this app, or that gained a blip here, since the last run (fingerprints of content, parent and deleted flag) is skipped and listed, never overwritten. A misaligned backup, a reply that vanished upstream, fewer replies than last time, or a write the plan does not explain refuses the topic. The orchestrator writes a heartbeat (`/var/lib/rizzoma-refresh/state.json`), refuses a backup written in the last 10 minutes, uses a lock file, and ends in status `attention` when more than 20% of topics fail; `scripts/refresh-rizzoma-imports-check.mjs` (hourly) stops a run whose heartbeat is 30 minutes old (at most twice a day) and flags a missed night (no success in 30 hours).
- **¶22** □ The [+] thread marker now stays on the line of the word before it at every width: `src/client/lib/threadMarkerGlue.ts` wraps the last word and the marker in a `white-space: nowrap` span at render time, in the React read view (`InlineHtmlRenderer.tsx`), the topic root view (`RizzomaTopicDetail.tsx`) and the native renderer (`src/client/native/renderer.ts`, where the thread's child blips inside the span wrap normally again). A no-break space was not enough: Chromium breaks before an atomic inline even after U+00A0 (measured on 141 widths: plain space 30 breaks, no-break space 25, wrapper 0). Tests `src/tests/client.threadMarkerGlue.test.ts`; production check as a non-owner `scripts/verify-marker-wrap-prod.mjs` (390, 1366, 1600 px, React and native).
- **¶23** □ Phone reading width (30 Nov 2026): on a 390 px phone every nested blip reserved about 138 px on the right for its avatar column (`.blip-main-content` 46 + nested `.blip-text` 48 + the list item's 44), so a depth-5 blip had a 58 px text column. A `@media (max-width: 600px)` block at the end of `src/client/components/blip/RizzomaBlip.css` sets those reservations to zero, puts the avatar and date on a small line of their own above the blip's text, lets the first-level box reach over the root's reservations (-84 px) and keeps a 14 px step per level: the same blip now has 216 px. In `src/client/components/RizzomaLayout.css` the account bubble is hidden while a topic is open on a phone, Text view / Mind map shrink to 40 px icons, and the topic scrolls 96 px past them. Guard test `src/tests/client.phoneReadingWidth.test.ts`. Desktop (> 600 px) is unchanged.
- **¶24** □ Browser history (30 Nov 2026): `src/client/lib/layoutUrl.ts` keeps `?layout=rizzoma` on history URLs without gluing it into a fragment-only URL (the "Open full topic" step had produced `#/topic/<id>?layout=rizzoma`; test `src/tests/client.layoutUrl.test.ts`). `RizzomaLayout.tsx` now clears the open topic when the address returns to the start (`''`, `#`, `#/`), so Back from a topic reaches the list instead of leaving the last view on screen; on a phone the ← arrow and the right swipe leave a topic through the address (`#/`), so Back returns to it and Forward leaves it again.
