import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Access is decided by the app's own rules: a person who is not a member of private topic "secret-topic"
// may only search the topics listReadableTopicIds returns, and every result is checked again.
vi.mock('../server/lib/access.js', () => ({
  listReadableTopicIds: vi.fn(async (identity: any) => (identity?.id ? ['open-topic'] : [])),
  resolveWaveAccess: vi.fn(async (waveId: string) => ({ canRead: waveId === 'open-topic' })),
}));
vi.mock('../server/lib/couch.js', () => ({
  find: vi.fn(async (selector: any) => {
    if (selector?.type === 'topic') return { docs: [{ _id: 'open-topic' }] };
    return { docs: [] };
  }),
  getDoc: vi.fn(async () => null),
}));

import { clearEmbeddingCache, clearSearchAccessCache, runSearch } from '../server/search/searchService';

type Sent = { url: string; body: any };
let sent: Sent[] = [];
const realFetch = global.fetch;

function hit(topic: string, id: string, text: string) {
  return {
    _id: id, _score: 1,
    _source: { doc_kind: 'blip', topic_id: topic, blip_id: id, topic_title: `${topic} title`, text, path: '', author: 'A', author_id: 'u-a', updated_at: 1 },
    highlight: { text: [text.replace('budget', '<mark>budget</mark>')] },
  };
}

beforeEach(() => {
  clearSearchAccessCache();
  clearEmbeddingCache();
  sent = [];
  global.fetch = vi.fn(async (url: any, init?: any) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ url: String(url), body });
    const u = String(url);
    if (u.includes('/_search')) {
      // A stale or wrong index answer: it also returns the private topic's blip. The service must drop it.
      return new Response(JSON.stringify({
        hits: { total: { value: 2 }, hits: [hit('secret-topic', 'secret-topic:b1', 'the secret budget'), hit('open-topic', 'open-topic:b1', 'the open budget')] },
        aggregations: { topics: { value: 2 } },
      }), { status: 200 });
    }
    if (u.includes('/embed')) return new Response(JSON.stringify({ vectors: [[0.1, 0.2]] }), { status: 200 });
    if (u.includes('/rerank')) return new Response(JSON.stringify({ scores: [0.1, 0.9] }), { status: 200 });
    return new Response('{}', { status: 404 });
  }) as any;
});
afterEach(() => { global.fetch = realFetch; });

