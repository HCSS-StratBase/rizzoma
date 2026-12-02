import express from 'express';
import cookieParser from 'cookie-parser';
import wavesRouter from '../server/routes/waves';

// GET /api/waves/:id/inline-comments-visibility returns the signed-in user's saved choices for ALL blips of a wave in one
// request (every opened blip used to make its own request). Only this user's documents of this wave are listed.
describe('routes: /api/waves/:id/inline-comments-visibility', () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((req: any, _res, next) => { req.session = { userId: 'u1' }; next(); });
  app.use('/api/waves', wavesRouter);

  const findSelectors: Array<Record<string, any>> = [];

  beforeAll(() => {
    const realFetch = global.fetch as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    global.fetch = (async (url: any, init?: any) => {
      const u = new URL(String(url));
      const path = u.pathname;
      const method = (init?.method || 'GET').toUpperCase();
      if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && path.startsWith('/api/')) {
        return realFetch(url, init);
      }
      const okResp = (obj: any, status = 200) => ({ ok: status >= 200 && status < 300, status, statusText: 'OK', text: async () => JSON.stringify(obj), json: async () => obj } as any);
      if (method === 'POST' && path.endsWith('/_find')) {
        const body = JSON.parse(init?.body?.toString() || '{}');
        const sel = body.selector || {};
        findSelectors.push(sel);
        if (sel._id && typeof sel._id.$gte === 'string') {
          const all = [
            { _id: 'inline-comments-visible:u1:w1:b1', isVisible: false },
            { _id: 'inline-comments-visible:u1:w1:b2', isVisible: true },
            { _id: 'inline-comments-visible:u1:w1:b3', isVisible: 'not-a-boolean' },
            { _id: 'inline-comments-visible:u1:w10:b1', isVisible: false },
            { _id: 'inline-comments-visible:u2:w1:b1', isVisible: false },
          ];
          const docs = all.filter((d) => d._id >= sel._id.$gte && d._id < sel._id.$lt);
          return okResp({ docs });
        }
        return okResp({ docs: [] });
      }
      return okResp({}, 404);
    }) as any;
  });

  it('lists the saved choices of this user for this wave only, in one request', async () => {
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const resp = await fetch(`http://127.0.0.1:${port}/api/waves/w1/inline-comments-visibility`);
    const body = await resp.json();
    server.close();
    expect(resp.status).toBe(200);
    // wave w1 and user u1 only (not w10, not u2); a value that is not a boolean is left out
    expect(body.prefs).toEqual({ 'w1:b1': false, 'w1:b2': true });
    // one range query on the document id, not one query per blip
    const ranges = findSelectors.filter((s) => s['_id'] && s['_id'].$gte);
    expect(ranges.length).toBe(1);
    expect(ranges[0]!['_id'].$gte).toBe('inline-comments-visible:u1:w1:');
  });
});
