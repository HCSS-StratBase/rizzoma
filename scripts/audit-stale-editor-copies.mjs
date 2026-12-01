#!/usr/bin/env node
/**
 * Audit (and optionally repair) stale collaborative-editor copies of imported topics.
 *
 *   node scripts/audit-stale-editor-copies.mjs [--ids id1,id2] [--state-dir /var/lib/rizzoma-refresh] [--apply] [--out report.json]
 *
 * Why: the editor stores Yjs snapshots/updates per (blip, yjsGeneration) and prefers them over the stored blip HTML
 * when non-empty. A server-side content write that does not advance yjsGeneration leaves an older editor copy valid,
 * and the next editor session saves that old copy back (the imported PASP root broke this way twice, 30 Nov 2026).
 *
 * For every blip and topic root of the imported topics it rebuilds the editor document of the CURRENT generation from
 * both stores ('yjs_snapshot' from the socket cache; 'editor_yjs_snapshot' + 'editor_yjs_update' from the REST path),
 * compares its plain text with the stored content's plain text (formatting ignored, as the refresh does) and classes:
 *   match         - same text (harmless)
 *   stale         - text differs and the stored content was written by the server (import/refresh) AFTER the copy
 *   editor-newer  - text differs and the copy is newer than the stored content (possible unsaved edit: never touched)
 * --apply advances yjsGeneration by one for `stale` targets only (the stored content stays the truth).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const dist = new URL('../dist/server/server/', import.meta.url);
const { find, getDocsById, bulkDocs } = await import(new URL('lib/couch.js', dist).href);
const require = createRequire(path.resolve('package.json'));
const Y = require('yjs');

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const APPLY = argv.includes('--apply');
const STATE = opt('--state-dir') || '/var/lib/rizzoma-refresh';
const OUT = opt('--out');
let ids = opt('--ids') ? opt('--ids').split(',') : null;
if (!ids) {
  const t = JSON.parse(fs.readFileSync(`${STATE}/topics.json`, 'utf8'));
  ids = (Array.isArray(t) ? t : t.topics || []).map((x) => (typeof x === 'string' ? x : x.id || x.topicId)).filter(Boolean);
}

const plain = (html) => String(html || '')
  .replace(/<span[^>]*class="[^"]*blip-thread-marker[^"]*"[^>]*>.*?<\/span>/g, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const gen = (v) => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
const all = async (selector) => {
  const out = []; let bookmark;
  for (;;) {
    const r = await find(selector, { limit: 500, ...(bookmark ? { bookmark } : {}) });
    const docs = r.docs || []; out.push(...docs);
    if (docs.length < 500 || !r.bookmark || r.bookmark === bookmark) return out;
    bookmark = r.bookmark;
  }
};
const fragText = (doc) => plain(doc.getXmlFragment('default').toString());

const report = { at: new Date().toISOString(), apply: APPLY, topics: ids.length, targets: 0, withCopy: 0,
  match: 0, stale: 0, editorNewer: 0, empty: 0, repaired: 0, details: [] };
for (const topicId of ids) {
  const topic = (await getDocsById([topicId]))[topicId];
  if (!topic || topic.type !== 'topic') continue;
  const blips = (await all({ type: 'blip', waveId: topicId })).filter((b) => !b.deleted);
  const targets = new Map([[topicId, topic], ...blips.map((b) => [b._id, b])]);
  const socketSnaps = await all({ type: 'yjs_snapshot', waveId: topicId });
  const restSnaps = await all({ type: 'editor_yjs_snapshot', waveId: topicId });
  const restUpds = await all({ type: 'editor_yjs_update', waveId: topicId });
  const keyOf = (d) => (d.blipId == null || d.blipId === '' || d.blipId === '__wave__' ? topicId : d.blipId);
  const fixes = [];
  for (const [id, target] of targets) {
    report.targets++;
    const g = gen(target.yjsGeneration);
    const docs = [];
    for (const s of socketSnaps) if (keyOf(s) === id && gen(s.yjsGeneration) === g) docs.push({ b64: s.snapshotB64, t: Number(s.updatedAt) || 0, src: 'socket' });
    const rs = restSnaps.filter((s) => keyOf(s) === id && gen(s.yjsGeneration) === g);
    const ru = restUpds.filter((u) => keyOf(u) === id && gen(u.yjsGeneration) === g).sort((a, b) => a.seq - b.seq);
    if (rs.length || ru.length) docs.push({ rest: true, snaps: rs, upds: ru, t: Math.max(0, ...rs.map((s) => Number(s.updatedAt) || 0), ...ru.map((u) => Number(u.createdAt) || 0)), src: 'rest' });
    if (!docs.length) continue;
    report.withCopy++;
    const stored = plain(target.content);
    const storedAt = Number(target.type === 'topic' ? (target.updatedAt) : target.updatedAt) || 0;
    let verdict = 'match'; let copyText = ''; let copyAt = 0; let src = '';
    for (const d of docs) {
      const yd = new Y.Doc();
      try {
        if (d.rest) { for (const s of d.snaps) Y.applyUpdate(yd, Buffer.from(s.snapshotB64, 'base64')); for (const u of d.upds) Y.applyUpdate(yd, Buffer.from(u.updateB64, 'base64')); }
        else Y.applyUpdate(yd, Buffer.from(d.b64, 'base64'));
      } catch { continue; }
      const txt = fragText(yd);
      if (!txt) { report.empty++; continue; }
      if (txt === stored) continue;
      copyText = txt; copyAt = d.t; src = d.src;
      verdict = copyAt > storedAt && !target.importedFrom ? 'editor-newer' : (copyAt > storedAt ? 'editor-newer' : 'stale');
      // a copy newer than the stored content may hold an unsaved edit: never touched automatically
      break;
    }
    if (verdict === 'match') { report.match++; continue; }
    if (verdict === 'stale') { report.stale++; fixes.push(target); }
    else report.editorNewer++;
    report.details.push({ topicId, id, verdict, src, generation: g, storedAt, copyAt, storedLen: stored.length, copyLen: copyText.length,
      storedHead: stored.slice(0, 80), copyHead: copyText.slice(0, 80) });
  }
  if (APPLY && fixes.length) {
    const res = await bulkDocs(fixes.map((t) => ({ ...t, yjsGeneration: gen(t.yjsGeneration) + 1 })), 120_000);
    const ok = (res || []).filter((r) => r.ok).length;
    report.repaired += ok;
  }
}
const s = JSON.stringify(report, null, 1);
if (OUT) fs.writeFileSync(OUT, s);
console.log(JSON.stringify({ ...report, details: report.details.length }, null, 1));
