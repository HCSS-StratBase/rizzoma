import { config } from '../config.js';

function buildAuth(urlString: string): { base: string; header?: string } {
  const u = new URL(urlString);
  if (u.username || u.password) {
    const token = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
    u.username = '';
    u.password = '';
    return { base: u.toString().replace(/\/$/, ''), header: `Basic ${token}` };
  }
  return { base: urlString.replace(/\/$/, ''), header: undefined };
}

function requestTimeoutMs(override?: number): number {
  if (override !== undefined) return override;
  const configured = Number(process.env['COUCHDB_REQUEST_TIMEOUT_MS'] || 30_000);
  return Number.isFinite(configured) && configured > 0 ? configured : 30_000;
}

async function httpJson<T>(
  method: string,
  url: string,
  body?: unknown,
  authHeader?: string,
  timeoutMs?: number,
): Promise<T> {
  const res = await fetch(url, {
    method,
    signal: AbortSignal.timeout(requestTimeoutMs(timeoutMs)),
    headers: {
      'content-type': 'application/json',
      ...(authHeader ? { Authorization: authHeader } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  if (!res.ok) {
    const msg = json?.reason || json?.error || text || res.statusText;
    throw new Error(`${res.status} ${msg}`);
  }
  return json as T;
}

export async function couchDbInfo() {
  const { base, header } = buildAuth(config.couchDbUrl);
  return httpJson<any>('GET', base, undefined, header);
}

export async function couchDatabaseInfo(timeoutMs?: number) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}`;
  return httpJson<{ db_name?: string }>('GET', url, undefined, header, timeoutMs);
}

export async function view<T = any>(design: string, viewName: string, params?: Record<string, string | number | boolean>) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const qp = params
    ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)] as [string, string])).toString()
    : '';
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_design/${encodeURIComponent(design)}/_view/${encodeURIComponent(viewName)}${qp}`;
  return httpJson<{ rows: Array<{ id: string; key: any; value: any; doc?: T }> }>('GET', url, undefined, header);
}

/** Queries a view for many keys in one request (POST with `keys`), e.g. one row set for 20 topics. */
export async function viewKeys(
  design: string,
  viewName: string,
  keys: unknown[],
  params?: Record<string, string | number | boolean>,
  timeoutMs?: number,
) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const qp = params
    ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)] as [string, string])).toString()
    : '';
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_design/${encodeURIComponent(design)}/_view/${encodeURIComponent(viewName)}${qp}`;
  return httpJson<{ rows: Array<{ id: string; key: any; value: any }> }>('POST', url, { keys }, header, timeoutMs);
}

/** Creates or updates a design document when its views differ from the wanted ones. */
export async function ensureDesignDoc(id: string, views: Record<string, { map: string; reduce?: string }>) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/${id}`;
  let current: any = null;
  try { current = await httpJson<any>('GET', url, undefined, header); } catch { current = null; }
  if (current && JSON.stringify(current.views) === JSON.stringify(views)) return false;
  const doc: any = { _id: id, language: 'javascript', views };
  if (current?._rev) doc._rev = current._rev;
  await httpJson<any>('PUT', url, doc, header);
  return true;
}

export async function insertDoc<T extends Record<string, any>>(doc: T, timeoutMs?: number) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}`;
  return httpJson<{ ok: boolean; id: string; rev: string }>('POST', url, doc, header, timeoutMs);
}

export async function find<T = any>(
  selector: Record<string, any>,
  options?: { limit?: number; skip?: number; sort?: Array<Record<string, 'asc' | 'desc'>>; bookmark?: string; use_index?: string | [string, string]; fields?: string[] },
  timeoutMs?: number,
) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_find`;
  const body: any = { selector };
  if (options?.limit) body.limit = options.limit;
  if (typeof options?.skip === 'number') body.skip = options.skip;
  if (options?.sort) body.sort = options.sort;
  if (options?.bookmark) body.bookmark = options.bookmark;
  if (options?.use_index) body.use_index = options.use_index;
  if (options?.fields?.length) body.fields = options.fields;
  return httpJson<{ docs: T[]; bookmark?: string }>('POST', url, body, header, timeoutMs);
}

