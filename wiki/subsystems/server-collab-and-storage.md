---
doc_id: rizzoma-wiki-sub-server-collab-and-storage
title: "Subsystem — Express 5 Server, CouchDB Mango Storage, and Y.js/Socket.IO Collaboration"
version: 1.0.0
status: active
owner: Stephan De Spiegeleire (SDS)
last_verified: 2026-11-06
source_branch: feature/native-fractal-port
source_commit: 12984319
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

### 3.5 Very large replies and the CouchDB document ceiling (2026-12-03)
- **¶10** [M] CouchDB 3.5.1 here refuses a document above 8,000,000 bytes unless `max_document_size` is raised; the live node is set to 64,000,000 (through the config API, persisted for container recreation by `ops/couchdb/10-rizzoma-limits.ini`, mounted read-write: a read-only mount makes the `couchdb:3` entrypoint exit). Revert: `node scripts/set-couchdb-doc-limit.mjs 8000000`. Measurements and the browser test are in `log.md` ¶256 to ¶262.
- **¶11** [M] A reply above `HUGE_BLIP_BYTES` (1.5 MB of html, `src/server/lib/backupImport.ts`) is stored as a 40-paragraph preview blip with `fullText: {docId}` plus a `blip_fulltext:<blipId>` document, served as plain text by `GET /api/blips/:id/full-text` (`src/server/routes/blips.ts`, read access as for every blip, gzip when the client accepts it from PR 206). The nightly refresh refuses a change to such a reply (`src/server/lib/backupRefresh.ts`); the indexer ignores the `blip_fulltext` type, so only the preview is searchable. One reply of the 659 RuBase topics (30.35 MB) qualifies; `scripts/reimport-huge-blips.mjs --topic <id> [--apply]` converts a topic already imported.
- **¶12** [M] **Accounts and identities (who is who).** User ids are `user:email:<sha256 of the lower-cased address>` (`src/server/routes/auth.ts`, `canonicalUserIdForEmail`); imported authors that never signed in are `user:import:<hash>`; SDS signs in with his legacy id `0b997d49bf63…`, owns all 659 imported RuBase topics (PR 190), and a second row with his address has no sign-in. Liliia Hudziuk (`liliia.hudziuk@gmail.com`, id `user:email:4702f46d5087`) signs in with Google, no password. Hryhorii Pavlenko has ONE account in the app since 3 Dec 2026: `hphcsshtu@gmail.com` (id `user:email:1cf983a47deb`, name "Hryhorii Pavlenko", editor on 153 topics, Google sign-in or password reset). `hp@rizzoma.com` (`0b997d49bf63…04e4`) is a default account of the original codebase that owns 18 old test topics and is NOT Hryhorii's (SDS, 3 Dec 2026). Test accounts: `sdspieg+fractal1/2/3@gmail.com`, credentials only in `SYSTEM_CREDENTIALS.env` (names `RIZZOMA_MODERN_FRACTAL*`). Passwords and tokens are never written in the wiki.
- **¶13** [M] **The merge of 3 Dec 2026** (SDS: replace all of Hryhorii's addresses in the new app by his HP work account; he confirmed `hphcsshtu@gmail.com`). A full scan of 952,715 documents found 74 that referenced the retired account `hryhorii.pavlenko@gmail.com` (`user:email:d00bfbde5a3a`): 4 participant rows (Deep Fractal 6-Level and 8-Level, 261115 Modernized Rizzoma Daily Work, Help!), 3 blips, 46 blip-history rows, 6 read markers, 10 inline-comment visibility settings, 1 used invitation token, 1 send, 1 mention, 1 task and the section attribution of one test topic. The 25,518 imported blips of "Hryhorii Pavlenko" already pointed to hphcsshtu. One script (snapshot first, idempotent, `merge.py --dry|--apply|--revert`) re-pointed every reference, re-keyed ids, kept the better of two roles or read times, added no duplicates, set the name, and gave the retired row `mergedInto`, `mergedIntoEmail`, `mergedAt`, `mergedReason` and a bumped `authVersion` (its sessions end). Verified after: the retired id appears in 0 documents; hphcsshtu has 153 participant rows on 153 distinct topics, none duplicated; the PASP participant card reads "Hryhorii Pavlenko, Editor" with his photo (manual test `20261203-051254-602259`).
- **¶14** [M] **Sign-in paths for a merged address** (PR 208, `src/server/lib/mergedAccounts.ts`): password login names the new address only after the old password is proven (409 `account_merged` with `useEmail`), registering answers `account_merged`, provider sign-in (Google, Facebook, Microsoft, Twitter, SAML) redirects to `/?error=account_merged&use=<address>`, password reset by the retired address is generic and sends nothing, and invitations, mentions and sends addressed to it resolve to the new address (`resolveMergedEmail`, which falls back to the address as typed if the lookup fails). The sign-in panel shows the message. 5 tests in `src/tests/server.mergedAccounts.test.ts`.
- **¶15** [M] **Revert and boundaries.** The full before-state of every touched document, including both user rows with their password hashes, is on the VPS only in `/var/lib/rizzoma-hmerge/snapshot-20261203-044049.json` (root, mode 600); revert on the VPS with `python3 /var/lib/rizzoma-hmerge/merge.py --revert <snapshot>`. The script and a redacted summary are in the private Drive folder `_private - answer keys (not shared)/rizzoma-hryhorii-merge/`. Not changed (outside the new app, SDS decides): the participants dashboard login for Hryhorii, the original rizzoma.com, and where mail to him goes. [E] Google sign-in overwrites the account name with the Google profile name (`findOrCreateVerifiedUser`), so "Hryhorii Pavlenko" may revert to the Google name after his first Google sign-in.
