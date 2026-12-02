import { describe, expect, it } from 'vitest';
import { formatSmartDate } from '../client/components/RizzomaTopicsList';

describe('topic list date (as the original lists it)', () => {
  it('shows the time for today and DAY-first for any other day ("1 Dec", not "Dec 1")', () => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19, 43).getTime();
    expect(formatSmartDate(today)).toBe('7:43 PM');
    expect(formatSmartDate(new Date(2025, 11, 1, 10, 0).getTime())).toBe('1 Dec');
    expect(formatSmartDate(new Date(2025, 10, 30, 23, 59).getTime())).toBe('30 Nov');
  });
});
