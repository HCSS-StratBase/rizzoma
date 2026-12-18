import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatLatexToPlain } from '../lib/renderLatex';
import type { BlipData } from './blip/RizzomaBlip';
import './MindMapView.css';

/**
 * Mind map, matched to rizzoma.com (parity pass of 18 Dec 2026, measured on topic AICA in both apps):
 * - everything starts folded: only the root card shows;
 * - one [+]/(−) per LINE; the children anchored on that line open beside the card, joined to that line by a
 *   tapered grey connector;
 * - children follow the order of the parent's lines (their anchor markers), not their creation date;
 * - a line's [+] is green while unread content sits anywhere beneath it;
 * - short mode shortens each label, it never drops lines.
 * Replies (children with no anchor in the parent's text) sit behind one extra toggle at the foot of the card.
 * Clicking a card still opens that blip in the text view (the legacy click was not measured).
 */

interface MindMapViewProps {
  topicTitle: string;
  topicId: string;
  rootContent?: string;
  blips: BlipData[];
  displayMode: 'short' | 'expanded';
  onSelectBlip: (blipId: string) => void;
}

export interface MindMapLine {
  text: string;
  depth: number;
  childIds: string[];
}

function cleanText(text: string): string {
  return text
    .replace(/\$\$\s*\$\$/g, '')
    .replace(/\$\$([^$]+)\$\$/g, (_m, expr: string) => formatLatexToPlain(expr))
    .replace(/\s+/g, ' ')
    .trim();
}

const MARKER_SELECTOR = '[data-blip-thread]';
const LIST_TAGS = new Set(['UL', 'OL']);

/** Text of a node without nested lists and without thread markers. */
function ownText(node: Node): string {
  let out = '';
  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) { out += child.textContent || ''; return; }
    if (child.nodeType !== 1) return;
    const el = child as Element;
    if (LIST_TAGS.has(el.tagName) || el.matches(MARKER_SELECTOR)) return;
    out += ' ' + ownText(el) + ' ';
  });
  return out;
}

/** Thread markers of a node, in document order, without those inside nested lists. */
function ownMarkers(node: Element): string[] {
  const ids: string[] = [];
  const walk = (el: Element) => {
    Array.from(el.children).forEach((child) => {
      if (LIST_TAGS.has(child.tagName)) return;
      if (child.matches(MARKER_SELECTOR)) {
        const id = child.getAttribute('data-blip-thread');
        if (id) ids.push(id);
        return;
      }
      walk(child);
    });
  };
  walk(node);
  return ids;
}

/** A blip body as the lines the mind map shows: every list item (nested ones too) or every block. */
export function parseMindMapLines(html: string, skipHeading = false): MindMapLine[] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const rootEl = doc.body.firstElementChild as Element | null;
  if (!rootEl) return [];
  if (skipHeading) rootEl.querySelectorAll('h1').forEach((h) => h.remove());

  const lines: MindMapLine[] = [];
  const items = Array.from(rootEl.querySelectorAll('li'));
  if (items.length > 0) {
    items.forEach((li) => {
      let depth = 0;
      for (let p = li.parentElement?.parentElement; p && p !== rootEl; p = p.parentElement) {
        if (p.tagName === 'LI') depth += 1;
      }
      lines.push({ text: cleanText(ownText(li)), depth, childIds: ownMarkers(li) });
    });
  } else {
    rootEl.querySelectorAll('p, blockquote, pre, h2, h3, h4, h5, h6').forEach((block) => {
      lines.push({ text: cleanText(ownText(block)), depth: 0, childIds: ownMarkers(block) });
    });
    if (lines.length === 0) {
      const text = cleanText(ownText(rootEl));
      if (text) lines.push({ text, depth: 0, childIds: ownMarkers(rootEl) });
    }
  }
  // A marker that sits outside every line belongs to the line before it (or is a reply when none exists).
  const seen = new Set(lines.flatMap((l) => l.childIds));
  const stray = Array.from(rootEl.querySelectorAll(MARKER_SELECTOR))
    .map((m) => m.getAttribute('data-blip-thread') || '')
    .filter((id) => id && !seen.has(id));
  if (stray.length && lines.length) lines[lines.length - 1].childIds.push(...stray);
  return lines.filter((l, i) => l.text || l.childIds.length || i === 0);
}

