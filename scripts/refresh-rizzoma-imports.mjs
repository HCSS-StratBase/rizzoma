#!/usr/bin/env node
/**
 * Nightly refresh of the topics imported from the ORIGINAL rizzoma.com backups (SDS, 30 Nov 2026: "next steps:
 * yes"). Runs after the nightly backup (rizzoma-import-refresh.timer, 01:40 Europe/Amsterdam), from the green
 * lane, with the service environment (EnvironmentFile=/etc/rizzoma/production.env).
 *
 *   node scripts/refresh-rizzoma-imports.mjs [--dry-run] [--ids id1,id2] [--state-dir /var/lib/rizzoma-refresh]
 *
 * The topic set is <state-dir>/topics.json: the 100 RuBase topics of the 30 Nov import, the Russian-language topic and the topics
 * imported in batch on 2 Dec 2026 (scripts/import-rizzoma-batch.mjs appends them after their baseline); this script adds nothing.
 * Per topic the logic is src/server/lib/backupRefresh.ts (baseline on first run; MERGE: new and upstream-changed
 * replies arrive unread, edits made here are kept, a blip changed on both sides keeps this app's version and gets
 * the original's version as a marked reply (listed in `conflicts`); refuse on misaligned backups). This file is the orchestrator around it:
 *   - am I alive?  state.json with status, phase, current topic and updated_at, written at every step;
 *   - is my output good?  backup freshness checked first (no writes on a stale or half-written backup); each
 *     topic validated before its writes; topic state saved only after a verified write;
 *   - what if not?  every CouchDB request retried 3 times with backoff; a topic that fails is recorded and the run
 *     moves on; more than 20% failed or refused topics ends the run in status "attention" (exit 1); a lock file
 *     stops a second run; the watchdog (refresh-rizzoma-imports-check.mjs) flags a stale heartbeat or a missed night.
 */
import fs from 'node:fs';
import path from 'node:path';
const dist = new URL('../dist/server/server/', import.meta.url);
const { find, getDocsById, bulkDocs } = await import(new URL('lib/couch.js', dist).href);
const { parseBackupHtml } = await import(new URL('lib/backupImport.js', dist).href);
const { parseBackupJson } = await import(new URL('lib/backupImportJson.js', dist).href);
const { flattenBackupJson, refreshTopic } = await import(new URL('lib/backupRefresh.js', dist).href);

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const DRY = argv.includes('--dry-run');
const MIGRATE = argv.includes('--migrate-json');
const STATE = opt('--state-dir') || '/var/lib/rizzoma-refresh';
const DATA = '/data/backups/rizzoma-backups/data';
const HTML_DIR = `${DATA}/backups`; const JSON_DIR = `${DATA}/backups-json`;
const SDS = { email: 'sdspieg@gmail.com', role: 'editor' };   // the backups are his account's export (as in the import)
const CHUNK = 100;

