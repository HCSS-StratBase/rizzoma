import { describe, expect, it } from 'vitest';
import { importParsedTopic, parseBackupHtml, type ImportDeps } from '../server/lib/backupImport';
import { alignJsonToParsed, flattenBackupJson, refreshTopic, type RefreshDeps } from '../server/lib/backupRefresh';

// A reply tree: [id, author, 'YYYY-M-D H:MM AM', text, children[]]; children hang on the reply's single bullet.
type R = { id: string; who: string; ts: string; text: string; kids?: R[] };
const TID = 'abcdefabcdefabcdefabcdefabcdef12';
const hReply = (r: R): string => `<div class="export-reply"><div class="export-reply-info"><a href="mailto:${r.who}" title="${r.who}" class="export-reply-author "></a><span class="export-reply-timestamp" title="${r.ts}">x</span></div>`
  + `<ul class="export-list"><li class="export-list-item"><span class="export-text">${r.text}</span>`
  + (r.kids?.length ? `<span class="export-thread-control"></span><div class="export-thread">${r.kids.map(hReply).join('')}</div>` : '')
  + `</li></ul></div>`;
const html = (root: R[]) => `<html><body><div class="export-content"><div class="export-header"><h1>Refresh fixture</h1><a href="https://rizzoma.com/topic/${TID}/">o</a></div>`
  + `<div class="export-thread">${root.map(hReply).join('')}</div></div></body></html>`;
// JSON: same tree, UTC times one hour behind the HTML wall clock (winter time)
const toUtc = (ts: string) => {
  const m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+) (AM|PM)$/.exec(ts)!;
  let h = Number(m[4]); if (m[6] === 'PM' && h !== 12) h += 12; if (m[6] === 'AM' && h === 12) h = 0;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[5])) - 3_600_000).toISOString();
};
const jReply = (r: R): any => ({ type: 'blip', id: r.id, timestamp: toUtc(r.ts), author: { email: r.who }, nodes: r.kids?.length ? [{ type: 'thread', nodes: r.kids.map(jReply) }] : [] });
const json = (root: R[]) => ({ type: 'topic', nodes: [{ type: 'thread', nodes: root.map(jReply) }] });

const SDS = { _id: 'user:sds', type: 'user', email: 'sds@x.org' };
const LIL = { _id: 'user:lil', type: 'user', email: 'lil@x.org' };
const users: Record<string, any> = { 'sds@x.org': SDS, 'lil@x.org': LIL };

const v1: R[] = [
  { id: 'o_root', who: 'sds@x.org', ts: '2026-11-10 9:00 AM', text: 'Progress', kids: [
    { id: 'o_a', who: 'lil@x.org', ts: '2026-11-11 10:00 AM', text: 'entry A' },
    { id: 'o_b', who: 'sds@x.org', ts: '2026-11-12 11:00 AM', text: 'entry B' },
  ] },
  { id: 'o_c', who: 'lil@x.org', ts: '2026-11-13 12:30 PM', text: 'late reply C' },
];
// v2: a new entry above A (newest first, as in Progress), B's text changed upstream
const v2: R[] = [
  { ...v1[0]!, kids: [
    { id: 'o_new', who: 'sds@x.org', ts: '2026-11-30 2:30 AM', text: 'entry NEW' },
    v1[0]!.kids![0]!,
    { ...v1[0]!.kids![1]!, text: 'entry B, corrected upstream' },
  ] },
  v1[1]!,
];

