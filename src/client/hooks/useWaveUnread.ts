import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { subscribeBlipEvents, subscribeWaveUnread, ensureWaveUnreadJoin } from '../lib/socket';
import { toast } from '../components/Toast';

// Debounce helper
function debounce<T extends (...args: any[]) => any>(fn: T, delay: number): T & { cancel: () => void } {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const debounced = (...args: Parameters<T>) => {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
  debounced.cancel = () => { if (timeoutId) clearTimeout(timeoutId); };
  return debounced as T & { cancel: () => void };
}

type Snapshot = {
  unreadIds: string[];
  /** child id -> parent id for every unread blip and its ancestors (from /unread). */
  parentOf: Record<string, string>;
  /** unread id -> position in document order (from /unread). */
  positionOf: Record<string, number>;
  total: number;
  readCount: number;
  loading: boolean;
  error: string | null;
  version: number;
};

const INITIAL_STATE: Snapshot = {
  unreadIds: [],
  parentOf: {},
  positionOf: {},
  total: 0,
  readCount: 0,
  loading: false,
  error: null,
  version: 0,
};

const sameList = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};
const sameMap = <T,>(a: Record<string, T>, b: Record<string, T>): boolean => {
  let n = 0;
  for (const k in a) { n += 1; if (a[k] !== b[k]) return false; }
  let m = 0;
  for (const _k in b) m += 1; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n === m;
};

const DEBUG_KEY = 'rizzoma:debug:unread';
const isPerfMode = (): boolean => {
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
};

const debugEnabled = (): boolean => {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_KEY) === '1'; } catch { return false; }
};
const dbg = (...args: any[]) => { if (debugEnabled()) console.debug('[useWaveUnread]', ...args); };

export type MarkReadResult = { ok: true } | { ok: false; error?: string };

export type WaveUnreadState = {
  waveId: string | null;
  unreadIds: string[];
  unreadSet: Set<string>;
  /** Unread blips plus every ancestor of one: a folded blip is green while anything beneath it is unread. */
  greenSet: Set<string>;
  /** child id -> parent id for the unread blips and their ancestors. */
  parentOf: Record<string, string>;
  /** unread id -> position in document order. */
  positionOf: Record<string, number>;
  total: number;
  readCount: number;
  loading: boolean;
  error: string | null;
  version: number;
  refresh: (opts?: { silent?: boolean }) => Promise<void>;
  markBlipRead: (blipId: string) => Promise<MarkReadResult>;
  markBlipsRead: (blipIds: string[]) => Promise<MarkReadResult>;
  forceClear: () => void;
};

