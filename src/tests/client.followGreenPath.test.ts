import { describe, it, expect } from 'vitest';
import { ancestorChain, candidatesAfterPosition, nextCandidates } from '../client/lib/followGreenPath';

describe('Follow-the-green path helpers', () => {
  const parentOf = { c: 'b', b: 'a', a: 'root', z: 'root' };

  it('lists the ancestors topmost first', () => {
    expect(ancestorChain(parentOf, 'c')).toEqual(['root', 'a', 'b']);
    expect(ancestorChain(parentOf, 'z')).toEqual(['root']);
    expect(ancestorChain(parentOf, 'root')).toEqual([]);
    expect(ancestorChain(undefined, 'c')).toEqual([]);
  });

  it('stops on a cycle instead of looping', () => {
    expect(ancestorChain({ a: 'b', b: 'a' }, 'a')).toEqual(['b']);
  });

  it('puts the server pick after the cursor first, then keeps document order and drops nothing', () => {
    const ids = ['x1', 'x2', 'x3', 'x4'];
    expect(nextCandidates(ids, 'x3')).toEqual(['x3', 'x1', 'x2', 'x4']);
    expect(nextCandidates(ids, null)).toEqual(ids);
    expect(nextCandidates(ids, 'gone')).toEqual(ids);
    expect(nextCandidates([], 'x1')).toEqual([]);
  });

  it('after a Next target, lists later blips first and wraps the earlier ones last', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const pos = { a: 3, b: 7, c: 9, d: 12 };
    expect(candidatesAfterPosition(ids, pos, 8)).toEqual(['c', 'd', 'a', 'b']);
    expect(candidatesAfterPosition(ids, pos, 20)).toEqual(['a', 'b', 'c', 'd']);
    expect(candidatesAfterPosition(ids, undefined, 8)).toEqual(ids);
  });
});
