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
