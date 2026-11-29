import express from 'express';
import cookieParser from 'cookie-parser';
import topicsRouter from '../server/routes/topics';
import { requestId } from '../server/middleware/requestId';

const insertedDocs: any[] = [];

describe('routes: /api/topics', () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(requestId());
  // minimal session shim
  app.use((req: any, _res, next) => { req.session = { userId: 'u1', csrfToken: 't' }; next(); });
  app.use('/api/topics', topicsRouter);

  beforeAll(() => {
    // Mock global fetch used by couch helpers, but forward real HTTP requests to the local app server
    const realFetch = global.fetch as any;
    const blipMap: Record<string, number> = { t1: 2, t2: 0 };
    const readMap: Record<string, string[]> = { t1: ['t1-b1'] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    global.fetch = (async (url: any, init?: any) => {
      const u = new URL(String(url));
      const path = u.pathname;
      const method = (init?.method || 'GET').toUpperCase();
      if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && path.startsWith('/api/')) {
        return realFetch(url, init);
      }
      const okResp = (obj: any, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        statusText: 'OK',
        text: async () => JSON.stringify(obj),
        json: async () => obj,
      } as any);
      if (method === 'POST' && path.endsWith('/_find')) {
        const body = JSON.parse(init?.body?.toString() || '{}');
        const selector = body.selector || {};
        if (selector.type === 'blip') {
          const waveId = selector.waveId;
          const count = waveId ? (blipMap[waveId] ?? 0) : 0;
          const docs = Array.from({ length: count }, (_v, i) => ({
            _id: `${waveId}-b${i + 1}`,
            type: 'blip',
            waveId,
            createdAt: Date.now() - i * 1000,
            updatedAt: Date.now() - i * 1000,
          }));
          return okResp({ docs });
        }
        if (selector.type === 'read') {
          const waveId = selector.waveId;
          const docs = (readMap[waveId] || []).map((bid) => ({
            _id: `read:${waveId}:${bid}`,
            type: 'read',
            userId: 'u1',
            waveId,
            blipId: bid,
            readAt: Date.now(),
          }));
          return okResp({ docs });
        }
        // Return a couple of topic docs
        return okResp({ docs: [
          { _id: 't2', type: 'topic', title: 'Second', createdAt: Date.now() - 1000 },
          { _id: 't1', type: 'topic', title: 'First', createdAt: Date.now() - 2000 },
        ] });
      }
      if (method === 'POST' && /\/[^/]+$/.test(path)) {
        // insertDoc for topic create
        insertedDocs.push(JSON.parse(init?.body?.toString() || '{}'));
        return okResp({ ok: true, id: 't-new', rev: '1-x' }, 201);
      }
      if (method === 'GET' && /\/[^/]+$/.test(path)) {
        // getDoc for update/delete
        return okResp({ _id: 't1', type: 'topic', title: 'First', authorId: 'u1', createdAt: 1, updatedAt: 1, _rev: '1-a' });
      }
      if (method === 'PUT' && /\/[^/]+$/.test(path)) {
        // updateDoc
        return okResp({ ok: true, id: 't1', rev: '2-b' });
      }
      if (method === 'DELETE' && /\/[^/]+$/.test(path)) {
        // deleteDoc
        return okResp({ ok: true, id: 't1', rev: '3-c' });
      }
      if (method === 'GET' && /_design\/waves_by_creation_date\/_view/.test(path)) {
        return okResp({ rows: [ { key: Date.now() - 5000, value: 'w1' }, { key: Date.now() - 4000, value: 'w2' } ] });
      }
      // default
      return okResp({}, 404);
    }) as any;
  });

  beforeEach(() => {
    insertedDocs.length = 0;
  });

  it('lists topics with hasMore computation', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics?limit=1`);
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    expect(Array.isArray(body.topics)).toBe(true);
    expect(body.topics.length).toBe(1);
    expect(body.hasMore).toBe(true);
    expect(body.topics[0]).toHaveProperty('unreadCount');
  });

  it('creates a topic (requires CSRF + session)', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ title: 'New Topic' }) });
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(201);
    expect(body.id).toBe('t-new');
    expect(insertedDocs.find((doc) => doc.type === 'topic')?.content).toBe(
      '<h1>New Topic</h1><ul><li><p></p></li></ul>',
    );
  });

  it('rejects a whitespace-only topic title before creating an uneditable root', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 't' },
      body: JSON.stringify({ title: '   ' }),
    });
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(400);
    expect(body.error).toBe('validation_error');
    expect(insertedDocs.some((doc) => doc.type === 'topic')).toBe(false);
  });

  it('updates a topic (owner required)', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics/t1`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ title: 'Edited' }) });
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    expect(body.rev).toBe('2-b');
  });

  it('ignores the removed ?q= search parameter and pages topics (search is /api/search)', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics?q=first&limit=2&offset=0`);
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    expect(Array.isArray(body.topics)).toBe(true);
  });

  it('deletes a topic (owner required)', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics/t1`, { method: 'DELETE', headers: { 'x-csrf-token': 't' } });
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    expect(body).toMatchObject({ rev: '2-b', deleted: true });
  });

  it('returns empty list when no modern docs (legacy fallback may be disabled)', async () => {
    // Replace fetch to simulate no modern docs
    const orig = global.fetch;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    global.fetch = (async (url: any, init?: any) => {
      const u = new URL(String(url));
      const path = u.pathname;
      const method = (init?.method || 'GET').toUpperCase();
      if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && path.startsWith('/api/')) {
        return (orig as any)(url, init);
      }
      const okResp = (obj: any, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        statusText: 'OK',
        text: async () => JSON.stringify(obj),
        json: async () => obj,
      } as any);
      if (method === 'POST' && path.endsWith('/_find')) {
        return okResp({ docs: [] });
      }
      if (method === 'GET' && /_design\/waves_by_creation_date\/_view/.test(path)) {
        return okResp({ rows: [ { key: 1, value: 'legacy-1' } ] });
      }
      return okResp({}, 404);
    }) as any;

    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/topics?limit=5`);
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    expect(Array.isArray(body.topics)).toBe(true);
    expect(body.topics.length).toBe(0);

    global.fetch = orig as any;
  });
});
