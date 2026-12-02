import { describe, it, expect } from 'vitest';
import { blipPropsEqual } from '../client/components/blip/RizzomaBlip';

// RizzomaBlip is memoised with this comparator: a parent that renders again with the same data must not render every open
// blip again (11 commits per press of Next), but any change a blip shows has to get through.
const base = () => ({
  blip: { id: 'w:b1', content: '<ul><li>a</li></ul>', createdAt: 1, updatedAt: 2, isRead: true, children: undefined as unknown },
  isRoot: false,
  depth: 1,
  onBlipUpdate: () => undefined,
  onBlipRead: () => undefined,
});

describe('client: blipPropsEqual', () => {
  it('equal when the blip data is the same even if the parent built a new object for it', () => {
    const a = base();
    const b = { ...a, blip: { ...a.blip, isCollapsed: undefined } };
    const c = { ...a, blip: { ...a.blip } };
    expect(blipPropsEqual(a as any, a as any)).toBe(true);
    expect(blipPropsEqual(a as any, c as any)).toBe(true);
    // an extra field (even undefined) is a different shape, so it renders again: the safe side
    expect(blipPropsEqual(a as any, b as any)).toBe(false);
  });

  it('not equal when anything the blip shows changed', () => {
    const a = base();
    expect(blipPropsEqual(a as any, { ...a, blip: { ...a.blip, content: '<ul><li>b</li></ul>' } } as any)).toBe(false);
    expect(blipPropsEqual(a as any, { ...a, blip: { ...a.blip, isRead: false } } as any)).toBe(false);
    expect(blipPropsEqual(a as any, { ...a, depth: 2 } as any)).toBe(false);
    expect(blipPropsEqual(a as any, { ...a, expandedBlips: new Set(['w:b1']) } as any)).toBe(false);
  });

  it('not equal when a handler is a different function (it may close over newer state)', () => {
    const a = base();
    expect(blipPropsEqual(a as any, { ...a, onBlipRead: () => undefined } as any)).toBe(false);
    expect(blipPropsEqual(a as any, { ...a } as any)).toBe(true);
  });

  it('not equal when a prop is added or removed', () => {
    const a = base();
    const { onBlipRead: _drop, ...fewer } = a;
    expect(blipPropsEqual(a as any, fewer as any)).toBe(false);
  });
});
