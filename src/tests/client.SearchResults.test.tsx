import { describe, expect, it } from 'vitest';
import { blipHash, sanitizeSnippet } from '../client/components/SearchResults';

describe('search results rows', () => {
  it('keeps only <mark> in a snippet', () => {
    expect(sanitizeSnippet('a <mark>b</mark> <img src=x onerror=alert(1)> <b>c</b>')).toBe('a <mark>b</mark>  c');
  });

  it('opens a blip on its own sub-blip route and a topic root on the topic', () => {
    expect(blipHash({ waveId: 'w1', blipId: 'w1:b9-x', kind: 'blip' })).toBe('#/topic/w1/b9-x/');
    expect(blipHash({ waveId: 'w1', blipId: 'w1', kind: 'topic_root' })).toBe('#/topic/w1');
  });
});
