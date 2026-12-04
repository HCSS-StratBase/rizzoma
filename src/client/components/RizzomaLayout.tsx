import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { NavigationPanel } from './NavigationPanel';
import { RizzomaTopicsList } from './RizzomaTopicsList';
import { MentionsList } from './MentionsList';
import { TasksList } from './TasksList';
import { PublicTopicsPanel } from './PublicTopicsPanel';
import { StorePanel } from './StorePanel';
import { TeamsPanel } from './TeamsPanel';
import { RizzomaTopicDetail } from './RizzomaTopicDetail';
import { pendingNextAfterOpen, RightToolsPanel } from './RightToolsPanel';
import { CreateTopicModal } from './CreateTopicModal';
import { PWAPrompts } from './PWAPrompts';
import { VersionWatch } from './VersionWatch';
import { TipsBox } from './TipsBox';
import './RizzomaLayout.css';
import { useWaveUnread } from '../hooks/useWaveUnread';
import { ensureWaveUnreadJoin } from '../lib/socket';
import { useMobileContextSafe } from '../contexts/MobileContext';
import { useSwipe } from '../hooks/useSwipe';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { FEATURES } from '@shared/featureFlags';
import { ShellAuthControls } from './ShellAuthControls';
import { toast } from './Toast';
import { useOnlineState } from '../hooks/useOnlineState';
import { useCollaborationPendingCount } from '../hooks/useCollaborationPending';
import { api } from '../lib/api';

interface RizzomaLayoutProps {
  isAuthed: boolean;
  user?: { id?: string; email?: string; name?: string } | null;
}

type TabType = 'topics' | 'mentions' | 'tasks' | 'publics' | 'store' | 'teams';

const PERF_SKIP_KEY = 'rizzoma:perf:skipSidebarTopics';

const getInitialPerfSkip = (): boolean => {
  const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
  const perfHash = (() => {
    if (!hash) return false;
    const query = hash.split('?')[1] || '';
    const params = new URLSearchParams(query);
    const perfValue = params.get('perf');
    if (perfValue === null) return false;
    return perfValue !== '0' && perfValue !== 'false';
  })();
  try {
    const stored = typeof localStorage !== 'undefined' && localStorage.getItem(PERF_SKIP_KEY) === '1';
    if (perfHash) {
      try { localStorage.setItem(PERF_SKIP_KEY, '1'); } catch {}
    }
    return perfHash || stored;
  } catch {
    return perfHash;
  }
};

// Mobile view states
type MobileView = 'list' | 'content';

// Persisted layout sizes/collapse state — keyed in localStorage so
// the user's pane layout survives reloads. Widths are clamped to
// sane bounds on read so a corrupted value can't render a 0px pane.
// v2 keys (21 Nov 2026): every browser had already saved the old default widths (296 / 104), so changing the defaults
// alone would reach nobody; a manual resize made before this date is reset once.
const LEFT_WIDTH_KEY = 'rizzoma:leftPaneWidth:v2';
const RIGHT_WIDTH_KEY = 'rizzoma:rightPaneWidth:v2';
const LEFT_COLLAPSED_KEY = 'rizzoma:leftPaneCollapsed';
const RIGHT_COLLAPSED_KEY = 'rizzoma:rightPaneCollapsed';
// Original Rizzoma at 1280 px (screenshots/260714-legacy-reference-archive/101-w1280-topic-view.png): topic list 317 px
// (79 to 396), right tools column 64 px flush to the edge, so the blip column is 820 px. This app had 296 and 104 (the
// extra 39 px were an empty strip beside the tools column), leaving 801 px; with 317 and 65 it is 819 px.
const LEFT_DEFAULT = 317;
const RIGHT_DEFAULT = 65;
const LEFT_MIN = 180;
const LEFT_MAX = 600;
const RIGHT_MIN = 65;
const RIGHT_MAX = 420;

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const readNumber = (key: string, def: number, lo: number, hi: number): number => {
  if (typeof window === 'undefined') return def;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return def;
    const n = Number(raw);
    return Number.isFinite(n) ? clamp(n, lo, hi) : def;
  } catch { return def; }
};

const readBool = (key: string): boolean => {
  if (typeof window === 'undefined') return false;
  try { return window.localStorage.getItem(key) === '1'; } catch { return false; }
};

