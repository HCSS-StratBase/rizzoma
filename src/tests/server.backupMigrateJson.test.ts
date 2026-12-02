import { describe, expect, it } from 'vitest';
import { importParsedTopic, parseBackupHtml, type ImportDeps } from '../server/lib/backupImport';
import { parseBackupJson } from '../server/lib/backupImportJson';
import { flattenBackupJson, refreshTopic, type RefreshDeps } from '../server/lib/backupRefresh';

// One-time move of an imported topic from the HTML reading to the JSON reading (2 Dec 2026): reformat what nobody edited,
// keep read markers and local edits, set the exact times, and let the nightly run go on without turning anything unread.
const TID = 'abcdefabcdefabcdefabcdefabcdef34';
const SDS = { _id: 'user:sds', type: 'user', email: 'sds@x.org' };
const LIL = { _id: 'user:lil', type: 'user', email: 'lil@x.org' };
const users: Record<string, any> = { 'sds@x.org': SDS, 'lil@x.org': LIL };
const extra = [{ email: 'sds@x.org', role: 'editor' as const }];

const author = (mail: string) => `<div class="export-reply-info"><a href="mailto:${mail}" title="${mail}" class="export-reply-author "></a><span class="export-reply-timestamp" title="TS">x</span></div>`;
const reply = (mail: string, ts: string, body: string) => `<div class="export-reply">${author(mail).replace('TS', ts)}${body}</div>`;
// the HTML export prints a SIBLING list for a sub-list (the old reader could not nest it); wall clock one hour ahead of UTC
const HTML = `<html><body><div class="export-content"><div class="export-header"><h1>Migrate fixture</h1><a href="https://rizzoma.com/topic/${TID}/">o</a></div><div class="export-thread">`
  + reply('sds@x.org', '2026-11-10 10:00 AM', '<ul class="export-list"><li class="export-list-item"><span class="export-text">Progress</span><span class="export-thread-control"></span><div class="export-thread">'
    + reply('lil@x.org', '2026-11-11 11:00 AM', '<ul class="export-list"><li class="export-list-item"><span class="export-text">entry A</span></li></ul>')
    + reply('sds@x.org', '2026-11-12 12:00 PM', '<ul class="export-list"><li class="export-list-item"><span class="export-text">B1</span></li></ul><ul class="export-list"><li class="export-list-item"><span class="export-text">B1a</span></li></ul>')
    + '</div></li></ul>')
  + reply('lil@x.org', '2026-11-13 1:30 PM', '<div class="export-paragraph"><span class="export-text">late reply C</span></div>')
  + '</div></div></body></html>';

const J = (mail: string, ts: string, id: string, nodes: any[]) => ({ type: 'reply', id, timestamp: ts, author: { name: mail, email: mail, avatar: '' }, nodes });
const T = (v: string) => ({ type: 'text', value: v });
const li = (...n: any[]) => ({ type: 'listItem', nodes: n });
const ul = (level: number, ...items: any[]) => ({ type: 'list', subtype: 'unordered', level, nodes: items });
const JSON_BACKUP = { type: 'topic', url: `https://rizzoma.com/topic/${TID}/`, title: 'Migrate fixture', nodes: [{ type: 'thread', folded: false, nodes: [
  J('sds@x.org', '2026-11-10T09:00:00.000Z', 'o_root', [{ type: 'paragraph', nodes: [T('Migrate fixture')] }, ul(0, li(T('Progress'), { type: 'thread', folded: true, nodes: [
    J('lil@x.org', '2026-11-11T10:00:00.000Z', 'o_a', [ul(0, li(T('entry A')))]),
    J('sds@x.org', '2026-11-12T11:00:00.000Z', 'o_b', [ul(0, li(T('B1'))), ul(1, li(T('B1a')))]),
  ] }))]),
  J('lil@x.org', '2026-11-13T12:30:00.000Z', 'o_c', [{ type: 'paragraph', nodes: [T('late reply C')] }]),
] }] };