export async function createIndex(fields: string[], name?: string) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_index`;
  const body: any = { index: { fields } };
  if (name) body.name = name;
  return httpJson<any>('POST', url, body, header);
}

// All CouchDB indexes needed by the application — created once at startup
const ALL_INDEXES: Array<{ fields: string[]; name: string }> = [
  { fields: ['type', 'updatedAt'], name: 'idx_topic_updatedAt' },
  { fields: ['type', 'authorId', 'updatedAt'], name: 'idx_topic_author_updatedAt' },
  { fields: ['type', 'createdAt'], name: 'idx_wave_createdAt' },
  { fields: ['type', 'waveId', 'createdAt'], name: 'idx_blip_wave_createdAt' },
  { fields: ['type', 'userId', 'waveId'], name: 'idx_read_user_wave' },
  { fields: ['type', 'topicId', 'createdAt'], name: 'idx_comment_topic_createdAt' },
  { fields: ['type', 'waveId', 'blipId', 'updatedAt'], name: 'idx_yjs_snapshot' },
  { fields: ['type', 'waveId', 'seq'], name: 'idx_yjs_update_seq' },
  { fields: ['type', 'fromBlipId'], name: 'idx_links_from' },
  { fields: ['type', 'toBlipId'], name: 'idx_links_to' },
  { fields: ['type', 'updatedAt'], name: 'idx_yjs_snapshot_search' },
  { fields: ['type', 'userId', 'topicId'], name: 'idx_topic_follow_user_topic' },
  { fields: ['type', 'waveId', 'createdAt'], name: 'idx_blip_history_wave_createdAt' },
  // Task #192 (2026-05-11): /api/waves/:id/participants did a full table
  // scan because no index covered {type, waveId} on participant docs.
  // Profile showed 271ms for this single query — the dominant chunk of
  // Bug A's 322ms Ctrl+Enter latency. Adding the index drops it to <30ms.
  { fields: ['type', 'waveId'], name: 'idx_participant_by_wave' },
  { fields: ['type', 'blipId'], name: 'idx_inline_comment_blip' },
  { fields: ['type', 'mentionedUserId', 'createdAt'], name: 'idx_mention_user_createdAt' },
  { fields: ['type', 'mentionedUserId', 'isRead'], name: 'idx_mention_user_isRead' },
  { fields: ['type', 'mentionedUserId', 'isRead', 'createdAt'], name: 'idx_mention_user_isRead_createdAt' },
  { fields: ['type', 'blipId'], name: 'idx_mention_blip' },
  { fields: ['type', 'blipId', 'senderId'], name: 'idx_blip_send_blip_sender' },
  { fields: ['type', 'assigneeId', 'createdAt'], name: 'idx_task_assignee_createdAt' },
  { fields: ['type', 'assigneeId', 'isCompleted'], name: 'idx_task_assignee_isCompleted' },
  { fields: ['type', 'assigneeId', 'isCompleted', 'createdAt'], name: 'idx_task_assignee_isCompleted_createdAt' },
  { fields: ['type', 'blipId', 'createdAt'], name: 'idx_task_blip_createdAt' },
  { fields: ['type', 'waveId', 'blipId', 'createdAt'], name: 'idx_task_wave_blip_createdAt' },
  { fields: ['type', 'waveId', 'userId'], name: 'idx_participant_wave_user' },
  { fields: ['type', 'waveId', 'email'], name: 'idx_participant_wave_email' },
  { fields: ['type', 'userId', 'waveId'], name: 'idx_participant_user_wave' },
  { fields: ['type', 'email', 'waveId'], name: 'idx_participant_email_wave' },
  { fields: ['type', 'shareLevel', 'updatedAt'], name: 'idx_topic_share_updatedAt' },
  { fields: ['type', 'passwordReset.tokenHash'], name: 'idx_user_password_reset_token' },
  // user lookups by e-mail (sign-in, invitations, imports) scanned the whole database without it: after the
  // 30 Nov 2026 import of 100 topics (about 600k documents) such lookups timed out under load
  { fields: ['type', 'email'], name: 'idx_user_email' },
];

/**
 * Ensure all CouchDB indexes exist. Call once at server startup.
 * Idempotent — CouchDB ignores duplicate index creation requests.
 */
export async function ensureAllIndexes(): Promise<void> {
  const results = await Promise.allSettled(
    ALL_INDEXES.map(({ fields, name }) => createIndex(fields, name))
  );
  const ok = results.filter(r => r.status === 'fulfilled').length;
  const fail = results.filter(r => r.status === 'rejected').length;
  // eslint-disable-next-line no-console
  console.log(`[couch] indexes: ${ok} ensured, ${fail} failed`);
}

export async function getDoc<T = any>(id: string) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/${encodeURIComponent(id)}`;
  return httpJson<T>('GET', url, undefined, header);
}

/**
 * Batch-fetch multiple docs by ID in a single `_all_docs?include_docs=true`
 * request. Missing IDs are silently omitted from the result. Useful for
 * hydrating join-like lookups (e.g. topic titles for a list of mentions)
 * without firing N serial GETs.
 */
export async function getDocsById<T = any>(ids: string[]): Promise<Record<string, T>> {
  if (!ids.length) return {};
  const unique = [...new Set(ids)];
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_all_docs?include_docs=true`;
  const body = { keys: unique };
  const resp = await httpJson<{ rows: Array<{ id: string; doc: T | null; error?: string }> }>(
    'POST', url, body, header,
  );
  const out: Record<string, T> = {};
  for (const row of resp.rows || []) {
    if (row.doc && !row.error) out[row.id] = row.doc;
  }
  return out;
}

export async function findOne<T = any>(selector: Record<string, any>, timeoutMs?: number) {
  const r = await find<T>(selector, { limit: 1 }, timeoutMs);
  return r.docs[0] || null;
}

export async function updateDoc<T extends { _id?: string; _rev?: string }>(doc: T, timeoutMs?: number) {
  if (!doc._id) throw new Error('missing _id');
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/${encodeURIComponent(doc._id)}`;
  return httpJson<{ ok: boolean; id: string; rev: string }>('PUT', url, doc, header, timeoutMs);
}

/** Writes many documents in one request (CouchDB _bulk_docs). Per-document errors come back in the result. */
export async function bulkDocs(docs: any[], timeoutMs?: number) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const url = `${base}/${encodeURIComponent(config.couchDbName)}/_bulk_docs`;
  return httpJson<Array<{ ok?: boolean; id: string; rev?: string; error?: string; reason?: string }>>('POST', url, { docs }, header, timeoutMs);
}

export async function deleteDoc(id: string, rev: string) {
  const { base, header } = buildAuth(config.couchDbUrl);
  const u = new URL(`${base}/${encodeURIComponent(config.couchDbName)}/${encodeURIComponent(id)}`);
  u.searchParams.set('rev', rev);
  return httpJson<{ ok: boolean; id: string; rev: string }>('DELETE', u.toString(), undefined, header);
}
