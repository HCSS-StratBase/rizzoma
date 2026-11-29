/**
 * Search query language for Rizzoma (29 Nov 2026).
 *
 *   word                    every word must occur (word forms count: English, Russian, Ukrainian)
 *   "exact phrase"          the words next to each other, in this order
 *   a AND b, a OR b, NOT a  boolean operators (upper case), also -a; brackets group: (a OR b) AND c
 *   a NEAR/5 b              a and b at most 5 words apart, either order
 *   a ONEAR/5 b             a before b, at most 5 words apart
 *   negotiat*               words starting with negotiat
 *   mobilsation~            fuzzy: allows typos (~1 or ~2 to set how many)
 *   author:Liliia  in:"topic title"  tag:ukraine  before:2026-11-01  after:2025-06
 *   has:link  has:image  has:task  has:mention  is:unread  mentions:me
 *
 * A query that uses none of the operators above (plain words, with or without field filters) runs as hybrid
 * search: keyword and meaning-based results fused. A query with operators runs the keyword engine only, so it
 * means exactly what it says.
 */

export type Node =
  | { kind: 'term'; text: string }
  | { kind: 'phrase'; text: string }
  | { kind: 'prefix'; text: string }
  | { kind: 'fuzzy'; text: string; edits: number | 'AUTO' }
  | { kind: 'near'; left: Node; right: Node; distance: number; ordered: boolean }
  | { kind: 'and'; items: Node[] }
  | { kind: 'or'; items: Node[] }
  | { kind: 'not'; item: Node };

export type Filters = {
  author: string[];
  inTopic: string[];
  tags: string[];
  before?: number;
  after?: number;
  has: Array<'link' | 'image' | 'task' | 'mention'>;
  unread: boolean;
  mentionsMe: boolean;
};

export type ParsedQuery = {
  root: Node | null;
  filters: Filters;
  /** true when the query uses boolean, phrase, proximity, prefix or fuzzy syntax */
  hasOperators: boolean;
  /** plain text for meaning-based search and re-ranking (operators and filters removed) */
  plainText: string;
  /** problems the user should see (unknown field, unclosed quote ...); the query still runs */
  warnings: string[];
};

type Tok =
  | { t: 'word'; v: string }
  | { t: 'phrase'; v: string }
  | { t: 'field'; name: string; v: string }
  | { t: 'lparen' }
  | { t: 'rparen' }
  | { t: 'and' }
  | { t: 'or' }
  | { t: 'not' }
  | { t: 'near'; n: number; ordered: boolean };

const FIELDS = new Set(['author', 'in', 'tag', 'before', 'after', 'has', 'is', 'mentions']);
const MAX_QUERY_LENGTH = 512;
const MAX_NEAR = 50;

