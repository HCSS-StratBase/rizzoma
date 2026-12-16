import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { api, ensureCsrf } from '../lib/api';
import { beginChildTypeahead, cancelChildTypeahead, flushChildTypeahead } from '../lib/inlineChildTypeahead';
import { isSafeRichUrl, sanitizeRichHtml } from '../lib/sanitizeRichHtml';
import { insertGadget } from '../gadgets/insert';
import type { GadgetInsertDetail } from '../gadgets/types';
import { toast } from './Toast';
import { InviteModal } from './InviteModal';
import { ShareModal } from './ShareModal';
import { ThemeToggle } from './ThemeToggle';
import ExportModal from './ExportModal';
import { getInviteProblem } from '../lib/fragmentSecrets';
import ExportMultipleModal from './ExportMultipleModal';
import { WavePlaybackModal } from './WavePlaybackModal';
import { MindMapView } from './MindMapView';
import './RizzomaTopicDetail.css';
import type { WaveUnreadState } from '../hooks/useWaveUnread';
import { RizzomaBlip, ACTIVE_BLIP_CLAIM_EVENT, formatRizzomaDate, type BlipData, type BlipContributor } from './blip/RizzomaBlip';
import { BlipMenu } from './blip/BlipMenu';
import { injectInlineMarkers } from './blip/inlineMarkers';
import { useEditor, EditorContent } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { getEditorExtensions, defaultEditorProps } from './editor/EditorConfig';
import { EDIT_MODE_EVENT, INSERT_EVENTS } from './RightToolsPanel';
import { useCollaboration } from './editor/useCollaboration';
import { yjsDocManager } from './editor/YjsDocumentManager';
import { FEATURES } from '@shared/featureFlags';
import { NativeWaveView, type NativeWaveEditController } from './native/NativeWaveView';
import { buildNativeContentLookup, type NativeBlipInput } from '@client/native/content-lookup';
import { ActiveBlipProvider, EditSurfaceActiveBridge } from './blip/ActiveBlipContext';
import { useAuthenticatedCollaborationUser } from './editor/useAuthenticatedCollaborationUser';
import { useAuth } from '../hooks/useAuth';
import { requestTaskCompletionHydration } from './editor/extensions/TaskWidget';
import { collectBlipPages } from '../lib/blipPagination';
import { subscribeBlipEvents, subscribeTopicDetail } from '../lib/socket';
import { collaborationProjectionHeaders } from '../lib/collaborationProjection';
import {
  EMPTY_BLB_HTML,
  ensureTopicBlbHtml,
  plainTextToBlbHtml,
} from '@shared/blbContent';
import { isBlankPlaceholderOverwrite } from '@shared/topicProjectionGuard';
import {
  currentTopicEditorTitle,
  needsBlbSeedProjection,
  normalizeBlbEditorDocument,
  seedEmptyBlbYdoc,
  selectionIsInTopicHeading,
  setBlbEditorBaseline,
} from './editor/blbEditorInvariant';
import { isCanonicalBlbDocument } from './editor/extensions/BlipKeyboardShortcuts';
import { readCreatedBlip } from '../lib/blipCreateResponse';
import { nextInlineChildHandoffAction } from '../lib/inlineChildHandoff';
import {
  createLocalWrites,
  forgetBlip,
  overlayLocalBlips,
  overlayLocalTopic,
  recordCreatedBlip,
  recordSavedBlipContent,
  recordSavedTopic,
  type LocalWrites,
} from '../lib/topicLoadReconcile';
import { contributorsForAuthor } from '../lib/blipContributors';
import { glueThreadMarkersHtml } from '../lib/threadMarkerGlue';


// Global state to track loading per topic to prevent infinite loops
// Uses window property to persist across Vite HMR reloads
const LOAD_THROTTLE_MS = 5000; // Minimum time between loads
const SOCKET_COOLDOWN_MS = 10000; // Cooldown period after load to ignore socket events

export function shouldThrottleSocketTopicLoad({
  force,
  fromSocket,
  lastCompleteTime,
  now,
}: {
  force: boolean;
  fromSocket: boolean;
  lastCompleteTime: number;
  now: number;
}): boolean {
  return !force
    && fromSocket
    && lastCompleteTime > 0
    && now - lastCompleteTime < SOCKET_COOLDOWN_MS;
}

type LoadingState = { isLoading: boolean; lastLoadTime: number; lastCompleteTime: number };

function asReadOnlyBlip(blip: BlipData): BlipData {
  return {
    ...blip,
    permissions: { canRead: true, canEdit: false, canComment: false },
    childBlips: blip.childBlips?.map(asReadOnlyBlip),
  };
}
declare global {
  interface Window {
    __rizzomaLoadingState?: Map<string, LoadingState>;
  }
}

function getLoadingState(): Map<string, LoadingState> {
  if (typeof window !== 'undefined') {
    if (!window.__rizzomaLoadingState) {
      window.__rizzomaLoadingState = new Map();
    }
    return window.__rizzomaLoadingState;
  }
  // Fallback for SSR (shouldn't happen)
  return new Map();
}

function getPerfBlipLimit(): number | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash || '';
  const query = hash.split('?')[1] || '';
  const params = new URLSearchParams(query);
  if (!params.has('perf')) return null;
  const rawLimit = Number(params.get('perfLimit') || '');
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 2000;
  return Math.max(500, Math.min(limit, 5000));
}

function getPerfRenderMode(): 'lite' | 'full' | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash || '';
  const query = hash.split('?')[1] || '';
  const params = new URLSearchParams(query);
  if (!params.has('perf')) return null;
  const mode = params.get('perfRender');
  return mode === 'lite' ? 'lite' : 'full';
}

/** The blip to show in the full topic, from #/topic/<id>?focus=<blipId> ("Open full topic" in the blip view). */
export function readFocusParam(hash: string = typeof window === 'undefined' ? '' : window.location.hash || ''): string | null {
  const query = hash.split('?')[1] || '';
  const v = new URLSearchParams(query).get('focus');
  return v ? v : null;
}

/** Link that opens the whole topic at one blip. */
export function fullTopicAtBlipHash(topicId: string, blipId: string): string {
  return `#/topic/${topicId}?focus=${encodeURIComponent(blipId)}`;
}

type TopicFull = {
  id: string;
  title: string;
  content?: string;
  createdAt: number;
  updatedAt: number;
  /** imported topics: the root blip's own last edit in the original (topic.updatedAt is the latest activity) */
  rootUpdatedAt?: number;
  yjsGeneration?: number;
  authorId: string;
  authorName: string;
  authorAvatar?: string;
  permissions?: {
    role: 'outsider' | 'viewer' | 'commenter' | 'editor' | 'owner';
    canRead: boolean;
    canComment: boolean;
    canEdit: boolean;
    canManage: boolean;
  };
};

export type Participant = {
  id: string;
  userId: string;
  email?: string;
  name?: string;
  avatar?: string;
  role: 'owner' | 'editor' | 'commenter' | 'viewer';
  status: 'pending' | 'accepted' | 'declined';
  invitedAt: number;
  acceptedAt?: number;
};