function world() {
  const store = new Map<string, any>(); let rev = 1; let writes = 0;
  const put = (d: any) => { if (d._deleted) { store.delete(d._id); return; } store.set(d._id, { ...d, _rev: `${rev++}-x` }); };
  const importDeps: ImportDeps = { getDoc: async (id) => (store.has(id) ? structuredClone(store.get(id)) : null), insertDoc: async (d) => put(d), updateDoc: async (d) => put(d), findUserByEmail: async (e) => users[e] || null };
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
const marker = (store: Map<string, any>, user: string, blipId: string) => store.has(`read:user:${user}:wave:${TID}:blip:${blipId}`);

describe('migration from the HTML reading to the JSON reading', () => {
  it('reformats unedited blips, keeps read markers and local edits, sets exact times, and the next nightly run is a no-op', async () => {
    const w = world();
    await importParsedTopic(parseBackupHtml(HTML), w.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra });
    const seq = flattenBackupJson(JSON_BACKUP);
    // baseline with the HTML reading (as recorded on 30 Nov / 1 Dec)
    const base = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(HTML), seq, snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    expect(base.status).toBe('baseline');
    // B (bi1) is the HTML reading's mis-nested one
    expect(w.store.get(`${TID}:bi1`).content).toBe('<ul><li><ul><li><p>B1</p></li></ul><ul><li><p>B1a</p></li></ul></li></ul>');
    // somebody edited A (bi0) in this app after the baseline
    const a = w.store.get(`${TID}:bi0`); a.content = '<ul><li><p>entry A, edited here</p></li></ul>'; a.yjsGeneration = 1; w.store.set(a._id, a);
    const readBefore = [...w.store.keys()].filter((k) => k.startsWith('read:')).length;

    const parsedJson = parseBackupJson(JSON_BACKUP);
    const r = await refreshTopic({ topicId: TID, parsed: parsedJson, seq, snapshotMtime: 2, state: base.state!, deps: w.deps, extraParticipants: extra, migrate: true });
    expect(r.status).toBe('refreshed');
    expect(r.changedBlips).toBe(0); expect(r.newBlips).toBe(0); expect(r.readMarkersCleared).toBe(0);
    expect(r.state!.format).toBe('json1');

    const b = w.store.get(`${TID}:bi1`);
    expect(b.content).toBe('<ul><li><p>B1</p><ul><li><p>B1a</p></li></ul></li></ul>');       // nested, one bullet
    expect(b.yjsGeneration).toBe(1);                                                             // the editor generation advanced
    expect(b.createdAt).toBe(Date.parse('2026-11-12T11:00:00.000Z'));                           // exact UTC, not the wall clock
    const c = w.store.get(`${TID}:bi2`);
    expect(c.createdAt).toBe(Date.parse('2026-11-13T12:30:00.000Z'));
    const aAfter = w.store.get(`${TID}:bi0`);
    expect(aAfter.content).toBe('<ul><li><p>entry A, edited here</p></li></ul>');                // local edit kept
    expect(aAfter.createdAt).toBe(Date.parse('2026-11-11T10:00:00.000Z'));                       // only its original time is corrected
    expect(aAfter.yjsGeneration).toBe(1);
    expect([...w.store.keys()].filter((k) => k.startsWith('read:')).length).toBe(readBefore);    // nothing turned unread
    expect(marker(w.store, 'user:sds', `${TID}:bi1`)).toBe(true);
    const topic = w.store.get(TID);
    expect(topic.rootUpdatedAt).toBe(Date.parse('2026-11-10T09:00:00.000Z'));

    // the nightly run after the migration, JSON-first, same backup newer by a day: nothing to do, nothing written
    const before = w.writes();
    const next = await refreshTopic({ topicId: TID, parsed: parseBackupJson(JSON_BACKUP), seq, snapshotMtime: 3, state: r.state!, deps: w.deps, extraParticipants: extra, format: 'json1' });
    expect(next.status).toBe('unchanged');
    expect(w.writes()).toBe(before);
    expect(next.state!.format).toBe('json1');
  });

  it('after the migration an upstream change arrives as an ordinary refresh: changed blip unread, new blip unread', async () => {
    const w = world();
    await importParsedTopic(parseBackupHtml(HTML), w.importDeps, { accountsOnly: true, markRead: true, extraParticipants: extra });
    const seq = flattenBackupJson(JSON_BACKUP);
    const base = await refreshTopic({ topicId: TID, parsed: parseBackupHtml(HTML), seq, snapshotMtime: 1, state: null, deps: w.deps, extraParticipants: extra });
    const mig = await refreshTopic({ topicId: TID, parsed: parseBackupJson(JSON_BACKUP), seq, snapshotMtime: 2, state: base.state!, deps: w.deps, extraParticipants: extra, migrate: true });
    const next: any = structuredClone(JSON_BACKUP);
    next.nodes[0].nodes[0].nodes[1].nodes[0].nodes[1].nodes[1].nodes[0].nodes[0].nodes[0].value = 'B1 corrected upstream';
    next.nodes[0].nodes.push(J('sds@x.org', '2026-12-01T08:00:00.000Z', 'o_d', [{ type: 'paragraph', nodes: [T('brand new reply')] }]));
    const r = await refreshTopic({ topicId: TID, parsed: parseBackupJson(next), seq: flattenBackupJson(next), snapshotMtime: 3, state: mig.state!, deps: w.deps, extraParticipants: extra, format: 'json1' });
    expect(r.status).toBe('refreshed');
    expect(r.changedBlips).toBe(1); expect(r.newBlips).toBe(1);
    expect(marker(w.store, 'user:sds', `${TID}:bi1`)).toBe(false);
    expect(marker(w.store, 'user:sds', `${TID}:bi0`)).toBe(true);
  });
});