function tokenize(input: string, warnings: string[]): Tok[] {
  const s = input.slice(0, MAX_QUERY_LENGTH);
  const out: Tok[] = [];
  let i = 0;
  const readQuoted = (): string => {
    // s[i] is the opening quote
    const close = s.indexOf('"', i + 1);
    if (close < 0) {
      warnings.push('A quotation mark is not closed; the phrase runs to the end of the query.');
      const v = s.slice(i + 1);
      i = s.length;
      return v;
    }
    const v = s.slice(i + 1, close);
    i = close + 1;
    return v;
  };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '(') { out.push({ t: 'lparen' }); i += 1; continue; }
    if (c === ')') { out.push({ t: 'rparen' }); i += 1; continue; }
    if (c === '"' || c === '“' || c === '”') {
      const norm = s.slice(0, i) + '"' + s.slice(i + 1);
      if (norm !== s) { /* curly quotes are treated as straight ones below */ }
      const v = readQuoted();
      if (v.trim()) out.push({ t: 'phrase', v: v.trim() });
      continue;
    }
    if (c === '-' && i + 1 < s.length && !/\s/.test(s[i + 1]) && (i === 0 || /[\s(]/.test(s[i - 1]))) {
      out.push({ t: 'not' });
      i += 1;
      continue;
    }
    let j = i;
    while (j < s.length && !/[\s()"]/.test(s[j])) j += 1;
    let word = s.slice(i, j);
    i = j;
    const colon = word.indexOf(':');
    if (colon > 0) {
      const name = word.slice(0, colon).toLowerCase();
      if (FIELDS.has(name)) {
        let v = word.slice(colon + 1);
        if (!v && s[i] === '"') v = readQuoted();
        if (v) out.push({ t: 'field', name, v });
        else warnings.push(`"${name}:" needs a value.`);
        continue;
      }
    }
    if (word === 'AND' || word === '&&') { out.push({ t: 'and' }); continue; }
    if (word === 'OR' || word === '||') { out.push({ t: 'or' }); continue; }
    if (word === 'NOT') { out.push({ t: 'not' }); continue; }
    const near = /^(O?NEAR)(?:\/(\d+))?$/.exec(word);
    if (near) {
      const n = Math.min(MAX_NEAR, Math.max(0, Number(near[2] ?? 5)));
      out.push({ t: 'near', n, ordered: near[1] === 'ONEAR' });
      continue;
    }
    word = word.replace(/^[^\p{L}\p{N}#@]+|[^\p{L}\p{N}*~]+$/gu, (m) => (m.includes('~') || m.includes('*') ? m : ''));
    if (word) out.push({ t: 'word', v: word });
  }
  return out;
}

function parseDate(v: string): number | undefined {
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(v.trim());
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) - 1 : 0;
  const d = m[3] ? Number(m[3]) : 1;
  const t = Date.UTC(y, mo, d);
  return Number.isFinite(t) ? t : undefined;
}

/** End of the period named by a date: before:2026-11 means before 1 Nov 2026; after:2026-11 means from 1 Nov. */
function wordNode(v: string): { node: Node; op: boolean } {
  if (v.endsWith('*') && v.length > 1) return { node: { kind: 'prefix', text: v.replace(/\*+$/, '') }, op: true };
  const fz = /^(.+?)~(\d)?$/.exec(v);
  if (fz) return { node: { kind: 'fuzzy', text: fz[1], edits: fz[2] ? Math.min(2, Number(fz[2])) : 'AUTO' }, op: true };
  return { node: { kind: 'term', text: v }, op: false };
}

export function parseQuery(input: string): ParsedQuery {
  const warnings: string[] = [];
  const toks = tokenize(String(input || ''), warnings);
  const filters: Filters = { author: [], inTopic: [], tags: [], has: [], unread: false, mentionsMe: false };
  let hasOperators = false;
  const plain: string[] = [];
  const content: Tok[] = [];
  for (const tk of toks) {
    if (tk.t !== 'field') { content.push(tk); continue; }
    const v = tk.v.trim();
    switch (tk.name) {
      case 'author': filters.author.push(v); break;
      case 'in': filters.inTopic.push(v); break;
      case 'tag': filters.tags.push(v.replace(/^#/, '').toLowerCase()); break;
      case 'before': {
        const d = parseDate(v);
        if (d === undefined) warnings.push(`before:${v} is not a date (use 2026-11-01 or 2026-11).`); else filters.before = d;
        break;
      }
      case 'after': {
        const d = parseDate(v);
        if (d === undefined) warnings.push(`after:${v} is not a date (use 2026-11-01 or 2026-11).`); else filters.after = d;
        break;
      }
      case 'has': {
        const k = v.toLowerCase();
        if (k === 'link' || k === 'image' || k === 'task' || k === 'mention') filters.has.push(k);
        else warnings.push(`has:${v} is not known (use has:link, has:image, has:task or has:mention).`);
        break;
      }
      case 'is':
        if (v.toLowerCase() === 'unread') filters.unread = true;
        else warnings.push(`is:${v} is not known (use is:unread).`);
        break;
      case 'mentions':
        if (v.toLowerCase() === 'me') filters.mentionsMe = true;
        else warnings.push(`mentions:${v} is not known (use mentions:me).`);
        break;
      default: break;
    }
  }

  // Recursive descent over the content tokens.
  let pos = 0;
  const peek = () => content[pos];
  const parseOr = (): Node | null => {
    const items: Node[] = [];
    const first = parseAnd();
    if (first) items.push(first);
    while (peek()?.t === 'or') {
      pos += 1;
      hasOperators = true;
      const n = parseAnd();
      if (n) items.push(n);
    }
    if (items.length === 0) return null;
    return items.length === 1 ? items[0] : { kind: 'or', items };
  };
  const parseAnd = (): Node | null => {
    const items: Node[] = [];
    for (;;) {
      const tk = peek();
      if (!tk || tk.t === 'or' || tk.t === 'rparen') break;
      if (tk.t === 'and') { pos += 1; hasOperators = true; continue; }
      const n = parseNot();
      if (n) items.push(n);
      else break;
    }
    if (items.length === 0) return null;
    return items.length === 1 ? items[0] : { kind: 'and', items };
  };
  const parseNot = (): Node | null => {
    if (peek()?.t === 'not') {
      pos += 1;
      hasOperators = true;
      const n = parseNot();
      return n ? { kind: 'not', item: n } : null;
    }
    return parseNear();
  };
  const parseNear = (): Node | null => {
    let left = parsePrimary();
    while (left && peek()?.t === 'near') {
      const op = peek() as Extract<Tok, { t: 'near' }>;
      pos += 1;
      hasOperators = true;
      const right = parsePrimary();
      if (!right) { warnings.push('NEAR needs a word or phrase on both sides.'); break; }
      left = { kind: 'near', left, right, distance: op.n, ordered: op.ordered };
    }
    return left;
  };
  const parsePrimary = (): Node | null => {
    const tk = peek();
    if (!tk) return null;
    if (tk.t === 'lparen') {
      pos += 1;
      const inner = parseOr();
      if (peek()?.t === 'rparen') pos += 1;
      else warnings.push('A bracket is not closed.');
      return inner;
    }
    if (tk.t === 'rparen') { pos += 1; warnings.push('A closing bracket has no opening bracket.'); return null; }
    if (tk.t === 'phrase') {
      pos += 1;
      hasOperators = true;
      plain.push(tk.v);
      return { kind: 'phrase', text: tk.v };
    }
    if (tk.t === 'word') {
      pos += 1;
      const w = wordNode(tk.v);
      if (w.op) hasOperators = true;
      plain.push(w.node.kind === 'term' ? w.node.text : (w.node as any).text);
      return w.node;
    }
    if (tk.t === 'near') { pos += 1; warnings.push('NEAR needs a word or phrase on both sides.'); return null; }
    pos += 1;
    return null;
  };
  let root = parseOr();
  while (pos < content.length) {
    // stray closing brackets etc.: keep parsing the rest as AND
    pos += 1;
    const more = parseOr();
    if (more) root = root ? { kind: 'and', items: [root, more] } : more;
  }
  // A query made only of NOT clauses cannot rank anything by itself; keep it, the caller adds match_all.
  return { root, filters, hasOperators, plainText: plain.join(' ').trim(), warnings };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* OpenSearch translation                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

export const TEXT_FIELDS = ['text', 'text.en', 'text.ru', 'text.uk'];
const TITLE_FIELDS = ['topic_title^0.6', 'topic_title.en^0.6', 'topic_title.ru^0.6', 'topic_title.uk^0.6'];
const PATH_FIELDS = ['path^0.3'];
const ALL_FIELDS = [...TEXT_FIELDS, ...TITLE_FIELDS, ...PATH_FIELDS];
const INTERVAL_FIELDS = ['text', 'text.en', 'text.ru', 'text.uk'];

function intervalSource(n: Node): Record<string, unknown> | null {
  if (n.kind === 'term') return { match: { query: n.text } };
  if (n.kind === 'phrase') return { match: { query: n.text, ordered: true, max_gaps: 0 } };
  if (n.kind === 'prefix') return { prefix: { prefix: n.text.toLowerCase() } };
  return null;
}

export function toOpenSearch(node: Node | null): Record<string, unknown> {
  if (!node) return { match_all: {} };
  switch (node.kind) {
    case 'term':
      return { multi_match: { query: node.text, fields: ALL_FIELDS, type: 'best_fields' } };
    case 'phrase':
      return { multi_match: { query: node.text, fields: [...TEXT_FIELDS, ...TITLE_FIELDS], type: 'phrase' } };
    case 'prefix':
      return {
        bool: {
          should: [
            { prefix: { text: { value: node.text.toLowerCase() } } },
            { prefix: { topic_title: { value: node.text.toLowerCase(), boost: 0.6 } } },
          ],
          minimum_should_match: 1,
        },
      };
    case 'fuzzy':
      return {
        bool: {
          should: [
            { fuzzy: { text: { value: node.text.toLowerCase(), fuzziness: node.edits } } },
            { fuzzy: { topic_title: { value: node.text.toLowerCase(), fuzziness: node.edits, boost: 0.6 } } },
          ],
          minimum_should_match: 1,
        },
      };
    case 'near': {
      const a = intervalSource(node.left);
      const b = intervalSource(node.right);
      if (!a || !b) {
        // NEAR between complex sub-expressions: fall back to requiring both
        return { bool: { must: [toOpenSearch(node.left), toOpenSearch(node.right)] } };
      }
      return {
        bool: {
          should: INTERVAL_FIELDS.map((f) => ({
            intervals: { [f]: { all_of: { ordered: node.ordered, max_gaps: node.distance, intervals: [a, b] } } },
          })),
          minimum_should_match: 1,
        },
      };
    }
    case 'and': {
      const must = node.items.filter((x) => x.kind !== 'not').map(toOpenSearch);
      const mustNot = node.items.filter((x): x is Extract<Node, { kind: 'not' }> => x.kind === 'not').map((x) => toOpenSearch(x.item));
      return { bool: { must: must.length ? must : [{ match_all: {} }], must_not: mustNot } };
    }
    case 'or':
      return { bool: { should: node.items.map(toOpenSearch), minimum_should_match: 1 } };
    case 'not':
      return { bool: { must: [{ match_all: {} }], must_not: [toOpenSearch(node.item)] } };
    default:
      return { match_all: {} };
  }
}

/** Plain-words query for the keyword half of hybrid search: all words for up to three, 75% beyond. */
export function plainKeywordQuery(text: string): Record<string, unknown> {
  return {
    multi_match: { query: text, fields: ALL_FIELDS, type: 'best_fields', operator: 'or', minimum_should_match: '3<75%' },
  };
}

export function filterClauses(f: Filters, userId?: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const a of f.author) out.push({ match_phrase_prefix: { author: a } });
  for (const t of f.inTopic) out.push({ match_phrase_prefix: { topic_title: t } });
  for (const t of f.tags) out.push({ term: { tags: t } });
  if (f.before !== undefined || f.after !== undefined) {
    const range: Record<string, number> = {};
    if (f.after !== undefined) range['gte'] = f.after;
    if (f.before !== undefined) range['lt'] = f.before;
    out.push({ range: { updated_at: range } });
  }
  for (const h of f.has) out.push({ term: { [`has_${h}`]: true } });
  if (f.mentionsMe) out.push({ term: { mentioned_ids: userId || '__nobody__' } });
  return out;
}
