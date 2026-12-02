import { describe, expect, it } from 'vitest';
import { parseBackupJson } from '../server/lib/backupImportJson';
import { importParsedTopic, hugeBlipParts, blipHtmlToLines, HUGE_BLIP_BYTES, HUGE_BLIP_PREVIEW_PARAGRAPHS, type ImportDeps } from '../server/lib/backupImport';

const ID = '550fd544fbc18e6366732ae67f654bbe';
const who = { name: 'Ihor T', avatar: '', email: 'ihor@example.org' };
const P = (v: string) => ({ type: 'paragraph', nodes: [{ type: 'text', value: v }] });
const reply = (id: string, nodes: any[]) => ({ type: 'reply', id, timestamp: '2023-12-21T05:09:08.000Z', author: who, nodes });
const LINE = '[2023-12-21 05:09:08.326] [INFO] [LM STUDIO SERVER] Verbose server logs are ENABLED & "quoted" <tag>';
const HUGE_PARAS = Math.ceil(HUGE_BLIP_BYTES / (LINE.length + 20)) + 500;
const fixture = (paras: number) => ({
  type: 'topic', url: `https://rizzoma.com/topic/${ID}/`, title: 'Resilience',
  nodes: [{ type: 'thread', folded: false, nodes: [reply('0_b_root', [P('Resilience'), { type: 'list', subtype: 'unordered', level: 0, nodes: [
    { type: 'listItem', nodes: [{ type: 'text', value: 'Logs' }, { type: 'thread', folded: true, nodes: [reply('0_b_big', Array.from({ length: paras }, (_v, i) => P(`${LINE} #${i}`)))] }] },
  ] }])] }],
});
const store = () => {
  const docs = new Map<string, any>();
  const deps: ImportDeps = {
    getDoc: async (id: string) => docs.get(id) ?? null,
    insertDoc: async (d: any) => { docs.set(d._id, { ...d, _rev: '1-a' }); },
    updateDoc: async (d: any) => { docs.set(d._id, { ...d, _rev: `${Number(String(d._rev).split('-')[0]) + 1}-b` }); },
    findUserByEmail: async () => null,
  } as any;
  return { docs, deps };
};

describe('a reply too large to show inline', () => {
  it('turns html into one line per paragraph and decodes entities', () => {
    expect(blipHtmlToLines('<ul><li><p>a &amp; b</p></li><li><p>c &lt;d&gt;</p></li></ul>')).toBe('a & b\nc <d>');
  });
  it('splits into a short preview with a link and the full text', () => {
    const html = '<ul><li>' + Array.from({ length: 3000 }, (_v, i) => `<p>line ${i} &amp; more</p>`).join('') + '</li></ul>';
    const parts = hugeBlipParts(html, `${ID}:bi7`, '0_b_big');
    expect(parts.paragraphs).toBe(3000);
    expect(parts.text.split('\n').length).toBe(3000);
    expect(parts.text.startsWith('line 0 & more\n')).toBe(true);
    expect(parts.stub).toContain(`href="/api/blips/${ID}:bi7/full-text"`);
    expect((parts.stub.match(/<p>line /g) || []).length).toBe(HUGE_BLIP_PREVIEW_PARAGRAPHS);
    expect(parts.stub.endsWith('</li></ul>')).toBe(true);
    expect((parts.stub.match(/<p>/g) || []).length).toBe((parts.stub.match(/<\/p>/g) || []).length);
    expect(Buffer.byteLength(parts.stub)).toBeLessThan(20_000);
    expect(parts.textTruncated).toBe(false);
  });
  it('the importer writes the preview into the blip and the full text into its own document, and leaves normal blips alone', async () => {
    const { docs, deps } = store();
    const big = parseBackupJson(fixture(HUGE_PARAS), ID);
    const r = await importParsedTopic(big, deps, {});
    const blip = [...docs.values()].find((d) => d.type === 'blip' && d.fullText);
    expect(blip).toBeTruthy();
    expect(Buffer.byteLength(blip.content)).toBeLessThan(20_000);
    expect(blip.content).toContain('Open the full text');
    const ft = docs.get(blip.fullText.docId);
    expect(ft).toMatchObject({ type: 'blip_fulltext', blipId: blip._id, waveId: ID });
    expect(ft.text).toContain('&');
    expect(ft.text.split('\n').length).toBe(HUGE_PARAS);
    expect(ft.text).toContain(`#${HUGE_PARAS - 1}`);
    expect(r.hugeBlips?.[0]).toMatchObject({ blipId: blip._id, paragraphs: HUGE_PARAS });
    // a second run writes nothing new
    const rev = docs.get(blip.fullText.docId)._rev;
    await importParsedTopic(parseBackupJson(fixture(HUGE_PARAS), ID), deps, {});
    expect(docs.get(blip.fullText.docId)._rev).toBe(rev);
    // a normal blip has no fullText and is stored whole
    const { docs: docs2, deps: deps2 } = store();
    await importParsedTopic(parseBackupJson(fixture(50), ID), deps2, {});
    expect([...docs2.values()].some((d) => d.type === 'blip_fulltext' || d.fullText)).toBe(false);
  });
});