function world() {
  const store = new Map<string, any>();
  let rev = 1;
  const put = (d: any) => { if (d._deleted) { store.delete(d._id); return; } store.set(d._id, { ...d, _rev: `${rev++}-x` }); };
  const importDeps: ImportDeps = {
    getDoc: async (id) => (store.has(id) ? structuredClone(store.get(id)) : null),
    insertDoc: async (d) => put(d), updateDoc: async (d) => put(d),
    findUserByEmail: async (e) => users[e] || null,
  };
  let writes = 0;
  const deps: RefreshDeps = {
    loadWave: async (t) => ({
      topic: store.get(t) ? structuredClone(store.get(t)) : null,
      blips: [...store.values()].filter((d) => d.type === 'blip' && d.waveId === t).map((d) => structuredClone(d)),
      participants: [...store.values()].filter((d) => d.type === 'participant' && d.waveId === t).map((d) => structuredClone(d)),
    }),
    readMarkersFor: async (t, ids) => [...store.values()].filter((d) => d.type === 'read' && d.waveId === t && ids.includes(d.blipId)),
    bulkWrite: async (docs) => { writes += docs.length; docs.forEach(put); },
    findUserByEmail: async (e) => users[e] || null,
  };
  return { store, importDeps, deps, writes: () => writes };
}
const extra = [{ email: 'sds@x.org', role: 'editor' as const }];
const blipByText = (store: Map<string, any>, t: string) => [...store.values()].find((d) => d.type === 'blip' && String(d.content).includes(t));
const marker = (store: Map<string, any>, user: string, blipId: string) => store.has(`read:user:${user}:wave:${TID}:blip:${blipId}`);

async function imported() {
  const w = world();
  await importParsedTopic(parseBackupHtml(html(v1)), w.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra });
  return w;
}

