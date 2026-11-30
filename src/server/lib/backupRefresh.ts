// Nightly refresh of topics imported from the ORIGINAL rizzoma.com backups (scripts/refresh-rizzoma-imports.mjs).
//
// While the original stays the master, new replies there should appear here the next morning, unread, without
// destroying anything people did in this app. Rules this file enforces (SDS, 30 Nov 2026):
//   - same topics only: the caller passes the imported set; nothing is added to it here;
//   - ids stay put: the first run on a topic records which original blip id each existing app blip came from (the
//     JSON backup carries the original ids, the HTML backup the content; both list the replies in the same
//     depth-first order, checked by count and timestamp). Later runs keep every mapped id and give a new original
//     reply the id `<topic>:ob:<original id>`, so a reply inserted in the middle shifts nothing;
//   - local edits win: when any blip or the topic body changed in this app since the last run (fingerprints of
//     content, parent and deleted flag), or a blip was added here, the topic is SKIPPED and reported, never
//     overwritten;
//   - validate before publishing: misaligned backups, a reply that vanished from the original, fewer replies than
//     last time, or a write the plan does not explain REFUSE the topic; nothing is written for it;
//   - unread: new blips get no read marker (so they show green to every participant); a blip whose original text
//     changed loses its read markers; everything else keeps its read state.
import { createHash } from 'node:crypto';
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
};
export type RefreshStatus = 'baseline' | 'refreshed' | 'unchanged' | 'skipped-local-edits' | 'refused';
export type RefreshOutcome = {
  topicId: string; status: RefreshStatus; reason?: string;
  newBlips: number; changedBlips: number; readMarkersCleared: number; writes: number;
  state?: TopicState; localEdits?: string[];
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
}): Promise<RefreshOutcome> {
  const { topicId, parsed, seq, snapshotMtime, state, deps } = args;
  const now = args.now ?? Date.now();
  const out = (status: RefreshStatus, extra: Partial<RefreshOutcome> = {}): RefreshOutcome =>
    ({ topicId, status, newBlips: 0, changedBlips: 0, readMarkersCleared: 0, writes: 0, ...extra });

  if (state && state.snapshotMtime >= snapshotMtime) return out('unchanged', { reason: 'no newer backup', state });
  const al = alignJsonToParsed(parsed, seq);
  if (!al.ok) return out('refused', { reason: al.reason });

  const wave = await deps.loadWave(topicId);
  if (!wave.topic) return out('refused', { reason: 'topic not in this app' });
  if (!wave.topic.importedFrom) return out('refused', { reason: 'topic was not made by the importer' });
  const live = wave.blips.filter((b) => !b._deleted);

  // local edits since the last run win: skip, never overwrite
  if (state) {
    const edits: string[] = [];
    for (const b of live) {
      if (!(b._id in state.fp)) edits.push(`${b._id}: added in this app`);
      else if (blipFingerprint(b) !== state.fp[b._id]) edits.push(`${b._id}: changed in this app`);
    }
    if (topicFingerprint(wave.topic) !== state.topicFp) edits.push(`${topicId}: topic body changed in this app`);
    if (edits.length) return out('skipped-local-edits', { reason: `${edits.length} local edit(s)`, localEdits: edits.slice(0, 50), state });
    // shrink / vanished replies: refuse
    const present = new Set(al.plannedIds);
    const vanished = Object.keys(state.map).filter((o) => !present.has(o));
    if (vanished.length) return out('refused', { reason: `${vanished.length} reply(ies) of the last run are gone from the backup (e.g. ${vanished[0]})` });
    if (al.plannedIds.length < state.count) return out('refused', { reason: `backup has ${al.plannedIds.length} replies, last run ${state.count}` });
  }

  const idFor = state
    ? (k: number) => state.map[al.plannedIds[k]!] ?? `${topicId}:ob:${safeId(al.plannedIds[k]!)}`
    : (k: number) => `${topicId}:bi${k}`;

  // run the importer against an in-memory copy, capturing every write it would make
  const store = new Map<string, any>();
  for (const d of [wave.topic, ...wave.blips, ...wave.participants]) store.set(d._id, d);
  const writes = new Map<string, { kind: 'insert' | 'update'; doc: any }>();
  await importParsedTopic(parsed, {
    getDoc: async (id) => store.get(id) ?? null,
    insertDoc: async (doc) => { writes.set(doc._id, { kind: 'insert', doc }); },
    updateDoc: async (doc) => { writes.set(doc._id, { kind: 'update', doc }); },
    findUserByEmail: deps.findUserByEmail,
  }, { accountsOnly: true, markRead: false, idFor, extraParticipants: args.extraParticipants, now });

  const plannedSet = new Set(al.plannedIds.map((_o, k) => idFor(k)));
  const isParticipant = (id: string) => id.startsWith(`participant:wave:${topicId}:`);
  const unexplained: string[] = [];
  const newIds: string[] = []; const changedIds: string[] = [];
  for (const [id, w] of writes) {
    if (id === topicId || isParticipant(id)) continue;
    if (!plannedSet.has(id)) { unexplained.push(id); continue; }
    if (w.kind === 'insert') newIds.push(id); else changedIds.push(id);
  }
  if (unexplained.length) return out('refused', { reason: `writes the plan does not explain: ${unexplained.slice(0, 3).join(', ')}` });

  const mapNow: Record<string, string> = {};
  al.plannedIds.forEach((o, k) => { mapNow[o] = idFor(k); });

  if (!state) {
    // first run: the app must already hold exactly what this backup gives, or we cannot tell imports from edits
    if (newIds.length || changedIds.length) {
      return out('refused', { reason: `baseline differs from the backup (${newIds.length} missing, ${changedIds.length} different); no state recorded` });
    }
  } else if (!writes.size) {
    return out('unchanged', { reason: 'backup newer but no reply changed', state: { ...state, snapshotMtime, at: now } });
  }

  if (args.dry) return out(state ? 'refreshed' : 'baseline', { reason: 'dry run, nothing written', newBlips: newIds.length, changedBlips: changedIds.length, writes: state ? writes.size : 0 });

  let cleared = 0;
  if (state && writes.size) {
    await deps.bulkWrite([...writes.values()].map((w) => w.doc));
    if (changedIds.length) {
      const markers = await deps.readMarkersFor(topicId, changedIds);
      if (markers.length) { await deps.bulkWrite(markers.map((m) => ({ _id: m._id, _rev: m._rev, _deleted: true }))); cleared = markers.length; }
    }
  }

  const after = state && writes.size ? await deps.loadWave(topicId) : wave;
  const liveAfter = after.blips.filter((b) => !b._deleted);
  const missing = [...plannedSet].filter((id) => !liveAfter.some((b) => b._id === id));
  if (missing.length) return out('refused', { reason: `after writing, ${missing.length} planned blip(s) are not readable`, writes: writes.size });

  const fp: Record<string, string> = {};
  for (const b of liveAfter) fp[b._id] = blipFingerprint(b);
  const newState: TopicState = { topicId, snapshotMtime, count: al.plannedIds.length, map: mapNow, fp, topicFp: topicFingerprint(after.topic), at: now };
  return out(state ? 'refreshed' : 'baseline', { newBlips: newIds.length, changedBlips: changedIds.length, readMarkersCleared: cleared, writes: state ? writes.size : 0, state: newState });
}
