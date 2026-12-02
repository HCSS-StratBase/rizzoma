// Server-side import of a topic from the HTML export of the ORIGINAL rizzoma.com (the nightly backup format,
// /data/backups/rizzoma-backups/data/backups/*.html). Admin-only by construction: it is a library for the CLI
// script scripts/import-rizzoma-backup.mjs, which needs shell access to the server and to CouchDB; nothing here is
// reachable from the HTTP API.
//
// What it keeps: every reply as a blip with its ORIGINAL author (matched by e-mail to an existing user, otherwise a
// labelled credential-less placeholder user, the same kind of document an invitation creates, which the person
// claims by signing in with that e-mail) and its ORIGINAL time; the thread nesting (a thread inside a bullet
// becomes child blips with an inline [+] marker; replies after the first of the top thread become root-level
// blips); bold, italic, links, lists, tags (#word stays text, the reader draws it as a tag); @mentions as plain text
// (no mention document, so nobody is notified).
//
// Images: the export holds NO image bytes, only links to rizzoma.com (and to Google's CDN for pasted
// pictures). Fetching them is not allowed, so every such image becomes a clearly marked placeholder and is
// listed in the blip's `importedFiles` with its original link and status `missing-in-backup`. Only a `data:` URI
// found in an <img> is real bytes: that one is stored in the app's own file store and referenced as /uploads/<id>.
//
// Idempotent: every id is derived from the original topic id and the position of the reply, so a second run
// updates in place (or reports `unchanged`) and never duplicates.
import { withContentGeneration, assertContentGeneration } from './contentGeneration.js';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { ensureBlbHtml, ensureTopicBlbHtml } from '../../shared/blbContent.js';

type PNode = any;

export type ImportedFile = { name: string; originalUrl: string; kind: 'image' | 'file'; status: 'missing-in-backup' | 'stored'; uploadId?: string };
export type ReplyAuthor = { email: string; name: string; avatar: string };
export type ParsedReply = {
  /** The reply's id in the ORIGINAL Rizzoma (only the JSON export carries it). */
  originalId?: string;
  author: ReplyAuthor;
  tsRaw: string;
  createdAt: number | null;
  /** Reply HTML with <n> placeholders where an inline thread was anchored and <n> where real image bytes sit. */
  html: string;
  threads: ParsedReply[][];
  files: Array<ImportedFile & { bytes?: Buffer }>;
};
export type ParseStats = { replies: number; inlineThreads: number; authors: number; tags: number; mentions: number; images: number; files: number; unknownClasses: Record<string, number> };
export type ParsedTopic = { title: string; originalTopicId: string; replies: ParsedReply[]; stats: ParseStats };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;');
const attr = (n: PNode, name: string): string => (n?.attrs || []).find((a: any) => a.name === name)?.value ?? '';
const classes = (n: PNode): string[] => attr(n, 'class').split(/\s+/).filter(Boolean);
const hasClass = (n: PNode, c: string) => classes(n).includes(c);
const isEl = (n: PNode) => typeof n?.tagName === 'string';
const textOf = (n: PNode): string => n.nodeName === '#text' ? n.value : (n.childNodes || []).map(textOf).join('');
const findNode = (n: PNode, pred: (x: PNode) => boolean): PNode | null => {
  if (isEl(n) && pred(n)) return n;
  for (const c of n.childNodes || []) { const r = findNode(c, pred); if (r) return r; }
  return null;
};

/** "2021-10-7 5:16 PM" (the export's tooltip) to epoch ms. The export does not state its time zone: `offsetMinutes` is the zone of its clock, default UTC. */
export function parseExportTimestamp(raw: string, offsetMinutes = 0): number | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(raw.trim());
  if (!m) return null;
  let h = Number(m[4]);
  if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[5])) - offsetMinutes * 60_000;
}

const THREAD = (code: number) => `${code}`;
const SAFE_HREF = /^(https?:|mailto:|\/)/i;
const KNOWN_CLASSES = new Set(['export-text', 'export-paragraph', 'export-list-item', 'export-list', 'export-reply', 'export-thread', 'export-thread-folded', 'export-reply-author', 'export-reply-timestamp', 'export-reply-author-no-avatar']);

