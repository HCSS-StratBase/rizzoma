/**
 * Search over blips (29 Nov 2026): keyword engine with a query language, meaning-based search and the two fused.
 *
 * The index (OpenSearch, alias rizzoma_blips) is filled by the indexer in services/search, which masks secrets
 * before anything reaches the index. Access is decided here, on every request, by the app's own rules:
 *   1. the query is limited to the topics the person may read (listReadableTopicIds, same rule as the topic list);
 *   2. every result is checked again with resolveWaveAccess before it is returned.
 * Plain words run hybrid (keyword + meaning, reciprocal rank fusion, the top candidates re-ranked by a
 * cross-encoder); queries with operators run the keyword engine only. Counts are never silently capped.
 */
import { find, getDoc } from '../lib/couch.js';
import { listReadableTopicIds, resolveWaveAccess, type AccessIdentity } from '../lib/access.js';
import { maskSecrets } from '../../shared/secretMasking.js';
import {
  filterClauses,
  parseQuery,
  plainKeywordQuery,
  toOpenSearch,
  type ParsedQuery,
} from './queryParser.js';

const OS_URL = (process.env['SEARCH_OS_URL'] || 'http://127.0.0.1:9201').replace(/\/$/, '');
const ML_URL = (process.env['SEARCH_ML_URL'] || 'http://127.0.0.1:8791').replace(/\/$/, '');
const ALIAS = process.env['SEARCH_ALIAS'] || 'rizzoma_blips';
const HYBRID_POOL = 100; // candidates taken from each engine before fusion
const RERANK_TOP = 12; // fused candidates re-scored by the cross-encoder (12 pairs ≈ 0.45 s on the VPS CPU)
const RRF_K = 60;
const UNREAD_SCAN = 1000; // hits read when is:unread has to be applied after the search engine
const ML_TIMEOUT_MS = Number(process.env['SEARCH_ML_TIMEOUT_MS'] || 2500);
/**
 * kNN candidates per passage search. Measured on production 30 Nov 2026 (4 queries x 3, SDS's 230 readable topics):
 * k=300 p50 318 ms (max 2.4 s), k=100 p50 163 ms (max 365 ms); top-20 overlap with k=300: 16-20 of 20.
 */
const KNN_K = Number(process.env['SEARCH_KNN_K'] || 100);
/** Meaning mode: the best word matches join the meaning candidates before re-ranking. */
const MEANING_WORD_SEEDS = 4;
/**
 * A blip found ONLY by meaning (it does not contain the words) is shown only when the cross-encoder agrees it is
 * relevant. Measured on production 29 Nov 2026: vector scores of nonsense queries (0.70-0.78) overlap those of
 * sensible ones (0.69-0.87), so the vector score cannot be the floor; the re-ranker separates them (relevant
 * best-match logits 6.1-8.8, nonsense -6.4 to 0.8). Logit 0 = probability 0.5.
 */
const MEANING_MIN_RERANK = Number(process.env['SEARCH_MEANING_MIN_RERANK'] ?? 0);
/**
 * The multilingual re-ranker is weak across languages: "draft law on mobilisation" against the Ukrainian
 * "Законопроєкт про мобілізацію ..." scores logit -1.78 although the vector cosine is 0.525 (production, 29 Nov 2026),
 * while gibberish queries score -4 to -8.5. So a meaning-only blip is also kept when the re-ranker is only mildly
 * negative AND the vector agrees strongly.
 */
const MEANING_SOFT_RERANK = Number(process.env['SEARCH_MEANING_SOFT_RERANK'] ?? -2.5);
const MEANING_SOFT_COSINE = Number(process.env['SEARCH_MEANING_SOFT_COSINE'] ?? 0.5);

export type SearchResult = {
  waveId: string;
  blipId: string;
  kind: 'blip' | 'topic_root';
  topicTitle: string;
  snippetHtml: string;
  path: string;
  authorName: string;
  authorId: string;
  authorAvatar?: string;
  updatedAt: number;
  matchedBy: 'words' | 'meaning' | 'words+meaning';
};