function formatLine(line: string, displayMode: 'short' | 'expanded'): string {
  if (displayMode === 'expanded') return line;
  return line.length > 38 ? `${line.slice(0, 35)}...` : line;
}

const hasUnread = (b: BlipData) => b.isRead === false || !!b.hasUnreadBeneath;

interface LineGroup {
  key: string; // `${ownerId}:${lineIndex}` or `${ownerId}:replies`
  children: BlipData[];
}

/** Children grouped by the line that anchors them, in line order; unanchored ones last (creation order). */
function groupChildren(ownerId: string, lines: MindMapLine[], children: BlipData[]): { byLine: Map<number, BlipData[]>; replies: BlipData[] } {
  const byId = new Map(children.map((c) => [c.id, c]));
  const placed = new Set<string>();
  const byLine = new Map<number, BlipData[]>();
  lines.forEach((line, idx) => {
    const own = line.childIds
      .filter((id) => byId.has(id) && !placed.has(id))
      .map((id) => { placed.add(id); return byId.get(id)!; });
    if (own.length) byLine.set(idx, own);
  });
  const replies = children.filter((c) => !placed.has(c.id)).sort((a, b) => a.createdAt - b.createdAt);
  void ownerId;
  return { byLine, replies };
}

interface BranchProps {
  ownerId: string;
  blip: BlipData | null; // null = the topic root
  lines: MindMapLine[];
  children: BlipData[];
  displayMode: 'short' | 'expanded';
  open: Set<string>;
  onToggle: (key: string) => void;
  onSelectBlip: (blipId: string) => void;
  anchorKey?: string;
  isRoot?: boolean;
}

