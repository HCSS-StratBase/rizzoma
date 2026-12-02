import { describe, expect, it } from 'vitest';
import { parseBackupJson, compareParsed, usableHighlight, gadgetKind } from '../server/lib/backupImportJson';
import { parseBackupHtml, importParsedTopic, planBlips, type ImportDeps } from '../server/lib/backupImport';
import { flattenBackupJson, alignJsonToParsed } from '../server/lib/backupRefresh';
import { isBlbHtml } from '../shared/blbContent';

const ID = '03fc538796db42d8fd199e61b234022f';
const liliia = { name: 'Liliia Hudziuk', avatar: 'https://s3.amazonaws.com/rizzoma-rzavatars/avatars/379064386dd02114fadb077c99767bee?1', email: 'liliia.hudziuk@gmail.com' };
const T = (value: string, extra: any = {}) => ({ type: 'text', value, ...extra });
const li = (...nodes: any[]) => ({ type: 'listItem', nodes });
const ul = (level: number, ...items: any[]) => ({ type: 'list', subtype: 'unordered', level, nodes: items });
const ol = (level: number, start: number, ...items: any[]) => ({ type: 'list', subtype: 'ordered', level, start, nodes: items });
const reply = (id: string, timestamp: string, nodes: any[]) => ({ type: 'reply', id, timestamp, author: liliia, nodes });
const thread = (folded: boolean, ...replies: any[]) => ({ type: 'thread', folded, nodes: replies });

// the PASP "Background" reply, exactly as the JSON backup holds it: a FLAT sequence of lists with levels 0, 1, 0
const background = reply('0_b_ck4c_cpq0s', '2026-09-07T10:55:16.000Z', [
  ul(0, li(T('This is a NATO-commissioned deliverable,  part of HCSS')), li(T('The four topic clusters under the NATO contract:'))),
  ul(1, li(T('T1 — Arms control')), li(T('T2 — Escalation')), li(T('T3 — NATO')), li(T('T4 — Deep strike'))),
  ul(0, li(T('Deadline - 1 October 2026'))),
]);
const FIXTURE = {
  type: 'topic', url: `https://rizzoma.com/topic/${ID}/`, title: 'PASP "AI-Assisted Analysis"',
  nodes: [thread(false,
    reply('0_b_root', '2026-10-26T12:57:19.000Z', [
      { type: 'paragraph', nodes: [T('PASP "AI-Assisted Analysis"')] }, { type: 'paragraph', nodes: [] },
      ul(0,
        li(T('Oneliner'), thread(true, reply('0_b_one', '2026-09-07T08:02:57.000Z', [{ type: 'paragraph', nodes: [T('The project examines when, how and why.')] }]))),
        li(T('Background'), thread(true, background)),
        li(T('Marks '), T('bold', { bold: true }), T(' '), T('strike', { struckthrough: true }), T(' '), T('under', { underlined: true }), T(' '),
          T('hot', { bgColor: '#F2A79D' }), T(' '), T('paper', { bgColor: 'rgb(246, 245, 242)' }), T(' '), { type: 'text', url: 'https://www.zotero.org/groups/1075814', nodes: [T('Zotero group')] },
          { type: 'tag', value: 'HCSSTools' }, { type: 'recipient', user: { name: 'Manu Moreau', email: 'm@x.org' } }),
        li({ type: 'task', user: { name: 'Karlijn Jans', email: 'k@x.org' }, completed: false, deadline: '2017-09-28T00:00:00.000Z', daylong: true }),
        li({ type: 'gadget', url: 'https://raw.github.com/zmyaro/wave-gadgets/master/ynm/ynm.xml' }),
        li(T('Pic'), { type: 'file', name: 'shot.png', preview: 'https://rizzoma.com/r/files/thumbnail/x', url: 'https://rizzoma.com/r/files/x' }),
      ),
    ]),
    reply('0_b_second', '2026-12-01T09:00:00.000Z', [{ type: 'paragraph', nodes: [T('later root-level reply')] }]),
  )],
};