export function parseBackupHtml(html: string, opts: { offsetMinutes?: number } = {}): ParsedTopic {
  const doc: PNode = parse(html);
  const content = findNode(doc, (n) => hasClass(n, 'export-content'));
  if (!content) throw new Error('not_a_rizzoma_export');
  const h1 = findNode(content, (n) => n.tagName === 'h1');
  const title = (h1 ? textOf(h1).trim() : '') || 'Imported topic';
  const topicLink = findNode(content, (n) => n.tagName === 'a' && /\/topic\//.test(attr(n, 'href')));
  const orig = /\/topic\/([0-9a-f]{32})/.exec(attr(topicLink, 'href'));
  const stats: ParseStats = { replies: 0, inlineThreads: 0, authors: 0, tags: 0, mentions: 0, images: 0, files: 0, unknownClasses: {} };
  const authors = new Set<string>();

  const readReply = (el: PNode): ParsedReply => {
    stats.replies += 1;
    const aEl = findNode(el, (n) => hasClass(n, 'export-reply-author'));
    const mail = aEl ? attr(aEl, 'href').replace(/^mailto:/i, '').trim().toLowerCase() : '';
    const bg = aEl ? /url\(([^)]+)\)/.exec(attr(aEl, 'style')) : null;
    const avatar = bg && !/rizzoma\.com/i.test(bg[1]) ? bg[1].replace(/^["']|["']$/g, '') : '';
    const author: ReplyAuthor = { email: mail, name: (aEl ? attr(aEl, 'title') : '') || mail || 'Unknown author', avatar };
    authors.add(mail || author.name);
    const tsEl = findNode(el, (n) => hasClass(n, 'export-reply-timestamp'));
    const tsRaw = tsEl ? attr(tsEl, 'title') : '';
    const threads: ParsedReply[][] = []; const files: ParsedReply['files'] = [];

    const inline = (n: PNode): string => {
      if (n.nodeName === '#text') return esc(n.value.replace(/\s+/g, ' '));
      if (!isEl(n)) return '';
      const cls = classes(n);
      if (cls.includes('export-reply-info') || n.tagName === 'style' || n.tagName === 'script') return '';
      if (cls.includes('export-thread-control')) return '';           // the control only precedes its thread
      if (cls.includes('export-thread')) {
        const replies = (n.childNodes || []).filter((c: PNode) => isEl(c) && hasClass(c, 'export-reply')).map(readReply);
        stats.inlineThreads += 1; threads.push(replies);
        const ti = threads.length - 1;
        return replies.map((_r: ParsedReply, i: number) => THREAD(ti * 1000 + i)).join('');
      }
      const kids = () => (n.childNodes || []).map(inline).join('');
      if (cls.includes('export-text-bold')) return `<strong>${kids()}</strong>`;
      if (cls.includes('export-text-italic')) return `<em>${kids()}</em>`;
      if (cls.includes('export-tag')) { stats.tags += 1; return `${esc(textOf(n))} `; }
      if (cls.includes('export-recipient')) { stats.mentions += 1; return esc(textOf(n)); }
      if (cls.includes('export-file') || cls.includes('export-attachment')) {
        const img = findNode(n, (x) => x.tagName === 'img');
        const href = attr(n, 'href'); const name = (img && attr(img, 'title')) || textOf(n).trim() || 'file';
        if (img) {
          stats.images += 1;
          const src = attr(img, 'src');
          const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(src);
          if (m) {
            files.push({ name, originalUrl: '', kind: 'image', status: 'stored', bytes: Buffer.from(m[2]!, 'base64') });
            return `${files.length - 1}`;
          }
          files.push({ name, originalUrl: href || src, kind: 'image', status: 'missing-in-backup' });
          return `<em>[Image from the original Rizzoma, not part of the backup: ${esc(name)}]</em>`;
        }
        stats.files += 1;
        files.push({ name, originalUrl: href, kind: 'file', status: 'missing-in-backup' });
        return `<em>[File from the original Rizzoma, not part of the backup: ${esc(name)}]</em>`;
      }
      if (cls.includes('export-link') || n.tagName === 'a') {
        const href = attr(n, 'href');
        return SAFE_HREF.test(href) ? `<a href="${escAttr(href)}">${kids()}</a>` : kids();
      }
      if (n.tagName === 'br') return '<br>';
      if (n.tagName === 'img') return '';
      for (const c of cls) {
        if (c.startsWith('export-') && !KNOWN_CLASSES.has(c)) { const k = `${n.tagName}.${c}`; stats.unknownClasses[k] = (stats.unknownClasses[k] || 0) + 1; }
      }
      return kids();
    };
    const isList = (n: PNode) => isEl(n) && (n.tagName === 'ul' || n.tagName === 'ol' || hasClass(n, 'export-list'));
    const isPara = (n: PNode) => isEl(n) && hasClass(n, 'export-paragraph');
    const list = (ul: PNode): string => {
      const items = (ul.childNodes || []).filter((c: PNode) => isEl(c) && (c.tagName === 'li' || hasClass(c, 'export-list-item')));
      return `<ul>${items.map((li: PNode) => {
        const kids: PNode[] = li.childNodes || [];
        return `<li><p>${kids.filter((c) => !isList(c)).map(inline).join('')}</p>${kids.filter(isList).map(list).join('')}</li>`;
      }).join('')}</ul>`;
    };
    // paragraphs and lists stay blocks; a loose run of inline content becomes one paragraph
    const blocks = (children: PNode[]): string => {
      let out = ''; let run = '';
      const flush = () => { if (run.replace(/<[^>]*>|\s/g, '')) out += `<p>${run}</p>`; run = ''; };
      for (const c of children) {
        if (isPara(c)) { flush(); out += `<p>${(c.childNodes || []).map(inline).join('')}</p>`; }
        else if (isList(c)) { flush(); out += list(c); }
        else run += inline(c);
      }
      flush();
      return out;
    };
    const body = (el.childNodes || []).filter((c: PNode) => !(isEl(c) && hasClass(c, 'export-reply-info')));
    return { author, tsRaw, createdAt: parseExportTimestamp(tsRaw, opts.offsetMinutes), html: blocks(body).replace(/<p>\s+/g, '<p>').replace(/\s+<\/p>/g, '</p>'), threads, files };
  };

  const top = findNode(content, (n) => hasClass(n, 'export-thread'));
  const replies = top ? (top.childNodes || []).filter((c: PNode) => isEl(c) && hasClass(c, 'export-reply')).map(readReply) : [];
  stats.authors = authors.size;
  return { title, originalTopicId: orig?.[1] || createHash('sha1').update(html).digest('hex').slice(0, 32), replies, stats };
}

// ---------------------------------------------------------------------------------------------------------------

export type ImportDeps = {
  /** Returns the document or null when it does not exist. */
  getDoc(id: string): Promise<any | null>;
  insertDoc(doc: any): Promise<void>;
  updateDoc(doc: any): Promise<void>;
  findUserByEmail(email: string): Promise<any | null>;
  /** Copies real bytes into the app's own file store. Without it a data: image is reported, not stored. */
  storeFile?(args: { bytes: Buffer; name: string; waveId: string; blipId: string; uploaderId: string }): Promise<{ id: string; url: string }>;
};
export type ImportOptions = {
  idPrefix?: string;            // topic id = prefix + original topic id; default '' (the original id)
  titlePrefix?: string;         // e.g. 'ZZ SCRATCH ' for a trial run
  offsetMinutes?: number;       // zone of the export's clock (parse time), default UTC: the export does not say
  extraParticipants?: Array<{ email: string; role: 'viewer' | 'commenter' | 'editor' }>;
  /** Only people who already have an account in this app become participants, and no placeholder user is written:
   *  an author without an account keeps the name on the blip and the canonical id (so a later sign-in with that
   *  e-mail owns the blips), but gains no access to the topic. Used for bulk imports of real topics. */
  accountsOnly?: boolean;
  /** Mark every imported blip as read for the topic's participants (the export holds no read state), so an import
   *  does not flood people with green markers for history they had already read in the original. */
  markRead?: boolean;
  /** Id of the k-th planned blip (depth-first, root reply excluded); default `<topicId>:bi<k>`. */
  idFor?: (k: number) => string;
  /** Who OWNS the topic here (SDS, 1 Dec 2026: "I want to be the owner of all of these topics, not that L avatar").
   *  The topic's authorId, its root picture and the owner participant row are this person's; the original author
   *  stays on record (originalAuthor*) and keeps editor access, and every blip keeps its own author and date. */
  owner?: { id: string; email: string };
  dryRun?: boolean;
  now?: number;
};
export type ImportReport = {
  topicId: string; title: string; dryRun: boolean;
  blips: { planned: number; created: number; updated: number; unchanged: number };
  topic: 'created' | 'updated' | 'unchanged' | 'dry-run';
  users: { matched: Array<{ email: string; id: string }>; placeholders: Array<{ email: string; name: string; id: string }>; withoutAccount: Array<{ email: string; name: string; id: string }> };
  participants: Array<{ email: string; role: string }>;
  readMarkers: number;
  files: { stored: number; missingInBackup: number; list: ImportedFile[] };
  stats: ParseStats; parsedTimes: { with: number; without: number };
  /** replies too large to show inline: stored as a preview plus a separate full-text document */
  hugeBlips?: Array<{ blipId: string; bytes: number; paragraphs: number; textTruncated: boolean }>;
};

export const canonicalUserIdForEmail = (email: string) => `user:email:${createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex')}`;
const normEmail = (e: string) => e.trim().toLowerCase();

/** Deterministic ids in depth-first order, so a second run addresses the same documents. `idFor(k)` overrides the
 *  id of the k-th planned blip (the nightly refresh keeps existing ids by the original blip id and gives new replies
 *  an id of their own, so a reply inserted in the middle does not shift every later id). */
export function planBlips(topicId: string, parsed: ParsedTopic, idFor?: (k: number) => string) {
  type Planned = { id: string; parentId: string | null; reply: ParsedReply; childIds: string[][] };
  const planned: Planned[] = []; let n = 0;
  const visit = (reply: ParsedReply, parentId: string | null): string => {
    const k = n++;
    const id = idFor ? idFor(k) : `${topicId}:bi${k}`;
    const p: Planned = { id, parentId, reply, childIds: [] };
    planned.push(p);
    reply.threads.forEach((thread, ti) => { p.childIds[ti] = thread.map((r) => visit(r, id)); });
    return id;
  };
  const [first, ...rest] = parsed.replies;
  const rootChildIds: string[][] = [];
  if (first) first.threads.forEach((thread, ti) => { rootChildIds[ti] = thread.map((r) => visit(r, null)); });
  rest.forEach((r) => visit(r, null));
  return { planned, rootChildIds };
}

// The [+] stays on the line of the word before it, as in the original (whose export has no space there): a plain
// space before the marker let it wrap onto a line of its own (SDS, 30 Nov 2026), so it becomes a no-break space.
const keepMarkerWithWord = (html: string): string =>
  html.replace(/(\S)[ \t\n]*(<span class="blip-thread-marker")/g, '$1&nbsp;$2');

const withMarkers = (html: string, childIds: string[][], uploads: Map<number, string>, fileNames: string[]): string =>
  keepMarkerWithWord(html
    .replace(/(\d+)/g, (_m, code) => {
      const c = Number(code); const id = childIds[Math.floor(c / 1000)]?.[c % 1000];
      return id ? `<span class="blip-thread-marker" data-blip-thread="${id}">+</span>` : '';
    })
    .replace(/(\d+)/g, (_m, i) => {
      const u = uploads.get(Number(i)); const name = fileNames[Number(i)] || 'image';
      return u ? `<img src="${escAttr(u)}" alt="${escAttr(name)}">` : `<em>[Image from the original Rizzoma, not stored: ${esc(name)}]</em>`;
    }));


/** CouchDB refuses a document over its max_document_size. The live limit is 64 MB (raised from the 8 MB default on 2 Dec 2026, after one
 *  reply of the original held 30 MB); MAX_BLIP_HTML_BYTES stays below it with room for JSON escaping. A reply above it is cut at a paragraph
 *  boundary and ends with a visible notice; the full text stays in the original's backup file. Nothing is cut silently, and a smaller reply
 *  is never touched. */
export const MAX_BLIP_HTML_BYTES = 48_000_000;
/** A reply above this size does not go into the blip as it is: a browser builds about 40 DOM nodes per paragraph, and opening the 5.4 MB
 *  version of the 30 MB reply froze a tab for 33 s in one task (62 s to open, 800,000 nodes). Such a reply is stored as a short preview
 *  with a link, and its full text as a separate document (type blip_fulltext) that is read only on request. */
export const HUGE_BLIP_BYTES = 1_500_000;
export const HUGE_BLIP_PREVIEW_PARAGRAPHS = 40;

const closeOpenTags = (cut: string): string => {
  const open: string[] = [];
  for (const m of cut.matchAll(/<(\/?)(ul|ol|li|blockquote)\b[^>]*>/g)) { if (m[1]) open.pop(); else open.push(m[2]!); }
  return open.reverse().map((t) => `</${t}>`).join('');
};
/** Cut html at the last paragraph or list item that ends before maxChars; the tags left open are returned closed. */
const cutHtmlAtParagraph = (html: string, maxChars: number): string => {
  let cut = html.slice(0, Math.max(0, Math.floor(maxChars)));
  const end = Math.max(cut.lastIndexOf('</p>'), cut.lastIndexOf('</li>'));
  cut = end > 0 ? cut.slice(0, end + (cut.startsWith('</li>', end) ? 5 : 4)) : cut;
  return cut;
};
export function limitBlipHtml(html: string, originalId: string, max = MAX_BLIP_HTML_BYTES): string {
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes <= max) return html;
  const cut = cutHtmlAtParagraph(html, max * 0.9);
  const notice = `<p><em>[Cut by the import: this reply of the original (${esc(originalId)}) held ${(bytes / 1e6).toFixed(1)} MB of text, more than the database accepts for one blip. The full text is in the original's backup.]</em></p>`;
  return cut + notice + closeOpenTags(cut);
}

export interface HugeBlipParts { stub: string; text: string; bytes: number; paragraphs: number; textTruncated: boolean }
const decodeEntities = (t: string): string => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** Plain text of a blip's html, one paragraph or list item per line (thread markers dropped). */
export function blipHtmlToLines(html: string): string {
  return decodeEntities(String(html || '')
    .replace(/<span[^>]*data-blip-thread="[^"]*"[^>]*>[^<]*<\/span>/g, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n').replace(/\n\s*\n+/g, '\n').trim();
}
/** Split a blip too large to show inline into a preview (the blip's own content) and the full text (a document of its own). */
export function hugeBlipParts(html: string, blipId: string, originalId: string): HugeBlipParts {
  const bytes = Buffer.byteLength(html, 'utf8');
  const paragraphs = (html.match(/<\/p>/g) || []).length;
  let cutAt = 0; let seen = 0;
  for (const m of html.matchAll(/<\/p>/g)) { seen += 1; cutAt = (m.index ?? 0) + 4; if (seen >= HUGE_BLIP_PREVIEW_PARAGRAPHS) break; }
  const head = cutHtmlAtParagraph(html.slice(0, cutAt || Math.min(html.length, 60_000)), 200_000);
  const url = `/api/blips/${encodeURIComponent(blipId).replace(/%3A/gi, ':')}/full-text`;
  const notice = `<p><em>[This reply of the original (${esc(originalId)}) holds ${(bytes / 1e6).toFixed(1)} MB of text in ${paragraphs.toLocaleString('en-US')} paragraphs, too much to show inline. The first ${HUGE_BLIP_PREVIEW_PARAGRAPHS} paragraphs are shown here. <a href="${url}" target="_blank" rel="noopener">Open the full text</a> (plain text, new tab).]</em></p>`;
  let text = blipHtmlToLines(html);
  let textTruncated = false;
  if (Buffer.byteLength(text, 'utf8') > MAX_BLIP_HTML_BYTES) {
    text = text.slice(0, Math.floor(MAX_BLIP_HTML_BYTES * 0.9)); text = text.slice(0, text.lastIndexOf('\n') + 1) + '\n[Cut by the import: more text than the database accepts for one document. The full text is in the original\'s backup.]\n';
    textTruncated = true;
  }
  return { stub: head + notice + closeOpenTags(head), text, bytes, paragraphs, textTruncated };
}

export async function importParsedTopic(parsed: ParsedTopic, deps: ImportDeps, opts: ImportOptions = {}): Promise<ImportReport> {
  const now = opts.now ?? Date.now();
  const topicId = `${opts.idPrefix ?? ''}${parsed.originalTopicId}`;
  const title = `${opts.titlePrefix ?? ''}${parsed.title}`;
  const dry = !!opts.dryRun;
  const report: ImportReport = {
    topicId, title, dryRun: dry, blips: { planned: 0, created: 0, updated: 0, unchanged: 0 }, topic: 'dry-run',
    users: { matched: [], placeholders: [], withoutAccount: [] }, participants: [], readMarkers: 0, files: { stored: 0, missingInBackup: 0, list: [] }, stats: parsed.stats, parsedTimes: { with: 0, without: 0 },
  };

  const upsert = async (doc: any): Promise<'created' | 'updated' | 'unchanged'> => {
    const existing = await deps.getDoc(doc._id);
    if (!existing) { if (!dry) await deps.insertDoc(doc); return 'created'; }
    const canon = (d: any) => { const { _rev, ...rest } = d; return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]])); };
    // re-import: never reset the editor generation (doc carries 0); advance it when the content changes, or a saved
    // editor copy of the old content stays valid and is saved back over the import (PASP root, 30 Nov 2026)
    const merged = withContentGeneration(existing, { ...existing, ...doc });
    if (canon(merged) === canon(existing)) return 'unchanged';
    assertContentGeneration(existing, merged);
    if (!dry) await deps.updateDoc({ ...merged, _rev: existing._rev });
    return 'updated';
  };

  // --- people: by e-mail to an existing user, else a labelled placeholder (written only on a real run)
  const userIds = new Map<string, string>();
  const keyOf = (a: ReplyAuthor) => normEmail(a.email) || `name:${a.name}`;
  const resolveUser = async (a: ReplyAuthor): Promise<string> => {
    const key = keyOf(a);
    const known = userIds.get(key); if (known) return known;
    const email = normEmail(a.email);
    const found = email ? await deps.findUserByEmail(email) : null;
    if (found?._id) { userIds.set(key, found._id); report.users.matched.push({ email, id: found._id }); return found._id; }
    const id = email ? canonicalUserIdForEmail(email) : `user:import:${createHash('sha256').update(a.name).digest('hex')}`;
    if (opts.accountsOnly) { userIds.set(key, id); report.users.withoutAccount.push({ email, name: a.name, id }); return id; }
    if (!(await deps.getDoc(id)) && !dry) {
      await deps.insertDoc({
        _id: id, type: 'user', email, name: a.name, ...(a.avatar ? { avatar: a.avatar } : {}),
        placeholder: true, importedFrom: 'rizzoma.com backup', createdAt: now, updatedAt: now,
      });
    }
    userIds.set(key, id); report.users.placeholders.push({ email, name: a.name, id });
    return id;
  };
  const authorsAll: ReplyAuthor[] = [];
  const times: number[] = [];
  const collect = (r: ParsedReply) => {
    authorsAll.push(r.author);
    if (r.createdAt) { times.push(r.createdAt); report.parsedTimes.with++; } else report.parsedTimes.without++;
    r.threads.forEach((t) => t.forEach(collect));
  };
  parsed.replies.forEach(collect);
  for (const a of authorsAll) await resolveUser(a);
  const uid = (a: ReplyAuthor) => userIds.get(keyOf(a))!;
  const firstTs = times.length ? Math.min(...times) : now; const lastTs = times.length ? Math.max(...times) : now;

  const { planned, rootChildIds } = planBlips(topicId, parsed, opts.idFor);
  report.blips.planned = planned.length;
  const rootReply = parsed.replies[0];
  const originalAuthorId = rootReply ? uid(rootReply.author) : await resolveUser({ email: '', name: 'Unknown author', avatar: '' });
  const topicAuthorId = opts.owner?.id ?? originalAuthorId;

  const resolveFiles = async (reply: ParsedReply, blipId: string) => {
    const uploads = new Map<number, string>(); const list: ImportedFile[] = [];
    for (let i = 0; i < reply.files.length; i++) {
      const f = reply.files[i]!;
      if (f.bytes && deps.storeFile && !dry) {
        const stored = await deps.storeFile({ bytes: f.bytes, name: f.name, waveId: topicId, blipId, uploaderId: uid(reply.author) });
        uploads.set(i, stored.url); list.push({ name: f.name, originalUrl: '', kind: f.kind, status: 'stored', uploadId: stored.id }); report.files.stored++;
      } else if (f.bytes && dry) {
        uploads.set(i, '/uploads/(dry-run)'); list.push({ name: f.name, originalUrl: '', kind: f.kind, status: 'stored' }); report.files.stored++;
      } else {
        list.push({ name: f.name, originalUrl: f.originalUrl, kind: f.kind, status: 'missing-in-backup' }); report.files.missingInBackup++;
      }
    }
    report.files.list.push(...list);
    return { uploads, names: reply.files.map((f) => f.name), list };
  };

  // the root reply is the topic body; its first paragraph is dropped when it only repeats the title
  let rootHtml = ''; let rootFiles: ImportedFile[] = [];
  if (rootReply) {
    const f = await resolveFiles(rootReply, topicId); rootFiles = f.list;
    rootHtml = withMarkers(rootReply.html, rootChildIds, f.uploads, f.names)
      .replace(/^<p>([^<]*)<\/p>/, (m, t: string) => t.trim() === esc(parsed.title) ? '' : m)
      // an empty paragraph left before the first list would become an empty top-level bullet with the real
      // top-level bullets nested under it (seen on the PASP topic, 30 Nov 2026)
      .replace(/^(?:\s*<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>)+\s*/, '');
  }
  for (const p of planned) {
    const { uploads, names, list } = await resolveFiles(p.reply, p.id);
    const created = p.reply.createdAt ?? firstTs;
    const fullHtml = ensureBlbHtml(withMarkers(p.reply.html, p.childIds, uploads, names));
    // a reply too large to show inline: preview in the blip, full text in a document of its own (see HUGE_BLIP_BYTES)
    const huge = Buffer.byteLength(fullHtml, 'utf8') > HUGE_BLIP_BYTES ? hugeBlipParts(fullHtml, p.id, p.reply.originalId ?? p.id) : null;
    const r = await upsert({
      _id: p.id, type: 'blip', waveId: topicId, parentId: p.parentId,
      content: huge ? huge.stub : limitBlipHtml(fullHtml, p.reply.originalId ?? p.id),
      ...(huge ? { fullText: { docId: `blip_fulltext:${p.id}`, bytes: huge.bytes, paragraphs: huge.paragraphs, textTruncated: huge.textTruncated } } : {}),
      createdAt: created, updatedAt: created, yjsGeneration: 0,
      authorId: uid(p.reply.author), authorName: p.reply.author.name, ...(p.reply.author.avatar ? { authorAvatar: p.reply.author.avatar } : {}),
      deleted: false, isFoldedByDefault: true,
      importedFrom: { source: 'rizzoma.com backup', originalTopicId: parsed.originalTopicId, originalTime: p.reply.tsRaw, originalAuthorEmail: p.reply.author.email },
      ...(list.length ? { importedFiles: list } : {}),
    });
    report.blips[r]++;
    if (huge) {
      const docId = `blip_fulltext:${p.id}`;
      const doc = { _id: docId, type: 'blip_fulltext', waveId: topicId, blipId: p.id, text: huge.text, bytes: huge.bytes, paragraphs: huge.paragraphs,
        textTruncated: huge.textTruncated, createdAt: created, updatedAt: created,
        importedFrom: { source: 'rizzoma.com backup', originalTopicId: parsed.originalTopicId, originalReplyId: p.reply.originalId ?? '' } };
      const ex = await deps.getDoc(docId);
      if (!ex) { if (!dry) await deps.insertDoc(doc); } else if (ex.text !== doc.text && !dry) await deps.updateDoc({ ...ex, ...doc, _rev: ex._rev });
      (report.hugeBlips ||= []).push({ blipId: p.id, bytes: huge.bytes, paragraphs: huge.paragraphs, textTruncated: huge.textTruncated });
    }
  }

  const originalAvatars: Record<string, string> = {};
  for (const a of authorsAll) { const id = uid(a); if (a.avatar && /^https:\/\//.test(a.avatar) && !originalAvatars[id]) originalAvatars[id] = a.avatar; }
  const t = await upsert({
    _id: topicId, type: 'topic', title, content: ensureTopicBlbHtml(title, rootHtml),
    authorId: topicAuthorId, createdAt: firstTs, updatedAt: lastTs, yjsGeneration: 0,
    // the root blip shows its own last edit and its author's picture, as in the original; updatedAt stays the
    // topic's latest activity (the topic list sorts by it)
    ...(rootReply?.createdAt ? { rootUpdatedAt: rootReply.createdAt } : {}),
    ...(rootReply?.author.avatar && !opts.owner ? { rootAuthorAvatar: rootReply.author.avatar } : {}),
    ...(opts.owner ? {
      ownerOverride: { email: normEmail(opts.owner.email) },
      originalAuthorId, originalAuthorName: rootReply?.author.name ?? '', originalAuthorEmail: normEmail(rootReply?.author.email ?? ''),
    } : {}),
    shareLevel: 'private', allowComments: false, allowEdits: false,
    importedFrom: { source: 'rizzoma.com backup', originalTopicId: parsed.originalTopicId, rootFiles,
      // each person's picture in the ORIGINAL Rizzoma: the participant list of an imported topic shows these, as the original did
      ...(Object.keys(originalAvatars).length ? { avatars: originalAvatars } : {}) },
  });
  report.topic = dry ? 'dry-run' : t;
  const roles = new Map<string, { email: string; role: 'owner' | 'editor' | 'commenter' | 'viewer'; at: number }>();
  const hasAccount = new Set(report.users.matched.map((m) => m.id));
  for (const a of authorsAll) {
    const id = uid(a);
    if (opts.accountsOnly && !hasAccount.has(id)) continue;     // no access for people without an account here
    if (!roles.has(id)) roles.set(id, { email: normEmail(a.email), role: id === topicAuthorId ? 'owner' : 'editor', at: firstTs });
  }
  if (opts.owner && !roles.has(opts.owner.id)) roles.set(opts.owner.id, { email: normEmail(opts.owner.email), role: 'owner', at: firstTs });
  for (const x of opts.extraParticipants || []) {
    const u = await deps.findUserByEmail(normEmail(x.email));
    if (u?._id && !roles.has(u._id)) roles.set(u._id, { email: normEmail(x.email), role: x.role, at: now });
  }
  for (const [userId, r] of roles) {
    report.participants.push({ email: r.email, role: r.role });
    await upsert({ _id: `participant:wave:${topicId}:user:${userId}`, type: 'participant', waveId: topicId, userId, email: r.email, role: r.role, invitedAt: r.at, acceptedAt: r.at, status: 'accepted' });
  }
  if (opts.markRead) {
    // same document shape and deterministic id as src/server/lib/readMarkers.ts; an existing marker is left alone
    for (const userId of roles.keys()) {
      for (const pl of planned) {
        const id = `read:user:${userId}:wave:${topicId}:blip:${pl.id}`;
        if (await deps.getDoc(id)) continue;
        if (!dry) await deps.insertDoc({ _id: id, type: 'read', userId, waveId: topicId, blipId: pl.id, readAt: now });
        report.readMarkers++;
      }
    }
  }
  return report;
}