function MindMapBranch({ ownerId, blip, lines, children, displayMode, open, onToggle, onSelectBlip, anchorKey, isRoot }: BranchProps) {
  const { byLine, replies } = useMemo(() => groupChildren(ownerId, lines, children), [ownerId, lines, children]);
  const shown = lines.length > 0 ? lines : [{ text: blip ? 'Empty blip' : 'Root', depth: 0, childIds: [] }];
  const unreadCard = blip ? blip.isRead === false : false;

  const groups: LineGroup[] = [];
  shown.forEach((_l, idx) => {
    const key = `${ownerId}:${idx}`;
    const kids = byLine.get(idx);
    if (kids && open.has(key)) groups.push({ key, children: kids });
  });
  const repliesKey = `${ownerId}:replies`;
  if (replies.length && open.has(repliesKey)) groups.push({ key: repliesKey, children: replies });

  const renderToggle = (key: string, kids: BlipData[], label: string) => {
    const isOpen = open.has(key);
    return (
      <button
        type="button"
        className={`mindmap-toggle-btn${kids.some(hasUnread) ? ' has-unread' : ''}${isOpen ? ' open' : ''}`}
        data-mm-toggle={key}
        onClick={(e) => { e.stopPropagation(); onToggle(key); }}
        title={isOpen ? `Fold ${label}` : `Unfold ${label} (${kids.length})`}
        aria-expanded={isOpen}
      >
        {isOpen ? '−' : '+'}
      </button>
    );
  };

  return (
    <div className={`mindmap-branch${isRoot ? ' depth-0' : ''}`} data-blip-id={blip ? blip.id : undefined}>
      <div
        className={`mindmap-node ${isRoot ? 'root-node ' : ''}${unreadCard ? 'unread ' : ''}${displayMode}`}
        data-mm-card={ownerId}
        data-mm-anchor={anchorKey}
        onClick={() => onSelectBlip(ownerId)}
        role="button"
        tabIndex={0}
        title={blip?.authorName ? `By ${blip.authorName}` : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectBlip(ownerId); }
        }}
      >
        <div className="mindmap-node-body">
          {shown.map((line, idx) => {
            const kids = byLine.get(idx);
            return (
              <div key={idx} className="mindmap-node-line" style={line.depth ? { paddingLeft: `${line.depth * 12}px` } : undefined}>
                {idx === 0 && unreadCard && <span className="mindmap-unread-dot" aria-label="Unread" />}
                <span className="mindmap-node-text">• {formatLine(line.text, displayMode)}</span>
                {kids && renderToggle(`${ownerId}:${idx}`, kids, `"${line.text.slice(0, 40)}"`)}
              </div>
            );
          })}
          {replies.length > 0 && (
            <div className="mindmap-node-line mindmap-replies-line">
              <span className="mindmap-node-text mindmap-replies-label">{replies.length === 1 ? '1 reply' : `${replies.length} replies`}</span>
              {renderToggle(repliesKey, replies, 'replies')}
            </div>
          )}
        </div>
      </div>
      {groups.length > 0 && (
        <div className={`mindmap-children${isRoot ? ' root-children' : ''}`}>
          {groups.map((group) => (
            <div key={group.key} className="mindmap-line-group" data-mm-group={group.key}>
              {group.children.map((child) => (
                <MindMapBranch
                  key={child.id}
                  ownerId={child.id}
                  blip={child}
                  lines={parseMindMapLines(child.content || '')}
                  children={child.childBlips || []}
                  displayMode={displayMode}
                  open={open}
                  onToggle={onToggle}
                  onSelectBlip={onSelectBlip}
                  anchorKey={group.key}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface Wedge { d: string }

/** Tapered connectors from each open line's toggle to the cards anchored on it, measured after layout. */
function useWedges(treeRef: React.RefObject<HTMLDivElement>, deps: unknown[]): Wedge[] {
  const [wedges, setWedges] = useState<Wedge[]>([]);
  const measure = useCallback(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const base = tree.getBoundingClientRect();
    const next: Wedge[] = [];
    const toggles = new Map<string, HTMLElement>();
    tree.querySelectorAll<HTMLElement>('[data-mm-toggle]').forEach((t) => toggles.set(t.getAttribute('data-mm-toggle') || '', t));
    tree.querySelectorAll<HTMLElement>('[data-mm-anchor]').forEach((card) => {
      const key = card.getAttribute('data-mm-anchor');
      const from = key ? toggles.get(key) : undefined;
      if (!from) return;
      const a = from.getBoundingClientRect();
      const b = card.getBoundingClientRect();
      if (!a.width || !b.width) return;
      const x0 = a.right - base.left;
      const y0 = a.top + a.height / 2 - base.top;
      const x1 = b.left - base.left;
      const firstLine = card.querySelector('.mindmap-node-line')?.getBoundingClientRect();
      const yc = (firstLine ? firstLine.top + firstLine.height / 2 : b.top + 12) - base.top;
      const half = Math.min(9, Math.max(4, (firstLine?.height || 16) / 2));
      next.push({ d: `M${x0},${y0 - 1} L${x1},${yc - half} L${x1},${yc + half} L${x0},${y0 + 1} Z` });
    });
    setWedges((prev) => (prev.length === next.length && prev.every((w, i) => w.d === next[i].d) ? prev : next));
  }, [treeRef]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(measure, deps);
  useEffect(() => {
    const tree = treeRef.current;
    if (!tree || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => measure());
    ro.observe(tree);
    return () => ro.disconnect();
  }, [treeRef, measure]);
  return wedges;
}

/**
 * Interactive horizontal Mind Map view matching legacy Rizzoma's compact grey-node tree.
 */
export function MindMapView({ topicTitle, topicId, rootContent, blips, displayMode, onSelectBlip }: MindMapViewProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  useEffect(() => { setOpen(new Set()); }, [topicId]);
  const onToggle = useCallback((key: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const rootLines = useMemo(() => {
    const parsed = rootContent ? parseMindMapLines(rootContent, true) : [];
    return parsed.length ? parsed : [{ text: topicTitle || 'Root', depth: 0, childIds: [] }];
  }, [rootContent, topicTitle]);

  const treeRef = useRef<HTMLDivElement>(null);
  const wedges = useWedges(treeRef, [open, displayMode, blips, rootLines]);

  return (
    <div className="mindmap-container" data-testid="mindmap-view" data-display-mode={displayMode}>
      <h1 className="mindmap-root-heading" onClick={() => onSelectBlip(topicId)}>
        {topicTitle || 'Untitled Topic'}
      </h1>
      <div className="mindmap-tree" ref={treeRef}>
        <svg className="mindmap-wedges" aria-hidden="true">
          {wedges.map((w, i) => <path key={i} className="mindmap-wedge" d={w.d} />)}
        </svg>
        <MindMapBranch
          ownerId={topicId}
          blip={null}
          lines={rootLines}
          children={blips}
          displayMode={displayMode}
          open={open}
          onToggle={onToggle}
          onSelectBlip={onSelectBlip}
          isRoot
        />
        {blips.length === 0 && <div className="mindmap-empty">No blips in this topic yet.</div>}
      </div>
    </div>
  );
}
