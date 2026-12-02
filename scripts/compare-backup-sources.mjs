#!/usr/bin/env node
/**
 * READ-ONLY cross-check of the two readings of the original rizzoma.com backup (JSON-first importer, 2 Dec 2026):
 * for every topic id (default: /var/lib/rizzoma-refresh/topics.json) the JSON backup and the HTML backup are both parsed and
 * compared: reply counts, order, title, per-reply text, and the clock shift between them. Nothing is written except --out.
 *
 *   node scripts/compare-backup-sources.mjs [--ids id1,id2] [--out report.json]
 * Runs against the COMPILED release (dist/server/server/...), like the other admin scripts.
 */
import fs from 'node:fs';
import path from 'node:path';
const dist = new URL('../dist/server/server/', import.meta.url);
const { parseBackupHtml } = await import(new URL('lib/backupImport.js', dist).href);
const { parseBackupJson, compareParsed } = await import(new URL('lib/backupImportJson.js', dist).href);
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const DATA = '/data/backups/rizzoma-backups/data';
const HTML_DIR = `${DATA}/backups`; const JSON_DIR = `${DATA}/backups-json`;
const ids = opt('--ids') ? opt('--ids').split(',') : JSON.parse(fs.readFileSync('/var/lib/rizzoma-refresh/topics.json', 'utf8')).map((t) => t.id);
const newest = (dir, id, ext) => {
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(`_${id}.${ext}`));
  return all.length ? all.map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]).sort((a, b) => b[1] - a[1])[0][0] : null;
};
const out = []; const totals = { topics: 0, replies: 0, sameCount: 0, sameTitle: 0, repliesWithTextDiff: 0, failed: 0 };
for (const id of ids) {
  try {
    const h = newest(HTML_DIR, id, 'html'); const j = newest(JSON_DIR, id, 'json');
    if (!h || !j) { out.push({ id, error: `missing file (html ${!!h}, json ${!!j})` }); totals.failed++; continue; }
    const pj = parseBackupJson(JSON.parse(fs.readFileSync(path.join(JSON_DIR, j), 'utf8')));
    const ph = parseBackupHtml(fs.readFileSync(path.join(HTML_DIR, h), 'utf8'));
    const c = compareParsed(pj, ph);
    out.push({ id, title: pj.title, replies: c.replies, sameOrder: c.sameOrder, titleSame: c.titleSame, textDiffs: c.textDiffs.length, firstDiffs: c.textDiffs.slice(0, 5), timeShiftHours: c.timeShiftHours, stats: pj.stats });
    totals.topics++; totals.replies += c.replies.json; totals.sameCount += c.sameOrder ? 1 : 0; totals.sameTitle += c.titleSame ? 1 : 0; totals.repliesWithTextDiff += c.textDiffs.length;
  } catch (e) { out.push({ id, error: String(e?.message || e) }); totals.failed++; }
}
const text = JSON.stringify({ totals, topics: out }, null, 1);
if (opt('--out')) fs.writeFileSync(opt('--out'), text);
console.log(JSON.stringify(totals));
