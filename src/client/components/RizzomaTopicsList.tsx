import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { formatLatexToPlain } from '../lib/renderLatex';
import './RizzomaTopicsList.css';
import { SearchHelp, SearchModeBar, SearchResults } from './SearchResults';

interface Topic {
  id: string;
  title: string;
  authorId: string;
  authorName?: string;
  authorAvatar?: string;
  createdAt: number;
  updatedAt: number;
  snippet?: string;
  unreadCount?: number;
  totalCount?: number;
  isFollowed?: boolean;
}

interface RizzomaTopicsListProps {
  onTopicSelect: (topicId: string) => void;
  selectedTopicId: string | null;
  isAuthed?: boolean;
}

// Calculate unread bar height using logarithmic scale (like original Rizzoma)
function getUnreadBarHeight(unreadCount: number, totalCount: number): number {
  if (unreadCount === 0) return 0;
  if (totalCount <= 1) return 100;
  // log(unreadCount+1) * 100 / log(totalCount+1)
  return Math.log(unreadCount + 1) * 100 / Math.log(totalCount + 1);
}

// One formatter per shape: making an Intl formatter per call is slow and the list formats every row on every render.
const LIST_TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
const LIST_DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

// Format date: show time if today, otherwise show date
export function formatSmartDate(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();

  if (isToday) {
    // Show time like "5:22 PM"
    return LIST_TIME_FMT.format(date);
  }
  // Show date like "17 Jan": DAY first, as the original lists it (en-US wrote "Jan 17", SDS 2 Dec 2026)
  return LIST_DAY_FMT.format(date);
}

/** The list snippet is plain text; a `$$ formula $$` in it shows as readable symbols, not as dollar signs and backslashes. */
export function snippetWithFormulas(snippet: string): string {
  return snippet.replace(/\$\$([^$]+)\$\$/g, (_m, expr: string) => formatLatexToPlain(expr));
}

const SHOW_FOLLOW_BUTTON_DELAY = 500; // ms, same as original

function TopicListAvatar({ topic }: { topic: Topic }) {
  const [failed, setFailed] = useState(false);
  const avatarSrc = (!failed && topic.authorAvatar) ? topic.authorAvatar : '/s/img/user/anonim.png';
  const label = topic.authorName || 'User';

  return (
    <img
      className="last-editing avatar"
      src={avatarSrc}
      alt={label}
      title={label}
      onError={() => setFailed(true)}
    />
  );
}
const PAGE_SIZE = 20;