export type SearchResponse = {
  query: string;
  mode: 'keyword' | 'hybrid' | 'keyword (meaning search unavailable)' | 'meaning' | 'meaning (unavailable)';
  results: SearchResult[];
  /** blips that match the words (exact count from the engine) */
  wordMatches: number;
  /** topics those blips are in */
  wordMatchTopics: number;
  /** results in this list found only by meaning */
  meaningOnly: number;
  /** total results available for paging in this mode */
  total: number;
  /** true when `total` is a lower bound (is:unread over more than UNREAD_SCAN hits) */
  totalIsLowerBound: boolean;
  offset: number;
  hasMore: boolean;
  /** hybrid only: how many of the word matches took part in the fused list (the rest: keyword mode) */
  wordMatchesInList: number;
  warnings: string[];
  timings: Record<string, number>;
};

type Hit = { _id: string; _score: number; _source: any; highlight?: Record<string, string[]> };

export type SearchMode = 'words' | 'meaning' | 'both';

async function os(path: string, body: unknown, signal?: AbortSignal): Promise<any> {
  const r = await fetch(`${OS_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw new Error(`search_engine_${r.status}`);
  return r.json();
}

async function ml(path: string, body: unknown, outer?: AbortSignal): Promise<any> {
  if (outer?.aborted) throw new Error('aborted');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ML_TIMEOUT_MS);
  const onOuter = () => ctrl.abort();
  outer?.addEventListener('abort', onOuter, { once: true });
  try {
    const r = await fetch(`${ML_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`ml_${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

/**
 * Query embeddings, cached: the same words are embedded again on paging, on switching mode and on the
 * keyword-then-meaning sequence of one search. The vector depends only on the text, never on the person.
 */
const EMBED_CACHE_MAX = 500;
const embedCache = new Map<string, number[]>();
async function embedQuery(text: string, signal?: AbortSignal): Promise<{ vec: number[]; cached: boolean }> {
  const hit = embedCache.get(text);
  if (hit) {
    embedCache.delete(text);
    embedCache.set(text, hit);
    return { vec: hit, cached: true };
  }
  const e = await ml('/embed', { texts: [text] }, signal);
  const vec = e.vectors[0] as number[];
  embedCache.set(text, vec);
  if (embedCache.size > EMBED_CACHE_MAX) embedCache.delete(embedCache.keys().next().value as string);
  return { vec, cached: false };
}

/** For tests: forget cached query embeddings. */
export function clearEmbeddingCache(): void {
  embedCache.clear();
}

const SOURCE_FIELDS = ['doc_kind', 'topic_id', 'blip_id', 'topic_title', 'text', 'path', 'author', 'author_id', 'updated_at'];
const HIGHLIGHT = {
  pre_tags: ['<mark>'],
  post_tags: ['</mark>'],
  encoder: 'html',
  fields: {
    text: { fragment_size: 180, number_of_fragments: 1 },
    'text.en': { fragment_size: 180, number_of_fragments: 1 },
    'text.ru': { fragment_size: 180, number_of_fragments: 1 },
    'text.uk': { fragment_size: 180, number_of_fragments: 1 },
  },
  require_field_match: false,
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Only <mark> survives; everything else in the snippet is text. Secrets are masked again (defence in depth). */
export function safeSnippet(hit: Hit): string {
  const hl = hit.highlight || {};
  const frag = hl['text']?.[0] || hl['text.en']?.[0] || hl['text.ru']?.[0] || hl['text.uk']?.[0];
  if (frag) {
    const masked = maskSecrets(frag);
    // the engine already HTML-escaped the text (encoder: html); keep only its <mark> tags
    return masked.replace(/<(?!\/?mark>)[^>]*>/g, '');
  }
  const text = String(hit._source?.text || '').replace(/\s+/g, ' ').trim();
  const shown = text.length > 220 ? `${text.slice(0, 220)}…` : text;
  return escapeHtml(maskSecrets(shown));
}

/**
 * Topic ids the person may read, cached per person for ACCESS_CACHE_MS. A topic shared with them in that window
 * can be missing from results for up to that long; a topic taken away from them never shows, because every result
 * is checked again with resolveWaveAccess before it is returned.
 */
const ACCESS_CACHE_MS = 30_000;
const accessCache = new Map<string, { ids: string[]; at: number }>();
async function accessibleTopicIds(identity: AccessIdentity): Promise<string[]> {
  const key = identity.id ? `u:${identity.id}` : identity.email ? `e:${identity.email}` : 'anonymous';
  const hit = accessCache.get(key);
  if (hit && Date.now() - hit.at < ACCESS_CACHE_MS) return hit.ids;
  const ids = await listReadableTopicIds(identity);
  if (accessCache.size > 5000) accessCache.clear();
  accessCache.set(key, { ids, at: Date.now() });
  return ids;
}

/** For tests: forget cached access lists. */
export function clearSearchAccessCache(): void {
  accessCache.clear();
}

/** Blip ids (search document ids) the person has not read, among the given candidates. */
async function unreadIds(userId: string | undefined, hits: Hit[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!userId) return out;
  const byWave = new Map<string, Hit[]>();
  for (const h of hits) {
    const w = String(h._source?.topic_id || '');
    if (!byWave.has(w)) byWave.set(w, []);
    byWave.get(w)!.push(h);
  }
  await Promise.all([...byWave.entries()].map(async ([waveId, list]) => {
    const reads = await find<any>({ type: 'read', userId, waveId }, { limit: 10000 }).catch(() => ({ docs: [] as any[] }));
    const readAt = new Map<string, number>();
    for (const d of reads.docs || []) {
      const at = Number(d.readAt ?? Number.MAX_SAFE_INTEGER);
      for (const key of [String(d.blipId || ''), String(d._id || '')]) {
        if (!key) continue;
        readAt.set(key, at);
        const colon = key.lastIndexOf(':');
        if (colon >= 0) readAt.set(key.slice(colon + 1), at);
      }
    }
    for (const h of list) {
      const id = String(h._id);
      const seg = id.includes(':') ? id.slice(id.lastIndexOf(':') + 1) : id;
      const at = readAt.get(id) ?? readAt.get(seg) ?? 0;
      if (Number(h._source?.updated_at || 0) > at) out.add(id);
    }
  }));
  return out;
}

const avatarCache = new Map<string, { avatar?: string; at: number }>();
async function avatarOf(authorId: string): Promise<string | undefined> {
  if (!authorId) return undefined;
  const c = avatarCache.get(authorId);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.avatar;
  const u = await getDoc<any>(authorId).catch(() => null);
  const avatar = u && u.type === 'user' ? (u.avatar as string | undefined) : undefined;
  avatarCache.set(authorId, { avatar, at: Date.now() });
  return avatar;
}

function toResult(hit: Hit, matchedBy: SearchResult['matchedBy']): SearchResult {
  const s = hit._source || {};
  return {
    waveId: String(s.topic_id || ''),
    blipId: String(s.blip_id || hit._id),
    kind: s.doc_kind === 'topic_root' ? 'topic_root' : 'blip',
    topicTitle: maskSecrets(String(s.topic_title || '')),
    snippetHtml: safeSnippet(hit),
    path: maskSecrets(String(s.path || '')),
    authorName: String(s.author || ''),
    authorId: String(s.author_id || ''),
    updatedAt: Number(s.updated_at || 0),
    matchedBy,
  };
}

export async function runSearch(args: {
  q: string;
  identity: AccessIdentity;
  limit: number;
  offset: number;
  parsed?: ParsedQuery;
  /** run the keyword engine even for plain words (the "all word matches" view); same as mode 'words' */
  keywordOnly?: boolean;
  /** words: keyword engine only; meaning: meaning-based only; both: fused (default) */
  mode?: SearchMode;
  /** aborted when the browser gives up on the request (a newer query replaced it) */
  signal?: AbortSignal;
}): Promise<SearchResponse> {
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  const parsed = args.parsed ?? parseQuery(args.q);
  const base: SearchResponse = {
    query: args.q, mode: 'keyword', results: [], wordMatches: 0, wordMatchTopics: 0, meaningOnly: 0, total: 0,
    totalIsLowerBound: false, offset: args.offset, hasMore: false, wordMatchesInList: 0, warnings: parsed.warnings, timings,
  };
  const f = parsed.filters;
  const anyFilter = f.author.length || f.inTopic.length || f.tags.length || f.before !== undefined
    || f.after !== undefined || f.has.length || f.unread || f.mentionsMe;
  if (!parsed.root && !anyFilter) return base;

  const requested: SearchMode = args.keywordOnly ? 'words' : (args.mode ?? 'both');
  // operators always search the words exactly as written
  const semanticPossible = !parsed.hasOperators && Boolean(parsed.plainText);
  const meaningOnly = requested === 'meaning' && semanticPossible;
  const hybrid = requested === 'both' && semanticPossible;
  const signal = args.signal;
  // the query embedding does not depend on access: compute both at once
  const te = Date.now();
  const embedding: Promise<number[] | null> = hybrid || meaningOnly
    ? embedQuery(parsed.plainText, signal)
      .then((e) => { timings['embed_ms'] = Date.now() - te; if (e.cached) timings['embed_cached'] = 1; return e.vec; })
      .catch(() => null)
    : Promise.resolve(null);
  const topicIds = await accessibleTopicIds(args.identity);
  timings['access_ms'] = Date.now() - t0;
  if (topicIds.length === 0) return base;
  const filter = [{ terms: { topic_id: topicIds } }, ...filterClauses(f, args.identity.id)];

  const keywordQuery = parsed.root ? (hybrid || meaningOnly ? plainKeywordQuery(parsed.plainText) : toOpenSearch(parsed.root)) : { match_all: {} };
  const needsScan = f.unread; // applied after the engine
  const kwSize = hybrid || needsScan ? Math.max(HYBRID_POOL, needsScan ? UNREAD_SCAN : 0) : args.limit + 1;
  const kwFrom = hybrid || needsScan ? 0 : args.offset;

  const tk = Date.now();
  // meaning-only asks the keyword engine for the counts and its few best word matches: a blip that contains the
  // words is about the same thing too (manual test 30 Nov 2026: "zero sense" in Meaning found 0 while 2 blips
  // contain the phrase)
  const keywordSearch = os(`/${ALIAS}/_search`, meaningOnly ? {
    size: MEANING_WORD_SEEDS,
    track_total_hits: true,
    _source: SOURCE_FIELDS,
    query: { bool: { must: [keywordQuery], filter } },
    highlight: HIGHLIGHT,
    aggs: { topics: { cardinality: { field: 'topic_id', precision_threshold: 40000 } } },
  } : {
    from: kwFrom,
    size: kwSize,
    track_total_hits: true,
    _source: SOURCE_FIELDS,
    query: { bool: { must: [keywordQuery], filter } },
    highlight: HIGHLIGHT,
    aggs: { topics: { cardinality: { field: 'topic_id', precision_threshold: 40000 } } },
  }, signal).then((r) => { timings['keyword_ms'] = Date.now() - tk; return r; });
  const vectorSearch: Promise<Hit[] | null> = embedding.then(async (vec) => {
    if (!vec) return null;
    const tn = Date.now();
    const sem = await os(`/${ALIAS}/_search`, {
      size: HYBRID_POOL,
      _source: SOURCE_FIELDS,
      query: {
        bool: {
          must: [{
            nested: {
              path: 'passages',
              score_mode: 'max',
              query: { knn: { 'passages.vec': { vector: vec, k: KNN_K } } },
            },
          }],
          // blips without any text (only a picture, or empty) carry just their title and path in the vector
          filter: [...filter, { range: { text_chars: { gt: 0 } } }],
        },
      },
      highlight: { ...HIGHLIGHT, highlight_query: plainKeywordQuery(parsed.plainText) },
    }, signal);
    timings['vector_ms'] = Date.now() - tn;
    return (sem?.hits?.hits || []) as Hit[];
  }).catch(() => null);
  const [kw, semResult] = await Promise.all([keywordSearch, vectorSearch]);
  base.wordMatches = Number(kw?.hits?.total?.value || 0);
  base.wordMatchTopics = Number(kw?.aggregations?.topics?.value || 0);
  const kwHits: Hit[] = kw?.hits?.hits || [];
  base.wordMatchesInList = hybrid ? kwHits.length : meaningOnly ? 0 : base.wordMatches; // meaning: set below

  let ordered: Array<{ hit: Hit; by: SearchResult['matchedBy'] }>;
  if (meaningOnly) {
    base.mode = 'meaning';
    const semHits: Hit[] = semResult ?? [];
    if (semResult === null) {
      base.mode = 'meaning (unavailable)';
      base.warnings = [...base.warnings, 'Meaning-based search is not available right now.'];
      ordered = [];
    } else {
      const inKwIds = new Set(kwHits.map((h) => h._id));
      const hitById = new Map(semHits.map((h) => [h._id, h] as const));
      for (const h of kwHits) if (!hitById.has(h._id)) hitById.set(h._id, h);
      // candidates: the closest by meaning, plus the few best word matches
      const pool = [...new Set([...semHits.slice(0, RERANK_TOP).map((h) => h._id), ...kwHits.map((h) => h._id)])];
      let kept: string[] = pool;
      const semScore = new Map(semHits.map((h) => [h._id, Number(h._score)] as const));
      try {
        const top = kept;
        const tr = Date.now();
        const docs = top.map((id) => {
          const src = hitById.get(id)!._source || {};
          return `${src.topic_title || ''}\n${src.path || ''}\n${src.text || ''}`;
        });
        const rr = await ml('/rerank', { query: parsed.plainText, docs }, signal);
        timings['rerank_ms'] = Date.now() - tr;
        const cosine = (id: string) => (semScore.has(id) ? 2 * semScore.get(id)! - 1 : -1);
        const scored = top.map((id, i) => ({ id, s: Number(rr.scores?.[i] ?? -Infinity) }))
          .filter((x) => inKwIds.has(x.id) || x.s >= MEANING_MIN_RERANK || (x.s >= MEANING_SOFT_RERANK && cosine(x.id) >= MEANING_SOFT_COSINE))
          .sort((a, b) => b.s - a.s);
        kept = scored.map((x) => x.id);
      } catch {
        if (signal?.aborted) throw new Error('aborted');
        base.warnings = [...base.warnings, 'Re-ranking is not available right now; showing the closest matches by meaning unchecked.'];
        kept = kept.slice(0, RERANK_TOP);
      }
      ordered = kept.map((id) => ({ hit: hitById.get(id)!, by: inKwIds.has(id) ? 'words+meaning' : 'meaning' }));
      base.wordMatchesInList = ordered.filter((o) => inKwIds.has(o.hit._id)).length;
    }
  } else if (!hybrid) {
    base.mode = 'keyword';
    ordered = kwHits.map((hit) => ({ hit, by: 'words' as const }));
  } else {
    base.mode = 'hybrid';
    const semHits: Hit[] = semResult ?? [];
    if (semResult === null) {
      base.mode = 'keyword (meaning search unavailable)';
      base.warnings = [...base.warnings, 'Meaning-based search is not available right now; showing word matches only.'];
    }
    // reciprocal rank fusion
    const score = new Map<string, number>();
    const hitById = new Map<string, Hit>();
    const inKw = new Set(kwHits.map((h) => h._id));
    const inSem = new Set(semHits.map((h) => h._id));
    const semScore = new Map(semHits.map((h) => [h._id, Number(h._score)] as const));
    kwHits.forEach((h, i) => { score.set(h._id, (score.get(h._id) || 0) + 1 / (RRF_K + i + 1)); hitById.set(h._id, h); });
    semHits.forEach((h, i) => {
      score.set(h._id, (score.get(h._id) || 0) + 1 / (RRF_K + i + 1));
      if (!hitById.has(h._id)) hitById.set(h._id, h);
    });
    let fused = [...score.keys()].sort((a, b) => (score.get(b)! - score.get(a)!));
    let verifiedMeaning = new Set<string>();
    if (base.mode === 'hybrid' && fused.length > 0) {
      const top = fused.slice(0, RERANK_TOP);
      try {
        const tr = Date.now();
        const docs = top.map((id) => {
          const s = hitById.get(id)!._source || {};
          return `${s.topic_title || ''}\n${s.path || ''}\n${s.text || ''}`;
        });
        const rr = await ml('/rerank', { query: parsed.plainText, docs }, signal);
        timings['rerank_ms'] = Date.now() - tr;
        const scored = top.map((id, i) => ({ id, s: Number(rr.scores?.[i] ?? -Infinity) }));
        const cosine = (id: string) => (semScore.has(id) ? 2 * semScore.get(id)! - 1 : -1); // cosinesimil score = (1 + cos) / 2
        verifiedMeaning = new Set(scored
          .filter((x) => x.s >= MEANING_MIN_RERANK || (x.s >= MEANING_SOFT_RERANK && cosine(x.id) >= MEANING_SOFT_COSINE))
          .map((x) => x.id));
        const order = scored.sort((a, b) => b.s - a.s).map((x) => x.id);
        fused = [...order, ...fused.slice(RERANK_TOP)];
      } catch {
        if (signal?.aborted) throw new Error('aborted');
        base.warnings = [...base.warnings, 'Re-ranking is not available right now; showing word matches only.'];
      }
    }
    // keep every word match; keep a meaning-only match only when the re-ranker confirmed it
    fused = fused.filter((id) => inKw.has(id) || verifiedMeaning.has(id));
    ordered = fused.map((id) => ({
      hit: hitById.get(id)!,
      by: inKw.has(id) && inSem.has(id) ? 'words+meaning' : inKw.has(id) ? 'words' : 'meaning',
    }));
  }

  if (needsScan) {
    const unread = await unreadIds(args.identity.id, ordered.map((o) => o.hit));
    ordered = ordered.filter((o) => unread.has(o.hit._id));
    if (!hybrid) {
      base.total = ordered.length;
      base.totalIsLowerBound = base.wordMatches > kwHits.length;
    }
  }

  // second access check on exactly what is about to be returned
  const pageStart = hybrid || meaningOnly || needsScan ? args.offset : 0;
  const window = ordered.slice(pageStart, pageStart + args.limit + 1);
  const accessByWave = new Map<string, boolean>();
  await Promise.all([...new Set(window.map((o) => String(o.hit._source?.topic_id || '')))].map(async (w) => {
    try {
      const a = await resolveWaveAccess(w, args.identity);
      accessByWave.set(w, Boolean(a.canRead));
    } catch {
      accessByWave.set(w, false);
    }
  }));
  const visible = window.filter((o) => accessByWave.get(String(o.hit._source?.topic_id || '')) === true);
  const page = visible.slice(0, args.limit);
  base.results = await Promise.all(page.map(async (o) => {
    const r = toResult(o.hit, o.by);
    r.authorAvatar = await avatarOf(r.authorId);
    return r;
  }));
  base.meaningOnly = base.results.filter((r) => r.matchedBy === 'meaning').length;
  if (hybrid || meaningOnly) {
    base.total = ordered.length;
    base.hasMore = args.offset + args.limit < ordered.length;
  } else if (needsScan) {
    base.hasMore = args.offset + args.limit < ordered.length;
  } else {
    base.total = base.wordMatches;
    base.hasMore = args.offset + args.limit < base.wordMatches;
  }
  timings['total_ms'] = Date.now() - t0;
  return base;
}
