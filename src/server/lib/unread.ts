import { find, viewKeys, ensureDesignDoc } from './couch.js';
import type { Blip, BlipRead } from '../schemas/wave.js';

export type UnreadTreeNode = { id: string; children?: UnreadTreeNode[] };

export type WaveUnreadCounts = { total: number; unread: number; read: number };

// Simple in-memory cache for unread counts (TTL: 30 seconds)
const unreadCache = new Map<string, { data: Record<string, WaveUnreadCounts>; expires: number }>();
const CACHE_TTL_MS = 30000;
const MAX_CACHE_ENTRIES = 200;
const DEBUG_UNREAD = process.env['RIZZOMA_DEBUG_UNREAD'] === '1';

function logUnread(...args: any[]): void {
  if (DEBUG_UNREAD) {
    // eslint-disable-next-line no-console
    console.log('[unread]', ...args);
  }
}

function getCacheKey(userId: string, waveIds: string[]): string {
  return `${userId}:${waveIds.slice().sort().join(',')}`;
}

function cleanExpiredCache(): void {
  const now = Date.now();
  for (const [key, entry] of unreadCache.entries()) {
    if (entry.expires < now) unreadCache.delete(key);
  }
}

function pruneCache(): void {
  if (unreadCache.size <= MAX_CACHE_ENTRIES) return;
  const overflow = unreadCache.size - MAX_CACHE_ENTRIES;
  let removed = 0;
  for (const key of unreadCache.keys()) {
    unreadCache.delete(key);
    removed += 1;
    if (removed >= overflow) break;
  }
  logUnread('pruned cache entries', removed);
}

// Two small views keep the unread count from reading every blip document of the listed topics
// (3.5 s for 14,294 blips on 30 Nov 2026, measured). They emit only an id and a time stamp.
export const UNREAD_DESIGN = '_design/unread_v1';
export const UNREAD_VIEWS = {
  blip_stamp: {
    map: "function (doc) { if (doc.type === 'blip' && doc.waveId) { var t = doc.updatedAt != null ? doc.updatedAt : (doc.createdAt != null ? doc.createdAt : null); emit(doc.waveId, t); } }",
  },
  read_stamp: {
    map: "function (doc) { if (doc.type === 'read' && doc.userId && doc.waveId) { emit([doc.userId, doc.waveId], [doc.blipId || null, doc.readAt != null ? doc.readAt : null]); } }",
  },
};
let unreadViewsReady = false;
let unreadViewsWarming: Promise<void> | null = null;

/** Creates the views and builds them in the background; until then the Mango path below is used. */
export function warmUnreadViews(timeoutMs = 30 * 60_000): Promise<void> {
  if (unreadViewsWarming) return unreadViewsWarming;
  unreadViewsWarming = (async () => {
    try {
      await ensureDesignDoc(UNREAD_DESIGN, UNREAD_VIEWS);
      await viewKeys('unread_v1', 'blip_stamp', ['__warm__'], undefined, timeoutMs);
      await viewKeys('unread_v1', 'read_stamp', [['__warm__', '__warm__']], undefined, timeoutMs);
      unreadViewsReady = true;
      logUnread('unread views ready');
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[unread] views not ready, using the slower path:', (e as Error)?.message);
      unreadViewsWarming = null;
    }
  })();
  return unreadViewsWarming;
}

export function unreadViewsAreReady(): boolean {
  return unreadViewsReady;
}