export function RizzomaTopicsList({ onTopicSelect, selectedTopicId, isAuthed }: RizzomaTopicsListProps) {
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  // What is typed, and the query that runs (300 ms after the last key, or at once on Enter).
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [showSearchHelp, setShowSearchHelp] = useState(false);
  // Inbox / All / By me, as in the original topics list (contract row 13.8).
  const [topicFilter, setTopicFilter] = useState<'all' | 'inbox' | 'mine'>('all');
  const { user: currentUser } = useAuth();
  const [hoveredTopicId, setHoveredTopicId] = useState<string | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);
  // Infinite-scroll state. Before this, the list hard-coded limit=20
  // and rendered nothing beyond the 20th topic, so mobile users hit a
  // ceiling partway through the alphabet and thought the sidebar was
  // broken (task #40, 2026-04-14).
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const loadTopics = async (append: boolean = false): Promise<void> => {
    if (append && loadingMoreRef.current) return;
    if (append) {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    try {
      const params = new URLSearchParams();
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', append ? String(topics.length) : '0');

      const response = await api(`/api/topics?${params.toString()}`);
      if (response.ok && response.data) {
        const topicsList = ((response.data as any).topics || []) as Topic[];
        const more = Boolean((response.data as any).hasMore);
        setTopics((prev) => {
          if (!append) return topicsList;
          // Guard against duplicates when pagination overlaps (e.g.
          // a new topic bumped into the current window between pages).
          const seen = new Set(prev.map((t) => t.id));
          const added = topicsList.filter((t) => !seen.has(t.id));
          return prev.concat(added);
        });
        setHasMore(more);
        // Dispatch event so RizzomaLayout can track which topics have unread blips
        const eventTopics = append
          ? [...topics, ...topicsList].map((t) => ({ id: t.id, unreadCount: t.unreadCount || 0 }))
          : topicsList.map((t) => ({ id: t.id, unreadCount: t.unreadCount || 0 }));
        window.dispatchEvent(new CustomEvent('rizzoma:topics-loaded', {
          detail: { topics: eventTopics }
        }));
      }
    } catch (error) {
      console.error('Failed to load topics:', error);
    } finally {
      if (append) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      } else {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    setLoading(true);
    void loadTopics(false);
    // Polling every 60s instead of 10s to reduce server load from unread count computation
    const interval = setInterval(() => { void loadTopics(false); }, 60000);
    // Debounce the refresh-topics event so a rapid sequence of
    // mark-read calls (e.g. FtG Next clicked 5× in a row) collapses
    // into a single /api/topics fetch instead of 5.
    let refreshTimer: number | null = null;
    const handleRefresh = (event?: Event) => {
      const detail = (event as CustomEvent<{ reason?: string; waveId?: string; delta?: number }> | undefined)?.detail;
      let wait = 250;
      if (detail?.reason === 'read' && detail.waveId) {
        // A read mark only lowers one topic's count: update that row at once and refetch the list once the pressing stops.
        const waveId = detail.waveId; const delta = Number(detail.delta) || -1;
        setTopics((prev) => prev.map((t) => (t.id === waveId ? { ...t, unreadCount: Math.max(0, (t.unreadCount || 0) + delta) } : t)));
        wait = 4000;
      }
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void loadTopics(false);
      }, wait);
    };
    window.addEventListener('rizzoma:refresh-topics', handleRefresh);
    return () => {
      clearInterval(interval);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      window.removeEventListener('rizzoma:refresh-topics', handleRefresh);
    };
  }, [isAuthed]);

  useEffect(() => {
    const t = window.setTimeout(() => setSearchTerm(searchInput.trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Cleanup hover timeout on unmount
  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
      }
    };
  }, []);

  // Infinite scroll: observe a sentinel div below the last topic; when
  // it enters the viewport (inside the scroll container, not the page
  // viewport, so we set root = the container), fetch the next page.
  // rootMargin of 200px triggers fetch slightly before the sentinel is
  // fully visible so the user never sees an empty gap while the next
  // page loads.
  useEffect(() => {
    if (!hasMore) return;
    const sentinel = sentinelRef.current;
    const root = scrollContainerRef.current;
    if (!sentinel || !root) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && !loadingMoreRef.current) {
          void loadTopics(true);
          break;
        }
      }
    }, { root, rootMargin: '200px', threshold: 0 });
    observer.observe(sentinel);
    return () => observer.disconnect();
    // topics.length is in deps so the observer re-runs when new items
    // arrive — without it, the first page's sentinel observer would
    // still be active against a stale offset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, topics.length]);

  // Handle mouse enter on topic content (title/snippet area)
  const handleMouseEnterContent = useCallback((topicId: string) => {
    // Don't show hover state on already selected item
    if (topicId === selectedTopicId) return;

    // Clear any existing timeout
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
    }

    // Set timeout to show follow button after delay
    hoverTimeoutRef.current = window.setTimeout(() => {
      setHoveredTopicId(topicId);
    }, SHOW_FOLLOW_BUTTON_DELAY);
  }, [selectedTopicId]);

  // Handle mouse leave on topic item
  const handleMouseLeaveItem = useCallback(() => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setHoveredTopicId(null);
  }, []);

  // Handle follow/unfollow button click
  const handleFollowClick = useCallback(async (e: React.MouseEvent, topic: Topic) => {
    e.stopPropagation();
    e.preventDefault();

    const action = topic.isFollowed ? 'unfollow' : 'follow';
    try {
      const response = await api(`/api/topics/${topic.id}/${action}`, { method: 'POST' });
      if (response.ok) {
        // Update the topic in the list
        setTopics(prev => prev.map(t =>
          t.id === topic.id ? { ...t, isFollowed: !t.isFollowed } : t
        ));
      }
    } catch (error) {
      console.error(`Failed to ${action} topic:`, error);
    }
  }, []);

  // Titles only or titles with a snippet (3 Dec 2026, SDS to Claude: "add a toggle on top - just topic title; a bit more
  // detail"; Liliia found the rows busy). The choice is remembered in this browser.
  const [compactList, setCompactListState] = useState<boolean>(() => {
    try { return window.localStorage.getItem('rizzoma:topics-compact') === '1'; } catch { return false; }
  });
  const setCompactList = (next: boolean) => {
    setCompactListState(next);
    try { window.localStorage.setItem('rizzoma:topics-compact', next ? '1' : '0'); } catch { /* not persisted */ }
  };

  return (
    <div className={`rizzoma-topics-list${compactList ? ' compact' : ''}`}>
      <div className="topics-header">
        <div className="search-query-container">
          <input
            type="text"
            placeholder="Search topics..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setSearchTerm(searchInput.trim());
              if (e.key === 'Escape') { setSearchInput(''); setSearchTerm(''); }
            }}
            className="search-query with-controls"
            aria-label="Search"
          />
          {searchInput ? (
            <button type="button" className="search-clear" aria-label="Clear search" title="Clear search"
              onClick={() => { setSearchInput(''); setSearchTerm(''); }}>×</button>
          ) : null}
          <button type="button" className="search-help-toggle" aria-label="How to search" title="How to search"
            data-testid="search-help-toggle" onClick={() => setShowSearchHelp((v) => !v)}>?</button>
          <div className="search-icon" onClick={() => setSearchTerm(searchInput.trim())} />
        </div>
        <SearchModeBar />
        {showSearchHelp ? <SearchHelp onClose={() => setShowSearchHelp(false)} /> : null}
        <button
          type="button"
          className="topics-density-toggle"
          data-testid="topics-density-toggle"
          aria-pressed={compactList}
          title={compactList ? 'Show a bit more detail (title and snippet)' : 'Show only the topic titles'}
          onClick={() => setCompactList(!compactList)}
        >
          {compactList ? 'More detail' : 'Titles only'}
        </button>
        <select
          className="topics-filter"
          data-testid="topics-filter"
          aria-label="Topic filter"
          value={topicFilter}
          onChange={(e) => setTopicFilter(e.target.value as 'all' | 'inbox' | 'mine')}
        >
          <option value="all">All</option>
          <option value="inbox">Inbox</option>
          <option value="mine">By me</option>
        </select>
      </div>

      {/* Parity fix (2026-04-13): legacy Rizzoma shows a Rizzoma logo +
          Follow button + keyboard shortcut legend at the BOTTOM of the
          topics column (not the narrow nav-icon column). Rendering it
          here keeps the column-bottom branding row that the legacy
          reference shows in screenshots/rizzoma-live/feature/
          rizzoma-core-features/rizzoma-blips-nested.png. */}
      <div className="topics-container" ref={scrollContainerRef}>
        {searchTerm ? (
          <SearchResults query={searchTerm} isAuthed={isAuthed} showSwitch={false} />
        ) : loading ? (
          <div className="loading">Loading...</div>
        ) : topics.length === 0 ? (
          <div className="no-topics">No topics yet</div>
        ) : (
          topics.filter((t) => (
            topicFilter === 'all'
            || (topicFilter === 'inbox' && ((t.unreadCount || 0) > 0 || !!t.isFollowed))
            || (topicFilter === 'mine' && !!currentUser?.id && t.authorId === currentUser.id)
          )).map((topic) => {
            const isSelected = selectedTopicId === topic.id;
            const isHovered = hoveredTopicId === topic.id;
            const showFollowButton = isSelected || isHovered;
            const unreadCount = topic.unreadCount || 0;
            const totalCount = topic.totalCount || 1;
            const unreadBarHeight = getUnreadBarHeight(unreadCount, totalCount);

            return (
              <div
                key={topic.id}
                className={`search-result-item ${isSelected ? 'active' : ''} ${unreadCount > 0 ? 'unread' : ''} ${showFollowButton ? 'show-follow-button' : ''}`}
                onClick={() => onTopicSelect(topic.id)}
                onMouseLeave={handleMouseLeaveItem}
              >
                {/* Unread indicator bar on left */}
                <div className="unread-blips-indicator">
                  <div style={{ height: `${unreadBarHeight}%` }} />
                </div>

                {/* Text content - title and snippet */}
                <div
                  className="text-content"
                  onMouseEnter={() => handleMouseEnterContent(topic.id)}
                >
                  <div className="wave-title">
                    <span>{topic.title || 'Untitled'}</span>
                    {topic.snippet && (
                      <>
                        <br />
                        <span className="item-snippet">{snippetWithFormulas(topic.snippet)}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Wave info area - avatar/date OR follow button */}
                <div className="wave-info">
                  {/* Follow/Unfollow button - shown on hover or select */}
                  <button
                    className="follow button"
                    onClick={(e) => handleFollowClick(e, topic)}
                  >
                    {topic.isFollowed !== false ? 'Unfollow' : 'Follow'}
                  </button>

                  {/* Info section - avatar and date */}
                  <div className="info">
                    <TopicListAvatar topic={topic} />
                    <div className="last-changed" title={new Date(topic.updatedAt).toLocaleString()}>
                      {formatSmartDate(topic.updatedAt)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
        {!searchTerm && !loading && topics.length > 0 && hasMore && (
          <div ref={sentinelRef} className="topics-list-sentinel" aria-hidden="true">
            {loadingMore ? 'Loading more…' : ''}
          </div>
        )}
      </div>
      <div className="topics-list-footer" aria-label="Rizzoma branding">
        <div className="topics-list-brand">
          <span className="topics-list-brand-mark" aria-hidden="true">R</span>
          <span className="topics-list-brand-text">Rizzoma</span>
          <button className="topics-list-follow" type="button">Follow</button>
        </div>
        <div className="topics-list-shortcuts" aria-label="Keyboard shortcuts">
          {/* Only the shortcuts with actual keydown handlers are
              advertised. Ctrl+Enter is wired in
              src/client/components/editor/extensions/BlipKeyboardShortcuts.ts
              (Mod-Enter → create inline child blip). Ctrl+Space is
              wired in RizzomaLayout.tsx (task #67, 2026-04-15 — clicks
              the context-dependent Next/Next-Topic button). Ctrl+F
              for Find and Ctrl+1/2/3 for Fold were shown in the
              parity legend before they were implemented; both are
              removed until wired so the legend reflects reality. */}
          <div className="topics-list-shortcut"><kbd>Ctrl</kbd>+<kbd>Enter</kbd><span>New</span></div>
          <div className="topics-list-shortcut"><kbd>Ctrl</kbd>+<kbd>Space</kbd><span>Next</span></div>
        </div>
      </div>
    </div>
  );
}
