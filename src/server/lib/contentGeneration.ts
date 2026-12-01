// Editor (Yjs) generation guard for server-side content writes.
//
// The collaborative editor stores snapshots and updates per (blip, yjsGeneration) and loads them only when their
// generation equals the blip's current one. Any write that replaces a blip's or topic's content OUTSIDE the editor
// must therefore advance yjsGeneration, otherwise an open (or later) editor loads the old saved copy and saves it
// back over the new content. That is exactly how the imported PASP topic root broke twice (30 Nov 2026): a re-import
// rewrote the content with yjsGeneration 0, so the stale gen-0 snapshot stayed valid.
//
// Use `withContentGeneration(existing, next)` for every server-side update of a blip or topic document, and
// `assertContentGeneration(existing, next)` as a last line of defence in write wrappers (importer, refresh, scripts).

const gen = (v: unknown): number => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};

/** True when the editor-visible content of a blip/topic differs between the two documents. */
export function contentChanged(existing: any, next: any): boolean {
  if (!existing || !next) return false;
  if (String(existing.content ?? '') !== String(next.content ?? '')) return true;
  if (existing.type === 'topic' && 'title' in next && String(existing.title ?? '') !== String(next.title ?? '')) return true;
  return false;
}

/** Returns `next` with yjsGeneration advanced past `existing` when content changed; never lowers a generation. */
export function withContentGeneration<T extends Record<string, any>>(existing: any, next: T): T {
  if (!existing) return next;
  const current = gen(existing.yjsGeneration);
  const requested = gen(next['yjsGeneration']);
  if (contentChanged(existing, next)) {
    return { ...next, yjsGeneration: Math.max(current + 1, requested) };
  }
  // unchanged content: keep the existing generation (a lower value would revive old editor copies)
  return { ...next, yjsGeneration: Math.max(current, requested) };
}

export class ContentGenerationError extends Error {
  constructor(id: string, from: number, to: number) {
    super(`content_generation_not_advanced: ${id} content changed but yjsGeneration ${from} -> ${to}`);
  }
}

/** Throws when a content-changing write would not advance the editor generation, or would lower it. */
export function assertContentGeneration(existing: any, next: any): void {
  if (!existing || !next) return;
  if (existing.type !== 'blip' && existing.type !== 'topic') return;
  const from = gen(existing.yjsGeneration);
  const to = gen(next.yjsGeneration);
  if (to < from || (contentChanged(existing, next) && to <= from)) {
    throw new ContentGenerationError(String(existing._id ?? next._id ?? '?'), from, to);
  }
}
