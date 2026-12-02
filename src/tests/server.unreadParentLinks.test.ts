import { describe, it, expect } from 'vitest';
import { unreadParentLinks } from '../server/lib/unread';

// Topic: root > a > (a1 > a1x, a2), b > b1
const tree = [
  { id: 'root', children: [
    { id: 'a', children: [{ id: 'a1', children: [{ id: 'a1x', children: [] }] }, { id: 'a2', children: [] }] },
    { id: 'b', children: [{ id: 'b1', children: [] }] },
  ] },
];

describe('unreadParentLinks', () => {
  it('links an unread blip and every ancestor above it, and nothing else', () => {
    expect(unreadParentLinks(tree, new Set(['a1x']))).toEqual({ a1x: 'a1', a1: 'a', a: 'root' });
  });

  it('covers several unread blips in different branches once each', () => {
    expect(unreadParentLinks(tree, new Set(['a2', 'b1']))).toEqual({ a2: 'a', a: 'root', b1: 'b', b: 'root' });
  });

  it('gives no links when nothing is unread, and none for a topic root alone', () => {
    expect(unreadParentLinks(tree, new Set())).toEqual({});
    expect(unreadParentLinks(tree, new Set(['root']))).toEqual({});
  });
});