fs.mkdirSync(`${STATE}/topics`, { recursive: true }); fs.mkdirSync(`${STATE}/runs`, { recursive: true });
const writeJson = (p, v) => { const t = `${p}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, p); };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

const st = { status: 'running', dry: DRY, pid: process.pid, started_at: new Date().toISOString(), phase: 'preflight', current: null,
  counts: { total: 0, baseline: 0, refreshed: 0, unchanged: 0, skipped: 0, refused: 0, failed: 0, newBlips: 0, changedBlips: 0, readMarkersCleared: 0, conflicts: 0, keptLocal: 0, goneFromOriginal: 0 },
  skipped: [], refused: [], failed: [], refreshed: [], conflicts: [], gone: [] };
const beat = (extra = {}) => { Object.assign(st, extra, { updated_at: new Date().toISOString() }); writeJson(`${STATE}/state.json`, { ...st, last_success: prev?.last_success ?? null }); };
const prev = readJson(`${STATE}/state.json`);

// one run at a time
const LOCK = `${STATE}/run.lock`;
try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); } catch {
  const pid = Number(fs.readFileSync(LOCK, 'utf8'));
  let alive = false; try { process.kill(pid, 0); alive = true; } catch { /* dead */ }
  if (alive) { console.error(`another run is active (pid ${pid})`); process.exit(3); }
  fs.writeFileSync(LOCK, String(process.pid));
}
const unlock = () => { try { fs.unlinkSync(LOCK); } catch { /* gone */ } };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(what, fn) {
  let last;
  for (const wait of [0, 5_000, 20_000, 60_000]) {
    if (wait) { beat({ phase: `retry ${what} in ${wait / 1000}s` }); await sleep(wait); }
    try { return await fn(); } catch (e) { last = e; }
  }
  throw new Error(`${what}: ${last?.message || last}`);
}
async function findAll(selector, fields) {
  const out = []; let bookmark;
  for (;;) {
    const r = await retry('find', () => find(selector, { limit: 2000, bookmark, ...(fields ? { fields } : {}) }, 120_000));
    out.push(...r.docs);
    if (r.docs.length < 2000 || !r.bookmark) return out;
    bookmark = r.bookmark; beat();
  }
}
const deps = {
  loadWave: async (topicId) => {
    const topic = (await retry('topic', () => getDocsById([topicId])))[topicId] || null;
    const blips = await findAll({ type: 'blip', waveId: topicId });
    const participants = await findAll({ type: 'participant', waveId: topicId });
    return { topic, blips, participants };
  },
  readMarkersFor: async (topicId, blipIds) => {
    const out = [];
    for (let i = 0; i < blipIds.length; i += 200) out.push(...await findAll({ type: 'read', waveId: topicId, blipId: { $in: blipIds.slice(i, i + 200) } }));
    return out;
  },
  bulkWrite: async (docs) => {
    if (DRY) return;
    for (let i = 0; i < docs.length; i += CHUNK) {
      const chunk = docs.slice(i, i + CHUNK);
      const res = await retry('bulk write', () => bulkDocs(chunk, 120_000));
      const bad = (res || []).filter((r) => r.error);
      if (bad.length) throw new Error(`bulk write: ${bad.length} failed, e.g. ${bad[0].id} ${bad[0].error}`);
      beat({ phase: `writing ${Math.min(i + CHUNK, docs.length)}/${docs.length}` });
    }
  },
  findUserByEmail: async (email) => (await retry('user', () => find({ type: 'user', email }, { limit: 1 }, 60_000))).docs[0] || null,
};

// A renamed topic leaves its old export beside the new one (same id, different title): take the NEWEST file, never
// the first by name ("Scraping-EVP-results-on-Parsehub_<id>.html" of Nov 2025 sorted before the current export and
// made the topic look misaligned, HTML 451 vs JSON 593 replies, 30 Nov 2026).
const fileFor = (dir, id, ext) => {
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(`_${id}.${ext}`));
  if (all.length <= 1) return all[0];
  return all.map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]).sort((a, b) => b[1] - a[1])[0][0];
};

async function main() {
  const topics = readJson(`${STATE}/topics.json`);
  if (!Array.isArray(topics) || !topics.length) throw new Error(`no topic list at ${STATE}/topics.json`);
  // the refresh scope is the imported RuBase topics: the 100 of 30 Nov, the Russian-language topic and the batch of 2 Dec 2026 (the
  // participants dashboard's default set is 659 topics); a list far beyond that is a mistake, not a scope
  if (topics.length > 800) throw new Error(`topic list has ${topics.length} entries; the refresh scope is the imported RuBase topics (at most 800)`);
  const want = opt('--ids') ? new Set(opt('--ids').split(',')) : null;
  const todo = topics.filter((t) => !want || want.has(t.id));

  // backup freshness: never read a backup that is being written or is stale
  const newest = (dir) => Math.max(...fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs));
  const jsonNewest = newest(JSON_DIR); const htmlNewest = newest(HTML_DIR);
  const now = Date.now();
  if (now - Math.max(jsonNewest, htmlNewest) < 10 * 60_000) throw new Error('backup is being written right now (a file changed in the last 10 minutes)');
  const backupAgeH = (now - Math.min(jsonNewest, htmlNewest)) / 3_600_000;
  st.backup = { json_newest: new Date(jsonNewest).toISOString(), html_newest: new Date(htmlNewest).toISOString(), age_hours: Math.round(backupAgeH * 10) / 10 };
  st.counts.total = todo.length;
  beat({ phase: 'topics' });

  for (const t of todo) {
    beat({ current: t.id });
    try {
      const state = readJson(`${STATE}/topics/${t.id}.json`);
      // JSON-FIRST (2 Dec 2026): a topic whose recorded state says 'json1' is read from the JSON backup alone; --migrate-json
      // moves a topic still recorded from the HTML reading over, once (read markers and local edits kept, nothing turns unread)
      // a topic imported by scripts/import-rizzoma-batch.mjs has no HTML export entry in the list: its first reading is the JSON
      const jsonFirst = state?.format === 'json1' || (!state && !t.html);
      const migrate = MIGRATE && !!state && !jsonFirst;
      const useJson = jsonFirst || migrate;
      if (MIGRATE && !state) { st.counts.skipped++; st.skipped.push({ id: t.id, reason: 'no recorded state: nothing to migrate' }); continue; }
      const h = useJson ? null : fileFor(HTML_DIR, t.id, 'html'); const j = fileFor(JSON_DIR, t.id, 'json');
      if ((!useJson && !h) || !j) { st.counts.refused++; st.refused.push({ id: t.id, reason: `backup file missing (html ${!!h}, json ${!!j})` }); continue; }
      const jp = path.join(JSON_DIR, j);
      const jsonObj = JSON.parse(fs.readFileSync(jp, 'utf8'));
      const snapshotMtime = useJson ? fs.statSync(jp).mtimeMs : Math.min(fs.statSync(path.join(HTML_DIR, h)).mtimeMs, fs.statSync(jp).mtimeMs);
      const r = await refreshTopic({
        topicId: t.id, parsed: useJson ? parseBackupJson(jsonObj) : parseBackupHtml(fs.readFileSync(path.join(HTML_DIR, h), 'utf8')), seq: flattenBackupJson(jsonObj),
        snapshotMtime, state, deps, extraParticipants: [SDS], dry: DRY, ...(migrate ? { migrate: true } : {}), ...(useJson ? { format: 'json1' } : {}),
      });
      const key = r.status === 'skipped-local-edits' ? 'skipped' : r.status;
      st.counts[key] = (st.counts[key] || 0) + 1;
      st.counts.newBlips += r.newBlips; st.counts.changedBlips += r.changedBlips; st.counts.readMarkersCleared += r.readMarkersCleared;
      if (r.status === 'skipped-local-edits') st.skipped.push({ id: t.id, reason: r.reason, edits: r.localEdits });
      if (r.status === 'refused') st.refused.push({ id: t.id, reason: r.reason });
      if (r.status === 'refreshed') st.refreshed.push({ id: t.id, newBlips: r.newBlips, changedBlips: r.changedBlips, conflicts: (r.conflicts || []).length, keptLocal: r.keptLocal || 0 });
      st.counts.conflicts += (r.conflicts || []).length; st.counts.keptLocal += r.keptLocal || 0; st.counts.goneFromOriginal += (r.goneFromOriginal || []).length;
      for (const c of r.conflicts || []) st.conflicts.push({ topic: t.id, ...c });
      if ((r.goneFromOriginal || []).length) st.gone.push({ topic: t.id, ids: r.goneFromOriginal.slice(0, 50) });
      if (r.state && !DRY) writeJson(`${STATE}/topics/${t.id}.json`, r.state);
    } catch (e) {
      st.counts.failed++; st.failed.push({ id: t.id, error: String(e?.message || e).slice(0, 400) });
    }
  }
  const bad = st.counts.refused + st.counts.failed;
  const status = bad > Math.ceil(0.2 * Math.max(1, st.counts.total)) ? 'attention' : 'ok';
  const done = { ...st, status, phase: 'done', current: null, finished_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    last_success: status === 'ok' && !DRY ? new Date().toISOString() : (prev?.last_success ?? null) };
  writeJson(`${STATE}/state.json`, done);
  writeJson(`${STATE}/runs/${done.started_at.replace(/[:.]/g, '-')}${DRY ? '.dry' : ''}.json`, done);
  console.log(JSON.stringify({ status, dry: DRY, counts: done.counts, refused: done.refused, conflicts: done.conflicts, refreshed: done.refreshed, gone: done.gone, failed: done.failed }));
  return status === 'ok' ? 0 : 1;
}

main().then((code) => { unlock(); process.exit(code); }).catch((e) => {
  writeJson(`${STATE}/state.json`, { ...st, status: 'failed', phase: 'stopped', error: String(e?.message || e), updated_at: new Date().toISOString(), last_success: prev?.last_success ?? null });
  console.error('refresh failed:', e?.message || e); unlock(); process.exit(2);
});
