import express from 'express';
import cookieParser from 'cookie-parser';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import blipsRouter from '../server/routes/blips';
import { requestId } from '../server/middleware/requestId';

// GET /api/blips/:id/full-text serves the separate document that holds a reply too large to show inline (lib/backupImport.ts HUGE_BLIP_BYTES)
describe('routes: full text of a reply too large to show inline', () => {
  const realFetch = global.fetch as any;
  const text = 'line one & two\nline three <x>\n' + 'x'.repeat(5000);
  const docs: Record<string, any> = {
    w1: { _id: 'w1', type: 'topic', title: 'T', authorId: 'user-1', shareLevel: 'private', createdAt: 1, updatedAt: 1 },
    'w1:bi1': { _id: 'w1:bi1', type: 'blip', waveId: 'w1', content: '<p>preview</p>', fullText: { docId: 'blip_fulltext:w1:bi1', bytes: 9, paragraphs: 3 }, createdAt: 1, updatedAt: 1 },
    'blip_fulltext:w1:bi1': { _id: 'blip_fulltext:w1:bi1', type: 'blip_fulltext', waveId: 'w1', blipId: 'w1:bi1', text },
    'w1:bi2': { _id: 'w1:bi2', type: 'blip', waveId: 'w1', content: '<p>normal</p>', createdAt: 1, updatedAt: 1 },
    'w1:bi3': { _id: 'w1:bi3', type: 'blip', waveId: 'w1', content: '<p>preview of another</p>', fullText: { docId: 'blip_fulltext:w1:bi1' }, createdAt: 1, updatedAt: 1 },
  };
  const make = (userId: string) => {
    const app = express();
    app.use(express.json()); app.use(cookieParser()); app.use(requestId());
    app.use((req: any, _res, next) => { req.session = { userId, csrfToken: 't', userName: 'Tester' }; next(); });
    app.use('/api/blips', blipsRouter);
    return app;
  };
  beforeAll(() => {
    global.fetch = (async (url: any, init?: any) => {
      const u = new URL(String(url));
      const method = (init?.method || 'GET').toUpperCase();
      const ok = (obj: any, status = 200) => ({ ok: status < 300, status, statusText: 'OK', text: async () => JSON.stringify(obj), json: async () => obj });
      if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.pathname.startsWith('/api/')) return realFetch(url, init);
      if (method === 'POST' && u.pathname.endsWith('/_find')) return ok({ docs: [] });
      if (method === 'GET') { const d = docs[decodeURIComponent(u.pathname.split('/').pop() || '')]; if (d) return ok(d); }
      return ok({}, 404);
    }) as any;
  });
  afterAll(() => { global.fetch = realFetch; });

  it('serves the text as plain text to a reader of the topic', async () => {
    const server = make('user-1').listen(0); const port = (server.address() as any).port;
    const r = await fetch(`http://127.0.0.1:${port}/api/blips/${encodeURIComponent('w1:bi1')}/full-text`);
    const body = await r.text(); server.close();
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/plain; charset=utf-8/);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(body).toBe(text);
  });
  it('compresses the text for a client that accepts gzip and sends it as is otherwise', async () => {
    const server = make('user-1').listen(0); const port = (server.address() as any).port;
    const url = `http://127.0.0.1:${port}/api/blips/${encodeURIComponent('w1:bi1')}/full-text`;
    const raw = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
    const rawBody = await raw.text();
    const gz = await fetch(url, { headers: { 'accept-encoding': 'gzip' } });
    const gzBody = await gz.text(); server.close();
    expect(raw.headers.get('content-encoding')).toBeNull();
    expect(rawBody).toBe(text);
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    expect(gz.headers.get('vary')).toMatch(/Accept-Encoding/i);
    expect(gzBody).toBe(text); // fetch inflates it; the same text arrives
  });
  it('refuses a person who may not read the topic, a blip without a full text, and a blip pointing at another blip\'s text', async () => {
    const stranger = make('user-9').listen(0); const p1 = (stranger.address() as any).port;
    const denied = await fetch(`http://127.0.0.1:${p1}/api/blips/${encodeURIComponent('w1:bi1')}/full-text`); stranger.close();
    expect([403, 404]).toContain(denied.status);
    const owner = make('user-1').listen(0); const p2 = (owner.address() as any).port;
    const none = await fetch(`http://127.0.0.1:${p2}/api/blips/${encodeURIComponent('w1:bi2')}/full-text`);
    const other = await fetch(`http://127.0.0.1:${p2}/api/blips/${encodeURIComponent('w1:bi3')}/full-text`); owner.close();
    expect(none.status).toBe(404);
    expect(other.status).toBe(404);
  });
});
