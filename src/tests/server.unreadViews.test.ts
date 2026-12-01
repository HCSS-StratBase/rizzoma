import { describe, it, expect, vi, beforeEach } from 'vitest';

const state: { blipRows: any[]; readRows: any[]; findCalls: number } = { blipRows: [], readRows: [], findCalls: 0 };

vi.mock('../server/lib/couch.js', () => ({
  ensureDesignDoc: vi.fn(async () => true),
  viewKeys: vi.fn(async (_d: string, view: string, keys: any[]) => {
    if (view === 'blip_stamp') {
      return { rows: state.blipRows.filter((r) => keys.includes(r.key) || keys.includes('__warm__') && false) };
    }
    return {
      rows: state.readRows.filter((r) => keys.some((k: any) => Array.isArray(k) && k[0] === r.key[0] && k[1] === r.key[1])),
    };
  }),
  find: vi.fn(async (selector: any) => {
    state.findCalls += 1;
    if (selector.type === 'blip') {
      return { docs: state.blipRows.filter((r) => r.key === selector.waveId).map((r) => ({ _id: r.id, updatedAt: r.value })) };
    }
    return {
      docs: state.readRows
        .filter((r) => r.key[0] === selector.userId && r.key[1] === selector.waveId)
        .map((r) => ({ _id: r.id, blipId: r.value[0], readAt: r.value[1] })),
    };
  }),
}));

import { computeWaveUnreadCounts, warmUnreadViews, unreadViewsAreReady, invalidateUnreadCache } from '../server/lib/unread.js';

describe('unread counts through the views', () => {
  beforeEach(() => {
    state.findCalls = 0;
    state.blipRows = [
      { id: 'w1:b1', key: 'w1', value: 100 },
      { id: 'w1:b2', key: 'w1', value: 300 },
      { id: 'w1:b3', key: 'w1', value: null },
      { id: 'w2:b4', key: 'w2', value: 50 },
    ];
    state.readRows = [
      { id: 'read:u1:b1', key: ['u1', 'w1'], value: ['w1:b1', 200] },
      { id: 'read:u1:b2', key: ['u1', 'w1'], value: ['b2', 200] },
      { id: 'read:u2:b4', key: ['u2', 'w2'], value: ['w2:b4', 60] },
    ];
    invalidateUnreadCache('u1');
    invalidateUnreadCache('u2');
  });

  it('gives the same counts as the slow path', async () => {
    const slow = await computeWaveUnreadCounts('u1', ['w1', 'w2']);
    expect(state.findCalls).toBeGreaterThan(0);
    await warmUnreadViews();
    expect(unreadViewsAreReady()).toBe(true);
    invalidateUnreadCache('u1');
    state.findCalls = 0;
    const fast = await computeWaveUnreadCounts('u1', ['w1', 'w2']);
    expect(state.findCalls).toBe(0);
    expect(fast).toEqual(slow);
    // b1 read after its update, b2 updated after the read (matched by short id), b3 has no stamp
    expect(fast['w1']).toEqual({ total: 3, unread: 2, read: 1 });
    expect(fast['w2']).toEqual({ total: 1, unread: 1, read: 0 });
  });

  it('a new blip after the last read is unread; another user is unaffected', async () => {
    await warmUnreadViews();
    state.blipRows.push({ id: 'w2:b5', key: 'w2', value: 70 });
    const u2 = await computeWaveUnreadCounts('u2', ['w2']);
    expect(u2['w2']).toEqual({ total: 2, unread: 1, read: 1 });
  });
});
