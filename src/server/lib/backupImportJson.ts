// JSON-first reader for the backups of the ORIGINAL rizzoma.com (/data/backups/rizzoma-backups/data/backups-json/*.json).
//
// SDS, 2 Dec 2026: "are you importing the html or the json? Isn't the latter MUCH better?" It is: the JSON export holds
// everything the HTML export does (text, bold, italic, links, lists, folded flags, the place of every inline thread)
// and more, in a form that needs no guessing:
//   - every list item has an explicit LEVEL, so nesting is exact (the HTML reader flattened it: a sub-list became a
//     sibling list, the whole blip was wrapped in a second bullet and "T1-T4" stood at the level of their parent);
//   - every reply has its original id and an exact UTC timestamp (the HTML export prints Amsterdam wall-clock time
//     without seconds, which the HTML reader took for UTC: every time was 1 or 2 hours late);
//   - underline, strike-through and highlight colours are real marks (the HTML export has them as classes the
//     HTML reader did not know);
//   - tasks carry their deadline and state, gadgets their kind, tags their name, recipients their person.
// The result is the SAME `ParsedTopic` that the HTML reader produces, so planning, ids, users, participants, the
// editor-generation guard and the nightly merge (backupImport.ts, backupRefresh.ts) are shared and unchanged.
//
// The HTML reader stays as the cross-check (compareParsed): one migration run reports every reply whose text differs.
//
// Pictures: neither export holds picture bytes, only rizzoma.com addresses: a marked placeholder stays (as before).
import { createHash } from 'node:crypto';
import type { ParsedReply, ParsedTopic, ParseStats, ReplyAuthor } from './backupImport.js';

type JNode = any;

const THREAD = (code: number) => `${code}`;
const SAFE_HREF = /^(https?:|mailto:|tel:|\/)/i;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;');
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|bmp|svg|heic)$/i;

/** A highlight worth keeping: not transparent and not the near-white a paste leaves behind. Returns #rrggbb or null. */
export function usableHighlight(css: unknown): string | null {
  const raw = String(css ?? '').trim().toLowerCase();
  if (!raw || raw === 'transparent' || raw === 'inherit' || raw === 'none') return null;
  let r: number; let g: number; let b: number; let a = 1;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(raw);
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$/.exec(raw);
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.split('').map((c) => c + c).join('') : hex[1]!;
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
  } else if (rgb) {
    r = Number(rgb[1]); g = Number(rgb[2]); b = Number(rgb[3]); if (rgb[4] !== undefined) a = Number(rgb[4]);
  } else return null;
  if (![r, g, b].every((c) => Number.isFinite(c) && c >= 0 && c <= 255) || !(a >= 0.3)) return null;
  if (r >= 235 && g >= 235 && b >= 235) return null;               // white and the paper tones of pasted text
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

const GADGET_KINDS: Array<[RegExp, string]> = [
  [/ynm\.xml/i, 'Voting gadget (yes / no / maybe)'], [/code-highlight/i, 'Code gadget'], [/youtube/i, 'YouTube gadget'],
  [/like\.xml/i, 'Like gadget'], [/iframe\.xml/i, 'iFrame gadget'], [/google-docs/i, 'Google Docs gadget'], [/latex/i, 'LaTeX gadget'],
  [/list-gadget/i, 'List gadget'], [/image-annotation/i, 'Image annotation gadget'], [/multi-criteria/i, 'Decision gadget'],
];
export const gadgetKind = (url: string) => GADGET_KINDS.find(([re]) => re.test(url))?.[1] ?? 'Gadget';

type Marks = { bold?: boolean; italic?: boolean; underlined?: boolean; struck?: boolean; url?: string; bg?: string | null };
const wrapMarks = (inner: string, m: Marks): string => {
  let out = inner;
  if (m.italic) out = `<em>${out}</em>`;
  if (m.bold) out = `<strong>${out}</strong>`;
  if (m.struck) out = `<s>${out}</s>`;
  if (m.underlined) out = `<u>${out}</u>`;
  if (m.bg) out = `<mark class="highlight" data-color="${m.bg}" style="background-color: ${m.bg}; color: inherit">${out}</mark>`;
  if (m.url && SAFE_HREF.test(m.url.trim())) out = `<a href="${escAttr(m.url.trim())}">${out}</a>`;
  return out;
};

const dueText = (iso: unknown): string => {
  const t = Date.parse(String(iso || ''));
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
};

