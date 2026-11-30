// Keeps an inline thread marker ([+]) on the line of the word before it, as in the original Rizzoma.
//
// Why a wrapper and not a no-break space: the marker is an atomic inline (inline-block / inline-flex, or the
// native fold button with its <img>), and Chromium treats the boundary before an atomic inline as a line-break
// opportunity even after U+00A0. Measured 30 Nov 2026 on a 40-character label at 141 container widths from 180 to
// 320 px: a plain space let the marker leave its word at 30 widths, a no-break space at 25, a word joiner at 25,
// and wrapping the last word and the marker in one `white-space: nowrap` span at 0. SDS saw the marker alone on
// the next line at 390 px on imported topics (30 Nov 2026).
//
// The wrapper (`span.thread-glue`) holds a shallow copy of the formatting around the last word (bold, italic,
// link) so the word keeps its look, then the marker. Content that hangs below a marker (the native thread's
// child blips) resets `white-space` in CSS, so only the one line is affected.

export const THREAD_GLUE_CLASS = 'thread-glue';
const DEFAULT_SELECTOR = '.blip-thread-marker, .blip-thread, .blip-thread-placeholder';
const TRAILING = /(\S+)(\s*)$/; // \s includes U+00A0

const lastTextNode = (node: Node | null): Text | null => {
  if (!node) return null;
  if (node.nodeType === 3) return node as Text;
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  if (el.matches?.(DEFAULT_SELECTOR) || el.tagName === 'IMG' || el.tagName === 'BR') return null;
  for (let c = el.lastChild; c; c = c.previousSibling) {
    const t = lastTextNode(c);
    if (t && /\S/.test(t.data)) return t;
    if (t === null && c.nodeType === 1 && (c as Element).matches?.(DEFAULT_SELECTOR)) return null;
  }
  return null;
};

/** Wraps the word before `marker` together with `marker` in a nowrap span. Returns true when it wrapped. */
export function glueThreadMarker(marker: Element): boolean {
  const parent = marker.parentNode;
  if (!parent || (parent as Element).classList?.contains(THREAD_GLUE_CLASS)) return false;
  const doc = marker.ownerDocument;
  if (!doc) return false;

  // the node before the marker, skipping one whitespace-only text node (a plain space before the marker)
  let prev: Node | null = marker.previousSibling;
  let gap = '';
  if (prev && prev.nodeType === 3 && !/\S/.test((prev as Text).data)) {
    gap = '\u00a0';
    const ws = prev; prev = prev.previousSibling; ws.parentNode?.removeChild(ws);
  }
  const text = lastTextNode(prev);
  if (!text) return false;
  const m = TRAILING.exec(text.data);
  if (!m) return false;
  const word = m[1]!;
  const tail = m[2] ? '\u00a0' : gap;
  text.data = text.data.slice(0, m.index);

  // formatting elements between the word and the marker's parent, innermost first
  const chain: Element[] = [];
  for (let a = text.parentNode; a && a !== parent; a = a.parentNode) chain.push(a as Element);

  const glue = doc.createElement('span');
  glue.className = THREAD_GLUE_CLASS;
  let inner: Node = doc.createTextNode(word + tail);
  for (const a of chain) { const c = a.cloneNode(false); c.appendChild(inner); inner = c; }
  glue.appendChild(inner);
  parent.insertBefore(glue, marker);
  glue.appendChild(marker);

  // drop what the split emptied (an empty text node, an empty <strong> or <a>)
  if (!text.data) text.parentNode?.removeChild(text);
  for (const a of chain) {
    if (!a.parentNode) continue;
    if (!a.textContent && !a.querySelector('img, ' + DEFAULT_SELECTOR)) a.parentNode?.removeChild(a);
  }
  return true;
}

/** Glues every marker inside `root`. */
export function glueThreadMarkers(root: ParentNode, selector = DEFAULT_SELECTOR): number {
  let n = 0;
  for (const el of Array.from(root.querySelectorAll(selector))) {
    if (el.parentElement?.closest(selector)) continue; // a marker inside another marker's subtree is not a line marker
    if (glueThreadMarker(el)) n++;
  }
  return n;
}

/** String form for HTML that is set with innerHTML. Server-side (no document) the HTML is returned unchanged. */
export function glueThreadMarkersHtml(html: string): string {
  if (!html || typeof document === 'undefined' || !html.includes('blip-thread')) return html;
  const box = document.createElement('div');
  box.innerHTML = html;
  return glueThreadMarkers(box) ? box.innerHTML : html;
}
