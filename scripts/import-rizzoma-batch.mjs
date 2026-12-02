#!/usr/bin/env node
/**
 * Batch import of the RuBase topics of the ORIGINAL rizzoma.com that are not in this app yet (SDS, 2 Dec 2026: "yes",
 * 559 topics, 252,680 blips), through the JSON-first importer (src/server/lib/backupImportJson.ts + importParsedTopic).
 * Run from a release directory (it reads dist/server/server/...), with the service environment loaded, on the VPS:
 *
 *   node scripts/import-rizzoma-batch.mjs [--dry-run] [--ids id1,id2] [--limit N] [--state-dir /var/lib/rizzoma-import-batch]
 *                                         [--refresh-dir /var/lib/rizzoma-refresh] [--guard-ms 2000] [--min-free-gb 25]
 *
 * What it is: an ORCHESTRATOR around the existing importer, with the three answers an unattended job owes (gate #66):
 *   - am I alive?      <state-dir>/state.json is rewritten at every step (status, phase, current topic, updated_at);
 *   - is my output GOOD?  every topic is read back after the import and baselined by refreshTopic (the same fingerprint
 *                      check the nightly refresh uses: a blip that is not exactly what the JSON gives REFUSES the topic and
 *                      records no state); the run ends "attention" when more than 5% of the topics fail;
 *   - what if not?     chunked bulk writes with retries; a failed topic is recorded (failed.jsonl) and the run goes on;
 *                      resumable: done.jsonl is append-only and is the skip-set; a topic that was started but never finished
 *                      is re-run through the slow, idempotent path (get-then-write per document); the run PAUSES while the
 *                      first topic-list page of SDS takes longer than --guard-ms and STOPS when free disk on / drops below
 *                      --min-free-gb.
 *
 * Decisions kept (SDS): RuBase scope only (the participants dashboard's default set, topic_scope_default.csv default_on=1);
 * SDS (the signing-in account) OWNS every imported topic, the original creator stays on record (ownerOverride,
 * originalAuthor*); membership is the original's, written directly as accepted rows (authors with an account here;
 * nobody added, no invitation); imported blips start READ for the participants; dates exact from the JSON; every
 * server-side write advances the editor generation (importParsedTopic -> withContentGeneration).
 * The baseline states are written where the nightly refresh reads them (<refresh-dir>/topics/<id>.json, format json1)
 * and the topics are appended to <refresh-dir>/topics.json, so the 01:40 refresh covers them.
 */
import fs from 'node:fs';
import path from 'node:path';
const dist = new URL('../dist/server/server/', import.meta.url);
const couch = await import(new URL('lib/couch.js', dist).href);
const { find, getDoc, insertDoc, updateDoc, getDocsById, bulkDocs } = couch;
const { importParsedTopic } = await import(new URL('lib/backupImport.js', dist).href);
const { parseBackupJson } = await import(new URL('lib/backupImportJson.js', dist).href);
const { flattenBackupJson, refreshTopic } = await import(new URL('lib/backupRefresh.js', dist).href);
const { bufferedImportDeps } = await import(new URL('lib/batchImportDeps.js', dist).href);

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const DRY = argv.includes('--dry-run');
const STATE = opt('--state-dir', '/var/lib/rizzoma-import-batch');
const REFRESH = opt('--refresh-dir', '/var/lib/rizzoma-refresh');
const SCOPE = opt('--scope', '/data/rizzoma-blips-config/topic_scope_default.csv');
const JSON_DIR = '/data/backups/rizzoma-backups/data/backups-json';
const GUARD_MS = Number(opt('--guard-ms', '2000'));
const MIN_FREE_GB = Number(opt('--min-free-gb', '25'));
const LIMIT = Number(opt('--limit', '0')) || Infinity;
const OWNER_EMAIL = opt('--owner', 'sdspieg@gmail.com');
const GUARD_EMAIL = OWNER_EMAIL;
const FLUSH = 400;
const REFRESH_EXTRA = { email: 'sdspieg@gmail.com', role: 'editor' };   // as the nightly refresh adds it