export function parseBackupJson(json: JNode): ParsedTopic {
  if (!json || json.type !== 'topic') throw new Error('not_a_rizzoma_json_export');
  const title = String(json.title ?? '').trim() || 'Imported topic';
  const orig = /\/topic\/([0-9a-f]{32})/.exec(String(json.url ?? ''))?.[1];
  const stats: ParseStats = { replies: 0, inlineThreads: 0, authors: 0, tags: 0, mentions: 0, images: 0, files: 0, unknownClasses: {} };
  const authors = new Set<string>();
  const unknown = (what: string) => { stats.unknownClasses[what] = (stats.unknownClasses[what] || 0) + 1; };

  const readReply = (el: JNode, isRoot: boolean): ParsedReply => {
    stats.replies += 1;
    const a = el.author || {};
    const mail = String(a.email || '').trim().toLowerCase();
    const author: ReplyAuthor = { email: mail, name: String(a.name || '') || mail || 'Unknown author', avatar: typeof a.avatar === 'string' ? a.avatar : '' };
    authors.add(mail || author.name);
    const ts = Date.parse(String(el.timestamp || ''));
    const threads: ParsedReply[][] = []; const files: ParsedReply['files'] = [];

    const addFile = (name: string, url: string, image: boolean): string => {
      if (image) stats.images += 1; else stats.files += 1;
      files.push({ name, originalUrl: url, kind: image ? 'image' : 'file', status: 'missing-in-backup' });
      return image
        ? `<em>[Image from the original Rizzoma, not part of the backup: ${esc(name)}]</em>`
        : `<em>[File from the original Rizzoma, not part of the backup: ${esc(name)}]</em>`;
    };

    const inline = (n: JNode, marks: Marks): string => {
      if (!n || typeof n !== 'object') return '';
      switch (n.type) {
        case 'text': {
          const own: Marks = {
            bold: marks.bold || n.bold === true, italic: marks.italic || n.italic === true,
            underlined: marks.underlined || n.underlined === true, struck: marks.struck || n.struckthrough === true,
            url: typeof n.url === 'string' && n.url ? n.url : marks.url,
            bg: n.bgColor !== undefined ? (usableHighlight(n.bgColor) ?? marks.bg ?? null) : marks.bg ?? null,
          };
          if (Array.isArray(n.nodes) && n.nodes.length) return n.nodes.map((c: JNode) => inline(c, own)).join('');
          const v = typeof n.value === 'string' ? n.value : '';
          return v ? wrapMarks(esc(v.replace(/\s+/g, ' ')), own) : '';
        }
        case 'thread': {
          const replies = (n.nodes || []).filter((c: JNode) => c?.type === 'reply').map((c: JNode) => readReply(c, false));
          stats.inlineThreads += 1; threads.push(replies);
          const ti = threads.length - 1;
          return replies.map((_r: ParsedReply, i: number) => THREAD(ti * 1000 + i)).join('');
        }
        case 'tag': { stats.tags += 1; const v = String(n.value ?? '').replace(/^#/, ''); return v ? `#${esc(v)} ` : ''; }
        case 'recipient': { stats.mentions += 1; return `@${esc(String(n.user?.name || n.user?.email || 'user'))}`; }
        case 'task': {
          const who = String(n.user?.name || n.user?.email || '');
          const due = dueText(n.deadline);
          return `<em>~${esc(who)}${due ? ` (due ${due})` : ''}${n.completed === true ? ' (done)' : ''}</em>`;
        }
        case 'gadget': {
          const url = String(n.url ?? '').trim();
          const label = gadgetKind(url);
          return SAFE_HREF.test(url) ? `<a href="${escAttr(url)}">${esc(label)}</a>` : `<em>[${esc(label)}]</em>`;
        }
        case 'file': {
          const name = String(n.name ?? 'file');
          const url = String(n.url ?? '');
          return addFile(name, url, !!n.preview || IMAGE_NAME.test(name));
        }
        case 'attachment': {
          const url = String(n.url ?? '');
          const name = decodeURIComponent((url.split('?')[0] || '').split('/').pop() || 'image');
          return addFile(name, url, true);
        }
        case 'paragraph': case 'listItem': return (n.nodes || []).map((c: JNode) => inline(c, marks)).join('');
        default: unknown(`json.${String(n.type)}`); return (n.nodes || []).map((c: JNode) => inline(c, marks)).join('');
      }
    };
    const tidy = (html: string): string => html.replace(/(^|>)([^<]+)/g, (_m, a1: string, t: string) => a1 + t.replace(/[ \t\r\n]{2,}/g, ' '))
      .replace(/^\s+|\s+$/g, '').replace(/<p>\s+/g, '<p>').replace(/\s+<\/p>/g, '</p>');
    const para = (n: JNode): string => tidy(inline(n, {}));

    // ---- blocks: ONE top-level <ul> whose <li> are the reply's lines; nested lists live inside their parent item
    type Entry = { depth: number; ordered: boolean; start: number; html: string };
    const topLis: string[] = [];
    let group: Entry[] = [];
    const renderGroup = (entries: Entry[]) => {
      if (!entries.length) return;
      let prev = -1;
      const es = entries.map((e) => { const depth = Math.max(0, Math.min(e.depth, prev + 1)); prev = depth; return { ...e, depth }; });
      let i = 0;
      const renderList = (depth: number): string => {
        const ordered = es[i]!.ordered; const start = es[i]!.start;
        let items = '';
        while (i < es.length && es[i]!.depth === depth && es[i]!.ordered === ordered) {
          const e = es[i]!; i += 1;
          let li = `<li><p>${e.html}</p>`;
          while (i < es.length && es[i]!.depth > depth) li += renderList(depth + 1);
          items += `${li}</li>`;
        }
        return ordered ? `<ol start="${start}">${items}</ol>` : `<ul>${items}</ul>`;
      };
      while (i < es.length) {
        const e = es[i]!; i += 1;
        const numbered = e.ordered ? `${e.start}. ` : '';
        let li = `<li><p>${numbered}${e.html}</p>`;
        while (i < es.length && es[i]!.depth > 0) li += renderList(1);
        topLis.push(`${li}</li>`);
      }
    };
    const flush = () => { renderGroup(group); group = []; };
    const blocks: JNode[] = (el.nodes || []) as JNode[];
    let first = true;
    for (const b of blocks) {
      if (b?.type === 'list') {
        const ordered = b.subtype === 'ordered'; const start = Number.isFinite(Number(b.start)) ? Number(b.start) : 1;
        const level = Number.isFinite(Number(b.level)) ? Number(b.level) : 0;
        let k = 0;
        for (const item of b.nodes || []) {
          if (item?.type !== 'listItem') continue;
          group.push({ depth: level, ordered, start: start + k, html: para(item) }); k += 1;
        }
        first = false;
      } else if (b?.type === 'paragraph') {
        const html = para(b);
        const empty = !html.replace(/<[^>]*>|\s|&nbsp;/g, '');
        if (isRoot && first && (empty || html.replace(/<[^>]*>/g, '').trim() === esc(title))) continue;   // the title line is the topic's heading
        if (empty && (topLis.length + group.length === 0)) { continue; }                                  // no leading blank lines
        flush(); topLis.push(`<li><p>${html}</p></li>`); first = false;
      } else if (b) { unknown(`json.${String(b.type)}`); flush(); topLis.push(`<li><p>${para(b)}</p></li>`); first = false; }
    }
    flush();
    while (topLis.length && /^<li><p><\/p><\/li>$/.test(topLis[topLis.length - 1]!)) topLis.pop();   // no trailing blank lines
    const html = topLis.length ? `<ul>${topLis.join('')}</ul>` : '';
    return { originalId: typeof el.id === 'string' ? el.id : undefined, author, tsRaw: String(el.timestamp || ''), createdAt: Number.isFinite(ts) ? ts : null, html, threads, files };
  };

  const top = (json.nodes || []).find((n: JNode) => n?.type === 'thread');
  const replies: ParsedReply[] = top ? (top.nodes || []).filter((c: JNode) => c?.type === 'reply').map((c: JNode, i: number) => readReply(c, i === 0)) : [];
  stats.authors = authors.size;
  return { title, originalTopicId: orig || createHash('sha1').update(JSON.stringify(json)).digest('hex').slice(0, 32), replies, stats };
}

/** Plain text of a reply's html (markers and placeholders included) for cross-checks. */
const MARK_RE = new RegExp(`${String.fromCharCode(0xe000)}\\d+${String.fromCharCode(0xe000)}`, 'g');
const plain = (html: string) => html.replace(MARK_RE, '[+]').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|\u00a0/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, '').toLowerCase();

export type ParsedComparison = { replies: { json: number; html: number }; sameOrder: boolean; titleSame: boolean; textDiffs: Array<{ index: number; originalId?: string; jsonLen: number; htmlLen: number }>; timeShiftHours: Record<string, number> };
/** Cross-check of the JSON reading against the HTML reading of the same topic: counts, order, titles, per-reply text, clock shift. */
export function compareParsed(fromJson: ParsedTopic, fromHtml: ParsedTopic): ParsedComparison {
  const flat = (p: ParsedTopic) => { const out: ParsedReply[] = []; const v = (r: ParsedReply) => { out.push(r); r.threads.forEach((t) => t.forEach(v)); }; p.replies.forEach(v); return out; };
  const a = flat(fromJson); const b = flat(fromHtml);
  const textDiffs: ParsedComparison['textDiffs'] = []; const shift: Record<string, number> = {};
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const pa = plain(a[i]!.html); const pb = plain(b[i]!.html);
    if (pa !== pb) textDiffs.push({ index: i, originalId: a[i]!.originalId, jsonLen: pa.length, htmlLen: pb.length });
    if (a[i]!.createdAt != null && b[i]!.createdAt != null) { const h = String(Math.round((b[i]!.createdAt! - a[i]!.createdAt!) / 3_600_000)); shift[h] = (shift[h] || 0) + 1; }
  }
  return { replies: { json: a.length, html: b.length }, sameOrder: a.length === b.length, titleSame: fromJson.title === fromHtml.title, textDiffs, timeShiftHours: shift };
}