async function countsFromViews(userId: string, ids: string[], normalizeId: (id: string) => string[]) {
  const [blips, reads] = await Promise.all([
    viewKeys('unread_v1', 'blip_stamp', ids),
    viewKeys('unread_v1', 'read_stamp', ids.map((w) => [userId, w])),
  ]);
  const readMaps = new Map<string, Map<string, number>>();
  for (const row of reads.rows || []) {
    const waveId = String(row.key?.[1] || '');
    const [blipId, readAtRaw] = Array.isArray(row.value) ? row.value : [null, null];
    const readAt = readAtRaw == null ? Number.MAX_SAFE_INTEGER : Number(readAtRaw);
    let m = readMaps.get(waveId);
    if (!m) { m = new Map(); readMaps.set(waveId, m); }
    normalizeId(String(blipId || '')).forEach((key) => m!.set(key, readAt));
    normalizeId(String(row.id || '')).forEach((key) => { if (!m!.has(key)) m!.set(key, readAt); });
  }
  const results: Record<string, WaveUnreadCounts> = {};
  ids.forEach((w) => { results[w] = { total: 0, unread: 0, read: 0 }; });
  const now = Date.now();
  for (const row of blips.rows || []) {
    const waveId = String(row.key || '');
    const r = results[waveId];
    if (!r) continue;
    const updatedAt = row.value == null ? now : Number(row.value);
    const m = readMaps.get(waveId);
    let readAt = 0;
    if (m) for (const key of normalizeId(String(row.id || ''))) { if (m.has(key)) { readAt = m.get(key)!; break; } }
    r.total += 1;
    if (updatedAt > readAt) r.unread += 1;
  }
  for (const w of ids) results[w]!.read = results[w]!.total - results[w]!.unread;
  return results;
}

/**
 * Compute unread/read totals for a batch of waves for a single user.
 * Limits to the first 200 unique ids to avoid expensive fan-out requests.
 * Results are cached for 30 seconds to reduce load.
 */
export async function computeWaveUnreadCounts(
  userId: string,
  waveIds: string[],
): Promise<Record<string, WaveUnreadCounts>> {
  const results: Record<string, WaveUnreadCounts> = {};
  if (!userId) return results;
  if (!Array.isArray(waveIds) || waveIds.length === 0) return results;
  const ids = Array.from(new Set(waveIds.filter(Boolean))).slice(0, 200);
  if (ids.length === 0) return results;

  // Check cache first
  cleanExpiredCache();
  pruneCache();
  const cacheKey = getCacheKey(userId, ids);
  const cached = unreadCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    logUnread('cache hit for', userId, ids.length, 'waves');
    return cached.data;
  }

  logUnread('cache miss, computing for', userId, ids.length, 'waves');
  const startTime = Date.now();
  const normalizeId = (id: string | undefined | null): string[] => {
    const value = String(id || '').trim();
    if (!value) return [];
    const keys = new Set<string>([value]);
    const colonIdx = value.lastIndexOf(':');
    if (colonIdx >= 0 && colonIdx < value.length - 1) keys.add(value.slice(colonIdx + 1));
    const dashIdx = value.lastIndexOf('-');
    if (dashIdx >= 0 && dashIdx < value.length - 1) keys.add(value.slice(dashIdx + 1));
    return Array.from(keys).filter(Boolean);
  };
  if (unreadViewsReady) {
    try {
      const viaViews = await countsFromViews(userId, ids, normalizeId);
      Object.assign(results, viaViews);
      unreadCache.set(cacheKey, { data: results, expires: Date.now() + CACHE_TTL_MS });
      pruneCache();
      logUnread('views computed in', Date.now() - startTime, 'ms for', ids.length, 'waves');
      return results;
    } catch (e) {
      logUnread('view path failed, falling back', (e as Error)?.message);
    }
  }
  // Fallback while the views build: per-wave Mango queries (reads every blip document).
  await Promise.all(ids.map(async (waveId) => {
    try {
      const [blipResp, readResp] = await Promise.all([
        find<Blip>(
          { type: 'blip', waveId },
          {
            limit: 10000,
            sort: [{ type: 'asc' }, { waveId: 'asc' }, { createdAt: 'asc' }],
            use_index: '_design/9c57a84f24b9fb27e5c004c778922f39dc0309cf',
          }
        ),
        find<BlipRead>(
          { type: 'read', userId, waveId },
          {
            limit: 10000,
            sort: [{ type: 'asc' }, { userId: 'asc' }, { waveId: 'asc' }],
            use_index: '_design/b2c2420f21a1c7a3fdd2165260a586f6e9c8cfc9',
          }
        ),
      ]);
      const blipDocs = (blipResp.docs || []).map((doc) => ({
        id: String((doc as any)._id || ''),
        updatedAt: Number((doc as any).updatedAt ?? (doc as any).createdAt ?? Date.now()),
      }));
      const readMap = new Map<string, number>();
      (readResp.docs || []).forEach((doc) => {
        const readAt = Number((doc as any).readAt ?? Number.MAX_SAFE_INTEGER);
        normalizeId(String((doc as any).blipId || '')).forEach((key) => readMap.set(key, readAt));
        normalizeId(String((doc as any)._id || '')).forEach((key) => {
          if (!readMap.has(key)) readMap.set(key, readAt);
        });
      });
      let unread = 0;
      const readAtForBlip = (docId: string) => {
        for (const key of normalizeId(docId)) {
          if (readMap.has(key)) return readMap.get(key)!;
        }
        return 0;
      };
      blipDocs.forEach((doc) => {
        const readAt = readAtForBlip(doc.id);
        if (doc.updatedAt > readAt) unread += 1;
      });
      results[waveId] = { total: blipDocs.length, unread, read: blipDocs.length - unread };
    } catch {
      if (!results[waveId]) results[waveId] = { total: 0, unread: 0, read: 0 };
    }
  }));

  // Cache the results
  const elapsed = Date.now() - startTime;
  logUnread('computed in', elapsed, 'ms for', ids.length, 'waves');
  unreadCache.set(cacheKey, { data: results, expires: Date.now() + CACHE_TTL_MS });
  pruneCache();

  return results;
}