describe('nightly refresh of imported topics', () => {
  it('aligns the JSON ids with the HTML replies across the wall-clock offset, and refuses a mismatch', () => {
    const parsed = parseBackupHtml(html(v1));
    const ok = alignJsonToParsed(parsed, flattenBackupJson(json(v1)));
    expect(ok).toEqual({ ok: true, rootId: 'o_root', plannedIds: ['o_a', 'o_b', 'o_c'] });
    const fewer = flattenBackupJson(json(v1)).slice(0, 3);
    expect(alignJsonToParsed(parsed, fewer).ok).toBe(false);
    const shifted = flattenBackupJson(json(v1)).map((s, i) => (i === 2 ? { ...s, ts: s.ts! + 17 * 60_000 } : s));
    expect(alignJsonToParsed(parsed, shifted).ok).toBe(false);
  });

  it('first run records a baseline without writing anything', async () => {
    const w = await imported();
    const before = JSON.stringify([...w.store.entries()]);
    const r = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v1)), seq: flattenBackupJson(json(v1)), snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    expect(r.status).toBe('baseline');
    expect(r.state!.map).toEqual({ o_a: `${TID}:bi0`, o_b: `${TID}:bi1`, o_c: `${TID}:bi2` });
    expect(w.writes()).toBe(0);
    expect(JSON.stringify([...w.store.entries()])).toBe(before);
  });

  it('adds a new reply unread under its own id, keeps later ids, and makes a changed reply unread again', async () => {
    const w = await imported();
    const base = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v1)), seq: flattenBackupJson(json(v1)), snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    const r = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v2)), seq: flattenBackupJson(json(v2)), snapshotMtime: 2, state: base.state!, deps: w.deps, extraParticipants: extra });
    expect(r.status).toBe('refreshed');
    expect(r.newBlips).toBe(1); expect(r.changedBlips).toBe(1);
    const nu = blipByText(w.store, 'entry NEW');
    expect(nu._id).toBe(`${TID}:ob:o_new`);
    expect(blipByText(w.store, 'entry A')._id).toBe(`${TID}:bi0`);          // not shifted by the insert above it
    expect(blipByText(w.store, 'late reply C')._id).toBe(`${TID}:bi2`);
    expect(marker(w.store, 'user:sds', nu._id)).toBe(false);                   // new: unread
    expect(marker(w.store, 'user:sds', `${TID}:bi1`)).toBe(false);             // changed upstream: unread again
    expect(marker(w.store, 'user:sds', `${TID}:bi0`)).toBe(true);              // untouched: still read
    expect(marker(w.store, 'user:lil', `${TID}:bi2`)).toBe(true);
    expect(String(w.store.get(TID).content)).toContain(`data-blip-thread="${TID}:ob:o_new"`);
    // a second run on the same backup is a no-op
    const again = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v2)), seq: flattenBackupJson(json(v2)), snapshotMtime: 2, state: r.state!, deps: w.deps, extraParticipants: extra });
    expect(again.status).toBe('unchanged');
  });

  const run = (w: any, v: R[], mtime: number, state: any, dry = false) =>
    refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v)), seq: flattenBackupJson(json(v)), snapshotMtime: mtime, state, deps: w.deps, extraParticipants: extra, dry });

  it('merges: a blip edited here is kept, new and upstream-changed replies still arrive', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    const a = w.store.get(`${TID}:bi0`); w.store.set(a._id, { ...a, content: a.content.replace('entry A', 'entry A, edited here') });
    const r = await run(w, v2, 2, base.state);
    expect(r.status).toBe('refreshed');
    expect(r.newBlips).toBe(1); expect(r.changedBlips).toBe(1); expect(r.conflicts).toEqual([]);
    expect(blipByText(w.store, 'entry A, edited here')._id).toBe(`${TID}:bi0`);   // local edit kept
    expect(blipByText(w.store, 'entry NEW')).toBeTruthy();                          // upstream new reply arrived
    expect(blipByText(w.store, 'corrected upstream')._id).toBe(`${TID}:bi1`);       // upstream change applied
    expect(w.store.get(`${TID}:bi1`).yjsGeneration).toBe(1);                        // stale editor copies cannot come back
  });

  it('a blip changed on both sides keeps the local version and adds the original as a marked, unread reply', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    const b = w.store.get(`${TID}:bi1`); w.store.set(b._id, { ...b, content: b.content.replace('entry B', 'entry B, Liliia edited here') });
    const r = await run(w, v2, Date.UTC(2026, 10, 30), base.state);
    expect(r.status).toBe('refreshed');
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts![0]).toMatchObject({ blipId: `${TID}:bi1`, original: 'o_b' });
    expect(blipByText(w.store, 'Liliia edited here')._id).toBe(`${TID}:bi1`);
    const ver = w.store.get(`${TID}:bi1:orig:2026-11-30`);
    expect(ver.parentId).toBe(`${TID}:bi1`);
    expect(ver.content).toContain('Version from the original Rizzoma, 2026-11-30');
    expect(ver.content).toContain('corrected upstream');
    expect(marker(w.store, 'user:sds', ver._id)).toBe(false);
    // next night: nothing new upstream for B -> the local version is NOT overwritten, no second copy
    const again = await run(w, v2, Date.UTC(2026, 11, 1), r.state);
    expect(again.conflicts).toEqual([]);
    expect(blipByText(w.store, 'Liliia edited here')._id).toBe(`${TID}:bi1`);
    expect(r.state!.keepLocal).toContain(`${TID}:bi1`);
  });

  it('a blip added in this app is kept and the merge goes on', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    w.store.set(`${TID}:local1`, { _id: `${TID}:local1`, type: 'blip', waveId: TID, parentId: `${TID}:bi0`, content: '<p>new here</p>' });
    const r = await run(w, v2, 2, base.state);
    expect(r.status).toBe('refreshed');
    expect(w.store.get(`${TID}:local1`).content).toBe('<p>new here</p>');
    expect(blipByText(w.store, 'entry NEW')).toBeTruthy();
  });

  it('a reply gone from the original is kept here and listed, not refused', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    const shrunk: R[] = [{ ...v1[0]!, kids: [v1[0]!.kids![0]!] }, v1[1]!];
    const r = await run(w, shrunk, 2, base.state);
    expect(r.status).not.toBe('refused');
    expect(r.goneFromOriginal).toEqual(['o_b']);
    expect(blipByText(w.store, 'entry B')._id).toBe(`${TID}:bi1`);
  });

  it('a topic body edited here is kept; a changed original body becomes a marked reply under the topic', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    const t = w.store.get(TID); w.store.set(TID, { ...t, title: 'Renamed here' });
    const r = await run(w, v2, Date.UTC(2026, 10, 30), base.state);
    expect(w.store.get(TID).title).toBe('Renamed here');
    expect(r.conflicts!.some((c) => c.blipId === TID)).toBe(true);
    expect(w.store.get(`${TID}:orig:2026-11-30:topic`).parentId).toBe(TID);
    expect(blipByText(w.store, 'entry NEW')).toBeTruthy();
  });

  it('a blip deleted here stays deleted even when it changed upstream', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    w.store.delete(`${TID}:bi1`);
    const r = await run(w, v2, 2, base.state);
    expect(r.status).toBe('refreshed');
    expect(w.store.has(`${TID}:bi1`)).toBe(false);
  });

  it('an editor re-save that changes no text is not a local edit: upstream changes still apply, structure is restored', async () => {
    const w = await imported();
    const base = await run(w, v1, 1, null);
    // the editor wraps markers in host spans and uses plain spaces; the topic body comes back nested under an empty bullet
    const b = w.store.get(`${TID}:bi1`); w.store.set(b._id, { ...b, content: b.content.replace(/&nbsp;/g, ' ').replace('<ul>', '<ul class="x">') });
    const t = w.store.get(TID);
    const broken = String(t.content).replace(/<ul>/, '<ul><li><p></p><ul>').replace(/<\/ul>/, '</ul></li></ul>');
    w.store.set(TID, { ...t, content: broken });
    const r = await run(w, v1, 2, base.state);                  // nothing new upstream
    expect(r.conflicts).toEqual([]);
    expect(r.repaired).toContain(TID);
    expect(String(w.store.get(TID).content)).not.toContain('<li><p></p><ul>');
    expect(w.store.get(TID).yjsGeneration).toBe(1);
    expect(w.store.get(TID).rootUpdatedAt).toBe(t.rootUpdatedAt);
    // an editor save that drops the root's own date: restored from the original on the next run
    const t2 = w.store.get(TID); const { rootUpdatedAt: _drop, ...noDate } = t2; w.store.set(TID, noDate);
    const r1b = await run(w, v1, 2.5, r.state);
    expect(r1b.repaired).toContain(TID);
    expect(w.store.get(TID).rootUpdatedAt).toBe(t.rootUpdatedAt);
    const r2 = await run(w, v2, 3, r1b.state);                    // upstream changes B: applied, no conflict
    expect(r2.conflicts).toEqual([]);
    expect(blipByText(w.store, 'corrected upstream')._id).toBe(`${TID}:bi1`);
  });

  it('refuses a baseline that does not match the app, and a dry run writes nothing', async () => {
    const w = await imported();
    const r = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v2)), seq: flattenBackupJson(json(v2)), snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    expect(r.status).toBe('refused');
    expect(r.state).toBeUndefined();
    const base = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v1)), seq: flattenBackupJson(json(v1)), snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    const n = w.writes();
    const dry = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v2)), seq: flattenBackupJson(json(v2)), snapshotMtime: 2, state: base.state!, deps: w.deps, extraParticipants: extra, dry: true });
    expect(dry).toMatchObject({ status: 'refreshed', newBlips: 1, changedBlips: 1 });
    expect(dry.state).toBeUndefined();
    expect(w.writes()).toBe(n);
  });
  it('baseline accepts a blip whose text matches but whose form differs, names a real text difference, and the next run restores the form', async () => {
    const w = await imported();
    const b = w.store.get(`${TID}:bi0`);
    w.store.set(b._id, { ...b, content: String(b.content).replace('<ul>', '<ul class="re-saved">') });  // form only
    const base = await run(w, v1, 1, null);
    expect(base.status).toBe('baseline');
    const r = await run(w, v1, 2, base.state);
    expect(r.repaired).toContain(`${TID}:bi0`);
    expect(String(w.store.get(`${TID}:bi0`).content)).not.toContain('re-saved');
    expect(w.store.get(`${TID}:bi0`).yjsGeneration).toBeGreaterThan(0);
    // a real text difference still refuses, and the refusal says which blip
    const w2 = await imported();
    const c = w2.store.get(`${TID}:bi2`);
    w2.store.set(c._id, { ...c, content: String(c.content).replace('late reply C', 'late reply C, edited'), updatedAt: Date.now() });
    const refused = await run(w2, v1, 1, null);
    expect(refused.status).toBe('refused');
    expect(refused.reason).toContain(`${TID}:bi2`);
  });

  it('a re-import that changes content advances the editor generation and never lowers it', async () => {
    const w = await imported();
    const id = `${TID}:bi1`;
    w.store.set(id, { ...w.store.get(id), yjsGeneration: 3 });
    const changed: R[] = [{ ...v1[0]!, kids: [v1[0]!.kids![0]!, { ...v1[0]!.kids![1]!, text: 'entry B, new text' }] }, v1[1]!];
    await importParsedTopic(parseBackupHtml(html(changed)), w.importDeps, { accountsOnly: true, extraParticipants: extra });
    expect(w.store.get(id).yjsGeneration).toBe(4);                   // was reset to 0 before the fix (PASP root, 30 Nov)
    expect(w.store.get(`${TID}:bi0`).yjsGeneration ?? 0).toBe(0);     // unchanged blip keeps its generation
  });
  it('baseline takes an upstream change to a blip never saved in this app, and still refuses a blip saved here', async () => {
    const w = await imported();
    const id = `${TID}:bi2`;
    const c = w.store.get(id);
    w.store.set(id, { ...c, content: String(c.content).replace('late reply C', 'late reply C (old import)') });   // updatedAt unchanged
    const base = await run(w, v1, 1, null);
    expect(base.status).toBe('baseline');
    expect(String(w.store.get(id).content)).not.toContain('old import');
    expect(w.store.get(id).yjsGeneration).toBeGreaterThan(Number(c.yjsGeneration) || 0);
  });

  it('an owner given to SDS survives the import and every refresh: original author on record, root picture gone, previous owner an editor', async () => {
    const w = world();
    const lilRoot: R[] = [{ ...v1[0]!, who: 'lil@x.org' }, v1[1]!];
    const lilRoot2: R[] = [{ ...v2[0]!, who: 'lil@x.org' }, v2[1]!];
    const av = (h: string) => h.replace('class="export-reply-author "></a>', 'class="export-reply-author "><img src="/s/img/user/lil.png"></a>');
    await importParsedTopic(parseBackupHtml(av(html(lilRoot))), w.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra, owner: { id: SDS._id, email: SDS.email } });
    const t = w.store.get(TID);
    expect(t.authorId).toBe('user:sds');
    expect(t.originalAuthorId).toBe('user:lil');
    expect(t.ownerOverride).toEqual({ email: 'sds@x.org' });
    expect(t.rootAuthorAvatar).toBeUndefined();
    expect(w.store.get(`participant:wave:${TID}:user:user:sds`).role).toBe('owner');
    expect(w.store.get(`participant:wave:${TID}:user:user:lil`).role).toBe('editor');
    const run2 = (v: R[], m: number, st: any) => refreshTopic({ topicId: TID, parsed: parseBackupHtml(av(html(v))), seq: flattenBackupJson(json(v)), snapshotMtime: m, state: st, deps: w.deps, extraParticipants: extra });
    const base = await run2(lilRoot, 1, null);
    const r = await run2(lilRoot2, 2, base.state);
    expect(r.status).toBe('refreshed');
    const after = w.store.get(TID);
    expect(after.authorId).toBe('user:sds');
    expect(after.rootAuthorAvatar).toBeUndefined();
    expect(w.store.get(`participant:wave:${TID}:user:user:sds`).role).toBe('owner');
    expect(w.store.get(`participant:wave:${TID}:user:user:lil`).role).toBe('editor');
    expect(blipByText(w.store, 'entry A').authorId).toBe('user:lil');
  });

  it('giving SDS the ownership never changes a topic date, the root date or any blip date or author', async () => {
    const plain = world(); const owned = world();
    await importParsedTopic(parseBackupHtml(html(v1)), plain.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra });
    await importParsedTopic(parseBackupHtml(html(v1)), owned.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra, owner: { id: LIL._id, email: LIL.email } });
    const a = plain.store.get(TID); const b = owned.store.get(TID);
    for (const k of ['createdAt', 'updatedAt', 'rootUpdatedAt']) expect(b[k]).toBe(a[k]);
    const blips = (st: Map<string, any>) => [...st.values()].filter((d) => d.type === 'blip').map((d) => [d._id, d.authorId, d.createdAt, d.updatedAt]).sort();
    expect(blips(owned.store)).toEqual(blips(plain.store));
    // and again through a refresh
    const run3 = (w: any, st: any, m: number) => refreshTopic({ topicId: TID, parsed: parseBackupHtml(html(v1)), seq: flattenBackupJson(json(v1)), snapshotMtime: m, state: st, deps: w.deps, extraParticipants: extra });
    await run3(owned, null, 1);
    const c = owned.store.get(TID);
    for (const k of ['createdAt', 'updatedAt', 'rootUpdatedAt']) expect(c[k]).toBe(a[k]);
  });
});
