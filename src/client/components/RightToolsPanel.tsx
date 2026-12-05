import { useState, useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import './RightToolsPanel.css';
import type { WaveUnreadState } from '../hooks/useWaveUnread';
import { emitWaveUnread } from '../lib/socket';
import { BUILD_SHA, shortSha } from '../lib/buildInfo';
import { api } from '../lib/api';
import { ancestorChain, candidatesAfterPosition, nextCandidates } from '../lib/followGreenPath';
import { logoutCurrentSession } from '../lib/logout';
import { GadgetPalette, type GadgetType } from './GadgetPalette';
import { ShellAuthControls } from './ShellAuthControls';

/**
 * Scrolls `el` into the middle of its own scroll area without moving the page. scrollIntoView also scrolls every
 * ancestor it can, including the document and shell boxes with overflow hidden, which pushed the whole app 28 to 70 px
 * up after a Next press (coordinator hand test, 4 Dec 2026). Ancestors that are not meant to scroll are put back.
 */
export function scrollIntoPane(el: Element): void {
  const fixed: Array<[Element, number, number]> = [];
  for (let a: Element | null = el.parentElement; a; a = a.parentElement) {
    const oy = typeof getComputedStyle === 'function' ? getComputedStyle(a).overflowY : '';
    if (oy !== 'auto' && oy !== 'scroll') fixed.push([a, a.scrollTop, a.scrollLeft]);
  }
  const se = document.scrollingElement;
  const pageTop = se ? se.scrollTop : 0;
  const pageLeft = se ? se.scrollLeft : 0;
  el.scrollIntoView({ behavior: 'auto', block: 'center' });
  for (const [a, top, left] of fixed) {
    if (a.scrollTop !== top) a.scrollTop = top;
    if (a.scrollLeft !== left) a.scrollLeft = left;
  }
  if (se) { if (se.scrollTop !== pageTop) se.scrollTop = pageTop; if (se.scrollLeft !== pageLeft) se.scrollLeft = pageLeft; }
}

/**
 * The blue Next (this topic is done) opens the next topic with unread blips and must land straight on its FIRST unread
 * blip, as the original did (SDS, 3 Dec 2026). The layout sets this before it changes the hash; the panel presses Next
 * once the new topic's unread list is in and its content is on screen.
 */
export const pendingNextAfterOpen: { topicId: string | null; at: number } = { topicId: null, at: 0 };

// Custom events for insert shortcuts - these are dispatched globally
// and picked up by the active blip editor
export const INSERT_EVENTS = {
  REPLY: 'rizzoma:insert-reply',
  MENTION: 'rizzoma:insert-mention',
  TASK: 'rizzoma:insert-task',
  TAG: 'rizzoma:insert-tag',
  GADGET: 'rizzoma:insert-gadget',
} as const;

// Edit mode event - dispatched by RizzomaBlip when entering/exiting edit mode
export const EDIT_MODE_EVENT = 'rizzoma:edit-mode-change' as const;

// Editor focus/blur events — dispatched by RizzomaBlip when TipTap editor gains/loses focus
export const EDITOR_FOCUS_EVENT = 'rizzoma:editor-focus' as const;
export const EDITOR_BLUR_EVENT = 'rizzoma:editor-blur' as const;

// Blip active event — dispatched by RizzomaBlip when a blip with edit permission becomes active/inactive
// Used to show insert buttons before entering edit mode (auto-enter-edit-mode on insert)
export const BLIP_ACTIVE_EVENT = 'rizzoma:blip-active-editable' as const;

// Helper to dispatch insert events
export function dispatchInsertEvent(eventType: string, data?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(eventType, { detail: data }));
}

// Performance/Test helper: Expose events to window
if (typeof window !== 'undefined') {
  (window as any).RIZZOMA_INSERT_EVENTS = INSERT_EVENTS;
  (window as any).rizzomaDispatchInsertEvent = dispatchInsertEvent;
}

interface RightToolsPanelProps {
  isAuthed: boolean;
  showShellAuth?: boolean;
  user?: { id?: string; email?: string; name?: string; avatar?: string } | null;
  unreadState?: WaveUnreadState | null;
  onNextTopic?: () => void;
  nextTopicAvailable?: boolean;
}

