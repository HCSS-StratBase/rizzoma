import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import './SearchResults.css';

/**
 * Blip-level search results for the topics panel (29 Nov 2026). Rows keep the original Rizzoma topic-row look
 * (title, grey snippet, avatar and date on the right); the snippet shows the matching words highlighted and the
 * path inside the topic. A click opens the topic on that blip. Counts are shown, never silently capped.
 */

export type SearchResult = {
  waveId: string;
  blipId: string;
  kind: 'blip' | 'topic_root';
  topicTitle: string;
  snippetHtml: string;
  path: string;
  authorName: string;
  authorAvatar?: string;
  updatedAt: number;
  matchedBy: 'words' | 'meaning' | 'words+meaning';
};

type SearchResponse = {
  mode?: string;
  results?: SearchResult[];
  wordMatches?: number;
  wordMatchTopics?: number;
  wordMatchesInList?: number;
  total?: number;
  totalIsLowerBound?: boolean;
  hasMore?: boolean;
  warnings?: string[];
  error?: string;
};

const PAGE = 20;

/** The server sends escaped text with <mark> only; keep it that way even if something upstream changes. */
export function sanitizeSnippet(html: string): string {
  return String(html || '').replace(/<(?!\/?mark>)[^>]*>/g, '');
}

function formatDate(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  }
  return d.toLocaleDateString('en-US', d.getFullYear() === now.getFullYear()
    ? { day: 'numeric', month: 'short' }
    : { month: 'short', year: 'numeric' });
}