export function useWaveUnread(waveId: string | null): WaveUnreadState {
  const [state, setState] = useState<Snapshot>(INITIAL_STATE);
  const userIdRef = useRef<string | null>(null);
  // Blips whose read mark is still on its way to the server: a refreshed list must not bring them back as unread.
  const pendingReadRef = useRef<Set<string>>(new Set());
  // The newest unread list, read synchronously: a React state updater may run later than the line after setState, so
  // "was it unread?" cannot be answered from inside the updater (it made a press skip its server write).
  const latestUnreadRef = useRef<string[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const perfMode = isPerfMode();
  latestUnreadRef.current = state.unreadIds;

  useEffect(() => {
    if (perfMode) {
      setAuthReady(false);
      userIdRef.current = null;
      setUserId(null);
      return;
    }
    (async () => {
      try {
        const me = await api('/api/auth/me');
        if (me.ok && me.data && typeof me.data === 'object' && (me.data as any).id) {
          const id = String((me.data as any).id);
          userIdRef.current = id;
          setUserId(id);
        }
      } catch {
        userIdRef.current = null;
        setUserId(null);
      }
      setAuthReady(true);
    })();
  }, []);

  const resetState = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  // `silent` is for refreshes the page asks for by itself (a socket event): no loading flicker, and nothing is changed
  // (so nothing re-renders) when the server's list is the one the page already shows. After a press of Next the server's
  // answer is exactly the list the page built optimistically, so the echo of our own write costs a request, not a commit.
  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    if (perfMode) {
      resetState();
      return;
    }
    if (!waveId) {
      resetState();
      return;
    }
    const silent = opts?.silent === true;
    dbg('refresh:start', { waveId });
    if (typeof window !== 'undefined') {
      try { (window as any).__rizzomaUnreadLastRefresh = Date.now(); } catch {}
    }
    if (!silent) setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const resp = await api(`/api/waves/${encodeURIComponent(waveId)}/unread`);
      if (!resp.ok) {
        throw new Error(typeof resp.data === 'string' ? resp.data : 'unread_fetch_failed');
      }
      const data = resp.data as any;
      const rawIds: string[] = Array.isArray(data?.unread) ? (data.unread as string[]) : [];
      const pending = pendingReadRef.current;
      const unreadIds = pending.size > 0 ? rawIds.filter((id) => !pending.has(id)) : rawIds;
      dbg('refresh:success', { waveId, unreadCount: unreadIds.length, total: data?.total, read: data?.read });
      // The server sends plain string maps; they are used as they come instead of being copied entry by entry.
      const parentOf: Record<string, string> = data?.parentOf && typeof data.parentOf === 'object' ? data.parentOf : {};
      const positionOf: Record<string, number> = {};
      if (Array.isArray(data?.positions)) {
        const positions = data.positions as unknown[];
        for (let i = 0; i < positions.length; i += 1) {
          const id = rawIds[i];
          const pos = Number(positions[i]);
          if (id !== undefined && Number.isFinite(pos)) positionOf[id] = pos;
        }
      }
      const total = Number(data?.total || 0);
      const readCount = Number(data?.read || 0);
      setState((prev) => {
        if (
          silent && !prev.loading && prev.error === null && prev.total === total && prev.readCount === readCount
          && sameList(prev.unreadIds, unreadIds) && sameMap(prev.parentOf, parentOf) && sameMap(prev.positionOf, positionOf)
        ) return prev;
        return { unreadIds, parentOf, positionOf, total, readCount, loading: false, error: null, version: prev.version + 1 };
      });
    } catch (error) {
      console.error('Failed to refresh unread state', error);
      setState((prev) => ({
        ...prev,
        loading: false,
        error: 'Failed to load unread state',
        version: prev.version + 1,
      }));
      dbg('refresh:error', { waveId, error });
    }
  }, [waveId, resetState, perfMode]);

  useEffect(() => {
    if (perfMode) {
      resetState();
      return;
    }
    if (!waveId) {
      resetState();
      return;
    }
    void refresh();
  }, [waveId, refresh, resetState, perfMode]);

  // Create a debounced refresh to avoid hammering the server on rapid socket events
  const debouncedRefreshRef = useRef<(ReturnType<typeof debounce>) | null>(null);
  useEffect(() => {
    debouncedRefreshRef.current = debounce(() => {
      dbg('debounced:refresh');
      void refresh({ silent: true });
    }, 2000); // 2 second debounce for socket-triggered refreshes
    return () => {
      debouncedRefreshRef.current?.cancel();
    };
  }, [refresh]);

  useEffect(() => {
    if (perfMode) return undefined;
    if (!waveId || !authReady) return undefined;
    ensureWaveUnreadJoin(waveId, userIdRef.current);
    const unsubscribe = subscribeBlipEvents(waveId, (evt) => {
      const selfId = userIdRef.current;
      if (evt.userId && selfId && evt.userId === selfId && evt.action !== 'deleted') {
        // Local optimistic updates already handled.
        return;
      }
      if (evt.action === 'deleted') {
        setState((prev) => {
          if (!prev.unreadIds.includes(evt.blipId)) return prev;
          const nextUnread = prev.unreadIds.filter((id) => id !== evt.blipId);
          return {
            ...prev,
            unreadIds: nextUnread,
            total: Math.max(0, prev.total - 1),
            version: prev.version + 1,
          };
        });
        return;
      }
      dbg('blip:event', evt);
      // Use debounced refresh for socket events to avoid hammering server
      debouncedRefreshRef.current?.();
    });
    const unsubscribeWave = subscribeWaveUnread(waveId, (evt) => {
      dbg('wave:unread:event', evt);
      // Use debounced refresh for socket events
      debouncedRefreshRef.current?.();
    }, userIdRef.current);
    return () => {
      try { unsubscribe(); } catch {}
      try { unsubscribeWave(); } catch {}
    };
  }, [waveId, userId, authReady, perfMode]);

  const markBlipRead = useCallback(async (blipId: string): Promise<MarkReadResult> => {
    if (perfMode) return { ok: true };
    if (!waveId || !blipId) return { ok: true };
    if (pendingReadRef.current.has(blipId) || !latestUnreadRef.current.includes(blipId)) return { ok: true };
    // Take it out of the list at once, so the count and the green markers do not wait for the server.
    latestUnreadRef.current = latestUnreadRef.current.filter((id) => id !== blipId);
    setState((prev) => {
      if (!prev.unreadIds.includes(blipId)) return prev;
      const nextUnread = prev.unreadIds.filter((id) => id !== blipId);
      dbg('markBlipRead:optimistic', { waveId, blipId, before: prev.unreadIds.length, after: nextUnread.length });
      return {
        ...prev,
        unreadIds: nextUnread,
        readCount: Math.min(prev.total, prev.readCount + 1),
        version: prev.version + 1,
      };
    });
    pendingReadRef.current.add(blipId);
    try {
      const resp = await api(`/api/waves/${encodeURIComponent(waveId)}/blips/${encodeURIComponent(blipId)}/read`, { method: 'POST' });
      if (!resp.ok) {
        throw new Error(typeof resp.data === 'string' ? resp.data : 'mark_read_failed');
      }
      dbg('markBlipRead:success', { waveId, blipId });
      // Tell the topics list the count fell by one. Reading never changes the topic's content, so the open topic is not
      // reloaded and the list does not refetch on every press (that cost a whole topic reload per click).
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics', { detail: { reason: 'read', waveId, delta: -1 } }));
      }
      return { ok: true };
    } catch (error) {
      console.error('Failed to mark blip read', error);
      // Put back only this blip: later presses may already have removed others.
      setState((prev) => (prev.unreadIds.includes(blipId)
        ? prev
        : { ...prev, unreadIds: [blipId, ...prev.unreadIds], readCount: Math.max(0, prev.readCount - 1), version: prev.version + 1 }));
      toast('Follow-the-Green failed, please refresh', 'error');
      dbg('markBlipRead:rollback', { waveId, blipId });
      return { ok: false, error: error instanceof Error ? error.message : 'mark_read_failed' };
    } finally {
      pendingReadRef.current.delete(blipId);
    }
  }, [waveId, perfMode]);

  const markBlipsRead = useCallback(async (blipIds: string[]): Promise<MarkReadResult> => {
    if (perfMode) return { ok: true };
    if (!waveId || !Array.isArray(blipIds) || blipIds.length === 0) return { ok: true };
    let removedCount = 0;
    setState((prev) => {
      const removalSet = new Set(blipIds);
      const nextUnread = prev.unreadIds.filter((id) => {
        const remove = removalSet.has(id);
        if (remove) removedCount += 1;
        return !remove;
      });
      if (removedCount === 0) return prev;
      return {
        ...prev,
        unreadIds: nextUnread,
        readCount: Math.min(prev.total, prev.readCount + removedCount),
        version: prev.version + 1,
      };
    });
    if (removedCount === 0) return { ok: true };
    try {
      const resp = await api(`/api/waves/${encodeURIComponent(waveId)}/read`, { method: 'POST', body: JSON.stringify({ blipIds }) });
      if (!resp.ok) {
        throw new Error(typeof resp.data === 'string' ? resp.data : 'mark_read_failed');
      }
      // Same sidebar-refresh trigger for the bulk mark-read path
      // (used by Mark-topic-as-read + Follow-the-Green Next).
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('rizzoma:refresh-topics', { detail: { reason: 'read', waveId, delta: -removedCount } }));
      }
      return { ok: true };
    } catch (error) {
      console.error('Failed to mark blips read', error);
      toast('Failed to persist read state, retrying…', 'error');
      await refresh();
      return { ok: false, error: error instanceof Error ? error.message : 'mark_read_failed' };
    }
  }, [waveId, refresh]);

  const unreadSet = useMemo(() => new Set(state.unreadIds), [state.unreadIds]);
  const greenSet = useMemo(() => {
    const green = new Set(state.unreadIds);
    for (const id of state.unreadIds) {
      let parent = state.parentOf[id];
      let guard = 0;
      while (parent && !green.has(parent) && guard < 10000) {
        green.add(parent);
        parent = state.parentOf[parent];
        guard += 1;
      }
    }
    return green;
  }, [state.unreadIds, state.parentOf]);

  const forceClear = useCallback(() => {
    setState((prev) => ({
      ...prev,
      unreadIds: [],
      readCount: prev.total,
      version: prev.version + 1,
    }));
    if (typeof window !== 'undefined') {
      try { (window as any).__rizzomaUnreadOptimistic = { waveId, at: Date.now() }; } catch {}
    }
  }, [waveId]);

  return {
    waveId,
    unreadIds: state.unreadIds,
    unreadSet,
    greenSet,
    parentOf: state.parentOf,
    positionOf: state.positionOf,
    total: state.total,
    readCount: state.readCount,
    loading: state.loading,
    error: state.error,
    version: state.version,
    refresh,
    markBlipRead,
    markBlipsRead,
    forceClear,
  };
}
