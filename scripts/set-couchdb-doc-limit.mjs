#!/usr/bin/env node
// Reads or sets CouchDB's max_document_size on the live node through the config API and proves it with two scratch documents.
//   node scripts/set-couchdb-doc-limit.mjs            show the value
//   node scripts/set-couchdb-doc-limit.mjs 64000000   set it (2 Dec 2026: raised from the 8,000,000 default)
//   node scripts/set-couchdb-doc-limit.mjs 8000000    REVERT to the default (also delete ops/couchdb/10-rizzoma-limits.ini and its mount)
// Env: COUCHDB_URL (with the admin login, as the app uses it). The scratch database is deleted again. The credentials are never printed.
const url = new URL(process.env.COUCHDB_URL || 'http://127.0.0.1:5984');
const auth = url.username ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}` : undefined;
url.username = ''; url.password = '';
const base = url.toString().replace(/\/$/, '');
const call = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, text: await r.text() };
};
const want = process.argv[2];
const show = async () => { const r = await call('GET', '/_node/_local/_config/couchdb/max_document_size'); return r.status === 200 ? r.text.trim() : '(not set: the default 8000000 applies)'; };
console.log('before:', await show());
if (!want) process.exit(0);
if (!/^\d+$/.test(want)) { console.log('give the limit in bytes'); process.exit(2); }
const put = await call('PUT', '/_node/_local/_config/couchdb/max_document_size', want);
console.log('set:', put.status, put.text.trim());
console.log('after:', await show());
const db = 'zz_doc_limit_probe';
await call('PUT', `/${db}`);
const limit = Number(want);
for (const [label, bytes] of [['just under', Math.floor(limit * 0.9)], ['just over', Math.floor(limit * 1.1)]]) {
  const r = await call('PUT', `/${db}/probe_${label.replace(' ', '_')}`, { type: 'probe', text: 'x'.repeat(bytes) });
  console.log(`${label} (${(bytes / 1e6).toFixed(1)} MB):`, r.status, r.status === 413 ? 'refused' : 'accepted');
}
await call('DELETE', `/${db}`);
console.log('scratch database deleted');
