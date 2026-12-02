import { describe, expect, it } from 'vitest';
import { parseBackupJson } from '../server/lib/backupImportJson';
import { importParsedTopic } from '../server/lib/backupImport';
import { bufferedImportDeps, type RawStore } from '../server/lib/batchImportDeps';

const ID = 'aaaabbbbccccddddeeeeffff00001111';
const au = { name: 'Liliia Hudziuk', avatar: '', email: 'liliia.hudziuk@gmail.com' };
const rep = (id: string, ts: string, nodes: any[]) => ({ type: 'reply', id, timestamp: ts, author: au, nodes });
const P = (t: string) => ({ type: 'paragraph', nodes: [{ type: 'text', value: t }] });
const FIXTURE = {
  type: 'topic', url: `https://rizzoma.com/topic/${ID}/`, title: 'Batch test topic',
  nodes: [{ type: 'thread', folded: false, nodes: [
    rep('0_b_root', '2026-10-01T10:00:00.000Z', [P('Batch test topic'), { type: 'list', subtype: 'unordered', level: 0, nodes: [
      { type: 'listItem', nodes: [{ type: 'text', value: 'One' }, { type: 'thread', folded: true, nodes: [rep('0_b_a', '2026-10-02T10:00:00.000Z', [P('child a')])] }] },
      { type: 'listItem', nodes: [{ type: 'text', value: 'Two' }, { type: 'thread', folded: true, nodes: [rep('0_b_b', '2026-10-03T10:00:00.000Z', [P('child b')])] }] },
    ] }]),
  ] }],
};
const OWNER = { id: '0b997d49bf636cdd371819e136000a5a', email: 'sdspieg@gmail.com' };

const store = () => {
  const docs = new Map<string, any>(); const calls = { get: 0, insert: 0, update: 0, bulk: 0, user: 0 };
  const raw: RawStore = {
    getDoc: async (id) => { calls.get++; return docs.get(id) ?? null; },
    insertDoc: async (d) => { calls.insert++; docs.set(d._id, d); },
    updateDoc: async (d) => { calls.update++; docs.set(d._id, d); },
    findUserByEmail: async (e) => { calls.user++; return [...docs.values()].find((d) => d.type === 'user' && d.email === e) ?? null; },
    bulkInsert: async (chunk) => { calls.bulk++; for (const d of chunk) { if (docs.has(d._id)) throw new Error(`conflict ${d._id}`); docs.set(d._id, d); } },
  };
  return { docs, calls, raw };
};
// A re-run of the importer stamps yjsGeneration: 0 on the participant documents (withContentGeneration is applied to every
// document it updates): harmless, and not a difference in content, so it is left out of the comparison.
const strip = (docs: Map<string, any>) => JSON.stringify([...docs.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([id, d]) => { if (d?.type !== 'participant') return [id, d]; const { yjsGeneration: _g, ...rest } = d; return [id, rest]; }));

describe('bulk import of a fresh topic', () => {
  const parsed = parseBackupJson(FIXTURE);
  const opts = { owner: OWNER, accountsOnly: true, markRead: true, now: 1_800_000_000_000 };

  it('writes exactly the same documents as the get-then-write path, in far fewer requests', async () => {
    const slow = store(); const fast = store();
    for (const s of [slow, fast]) s.docs.set('user:email:lili', { _id: 'user:email:lili', type: 'user', email: 'liliia.hudziuk@gmail.com' });
    const d1 = bufferedImportDeps(ID, false, slow.raw);
    await importParsedTopic(parsed, d1.deps, opts); await d1.flush();
    const d2 = bufferedImportDeps(ID, true, fast.raw, { flushSize: 3 });
    await importParsedTopic(parsed, d2.deps, opts); await d2.flush();
    expect(strip(fast.docs)).toBe(strip(slow.docs));
    expect(fast.docs.size).toBeGreaterThan(8);              // topic, 3 blips, participants, read markers
    expect(fast.calls.get).toBeLessThan(slow.calls.get);     // no read of a document that cannot exist
    expect(fast.calls.insert).toBe(0);                       // everything of the topic went through bulk
    expect(fast.calls.bulk).toBeGreaterThan(1);              // chunked
    expect(d2.stats.buffered).toBe(fast.docs.size - 1);      // all but the pre-existing user
  });

  it('a started-but-unfinished topic is re-run through the slow path and stays idempotent', async () => {
    const s = store();
    const first = bufferedImportDeps(ID, true, s.raw);
    await importParsedTopic(parsed, first.deps, opts); await first.flush();
    const before = strip(s.docs);
    const again = bufferedImportDeps(ID, false, s.raw);   // fresh = false: the topic exists
    await importParsedTopic(parsed, again.deps, opts); await again.flush();
    expect(strip(s.docs)).toBe(before);
    expect(s.calls.bulk).toBe(1);
  });

  it('a bulk write that reports a failure stops the topic', async () => {
    const s = store(); s.raw.bulkInsert = async () => { throw new Error('bulk write: 1 failed'); };
    const d = bufferedImportDeps(ID, true, s.raw, { flushSize: 2 });
    await expect((async () => { await importParsedTopic(parsed, d.deps, opts); await d.flush(); })()).rejects.toThrow(/bulk write/);
  });
});

import { limitBlipHtml, MAX_BLIP_HTML_BYTES } from '../server/lib/backupImport';
describe('oversize blips and byte-limited chunks', () => {
  it('leaves a normal blip alone and cuts an oversized one at a paragraph with a visible notice and closed tags', () => {
    const small = '<ul><li><p>one</p></li></ul>';
    expect(limitBlipHtml(small, 'x')).toBe(small);
    const big = '<ul><li>' + '<p>[2023-12-21] [INFO] Accumulated tokens: 1 | Moderately Related</p>'.repeat(120_000) + '</li></ul>';
    expect(Buffer.byteLength(big)).toBeGreaterThan(6_000_000);
    expect(MAX_BLIP_HTML_BYTES).toBe(48_000_000);
    const out = limitBlipHtml(big, '0_b_big', 6_000_000);
    expect(Buffer.byteLength(out)).toBeLessThan(6_000_000);
    expect(out).toContain('Cut by the import');
    expect(out.endsWith('</li></ul>')).toBe(true);
    expect((out.match(/<p>/g) || []).length).toBe((out.match(/<\/p>/g) || []).length);
  });
  it('splits a buffer into requests by bytes as well as count', async () => {
    const s = store(); const sizes: number[] = [];
    s.raw.bulkInsert = async (c) => { sizes.push(c.length); };
    const d = bufferedImportDeps('t', true, s.raw, { flushSize: 400, flushBytes: 1000 });
    for (let i = 0; i < 10; i++) await d.deps.insertDoc({ _id: `t:${i}`, type: 'blip', content: 'x'.repeat(400) });
    await d.flush();
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(10);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(3);
  });
});
