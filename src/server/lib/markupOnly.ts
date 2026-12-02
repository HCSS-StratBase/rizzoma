import { canonText } from './backupRefresh.js';

/** Inline formatting that is a real edit when it changes (bold, links, ...), unlike wrapper spans, list nesting
 *  and &nbsp; that an editor re-serialises on every open. */
const FORMAT_TAGS = /<(strong|b|em|i|u|s|del|code|mark|a|sub|sup)(\s[^>]*)?>/gi;
const formatSignature = (html: string): string => {
  const counts: Record<string, number> = {};
  for (const m of String(html || '').matchAll(FORMAT_TAGS)) {
    const href = /href="([^"]*)"/i.exec(m[2] || '')?.[1] || '';
    const key = `${m[1]!.toLowerCase()}|${href}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  return JSON.stringify(Object.entries(counts).sort());
};

/**
 * True when `next` differs from `prev` only in how an editor serialised it: the same text and thread markers and the
 * same inline formatting. Opening an imported topic in edit mode makes the editor save such a copy back
 * (2 Dec 2026: it stamped the topic and root with "now", deleted the root's original date and the topic list date).
 * Such a save must not count as an edit.
 */
export function isMarkupOnlyChange(prev: string, next: string): boolean {
  return prev !== next && canonText(prev) === canonText(next) && formatSignature(prev) === formatSignature(next);
}
