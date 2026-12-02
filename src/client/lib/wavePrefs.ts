import { api } from './api';
import { subscribeInlineCommentsVisibility } from '../components/editor/inlineCommentsVisibility';

/**
 * The signed-in user's saved inline-comment visibility for a whole topic, fetched once (one request) instead of once per
 * blip that is opened. A blip without an entry has no saved choice (it shows its inline comments). A failed request is not
 * cached, so the next blip tries again, and the caller falls back to the per-blip request.
 */
const waves = new Map<string, Promise<Record<string, boolean> | null>>();

export function waveIdOfBlip(blipId: string): string | null {
  const i = blipId.indexOf(':');
  return i > 0 ? blipId.slice(0, i) : null;
}

export function loadInlineCommentsPrefs(waveId: string): Promise<Record<string, boolean> | null> {
  let p = waves.get(waveId);
  if (!p) {
    p = api<{ prefs?: Record<string, boolean> }>(`/api/waves/${encodeURIComponent(waveId)}/inline-comments-visibility`)
      .then((r) => (r.ok && r.data && typeof r.data === 'object' && r.data.prefs && typeof r.data.prefs === 'object' ? { ...r.data.prefs } : null))
      .catch(() => null)
      .then((m) => { if (!m) waves.delete(waveId); return m; });
    waves.set(waveId, p);
  }
  return p;
}

/** A change made on this page keeps the cached copy true, so a blip opened later does not bring back an older choice. */
if (typeof window !== 'undefined') {
  subscribeInlineCommentsVisibility(({ blipId, isVisible }) => {
    const w = waveIdOfBlip(blipId);
    const p = w ? waves.get(w) : undefined;
    if (p) void p.then((m) => { if (m) m[blipId] = isVisible; });
  });
}

export function forgetWavePrefs(waveId?: string): void {
  if (waveId) waves.delete(waveId); else waves.clear();
}
