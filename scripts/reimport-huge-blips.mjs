#!/usr/bin/env node
/**
 * Re-import ONE already imported topic, writing only its very large replies (a reply above HUGE_BLIP_BYTES is stored as a preview blip plus a
 * blip_fulltext document, see src/server/lib/backupImport.ts). Every other document of the topic is left exactly as it is: the same importer
 * code runs against the real store, and a wrapper lets a write through only for a blip that carries fullText and for the blip_fulltext documents.
 * Run on the VPS from the live release, service environment loaded (set -a; . /etc/rizzoma/production.env; . /etc/rizzoma/green.env):
 *
 *   [DIST_DIR=<release>/dist/server/server] node scripts/reimport-huge-blips.mjs --topic <id> [--apply] [--json-dir /data/backups/rizzoma-backups/data/backups-json]
 *
 * Without --apply it is a dry run: it reports which blips would be written and the sizes, and writes nothing.
 * Afterwards the topic's refresh state must be re-recorded (the stored blip is now the preview): back up
 * /var/lib/rizzoma-refresh/topics/<id>.json, delete it, and run scripts/refresh-rizzoma-imports.mjs --ids <id> (it records a new baseline).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const dist = process.env.DIST_DIR ? pathToFileURL(`${process.env.DIST_DIR.replace(/\/$/, '')}/`) : new URL('../dist/server/server/', import.meta.url);
const { find, getDoc, insertDoc, updateDoc } = await import(new URL('lib/couch.js', dist).href);
const { importParsedTopic } = await import(new URL('lib/backupImport.js', dist).href);
const { parseBackupJson } = await import(new URL('lib/backupImportJson.js', dist).href);

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const TOPIC = opt('--topic'); const APPLY = argv.includes('--apply');
const JSON_DIR = opt('--json-dir', '/data/backups/rizzoma-backups/data/backups-json');
if (!TOPIC || !/^[0-9a-f]{32}$/.test(TOPIC)) { console.log('give --topic <32 hex id>'); process.exit(2); }
const file = fs.readdirSync(JSON_DIR).find((f) => f.endsWith(`_${TOPIC}.json`));
if (!file) { console.log('no JSON backup for', TOPIC); process.exit(3); }
const parsed = parseBackupJson(JSON.parse(fs.readFileSync(path.join(JSON_DIR, file), 'utf8')));
const notFound = (e) => String(e?.message || '').startsWith('404');
const real = async (id) => { try { return await getDoc(id); } catch (e) { if (notFound(e)) return null; throw e; } };
const topic = await real(TOPIC);
if (!topic || !topic.importedFrom) { console.log('the topic is not in this app or was not made by the importer'); process.exit(4); }
const owner = topic.ownerOverride?.email && topic.authorId ? { id: String(topic.authorId), email: String(topic.ownerOverride.email) } : undefined;

const written = []; const skipped = { n: 0 };
const allowed = (doc) => doc.type === 'blip_fulltext' || (doc.type === 'blip' && doc.fullText);
const guard = (write) => async (doc) => {
  if (!allowed(doc)) { skipped.n += 1; return; }
  written.push({ id: doc._id, type: doc.type, bytes: Buffer.byteLength(JSON.stringify(doc), 'utf8') });
  if (APPLY) await write(doc);
};
const deps = {
  getDoc: real,
  insertDoc: guard(async (doc) => { await insertDoc(doc); }),
  updateDoc: guard(async (doc) => { await updateDoc(doc); }),
  findUserByEmail: async (email) => (await find({ type: 'user', email }, { limit: 1 })).docs[0] || null,
};
const report = await importParsedTopic(parsed, deps, { owner, accountsOnly: true, markRead: false, dryRun: false });
console.log(JSON.stringify({ topic: TOPIC, title: parsed.title, apply: APPLY, hugeBlips: report.hugeBlips || [], documentsThatWouldBeOrWereWritten: written, documentsLeftAlone: skipped.n }, null, 2));
