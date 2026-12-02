// Dependencies for importing a FRESH topic in bulk (scripts/import-rizzoma-batch.mjs; SDS, 2 Dec 2026: the remaining 559 RuBase
// topics, 252,680 blips). importParsedTopic reads each document before writing it (get-then-write): one request per
// document, and 94,000 blips took about ten hours. For a topic of which no document exists yet, every document id that
// carries the topic id (blips, the topic, participants, read markers) is known to be absent, so the read is skipped and the
// writes are buffered into one bulk request per FLUSH documents. Documents that do NOT carry the topic id (users) go straight
// through and are cached, because the next topic must see them.
//
// A topic that was started but not finished (crash, timeout) is NOT fresh: it goes through the slow, idempotent path.
import type { ImportDeps } from './backupImport.js';

export type RawStore = {
  getDoc(id: string): Promise<any>;
  insertDoc(doc: any): Promise<void>;
  updateDoc(doc: any): Promise<void>;
  findUserByEmail(email: string): Promise<any>;
  /** Must throw when any document failed. */
  bulkInsert(docs: any[]): Promise<void>;
};

export function bufferedImportDeps(topicId: string, fresh: boolean, raw: RawStore, opts: { flushSize?: number; flushBytes?: number; userCache?: Map<string, any> } = {}) {
  const flushSize = opts.flushSize ?? 400;
  const users = opts.userCache ?? new Map<string, any>();
  const buf: any[] = [];
  let bufBytes = 0;
  const maxBytes = opts.flushBytes ?? 3_000_000;   // chunks are limited by size as well as count: a few very large blips must not make one huge request
  const stats = { buffered: 0, bulkRequests: 0, direct: 0 };
  const ownDoc = (id: string) => String(id).includes(topicId);
  const flush = async () => {
    while (buf.length) {
      let n = 0; let bytes = 0;
      while (n < buf.length && n < flushSize && (n === 0 || bytes + JSON.stringify(buf[n]).length <= maxBytes)) { bytes += JSON.stringify(buf[n]).length; n++; }
      const chunk = buf.splice(0, n); bufBytes = Math.max(0, bufBytes - bytes);
      await raw.bulkInsert(chunk); stats.bulkRequests++;
    }
  };
  const deps: ImportDeps = {
    getDoc: async (id) => {
      if (fresh && ownDoc(id)) return null;
      if (users.has(id)) return users.get(id);
      return raw.getDoc(id);
    },
    insertDoc: async (doc) => {
      if (fresh && ownDoc(doc._id)) { buf.push(doc); stats.buffered++; bufBytes += JSON.stringify(doc).length; if (buf.length >= flushSize || bufBytes >= maxBytes) await flush(); return; }
      await raw.insertDoc(doc); stats.direct++;
      if (doc.type === 'user') users.set(doc._id, doc);
    },
    updateDoc: async (doc) => { await raw.updateDoc(doc); stats.direct++; },
    findUserByEmail: async (email) => {
      const key = `email:${email}`;
      if (users.has(key)) return users.get(key);
      const u = await raw.findUserByEmail(email);
      users.set(key, u); return u;
    },
  };
  return { deps, flush, stats };
}
