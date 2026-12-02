import { describe, it, expect } from 'vitest';
import { isOutdated, shortSha } from '../client/lib/buildInfo';

describe('build info', () => {
  it('an old tab is told so only when both commits are known and differ', () => {
    expect(isOutdated('bbbbbbbbbbbb', 'aaaaaaaaaaaa')).toBe(true);
    expect(isOutdated('aaaaaaaaaaaa', 'aaaaaaaaaaaa')).toBe(false);
    expect(isOutdated('unknown', 'aaaaaaaaaaaa')).toBe(false);
    expect(isOutdated(null, 'aaaaaaaaaaaa')).toBe(false);
    expect(isOutdated('bbbbbbbbbbbb', 'dev')).toBe(false);
  });
  it('shows a short commit id', () => {
    expect(shortSha('0123456789abcdef')).toBe('0123456');
    expect(shortSha('dev')).toBe('dev');
  });
});