// Get initials from name or email
function getInitials(name?: string, email?: string): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }
  if (email) {
    return email.slice(0, 2).toUpperCase();
  }
  return '??';
}

export function RightToolsPanel(props: RightToolsPanelProps) {
  const isPerfMode = (() => {
    try {
      if (typeof window === 'undefined') return false;
      const hash = window.location.hash || '';
      const query = hash.split('?')[1] || '';
      const params = new URLSearchParams(query);
      const perfValue = params.get('perf');
      if (perfValue === null) return false;
      return perfValue !== '0' && perfValue !== 'false';
    } catch {
      return false;
    }
  })();
  if (isPerfMode) {
    return null;
  }

  return <RightToolsPanelContent {...props} />;
}

function RightToolsPanelContent({
  isAuthed,
  showShellAuth = true,
  user,
  unreadState,
  onNextTopic,
  nextTopicAvailable,
}: RightToolsPanelProps) {
  const [viewMode, setViewMode] = useState<'text' | 'mindmap'>('text');
  const [navigating, setNavigating] = useState(false);
  const navigatingRef = useRef(false);
  const [displayMode, setDisplayMode] = useState<'short' | 'expanded'>('short');

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('rizzoma:view-mode-change', {
      detail: { viewMode, displayMode },
    }));
  }, [viewMode, displayMode]);

  useEffect(() => {
    const onSetViewMode = (e: Event) => {
      const detail = (e as CustomEvent<{ viewMode?: 'text' | 'mindmap'; displayMode?: 'short' | 'expanded' }>).detail;
      if (detail?.viewMode) setViewMode(detail.viewMode);
      if (detail?.displayMode) setDisplayMode(detail.displayMode);
    };
    window.addEventListener('rizzoma:set-view-mode', onSetViewMode);
    return () => window.removeEventListener('rizzoma:set-view-mode', onSetViewMode);
  }, []);
  const [isEditMode, setIsEditMode] = useState(false);
  const [isBlipActiveEditable, setIsBlipActiveEditable] = useState(false);
  const [_isCursorInEditor, setIsCursorInEditor] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setShowUserMenu(false);
      }
    };
    if (showUserMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showUserMenu]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatar]);

  // Listen for edit mode changes and blip active events from RizzomaBlip / RizzomaTopicDetail
  useEffect(() => {
    const editingBlips = new Set<string>();
    let activeEditableBlipId: string | null = null;
    const handleEditModeChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ isEditing: boolean; blipId?: string }>;
      const editing = customEvent.detail?.isEditing ?? false;
      const blipId = customEvent.detail?.blipId ?? '__default__';
      if (editing) {
        editingBlips.add(blipId);
      } else {
        editingBlips.delete(blipId);
      }
      const anyEditing = editingBlips.size > 0;
      setIsEditMode(anyEditing);
      if (!anyEditing) setIsCursorInEditor(false);
    };
    const handleBlipActive = (e: Event) => {
      const customEvent = e as CustomEvent<{ active: boolean; blipId?: string }>;
      const active = customEvent.detail?.active ?? false;
      const blipId = customEvent.detail?.blipId ?? '__default__';
      if (active) {
        activeEditableBlipId = blipId;
        setIsBlipActiveEditable(true);
      } else if (activeEditableBlipId === blipId || activeEditableBlipId === null) {
        activeEditableBlipId = null;
        setIsBlipActiveEditable(false);
      }
    };
    const handleFocus = () => setIsCursorInEditor(true);
    const handleBlur = () => setIsCursorInEditor(false);
    window.addEventListener(EDIT_MODE_EVENT, handleEditModeChange);
    window.addEventListener(BLIP_ACTIVE_EVENT, handleBlipActive);
    window.addEventListener(EDITOR_FOCUS_EVENT, handleFocus);
    window.addEventListener(EDITOR_BLUR_EVENT, handleBlur);
    return () => {
      window.removeEventListener(EDIT_MODE_EVENT, handleEditModeChange);
      window.removeEventListener(BLIP_ACTIVE_EVENT, handleBlipActive);
      window.removeEventListener(EDITOR_FOCUS_EVENT, handleFocus);
      window.removeEventListener(EDITOR_BLUR_EVENT, handleBlur);
    };
  }, []);

  const unreadCount = unreadState?.unreadIds.length ?? 0;

  // Insert shortcut handlers
  const handleInsertReply = useCallback(() => {
    dispatchInsertEvent(INSERT_EVENTS.REPLY);
  }, []);

  const handleInsertMention = useCallback(() => {
    dispatchInsertEvent(INSERT_EVENTS.MENTION);
  }, []);

  const handleInsertTask = useCallback(() => {
    dispatchInsertEvent(INSERT_EVENTS.TASK);
  }, []);

  const handleInsertTag = useCallback(() => {
    dispatchInsertEvent(INSERT_EVENTS.TAG);
  }, []);

  const [showGadgetPalette, setShowGadgetPalette] = useState(false);

  const handleInsertGadget = useCallback(() => {
    setShowGadgetPalette(prev => !prev);
  }, []);

  const handleGadgetSelect = useCallback((type: GadgetType, url?: string) => {
    dispatchInsertEvent(INSERT_EVENTS.GADGET, { type, url });
  }, []);

  // After the blue Next opened this topic: press Next once, so the first unread blip is opened and shown (not only the topic).
  const handleFollowGreenRef = useRef<() => Promise<void>>();
  useEffect(() => {
    const pending = pendingNextAfterOpen;
    const waveId = unreadState?.waveId;
    if (!pending.topicId || !waveId || pending.topicId !== waveId) return;
    if (Date.now() - pending.at > 30000) { pending.topicId = null; return; }
    if (unreadState?.loading || unreadCount === 0) return;
    let cancelled = false;
    let tries = 0;
    const go = () => {
      if (cancelled || pending.topicId !== waveId) return;
      // wait until the topic's content is on screen, then press once
      if (!document.querySelector('.topic-content-view') && tries < 60) { tries += 1; window.setTimeout(go, 100); return; }
      pending.topicId = null;
      void handleFollowGreenRef.current?.();
    };
    const t = window.setTimeout(go, 0);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [unreadState?.waveId, unreadState?.loading, unreadCount]);

  // Track the last blip expanded by Follow-the-Green so we can collapse it before jumping to next
  const lastExpandedRef = useRef<{ blipId: string; isInline: boolean } | null>(null);
  // The blip the last Next landed on and its place in document order, so the next click needs no extra request.
  const lastTargetRef = useRef<{ id: string; position: number | null } | null>(null);

  const handleFollowGreen = async () => {
    // Synchronous lock first — guarantees no two clicks race past
    // each other inside the same React render frame. The state-based
    // `navigating` is set immediately after for the disabled prop
    // visual feedback, but it's not load-bearing for correctness.
    if (navigatingRef.current) return;
    navigatingRef.current = true;
    setNavigating(true);
    // Never leave Next greyed out for long, whatever a blip that will not open does: a press that has not finished in 8 s
    // is let go (the walk below stops waiting for it by itself and shows its toast).
    const releaseGuard = window.setTimeout(() => { navigatingRef.current = false; setNavigating(false); }, 8000);

    const cssEscape = (val: string) => {
      if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(val);
      return val.replace(/["\\]/g, '\\$&');
    };

    // Where Next starts. Original Rizzoma walks the topic depth-first from the active blip (the cursor), then on to
    // later siblings, and restarts from the top only when nothing lies after it. The server lists the unread blips in
    // that document order, so the first unread blip after the cursor is the target.
    const activeEl = document.querySelector('.blip-container.active[data-blip-id]');
    const cursor = activeEl?.getAttribute('data-blip-id') || lastExpandedRef.current?.blipId || null;
    let serverNext: string | null = null;
    let localOrder: string[] | null = null;
    const lastTarget = lastTargetRef.current;
    if (cursor && lastTarget && lastTarget.id === cursor && lastTarget.position !== null) {
      // The cursor is the blip the previous Next landed on: the order is known here, no round trip needed.
      localOrder = candidatesAfterPosition(unreadState?.unreadIds || [], unreadState?.positionOf, lastTarget.position);
    } else if (cursor && unreadState?.waveId) {
      try {
        const resp = await api(`/api/waves/${encodeURIComponent(unreadState.waveId)}/next?after=${encodeURIComponent(cursor)}`);
        const next = resp.ok ? (resp.data as { next?: string | null } | null)?.next : null;
        serverNext = typeof next === 'string' ? next : null;
      } catch { serverNext = null; }
    }
    const parentOf = unreadState?.parentOf ?? {};

    const isVisible = (el: Element): boolean =>
      el.getClientRects().length > 0 || (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent));
    // A blip is shown when its own container is on screen and open; a folded blip keeps its container (with a collapsed row
    // inside) and the wrapper of a collapsed list child only carries the id.
    const shownEl = (id: string): HTMLElement | null => {
      const all = Array.from(document.querySelectorAll(`[data-blip-id="${cssEscape(id)}"]`)) as HTMLElement[];
      return all.find((el) => !el.classList.contains('child-blip-wrapper') && !el.classList.contains('collapsed') && isVisible(el)) || null;
    };
    // `reopen` is called every few frames while waiting: an open request sent before the owning blip has registered its
    // children is dropped, so it is sent again until the blip is on screen (it never closes a blip that is already open).
    const waitShown = (id: string, reopen?: () => void) => new Promise<HTMLElement | null>((resolve) => {
      let attempts = 0;
      const check = () => {
        attempts++;
        const el = shownEl(id);
        if (el) resolve(el);
        else if (attempts > 150) resolve(null);
        else {
          if (reopen && attempts % 4 === 0) reopen();
          requestAnimationFrame(check);
        }
      };
      requestAnimationFrame(check);
    });
    // Opens one folded blip whose parent is already shown: through its [+] marker (inline) or its collapsed row (list).
    let triedToOpen = false;
    const openOne = async (id: string): Promise<{ el: HTMLElement; inline: boolean } | null> => {
      const done = shownEl(id);
      if (done) return { el: done, inline: false };
      const markers = Array.from(document.querySelectorAll(`[data-blip-thread="${cssEscape(id)}"]`)) as HTMLElement[];
      const marker = markers.find(isVisible) || markers[0] || null;
      if (marker) {
        triedToOpen = true;
        scrollIntoPane(marker);
        const open = () => window.dispatchEvent(new CustomEvent('rizzoma:open-inline-blip', { detail: { threadId: id } }));
        open();
        const el = await waitShown(id, open);
        return el ? { el, inline: true } : null;
      }
      const row = document.querySelector(`[data-blip-id="${cssEscape(id)}"] .blip-collapsed-row`) as HTMLElement | null;
      if (row) {
        triedToOpen = true;
        row.click();
        const el = await waitShown(id);
        return el ? { el, inline: false } : null;
      }
      return null;
    };
    // Shows the target, opening every folded blip above it from the top down, however deep it lies.
    const locateUnreadTarget = async (): Promise<{
      nextUnreadId: string | null;
      target: HTMLElement | null;
      wasInline: boolean;
      chain: string[];
    }> => {
      const candidates = localOrder ?? nextCandidates(unreadState?.unreadIds || [], serverNext);
      const attempt = async (candidate: string) => {
        const chain = ancestorChain(parentOf, candidate);
        for (const ancestor of chain) {
          if (shownEl(ancestor)) continue;
          if (!(await openOne(ancestor))) return null;
        }
        const opened = await openOne(candidate);
        return opened ? { nextUnreadId: candidate, target: opened.el, wasInline: opened.inline, chain } : null;
      };
      for (const candidate of candidates.slice(0, 5)) {
        // A blip that was just opened can still be settling (an editor mounting inside it): try the same candidate
        // once more before moving on, so no blip is jumped over and left green until the wrap.
        triedToOpen = false;
        let found = await attempt(candidate);
        if (!found && triedToOpen) {
          // Still settling (an editor mounting inside it): two frames, not a fixed sleep, then one more look.
          await new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); });
          found = await attempt(candidate);
        }
        if (found) return found;
      }
      return { nextUnreadId: null, target: null, wasInline: false, chain: [] };
    };

    // Collapse the previously expanded blip before jumping to the next, unless the next one lies inside it.
    const collapsePrevious = (keepOpen: string[]) => {
      const prev = lastExpandedRef.current;
      if (!prev || keepOpen.includes(prev.blipId)) return;
      // Committed at once: a fold that lands a frame later moves the target up after it was scrolled to and shown, so the
      // eye saw it jump (measured 4 Dec 2026: the target kept moving for 100 to 250 ms after it was active).
      flushSync(() => {
        window.dispatchEvent(new CustomEvent('rizzoma:deactivate-blip', { detail: { blipId: prev.blipId } }));
        if (prev.isInline) {
          window.dispatchEvent(new CustomEvent('rizzoma:collapse-inline-blip', { detail: { threadId: prev.blipId } }));
        } else {
          window.dispatchEvent(new CustomEvent('rizzoma:collapse-blip', { detail: { blipId: prev.blipId } }));
        }
      });
    };

    // Peek at the target's chain first so the previous blip is only folded when the target is not inside it.
    const firstCandidate = (localOrder ?? nextCandidates(unreadState?.unreadIds || [], serverNext))[0];
    collapsePrevious(firstCandidate ? ancestorChain(parentOf, firstCandidate) : []);

    let { nextUnreadId, target, wasInline } = await locateUnreadTarget();
    if (!target || !nextUnreadId) {
      const reload = (window as unknown as { __rizzomaTopicReload?: () => Promise<void> }).__rizzomaTopicReload;
      if (typeof reload === 'function') {
        await reload();
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
        ({ nextUnreadId, target, wasInline } = await locateUnreadTarget());
      }
    }

    if (!target || !nextUnreadId) {
      // Surface a toast so the user knows FtG tried but couldn't reach any unread blip.
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: 'No reachable unread blip — try scrolling or refresh', type: 'info' },
      }));
      window.clearTimeout(releaseGuard);
      navigatingRef.current = false;
      setNavigating(false);
      return;
    }

    // Record what we expanded so we can collapse it on next jump
    lastExpandedRef.current = { blipId: nextUnreadId, isInline: wasInline };
    lastTargetRef.current = { id: nextUnreadId, position: unreadState?.positionOf?.[nextUnreadId] ?? null };

    // Scroll to the blip: at once, as the original did (a smooth scroll made every press feel slow)
    // Activate the blip (show toolbar) via custom event — avoids triggering
    // handleBlipClick's onBlipRead which would send a duplicate mark-read POST. Committed before the scroll, so the
    // toolbar that appears does not shift the blip after it was centred.
    const activate = () => flushSync(() => {
      window.dispatchEvent(new CustomEvent('rizzoma:activate-blip', {
        detail: { blipId: nextUnreadId },
      }));
    });
    activate();
    // The blip must end up active. If it was unfolded a moment ago its listener may not have heard the event yet (seen
    // on a phone right after the blue Next opened a topic, 4 Dec 2026), or it may be switched off again by a late effect
    // of the just-opened topic (5 Dec 2026, +active then -active 17 ms later): for the next 40 frames, while the reader has
    // not clicked or typed, send it again whenever it is not active.
    {
      const id = nextUnreadId;
      let frames = 0;
      let userActed = false;
      const onUser = () => { userActed = true; };
      window.addEventListener('pointerdown', onUser, { capture: true, once: true });
      window.addEventListener('keydown', onUser, { capture: true, once: true });
      const isActiveNow = () => !!document.querySelector(`.blip-container.active[data-blip-id="${cssEscape(id)}"]`);
      const ensureActive = () => {
        if (userActed || frames >= 40) {
          window.removeEventListener('pointerdown', onUser, { capture: true });
          window.removeEventListener('keydown', onUser, { capture: true });
          return;
        }
        frames += 1;
        if (!isActiveNow()) {
          activate();
          const el = shownEl(id);
          if (el && isActiveNow()) scrollIntoPane(el);
        }
        requestAnimationFrame(ensureActive);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(ensureActive);
    }
    scrollIntoPane(target);
    // If something above it still changes height in the next frames, centre it again rather than let it drift.
    {
      const el = target;
      let lastTop = el.getBoundingClientRect().top;
      let frames = 0;
      const settle = () => {
        frames += 1;
        const top = el.getBoundingClientRect().top;
        if (Math.abs(top - lastTop) > 1 && el.isConnected) { scrollIntoPane(el); lastTop = el.getBoundingClientRect().top; } else lastTop = top;
        if (frames < 4 && typeof requestAnimationFrame === 'function') requestAnimationFrame(settle);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(settle);
    }

    // Mark as read. The count and the green markers change at once (optimistic); the server write runs in the
    // background, so the next press does not wait for a round trip to the VPS or for a refetch of the whole unread list.
    if (unreadState?.markBlipRead) {
      const waveForEmit = unreadState.waveId;
      void unreadState.markBlipRead(nextUnreadId).then((res) => {
        if (res.ok && waveForEmit) emitWaveUnread(waveForEmit);
      });
    }

    window.clearTimeout(releaseGuard);
    navigatingRef.current = false;
    setNavigating(false);
  };

  // Fold/Unfold handlers
  const handleHideReplies = useCallback(() => {
    (window as unknown as { __rizzomaUnfoldAllActive?: boolean }).__rizzomaUnfoldAllActive = false;
    dispatchInsertEvent('rizzoma:fold-all');
  }, []);

  const handleShowReplies = useCallback(() => {
    const win = window as unknown as { __rizzomaUnfoldAllActive?: boolean; __rizzomaUnfoldTimer?: ReturnType<typeof setTimeout> };
    win.__rizzomaUnfoldAllActive = true;
    if (win.__rizzomaUnfoldTimer) clearTimeout(win.__rizzomaUnfoldTimer);
    win.__rizzomaUnfoldTimer = setTimeout(() => {
      win.__rizzomaUnfoldAllActive = false;
    }, 600);
    dispatchInsertEvent('rizzoma:unfold-all');
  }, []);

  handleFollowGreenRef.current = handleFollowGreen;

  return (
    <div className="right-tools-panel">
      {/* User Avatar & Account Menu */}
      {user && (
        <div className="user-avatar-section" ref={userMenuRef}>
          <div
            className="user-avatar-small"
            title={user.email || user.name || 'User account'}
            onClick={() => setShowUserMenu(!showUserMenu)}
          >
            {user.avatar && !avatarFailed ? (
              <img
                src={user.avatar}
                alt={user.name || user.email}
                onError={(e) => {
                  setAvatarFailed(true);
                  (e.target as HTMLImageElement).style.display = 'none';
                  (e.target as HTMLImageElement).nextElementSibling?.classList.remove('hidden');
                }}
              />
            ) : null}
            <span className={`avatar-initials ${user.avatar && !avatarFailed ? 'hidden' : ''}`}>
              {getInitials(user.name, user.email)}
            </span>
          </div>

          {showUserMenu && (
            <div className="user-profile-menu">
              <div className="user-profile-info">
                <div className="user-profile-name">{user.name || 'User'}</div>
                <div className="user-profile-email">{user.email || ''}</div>
              </div>
              <div className="user-profile-divider" />
              <a href="/settings.html" className="user-profile-item">
                Settings
              </a>
              <div className="user-profile-version" data-testid="build-version" title={BUILD_SHA}
                style={{ padding: '4px 12px', fontSize: 11, opacity: 0.6 }}>Version {shortSha(BUILD_SHA)}</div>
              <button
                type="button"
                className="user-profile-item"
                onClick={async () => {
                  try {
                    await logoutCurrentSession();
                    window.location.reload();
                  } catch {
                    // Keep active session visible if server logout failed
                  }
                }}
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      )}

      {showShellAuth && <ShellAuthControls showIdentity={false} />}

      {/* Follow the Green - Next / Next Topic buttons */}
      {unreadCount === 0 && nextTopicAvailable ? (
        <button
          type="button"
          className="next-unread-blip next-topic-blip next-button"
          onClick={onNextTopic}
          title="Jump to next topic with unread blips"
        >
          <span>Next</span>
          <img src="/s/img/next_unread_button_icon.png" alt="" />
        </button>
      ) : (
        <button
          type="button"
          className={`next-unread-blip next-button ${unreadCount > 0 ? 'has-unread' : 'disabled'}`}
          onClick={handleFollowGreen}
          disabled={unreadCount === 0 || navigating}
          title={unreadCount > 0 ? `${unreadCount} unread - click to navigate` : 'No unread blips'}
        >
          <span>Next</span>
          <img src="/s/img/next_unread_button_icon.png" alt="" />
        </button>
      )}

      {/* Fold/Unfold controls */}
      <div className="fold-controls">
        <button
          type="button"
          className="hide-replies fold-btn"
          onClick={handleHideReplies}
          title="Hide replies (Ctrl+Shift+Up)"
        />
        <button
          type="button"
          className="show-replies fold-btn"
          onClick={handleShowReplies}
          title="Show replies (Ctrl+Shift+Down)"
        />
      </div>

      {/* View mode toggle */}
      <div className="view-toggle">
        <button
          type="button"
          className={`text-view view-btn ${viewMode === 'text' ? 'active' : ''}`}
          onClick={() => setViewMode('text')}
          title="Text view"
        >
          <span className="view-icon" />
          <span className="view-label">Text view</span>
        </button>
        <button
          type="button"
          className={`mindmap-view view-btn ${viewMode === 'mindmap' ? 'active' : ''}`}
          onClick={() => setViewMode('mindmap')}
          title="Mind map"
        >
          <span className="view-icon" />
          <span className="view-label">Mind map</span>
        </button>
      </div>

      {/* Display mode toggle (short/expanded view) - only visible in mindmap view */}
      {viewMode === 'mindmap' && (
        <div className="mindmap-view-switch-buttons">
          <button
            type="button"
            className={`mindmap-short-view ${displayMode === 'short' ? 'active' : ''}`}
            onClick={() => setDisplayMode('short')}
            title="Short view"
          >
            short
          </button>
          <button
            type="button"
            className={`mindmap-long-view ${displayMode === 'expanded' ? 'active' : ''}`}
            onClick={() => setDisplayMode('expanded')}
            title="Expanded view"
          >
            expanded
          </button>
        </div>
      )}

      {/* Active blip controls - visible when editing or when an editable blip is active */}
      {isAuthed && (isEditMode || isBlipActiveEditable) && (
        <div className="active-blip-controls">
          <button
            type="button"
            className="active-blip-control insert-reply"
            onMouseDown={e => e.preventDefault()}
            onClick={handleInsertReply}
            title="Insert reply (Ctrl+Enter)"
          />
          <button
            type="button"
            className="active-blip-control insert-mention"
            onMouseDown={e => e.preventDefault()}
            onClick={handleInsertMention}
            title="Insert mention (@)"
          />
          <button
            type="button"
            className="active-blip-control insert-task"
            onMouseDown={e => e.preventDefault()}
            onClick={handleInsertTask}
            title="Insert task (~)"
          />
          <button
            type="button"
            className="active-blip-control insert-tag"
            onMouseDown={e => e.preventDefault()}
            onClick={handleInsertTag}
            title="Insert tag (#)"
          />
          <div className="insert-gadget-container">
            <button
              type="button"
              className="active-blip-control insert-gadget"
              onMouseDown={e => e.preventDefault()}
              onClick={handleInsertGadget}
              title="Insert gadget"
              data-testid="right-tools-insert-gadget"
            >
              <div className="gadget-logo" />
              <span>Gadgets</span>
            </button>
            {showGadgetPalette && (
              <GadgetPalette
                onSelect={handleGadgetSelect}
                onClose={() => setShowGadgetPalette(false)}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