describe('search access', () => {
  it('limits the engine query to the topics the person may read', async () => {
    await runSearch({ q: '"budget"', identity: { id: 'outsider' }, limit: 20, offset: 0 });
    const searches = sent.filter((s) => s.url.includes('/_search'));
    expect(searches.length).toBeGreaterThan(0);
    for (const s of searches) {
      expect(s.body.query.bool.filter[0]).toEqual({ terms: { topic_id: ['open-topic'] } });
    }
  });

  it('never returns a blip from a topic the person cannot read, even if the index returns it', async () => {
    for (const q of ['"budget"', 'budget']) {
      const r = await runSearch({ q, identity: { id: 'outsider' }, limit: 20, offset: 0 });
      expect(r.results.map((x) => x.waveId)).toEqual(['open-topic']);
      expect(JSON.stringify(r.results)).not.toContain('secret');
    }
  });

  it('an anonymous visitor with no readable topics gets nothing and the engine is not asked', async () => {
    const couch = await import('../server/lib/couch.js');
    (couch.find as any).mockImplementationOnce(async () => ({ docs: [] }));
    const r = await runSearch({ q: 'budget', identity: {}, limit: 20, offset: 0 });
    expect(r.results).toEqual([]);
    expect(sent.filter((s) => s.url.includes('/_search'))).toHaveLength(0);
  });

  it('plain words run hybrid; operators run the keyword engine only', async () => {
    const hybrid = await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0 });
    expect(hybrid.mode).toBe('hybrid');
    expect(sent.some((s) => s.url.endsWith('/embed'))).toBe(true);
    sent = [];
    const kw = await runSearch({ q: 'budget AND open', identity: { id: 'x' }, limit: 20, offset: 0 });
    expect(kw.mode).toBe('keyword');
    expect(sent.some((s) => s.url.endsWith('/embed'))).toBe(false);
  });

  it('falls back to keyword results and says so when the embedding service is down', async () => {
    const f = global.fetch as any;
    global.fetch = vi.fn(async (url: any, init?: any) => {
      if (String(url).includes('/embed')) throw new Error('fetch failed');
      return f(url, init);
    }) as any;
    const r = await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0 });
    expect(r.mode).toBe('keyword (meaning search unavailable)');
    expect(r.warnings.join(' ')).toMatch(/not available/);
    expect(r.results.map((x) => x.waveId)).toEqual(['open-topic']);
  });

  it('a blip found only by meaning is shown only when the re-ranker confirms it', async () => {
    for (const [rerankScore, expectShown] of [[-3, false], [2.5, true]] as const) {
      global.fetch = vi.fn(async (url: any, init?: any) => {
        const u = String(url);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (u.includes('/_search')) {
          const isVector = Boolean(body?.query?.bool?.must?.[0]?.nested);
          const hits = isVector ? [hit('open-topic', 'open-topic:meaning', 'about public spending')] : [hit('open-topic', 'open-topic:b1', 'the open budget')];
          return new Response(JSON.stringify({ hits: { total: { value: hits.length }, hits }, aggregations: { topics: { value: 1 } } }), { status: 200 });
        }
        if (u.includes('/embed')) return new Response(JSON.stringify({ vectors: [[0.1]] }), { status: 200 });
        if (u.includes('/rerank')) {
          const docs: string[] = body.docs;
          return new Response(JSON.stringify({ scores: docs.map((d) => (d.includes('public spending') ? rerankScore : 5)) }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }) as any;
      const r = await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0 });
      expect(r.results.some((x) => x.blipId === 'open-topic:meaning')).toBe(expectShown);
      expect(r.results.some((x) => x.blipId === 'open-topic:b1')).toBe(true);
    }
  });

  it('a cross-language match is kept when the re-ranker is only mildly negative and the vector agrees strongly', async () => {
    const cases: Array<[number, number, boolean]> = [
      [-1.8, 0.7625, true], // cosine 0.525, the measured Ukrainian case
      [-1.8, 0.70, false], // cosine 0.40: vector too weak
      [-5, 0.95, false], // re-ranker clearly against it
    ];
    for (const [rr, vecScore, shown] of cases) {
      global.fetch = vi.fn(async (url: any, init?: any) => {
        const u = String(url);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (u.includes('/_search')) {
          const isVector = Boolean(body?.query?.bool?.must?.[0]?.nested);
          const hits = isVector ? [{ ...hit('open-topic', 'open-topic:uk', 'законопроєкт про мобілізацію'), _score: vecScore }] : [];
          return new Response(JSON.stringify({ hits: { total: { value: hits.length }, hits }, aggregations: { topics: { value: hits.length } } }), { status: 200 });
        }
        if (u.includes('/embed')) return new Response(JSON.stringify({ vectors: [[0.1]] }), { status: 200 });
        if (u.includes('/rerank')) return new Response(JSON.stringify({ scores: body.docs.map(() => rr) }), { status: 200 });
        return new Response('{}', { status: 404 });
      }) as any;
      const r = await runSearch({ q: 'draft law on mobilisation', identity: { id: 'x' }, limit: 20, offset: 0 });
      expect(r.results.some((x) => x.blipId === 'open-topic:uk'), `rerank ${rr} score ${vecScore}`).toBe(shown);
    }
  });

  it('mode words runs only the keyword engine; mode meaning re-ranks meaning candidates plus the few best word matches', async () => {
    const words = await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0, mode: 'words' });
    expect(words.mode).toBe('keyword');
    expect(sent.some((s) => s.url.endsWith('/embed'))).toBe(false);
    sent = [];
    const meaning = await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0, mode: 'meaning' });
    expect(meaning.mode).toBe('meaning');
    expect(sent.some((s) => s.url.endsWith('/embed'))).toBe(true);
    const kw = sent.filter((s) => s.url.includes('/_search') && !s.body?.query?.bool?.must?.[0]?.nested);
    expect(kw.length).toBe(1);
    expect(kw[0].body.size).toBe(4);
    expect(meaning.wordMatches).toBe(2);
    // the blip that contains the word is kept in Meaning (manual test 30 Nov 2026: "zero sense" found 0)
    expect(meaning.results.map((r) => r.blipId)).toContain('open-topic:b1');
    expect(JSON.stringify(meaning.results)).not.toContain('secret');
  });

  it('operators force the word engine even when meaning is asked for', async () => {
    const r = await runSearch({ q: '"budget"', identity: { id: 'x' }, limit: 20, offset: 0, mode: 'meaning' });
    expect(r.mode).toBe('keyword');
    expect(sent.some((s) => s.url.endsWith('/embed'))).toBe(false);
  });

  it('the query embedding is computed once for the same words', async () => {
    await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0 });
    await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 20 });
    await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0, mode: 'meaning' });
    expect(sent.filter((s) => s.url.endsWith('/embed'))).toHaveLength(1);
  });

  it('a request the browser abandoned does not go on to the re-ranker', async () => {
    const ctrl = new AbortController();
    const f = global.fetch as any;
    global.fetch = vi.fn(async (url: any, init?: any) => {
      if (String(url).includes('/_search')) ctrl.abort();
      return f(url, init);
    }) as any;
    await runSearch({ q: 'budget', identity: { id: 'x' }, limit: 20, offset: 0, signal: ctrl.signal }).catch(() => undefined);
    expect(sent.some((s) => s.url.endsWith('/rerank'))).toBe(false);
  });
});
