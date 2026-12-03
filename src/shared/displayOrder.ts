/**
 * The order in which the page SHOWS the replies of a blip, worked out from the blip's saved HTML alone, so the server can
 * number blips in reading order (Follow the green / Next goes "to the next unread blip in document order").
 *
 * The page (renderInlineHtml in client/components/blip/InlineHtmlRenderer.tsx and listChildren in RizzomaBlip.tsx) shows a
 * blip as: its text, with each inline reply put after the closest list item (else paragraph) that holds its [+] marker, once
 * everything inside that item has been shown; then replies whose id is in the text but not under a list item or paragraph;
 * then the remaining replies in order of creation. Until 3 Dec 2026 the server numbered the replies of every blip by
 * creation time only, so a reply anchored earlier in the text but created later, or a section created before the one above
 * it (imported topics), was numbered in another place than it appears, and Next started at the wrong blip and went back and
 * forth (SDS's real account, PASP: the first unread blip by the server was not the first one on the page).
 */

type Owner = { tag: 'li' | 'p'; ids: string[] };

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_THREAD_RE = /\bdata-blip-thread\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/;
const ATTR_CLASS_RE = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/;

/** Thread marker ids in the order the page puts their replies (after their closest <li>, else <p>, closes). */
export function markerOwnerOrder(html: string | null | undefined): string[] {
  if (!html) return [];
  const order: string[] = [];
  const stack: Owner[] = [];
  const popLast = (tag: 'li' | 'p'): void => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i]!.tag === tag) {
        const [owner] = stack.splice(i, 1);
        order.push(...owner!.ids);
        return;
      }
    }
  };
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = (m[2] || '').toLowerCase();
    const attrs = m[3] || '';
    if (closing) {
      if (tag === 'li' || tag === 'p') popLast(tag);
      continue;
    }
    if (tag === 'li' || tag === 'p') stack.push({ tag, ids: [] });
    const thread = ATTR_THREAD_RE.exec(attrs);
    const id = thread ? (thread[1] ?? thread[2] ?? thread[3] ?? '') : '';
    if (id) {
      const cls = ATTR_CLASS_RE.exec(attrs);
      const className = cls ? (cls[1] ?? cls[2] ?? cls[3] ?? '') : '';
      if (/\bblip-thread-marker\b/.test(className)) {
        let owner: Owner | undefined;
        for (let i = stack.length - 1; i >= 0 && !owner; i -= 1) if (stack[i]!.tag === 'li') owner = stack[i];
        for (let i = stack.length - 1; i >= 0 && !owner; i -= 1) if (stack[i]!.tag === 'p') owner = stack[i];
        if (owner) owner.ids.push(id);
      }
    }
  }
  // anything still open when the text ends is closed from the inside out
  while (stack.length) {
    const owner = stack.pop()!;
    order.push(...owner.ids);
  }
  return order;
}

/**
 * The replies of one blip in the order the page shows them. `children` must already be in creation order; the result is a
 * new array with the same elements.
 */
export function orderChildrenForDisplay<T extends { id: string }>(parentHtml: string | null | undefined, children: readonly T[]): T[] {
  if (children.length < 2) return children.slice();
  const html = parentHtml || '';
  const byId = new Map(children.map((c) => [c.id, c] as const));
  const placed = new Set<string>();
  const out: T[] = [];
  for (const id of markerOwnerOrder(html)) {
    const child = byId.get(id);
    if (child && !placed.has(id)) { placed.add(id); out.push(child); }
  }
  // mentioned in the text, but not under a list item or paragraph: shown at the end of the text
  for (const child of children) {
    if (!placed.has(child.id) && html.includes(child.id)) { placed.add(child.id); out.push(child); }
  }
  for (const child of children) {
    if (!placed.has(child.id)) { placed.add(child.id); out.push(child); }
  }
  return out;
}
