/**
 * Pure helpers for Follow-the-green (Next).
 *
 * The server lists the unread blips in document order (depth-first, parents before children) and gives the parent link
 * of every unread blip and of each ancestor. Next takes the first unread blip, and a folded blip above it has to be
 * opened before the target can be shown.
 */

/** Ancestors of `id`, topmost first (the topic root first, the direct parent last). Stops on a cycle. */
export function ancestorChain(parentOf: Record<string, string> | undefined, id: string): string[] {
  const chain: string[] = [];
  if (!parentOf) return chain;
  const seen = new Set<string>([id]);
  let parent = parentOf[id];
  while (parent && !seen.has(parent)) {
    chain.unshift(parent);
    seen.add(parent);
    parent = parentOf[parent];
  }
  return chain;
}

/** Candidate order for one Next click: the server's pick after the cursor first, then the list in document order. */
export function nextCandidates(unreadIds: readonly string[], serverNext: string | null | undefined): string[] {
  const out: string[] = [];
  if (serverNext && unreadIds.includes(serverNext)) out.push(serverNext);
  for (const id of unreadIds) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * Candidate order when the cursor is a blip Next itself just read (its position was known before it left the list):
 * the unread blips after it first, in document order, then the ones before it (the wrap to the top).
 */
export function candidatesAfterPosition(
  unreadIds: readonly string[],
  positionOf: Record<string, number> | undefined,
  cursorPosition: number,
): string[] {
  if (!positionOf) return [...unreadIds];
  const after: string[] = [];
  const before: string[] = [];
  for (const id of unreadIds) {
    const pos = positionOf[id];
    if (pos === undefined || pos > cursorPosition) after.push(id); else before.push(id);
  }
  return [...after, ...before];
}
