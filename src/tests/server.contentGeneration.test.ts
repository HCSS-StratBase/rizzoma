import { describe, expect, it } from 'vitest';
import { assertContentGeneration, contentChanged, withContentGeneration } from '../server/lib/contentGeneration';

describe('editor generation guard for server-side content writes', () => {
  const blip = { _id: 'w:b1', type: 'blip', content: '<p>old</p>', yjsGeneration: 2 };
  it('advances the generation when content changes, keeps it otherwise, never lowers it', () => {
    expect(withContentGeneration(blip, { ...blip, content: '<p>new</p>', yjsGeneration: 0 }).yjsGeneration).toBe(3);
    expect(withContentGeneration(blip, { ...blip, yjsGeneration: 0 }).yjsGeneration).toBe(2);
    expect(withContentGeneration(blip, { ...blip, content: '<p>new</p>', yjsGeneration: 7 }).yjsGeneration).toBe(7);
    expect(withContentGeneration(null, { ...blip, yjsGeneration: 0 }).yjsGeneration).toBe(0);
  });
  it('treats a topic title change as a content change', () => {
    const t = { _id: 'w', type: 'topic', title: 'A', content: '<p>x</p>', yjsGeneration: 0 };
    expect(contentChanged(t, { ...t, title: 'B' })).toBe(true);
    expect(withContentGeneration(t, { ...t, title: 'B' }).yjsGeneration).toBe(1);
  });
  it('refuses a content change without a new generation, and any lowering (the PASP root incident, 30 Nov 2026)', () => {
    expect(() => assertContentGeneration(blip, { ...blip, content: '<p>new</p>', yjsGeneration: 2 })).toThrow(/content_generation_not_advanced/);
    expect(() => assertContentGeneration(blip, { ...blip, content: '<p>new</p>', yjsGeneration: 0 })).toThrow();
    expect(() => assertContentGeneration(blip, { ...blip, yjsGeneration: 1 })).toThrow();
    expect(() => assertContentGeneration(blip, { ...blip, content: '<p>new</p>', yjsGeneration: 3 })).not.toThrow();
    expect(() => assertContentGeneration({ _id: 'u', type: 'user' }, { _id: 'u', type: 'user', name: 'x' })).not.toThrow();
  });
});