/**
 * Invalidate cached unread counts for a specific user (e.g., after marking blips as read).
 */
export function invalidateUnreadCache(userId: string): void {
  const prefix = `${userId}:`;
  for (const key of unreadCache.keys()) {
    if (key.startsWith(prefix)) {
      unreadCache.delete(key);
    }
  }
  logUnread('invalidated cache for', userId);
}

/**
 * Invalidate every cached entry that touches a given wave. Called on
 * blip create/update/delete so any user polling the sidebar for that
 * wave's unread count gets a fresh compute. The cache key format is
 * `${userId}:${sortedWaveIds.join(',')}` — we can't match by exact
 * waveId substring alone because comma-separation could produce false
 * positives (e.g. `ff1,ff2,ff3` would match waveId `ff2,ff3`). Parse
 * the list properly.
 */
export function invalidateUnreadCacheForWave(waveId: string): void {
  if (!waveId) return;
  let removed = 0;
  for (const key of unreadCache.keys()) {
    const colonIdx = key.indexOf(':');
    if (colonIdx < 0) continue;
    const waveList = key.slice(colonIdx + 1).split(',');
    if (waveList.includes(waveId)) {
      unreadCache.delete(key);
      removed++;
    }
  }
  if (removed > 0) logUnread('invalidated', removed, 'cache entries for wave', waveId);
}

/**
 * Parent links for every unread blip and each of its ancestors (child id -> parent id; the topic root has none).
 * Follow-the-green needs them for two reasons: a folded blip is green while anything beneath it is unread, and Next
 * must open the chain of folded blips above the target before it can show it.
 */
export function unreadParentLinks(roots: UnreadTreeNode[], unreadIds: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (n: UnreadTreeNode, chain: string[]) => {
    const id = n && n.id ? String(n.id) : '';
    const next = id ? [...chain, id] : chain;
    if (id && unreadIds.has(id)) {
      for (let i = 1; i < next.length; i += 1) out[next[i]!] = next[i - 1]!;
    }
    (n.children || []).forEach((c) => visit(c, next));
  };
  (roots || []).forEach((r) => visit(r, []));
  return out;
}

