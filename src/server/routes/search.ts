import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import { identityFromRequest } from '../lib/access.js';
import { noStore } from '../middleware/noStore.js';
import { parseQuery } from '../search/queryParser.js';
import { runSearch } from '../search/searchService.js';

/**
 * GET /api/search?q=...&limit=20&offset=0[&mode=words|meaning|both]  (mode=keyword = words)
 *   Blip-level search over every topic the signed-in person may read (anonymous visitors: public topics).
 * GET /api/search/health
 *   The indexer and watchdog state, so a stale or invalid index is reported instead of hidden.
 */
const router = Router();
const STATE_DIR = process.env['SEARCH_STATE_DIR'] || '/var/lib/rizzoma-search';
const MAX_QUERY_CHARS = 512;

router.get('/', noStore, async (req, res): Promise<void> => {
  const q = String((req.query as any).q ?? '').trim();
  if (q.length > MAX_QUERY_CHARS) {
    res.status(400).json({ error: 'query_too_long', maxChars: MAX_QUERY_CHARS });
    return;
  }
  const limit = Math.min(Math.max(parseInt(String((req.query as any).limit ?? '20'), 10) || 20, 1), 50);
  const offset = Math.max(parseInt(String((req.query as any).offset ?? '0'), 10) || 0, 0);
  // mode: words | meaning | both (default); 'keyword' is the older name of words
  const rawMode = String((req.query as any).mode ?? '');
  const mode = rawMode === 'keyword' || rawMode === 'words' ? 'words' : rawMode === 'meaning' ? 'meaning' : 'both';
  // a newer query from the same browser replaces this one: stop the model work instead of queueing behind it
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  if (!q) {
    res.json({ query: '', results: [], total: 0, wordMatches: 0, wordMatchTopics: 0, hasMore: false, warnings: [] });
    return;
  }
  try {
    const result = await runSearch({ q, identity: identityFromRequest(req), limit, offset, mode, signal: ctrl.signal, parsed: parseQuery(q) });
    res.json(result);
  } catch (e: any) {
    const msg = String(e?.message || '');
    if (ctrl.signal.aborted) return; // the browser is gone; nothing to answer
    const unavailable = msg.startsWith('search_engine_') || /ECONNREFUSED|fetch failed/i.test(msg) || e?.cause?.code === 'ECONNREFUSED';
    res.status(unavailable ? 503 : 500).json({ error: unavailable ? 'search_unavailable' : 'search_error' });
  }
});

async function readJson(name: string): Promise<any> {
  try {
    return JSON.parse(await readFile(`${STATE_DIR}/${name}`, 'utf8'));
  } catch {
    return null;
  }
}

router.get('/health', noStore, async (_req, res): Promise<void> => {
  const [state, watchdog] = await Promise.all([readJson('state.json'), readJson('watchdog.json')]);
  const now = Date.now() / 1000;
  const heartbeatAge = state?.updated_at ? Math.round(now - Number(state.updated_at)) : null;
  const ok = Boolean(state) && heartbeatAge !== null && heartbeatAge < 180 && state?.validation?.ok === true
    && (!watchdog || watchdog.status === 'ok');
  res.status(ok ? 200 : 503).json({
    ok,
    indexer: state ? {
      status: state.status,
      heartbeatAgeSeconds: heartbeatAge,
      recordsProcessed: state.records_processed,
      pendingChanges: state.pending_changes,
      embedPending: state.embed_pending,
      consecutiveErrors: state.consecutive_errors,
      validation: state.validation ? {
        ok: state.validation.ok,
        couchLive: state.validation.couch_live,
        indexed: state.validation.index_docs_after,
        ageSeconds: Math.round(now - Number(state.validation.at || 0)),
      } : null,
    } : null,
    watchdog: watchdog ? { status: watchdog.status, problems: watchdog.problems, action: watchdog.action, warning: watchdog.warning } : null,
  });
});

export default router;
