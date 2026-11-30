import { describe, expect, it } from 'vitest';
import { blipHash, readSearchMode, sanitizeSnippet } from '../client/components/SearchResults';
import { fullTopicAtBlipHash, readFocusParam } from '../client/components/RizzomaTopicDetail';

describe('search results rows', () => {
  it('keeps only <mark> in a snippet', () => {
    expect(sanitizeSnippet('a <mark>b</mark> <img src=x onerror=alert(1)> <b>c</b>')).toBe('a <mark>b</mark>  c');
  });

  it('opens a blip on its own sub-blip route and a topic root on the topic', () => {
    expect(blipHash({ waveId: 'w1', blipId: 'w1:b9-x', kind: 'blip' })).toBe('#/topic/w1/b9-x/');
    expect(blipHash({ waveId: 'w1', blipId: 'w1', kind: 'topic_root' })).toBe('#/topic/w1');
  });

  it('remembers the search mode in this browser and defaults to Both', () => {
    localStorage.removeItem('rizzoma:search-mode');
    expect(readSearchMode()).toBe('both');
    localStorage.setItem('rizzoma:search-mode', 'words');
    expect(readSearchMode()).toBe('words');
    localStorage.setItem('rizzoma:search-mode', 'nonsense');
    expect(readSearchMode()).toBe('both');
    localStorage.removeItem('rizzoma:search-mode');
  });

  it('"Open full topic" links to the whole topic with the blip to focus', () => {
    const h = fullTopicAtBlipHash('w1', 'w1:b9');
    expect(h).toBe('#/topic/w1?focus=w1%3Ab9');
    expect(readFocusParam(h)).toBe('w1:b9');
    expect(readFocusParam('#/topic/w1')).toBeNull();
  });
});
