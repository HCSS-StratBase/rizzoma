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

/**
 * Words: the keyword engine only (fast). Meaning: meaning-based only. Both: the two fused and re-ranked.
 * Both is shown progressively: the word matches appear at once, the fused list replaces them when it is ready,
 * so nobody waits for the slow part to see something. Measured on production 30 Nov 2026 (SDS's account,
 * 20 runs): words p50 71 ms, both p50 2.2 s before the speed-ups of this change.
 */
export type SearchMode = 'words' | 'meaning' | 'both';
const MODE_KEY = 'rizzoma:search-mode';
/** A pause before the slow meaning step, so typing does not queue model work for every half-typed query. */
export const MEANING_DELAY_MS = 600;

export function readSearchMode(): SearchMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'words' || v === 'meaning' || v === 'both') return v;
  } catch { /* storage blocked: default */ }
  return 'both';
}

const MODE_EVENT = 'rizzoma:search-mode';
function saveSearchMode(m: SearchMode): void {
  try { localStorage.setItem(MODE_KEY, m); } catch { /* storage blocked: not remembered */ }
  try { window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: { mode: m } })); } catch { /* no window */ }
}

/** The search mode, shared by the always-visible switch under the search box and the results panel. */
export function useSearchMode(): [SearchMode, (m: SearchMode) => void] {
  const [mode, setMode] = useState<SearchMode>(() => readSearchMode());
  useEffect(() => {
    const on = (e: Event) => {
      const m = (e as CustomEvent<{ mode?: SearchMode }>).detail?.mode;
      if (m === 'words' || m === 'meaning' || m === 'both') setMode(m);
    };
    window.addEventListener(MODE_EVENT, on);
    return () => window.removeEventListener(MODE_EVENT, on);
  }, []);
  const change = (m: SearchMode) => { setMode(m); saveSearchMode(m); };
  return [mode, change];
}

/** The switch with a one-line hint, shown under the search box whether or not anything has been typed yet. */
export function SearchModeBar() {
  const [mode, change] = useSearchMode();
  return (
    <div className="search-mode-bar" data-testid="search-mode-bar">
      <SearchModeSwitch mode={mode} onChange={change} />
      <div className="search-mode-hint">Search by words, by meaning or both · ? shows examples</div>
    </div>
  );
}

const MODE_LABEL: Record<SearchMode, string> = { words: 'Words', meaning: 'Meaning', both: 'Both' };
const MODE_TITLE: Record<SearchMode, string> = {
  words: 'Exact words in any word form (fastest)',
  meaning: 'Blips about the same thing, also in other languages',
  both: 'Word matches first, then blips related by meaning',
};

export function SearchModeSwitch({ mode, onChange }: { mode: SearchMode; onChange: (m: SearchMode) => void }) {
  return (
    <div className="search-mode-switch" role="radiogroup" aria-label="Search by" data-testid="search-mode-switch">
      {(['words', 'meaning', 'both'] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          className={mode === m ? 'active' : ''}
          title={MODE_TITLE[m]}
          data-testid={`search-mode-${m}`}
          onClick={() => onChange(m)}
        >{MODE_LABEL[m]}</button>
      ))}
    </div>
  );
}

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