fs.mkdirSync(STATE, { recursive: true }); fs.mkdirSync(`${REFRESH}/topics`, { recursive: true });
const writeJson = (p, v) => { const t = `${p}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, p); };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const appendLine = (p, o) => fs.appendFileSync(p, JSON.stringify(o) + '\n');
const readLines = (p) => { try { return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freeGb = () => { const s = fs.statfsSync('/'); return (s.bavail * s.bsize) / 1e9; };

const st = { status: 'running', dry: DRY, pid: process.pid, started_at: new Date().toISOString(), phase: 'preflight', current: null,
  counts: { selected: 0, imported: 0, skippedDone: 0, failed: 0, refused: 0, blips: 0, docsWritten: 0, paused: 0 }, free_gb: null, guard_ms: null, last_error: null };
const beat = (extra = {}) => { Object.assign(st, extra, { updated_at: new Date().toISOString(), free_gb: Math.round(freeGb() * 10) / 10 }); writeJson(`${STATE}/state.json`, st); };

const refreshTopics = readJson(`${REFRESH}/topics.json`) || [];
const inRefresh = new Set(refreshTopics.map((t) => t.id));
const LOCK = `${STATE}/run.lock`;
try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); } catch {
  const pid = Number(fs.readFileSync(LOCK, 'utf8')); let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { /* dead */ }
  if (alive) { console.error(`another run is active (pid ${pid})`); process.exit(3); }
  fs.writeFileSync(LOCK, String(process.pid));
}
const unlock = () => { try { fs.unlinkSync(LOCK); } catch { /* gone */ } };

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
const userCache = new Map();
const notFound = (e) => String(e?.message || '').startsWith('404');

// --- dependencies for the importer: FRESH topics are written in bulk (src/server/lib/batchImportDeps.ts), the rest document by document
const raw = {
  // a missing document is an answer, not an error: it must not be retried (the retry wrapper rewrites the message)
  getDoc: async (id) => retry('getDoc', async () => { try { return await getDoc(id); } catch (e) { if (notFound(e)) return null; throw e; } }),
  insertDoc: async (doc) => { await retry('insert', () => insertDoc(doc)); },
  updateDoc: async (doc) => { await retry('update', () => updateDoc(doc)); },
  findUserByEmail: async (email) => (await retry('user', () => find({ type: 'user', email }, { limit: 1 }, 60_000))).docs[0] || null,
  bulkInsert: async (docs) => {
    const res = await retry('bulk write', () => bulkDocs(docs, 120_000));
    const bad = (res || []).filter((r) => r.error);
    if (bad.length) throw new Error(`bulk write: ${bad.length} failed, e.g. ${bad[0].id} ${bad[0].error}`);
    beat({ phase: `writing ${docs.length} documents` });
  },
};
const makeImportDeps = (topicId, fresh, counters) => {
  const b = bufferedImportDeps(topicId, fresh, { ...raw, bulkInsert: async (docs) => { await raw.bulkInsert(docs); counters.docs += docs.length; } }, { flushSize: FLUSH, userCache });
  return { deps: b.deps, flush: b.flush };
};

// --- dependencies for the read-back baseline (as in scripts/refresh-rizzoma-imports.mjs)
const refreshDeps = {
  loadWave: async (topicId) => {
    const topic = (await retry('topic', () => getDocsById([topicId])))[topicId] || null;
    return { topic, blips: await findAll({ type: 'blip', waveId: topicId }), participants: await findAll({ type: 'participant', waveId: topicId }) };
  },
  readMarkersFor: async (topicId, blipIds) => {
    const out = [];
    for (let i = 0; i < blipIds.length; i += 200) out.push(...await findAll({ type: 'read', waveId: topicId, blipId: { $in: blipIds.slice(i, i + 200) } }));
    return out;
  },
  bulkWrite: async (docs) => {
    for (let i = 0; i < docs.length; i += 100) {
      const res = await retry('bulk write', () => bulkDocs(docs.slice(i, i + 100), 120_000));
      const bad = (res || []).filter((r) => r.error);
      if (bad.length) throw new Error(`bulk write: ${bad.length} failed, e.g. ${bad[0].id} ${bad[0].error}`);
    }
  },
  findUserByEmail: async (email) => {
    const key = `email:${email}`;
    if (userCache.has(key)) return userCache.get(key);
    const u = (await retry('user', () => find({ type: 'user', email }, { limit: 1 }, 60_000))).docs[0] || null;
    userCache.set(key, u); return u;
  },
};

// RFC 4180 reader: the dashboard's scope file quotes titles and reasons that contain commas and line breaks
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '');
}

const fileFor = (id) => {
  const all = fs.readdirSync(JSON_DIR).filter((f) => f.endsWith(`_${id}.json`));
  if (!all.length) return null;
  return all.length === 1 ? all[0] : all.map((f) => [f, fs.statSync(path.join(JSON_DIR, f)).mtimeMs]).sort((a, b) => b[1] - a[1])[0][0];
};

// --- the guard: SDS's first topic-list page must stay quick while the batch writes
let guardFn = null;
async function guardMs() {
  if (!guardFn) {
    const access = await import(new URL('lib/access.js', dist).href);
    const unread = await import(new URL('lib/unread.js', dist).href);
    const user = (await find({ type: 'user', email: GUARD_EMAIL }, { limit: 10 })).docs.find((u) => u.emailVerifiedAt) || (await find({ type: 'user', email: GUARD_EMAIL }, { limit: 1 })).docs[0];
    guardFn = async () => {
      const t = Date.now();
      const ids = await access.listReadableTopicIds({ id: user._id, email: GUARD_EMAIL });
      const page = (await find({ type: 'topic', updatedAt: { $gt: null }, _id: { $in: ids } }, { limit: 20, sort: [{ type: 'desc' }, { updatedAt: 'desc' }], fields: ['_id'] })).docs.map((d) => d._id);
      unread.clearUnreadCache?.();
      await unread.computeWaveUnreadCounts(user._id, page);
      return Date.now() - t;
    };
  }
  return guardFn();
}
async function guardWait() {
  let waited = 0;
  for (;;) {
    if (freeGb() < MIN_FREE_GB) throw new Error(`stopping: free disk on / is ${freeGb().toFixed(1)} GB, below the floor of ${MIN_FREE_GB} GB`);
    const ms = await guardMs().catch(() => 0);
    beat({ guard_ms: ms });
    if (ms <= GUARD_MS) return;
    st.counts.paused++; beat({ phase: `paused: topic list ${ms} ms > ${GUARD_MS}` });
    await sleep(30_000); waited += 30_000;
    if (waited > 30 * 60_000) throw new Error('stopping: the topic list stayed slow for 30 minutes');
  }
}

async function main() {
  // selection: default_on topics of the participants dashboard that are not in this app yet
  const rows = parseCsv(fs.readFileSync(SCOPE, 'utf8'));
  const col = rows[0].indexOf('default_on'); const idCol = rows[0].indexOf('topic_id');
  if (col < 0 || idCol < 0) throw new Error('stopping: the scope file has no topic_id / default_on column');
  const scope = rows.slice(1).filter((r) => r.length > col && String(r[col]).trim() === '1').map((r) => String(r[idCol]).trim());
  const present = new Map((await findAll({ type: 'topic', importedFrom: { $exists: true } }, ['_id'])).map((d) => [d._id, true]));
  const done = new Set(readLines(`${STATE}/done.jsonl`).filter((x) => x.status === 'baseline').map((x) => x.id));
  const started = new Set(readLines(`${STATE}/started.jsonl`).map((x) => x.id));
  const want = opt('--ids') ? new Set(opt('--ids').split(',')) : null;
  let todo = scope.filter((id) => !present.has(id) && !done.has(id) && (!want || want.has(id)));
  st.counts.selected = todo.length; st.counts.skippedDone = scope.filter((id) => present.has(id) || done.has(id)).length;
  todo = todo.slice(0, LIMIT);
  beat({ phase: 'topics', scope_size: scope.length });
  let sinceGuard = 0;
  // a topic finished in an earlier run (done.jsonl) must be in the refresh set too (a stopped run can lose the last unsaved entries)
  for (const id of done) if (!inRefresh.has(id) && fs.existsSync(`${REFRESH}/topics/${id}.json`)) { refreshTopics.push({ id, title: id }); inRefresh.add(id); }
  const owner = await (async () => {
    const c = (await find({ type: 'user', email: OWNER_EMAIL }, { limit: 10 })).docs; const d = c.find((u) => u.emailVerifiedAt) || c[0];
    return d ? { id: d._id, email: OWNER_EMAIL } : undefined;
  })();
  if (!owner) throw new Error(`stopping: owner account ${OWNER_EMAIL} not found`);

  for (const id of todo) {
    beat({ current: id, phase: 'start' });
    const t0 = Date.now(); const counters = { docs: 0 };
    try {
      const f = fileFor(id);
      if (!f) throw new Error('no JSON backup file');
      const jp = path.join(JSON_DIR, f);
      const jsonObj = JSON.parse(fs.readFileSync(jp, 'utf8'));
      const parsed = parseBackupJson(jsonObj); const seq = flattenBackupJson(jsonObj);
      const existing = (await retry('topic', () => getDocsById([id])))[id] || null;
      if (existing && !existing.importedFrom) throw new Error('refusing: a topic of this id exists that the importer did not make');
      const partial = !!existing || started.has(id);
      const fresh = !partial;
      if (DRY) {
        const { deps } = makeImportDeps(id, false, counters);
        const r = await importParsedTopic(parsed, { ...deps, insertDoc: async () => {}, updateDoc: async () => {} }, { owner, accountsOnly: true, markRead: true, dryRun: true, extraParticipants: [REFRESH_EXTRA] });
        appendLine(`${STATE}/dry.jsonl`, { id, title: parsed.title, blips: r.blips.planned, participants: r.participants.length, fresh });
        st.counts.imported++; st.counts.blips += r.blips.planned; continue;
      }
      appendLine(`${STATE}/started.jsonl`, { id, at: new Date().toISOString() });
      const { deps, flush } = makeImportDeps(id, fresh, counters);
      const report = await importParsedTopic(parsed, deps, { owner, accountsOnly: true, markRead: true, extraParticipants: [REFRESH_EXTRA] });
      await flush();
      // read back and baseline: the app must hold exactly what the JSON gives, or the topic is refused (and left for a look)
      const r = await refreshTopic({ topicId: id, parsed, seq, snapshotMtime: fs.statSync(jp).mtimeMs, state: null, deps: refreshDeps, extraParticipants: [REFRESH_EXTRA], format: 'json1' });
      if (r.status !== 'baseline' || !r.state) {
        st.counts.refused++; appendLine(`${STATE}/failed.jsonl`, { id, title: parsed.title, status: r.status, reason: r.reason || 'no state', at: new Date().toISOString() });
        continue;
      }
      writeJson(`${REFRESH}/topics/${id}.json`, r.state);
      if (!inRefresh.has(id)) { refreshTopics.push({ id, title: parsed.title }); inRefresh.add(id); }
      sinceGuard++;
      appendLine(`${STATE}/done.jsonl`, { id, title: parsed.title, status: 'baseline', blips: report.blips.planned, created: report.blips.created, participants: report.participants.length,
        readMarkers: report.readMarkers, pictures: report.files.missingInBackup, docs: counters.docs, ms: Date.now() - t0, fresh, at: new Date().toISOString() });
      st.counts.imported++; st.counts.blips += report.blips.planned; st.counts.docsWritten += counters.docs;
      if (sinceGuard % 5 === 0) writeJson(`${REFRESH}/topics.json`, refreshTopics);
    } catch (e) {
      st.counts.failed++; st.last_error = String(e?.message || e).slice(0, 300);
      appendLine(`${STATE}/failed.jsonl`, { id, status: 'failed', error: String(e?.message || e).slice(0, 400), at: new Date().toISOString() });
      if (/^stopping:/.test(String(e?.message))) throw e;
    }
    if (!DRY) { try { await guardWait(); } catch (e) { if (/^stopping:/.test(String(e?.message))) throw e; } }
  }
  if (!DRY) writeJson(`${REFRESH}/topics.json`, refreshTopics);
  const bad = st.counts.failed + st.counts.refused;
  const status = bad > Math.ceil(0.05 * Math.max(1, todo.length)) ? 'attention' : 'ok';
  beat({ status, phase: 'done', current: null, finished_at: new Date().toISOString() });
  console.log(JSON.stringify({ status, dry: DRY, counts: st.counts }));
  return status === 'ok' ? 0 : 1;
}

main().then((c) => { unlock(); process.exit(c); }).catch((e) => {
  if (!DRY) { try { writeJson(`${REFRESH}/topics.json`, refreshTopics); } catch { /* ignore */ } }
  beat({ status: 'stopped', phase: 'stopped', last_error: String(e?.message || e).slice(0, 400) });
  console.error('batch stopped:', e?.message || e); unlock(); process.exit(2);
});
