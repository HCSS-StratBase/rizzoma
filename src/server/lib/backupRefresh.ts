// Nightly refresh of topics imported from the ORIGINAL rizzoma.com backups (scripts/refresh-rizzoma-imports.mjs).
//
// While the original stays the master, new replies there should appear here the next morning, unread, without
// destroying anything people did in this app. Rules this file enforces (SDS, 30 Nov 2026):
//   - same topics only: the caller passes the imported set; nothing is added to it here;
//   - ids stay put: the first run on a topic records which original blip id each existing app blip came from (the
//     JSON backup carries the original ids, the HTML backup the content; both list the replies in the same
//     depth-first order, checked by count and timestamp). Later runs keep every mapped id and give a new original
//     reply the id `<topic>:ob:<original id>`, so a reply inserted in the middle shifts nothing;
//   - MERGE, never skip (SDS, 30 Nov 2026, evening: imported topics stay editable here). Per blip, by original id:
//       new in the original              -> added under its original parent, unread;
//       changed in the original only     -> updated here (durable editor generation advanced, so no stale
//                                           collaborative copy can come back), unread again;
//       changed or added in this app only-> kept untouched;
//       changed on BOTH sides            -> this app's version is kept; the original's version is added as a reply
//                                           under it, marked "Version from the original Rizzoma, <date>", unread,
//                                           and listed as a conflict; that blip is then kept as local for later runs;
//       gone from the original           -> kept here, listed;
//     The topic body follows the same rules (a conflicting original body becomes a marked reply under the topic);
//   - validate before publishing: misaligned HTML/JSON backups REFUSE the topic; after writing, every planned blip
//     must be readable, or the topic is reported refused;
//   - unread: new blips get no read marker (so they show green to every participant); a blip whose original text
//     changed loses its read markers; everything else keeps its read state.
import { createHash } from 'node:crypto';
import { assertContentGeneration } from './contentGeneration.js';
import { importParsedTopic, type ParsedReply, type ParsedTopic } from './backupImport.js';

export type JsonSeqItem = { id: string; ts: number | null };
export type TopicState = {
  topicId: string;
  snapshotMtime: number;
  count: number;
  map: Record<string, string>;     // original blip id -> app blip id
  fp: Record<string, string>;      // app blip id -> fingerprint after the last run
  topicFp: string;
  at: number;
  /** fingerprint of the ORIGINAL's version of each app blip at the last run (defaults to fp: the baseline matched) */
  origFp?: Record<string, string>;
  origTopicFp?: string;
  /** app blips whose local version was kept against a newer original version: never overwritten later */
  keepLocal?: string[];
  topicKeepLocal?: boolean;
  /** canonical text fingerprints at the last run (see canonText); a blip whose text equals this is not a local edit */
  canonFp?: Record<string, string>;
  canonTopicFp?: string;
  /** 'json1': planned from the JSON backup (2 Dec 2026). Without it the topic is still planned from the HTML backup. */
  format?: 'json1';
};
export type RefreshStatus = 'baseline' | 'refreshed' | 'unchanged' | 'skipped-local-edits' | 'refused';
export type Conflict = { blipId: string; versionId: string; original: string };
export type RefreshOutcome = {
  topicId: string; status: RefreshStatus; reason?: string;
  newBlips: number; changedBlips: number; readMarkersCleared: number; writes: number;
  state?: TopicState; localEdits?: string[];
  conflicts?: Conflict[]; keptLocal?: number; goneFromOriginal?: string[]; repaired?: string[];
};
export type RefreshDeps = {
  loadWave(topicId: string): Promise<{ topic: any; blips: any[]; participants: any[] }>;
  readMarkersFor(topicId: string, blipIds: string[]): Promise<any[]>;
  /** Writes in chunks; must throw if any document failed. */
  bulkWrite(docs: any[]): Promise<void>;
  findUserByEmail(email: string): Promise<any>;
};

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex');
export const blipFingerprint = (d: any) => sha([d?.content ?? '', d?.parentId ?? null, !!d?.deleted]);
export const topicFingerprint = (d: any) => sha([d?.title ?? '', d?.content ?? '']);
const safeId = (s: string) => s.replace(/[^\w.-]/g, '_');
/** Text plus thread markers, ignoring how an editor serialised them (wrapper spans, &nbsp;, list nesting).
 *  An editor save that changes none of this is NOT a local edit (30 Nov 2026: Liliia's 14:51 saves changed no
 *  text but re-serialised three documents, and the topic body came back with a stale pre-fix structure). */