export function SearchResults({ query, isAuthed, showSwitch = true }: { query: string; isAuthed?: boolean; showSwitch?: boolean }) {
  const [data, setData] = useState<SearchResponse | null>(null);
  const [items, setItems] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [keywordOnly, setKeywordOnly] = useState(false);
  const [mode, setModeShared] = useSearchMode();
  /** Both: word matches are on screen, the fused list is still on its way */
  const [refining, setRefining] = useState(false);
  const seq = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const fetchPage = async (offset: number, m: SearchMode | 'all-words', ctrl: AbortController) => {
    const p = new URLSearchParams({ q: query, limit: String(PAGE), offset: String(offset) });
    p.set('mode', m === 'all-words' ? 'words' : m);
    try {
      return await api(`/api/search?${p.toString()}`, { signal: ctrl.signal });
    } catch {
      return null; // aborted: a newer query or mode replaced this one
    }
  };

  const show = (r: Awaited<ReturnType<typeof fetchPage>>, offset: number) => {
    if (!r) return;
    const body = (r.data || {}) as SearchResponse;
    if (!r.ok) {
      setData({ error: body.error || `error_${r.status}` });
      if (offset === 0) setItems([]);
    } else {
      setData(body);
      setItems((prev) => (offset === 0 ? body.results || [] : prev.concat(body.results || [])));
    }
  };

  const load = async (offset: number) => {
    const my = ++seq.current;
    inFlight.current?.abort();
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setLoading(true);
    setRefining(false);
    if (offset === 0) {
      // a new query or mode: never leave the previous query's results on screen while waiting
      setItems([]);
      setData(null);
    }
    const effective: SearchMode | 'all-words' = keywordOnly ? 'all-words' : mode;
    if (effective === 'both' && offset === 0) {
      // progressive: word matches at once, then the fused list after a short pause
      const fast = await fetchPage(0, 'words', ctrl);
      if (my !== seq.current) return;
      show(fast, 0);
      setLoading(false);
      setRefining(true);
      await new Promise((r) => window.setTimeout(r, MEANING_DELAY_MS));
      if (my !== seq.current) return;
      const full = await fetchPage(0, 'both', ctrl);
      if (my !== seq.current) return;
      if (full?.ok) show(full, 0);
      setRefining(false);
      return;
    }
    if (effective === 'meaning' && offset === 0) await new Promise((r) => window.setTimeout(r, MEANING_DELAY_MS));
    if (my !== seq.current) return;
    const r = await fetchPage(offset, effective, ctrl);
    if (my !== seq.current) return;
    show(r, offset);
    setLoading(false);
  };

  const changeMode = (m: SearchMode) => {
    setModeShared(m);
    setKeywordOnly(false);
  };
  // The switch under the search box changes the mode too: show every result list from its words again.
  useEffect(() => { setKeywordOnly(false); }, [mode]);

  useEffect(() => { setKeywordOnly(false); }, [query]);
  useEffect(() => { void load(0); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [query, keywordOnly, isAuthed, mode]);
  useEffect(() => () => inFlight.current?.abort(), []);

  const summary = (() => {
    if (!data) return 'Searching…';
    if (data.error === 'search_unavailable') return 'Search is not available right now.';
    if (data.error) return 'Search failed.';
    const w = data.wordMatches ?? 0;
    const t = data.wordMatchTopics ?? 0;
    const words = `${plural(w, 'blip', 'blips')} with your words${w ? ` in ${plural(t, 'topic', 'topics')}` : ''}`;
    if ((data.mode || '').startsWith('meaning')) {
      const n = items.length;
      return `${plural(n, 'blip', 'blips')} related by meaning${w ? ` (${plural(w, 'blip', 'blips')} contain your words)` : ''}`;
    }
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
      {showSwitch ? <SearchModeSwitch mode={mode} onChange={changeMode} /> : null}
      <div className="search-summary" data-testid="search-summary">
        {loading && items.length === 0 ? 'Searching…' : summary}
        {refining ? <span className="search-refining" data-testid="search-refining"> · adding blips related by meaning…</span> : null}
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
              {r.matchedBy === 'meaning' && mode !== 'meaning' ? <div className="search-hit-by">related by meaning</div> : null}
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
        <div className="no-topics">Nothing found. <span className="search-tip">{mode === 'meaning'
          ? 'Nothing close enough in meaning; try Both or Words.'
          : 'Fewer words, or a word form like negotiat* , often helps.'}</span></div>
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
  // While the help is open the phone account bubble (fixed, bottom right) must not sit on top of it.
  useEffect(() => {
    document.body.classList.add('search-help-open');
    return () => { document.body.classList.remove('search-help-open'); };
  }, []);
  return (
    <div className="search-help" role="dialog" aria-label="Search help" data-testid="search-help">
      <button type="button" className="search-help-close" aria-label="Close" onClick={onClose}>×</button>
      <div className="search-help-title">How to search</div>
      <div className="search-help-modes" data-testid="search-help-modes">
        <div className="search-help-subtitle">Modes (the switch above the results)</div>
        <div className="search-help-mode">
          <b>Words</b>: exact words in any form, fast.
          <ul>
            <li><code>mobilisation</code> also finds mobilised, mobilising; <code>мобілізація</code> also finds мобілізацію</li>
            <li><code>"zero sense"</code> the exact phrase</li>
            <li><code>drone NEAR/3 refinery</code></li>
            <li><code>author:Liliia after:2026-11-01 PASP</code></li>
          </ul>
          <span className="search-help-misses">Misses: the same idea in other words or another language.</span>
        </div>
        <div className="search-help-mode">
          <b>Meaning</b>: blips about what you typed, even with no shared words, about 1 to 2 s.
          <ul>
            <li><code>draft law on mobilisation</code> finds the Ukrainian blip "Законопроєкт про мобілізацію…"</li>
            <li><code>the model wrongly marked a strike report as irrelevant</code></li>
            <li><code>why does the search feel slow</code></li>
          </ul>
          <span className="search-help-misses">Weak on single words, names and codes (<code>кіт</code> alone, <code>T3</code>).</span>
        </div>
        <div className="search-help-mode">
          <b>Both</b> (default): word matches at once, meaning matches added a moment later, marked "related by meaning". Example: <code>land reform</code>.
        </div>
        <div className="search-help-note">Tip: Both when unsure; Words for an exact phrase, name or code; Meaning for a vague memory. Quotes, AND/OR/NOT, NEAR and filters like author: always run as Words.</div>
        <div className="search-help-subtitle">Operators</div>
      </div>
      <table>
        <tbody>
          <tr><td><code>land reform</code></td><td>plain words: matches the words in any form; with Meaning or Both also blips about the same thing in English, Russian or Ukrainian</td></tr>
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
      <div className="search-help-note">Any operator above searches the words exactly as written, whatever the switch says. The switch is remembered in this browser.</div>
    </div>
  );
}
