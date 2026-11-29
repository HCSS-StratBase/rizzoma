import { describe, expect, it } from 'vitest';
import { filterClauses, parseQuery, plainKeywordQuery, toOpenSearch } from '../server/search/queryParser';

describe('search query language', () => {
  it('plain words are hybrid (no operators) and keep their text for meaning search', () => {
    const p = parseQuery('land reform');
    expect(p.hasOperators).toBe(false);
    expect(p.plainText).toBe('land reform');
    expect(p.root).toEqual({ kind: 'and', items: [{ kind: 'term', text: 'land' }, { kind: 'term', text: 'reform' }] });
  });

  it('a quoted phrase is an operator and becomes a phrase query over all language fields', () => {
    const p = parseQuery('"allegedly struck"');
    expect(p.hasOperators).toBe(true);
    const q = toOpenSearch(p.root) as any;
    expect(q.multi_match.type).toBe('phrase');
    expect(q.multi_match.query).toBe('allegedly struck');
    expect(q.multi_match.fields).toEqual(expect.arrayContaining(['text', 'text.en', 'text.ru', 'text.uk']));
  });

  it('AND / OR / NOT with brackets', () => {
    const p = parseQuery('Integrum AND (scrap* OR crawl*) NOT login');
    expect(p.hasOperators).toBe(true);
    const q = toOpenSearch(p.root) as any;
    expect(q.bool.must).toHaveLength(2);
    expect(q.bool.must[1].bool.should).toHaveLength(2);
    expect(q.bool.must[1].bool.should[0].bool.should[0]).toEqual({ prefix: { text: { value: 'scrap' } } });
    expect(q.bool.must_not).toHaveLength(1);
  });

  it('a leading minus excludes a word', () => {
    const p = parseQuery('drones -ukraine');
    const q = toOpenSearch(p.root) as any;
    expect(q.bool.must_not[0].multi_match.query).toBe('ukraine');
  });

  it('NEAR/n is unordered and ONEAR/n ordered, both as interval queries on every language field', () => {
    const near = toOpenSearch(parseQuery('drone NEAR/5 strike').root) as any;
    const inner = near.bool.should[0].intervals.text.all_of;
    expect(inner.ordered).toBe(false);
    expect(inner.max_gaps).toBe(5);
    expect(near.bool.should).toHaveLength(4);
    const onear = toOpenSearch(parseQuery('drone ONEAR/3 strike').root) as any;
    expect(onear.bool.should[0].intervals.text.all_of.ordered).toBe(true);
    expect(onear.bool.should[0].intervals.text.all_of.max_gaps).toBe(3);
  });

  it('NEAR with a phrase on one side keeps the phrase contiguous', () => {
    const q = toOpenSearch(parseQuery('"land reform" NEAR/10 Ukraine').root) as any;
    const parts = q.bool.should[0].intervals.text.all_of.intervals;
    expect(parts[0]).toEqual({ match: { query: 'land reform', ordered: true, max_gaps: 0 } });
  });

  it('fuzzy and prefix', () => {
    expect(parseQuery('mobilsation~').root).toEqual({ kind: 'fuzzy', text: 'mobilsation', edits: 'AUTO' });
    expect(parseQuery('mobilsation~1').root).toEqual({ kind: 'fuzzy', text: 'mobilsation', edits: 1 });
    expect(parseQuery('negotiat*').root).toEqual({ kind: 'prefix', text: 'negotiat' });
  });

  it('field filters do not count as operators and become filter clauses', () => {
    const p = parseQuery('mobilisation author:Liliia tag:#Ukraine after:2025-06 before:2026-01-15 has:link is:unread mentions:me in:"Help!"');
    expect(p.hasOperators).toBe(false);
    expect(p.plainText).toBe('mobilisation');
    expect(p.filters.author).toEqual(['Liliia']);
    expect(p.filters.tags).toEqual(['ukraine']);
    expect(p.filters.inTopic).toEqual(['Help!']);
    expect(p.filters.has).toEqual(['link']);
    expect(p.filters.unread).toBe(true);
    expect(p.filters.mentionsMe).toBe(true);
    expect(p.filters.after).toBe(Date.UTC(2025, 5, 1));
    expect(p.filters.before).toBe(Date.UTC(2026, 0, 15));
    const f = filterClauses(p.filters, 'user-7');
    expect(f).toContainEqual({ term: { tags: 'ukraine' } });
    expect(f).toContainEqual({ term: { has_link: true } });
    expect(f).toContainEqual({ term: { mentioned_ids: 'user-7' } });
    expect(f).toContainEqual({ range: { updated_at: { gte: Date.UTC(2025, 5, 1), lt: Date.UTC(2026, 0, 15) } } });
  });

  it('mentions:me without a signed-in user matches nobody', () => {
    expect(filterClauses(parseQuery('mentions:me').filters)).toContainEqual({ term: { mentioned_ids: '__nobody__' } });
  });

  it('Cyrillic words and morphology go through as terms', () => {
    const p = parseQuery('мобілізація закон');
    expect(p.hasOperators).toBe(false);
    expect(p.plainText).toBe('мобілізація закон');
  });

  it('bad syntax warns instead of failing', () => {
    expect(parseQuery('"unclosed phrase').warnings[0]).toMatch(/not closed/);
    expect(parseQuery('(a OR b').warnings[0]).toMatch(/bracket/);
    expect(parseQuery('before:yesterday x').warnings[0]).toMatch(/not a date/);
    expect(parseQuery('NEAR/3 x').warnings.length).toBeGreaterThan(0);
  });

  it('lower-case and/or/not are ordinary words, not operators', () => {
    const p = parseQuery('war and peace');
    expect(p.hasOperators).toBe(false);
    expect(p.plainText).toBe('war and peace');
  });

  it('the hybrid keyword half needs all of up to three words', () => {
    expect((plainKeywordQuery('a b c') as any).multi_match.minimum_should_match).toBe('3<75%');
  });
});