describe('JSON backup reader', () => {
  const parsed = parseBackupJson(FIXTURE);

  it('reads title, original topic id and the replies in depth-first order, with original ids', () => {
    expect(parsed.title).toBe('PASP "AI-Assisted Analysis"');
    expect(parsed.originalTopicId).toBe(ID);
    expect(parsed.replies).toHaveLength(2);
    expect(parsed.stats.replies).toBe(4);
    expect(parsed.replies[0]!.originalId).toBe('0_b_root');
    expect(parsed.replies[0]!.threads[1]![0]!.originalId).toBe('0_b_ck4c_cpq0s');
    expect(flattenBackupJson(FIXTURE).map((s) => s.id)).toEqual(['0_b_root', '0_b_one', '0_b_ck4c_cpq0s', '0_b_second']);
  });

  it('uses the exact UTC time of every reply', () => {
    expect(parsed.replies[0]!.createdAt).toBe(Date.parse('2026-10-26T12:57:19.000Z'));
    expect(parsed.replies[1]!.createdAt).toBe(Date.parse('2026-12-01T09:00:00.000Z'));
  });

  it('keeps the Background blip as ONE top-level list with T1-T4 NESTED under "The four topic clusters" (the HTML reader made them siblings)', () => {
    const bg = parsed.replies[0]!.threads[1]![0]!.html;
    expect(isBlbHtml(bg)).toBe(true);
    expect(bg).toBe(
      '<ul><li><p>This is a NATO-commissioned deliverable, part of HCSS</p></li>'
      + '<li><p>The four topic clusters under the NATO contract:</p>'
      + '<ul><li><p>T1 — Arms control</p></li><li><p>T2 — Escalation</p></li><li><p>T3 — NATO</p></li><li><p>T4 — Deep strike</p></li></ul></li>'
      + '<li><p>Deadline - 1 October 2026</p></li></ul>');
  });

  it('drops the title line and the blank line of the root reply, keeps the bullets and puts a marker per inline thread', () => {
    const root = parsed.replies[0]!.html;
    expect(isBlbHtml(root)).toBe(true);
    expect(root.startsWith('<ul><li><p>Oneliner')).toBe(true);
    expect(root).toContain('Background');
    expect(parsed.replies[0]!.threads).toHaveLength(2);
  });

  it('keeps bold, strike-through, underline, real highlights (not the paper tone), links, tags, mentions, tasks, gadgets and pictures', () => {
    const root = parsed.replies[0]!.html;
    expect(root).toContain('<strong>bold</strong>');
    expect(root).toContain('<s>strike</s>');
    expect(root).toContain('<u>under</u>');
    expect(root).toContain('<mark class="highlight" data-color="#f2a79d" style="background-color: #f2a79d; color: inherit">hot</mark>');
    expect(root).not.toContain('f6f5f2');
    expect(root).toContain('paper');
    expect(root).toContain('<a href="https://www.zotero.org/groups/1075814">Zotero group</a>');
    expect(root).toContain('#HCSSTools ');
    expect(root).toContain('@Manu Moreau');
    expect(root).toContain('~Karlijn Jans (due 2017-09-28)');
    expect(root).toContain('<a href="https://raw.github.com/zmyaro/wave-gadgets/master/ynm/ynm.xml">Voting gadget (yes / no / maybe)</a>');
    expect(root).toContain('[Image from the original Rizzoma, not part of the backup: shot.png]');
    expect(parsed.replies[0]!.files).toEqual([{ name: 'shot.png', originalUrl: 'https://rizzoma.com/r/files/x', kind: 'image', status: 'missing-in-backup' }]);
  });

  it('numbers ordered lists (top level inside the BLB bullets, nested as <ol>)', () => {
    const p = parseBackupJson({ type: 'topic', url: `https://rizzoma.com/topic/${ID}/`, title: 'T', nodes: [thread(false,
      reply('r', '2026-01-01T00:00:00.000Z', [{ type: 'paragraph', nodes: [T('T')] }, ol(0, 1, li(T('one')), li(T('two'))), ul(0, li(T('bullet'), thread(true, reply('c', '2026-01-02T00:00:00.000Z', [ol(0, 3, li(T('x')), li(T('y')))])))), ul(1, li(T('under bullet')))])) ] });
    expect(p.replies[0]!.html).toBe('<ul><li><p>1. one</p></li><li><p>2. two</p></li><li><p>bullet' + '0</p><ul><li><p>under bullet</p></li></ul></li></ul>');
    expect(p.replies[0]!.threads[0]![0]!.html).toBe('<ul><li><p>3. x</p></li><li><p>4. y</p></li></ul>');
  });

  it('plans ids exactly like the HTML reader (depth-first, root reply first) and aligns with its own JSON sequence', () => {
    const plan = planBlips(ID, parsed);
    expect(plan.planned.map((p) => p.reply.originalId)).toEqual(['0_b_one', '0_b_ck4c_cpq0s', '0_b_second']);
    const al = alignJsonToParsed(parsed, flattenBackupJson(FIXTURE));
    expect(al).toMatchObject({ ok: true, rootId: '0_b_root', plannedIds: ['0_b_one', '0_b_ck4c_cpq0s', '0_b_second'] });
  });

  it('imports: every blip is BLB, times exact, nesting kept, the root has no stray bullet, idempotent', async () => {
    const store = new Map<string, any>();
    const deps: ImportDeps = {
      getDoc: async (id) => (store.has(id) ? structuredClone(store.get(id)) : null),
      insertDoc: async (d) => { store.set(d._id, { ...d, _rev: '1-a' }); },
      updateDoc: async (d) => { store.set(d._id, { ...d, _rev: '2-b' }); },
      findUserByEmail: async () => null,
    };
    const r1 = await importParsedTopic(parsed, deps, {});
    expect(r1.blips).toMatchObject({ planned: 3, created: 3 });
    const bg = store.get(`${ID}:bi1`);
    expect(isBlbHtml(bg.content)).toBe(true);
    expect(bg.content).toContain('<li><p>The four topic clusters under the NATO contract:</p><ul><li><p>T1');
    expect(bg.createdAt).toBe(Date.parse('2026-09-07T10:55:16.000Z'));
    expect(bg.importedFrom.originalTime).toBe('2026-09-07T10:55:16.000Z');
    const topic = store.get(ID);
    expect(topic.content).toMatch(/^<h1>PASP .*<\/h1><ul><li><p>Oneliner/);
    expect(topic.rootUpdatedAt).toBe(Date.parse('2026-10-26T12:57:19.000Z'));
    const r2 = await importParsedTopic(parsed, deps, {});
    expect(r2.blips).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
  });

  it('highlight and gadget helpers', () => {
    expect(usableHighlight('#FFE066')).toBe('#ffe066');
    expect(usableHighlight('rgb(255, 255, 255)')).toBeNull();
    expect(usableHighlight('rgba(255, 255, 255, 0.1)')).toBeNull();
    expect(usableHighlight('rgb(253, 248, 238)')).toBeNull();
    expect(usableHighlight('rgb(181, 235, 94)')).toBe('#b5eb5e');
    expect(usableHighlight('nonsense')).toBeNull();
    expect(gadgetKind('https://x/code-highlight-gadget.xml ')).toBe('Code gadget');
    expect(gadgetKind('https://x/unknown.xml')).toBe('Gadget');
  });

  it('cross-check against the HTML reader reports counts, title, text differences and the clock shift', () => {
    const html = `<html><body><div class="export-content"><h1>PASP "AI-Assisted Analysis"</h1><a href="https://rizzoma.com/topic/${ID}/">o</a>
<div class="export-thread "><div class="export-reply"><div class="export-reply-info"><a href="mailto:liliia.hudziuk@gmail.com" title="Liliia Hudziuk" class="export-reply-author "></a><span class="export-reply-timestamp" title="2026-10-26 2:57 PM">x</span></div>
<div class="export-paragraph"><span class="export-text">PASP "AI-Assisted Analysis"</span></div></div></div></div></body></html>`;
    const cmp = compareParsed(parsed, parseBackupHtml(html));
    expect(cmp.titleSame).toBe(true);
    expect(cmp.replies).toEqual({ json: 4, html: 1 });
    expect(cmp.sameOrder).toBe(false);
    expect(cmp.timeShiftHours).toEqual({ '2': 1 });
  });
});