export function canonText(html: string): string {
  return String(html || '')
    .replace(/<span[^>]*data-blip-thread="([^"]+)"[^>]*>[^<]*<\/span>/g, ' [[$1]] ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
export const blipCanonFp = (d: any) => sha([canonText(d?.content ?? ''), d?.parentId ?? null, !!d?.deleted]);
export const topicCanonFp = (d: any) => sha([String(d?.title ?? '').trim(), canonText(d?.content ?? '')]);

/** Depth-first list of the replies in a JSON backup (root reply first), with their original ids and times. */
export function flattenBackupJson(json: any): JsonSeqItem[] {
  const out: JsonSeqItem[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== 'object') return;
    if (typeof n.id === 'string' && 'author' in n) {
      const t = n.timestamp ? Date.parse(n.timestamp) : NaN;
      out.push({ id: n.id, ts: Number.isFinite(t) ? t : null });
    }
    for (const c of n.nodes || []) walk(c);
  };
  walk(json);
  return out;
}

const parsedOrder = (parsed: ParsedTopic): ParsedReply[] => {
  const out: ParsedReply[] = [];
  const visit = (r: ParsedReply) => { out.push(r); r.threads.forEach((t) => t.forEach(visit)); };
  parsed.replies.forEach(visit);
  return out;
};

/** Original ids for the parsed replies, in the importer's planning order (root reply first). Refuses on any doubt. */
export function alignJsonToParsed(parsed: ParsedTopic, seq: JsonSeqItem[], toleranceMs = 120_000):
  { ok: true; rootId: string; plannedIds: string[] } | { ok: false; reason: string } {
  const order = parsedOrder(parsed);
  if (order.length !== seq.length) return { ok: false, reason: `backups disagree: HTML ${order.length} replies, JSON ${seq.length}` };
  // The HTML export prints a local wall clock (Europe/Amsterdam, so 1 or 2 hours ahead of the JSON's UTC across
  // the summer-time change); the importer reads it as UTC. Aligned replies therefore differ by a whole number of
  // hours, at most 3, to the minute.
  const HOUR = 3_600_000;
  for (let i = 0; i < order.length; i++) {
    const a = order[i]!.createdAt; const b = seq[i]!.ts;
    if (a == null || b == null) continue;
    const d = a - b;
    if (Math.abs(d) > 3 * HOUR || Math.abs(d - Math.round(d / HOUR) * HOUR) > toleranceMs) {
      return { ok: false, reason: `backups disagree at reply ${i}: HTML ${new Date(a).toISOString()}, JSON ${new Date(b).toISOString()}` };
    }
  }
  if (!seq.length) return { ok: false, reason: 'empty topic' };
  return { ok: true, rootId: seq[0]!.id, plannedIds: seq.slice(1).map((s) => s.id) };
}