/**
 * Treat the authenticated identity as an ownership boundary for every piece of
 * mounted shell state.  This wrapper is defense in depth for alternate entry
 * points: even if a caller forgets to key the layout, a direct A -> B session
 * transition cannot reuse A's selected topic, unread state, modal state, or
 * mounted editor tree.
 */
export function RizzomaLayout(props: RizzomaLayoutProps) {
  const ownerKey = props.user?.id
    ? `authenticated:${props.user.id}`
    : props.isAuthed
      ? 'authenticated:unresolved'
      : 'anonymous';
  return <RizzomaLayoutState key={ownerKey} {...props} />;
}

function RizzomaLayoutState({ isAuthed, user }: RizzomaLayoutProps) {
  // Unread mentions badge on the Mentions tab (the original draws a green count there). Refreshed on load, every 30 s and whenever the
  // active tab changes (the Mentions list marks mentions read), so the number follows what the person has read.
  const [unreadMentions, setUnreadMentions] = useState(0);
  const [mentionsTick, setMentionsTick] = useState(0);

  const isOnline = useOnlineState();
  const pendingCollaborationCount = useCollaborationPendingCount();
  const canMutate = isAuthed && isOnline;
  useEffect(() => {
    if (!isAuthed) { setUnreadMentions(0); return undefined; }
    let cancelled = false;
    const load = async () => {
      try {
        const r = await api<{ unreadCount?: number }>('/api/mentions?filter=unread&limit=1&offset=0');
        if (!cancelled && r.ok && typeof (r.data as any)?.unreadCount === 'number') setUnreadMentions((r.data as any).unreadCount);
      } catch { /* the badge is a convenience */ }
    };
    void load();
    const t = window.setInterval(load, 30000);
    return () => { cancelled = true; window.clearInterval(t); };
  }, [isAuthed, mentionsTick]);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [currentBlipPath, setCurrentBlipPath] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>('topics');
  useEffect(() => { setMentionsTick((n) => n + 1); }, [activeTab]);
  const [searchPaneCollapsed] = useState(() => readBool(LEFT_COLLAPSED_KEY));
  const [rightPaneCollapsed, setRightPaneCollapsed] = useState(() => readBool(RIGHT_COLLAPSED_KEY));
  const [leftPaneWidth, setLeftPaneWidth] = useState(() => readNumber(LEFT_WIDTH_KEY, LEFT_DEFAULT, LEFT_MIN, LEFT_MAX));
  const [rightPaneWidth, setRightPaneWidth] = useState(() => readNumber(RIGHT_WIDTH_KEY, RIGHT_DEFAULT, RIGHT_MIN, RIGHT_MAX));
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [perfSkipTopics, setPerfSkipTopics] = useState(getInitialPerfSkip);
  const unreadState = useWaveUnread(selectedTopicId);

  useEffect(() => {
    if (!isOnline) setShowCreateModal(false);
  }, [isOnline]);

  // Persist collapse + width state whenever it changes.
  useEffect(() => {
    try { localStorage.setItem(LEFT_COLLAPSED_KEY, searchPaneCollapsed ? '1' : '0'); } catch {}
  }, [searchPaneCollapsed]);
  useEffect(() => {
    try { localStorage.setItem(RIGHT_COLLAPSED_KEY, rightPaneCollapsed ? '1' : '0'); } catch {}
  }, [rightPaneCollapsed]);
  useEffect(() => {
    try { localStorage.setItem(LEFT_WIDTH_KEY, String(leftPaneWidth)); } catch {}
  }, [leftPaneWidth]);
  useEffect(() => {
    try { localStorage.setItem(RIGHT_WIDTH_KEY, String(rightPaneWidth)); } catch {}
  }, [rightPaneWidth]);

  // Drag-to-resize for both side panels. `startResize` is wired to
  // the resizer handles on the inside edges; it listens for
  // pointermove until pointerup and updates the width state so both
  // the CSS variable and the persisted value track the drag.
  const startResize = useCallback((side: 'left' | 'right') => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startLeftW = leftPaneWidth;
    const startRightW = rightPaneWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') {
        setLeftPaneWidth(clamp(startLeftW + dx, LEFT_MIN, LEFT_MAX));
      } else {
        setRightPaneWidth(clamp(startRightW - dx, RIGHT_MIN, RIGHT_MAX));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [leftPaneWidth, rightPaneWidth]);

  // Track which topics have unread blips (for "Next Topic" button)
  const [topicsWithUnread, setTopicsWithUnread] = useState<Array<{ id: string; unreadCount: number }>>([]);

  useEffect(() => {
    const handle = (e: Event) => {
      const { topics } = (e as CustomEvent).detail || {};
      if (Array.isArray(topics)) setTopicsWithUnread(topics);
    };
    window.addEventListener('rizzoma:topics-loaded', handle);
    return () => window.removeEventListener('rizzoma:topics-loaded', handle);
  }, []);

  const nextUnreadTopic = useMemo(() =>
    topicsWithUnread.find(t => t.id !== selectedTopicId && t.unreadCount > 0),
    [topicsWithUnread, selectedTopicId]
  );

  const handleNextTopic = useCallback(() => {
    if (!nextUnreadTopic) return;
    // land on its first unread blip, not only on the topic (the panel presses Next once the topic is in)
    pendingNextAfterOpen.topicId = nextUnreadTopic.id;
    pendingNextAfterOpen.at = Date.now();
    window.location.hash = `#/topic/${nextUnreadTopic.id}`;
  }, [nextUnreadTopic]);

  // Ctrl+Space → advance through unread (Follow-the-Green keyboard
  // shortcut). Matches the legend shown at the bottom of the topics
  // sidebar. Behavior depends on context: if the current topic still
  // has unread blips, click the in-topic Next button to advance the
  // cursor and mark-read; if the topic is fully read, click the Next
  // Topic button to navigate to the next topic with unread. We find
  // the button by CSS class rather than wiring a direct React action
  // so the shortcut stays in sync with whatever state the button is
  // currently showing (Next ▶ vs Next Topic▶▶) without duplicating
  // the state-derivation logic. Task #67 (2026-04-15).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.code !== 'Space') return;
      // Don't steal the shortcut when the user is focused in a plain
      // text field (search box, login form, etc.) where Ctrl+Space
      // might legitimately be a text-input operation they care about.
      // We deliberately DO NOT bail on ProseMirror focus: the topic
      // root editor is auto-focused on page load, so bailing there
      // would disable the shortcut for 100% of users, and Ctrl+Space
      // has no meaningful role inside tiptap anyway (unlike Ctrl+B,
      // Ctrl+Z, etc., which DO map to real editor commands).
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
      // The Next button has class `next-button` always, plus
      // `next-topic-button` added only when it's in cross-topic mode.
      // Matching on `.next-button` covers both contexts so Ctrl+Space
      // advances the in-topic unread queue first, then automatically
      // jumps to the next topic with unread when the current one
      // drains. Exactly what users expect from a keyboard shortcut.
      const btn = document.querySelector<HTMLButtonElement>('button.next-button');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      btn.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Mobile state
  const mobileContext = useMobileContextSafe();
  const isMobile = mobileContext?.shouldUseMobileUI ?? false;
  const [mobileView, setMobileView] = useState<MobileView>('list');
  const waveContainerRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  // Switch to content view when topic is selected on mobile
  useEffect(() => {
    if (isMobile && selectedTopicId) {
      setMobileView('content');
    } else if (isMobile && !selectedTopicId) {
      setMobileView('list');
    }
  }, [isMobile, selectedTopicId]);

  // Leaving a topic on a phone goes through the address, so the browser Back key returns to the topic and Forward
  // leaves it again (30 Nov 2026). Only when a topic is open; the list itself has nowhere to go back to.
  const leaveTopicToList = useCallback(() => {
    if (/^#\/topic\//.test(window.location.hash || '')) window.location.hash = '#/';
    else setMobileView('list');
  }, []);

  // Handle swipe navigation on mobile
  const handleSwipeBack = useCallback(() => {
    if (isMobile && mobileView === 'content') {
      leaveTopicToList();
    }
  }, [isMobile, mobileView, leaveTopicToList]);

  // Swipe right on content to go back to list
  useSwipe(waveContainerRef, {
    directions: ['right'],
    threshold: 75,
    enabled: isMobile && mobileView === 'content',
    onSwipe: (direction) => {
      if (direction === 'right') {
        handleSwipeBack();
      }
    },
  });

  // Pull to refresh for topic list — dispatches refresh and waits for topics-loaded response
  const handleRefresh = useCallback(async () => {
    window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics'));
    await new Promise<void>((resolve) => {
      const done = () => { window.removeEventListener('rizzoma:topics-loaded', done); resolve(); };
      window.addEventListener('rizzoma:topics-loaded', done, { once: true });
      setTimeout(done, 5000); // fallback timeout
    });
  }, []);

  // DISABLED on mobile (2026-04-14, user smoke test): this hook was
  // attached to `listContainerRef` which points at `.tabs-container`
  // — the OUTER wrapper whose `scrollTop` is always 0, because the
  // actually-scrollable child is `.topics-container`. Result:
  // `isAtTop()` returned true for every touch, so every downward
  // gesture entered the pull-to-refresh path and its touchmove
  // handler called `event.preventDefault()`, stealing the native
  // scroll. User could barely scroll down and not scroll back up.
  // Re-enable once the hook takes a scroll-container ref distinct
  // from the wrapper, or is rewired against `.topics-container`
  // directly via a querySelector. The 60-second polling + the
  // `rizzoma:refresh-topics` event on mark-read already refresh the
  // list automatically, so losing the pull-gesture is mostly
  // cosmetic.
  usePullToRefresh(listContainerRef, {
    onRefresh: handleRefresh,
    enabled: false,
  });

  // Mobile back button handler
  const handleMobileBack = useCallback(() => {
    leaveTopicToList();
  }, [leaveTopicToList]);

  // sync hash-based deep-links into the layout selection
  useEffect(() => {
    const syncFromHash = () => {
      const hash = window.location.hash || '';
      // Match topic with optional blipPath: #/topic/{topicId}/{blipPath}/
      const mTopicWithBlip = hash.match(/^#\/topic\/([^/?]+)\/(.+?)(?:\?.*)?$/);
      const mTopic = hash.match(/^#\/topic\/([^/?]+)\/?(?:\?.*)?$/);

      if (mTopicWithBlip) {
        setSelectedTopicId(mTopicWithBlip[1]);
        setCurrentBlipPath(mTopicWithBlip[2]);
      } else if (mTopic?.[1]) {
        setSelectedTopicId(mTopic[1]);
        setCurrentBlipPath(null);
      } else if (hash === '' || hash === '#' || hash === '#/' || hash.startsWith('#/?')) {
        // Back to the start (empty hash or #/): no topic is open, so the browser Back key leaves a topic for the list
        // instead of leaving its last view on screen (manual test, 30 Nov 2026).
        setSelectedTopicId(null);
        setCurrentBlipPath(null);
      }
      if (hash.includes('perf=')) {
        setPerfSkipTopics(true);
        try {
          localStorage.setItem(PERF_SKIP_KEY, '1');
        } catch {}
      }
    };
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  useEffect(() => {
    try {
      const skip = localStorage.getItem(PERF_SKIP_KEY) === '1';
      setPerfSkipTopics(skip);
    } catch {}
  }, []);

  // Join unread sockets early for current topic
  useEffect(() => {
    if (selectedTopicId) {
      ensureWaveUnreadJoin(selectedTopicId);
    }
  }, [selectedTopicId]);

  const handleNewClick = () => {
    if (!isOnline) {
      toast('Reconnect before creating a topic.', 'info');
      return;
    }
    if (!isAuthed) {
      window.dispatchEvent(new CustomEvent('rizzoma:request-sign-in'));
      return;
    }
    setShowCreateModal(true);
  };

  const handleTopicCreated = (topicId: string) => {
    setActiveTab('topics');
    window.location.hash = `#/topic/${topicId}`;
    window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics'));
  };

  const renderSearchPanel = () => {
    if (perfSkipTopics) {
      return null;
    }
    // Route all sidebar topic-selection callbacks through the URL
    // hash so bookmarks/refresh/history stay in sync with the
    // visible topic. The `hashchange` listener above then updates
    // selectedTopicId. Previously callbacks only called
    // setSelectedTopicId directly, leaving the URL pointing at the
    // old topic — the 2026-04-14 user bug where clicking a sidebar
    // topic updated state but not the URL.
    const selectTopicFromSidebar = (topicId: string) => {
      window.location.hash = `#/topic/${topicId}`;
    };
    switch (activeTab) {
      case 'topics':
        return (
          <RizzomaTopicsList
            onTopicSelect={selectTopicFromSidebar}
            selectedTopicId={selectedTopicId}
            isAuthed={isAuthed}
          />
        );
      case 'mentions':
        return <MentionsList
          isAuthed={isAuthed}
          onSelectMention={(topicId, blipId) => {
            const segment = blipId && blipId !== topicId
              ? (blipId.includes(':') ? blipId.split(':').slice(1).join(':') : blipId)
              : '';
            window.location.hash = segment ? `#/topic/${topicId}/${segment}/` : `#/topic/${topicId}`;
          }}
        />;
      case 'tasks':
        return <TasksList
          isAuthed={isAuthed}
          onSelectTask={(topicId, blipId) => {
            const segment = blipId && blipId !== topicId
              ? (blipId.includes(':') ? blipId.split(':').slice(1).join(':') : blipId)
              : '';
            window.location.hash = segment ? `#/topic/${topicId}/${segment}/` : `#/topic/${topicId}`;
          }}
        />;
      case 'publics':
        return <PublicTopicsPanel onSelectTopic={selectTopicFromSidebar} />;
      case 'store':
        return <StorePanel />;
      case 'teams':
        return <TeamsPanel isAuthed={isAuthed} />;
      default:
        return null;
    }
  };

  // Mobile layout classes
  const mobileLayoutClass = isMobile ? `mobile-layout mobile-view-${mobileView}` : '';

  return (
    <div className={`rizzoma-layout ${mobileLayoutClass}${FEATURES.RIZZOMA_PARITY_RENDER ? ' rizzoma-parity' : ''}${FEATURES.RIZZOMA_NATIVE_RENDER ? ' rizzoma-native' : ''}${isOnline ? '' : ' offline-readonly'}`}>
      <VersionWatch />
      {!isOnline && (
        <div className="offline-readonly-banner" role="status" aria-live="polite">
          <strong>Offline · read-only</strong>
          <span>
            Reconnect to edit{pendingCollaborationCount > 0
              ? `; ${pendingCollaborationCount} unsent in-memory update${pendingCollaborationCount === 1 ? '' : 's'} will retry automatically.`
              : '.'}
          </span>
        </div>
      )}
      {isMobile && (
        <div className="mobile-shell-auth-dock">
          <ShellAuthControls compact />
        </div>
      )}
      {/* Mobile header. Before 19 Nov 2026 it only existed in the topic content view, so on a phone the topics list had NO way
          to create a topic ("+ New" lives in the navigation column, hidden under 768 px) and none of Mentions / Tasks /
          Publics / Store / Teams was reachable. As in the original phone layout (original-rizzoma-src navigation/mobile.coffee,
          legacy screenshot 090-mobile-topics-list), the list view is headed by a "New" button and a row of section tabs. */}
      {isMobile && (
        <div className="mobile-header" data-testid="mobile-header">
          {mobileView === 'content' ? (
            <>
              <button className="back-btn" onClick={handleMobileBack} aria-label="Back to list">
                ←
              </button>
              <span className="title">{selectedTopicId ? 'Topic' : 'Rizzoma'}</span>
              <button className="menu-btn" onClick={handleNewClick} aria-label="New topic" data-testid="mobile-new-topic">
                +
              </button>
            </>
          ) : (
            <>
              <button className="mobile-new-btn" onClick={handleNewClick} aria-label="New topic" data-testid="mobile-new-topic">
                New
              </button>
              <div className="mobile-tabs" role="tablist" aria-label="Section" data-testid="mobile-tabs">
                {([['topics', 'Topics'], ['mentions', 'Mentions'], ['tasks', 'Tasks'], ['publics', 'Public'], ['store', 'Store'], ['teams', 'Teams']] as Array<[TabType, string]>).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === id}
                    className={`mobile-tab ${activeTab === id ? 'active' : ''}`}
                    data-testid={`mobile-tab-${id}`}
                    onClick={() => setActiveTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Navigation Panel - Far Left (hidden on mobile) */}
      <div className="navigation-container">
        <NavigationPanel
          activeTab={activeTab}
          onTabChange={setActiveTab}
          isAuthed={isAuthed}
          onNewClick={handleNewClick}
          unreadTopicCount={unreadState?.unreadIds?.length}
          unreadCount={unreadMentions}
        />
      </div>

      {/* Search/List Panel - Left Center */}
      <div
        ref={listContainerRef}
        className={`tabs-container ${searchPaneCollapsed ? 'collapsed' : ''} ${isMobile && mobileView !== 'list' ? 'mobile-hidden' : ''}`}
        style={!isMobile && !searchPaneCollapsed ? { width: leftPaneWidth, minWidth: leftPaneWidth } : undefined}
      >
        {!searchPaneCollapsed && (
          <div className="tabs-content">
            {renderSearchPanel()}
            <TipsBox />
          </div>
        )}
        {/* Right-edge drag handle to resize the left pane. Only
            rendered when the pane is expanded and we're not on
            mobile. Clamps to [LEFT_MIN, LEFT_MAX] during drag. */}
        {!isMobile && !searchPaneCollapsed && (
          <div
            className="pane-resizer pane-resizer-left"
            onPointerDown={startResize('left')}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize topics pane"
            title="Drag to resize"
          />
        )}
      </div>

      {/* Wave/Content Panel - Center Right */}
      <div
        ref={waveContainerRef}
        className={`wave-container ${isMobile && mobileView !== 'content' ? 'mobile-hidden' : ''}`}
      >
        <div className="inner-wave-container">
          {selectedTopicId ? (
            <>
              {/* `key={selectedTopicId}` forces React to unmount the
                  old topic detail and mount a fresh instance when the
                  user picks another topic. Without this, the
                  component reuses all its useState (blips, topic,
                  allBlipsMap, TipTap editor…) across topic switches,
                  producing visible state leaks — e.g. clicking
                  "Perf sweep #16 — 150 blips" left the old topic's
                  title in place while rendering 150 blips from the
                  new wave, the 2026-04-14 user smoke test bug. */}
              <RizzomaTopicDetail
                key={selectedTopicId}
                id={selectedTopicId}
                blipPath={currentBlipPath}
                isAuthed={canMutate}
                unreadState={unreadState}
              />
            </>
          ) : (
            <div className="no-topic-selected">
              <h2>Welcome to Rizzoma</h2>
              <p>Select a topic from the left panel or create a new one</p>
            </div>
          )}
        </div>
      </div>

      {/* Right Tools Panel - Far Right */}
      <div
        className={`right-tools-container ${rightPaneCollapsed && !isMobile ? 'collapsed' : ''}`}
        style={!isMobile && !rightPaneCollapsed ? { width: rightPaneWidth, minWidth: rightPaneWidth } : undefined}
      >
        {/* Left-edge drag handle for the right pane (inside-facing
            edge). Mirrors the left pane's right-edge handle so the
            user can widen/narrow the right gutter symmetrically. */}
        {!isMobile && !rightPaneCollapsed && (
          <div
            className="pane-resizer pane-resizer-right"
            onPointerDown={startResize('right')}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize tools pane"
            title="Drag to resize"
          />
        )}
        {/* Collapse ▶/◀ button mirroring the left pane's collapse
            button. When collapsed, the panel shrinks to a 40px rail
            showing only the expand arrow. */}
        <button
          className="right-tools-collapse-btn"
          onClick={() => setRightPaneCollapsed(!rightPaneCollapsed)}
          title={rightPaneCollapsed ? 'Expand tools' : 'Collapse tools'}
          aria-label={rightPaneCollapsed ? 'Expand tools' : 'Collapse tools'}
        >
          {rightPaneCollapsed ? '◀' : '▶'}
        </button>
        {(!rightPaneCollapsed || isMobile) && (
          <RightToolsPanel
            isAuthed={canMutate}
            showShellAuth={!isMobile}
            user={user}
            unreadState={selectedTopicId ? unreadState : null}
            onNextTopic={handleNextTopic}
            nextTopicAvailable={!!nextUnreadTopic}
          />
        )}
      </div>
      
      {/* Create Topic Modal */}
      <CreateTopicModal
        isOpen={showCreateModal && isOnline}
        onClose={() => setShowCreateModal(false)}
        onTopicCreated={handleTopicCreated}
      />

      {/* PWA install prompt + notification opt-in + offline indicator */}
      <PWAPrompts showOfflineStatus={false} canShowOptIn={!isMobile && !selectedTopicId} />
    </div>
  );
}