function getTopicAvatarInitials(name?: string, email?: string): string {
  const source = name?.trim() || email?.split('@')[0]?.trim() || 'U';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function TopicAvatar({
  participant,
  authorName,
  small = false,
  style,
}: {
  participant?: Participant;
  authorName?: string;
  small?: boolean;
  style?: CSSProperties;
}) {
  const label = participant?.name || participant?.email || authorName || 'Author';
  const initials = getTopicAvatarInitials(participant?.name || authorName, participant?.email);
  const avatar = participant?.avatar && isSafeRichUrl(participant.avatar, 'src') ? participant.avatar : undefined;
  const roleClass = participant?.role === 'owner' ? 'owner' : '';
  const pendingClass = participant?.status === 'pending' ? 'pending' : '';
  const className = `${small ? 'topic-avatar-small' : 'participant-avatar'} ${roleClass} ${pendingClass}`.trim();

  const [card, setCard] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!card) return undefined;
    const close = () => setCard(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', onKey); };
  }, [card]);

  return (
    <span
      className={`${className} fallback`}
      style={{ ...style, cursor: 'pointer' }}
      title={`${label}${participant?.role === 'owner' ? ' (owner)' : ''}${participant?.status === 'pending' ? ' (invited)' : ''}`}
      aria-label={label}
      data-testid="user-avatar"
      onClick={(event) => {
        // The original opens a small user card (avatar, name, e-mail) on a click on a person's avatar (popup/user_popup).
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        setCard({ x: Math.max(8, Math.min(rect.left, window.innerWidth - 280)), y: rect.bottom + 6 });
      }}
    >
      {card && createPortal(
        <div className="user-card" data-testid="user-card" role="dialog" aria-label={`${label} details`} style={{ left: card.x, top: card.y }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="user-card-avatar">{avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" /> : <span>{initials}</span>}</div>
          <div className="user-card-text">
            <div className="user-card-name">{participant?.name || authorName || label}</div>
            {participant?.email ? <div className="user-card-email">{participant.email}</div> : null}
            {participant?.role ? <div className="user-card-role">{participant.role === 'owner' ? 'Owner' : participant.role}{participant?.status === 'pending' ? ' (invited)' : ''}</div> : null}
          </div>
        </div>,
        document.body,
      )}
      <span className="topic-avatar-initials">{initials}</span>
      {avatar && (
        <img
          className="topic-avatar-image"
          src={avatar}
          alt=""
          referrerPolicy="no-referrer"
          onError={(event) => { event.currentTarget.style.display = 'none'; }}
        />
      )}
    </span>
  );
}

function extractTags(html: string): string[] {
  const plainText = html.replace(/<[^>]+>/g, ' ');
  const matches = plainText.match(/#[\w-]+/g) || [];
  return Array.from(new Set(matches));
}

/**
 * Extract title from HTML content (BLB: title is first line with H1/bold styling)
 * Priority: H1 content > first paragraph > first text content
 */
function extractTitleFromContent(html: string): string {
  if (!html || typeof window === 'undefined') {
    // SSR fallback
    const h1Match = html?.match(/<h1[^>]*>(.*?)<\/h1>/i);
    if (h1Match) return h1Match[1].replace(/<[^>]+>/g, '').trim();
    const pMatch = html?.match(/<p[^>]*>(.*?)<\/p>/i);
    if (pMatch) return pMatch[1].replace(/<[^>]+>/g, '').trim();
    return html?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().split('\n')[0] || '';
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  // Try H1 first
  const h1 = tpl.content.querySelector('h1');
  if (h1?.textContent?.trim()) {
    return h1.textContent.trim();
  }

  // Try first paragraph
  const p = tpl.content.querySelector('p');
  if (p?.textContent?.trim()) {
    return p.textContent.trim();
  }

  // Fallback to first line of text content
  const text = tpl.content.textContent || '';
  return text.trim().split('\n')[0] || '';
}

type RizzomaTopicDetailProps = {
  id: string;
  blipPath?: string | null;
  isAuthed?: boolean;
  unreadState?: WaveUnreadState | null;
};

/**
 * Topic data, editors, participants, and drafts are all owner-scoped. Key the
 * stateful implementation here as well as at the app shell so alternate
 * entry-points and tests cannot accidentally carry a private A-owned tree into
 * a B-owned render.
 */
export function RizzomaTopicDetail(props: RizzomaTopicDetailProps) {
  const { user } = useAuth();
  const ownerKey = user?.id
    ? `authenticated:${user.id}`
    : props.isAuthed
      ? 'authenticated:unresolved'
      : 'anonymous';
  return (
    <RizzomaTopicDetailState
      key={`${ownerKey}:${props.id}`}
      {...props}
      accessOwnerKey={ownerKey}
    />
  );
}

function RizzomaTopicDetailState({
  id,
  blipPath = null,
  isAuthed = false,
  unreadState,
  accessOwnerKey,
}: RizzomaTopicDetailProps & { accessOwnerKey: string }) {
  const collaborationUser = useAuthenticatedCollaborationUser();
  const perfRenderMode = getPerfRenderMode();
  const isPerfLite = perfRenderMode === 'lite';
  const loadingStateKey = `${accessOwnerKey}:${id}`;
  const [topic, setTopic] = useState<TopicFull | null>(null);
  const [blips, setBlips] = useState<BlipData[]>([]);
  const [allBlipsMap, setAllBlipsMap] = useState<Map<string, BlipData>>(new Map());
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Server permissions are authoritative. Keep controls and collaboration
  // disabled until the access-checked topic response has arrived.
  const topicCanRead = topic?.permissions?.canRead ?? false;
  const topicCanComment = topic?.permissions?.canComment ?? false;
  const topicCanEdit = topic?.permissions?.canEdit ?? false;
  const topicCanManage = topic?.permissions?.canManage ?? false;

  // BLB: Ref to store newly created blips for immediate access (avoids race condition with state updates)
  const pendingBlipsRef = useRef<Map<string, BlipData>>(new Map());
  // What THIS tab wrote itself (created blips, saved bodies, saved topic) and when. A reload that was
  // requested before such a write and answered after it must not undo it (see lib/topicLoadReconcile.ts).
  const localWritesRef = useRef<LocalWrites>(createLocalWrites());
  // Out-of-order guard: a reload answered after a later-started reload was already applied is older.
  const loadSeqRef = useRef(0);
  // Same for the topic's own saves: a save that finishes after a later-sent save must not become "the last save".
  const topicSaveSeqRef = useRef(0);
  const topicAppliedSaveSeqRef = useRef(0);
  const appliedLoadSeqRef = useRef(0);

  // Subblip navigation state (BLB: when viewing a subblip as root)
  const [currentSubblip, setCurrentSubblip] = useState<BlipData | null>(null);
  const [busy, setBusy] = useState(false);
  const [expandedBlips, setExpandedBlips] = useState<Set<string>>(new Set());
  const [newBlipContent, setNewBlipContent] = useState('');
  // Topic gear menu state (collab toolbar)
  const [showGearMenu, setShowGearMenu] = useState(false);
  // Topic gear menu state (edit toolbar)
  const [showEditGearMenu, setShowEditGearMenu] = useState(false);
  const [isFollowing, setIsFollowing] = useState(false);
  const gearMenuRef = useRef<HTMLDivElement>(null);
  const editGearMenuRef = useRef<HTMLDivElement>(null);

  // Modal states
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [, setInviteProblemTick] = useState(0);
  useEffect(() => {
    const bump = () => setInviteProblemTick((n) => n + 1);
    window.addEventListener('rizzoma:invite-problem', bump);
    return () => window.removeEventListener('rizzoma:invite-problem', bump);
  }, []);
  const [showExportMultiple, setShowExportMultiple] = useState(false);
  const [showWavePlayback, setShowWavePlayback] = useState(false);
  const [showCommentsPanel, setShowCommentsPanel] = useState(true);
  const [topicViewMode, setTopicViewMode] = useState<'text' | 'mindmap'>('text');
  const [mindmapDisplayMode, setMindmapDisplayMode] = useState<'short' | 'expanded'>('short');

  useEffect(() => {
    const onViewModeChange = (e: Event) => {
      const detail = (e as CustomEvent<{ viewMode?: 'text' | 'mindmap'; displayMode?: 'short' | 'expanded' }>).detail;
      if (detail?.viewMode) setTopicViewMode(detail.viewMode);
      if (detail?.displayMode) setMindmapDisplayMode(detail.displayMode);
    };
    window.addEventListener('rizzoma:view-mode-change', onViewModeChange);
    return () => window.removeEventListener('rizzoma:view-mode-change', onViewModeChange);
  }, []);

  // View-mode host bridge for sandboxed app-frame gadgets (Kanban, Planner, Focus, Notes).
  useEffect(() => {
    const handleGadgetMessage = (event: MessageEvent) => {
      if (event.origin !== 'null') return;
      const payload = event.data;
      if (!payload || typeof payload !== 'object' || payload.scope !== 'rizzoma-gadget') return;

      const sourceWin = event.source as Window | null;
      if (!sourceWin) return;

      // Ignore frames already managed by an active TipTap SandboxAppGadgetView
      const figures = Array.from(document.querySelectorAll('figure[data-gadget-type="app-frame"]'));
      const matchedFigure = figures.find((fig) => {
        if (fig.closest('.app-frame-live-state')) return false;
        const frame = fig.querySelector('iframe');
        return frame?.contentWindow === sourceWin;
      });
      if (!matchedFigure) return;

      const reply = (response: Record<string, unknown>) => {
        sourceWin.postMessage(
          { scope: 'rizzoma-gadget', requestId: payload.requestId, ...response },
          '*'
        );
      };

      if (payload.type === 'host.getNodeData') {
        let parsed: Record<string, unknown> | null = null;
        const raw = matchedFigure.getAttribute('data-app-data');
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = null;
          }
        }
        reply({ type: 'host.response', data: parsed });
        return;
      }

      if (payload.type === 'host.getUserContext') {
        reply({
          type: 'host.response',
          data: { userId: collaborationUser?.name || 'viewer', canEdit: false },
        });
        return;
      }

      if (payload.type === 'host.resize') {
        const nextHeight = String(Math.min(1_600, Math.max(120, Number(payload.height || 0))));
        const frame = matchedFigure.querySelector('iframe');
        if (frame instanceof HTMLIFrameElement) {
          frame.style.height = `${nextHeight}px`;
        }
        reply({ type: 'host.response', data: { height: nextHeight } });
      }
    };
    window.addEventListener('message', handleGadgetMessage);
    return () => window.removeEventListener('message', handleGadgetMessage);
  }, [collaborationUser?.name]);

  useEffect(() => {
    if (isAuthed) return;
    setShowInviteModal(false);
    setShowShareModal(false);
    setShowGearMenu(false);
    setShowEditGearMenu(false);
  }, [isAuthed]);

  // Topic content editing state (BLB: topic is meta-blip, title is first line)
  const [isEditingTopic, setIsEditingTopic] = useState(false);
  const [isNativeEditing, setIsNativeEditing] = useState(false);
  const nativeEditControllerRef = useRef<NativeWaveEditController | null>(null);
  const isEditingTopicRef = useRef(isEditingTopic);
  isEditingTopicRef.current = isEditingTopic;
  const [topicContent, setTopicContent] = useState('');
  const topicSaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topicProjectionActiveRef = useRef(true);
  const lastSavedContentRef = useRef<string>('');
  const topicYjsGeneration = topic?.yjsGeneration ?? 0;
  const topicProjectionIdentity = `${id}:${topicYjsGeneration}`;
  const topicProjectionIdentityRef = useRef(topicProjectionIdentity);
  if (topicProjectionIdentityRef.current !== topicProjectionIdentity) {
    topicProjectionIdentityRef.current = topicProjectionIdentity;
  }
  const autoSaveTopicContentRef = useRef<(
    content: string,
    attempt?: number,
    force?: boolean,
  ) => Promise<void>>(async () => {});

  // Ref-based callback for creating inline child blips
  // Using a ref so the TipTap extension always gets the latest version
  const createInlineChildBlipRef = useRef<((anchorPosition: number) => Promise<void>) | null>(null);
  // Ref to hold the editor instance (avoids stale closures in callbacks)
  const topicEditorRef = useRef<Editor | null>(null);
  const topicTitleRef = useRef(topic?.title || 'Untitled');
  topicTitleRef.current = topic?.title || 'Untitled';
  // Latest loaded topic, for the blank-placeholder overwrite guard (incident 2026-11-16).
  const topicStoredRef = useRef(topic);
  topicStoredRef.current = topic;
  const topicBlbNormalizationPendingRef = useRef(false);

  // Stable callback wrapper that delegates to the ref
  const stableCreateInlineChildBlip = useCallback((anchorPosition: number) => {
    if (createInlineChildBlipRef.current) {
      createInlineChildBlipRef.current(anchorPosition);
    }
  }, []);

  // --- Real-time collaboration for topic root blip ---
  // RizzomaBlip skips collab for topic root (isTopicRoot), so this is the sole owner.
  const topicCollabEnabled = !!(FEATURES.REALTIME_COLLAB && FEATURES.LIVE_CURSORS && topicCanEdit);
  const topicYdoc = useMemo(
    () => topicCollabEnabled
      ? yjsDocManager.getDocument(id, collaborationUser?.id, topicYjsGeneration)
      : undefined,
    [collaborationUser?.id, id, topicCollabEnabled, topicYjsGeneration]
  );
  const topicCollabProvider = useCollaboration(
    topicYdoc,
    id,
    topicCollabEnabled,
    collaborationUser,
    topicYjsGeneration,
  );
  const topicCollabActive = topicCollabEnabled && !!topicYdoc && !!topicCollabProvider;
  const [syncedTopicCollabProvider, setSyncedTopicCollabProvider] = useState(
    topicCollabProvider?.synced ? topicCollabProvider : null,
  );
  const topicCollabReady = !topicCollabActive
    || Boolean(topicCollabProvider?.mutationReady && syncedTopicCollabProvider === topicCollabProvider);
  const topicCollabActiveRef = useRef(topicCollabActive);
  const topicCollabProviderRef = useRef(topicCollabProvider);
  topicCollabActiveRef.current = topicCollabActive;
  topicCollabProviderRef.current = topicCollabProvider;

  useEffect(() => {
    if (!topicCollabActive || !topicCollabProvider) {
      setSyncedTopicCollabProvider(null);
      return;
    }
    return topicCollabProvider.onSyncStateChange((synced) => {
      setSyncedTopicCollabProvider(synced ? topicCollabProvider : null);
    });
  }, [topicCollabActive, topicCollabProvider]);

  const canMutateTopicEditorNow = useCallback(() => {
    const editor = topicEditorRef.current;
    if (!isEditingTopicRef.current || !editor || (editor as any).isDestroyed) return false;
    if (!topicCollabActiveRef.current) return true;
    return Boolean(topicCollabProviderRef.current?.mutationReady);
  }, []);
  const seedingTopicYdocRef = useRef(false);
  // The provider whose Y.Doc is known to hold the topic: either the server
  // sync delivered state, or this client seeded it from the saved HTML.
  // Until then the editor shows an empty document that must never be
  // normalized or projected back over the stored content.
  const topicYdocReadyForProviderRef = useRef<unknown>(null);
  const acceptedEditorRoster = participants
    .filter((participant) => participant.status === 'accepted' || !participant.status)
    .filter((participant) => !participant.userId.startsWith('invite:'))
    .map((participant) => ({
      id: participant.userId,
      label: participant.name || participant.email || participant.userId,
      email: participant.email,
    }));
  const topicRosterKey = acceptedEditorRoster.map((participant) => `${participant.id}:${participant.label}`).join('|');

  // TipTap editor for topic content (meta-blip editing)
  const useTopicEditorWithDeps = useEditor as unknown as (
    options: Parameters<typeof useEditor>[0],
    deps: unknown[],
  ) => Editor | null;
  const topicEditor = useTopicEditorWithDeps({
    extensions: getEditorExtensions(
      topicCollabActive ? topicYdoc : undefined,
      topicCollabActive ? topicCollabProvider : undefined,
      {
        waveId: id,
        isTopicRoot: true,
        onCreateInlineChildBlip: stableCreateInlineChildBlip,
        currentUser: collaborationUser ? { id: collaborationUser.id, label: collaborationUser.name } : null,
        participants: acceptedEditorRoster,
      }
    ),
    // Collaboration must begin from the server Y.Doc alone. Supplying even an
    // empty local document here can be normalized before sync and then merged
    // beside the authoritative snapshot as a second H1+UL root.
    content: topicCollabActive ? undefined : '',
    editable: false,
    editorProps: defaultEditorProps,
    onUpdate: ({ editor }: { editor: Editor }) => {
      // Skip auto-save during Y.Doc seeding
      if (seedingTopicYdocRef.current) return;
      if (topicBlbNormalizationPendingRef.current) return;
      if (topicCollabActive && !topicCollabProvider?.synced) return;
      // An unseeded Y.Doc is empty, not authoritative. Normalizing and
      // saving it would replace the stored topic with an empty body.
      if (topicCollabActive && topicYdocReadyForProviderRef.current !== topicCollabProvider) return;

      const html = editor.getHTML();
      if (!isCanonicalBlbDocument(editor.state.doc, true)) {
        topicBlbNormalizationPendingRef.current = true;
        queueMicrotask(() => {
          if ((editor as any).isDestroyed) {
            topicBlbNormalizationPendingRef.current = false;
            return;
          }
          const repairTitle = currentTopicEditorTitle(editor, topicTitleRef.current);
          const repaired = normalizeBlbEditorDocument(editor, {
            kind: 'topic',
            title: repairTitle,
          }).html;
          topicBlbNormalizationPendingRef.current = false;
          setTopicContent(repaired);
          if (topicSaveTimeoutRef.current) clearTimeout(topicSaveTimeoutRef.current);
          topicSaveTimeoutRef.current = setTimeout(() => {
            // A nonempty invalid collaborative snapshot needs a forced Couch
            // materialization; local equality may reflect only lazy rendering.
            void autoSaveTopicContent(repaired, 0, true);
          }, 300);
        });
        return;
      }
      setTopicContent(html);

      // Materialize both local and remote convergence. The callback reads the
      // latest editor HTML and full-state Yjs digest when the timer fires, and the
      // server rejects a projection that raced a newer CRDT update.
      if (topicSaveTimeoutRef.current) {
        clearTimeout(topicSaveTimeoutRef.current);
      }
      topicSaveTimeoutRef.current = setTimeout(() => {
        const latestHtml = topicEditorRef.current?.getHTML() || html;
        void autoSaveTopicContent(latestHtml);
      }, 300);
    },
  }, [id, topicCollabActive, topicYdoc, topicCollabProvider, stableCreateInlineChildBlip, collaborationUser?.id, collaborationUser?.name, topicRosterKey]);

  // Keep editor ref updated for use in callbacks
  topicEditorRef.current = topicEditor;

  // Track if we've set initial content for current edit session
  const hasSetInitialContentRef = useRef(false);

  // Reset the ref when exiting edit mode
  useEffect(() => {
    if (!isEditingTopic) {
      hasSetInitialContentRef.current = false;
    }
  }, [isEditingTopic]);

  // Notify RightToolsPanel of edit mode changes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(EDIT_MODE_EVENT, {
      detail: { isEditing: isEditingTopic && topicCollabReady, blipId: id },
    }));
  }, [id, isEditingTopic, topicCollabReady]);

  // Connectivity is folded into `isAuthed` by RizzomaLayout. If it drops
  // while this editor is active, freeze the surface without issuing a REST
  // save. The Y.Doc/provider retains and retries any acknowledged-pending
  // local state after the authorized reconnect.
  useEffect(() => {
    if (isAuthed || !isEditingTopic) return;
    if (topicSaveTimeoutRef.current) {
      clearTimeout(topicSaveTimeoutRef.current);
      topicSaveTimeoutRef.current = null;
    }
    setIsEditingTopic(false);
    topicEditor?.setEditable(false);
  }, [isAuthed, isEditingTopic, topicEditor]);

  // Handle insert events from RightToolsPanel when topic editor is active
  useEffect(() => {
    if (!isEditingTopic || !topicEditor || !topicCollabReady) return;

    // Helper: insert trigger char with space prefix if needed (suggestion plugins require allowedPrefixes=[' '])
    const insertTrigger = (char: string) => {
      if (!canMutateTopicEditorNow()) return;
      topicEditor.commands['focus']();
      const { from } = topicEditor.state.selection;
      const $from = topicEditor.state.doc.resolve(from);
      const charBefore = from > $from.start() ? topicEditor.state.doc.textBetween(from - 1, from) : '';
      const prefix = charBefore && charBefore !== ' ' ? ' ' : '';
      document.execCommand('insertText', false, prefix + char);
    };
    const handleInsertMention = () => insertTrigger('@');
    const handleInsertTask = () => insertTrigger('~');
    const handleInsertTag = () => insertTrigger('#');
    const handleInsertReply = () => {
      if (!canMutateTopicEditorNow()) return;
      const { from } = topicEditor.state.selection;
      createInlineChildBlipRef.current?.(from);
    };
    const handleInsertGadget = (e: Event) => {
      if (!canMutateTopicEditorNow()) return;
      const detail = (e as CustomEvent<GadgetInsertDetail>).detail;
      try {
        insertGadget(topicEditor as any, detail || null);
      } catch (error) {
        toast(error instanceof Error ? error.message : 'Invalid gadget source', 'error');
      }
    };

    window.addEventListener(INSERT_EVENTS.MENTION, handleInsertMention);
    window.addEventListener(INSERT_EVENTS.TASK, handleInsertTask);
    window.addEventListener(INSERT_EVENTS.TAG, handleInsertTag);
    window.addEventListener(INSERT_EVENTS.REPLY, handleInsertReply);
    window.addEventListener(INSERT_EVENTS.GADGET, handleInsertGadget);
    return () => {
      window.removeEventListener(INSERT_EVENTS.MENTION, handleInsertMention);
      window.removeEventListener(INSERT_EVENTS.TASK, handleInsertTask);
      window.removeEventListener(INSERT_EVENTS.TAG, handleInsertTag);
      window.removeEventListener(INSERT_EVENTS.REPLY, handleInsertReply);
      window.removeEventListener(INSERT_EVENTS.GADGET, handleInsertGadget);
    };
  }, [canMutateTopicEditorNow, isEditingTopic, topicCollabReady, topicEditor]);

  // Seed the topic Y.Doc after the server sync in EVERY mode, as RizzomaBlip
  // does for child blips. Previously this happened only on entering edit mode,
  // so a reader with edit rights opened an empty Y.Doc and its onUpdate
  // normalized and saved that empty document over the stored topic.
  useEffect(() => {
    if (!topicEditor || (topicEditor as any).isDestroyed) return;
    if (!topicCollabActive || !topicYdoc || !topicCollabProvider) return;
    if (topicYdocReadyForProviderRef.current === topicCollabProvider) return;
    let disposed = false;
    const trySeed = () => {
      if (disposed || (topicEditor as any).isDestroyed) return;
      if (topicYdocReadyForProviderRef.current === topicCollabProvider) return;
      if (topicYdoc.getXmlFragment('default').length > 0) {
        topicYdocReadyForProviderRef.current = topicCollabProvider;
        return;
      }
      // Only the client granted seed authority may seed; others wait for
      // that client's Y.js update, which makes the fragment non-empty.
      if (!topicCollabProvider.shouldSeed) return;
      const durableSeedContent = sanitizeRichHtml(
        topicCollabProvider.seedContent ?? topic?.content ?? topicContent ?? '',
      );
      const authoritativeSeed = sanitizeRichHtml(ensureTopicBlbHtml(
        topicTitleRef.current,
        durableSeedContent,
      ));
      const needsMigration = needsBlbSeedProjection(durableSeedContent, authoritativeSeed);
      seedingTopicYdocRef.current = true;
      try {
        seedEmptyBlbYdoc(topicEditor, topicYdoc, authoritativeSeed);
      } finally {
        seedingTopicYdocRef.current = false;
      }
      topicYdocReadyForProviderRef.current = topicCollabProvider;
      setTopicContent(authoritativeSeed);
      if (needsMigration) {
        if (topicSaveTimeoutRef.current) clearTimeout(topicSaveTimeoutRef.current);
        // Seeding suppresses onUpdate; explicitly migrate only a changed
        // canonical shared document through the digest-backed projection.
        topicSaveTimeoutRef.current = setTimeout(() => {
          void autoSaveTopicContentRef.current(authoritativeSeed, 0, true);
        }, 0);
      }
    };
    if (topicCollabProvider.synced) {
      trySeed();
    } else {
      topicCollabProvider.onSynced(trySeed);
    }
    // A non-authority client becomes ready when the seeding client's update
    // arrives and fills the fragment.
    const fragment = topicYdoc.getXmlFragment('default');
    const onFragmentChange = () => {
      if (!disposed && fragment.length > 0 && topicYdocReadyForProviderRef.current !== topicCollabProvider) {
        topicYdocReadyForProviderRef.current = topicCollabProvider;
      }
    };
    fragment.observe(onFragmentChange);
    return () => {
      disposed = true;
      fragment.unobserve(onFragmentChange);
    };
  }, [topicEditor, topicCollabActive, topicYdoc, topicCollabProvider, topic?.content, topicContent]);

  // Sync editor content and editable state when entering edit mode.
  // With Collaboration, wait for server sync before seeding — only seed if Y.Doc is empty.
  useEffect(() => {
    if (topicEditor && isEditingTopic && topicContent && !hasSetInitialContentRef.current) {
      const setContentAndFocus = () => {
        if ((topicEditor as any).isDestroyed || !canMutateTopicEditorNow()) return;
        topicEditor.setEditable(true);
        setTimeout(() => {
          if (canMutateTopicEditorNow()) topicEditor.commands['focus']('end');
        }, 50);
      };

      if (topicCollabActive && topicYdoc && topicCollabProvider) {
        // Collab: wait for server sync, only seed if Y.Doc fragment is empty
        hasSetInitialContentRef.current = true;
        // Seeding is owned by the mode-independent seed effect above.
        topicCollabProvider.onSynced(() => {
          if ((topicEditor as any).isDestroyed) return;
          setContentAndFocus();
        });
      } else {
        // No collab: set content directly
        hasSetInitialContentRef.current = true;
        setBlbEditorBaseline(topicEditor, sanitizeRichHtml(ensureTopicBlbHtml(
          topicTitleRef.current,
          topicContent,
        )));
        setContentAndFocus();
      }
    } else if (topicEditor && !isEditingTopic) {
      topicEditor.setEditable(false);
    }
  }, [canMutateTopicEditorNow, topicEditor, isEditingTopic, topicContent, topic?.content, topicCollabActive, topicYdoc, topicCollabProvider]);

  useEffect(() => {
    if (!topicEditor || (topicEditor as any).isDestroyed) return;
    const editable = isEditingTopic && topicCollabReady;
    topicEditor.setEditable(editable);
  }, [isEditingTopic, topicCollabReady, topicEditor]);

  // Use refs to avoid dependency issues in callbacks
  const unreadStateRef = useRef(unreadState);
  const isAuthedRef = useRef(isAuthed);
  useEffect(() => { unreadStateRef.current = unreadState; }, [unreadState]);
  useEffect(() => { isAuthedRef.current = isAuthed; }, [isAuthed]);

  // BLB: Sync unread state into blip tree when unread set changes
  useEffect(() => {
    if (!unreadState?.unreadSet || blips.length === 0) return;
    const unreadSet = unreadState.unreadSet;
    const greenSet = unreadState.greenSet ?? unreadSet;
    let changed = false;

    const updateBlip = (blip: BlipData): BlipData => {
      const nextRead = !unreadSet.has(blip.id);
      // Green while folded when this blip is read but anything beneath it, however deep, is unread.
      const nextBeneath = nextRead && greenSet.has(blip.id);
      const nextChildren = blip.childBlips?.map(updateBlip) ?? [];
      const childChanged = nextChildren.some((child, idx) => child !== blip.childBlips?.[idx]);
      if (blip.isRead !== nextRead || !!blip.hasUnreadBeneath !== nextBeneath || childChanged) {
        changed = true;
        return { ...blip, isRead: nextRead, hasUnreadBeneath: nextBeneath, childBlips: nextChildren };
      }
      return blip;
    };

    const nextBlips = blips.map(updateBlip);
    if (!changed) return;

    const nextMap = new Map(allBlipsMap);
    nextBlips.forEach((root) => {
      const walk = (node: BlipData) => {
        nextMap.set(node.id, node);
        node.childBlips?.forEach(walk);
      };
      walk(root);
    });
    setBlips(nextBlips);
    setAllBlipsMap(nextMap);
  }, [unreadState?.version, blips, allBlipsMap]);

  const clearLoadedTopicState = useCallback(() => {
    if (topicSaveTimeoutRef.current) {
      clearTimeout(topicSaveTimeoutRef.current);
      topicSaveTimeoutRef.current = null;
    }
    const mountedEditor = topicEditorRef.current;
    if (mountedEditor && !mountedEditor.isDestroyed) {
      mountedEditor.setEditable(false);
    }
    pendingBlipsRef.current.clear();
    lastSavedContentRef.current = '';
    setTopic(null);
    setBlips([]);
    setAllBlipsMap(new Map());
    setParticipants([]);
    setCurrentSubblip(null);
    setExpandedBlips(new Set());
    setNewBlipContent('');
    setTopicContent('');
    setIsEditingTopic(false);
    setShowInviteModal(false);
    setShowShareModal(false);
    setShowExportModal(false);
    setShowWavePlayback(false);
    setShowGearMenu(false);
    setShowEditGearMenu(false);
  }, []);

  // Loading/throttle state is owner-partitioned. An in-flight request from A
  // must never suppress B's first access-checked request for the same topic.
  useEffect(() => {
    const loadingState = getLoadingState();
    if (!loadingState.has(loadingStateKey)) {
      loadingState.set(loadingStateKey, { isLoading: false, lastLoadTime: 0, lastCompleteTime: 0 });
    }
  }, [loadingStateKey]);

  /** one automatic retry per topic after a load that failed in the browser */
  const autoRetriedRef = useRef(false);
  useEffect(() => { autoRetriedRef.current = false; }, [id]);
  const load = useCallback(async (force = false, fromSocket = false): Promise<void> => {
    // Get or create global state for this owner + topic pair.
    const loadingState = getLoadingState();
    let state = loadingState.get(loadingStateKey);
    if (!state) {
      state = { isLoading: false, lastLoadTime: 0, lastCompleteTime: 0 };
      loadingState.set(loadingStateKey, state);
    }

    // Prevent concurrent loads — UNLESS force=true. The Ctrl+Enter create
    // handler relies on `await load(true)` actually fetching the new blip
    // before dispatching the inline-expand event; if we silently early-
    // returned here, the UI's `inlineChildren` would still hold the
    // pre-create snapshot when the toggle fires → handler matches by
    // parentId but renderer can't find the new child in inlineChildren →
    // portal never mounts → no editor → typing falls back to parent.
    if (state.isLoading && !force) {
      return;
    }

    const now = Date.now();

    // Socket-triggered loads have a longer cooldown after the last completed load
    // This breaks the feedback loop where load -> socket event -> load
    if (shouldThrottleSocketTopicLoad({ force, fromSocket, lastCompleteTime: state.lastCompleteTime, now })) {
      return;
    }

    // Time-based throttling for all loads
    if (!force && state.lastLoadTime > 0 && (now - state.lastLoadTime) < LOAD_THROTTLE_MS) {
      return;
    }

    state.isLoading = true;
    state.lastLoadTime = now;
    const loadSeq = ++loadSeqRef.current;
    const requestStartedAt = Date.now();

    try {
      // Bug A perf fix (2026-05-11): parallelize the 3 independent fetches.
      // Was 3 sequential awaits (~90-250ms total); now ~max of the three
      // (~30-100ms). Saves ~100ms on every load(), including the one
      // gating Ctrl+Enter latency.
      const perfBlipLimit = getPerfBlipLimit();
      const blipPageSize = Math.min(perfBlipLimit || 500, 500);
      const [r, participantsResponse, blipsResponse] = await Promise.all([
        api(`/api/topics/${encodeURIComponent(id)}`),
        api(`/api/waves/${encodeURIComponent(id)}/participants`),
        api(`/api/blips?waveId=${encodeURIComponent(id)}&limit=${blipPageSize}`),
      ]);
      // A reload that started before a later-started reload was already applied is older than it.
      if (loadSeq < appliedLoadSeqRef.current) return;
      appliedLoadSeqRef.current = loadSeq;
      let staleAgainstLocalWrites = false;
      if (r.ok) {
        const topicOverlay = overlayLocalTopic(r.data as TopicFull, localWritesRef.current, requestStartedAt);
        const loadedTopic = topicOverlay.topic;
        if (topicOverlay.applied) staleAgainstLocalWrites = true;
        setTopic(loadedTopic);

        let loadedParticipants: Participant[] = [];
        if (participantsResponse.ok && participantsResponse.data?.participants) {
          loadedParticipants = participantsResponse.data.participants as Participant[];
        }
        // A demotion can make the participant endpoint inaccessible while the
        // topic itself remains readable. Never retain the earlier roster.
        setParticipants(loadedParticipants);

        // Convert participants to contributor format for blips
        // Accepted people of the topic (the topic header uses this list as before). A blip no longer shows all of
        // them: it shows its own author, looked up here for the avatar (see lib/blipContributors.ts).
        const contributors: BlipContributor[] = loadedParticipants
          .filter((participant) => participant.status === 'accepted' || !participant.status)
          .filter((participant) => !participant.userId.startsWith('invite:'))
          .map(p => ({
          id: p.userId,
          email: p.email || '',
          name: p.name || (p.email || p.userId).split('@')[0],
          avatar: p.avatar,
          role: p.role,
          }));

        if (blipsResponse.ok && blipsResponse.data?.blips) {
          const rawBlips = await collectBlipPages<any>(
            blipsResponse.data as { blips?: any[]; nextBookmark?: string | null },
            async (bookmark) => {
              const next = await api(
                `/api/blips?waveId=${encodeURIComponent(id)}&limit=${blipPageSize}&bookmark=${encodeURIComponent(bookmark)}`,
              );
              if (!next.ok || !next.data) throw new Error('blip_page_load_failed');
              return next.data as { blips?: any[]; nextBookmark?: string | null };
            },
            { maxItems: perfBlipLimit ?? Number.POSITIVE_INFINITY },
          );
          const unreadSet = unreadStateRef.current?.unreadSet ?? new Set<string>();
          const blipMap = new Map<string, BlipData>();
          rawBlips.forEach(raw => {
            // Generate blipPath from id (e.g., "waveId:b1234567" -> "b1234567")
            const rawId = raw._id || raw.id;
            const blipPathSegment = rawId.includes(':') ? rawId.split(':')[1] : rawId;
            blipMap.set(rawId, {
              id: rawId,
              blipPath: blipPathSegment, // BLB: path segment for URL navigation
              content: raw.content || '',
              authorId: raw.authorId || '',
              authorName: raw.authorName || 'Unknown',
              ...(raw.authorAvatar ? { authorAvatar: raw.authorAvatar } : {}),
              createdAt: raw.createdAt || Date.now(),
              updatedAt: raw.updatedAt || raw.createdAt || Date.now(),
              yjsGeneration: raw.yjsGeneration ?? 0,
              isRead: !unreadSet.has(rawId),
              parentBlipId: raw.parentId || null,
              childBlips: [],
              isFoldedByDefault: typeof raw.isFoldedByDefault === 'boolean' ? raw.isFoldedByDefault : undefined,
              permissions: raw.permissions || {
                canEdit: loadedTopic.permissions?.canEdit ?? false,
                canComment: loadedTopic.permissions?.canComment ?? false,
                canRead: loadedTopic.permissions?.canRead ?? false,
              },
              // The blip's own author (not every topic participant)
              contributors: contributorsForAuthor(raw.authorId, raw.authorName, contributors),
              // BLB: If blip has anchorPosition, it's inline (shown as [+] marker, not in list)
              anchorPosition: raw.anchorPosition,
            });
          });
          // Put back what this tab created or saved after this reload was requested (see
          // lib/topicLoadReconcile.ts): otherwise the new child vanishes with its editor and typed text.
          if (overlayLocalBlips(blipMap, localWritesRef.current, requestStartedAt, (b) => contributorsForAuthor(b.authorId, b.authorName, contributors, b.authorAvatar))) {
            staleAgainstLocalWrites = true;
          }
          const rootBlips: BlipData[] = [];
          blipMap.forEach((blip) => {
            if (blip.parentBlipId) {
              const parent = blipMap.get(blip.parentBlipId);
              if (parent) {
                parent.childBlips = parent.childBlips || [];
                parent.childBlips.push(blip);
              } else {
                rootBlips.push(blip);
              }
            } else {
              rootBlips.push(blip);
            }
          });
          const sortBlips = (items: BlipData[]) => {
            items.sort((a, b) => a.createdAt - b.createdAt);
            items.forEach(blip => { if (blip.childBlips?.length) sortBlips(blip.childBlips); });
          };
          sortBlips(rootBlips);
          setBlips(rootBlips);
          setAllBlipsMap(blipMap); // Store for subblip navigation
        } else {
          // Fail closed if a partial access check denies the blip collection.
          setBlips([]);
          setAllBlipsMap(new Map());
          setCurrentSubblip(null);
        }

        // DISABLED: Refreshing unread state here was contributing to infinite loop
        // The useWaveUnread hook has its own refresh mechanism
        // if (unreadStateRef.current?.refresh) {
        //   try { await unreadStateRef.current.refresh(); } catch {}
        // }
        setError(null);
        autoRetriedRef.current = false;
        if (staleAgainstLocalWrites) {
          // The answer predates this tab's own newest write: converge with one more reload that starts after it.
          setTimeout(() => window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics')), 700);
        }
      } else {
        if (r.status === 401 || r.status === 403) {
          clearLoadedTopicState();
          setError(r.status === 401 ? 'Sign in to view this topic' : 'You do not have access to this topic');
        } else if (r.status === 404 || r.status === 410) {
          clearLoadedTopicState();
          setError('This topic no longer exists. It may have been deleted by its owner.');
        } else {
          setError('Failed to load topic');
        }
      }
    } catch (err) {
      // The response may have failed after an auth transition or mid-page
      // revocation. The error UI already replaces the topic; erase the backing
      // private state too so Retry can only repopulate it through a fresh,
      // access-checked response.
      // 30 Nov 2026: Liliia saw "Failed to load topic" opening an imported topic from a search result while
      // her browser had several 40 s searches and 19 s topic-list requests open (the server answered every
      // topic request with 200 in 10-300 ms, so the failure was in the browser). Say what failed, and try once
      // more by itself before showing the error.
      console.error('[topic-load] failed', err);
      clearLoadedTopicState();
      if (!autoRetriedRef.current) {
        autoRetriedRef.current = true;
        window.setTimeout(() => { void load(true); }, 1500);
      } else {
        setError('Failed to load topic');
      }
    } finally {
      state.isLoading = false;
      state.lastCompleteTime = Date.now();
    }
  }, [clearLoadedTopicState, id, loadingStateKey]);

  // Initial load + reload when the owner-scoped implementation is remounted.
  useEffect(() => { load(); }, [load]);

  // BLB: Find and set the current subblip when blipPath changes
  useEffect(() => {
    // Check if hash indicates a subblip path (may be ahead of prop due to timing)
    const hash = window.location.hash || '';
    const hashMatch = hash.match(/^#\/topic\/[^/]+\/(.+?)(?:\?.*)?$/);
    const hashBlipPath = hashMatch ? hashMatch[1].replace(/\/$/, '') : null;

    // Use prop first, but fall back to hash if prop is null but hash has a path
    // This handles the race condition where hash is updated before parent re-renders
    const effectiveBlipPath = blipPath || hashBlipPath;

    if (!effectiveBlipPath) {
      setCurrentSubblip(null);
      return;
    }

    // Find blip by blipPath segment
    // blipPath can be a single segment like "b1234567" or multiple "b123/b456"
    const pathSegment = effectiveBlipPath.replace(/\/$/, ''); // Remove trailing slash

    // Search through all blips to find one matching this path
    // First check pendingBlipsRef for newly created blips (avoids race condition)
    let foundInPending: BlipData | undefined;
    for (const [, blip] of pendingBlipsRef.current) {
      if (blip.blipPath === pathSegment) {
        foundInPending = blip;
        break;
      }
    }

    // Then check allBlipsMap if not found in pending
    let foundInMap: BlipData | undefined;
    if (!foundInPending) {
      for (const [, blip] of allBlipsMap) {
        if (blip.blipPath === pathSegment) {
          foundInMap = blip;
          break;
        }
      }
    }

    const foundBlip = foundInPending || foundInMap;
    if (foundBlip) {
      setCurrentSubblip(foundBlip);
      // Clean up from pending ref if found in main map
      if (allBlipsMap.has(foundBlip.id)) {
        pendingBlipsRef.current.delete(foundBlip.id);
      }
    } else {
      // Blip not found - maybe still loading
      setCurrentSubblip(null);
    }
  }, [blipPath, allBlipsMap]);

  // BLB: Navigation helper to go back to parent
  const navigateToParent = useCallback(() => {
    if (currentSubblip?.parentBlipId) {
      // Find the parent blip
      const parent = allBlipsMap.get(currentSubblip.parentBlipId);
      if (parent?.blipPath) {
        window.location.hash = `#/topic/${id}/${parent.blipPath}/`;
      } else {
        // Parent is the topic root
        window.location.hash = `#/topic/${id}`;
      }
    } else {
      // No parent - go to topic root
      window.location.hash = `#/topic/${id}`;
    }
  }, [currentSubblip, allBlipsMap, id]);

  // "Open full topic" from a blip opened alone (search results, 30 Nov 2026): #/topic/<id>?focus=<blipId> opens the
  // whole topic, unfolds the threads down to that blip, scrolls it into view and marks it briefly.
  const [focusBlipId, setFocusBlipId] = useState<string | null>(() => readFocusParam());
  useEffect(() => {
    const onHash = () => setFocusBlipId(readFocusParam());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!focusBlipId || currentSubblip || !allBlipsMap.has(focusBlipId)) return;
    const chain: BlipData[] = [];
    let cur: BlipData | undefined = allBlipsMap.get(focusBlipId);
    for (let guard = 0; cur && guard < 200; guard += 1) {
      chain.unshift(cur);
      cur = cur.parentBlipId ? allBlipsMap.get(cur.parentBlipId) : undefined;
    }
    setExpandedBlips((prev) => new Set([...prev, ...chain.map((b) => b.id)]));
    let cancelled = false;
    let attempt = 0;
    const tryFocus = () => {
      if (cancelled) return;
      chain.forEach((b) => {
        window.dispatchEvent(new CustomEvent('rizzoma:ensure-inline-blip-expanded', {
          detail: { threadId: b.id, parentId: b.parentBlipId || id },
        }));
      });
      const el = document.querySelector<HTMLElement>(`[data-blip-id="${CSS.escape(focusBlipId)}"]`);
      const rect = el?.getBoundingClientRect();
      if (el && rect && rect.height > 0) {
        // scroll only the topic's own scroll area: scrollIntoView also scrolls the page itself, which pushed the
        // whole app about 58 px up (manual test, 30 Nov 2026)
        const pageTop = document.scrollingElement?.scrollTop ?? 0;
        el.scrollIntoView({ behavior: 'auto', block: 'center' });
        if (document.scrollingElement && document.scrollingElement.scrollTop !== pageTop) document.scrollingElement.scrollTop = pageTop;
        el.classList.add('search-focus-flash');
        window.setTimeout(() => el.classList.remove('search-focus-flash'), 2600);
        // drop the focus parameter so a reload or a later hash change does not jump again
        const clean = window.location.hash.replace(/[?&]focus=[^&]*/, '').replace(/\?$/, '');
        if (clean !== window.location.hash) window.history.replaceState(null, '', clean || `#/topic/${id}`);
        setFocusBlipId(null);
        return;
      }
      attempt += 1;
      if (attempt < 24) window.setTimeout(tryFocus, 250);
    };
    const t = window.setTimeout(tryFocus, 50);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [focusBlipId, currentSubblip, allBlipsMap, id]);

  // BLB: Navigation helper to navigate into a subblip
  const navigateToSubblip = useCallback((blip: BlipData) => {
    if (blip.blipPath) {
      window.location.hash = `#/topic/${id}/${blip.blipPath}/`;
    }
  }, [id]);

  // Update the ref with the actual createInlineChildBlip implementation
  // BLB: Creates a subblip and navigates into it
  useEffect(() => {
    createInlineChildBlipRef.current = async (anchorPosition: number) => {
      const editor = topicEditorRef.current;
      if (!canMutateTopicEditorNow()) return;
      if (editor && selectionIsInTopicHeading(editor)) {
        toast('Create a child from a bulleted label, not the topic title', 'error');
        return;
      }
      if (!topicCanComment) {
        toast(isAuthed ? 'You do not have permission to comment' : 'Sign in to create comments', 'error');
        return;
      }
      // Hold keystrokes from this instant: nothing typed while the child is
      // being created may land in the topic root (measured 2026-11-10: the
      // cursor stayed in the root ~1 s). See lib/inlineChildTypeahead.ts.
      beginChildTypeahead();
      await ensureCsrf();
      const requestBody = {
        waveId: id,
        // BLB: new blips default to a bulleted list (every blip body is BLB-shaped).
        // Matches original Rizzoma where Ctrl+Enter created a bulleted thread.
        content: EMPTY_BLB_HTML,
        parentId: null, // This is a child of the topic/wave itself (root-level blip)
        anchorPosition: anchorPosition, // The cursor position where this inline comment is anchored
        isFoldedByDefault: true, // Newly created blips default to hidden/folded-by-default while opening expanded for immediate editing
      };
      try {
        const response = await api('/api/blips', {
          method: 'POST',
          body: JSON.stringify(requestBody)
        });
        if (response.ok && response.data) {
          const createdBlip = readCreatedBlip(response.data);
          const newBlipId = createdBlip?.id;

          if (createdBlip && newBlipId) {
            // BLB: Insert [+] marker at cursor position in the topic content.
            // No setTextSelection: anchorPosition is now a TEXT-character offset
            // (not a PM doc position). The cursor is still at the original
            // selection from the Ctrl+Enter keypress, which is the correct
            // structural anchor — matches original Rizzoma's blip-thread
            // positioning model (renderer.coffee:107-113).
            if (editor && canMutateTopicEditorNow()) {
              (editor.commands as any)['insertBlipThread']({ threadId: newBlipId, hasUnread: false });
              const nextTopicContent = editor.getHTML();
              if (topicSaveTimeoutRef.current) {
                clearTimeout(topicSaveTimeoutRef.current);
                topicSaveTimeoutRef.current = null;
              }
              setTopicContent(nextTopicContent);
              // AWAIT the save (measured 2026-11-10): reloads that land before
              // it fetch the topic WITHOUT the marker, so the child first
              // renders outside its bullet and is remounted inside it when the
              // save lands, losing its edit state. The held keystrokes
              // (inlineChildTypeahead) make this wait invisible to the user.
              await autoSaveTopicContentRef.current(nextTopicContent);
              setIsEditingTopic(false);
              editor.setEditable(false);
            } else {
              // The durable child already records its anchor. Preserve it and
              // let the authoritative reload attach it after collaboration
              // resynchronizes; never mutate the disconnected topic Y.Doc.
              cancelChildTypeahead();
              window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics'));
              toast('Child created; reconnecting before attaching it.', 'info');
              return;
            }

            // BLB: Extract blipPath and navigate to the new subblip
            const blipPathSegment = newBlipId.includes(':') ? newBlipId.split(':')[1] : newBlipId;

            // BLB: Create the blip data object
            const newBlipData: BlipData = {
              id: newBlipId,
              blipPath: blipPathSegment,
              content: createdBlip.content,
              authorId: createdBlip.authorId,
              authorName: createdBlip.authorName,
              createdAt: createdBlip.createdAt,
              updatedAt: createdBlip.updatedAt,
              yjsGeneration: 0,
              isRead: true,
              isFoldedByDefault: true,
              isCollapsed: false,
              parentBlipId: undefined,
              childBlips: [],
              permissions: { canEdit: topicCanEdit, canComment: topicCanComment, canRead: topicCanRead },
              contributors: [],
            };

            // BLB: Add to pendingBlipsRef for IMMEDIATE access
            pendingBlipsRef.current.set(newBlipId, newBlipData);

            // BLB: Also add to allBlipsMap state
            setAllBlipsMap(prev => {
              const updated = new Map(prev);
              updated.set(newBlipId, newBlipData);
              return updated;
            });

            // OPTIMISTIC: also add to `blips` so `inlineChildren` includes
            // the new child IMMEDIATELY on next render — without this the
            // portal expansion fires before `load(true)` finishes, and the
            // renderer's filter can't find the child (the bug exposed by
            // the depth-10 side-by-side: child blips created on server but
            // never expanded inline → typing fell back to parent editor).
            const optimisticBlip: BlipData = {
              ...newBlipData,
              anchorPosition: anchorPosition,
            };
            recordCreatedBlip(localWritesRef.current, optimisticBlip);
            setBlips(prev => {
              if (prev.some(b => b.id === newBlipId)) return prev;
              return [...prev, optimisticBlip];
            });

            // BLB: Expand the new child inline + auto-enter edit mode so user
            // can type immediately. Order matters and timing is tricky:
            //
            //   1. AWAIT load(true) so the parent's `inlineChildren` state
            //      contains the new blip BEFORE we dispatch the toggle event.
            //      Without this await, the toggle handler at
            //      RizzomaBlip.tsx:803 silently dropped the event because
            //      `inlineChildren.find(c => c.id === threadId)` returned
            //      undefined → child stayed collapsed → no inline editor
            //      mounted → keystrokes went back to the parent's editor.
            //      That was the root cause of the "Ctrl+Enter doesn't open
            //      child editor" bug visible in the depth-10 side-by-side.
            //   2. Dispatch toggle (immediate) — handler can now find the
            //      blip in `inlineChildren` and expand it.
            //   3. RAF + dispatch enter-edit — the inline editor needs one
            //      paint cycle to mount before we can focus it.
            // Local-first (2026-11-10): no awaited full reload here. It cost
            // most of the hand-off time and remounted the new child; the
            // optimistic state above plus the idempotent retries below are
            // enough, and collaborators' socket events still reload later.
            window.dispatchEvent(new CustomEvent('rizzoma:ensure-inline-blip-expanded', {
              detail: { threadId: newBlipId, parentId: id }
            }));
            // Robust edit-entry (2026-07-09): under the single-active model the
            // child's claim closes the TOPIC editor, which unmounts the child's
            // first mount (it lived inside the editor's BlipThreadNode portal).
            // Keep re-driving until the child's editor is actually editable.
            // Claiming the child closes the topic editor, which temporarily
            // removes the portal container. The topic-root RizzomaBlip may also
            // remount and lose its local expanded-child state, so retries must
            // re-assert expansion idempotently. They must never toggle.
            const tryEnterEdit = (attempt: number) => {
              const container = document.querySelector(`[data-blip-id="${newBlipId}"]`);
              const editable = container?.querySelector('.ProseMirror[contenteditable="true"]');
              const action = nextInlineChildHandoffAction(Boolean(container), Boolean(editable));
              if (editable instanceof HTMLElement) {
                // Ready: put the cursor in the child and replay what the user
                // typed since Ctrl+Enter.
                flushChildTypeahead(editable);
                if (document.activeElement === editable) return;
              }
              if (action === 'done') return;
              if (attempt >= 60) { cancelChildTypeahead(); return; }
              if (action === 'ensure-expanded' || !editable) {
                window.dispatchEvent(new CustomEvent('rizzoma:ensure-inline-blip-expanded', {
                  detail: { threadId: newBlipId, parentId: id }
                }));
                // No marker-click fallback (removed 2026-11-10, as in the blip
                // path): a click is a TOGGLE, and a retry that ran while the
                // marker label lagged the state folded the very child it was
                // opening (gate: child still '+' after 4 s). The idempotent
                // ensure-expanded event above, re-sent on every retry, covers
                // the race with the topic-root listener's first commit.
              }
              if (action === 'enter-edit') {
                window.dispatchEvent(new CustomEvent('rizzoma:enter-edit-blip', {
                  detail: { blipId: newBlipId }
                }));
              }
              if (attempt < 60) setTimeout(() => tryEnterEdit(attempt + 1), attempt < 2 ? 150 : 400);
            };
            requestAnimationFrame(() => requestAnimationFrame(() => tryEnterEdit(0)));
          } else {
            cancelChildTypeahead();
            toast('Subblip created');
            load(true); // Fallback: reload to show the new blip
          }
        } else {
          cancelChildTypeahead();
          toast('Failed to create comment', 'error');
        }
      } catch (err) {
        cancelChildTypeahead();
        console.error('[TopicDetail] Error creating blip:', err);
        toast('Failed to create comment', 'error');
      }
    };
  }, [canMutateTopicEditorNow, isAuthed, topicCanRead, topicCanComment, topicCanEdit, id, load]);

  // Debounced load for socket/event-triggered reloads
  // These pass fromSocket=true so they respect the longer socket cooldown period
  const debouncedLoadRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debouncedLoad = useCallback(() => {
    if (debouncedLoadRef.current) clearTimeout(debouncedLoadRef.current);
    debouncedLoadRef.current = setTimeout(() => {
      debouncedLoadRef.current = null;
      load(true, true); // force=true, fromSocket=true
    }, 500);
  }, [load]);

  // Reload from authoritative storage when collaborators change this topic.
  // GET-only reloads do not emit mutation events; the debounce and socket
  // cooldown coalesce bursts without disabling collaboration updates.
  useEffect(() => {
    if (!id) return;
    const unsubscribeTopic = subscribeTopicDetail(id, () => debouncedLoad());
    const unsubscribeBlips = subscribeBlipEvents(id, (event) => {
      if (event.action !== 'read') debouncedLoad();
    });
    return () => {
      unsubscribeTopic();
      unsubscribeBlips();
      if (debouncedLoadRef.current) {
        clearTimeout(debouncedLoadRef.current);
        debouncedLoadRef.current = null;
      }
    };
  }, [id, debouncedLoad]);

  // Listen for refresh events from RizzomaBlip (e.g., after duplicate/paste)
  // Using direct load with throttle instead of debounced to avoid feedback loop
  useEffect(() => {
    const handleRefresh = (event: Event) => {
      // Reading a blip changes nothing in the topic itself: no reload of the whole topic (1,000 blips) per Next press.
      const detail = (event as CustomEvent<{ reason?: string }>).detail;
      if (detail?.reason === 'read') return;
      // Use direct load with force=true but fromSocket=true for throttling
      load(true, true);
    };
    window.addEventListener('rizzoma:refresh-topics', handleRefresh);
    return () => window.removeEventListener('rizzoma:refresh-topics', handleRefresh);
  }, [load]);

  useEffect(() => {
    const handleAccessChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ waveId?: string }>).detail;
      if (!detail?.waveId || detail.waveId !== id) return;
      void load(true);
    };
    window.addEventListener('rizzoma:access-changed', handleAccessChanged);
    return () => window.removeEventListener('rizzoma:access-changed', handleAccessChanged);
  }, [id, load]);

  // Bug A perf fix (2026-05-07): expose an awaitable reload so child blips
  // can do `await window.__rizzomaTopicReload()` instead of dispatching
  // refresh-topics + sleeping 600ms blindly. Saves ~350ms on Ctrl+Enter at
  // depth 1 (load completes in 90-250ms vs 600ms timer).
  //
  // Bug A last-mile (Task #191, 2026-05-11): profile showed the remaining
  // 271ms of 432ms total Ctrl+Enter wallclock IS the load() round-trip
  // (POST is only 54ms, TipTap mount only 6ms). Re-exposing
  // __rizzomaTopicAddBlip for optimistic mount — the earlier revert
  // (321fd29a + 299b50b8) was actually caused by the autosave-on-mount
  // bug that wrote <p></p> over the new blip's content, not by the
  // optimistic mount itself. Now that the autosave fix is in (65e2a11c),
  // optimistic mount should work cleanly.
  useEffect(() => {
    const w = window as unknown as {
      __rizzomaTopicReload?: () => Promise<void>;
      __rizzomaTopicAddBlip?: (blip: BlipData) => void;
    };
    w.__rizzomaTopicReload = () => load(true);
    w.__rizzomaTopicAddBlip = (blip: BlipData) => {
      recordCreatedBlip(localWritesRef.current, blip);
      setBlips((prev) => {
        // Dedup — if already in the flat top-level list, no-op.
        if (prev.some((b) => b.id === blip.id)) return prev;
        // Try to attach as a child of an existing blip's childBlips. Track
        // whether we found the parent in the tree so we can fall back to
        // top-level append if not.
        let foundParent = false;
        const walk = (items: BlipData[]): BlipData[] => items.map((b) => {
          if (b.id === blip.parentBlipId) {
            foundParent = true;
            const exists = (b.childBlips || []).some((c) => c.id === blip.id);
            if (exists) return b;
            return { ...b, childBlips: [...(b.childBlips || []), blip] };
          }
          if (b.childBlips?.length) {
            return { ...b, childBlips: walk(b.childBlips) };
          }
          return b;
        });
        const updated = walk(prev);
        if (foundParent) return updated;
        // Parent not in the in-memory tree → must be the topic itself (or a
        // not-yet-loaded blip). For topic-root parented blips, append at the
        // top level of `blips` — load() does the same in its parentless
        // branch (rootBlips.push).
        return [...prev, blip];
      });
    };
    return () => {
      if (w.__rizzomaTopicReload) delete w.__rizzomaTopicReload;
      if (w.__rizzomaTopicAddBlip) delete w.__rizzomaTopicAddBlip;
    };
  }, [load]);

  // BLB: Update inline marker unread state
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const unreadSet = unreadStateRef.current?.greenSet ?? unreadStateRef.current?.unreadSet ?? new Set<string>();
    const updateMarkers = () => {
      const markers = Array.from(document.querySelectorAll<HTMLElement>('.blip-thread-marker'));
      markers.forEach((marker) => {
        const threadId = marker.getAttribute('data-blip-thread') || '';
        const hasUnread = !!(threadId && unreadSet.has(threadId));
        marker.classList.toggle('has-unread', hasUnread);
        marker.textContent = '+';
      });
    };
    const raf = window.requestAnimationFrame(updateMarkers);
    return () => window.cancelAnimationFrame(raf);
  }, [unreadState?.version, allBlipsMap.size]);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debouncedLoadRef.current) clearTimeout(debouncedLoadRef.current);
    };
  }, []);

  const createRootBlip = useCallback(async () => {
    if (!newBlipContent.trim() || busy) return;
    if (!topicCanComment) { toast(isAuthed ? 'You do not have permission to comment' : 'Sign in to create blips', 'error'); return; }
    await ensureCsrf();
    setBusy(true);
    try {
      const r = await api('/api/blips', {
        method: 'POST',
        body: JSON.stringify({ waveId: id, content: plainTextToBlbHtml(newBlipContent) })
      });
      if (r.ok) { toast('Blip created'); setNewBlipContent(''); load(true); }
      else { toast('Failed to create blip', 'error'); }
    } catch { toast('Failed to create blip', 'error'); }
    setBusy(false);
  }, [newBlipContent, busy, isAuthed, topicCanComment, id, load]);

  // Handlers for RizzomaBlip component
  const handleBlipUpdate = useCallback((blipId: string, content: string) => {
    // Remember the saved body: a reload that was requested before this save must not bring the old one back.
    if (typeof content === 'string') recordSavedBlipContent(localWritesRef.current, blipId, content);
    // Blip was updated - reload to get fresh data
    load(true);
  }, [load]);

  const handleAddReply = useCallback((_parentBlipId: string, _content: string) => {
    // Reply was added - reload to get fresh data
    load(true);
  }, [load]);

  const handleDeleteBlip = useCallback(async (blipId: string) => {
    await ensureCsrf();
    const r = await api(`/api/blips/${encodeURIComponent(blipId)}`, { method: 'DELETE' });
    if (r.ok) {
      toast('Deleted');
      forgetBlip(localWritesRef.current, blipId);
      setExpandedBlips(prev => {
        const next = new Set(prev);
        next.delete(blipId);
        return next;
      });
      // Remove blipThread node from topic editor if present
      const ed = topicEditorRef.current;
      if (ed && !ed.isDestroyed) {
        try {
          const { state } = ed;
          let nodePos = -1;
          state.doc.descendants((node: any, pos: number) => {
            if (node.type.name === 'blipThread' && node.attrs.threadId === blipId) {
              nodePos = pos;
              return false;
            }
            return true;
          });
          if (nodePos >= 0) {
            ed.commands.deleteRange({ from: nodePos, to: nodePos + 1 });
          }
        } catch {
          // ignore transient TipTap error
        }
      }
      window.dispatchEvent(new CustomEvent('rizzoma:blip-deleted', { detail: { blipId } }));
      await load(true);
    } else {
      toast('Delete failed', 'error');
      throw new Error('Delete failed');
    }
  }, [load]);

  const handleBlipRead = useCallback(async (blipId: string) => {
    // Mark blip as read
    try {
      await api(`/api/waves/${encodeURIComponent(id)}/blips/${encodeURIComponent(blipId)}/read`, { method: 'POST' });
    } catch {
      // Silent fail for read status
    }
  }, [id]);

  const handleExpand = useCallback((blipId: string) => {
    setExpandedBlips(prev => {
      const next = new Set(prev);
      next.add(blipId);
      return next;
    });
  }, []);

  const handleToggleCollapse = useCallback((blipId: string) => {
    setExpandedBlips(prev => {
      const next = new Set(prev);
      if (next.has(blipId)) {
        next.delete(blipId);
      } else {
        next.add(blipId);
      }
      return next;
    });
  }, []);

  // Global fold-all / unfold-all event listeners (from RightToolsPanel ▲/▼ buttons)
  useEffect(() => {
    const collectAllBlipIds = (blipList: BlipData[]): string[] => {
      const ids: string[] = [];
      const walk = (list: BlipData[]) => {
        for (const b of list) {
          ids.push(b.id);
          if (b.childBlips) walk(b.childBlips);
        }
      };
      walk(blipList);
      return ids;
    };

    const handleFoldAll = () => {
      setExpandedBlips(new Set());
    };

    const handleUnfoldAll = () => {
      const allIds = collectAllBlipIds(blips);
      setExpandedBlips(new Set(allIds));
    };

    window.addEventListener('rizzoma:fold-all', handleFoldAll);
    window.addEventListener('rizzoma:unfold-all', handleUnfoldAll);
    return () => {
      window.removeEventListener('rizzoma:fold-all', handleFoldAll);
      window.removeEventListener('rizzoma:unfold-all', handleUnfoldAll);
    };
  }, [blips]);

  // Close gear menus when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (gearMenuRef.current && !gearMenuRef.current.contains(event.target as Node)) {
        setShowGearMenu(false);
      }
      if (editGearMenuRef.current && !editGearMenuRef.current.contains(event.target as Node)) {
        setShowEditGearMenu(false);
      }
    };
    if (showGearMenu || showEditGearMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showGearMenu, showEditGearMenu]);

  // Topic gear menu handlers (used by both collab and edit toolbars)
  const closeGearMenus = () => {
    setShowGearMenu(false);
    setShowEditGearMenu(false);
  };

  const handleMarkTopicRead = async () => {
    closeGearMenus();
    try {
      await ensureCsrf();
      await api(`/api/waves/${encodeURIComponent(id)}/read`, { method: 'POST' });
      toast('Topic marked as read');
      if (unreadState?.refresh) {
        unreadState.refresh();
      }
    } catch {
      toast('Failed to mark topic as read', 'error');
    }
  };

  const handleToggleFollow = async () => {
    closeGearMenus();
    setIsFollowing(!isFollowing);
    toast(isFollowing ? 'Unfollowed topic' : 'Following topic');
  };

  const handlePrint = () => {
    closeGearMenus();
    window.print();
  };

  const handleExportTopic = () => {
    closeGearMenus();
    setShowExportModal(true);
  };

  const handleCopyEmbedCode = () => {
    closeGearMenus();
    const embedUrl = `${window.location.origin}/embed/topic/${id}`;
    const embedCode = `<iframe src="${embedUrl}" width="600" height="400" frameborder="0"></iframe>`;
    navigator.clipboard.writeText(embedCode).then(() => {
      toast('Embed code copied to clipboard');
    }).catch(() => {
      toast('Failed to copy embed code', 'error');
    });
  };

  const handleWavePlayback = () => {
    closeGearMenus();
    setShowWavePlayback(true);
  };

  // Auto-save topic content (BLB: extracts title from first H1/line)
  const autoSaveTopicContent = useCallback(async (
    content: string,
    attempt = 0,
    force = false,
  ): Promise<void> => {
    if (
      !topicProjectionActiveRef.current
      || topicProjectionIdentityRef.current !== topicProjectionIdentity
    ) return;
    try {
      await ensureCsrf();
      if (
        !topicProjectionActiveRef.current
        || topicProjectionIdentityRef.current !== topicProjectionIdentity
      ) return;
      const latestContent = topicEditorRef.current?.getHTML() || content;
      if (!force && latestContent === lastSavedContentRef.current) return;
      const extractedTitle = extractTitleFromContent(latestContent);
      if (!extractedTitle) return;
      // Never save before the stored topic has loaded, and never overwrite a
      // real topic with the empty "Untitled" placeholder projection.
      const storedTopic = topicStoredRef.current;
      if (!storedTopic) return;
      if (isBlankPlaceholderOverwrite({
        incomingTitle: extractedTitle,
        incomingContent: latestContent,
        existingTitle: storedTopic.title,
        existingContent: storedTopic.content,
      })) {
        console.warn('[topic] refusing blank placeholder autosave over stored topic', id);
        return;
      }
      const headers = topicCollabActive
        ? await collaborationProjectionHeaders(topicYdoc, topicYjsGeneration)
        : undefined;
      if (
        !topicProjectionActiveRef.current
        || topicProjectionIdentityRef.current !== topicProjectionIdentity
      ) return;
      const saveSeq = ++topicSaveSeqRef.current;
      const response = await api(`/api/topics/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title: extractedTitle, content: latestContent })
      });
      if (response.ok) {
        if (
          !topicProjectionActiveRef.current
          || topicProjectionIdentityRef.current !== topicProjectionIdentity
        ) return;
        if (saveSeq >= topicAppliedSaveSeqRef.current) {
          topicAppliedSaveSeqRef.current = saveSeq;
          lastSavedContentRef.current = latestContent;
          recordSavedTopic(localWritesRef.current, extractedTitle, latestContent);
          setTopic(prev => prev ? { ...prev, title: extractedTitle, content: latestContent } : prev);
        }
        // Topic-root task side-documents are derived by this successful save,
        // never by the client. Refresh so a newly inserted task becomes
        // interactable in the same edit session when canToggle permits it.
        requestTaskCompletionHydration(topicEditorRef.current);
        // No toast for auto-save - it's real-time
      } else if (
        topicProjectionActiveRef.current
        && topicProjectionIdentityRef.current === topicProjectionIdentity
        && (
          response.status === 408
          || response.status === 409
          || response.status === 425
          || response.status === 429
          || response.status >= 500
        )
        && attempt < 8
      ) {
        topicSaveTimeoutRef.current = setTimeout(() => {
          const latestContent = topicEditorRef.current?.getHTML() || content;
          void autoSaveTopicContent(latestContent, attempt + 1, force);
        }, Math.min(2_000, 150 * (2 ** attempt)));
      }
    } catch {
      if (
        topicProjectionActiveRef.current
        && topicProjectionIdentityRef.current === topicProjectionIdentity
        && attempt < 8
      ) {
        topicSaveTimeoutRef.current = setTimeout(() => {
          const latestContent = topicEditorRef.current?.getHTML() || content;
          void autoSaveTopicContent(latestContent, attempt + 1, force);
        }, Math.min(2_000, 150 * (2 ** attempt)));
      }
    }
  }, [id, topicCollabActive, topicProjectionIdentity, topicYdoc, topicYjsGeneration]);
  autoSaveTopicContentRef.current = autoSaveTopicContent;

  useEffect(() => {
    topicProjectionActiveRef.current = true;
    return () => {
      topicProjectionActiveRef.current = false;
      if (topicSaveTimeoutRef.current) {
        clearTimeout(topicSaveTimeoutRef.current);
        topicSaveTimeoutRef.current = null;
      }
    };
  }, [id]);

  // Start editing topic (BLB: topic is meta-blip)
  const startEditingTopic = useCallback(() => {
    if (!topicCanEdit) {
      toast(isAuthed ? 'You do not have permission to edit this topic' : 'Sign in to edit', 'error');
      return;
    }
    // Seed the editor with the canonical title plus an outer bullet list. This
    // also lazily migrates legacy flat topic bodies before any local/Yjs edit.
    const initialContent = sanitizeRichHtml(ensureTopicBlbHtml(
      topic?.title || 'Untitled',
      sanitizeRichHtml(topic?.content || ''),
    ));
    const inlineRootBlips = blips.filter((b) => typeof b.anchorPosition === 'number');
    const nextContent = injectInlineMarkers(initialContent, inlineRootBlips);
    setTopicContent(nextContent);
    // Track the actual durable REST projection, not its lazy canonicalization,
    // so entering edit mode can migrate a flat legacy topic even before typing.
    lastSavedContentRef.current = injectInlineMarkers(
      sanitizeRichHtml(topic?.content || ''),
      inlineRootBlips,
    );
    // The topic editor is created empty and survives view mode. Requesting
    // before setContent is intentionally request-free on first entry; the
    // plugin hydrates when task nodes arrive. Later entries refresh existing
    // task IDs after any confirmed parity-view toggle.
    requestTaskCompletionHydration(topicEditor);
    setIsEditingTopic(true);
    // The useEffect will handle syncing the editor content when isEditingTopic changes
  }, [isAuthed, topicCanEdit, topic?.title, topic?.content, blips, topicEditor]);

  // Finish editing topic
  // Single-active bridge — release side. While the topic editor is open, a
  // claim by any FOREIGN surface (a blip entering edit or being clicked)
  // finishes (auto-saves) the topic edit. A claim carrying the topic ROOT's own
  // id is a click INSIDE this very editor (it bubbles to the root blip
  // container), so reassert the surface claim instead of releasing — without
  // this the editor blurred and died on its own clicks (2026-07-09 lesson).
  const finishEditingTopicRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!isEditingTopic || typeof window === 'undefined') return undefined;
    const surfaceId = `topic-editor:${id}`;
    const onClaim = (event: Event) => {
      const claimId = (event as CustomEvent<{ blipId?: string }>).detail?.blipId;
      if (!claimId || claimId === surfaceId) return;
      if (claimId === id) {
        window.dispatchEvent(new CustomEvent(ACTIVE_BLIP_CLAIM_EVENT, {
          detail: { blipId: surfaceId },
        }));
        return;
      }
      finishEditingTopicRef.current?.();
    };
    window.addEventListener(ACTIVE_BLIP_CLAIM_EVENT, onClaim);
    return () => window.removeEventListener(ACTIVE_BLIP_CLAIM_EVENT, onClaim);
  }, [isEditingTopic, id]);

  const finishEditingTopic = useCallback(() => {
    // Clear any pending save timeout
    if (topicSaveTimeoutRef.current) {
      clearTimeout(topicSaveTimeoutRef.current);
      topicSaveTimeoutRef.current = null;
    }
    // Final save if content changed
    const currentContent = topicEditor?.getHTML() || topicContent;
    if (canMutateTopicEditorNow() && currentContent !== lastSavedContentRef.current) {
      void autoSaveTopicContent(currentContent);
    }
    setIsEditingTopic(false);
    if (topicEditor) {
      topicEditor.setEditable(false);
    }
  }, [autoSaveTopicContent, topicContent, topicEditor]);
  useEffect(() => { finishEditingTopicRef.current = finishEditingTopic; }, [finishEditingTopic]);

  // Topic keyboard shortcuts: Ctrl+E (toggle edit), Shift+Enter (Done)
  useEffect(() => {
    // A child blip the user has activated (clicked / Done) owns Ctrl+E and Ctrl+Enter even
    // when keyboard focus is on <body>, which is where it sits after Done or after a click on
    // the blip chrome. Without this the topic root grabbed the press and created a ROOT-level
    // blip, so text typed "into the sub-blip" landed in a new top-level blip (tester feedback
    // 2026-11-18, items 2 and 3).
    const childBlipIsActive = () =>
      typeof document !== 'undefined' && !!document.querySelector('.blip-container.nested-blip.active');
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && (event.key === 'e' || event.key === 'E')) {
        const target = event.target as HTMLElement | null;
        const insideChildBlip = target?.closest('.blip-container:not(.topic-meta-blip):not(.root-blip)');
        if (insideChildBlip || childBlipIsActive()) return; // Handled by child blip

        event.preventDefault();
        if (isEditingTopic) {
          finishEditingTopic();
        } else if (isAuthed) {
          startEditingTopic();
        }
      }
      if (isEditingTopic && event.shiftKey && event.key === 'Enter') {
        const target = event.target as HTMLElement | null;
        const insideChildBlip = target?.closest('.blip-container:not(.topic-meta-blip):not(.root-blip)');
        if (insideChildBlip) return;

        event.preventDefault();
        finishEditingTopic();
      }
      // Ctrl+Enter: Create inline child blip in topic root
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'Enter') {
        const target = event.target as HTMLElement | null;
        const insideChildBlip = target?.closest('.blip-container:not(.topic-meta-blip):not(.root-blip)');
        if (insideChildBlip || childBlipIsActive()) return;

        // When already editing the topic, TipTap's BlipKeyboardShortcuts extension
        // handles Mod-Enter directly. Handling it again here causes a duplicate child blip.
        if (isEditingTopic) return;

        event.preventDefault();
        if (isAuthed) {
          startEditingTopic();
          setTimeout(() => {
            const editor = topicEditorRef.current;
            const docSize = editor?.state.doc.content.size ?? 0;
            const from = docSize > 2 ? docSize - 1 : 0;
            createInlineChildBlipRef.current?.(from);
          }, 100);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEditingTopic, isAuthed, startEditingTopic, finishEditingTopic]);

  if (error) {
    return (
      <div className="rizzoma-topic-detail">
        <div className="error-message">{error}{getInviteProblem() ? <div className="invite-problem" data-testid="invite-problem">{getInviteProblem()}</div> : null}<button onClick={() => load(true)}>Retry</button></div>
      </div>
    );
  }

  if (!topic) {
    return <div className="rizzoma-topic-detail loading">Loading...</div>;
  }

  // ========================================
  // Native fractal-render path (Phase 2 of the port).
  //
  // ON when FEATURES.RIZZOMA_NATIVE_RENDER is enabled (default on this
  // VPS via FEAT_RIZZOMA_NATIVE_RENDER=1 in docker-compose). Opt OUT
  // for one session via `?render=react` URL flag (kept for A/B
  // comparison until the React/TipTap path is fully decommissioned in
  // Phase 5).
  //
  // Renders the new ContentArray + renderer + BlipThread chain via a
  // thin React wrapper — structurally identical to original Rizzoma's
  // blip_thread.coffee, never uses React.createPortal.
  // ========================================
  const useNativeRender = (() => {
    if (!FEATURES.RIZZOMA_NATIVE_RENDER) return false;
    if (typeof window === 'undefined') return false;
    const param = new URLSearchParams(window.location.search).get('render');
    if (param === 'native') return true;
    if (param === 'hybrid' || param === 'react') return false;
    try {
      return window.localStorage.getItem('rizzoma_render_mode') === 'native';
    } catch {
      return false;
    }
  })();

  const nativeLookup = (() => {
    if (!useNativeRender) return null;
    const rootHtml = sanitizeRichHtml(ensureTopicBlbHtml(
      topic.title || 'Untitled',
      sanitizeRichHtml(topic.content || ''),
    ));
    const flat: NativeBlipInput[] = [
      {
        id: topic.id,
        content: rootHtml,
        parentId: null,
      },
    ];
    const flatten = (arr: BlipData[]): void => {
      for (const b of arr) {
        flat.push({ id: b.id, content: b.content || '', parentId: b.parentBlipId || topic.id });
        if (b.childBlips?.length) flatten(b.childBlips);
      }
    };
    flatten(blips);
    return buildNativeContentLookup(topic.id, flat);
  })();

  const tags = extractTags(topic.content || '');
  // Revoke the already-loaded tree synchronously when auth/connectivity drops;
  // waiting for the async reload would leave a brief editable window.
  const renderedBlips = isAuthed ? blips : blips.map(asReadOnlyBlip);
  const renderedCurrentSubblip = currentSubblip && !isAuthed
    ? asReadOnlyBlip(currentSubblip)
    : currentSubblip;
  const inlineRootBlips = renderedBlips.filter(b => typeof b.anchorPosition === 'number');
  const listBlips = renderedBlips.filter(b => b.anchorPosition === undefined || b.anchorPosition === null);
  const topicContentHtmlBase = sanitizeRichHtml(ensureTopicBlbHtml(
    topic.title || 'Untitled',
    sanitizeRichHtml(topic.content || ''),
  ));
  // Don't inject markers here — let RizzomaBlip handle it with expanded state tracking
  const topicBlip: BlipData = {
    id: topic.id,
    content: topicContentHtmlBase,
    authorId: topic.authorId ?? '',
    authorName: topic.authorName ?? '',
    authorAvatar: topic.authorAvatar || '/s/img/user/anonim.png',
    createdAt: topic.createdAt,
    updatedAt: topic.rootUpdatedAt ?? topic.updatedAt,
    yjsGeneration: topicYjsGeneration,
    isRead: true,
    permissions: {
      canEdit: topicCanEdit,
      canComment: topicCanComment,
      canRead: topicCanRead,
    },
    childBlips: [...listBlips, ...inlineRootBlips],
  };
  const topicContentOverride = isEditingTopic ? (
    <div className="topic-content-edit">
      <EditorContent editor={topicEditor} />
      <div className="bottom-blip-menu js-bottom-blip-menu" style={{ display: 'flex', position: 'relative', bottom: 0, marginTop: '8px' }}>
        <button
          type="button"
          className="finish-edit-button js-finish-edit"
          title="Done (Ctrl+E, Shift+Enter)"
          onClick={finishEditingTopic}
          style={{ display: 'inline-flex' }}
        >
          Done
        </button>
      </div>
    </div>
  ) : null;
  const topicContentFooter = tags.length > 0 ? (
    <div className="topic-tags">
      {tags.map((tag, i) => <span key={i} className="topic-tag">{tag}</span>)}
    </div>
  ) : null;
  const topicChildFooter = topicCanComment ? (
    <div className="write-reply-section">
      <input
        type="text"
        className="write-reply-input"
        placeholder="Write a reply..."
        value={newBlipContent}
        onChange={(e) => setNewBlipContent(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && newBlipContent.trim()) { e.preventDefault(); createRootBlip(); } }}
      />
    </div>
  ) : null;

  return (
    <ActiveBlipProvider>
    <EditSurfaceActiveBridge
      editing={isEditingTopic && topicCollabReady}
      surfaceId={`topic-editor:${id}`}
      hostBlipId={id}
      onRelease={finishEditingTopic}
    />
    <div className="rizzoma-topic-detail">
      {/* ========================================
          TOPIC COLLABORATION BAR (outside meta-blip)
          Original Rizzoma: Invite | avatars | +N | Share | gear
      ======================================== */}
      <div className="topic-collab-toolbar">
        {topicCanManage && (
          <button
            className="collab-btn invite-btn"
            title="Invite participants"
            onClick={() => setShowInviteModal(true)}
          >
            Invite
          </button>
        )}
        <div className="collab-participants">
          {/* Participant avatars */}
          {participants.length > 0 ? (
            <>
              {participants.slice(0, 5).map((p) => (
                <TopicAvatar
                  key={p.id}
                  participant={p}
                />
              ))}
              {participants.length > 5 && (
                <span className="participant-overflow" title={participants.slice(5).map(p => p.name || p.email || p.userId).join(', ')}>
                  +{participants.length - 5}
                </span>
              )}
            </>
          ) : (
            <TopicAvatar authorName={topic.authorName} />
          )}
        </div>
        {topicCanManage && (
          <button
            className="collab-btn share-btn"
            title="Share settings"
            onClick={() => setShowShareModal(true)}
          >
            🔒 Share
          </button>
        )}
        <ThemeToggle />
        <div className="gear-menu-container" ref={gearMenuRef}>
          <button
            className={`collab-btn gear-btn ${showGearMenu ? 'active' : ''}`}
            title="Topic settings"
            onClick={() => setShowGearMenu(!showGearMenu)}
          >
            <span className="gear-icon-sprite" />
          </button>
          {showGearMenu && (
            <div className="gear-dropdown">
              <button className="gear-menu-item" onClick={handleMarkTopicRead} disabled={!isAuthed}>
                Mark topic as read
              </button>
              <button className="gear-menu-item" onClick={handleToggleFollow} disabled={!isAuthed}>
                {isFollowing ? 'Unfollow topic' : 'Follow topic'}
              </button>
              <div className="gear-menu-divider" />
              <button className="gear-menu-item" onClick={handlePrint}>
                Print
              </button>
              <button className="gear-menu-item" onClick={handleExportTopic}>
                Export single topic
              </button>
              <button className="gear-menu-item" data-testid="gear-export-multiple" onClick={() => { setShowGearMenu(false); setShowExportMultiple(true); }}>
                Export multiple topics
              </button>
              <button className="gear-menu-item" onClick={handleCopyEmbedCode}>
                Get embed code
              </button>
              <div className="gear-menu-divider" />
              <a
                href="/settings.html"
                className="gear-menu-item gear-menu-link"
                onClick={() => setShowGearMenu(false)}
              >
                User settings
              </a>
              {FEATURES.WAVE_PLAYBACK && (
                <>
                  <div className="gear-menu-divider" />
                  <button className="gear-menu-item" onClick={handleWavePlayback}>
                    Wave Timeline
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ========================================
          BLB SUBBLIP VIEW - When navigated into a subblip
          Shows: Hide button + subblip content + child blips
      ======================================== */}
      {renderedCurrentSubblip && (
        <div className="subblip-view">
          {/* Subblip navigation bar */}
          <div className="subblip-nav-bar">
            <button
              className="subblip-hide-btn"
              onClick={navigateToParent}
              title="Return to parent (Hide)"
            >
              Hide
            </button>
            <span className="subblip-breadcrumb">
              <a
                href={fullTopicAtBlipHash(id, renderedCurrentSubblip.id)}
                title="Open the whole topic at this blip"
                onClick={(e) => { e.preventDefault(); window.location.hash = fullTopicAtBlipHash(id, renderedCurrentSubblip.id); }}
              >
                {topic.title}
              </a>
              {' → '}
              <span className="current-blip-label">
                {extractTitleFromContent(renderedCurrentSubblip.content) || 'Subblip'}
              </span>
            </span>
            <a
              className="subblip-open-full"
              data-testid="subblip-open-full"
              href={fullTopicAtBlipHash(id, renderedCurrentSubblip.id)}
              title="Show this blip in the whole topic"
              onClick={(e) => { e.preventDefault(); window.location.hash = fullTopicAtBlipHash(id, renderedCurrentSubblip.id); }}
            >
              Open full topic
            </a>
          </div>

          {/* Subblip content rendered as root */}
          <div className="subblip-content">
            <RizzomaBlip
              key={renderedCurrentSubblip.id}
              blip={renderedCurrentSubblip}
              isRoot={true}
              depth={0}
              onBlipUpdate={handleBlipUpdate}
              onAddReply={handleAddReply}
              onToggleCollapse={handleToggleCollapse}
              onDeleteBlip={handleDeleteBlip}
              onBlipRead={handleBlipRead}
              onExpand={handleExpand}
              expandedBlips={expandedBlips}
              onNavigateToSubblip={navigateToSubblip}
              forceExpanded={true}
            />
          </div>
        </div>
      )}

      {/* ========================================
          UNIFIED TOPIC META-BLIP CONTAINER
          BLB Philosophy: Topic IS the root blip
          Contains: toolbar + content + child blips + reply input
          Only shown when NOT viewing a subblip
      ======================================== */}
      {!currentSubblip && (
        <div className={`wave-panel ${isEditingTopic ? 'edit-mode' : ''} active`}>
          <BlipMenu
            isActive={true}
            isEditing={useNativeRender ? isNativeEditing : isEditingTopic}
            canEdit={isAuthed}
            canComment={isAuthed}
            editor={topicEditor || undefined}
            isTopicRoot={true}
            collapseByDefault={false}
            onToggleCollapseByDefault={undefined}
            onStartEdit={useNativeRender ? () => nativeEditControllerRef.current?.startEdit() : startEditingTopic}
            onFinishEdit={useNativeRender ? () => nativeEditControllerRef.current?.finishEdit() : finishEditingTopic}
            onShowComments={() => {
              setShowCommentsPanel(true);
              const win = window as unknown as { __rizzomaUnfoldAllActive?: boolean; __rizzomaUnfoldTimer?: ReturnType<typeof setTimeout> };
              win.__rizzomaUnfoldAllActive = true;
              if (win.__rizzomaUnfoldTimer) clearTimeout(win.__rizzomaUnfoldTimer);
              win.__rizzomaUnfoldTimer = setTimeout(() => {
                win.__rizzomaUnfoldAllActive = false;
              }, 600);
              window.dispatchEvent(new CustomEvent('rizzoma:unfold-all'));
              toast('Comments shown');
            }}
            onHideComments={() => {
              setShowCommentsPanel(false);
              (window as unknown as { __rizzomaUnfoldAllActive?: boolean }).__rizzomaUnfoldAllActive = false;
              window.dispatchEvent(new CustomEvent('rizzoma:fold-all'));
              toast('Comments hidden');
            }}
            areCommentsVisible={showCommentsPanel}
            onGetLink={() => {
              const url = `${window.location.origin}/#/topic/${id}`;
              navigator.clipboard.writeText(url).then(() => {
                toast('Topic link copied');
              }).catch(() => {
                toast('Failed to copy link', 'error');
              });
            }}
            onShowHistory={handleWavePlayback}
            onCreateInlineChild={() => {
              if (topicEditor && createInlineChildBlipRef.current) {
                const { from } = topicEditor.state.selection;
                createInlineChildBlipRef.current(from);
              }
            }}
            topicActions={{
              isFollowing,
              onToggleFollow: handleToggleFollow,
              onMarkAsRead: handleMarkTopicRead,
              onPrint: handlePrint,
              onExport: handleExportTopic,
              onCopyEmbedCode: handleCopyEmbedCode,
            }}
            metaInfo={undefined}
          />
        </div>
      )}
      {!currentSubblip && topicViewMode === 'mindmap' && (
        <MindMapView
          topicTitle={topic.title}
          topicId={id}
          rootContent={topic.content}
          blips={blips}
          displayMode={mindmapDisplayMode}
          onSelectBlip={(blipId) => {
            window.dispatchEvent(new CustomEvent('rizzoma:set-view-mode', { detail: { viewMode: 'text' } }));
            setTopicViewMode('text');
            if (blipId !== id) {
              setExpandedBlips((prev) => new Set([...prev, blipId]));
              setTimeout(() => {
                document.querySelector(`[data-blip-id="${blipId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }, 80);
            }
          }}
        />
      )}
      {!currentSubblip && topicViewMode !== 'mindmap' && (
        <div
          className={`topic-meta-blip blip-container root-blip ${isEditingTopic ? 'active edit-mode' : ''}`}
          onDoubleClick={() => {
            if (isAuthed && !isEditingTopic) {
              startEditingTopic();
            }
          }}
        >
        {/* Meta-blip body: topic content + child blips in ONE scrollable container */}
        <div className="topic-blip-body">
          {isPerfLite ? (
            <>
              <div className="topic-blip-content">
                {isEditingTopic ? (
                  <div className="topic-content-edit">
                    <EditorContent editor={topicEditor} />
                  </div>
                ) : (
                  <div
                    className="topic-content-view"
                    onClick={() => {
                      if (isAuthed && !isEditingTopic) {
                        startEditingTopic();
                      }
                    }}
                    style={{ cursor: isAuthed ? 'pointer' : undefined }}
                  >
                    {topicContentHtmlBase ? (
                      <div dangerouslySetInnerHTML={{ __html: glueThreadMarkersHtml(topicContentHtmlBase) }} />
                    ) : (
                      <h1 className="topic-title">{topic.title || 'Untitled'}</h1>
                    )}
                  </div>
                )}
                {tags.length > 0 && (
                  <div className="topic-tags">
                    {tags.map((tag, i) => <span key={i} className="topic-tag">{tag}</span>)}
                  </div>
                )}
              </div>
              <div className="topic-blip-children">
                {(() => {
                  if (!listBlips.length) return null;
                  return (
                    <div className="blip-list">
                      {listBlips.map((blip) => {
                        const text = blip.content
                          ? blip.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                          : '';
                        const label = text
                          ? text.length > 80
                            ? `${text.slice(0, 80)}…`
                            : text
                          : (blip.authorName || 'Blip');
                        const hasUnread = !blip.isRead;
                        return (
                          <div
                            key={blip.id}
                            className="rizzoma-blip perf-blip-row"
                            data-blip-id={blip.id}
                            onClick={() => handleToggleCollapse(blip.id)}
                            style={{ cursor: 'pointer' }}
                          >
                            <div className={`blip-collapsed-row perf-collapsed ${hasUnread ? 'has-unread' : ''}`}>
                              <span className={`blip-expand-icon ${hasUnread ? 'has-unread' : ''}`}>+</span>
                              <span className="blip-collapsed-label-text">{label}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
                {topicChildFooter}
              </div>
            </>
          ) : useNativeRender && nativeLookup ? (
            <div className="rizzoma-native-mode">
              <NativeWaveView
                rootBlipId={topic.id}
                contentByBlipId={nativeLookup}
                metaByBlipId={(blipId) => {
                  const findBlip = (list: BlipData[]): BlipData | null => {
                    for (const b of list) {
                      if (b.id === blipId) return b;
                      const inner = b.childBlips?.length ? findBlip(b.childBlips) : null;
                      if (inner) return inner;
                    }
                    return null;
                  };
                  const b = blipId === topic.id ? null : findBlip(renderedBlips);
                  return b ? { authorName: b.authorName, authorAvatar: b.authorAvatar, dateText: formatRizzomaDate(b.createdAt) } : null;
                }}
                canEdit={isAuthed}
                topicTitle={topic.title || 'Wave playback'}
                blips={renderedBlips.map((b) => ({
                  id: b.id,
                  label: extractTitleFromContent(b.content || '') || b.authorName || b.id,
                }))}
                editControllerRef={nativeEditControllerRef}
                onEditingChange={setIsNativeEditing}
                hideToolbar={true}
              />
            </div>
          ) : (
            <RizzomaBlip
              key={topicBlip.id}
              blip={topicBlip}
              isRoot={true}
              depth={0}
              onBlipUpdate={handleBlipUpdate}
              onAddReply={handleAddReply}
              onToggleCollapse={handleToggleCollapse}
              onDeleteBlip={handleDeleteBlip}
              onBlipRead={handleBlipRead}
              onExpand={handleExpand}
              expandedBlips={expandedBlips}
              forceExpanded={true}
              renderMode="topic-root"
              contentContainerClassName="topic-blip-content"
              childContainerClassName="topic-blip-children"
              contentClassName="topic-content-view"
              onContentClick={() => {
                if (isAuthed && !isEditingTopic) {
                  startEditingTopic();
                }
              }}
              onStartEdit={startEditingTopic}
              contentOverride={topicContentOverride}
              contentHeader={null}
              contentFooter={topicContentFooter}
              childFooter={topicChildFooter}
              // BLB: NO navigation - expand/collapse INLINE like original Rizzoma
            />
          )}
        </div>
      </div>)}

      {/* Modals */}
      <InviteModal
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
        topicId={id}
        topicTitle={topic.title}
      />
      <ShareModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        topicId={id}
        topicTitle={topic.title}
      />
      <ExportMultipleModal isOpen={showExportMultiple} onClose={() => setShowExportMultiple(false)} />
      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        topicTitle={topic?.title || 'Untitled'}
        topicId={id}
        topicContent={topic?.content || ''}
        blips={blips}
      />
      {showWavePlayback && (
        <WavePlaybackModal
          waveId={id}
          topicTitle={topic?.title || 'Untitled'}
          blips={blips.map(b => ({ id: b.id, label: b.content ? b.content.replace(/<[^>]+>/g, '').trim().slice(0, 60) || `Blip ${b.id.slice(0, 8)}` : `Blip ${b.id.slice(0, 8)}` }))}
          onClose={() => setShowWavePlayback(false)}
        />
      )}
    </div>
    </ActiveBlipProvider>
  );
}