export async function refreshTopic(args: {
  topicId: string; parsed: ParsedTopic; seq: JsonSeqItem[]; snapshotMtime: number; state: TopicState | null;
  deps: RefreshDeps; extraParticipants?: Array<{ email: string; role: 'viewer' | 'commenter' | 'editor' }>; now?: number;
  /** Plan and validate only: nothing is written and no state is returned. */
  dry?: boolean;
  /** One-time move of a topic from the HTML reading to the JSON reading (2 Dec 2026): every blip that was not edited here
   *  is rewritten in the new form (exact levels, marks, times), its read markers and its place are KEPT, nothing turns
   *  unread, and the state is recorded as 'json1'. Blips edited here keep their content (only their original time is set). */
  migrate?: boolean;
  /** The caller read the JSON backup: the recorded state says so ('json1'). */
  format?: 'json1';
}): Promise<RefreshOutcome> {
  const { topicId, parsed, seq, snapshotMtime, state, deps } = args;
  const now = args.now ?? Date.now();
  const fmt: { format?: 'json1' } = args.migrate || args.format ? { format: 'json1' } : {};
  const out = (status: RefreshStatus, extra: Partial<RefreshOutcome> = {}): RefreshOutcome =>
    ({ topicId, status, newBlips: 0, changedBlips: 0, readMarkersCleared: 0, writes: 0, ...extra });

  if (state && !args.migrate && state.snapshotMtime >= snapshotMtime) return out('unchanged', { reason: 'no newer backup', state });
  if (args.migrate && !state) return out('refused', { reason: 'migration needs the recorded state of the topic' });
  const al = alignJsonToParsed(parsed, seq);
  if (!al.ok) return out('refused', { reason: al.reason });

  const wave = await deps.loadWave(topicId);
  if (!wave.topic) return out('refused', { reason: 'topic not in this app' });
  if (!wave.topic.importedFrom) return out('refused', { reason: 'topic was not made by the importer' });
  const byId = new Map<string, any>(wave.blips.filter((b) => !b._deleted).map((b) => [b._id, b]));

  const idFor = state
    ? (k: number) => state.map[al.plannedIds[k]!] ?? `${topicId}:ob:${safeId(al.plannedIds[k]!)}`
    : (k: number) => `${topicId}:bi${k}`;
  const plannedIds = al.plannedIds.map((_o, k) => idFor(k));
  const plannedSet = new Set(plannedIds);

  // a topic whose ownership was given to SDS keeps that owner through every refresh (the original author and root
  // picture come back otherwise: ownerOverride is written by the importer and by scripts/set-import-owner.mjs)
  const owner = wave.topic.ownerOverride?.email && wave.topic.authorId
    ? { id: String(wave.topic.authorId), email: String(wave.topic.ownerOverride.email) } : undefined;
  // (1) the original's version of every blip and of the topic, computed against an EMPTY store
  const planned = new Map<string, any>();
  await importParsedTopic(parsed, {
    getDoc: async () => null,
    insertDoc: async (doc) => { planned.set(doc._id, doc); },
    updateDoc: async (doc) => { planned.set(doc._id, doc); },
    findUserByEmail: deps.findUserByEmail,
  }, { accountsOnly: true, markRead: false, idFor, extraParticipants: args.extraParticipants, now, ...(owner ? { owner } : {}) });
  // (2) participant documents only, computed against the real store (roles already present stay as they are)
  const store = new Map<string, any>();
  for (const d of [wave.topic, ...wave.blips, ...wave.participants]) store.set(d._id, d);
  const partWrites: any[] = [];
  await importParsedTopic(parsed, {
    getDoc: async (id) => store.get(id) ?? null,
    insertDoc: async (doc) => { if (doc._id.startsWith(`participant:wave:${topicId}:`)) partWrites.push(doc); },
    updateDoc: async (doc) => { if (doc._id.startsWith(`participant:wave:${topicId}:`)) partWrites.push(doc); },
    findUserByEmail: deps.findUserByEmail,
  }, { accountsOnly: true, markRead: false, idFor, extraParticipants: args.extraParticipants, now, ...(owner ? { owner } : {}) });

  for (const id of plannedIds) if (!planned.has(id)) return out('refused', { reason: `importer did not plan blip ${id}` });
  const tPlan = planned.get(topicId);
  if (!tPlan) return out('refused', { reason: 'importer did not plan the topic' });

  const mapNow: Record<string, string> = {};
  al.plannedIds.forEach((o, k) => { mapNow[o] = idFor(k); });

  if (!state) {
    // first run: the app must already hold exactly what this backup gives, or we cannot tell imports from edits
    const missing = plannedIds.filter((id) => !byId.has(id)).length;
    // A blip whose TEXT equals the backup but whose form differs (re-serialised by an editor save, as PASP's root on
    // 30 Nov 2026) is not a content difference: it is recorded as is, and the next merge restores the original's form
    // ("re-serialised here without a text change" below). Only a real text difference refuses, and the refusal names it.
    const differIds = plannedIds.filter((id) => byId.has(id) && blipFingerprint(byId.get(id)) !== blipFingerprint(planned.get(id))
      && blipCanonFp(byId.get(id)) !== blipCanonFp(planned.get(id)));
    // A differing blip that was never saved in this app (its updatedAt is still the original's time) changed UPSTREAM
    // between the import and this first run (RuBase-CCNY - Bibliometrics, 1 Dec 2026): take the backup's version.
    // Anything saved here since the import still refuses, so no local edit can be overwritten.
    const neverSavedHere = (id: string) => Number(byId.get(id).updatedAt) <= Number(planned.get(id).updatedAt);
    const upstreamIds = differIds.filter(neverSavedHere);
    const refuseIds = differIds.filter((id) => !neverSavedHere(id));
    const differ = refuseIds.length;
    if (missing || differ) return out('refused', { reason: `baseline differs from the backup (${missing} missing, ${differ} different${differ ? `: ${refuseIds.slice(0, 5).join(', ')}` : ''}); no state recorded` });
    if (args.dry) return out('baseline', { reason: `dry run, nothing written${upstreamIds.length ? `; ${upstreamIds.length} upstream change(s) would be taken` : ''}` });
    if (upstreamIds.length) {
      const up = upstreamIds.map((id) => {
        const cur = byId.get(id); const p = planned.get(id);
        const next = { ...cur, content: p.content, _rev: cur._rev, yjsGeneration: (Number(cur.yjsGeneration) || 0) + 1 };
        assertContentGeneration(cur, next);
        return next;
      });
      await deps.bulkWrite(up);
      const reread = await deps.loadWave(topicId);
      for (const b of reread.blips) if (upstreamIds.includes(b._id)) byId.set(b._id, b);
    }
    const fp: Record<string, string> = {}; for (const [id, b] of byId) fp[id] = blipFingerprint(b);
    return out('baseline', { state: { topicId, snapshotMtime, count: plannedIds.length, map: mapNow, fp, topicFp: topicFingerprint(wave.topic), at: now,
      origFp: Object.fromEntries(plannedIds.map((id) => [id, blipFingerprint(planned.get(id))])), origTopicFp: topicFingerprint(tPlan), keepLocal: [], topicKeepLocal: false,
      canonFp: Object.fromEntries([...byId].map(([id, b]) => [id, blipCanonFp(b)])), canonTopicFp: topicCanonFp(wave.topic), ...fmt } });
  }

  const keep = new Set(state.keepLocal || []);
  const origFp = state.origFp || state.fp;
  const origTopicFp = state.origTopicFp ?? state.topicFp;
  const day = new Date(snapshotMtime).toISOString().slice(0, 10);
  const stripMarkers = (h: string) => String(h || '').replace(/<span class="blip-thread-marker"[^>]*>[^<]*<\/span>/g, '');
  const versionDoc = (id: string, parentId: string, src: any, label: string) => ({
    _id: id, type: 'blip', waveId: topicId, parentId,
    content: `<ul><li><p><em>Version from the original Rizzoma, ${day}${label}</em></p></li></ul>${stripMarkers(src.content)}`,
    createdAt: now, updatedAt: now, yjsGeneration: 0, authorId: src.authorId, authorName: src.authorName,
    ...(src.authorAvatar ? { authorAvatar: src.authorAvatar } : {}), deleted: false, isFoldedByDefault: true,
    importedFrom: { ...(src.importedFrom || {}), conflictCopyOf: parentId, backupDate: day },
  });

  const writes: any[] = []; const newIds: string[] = []; const changedIds: string[] = [];
  const conflicts: Conflict[] = []; let keptLocal = 0;
  const local = new Set<string>();
  const textSame = (id: string, b: any) => state.canonFp?.[id] !== undefined && blipCanonFp(b) === state.canonFp[id];
  for (const [id, b] of byId) {
    if (keep.has(id) || !(id in state.fp)) { local.add(id); continue; }
    if (blipFingerprint(b) !== state.fp[id] && !textSame(id, b)) local.add(id);
  }
  const repaired: string[] = [];

  for (const id of plannedIds) {
    const p = planned.get(id); const pfp = blipFingerprint(p);
    const cur = byId.get(id);
    if (!cur) {
      if (id in state.fp) { keptLocal++; continue; }          // deleted in this app: never resurrected
      writes.push(p); newIds.push(id); continue;               // new in the original
    }
    if (args.migrate) {
      // the original time is the original's: set it everywhere; the content only where nothing was edited here
      const timeFix = Number(cur.createdAt) !== Number(p.createdAt);
      if (local.has(id)) {
        if (timeFix) writes.push({ ...cur, createdAt: p.createdAt, _rev: cur._rev });
        keptLocal++; continue;
      }
      const contentSame = (cur.content ?? '') === (p.content ?? '');
      const same = contentSame && !timeFix && Number(cur.updatedAt) === Number(p.updatedAt)
        && (cur.authorAvatar ?? '') === (p.authorAvatar ?? '') && cur.parentId === p.parentId;
      if (same) continue;
      const { content, parentId, createdAt, updatedAt, authorId, authorName, authorAvatar, importedFrom, importedFiles } = p;
      writes.push({ ...cur, content, parentId, createdAt, updatedAt, authorId, authorName, importedFrom,
        ...(authorAvatar ? { authorAvatar } : {}), ...(importedFiles ? { importedFiles } : {}),
        _rev: cur._rev, yjsGeneration: contentSame ? (Number(cur.yjsGeneration) || 0) : (Number(cur.yjsGeneration) || 0) + 1 });
      repaired.push(id); continue;
    }
    const origChanged = pfp !== (origFp[id] ?? state.fp[id]);
    if (!origChanged) {
      if (local.has(id)) { keptLocal++; continue; }
      // re-serialised here without a text change: restore the original's form (structure), advance the generation
      if (blipFingerprint(cur) !== pfp && blipCanonFp(cur) === blipCanonFp(p)) {
        writes.push({ ...cur, content: p.content, _rev: cur._rev, yjsGeneration: (Number(cur.yjsGeneration) || 0) + 1 });
        repaired.push(id);
      }
      continue;
    }
    if (!local.has(id)) {
      const { content, parentId, createdAt, updatedAt, authorId, authorName, authorAvatar, importedFrom, importedFiles } = p;
      writes.push({ ...cur, content, parentId, createdAt, updatedAt, authorId, authorName, importedFrom,
        ...(authorAvatar ? { authorAvatar } : {}), ...(importedFiles ? { importedFiles } : {}),
        _rev: cur._rev, yjsGeneration: (Number(cur.yjsGeneration) || 0) + 1 });
      changedIds.push(id); continue;
    }
    if (cur.deleted) { keptLocal++; continue; }                // deleted here, changed there: stays deleted, not copied
    const vid = `${id}:orig:${day}`;
    if (!byId.has(vid)) { writes.push(versionDoc(vid, id, p, '')); newIds.push(vid); }
    conflicts.push({ blipId: id, versionId: vid, original: [...Object.entries(mapNow)].find(([, a]) => a === id)?.[0] || '' });
    keep.add(id);
  }

  // topic body
  const topicTextSame = state.canonTopicFp !== undefined && topicCanonFp(wave.topic) === state.canonTopicFp;
  let topicKeep = !!state.topicKeepLocal || (topicFingerprint(wave.topic) !== state.topicFp && !topicTextSame);
  const topicOrigChanged = topicFingerprint(tPlan) !== origTopicFp;
  const lastTs = Math.max(Number(wave.topic.updatedAt) || 0, Number(tPlan.updatedAt) || 0);
  if (args.migrate) {
    const t = wave.topic;
    if (!topicKeep) {
      const contentSame = (t.content ?? '') === (tPlan.content ?? '') && (t.title ?? '') === (tPlan.title ?? '');
      // a topic activity time that is only the HTML reading's clock error (at most 3 h ahead of the exact time) is corrected
      const skew = Number(t.updatedAt) - Number(tPlan.updatedAt);
      const updatedAt = skew >= 0 && skew <= 3 * 3_600_000 ? tPlan.updatedAt : Math.max(Number(t.updatedAt) || 0, Number(tPlan.updatedAt) || 0);
      const rootAt = tPlan.rootUpdatedAt;
      if (!contentSame || (rootAt && t.rootUpdatedAt !== rootAt) || Number(t.createdAt) !== Number(tPlan.createdAt) || updatedAt !== t.updatedAt) {
        const { title, content, importedFrom } = tPlan;
        writes.push({ ...t, title, content, importedFrom, ...(rootAt ? { rootUpdatedAt: rootAt } : {}), createdAt: tPlan.createdAt, updatedAt,
          _rev: t._rev, yjsGeneration: contentSame ? (Number(t.yjsGeneration) || 0) : (Number(t.yjsGeneration) || 0) + 1 });
        repaired.push(topicId);
      }
    } else if (Number(wave.topic.createdAt) !== Number(tPlan.createdAt)) {
      writes.push({ ...wave.topic, createdAt: tPlan.createdAt, _rev: wave.topic._rev });
    }
  } else if (topicOrigChanged && !topicKeep) {
    const { title, content, rootUpdatedAt, rootAuthorAvatar, importedFrom } = tPlan;
    writes.push({ ...wave.topic, title, content, importedFrom, ...(rootUpdatedAt ? { rootUpdatedAt } : {}),
      ...(rootAuthorAvatar ? { rootAuthorAvatar } : {}), _rev: wave.topic._rev, updatedAt: lastTs,
      yjsGeneration: (Number(wave.topic.yjsGeneration) || 0) + 1 });
  } else {
    if (topicOrigChanged && topicKeep) {
      const vid = `${topicId}:orig:${day}:topic`;
      if (!byId.has(vid)) { writes.push(versionDoc(vid, topicId, { ...tPlan, authorId: tPlan.authorId, authorName: '' }, ' (topic text)')); newIds.push(vid); }
      conflicts.push({ blipId: topicId, versionId: vid, original: 'topic' });
      topicKeep = true;
    }
    if (!topicKeep && topicFingerprint(wave.topic) !== topicFingerprint(tPlan) && topicCanonFp(wave.topic) === topicCanonFp(tPlan)) {
      // topic body re-serialised here without a text change (e.g. a stale editor copy wrote back an old structure)
      writes.push({ ...wave.topic, content: tPlan.content, _rev: wave.topic._rev, updatedAt: Math.max(lastTs, Number(wave.topic.updatedAt) || 0),
        ...(tPlan.rootUpdatedAt ? { rootUpdatedAt: tPlan.rootUpdatedAt } : {}), ...(tPlan.rootAuthorAvatar ? { rootAuthorAvatar: tPlan.rootAuthorAvatar } : {}),
        yjsGeneration: (Number(wave.topic.yjsGeneration) || 0) + 1 });
      repaired.push(topicId);
    } else if (!topicKeep && ((tPlan.rootUpdatedAt && wave.topic.rootUpdatedAt !== tPlan.rootUpdatedAt)
      || (tPlan.rootAuthorAvatar && wave.topic.rootAuthorAvatar !== tPlan.rootAuthorAvatar))) {
      // the root blip's own date and picture come from the original; an editor save had dropped them (30 Nov 2026)
      writes.push({ ...wave.topic, ...(tPlan.rootUpdatedAt ? { rootUpdatedAt: tPlan.rootUpdatedAt } : {}),
        ...(tPlan.rootAuthorAvatar ? { rootAuthorAvatar: tPlan.rootAuthorAvatar } : {}),
        updatedAt: Math.max(lastTs, Number(wave.topic.updatedAt) || 0) });
      repaired.push(topicId);
    } else if (newIds.length && lastTs > (Number(wave.topic.updatedAt) || 0)) writes.push({ ...wave.topic, updatedAt: lastTs });
  }
  writes.push(...partWrites);

  const gone = Object.keys(state.map).filter((o) => !al.plannedIds.includes(o));
  const mapAll = { ...state.map, ...mapNow };                    // ids of replies gone from the original stay reserved

  const summary = { newBlips: newIds.length, changedBlips: changedIds.length, conflicts, keptLocal, goneFromOriginal: gone, repaired };
  if (!writes.length) {
    return out('unchanged', { reason: 'backup newer but nothing to merge', ...summary,
      state: { ...state, ...fmt, snapshotMtime, at: now, map: mapAll, keepLocal: [...keep], topicKeepLocal: topicKeep,
        canonFp: { ...(state.canonFp || {}), ...Object.fromEntries([...byId].filter(([id]) => !local.has(id)).map(([id, b]) => [id, blipCanonFp(b)])) } } });
  }
  if (args.dry) return out('refreshed', { reason: 'dry run, nothing written', ...summary, writes: writes.length });
  // a reply too large to show inline lives in two documents (preview blip + blip_fulltext): the refresh writes only the first, so a change
  // to such a reply upstream is not merged here but re-imported with the importer, which writes both
  const hugeWrite = writes.find((w) => w?.fullText && w._id !== topicId);
  if (hugeWrite) return out('refused', { reason: `a very large reply (${hugeWrite._id}) changed upstream: re-import this topic with the importer; nothing written` });

  // last line of defence: a content-changing write must advance the editor generation (see contentGeneration.ts)
  for (const w of writes) assertContentGeneration(w._id === topicId ? wave.topic : byId.get(w._id), w);
  await deps.bulkWrite(writes);
  let cleared = 0;
  if (changedIds.length) {
    const markers = await deps.readMarkersFor(topicId, changedIds);
    if (markers.length) { await deps.bulkWrite(markers.map((m) => ({ _id: m._id, _rev: m._rev, _deleted: true }))); cleared = markers.length; }
  }

  const after = await deps.loadWave(topicId);
  const liveAfter = new Map<string, any>(after.blips.filter((b) => !b._deleted).map((b) => [b._id, b]));
  const expected = [...newIds, ...changedIds];
  const missing = expected.filter((id) => !liveAfter.has(id));
  if (missing.length) return out('refused', { reason: `after writing, ${missing.length} planned blip(s) are not readable`, writes: writes.length, ...summary });
  for (const id of plannedSet) if (!liveAfter.has(id) && byId.has(id)) return out('refused', { reason: `after writing, blip ${id} is gone`, writes: writes.length, ...summary });

  const fp: Record<string, string> = {}; for (const [id, b] of liveAfter) fp[id] = blipFingerprint(b);
  const ofp: Record<string, string> = { ...(state.origFp || state.fp) };
  for (const id of plannedIds) ofp[id] = blipFingerprint(planned.get(id));
  const newState: TopicState = { topicId, snapshotMtime, count: plannedIds.length, map: mapAll, fp, topicFp: topicFingerprint(after.topic), at: now,
    origFp: ofp, origTopicFp: topicFingerprint(tPlan), keepLocal: [...keep], topicKeepLocal: topicKeep,
    canonFp: Object.fromEntries([...liveAfter].map(([id, b]) => [id, blipCanonFp(b)])), canonTopicFp: topicCanonFp(after.topic), ...fmt };
  return out('refreshed', { ...summary, readMarkersCleared: cleared, writes: writes.length, state: newState });
}