export function blipHash(r: Pick<SearchResult, 'waveId' | 'blipId' | 'kind'>): string {
  if (r.kind === 'topic_root' || !r.blipId || r.blipId === r.waveId) return `#/topic/${encodeURIComponent(r.waveId)}`;
  const seg = r.blipId.includes(':') ? r.blipId.slice(r.blipId.indexOf(':') + 1) : r.blipId;
  return `#/topic/${encodeURIComponent(r.waveId)}/${encodeURIComponent(seg)}/`;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

export function SearchResults({ query, isAuthed }: { query: string; isAuthed?: boolean }) {
  const [data, setData] = useState<SearchResponse | null>(null);
  const [items, setItems] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [keywordOnly, setKeywordOnly] = useState(false);
  const seq = useRef(0);

  const load = async (offset: number) => {
    const my = ++seq.current;
    setLoading(true);
    const p = new URLSearchParams({ q: query, limit: String(PAGE), offset: String(offset) });
    if (keywordOnly) p.set('mode', 'keyword');
    const r = await api(`/api/search?${p.toString()}`);
    if (my !== seq.current) return;
    const body = (r.data || {}) as SearchResponse;
    if (!r.ok) {
      setData({ error: body.error || `error_${r.status}` });
      if (offset === 0) setItems([]);
    } else {
      setData(body);
      setItems((prev) => (offset === 0 ? body.results || [] : prev.concat(body.results || [])));
    }
    setLoading(false);
  };

  useEffect(() => { setKeywordOnly(false); }, [query]);
  useEffect(() => { void load(0); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [query, keywordOnly, isAuthed]);

  const summary = (() => {
    if (!data) return 'Searching…';
    if (data.error === 'search_unavailable') return 'Search is not available right now.';
    if (data.error) return 'Search failed.';
    const w = data.wordMatches ?? 0;
    const t = data.wordMatchTopics ?? 0;
    const words = `${plural(w, 'blip', 'blips')} with your words${w ? ` in ${plural(t, 'topic', 'topics')}` : ''}`;
    if ((data.mode || '').startsWith('hybrid')) {
      const meaning = items.filter((i) => i.matchedBy === 'meaning').length;
      return `${words}${meaning ? `; ${meaning.toLocaleString('en-US')} related by meaning` : ''}`;
    }
    return data.totalIsLowerBound ? `at least ${data.total} unread of ${words}` : words;
  })();
  const canShowAllWords = !keywordOnly && (data?.mode || '').startsWith('hybrid')
    && (data?.wordMatches ?? 0) > (data?.wordMatchesInList ?? 0);

  return (
    <div className="search-results" data-testid="search-results">
      <div className="search-summary" data-testid="search-summary">
        {loading && items.length === 0 ? 'Searching…' : summary}
        {canShowAllWords ? (
          <button type="button" className="search-all-words" onClick={() => setKeywordOnly(true)}>
            show all {(data?.wordMatches ?? 0).toLocaleString('en-US')} word matches
          </button>
        ) : null}
        {keywordOnly ? (
          <button type="button" className="search-all-words" onClick={() => setKeywordOnly(false)}>best matches first</button>
        ) : null}
      </div>
      {(data?.warnings || []).map((w) => <div key={w} className="search-warning">{w}</div>)}
      {items.map((r) => (
        <a
          key={r.blipId}
          className="search-result-item search-hit"
          href={blipHash(r)}
          data-testid="search-hit"
        >
          <div className="text-content">
            <div className="wave-title">
              <span className="search-hit-title">{r.topicTitle || 'Untitled'}</span>
              {r.path ? <div className="search-hit-path" title={r.path}>{r.path}</div> : null}
              <div
                className="item-snippet search-hit-snippet"
                // server-escaped text with <mark> highlights only (sanitizeSnippet keeps it so)
                dangerouslySetInnerHTML={{ __html: sanitizeSnippet(r.snippetHtml) }}
              />
              {r.matchedBy === 'meaning' ? <div className="search-hit-by">related by meaning</div> : null}
            </div>
          </div>
          <div className="wave-info">
            <div className="info">
              <img className="last-editing avatar" src={r.authorAvatar || '/s/img/user/anonim.png'} alt={r.authorName || 'User'} title={r.authorName || 'User'} />
              <div className="last-changed">{formatDate(r.updatedAt)}</div>
            </div>
          </div>
        </a>
      ))}
      {data && !data.error && items.length === 0 && !loading ? (
        <div className="no-topics">Nothing found. <span className="search-tip">Fewer words, or a word form like negotiat* , often helps.</span></div>
      ) : null}
      {data?.hasMore ? (
        <button type="button" className="search-more" disabled={loading} onClick={() => void load(items.length)}>
          {loading ? 'Loading…' : 'More results'}
        </button>
      ) : null}
    </div>
  );
}

export function SearchHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="search-help" role="dialog" aria-label="Search help" data-testid="search-help">
      <button type="button" className="search-help-close" aria-label="Close" onClick={onClose}>×</button>
      <div className="search-help-title">How to search</div>
      <table>
        <tbody>
          <tr><td><code>land reform</code></td><td>plain words: matches the words in any form, and blips about the same thing in English, Russian or Ukrainian</td></tr>
          <tr><td><code>"active learning"</code></td><td>the exact phrase</td></tr>
          <tr><td><code>a AND b</code>, <code>a OR b</code>, <code>NOT a</code>, <code>-a</code></td><td>combine; brackets group: <code>(scrap* OR crawl*) AND Integrum</code></td></tr>
          <tr><td><code>drone NEAR/5 strike</code></td><td>both words at most 5 words apart; <code>ONEAR/5</code> keeps the order</td></tr>
          <tr><td><code>negotiat*</code></td><td>words that start like this</td></tr>
          <tr><td><code>mobilsation~</code></td><td>allows a typo</td></tr>
          <tr><td><code>author:Liliia</code></td><td>written by</td></tr>
          <tr><td><code>in:"topic title"</code></td><td>only in that topic</td></tr>
          <tr><td><code>tag:ukraine</code></td><td>blips with that #tag</td></tr>
          <tr><td><code>after:2025-06 before:2026-01</code></td><td>changed in that period</td></tr>
          <tr><td><code>has:link</code> <code>has:image</code> <code>has:task</code></td><td>blips with a link, picture or task</td></tr>
          <tr><td><code>is:unread</code> <code>mentions:me</code></td><td>unread for you; mentioning you</td></tr>
        </tbody>
      </table>
      <div className="search-help-note">Plain words also search by meaning. Any operator above searches the words exactly as written.</div>
    </div>
  );
}
