#!/usr/bin/env node
/**
 * Give SDS the ownership of the topics imported from the original rizzoma.com backups (SDS, 1 Dec 2026:
 * "I want to be the owner of all of these topics. NOT that 'L' avatar").
 *
 *   node scripts/set-import-owner.mjs --snapshot <file.json> [--apply] [--ids a,b] [--owner sdspieg@gmail.com]
 *   node scripts/set-import-owner.mjs --revert <file.json>
 *
 * Default is a dry run (prints what would change). --apply first saves every topic and participant document it
 * will touch to the snapshot file, then writes. Per topic: authorId = the owner's signed-in account, the original
 * author kept as originalAuthorId/Name/Email, the root picture dropped (the owner's own is shown), ownerOverride
 * set (the nightly refresh then keeps it), the owner's participant row = owner, every other owner row = editor.
 * Blips (authors, dates) are not touched. Idempotent: a topic already done is skipped. --revert restores the
 * saved documents exactly.
 */
import fs from 'node:fs';
const dist = new URL('../dist/server/server/', import.meta.url);
const { find, getDoc, bulkDocs } = await import(new URL('lib/couch.js', dist).href);
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const APPLY = argv.includes('--apply');
const email = (opt('--owner') || 'sdspieg@gmail.com').toLowerCase();

async function revert(file) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  let n = 0;
  for (const d of saved.docs) {
    const cur = await getDoc(d._id).catch(() => null);
    if (cur) await bulkDocs([{ ...d, _rev: cur._rev }]); else { const { _rev, ...rest } = d; await bulkDocs([rest]); }
    n++;
  }
  console.log(JSON.stringify({ reverted: n, from: file }));
}
if (opt('--revert')) { await revert(opt('--revert')); process.exit(0); }

const cands = (await find({ type: 'user', email }, { limit: 10 })).docs;
const ownerDoc = cands.find((u) => u.emailVerifiedAt) || cands[0];
if (!ownerDoc) { console.error('no user with that email'); process.exit(1); }
const ownerId = ownerDoc._id;
const want = opt('--ids') ? new Set(opt('--ids').split(',')) : null;
const topics = (await find({ type: 'topic', updatedAt: { $gt: null } }, { limit: 5000 })).docs.filter((t) => t.importedFrom && (!want || want.has(t._id)));
const touched = []; const report = { owner: String(ownerId).slice(0, 8), topics: topics.length, skipped: 0, changed: 0 };
const now = Date.now();
for (const t of topics) {
  if (t.ownerOverride && t.authorId === ownerId) { report.skipped++; continue; }
  const orig = await getDoc(t.authorId).catch(() => null);
  const parts = (await find({ type: 'participant', waveId: t._id }, { limit: 500 })).docs;
  const next = [];
  next.push({ ...t, authorId: ownerId, ownerOverride: { email },
    originalAuthorId: t.originalAuthorId ?? t.authorId, originalAuthorName: t.originalAuthorName ?? orig?.name ?? '',
    originalAuthorEmail: t.originalAuthorEmail ?? orig?.email ?? '', rootAuthorAvatar: undefined });
  const mine = parts.find((p) => p.userId === ownerId);
  next.push({ ...(mine || { _id: `participant:wave:${t._id}:user:${ownerId}`, type: 'participant', waveId: t._id, userId: ownerId, invitedAt: now }),
    email, role: 'owner', status: 'accepted', acceptedAt: mine?.acceptedAt ?? now });
  for (const p of parts) if (p.userId !== ownerId && p.role === 'owner') next.push({ ...p, role: 'editor' });
  for (const d of next) { const before = d._id === t._id ? t : parts.find((p) => p._id === d._id); if (before) touched.push(before); }
  if (APPLY) { if (!fs.existsSync(opt('--snapshot') || '')) { /* written once below */ } }
  t.__next = next; report.changed++;
}
if (!APPLY) { console.log(JSON.stringify({ ...report, dryRun: true })); process.exit(0); }
const snap = opt('--snapshot'); if (!snap) { console.error('--apply needs --snapshot <file>'); process.exit(1); }
fs.writeFileSync(snap, JSON.stringify({ at: new Date().toISOString(), owner: ownerId, docs: touched }, null, 1));
for (const t of topics) if (t.__next) { const res = await bulkDocs(t.__next); const bad = (res || []).filter((r) => r.error); if (bad.length) throw new Error(`write failed on ${t._id}: ${JSON.stringify(bad[0])}`); }
console.log(JSON.stringify({ ...report, applied: true, snapshot: snap }));
