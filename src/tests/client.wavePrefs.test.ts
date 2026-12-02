import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client/lib/api', () => ({ api: vi.fn() }));

import { api } from '../client/lib/api';
import { loadInlineCommentsPrefs, forgetWavePrefs, waveIdOfBlip } from '../client/lib/wavePrefs';
import { setInlineCommentsVisibility } from '../client/components/editor/inlineCommentsVisibility';

const apiMock = api as unknown as ReturnType<typeof vi.fn>;

describe('client: wavePrefs (inline-comment visibility, one request per topic)', () => {
  beforeEach(() => { apiMock.mockReset(); forgetWavePrefs(); });

  it('asks the server once per topic however many blips ask', async () => {
    apiMock.mockResolvedValue({ ok: true, status: 200, data: { prefs: { 'w1:b1': false } } });
    const [a, b, c] = await Promise.all([loadInlineCommentsPrefs('w1'), loadInlineCommentsPrefs('w1'), loadInlineCommentsPrefs('w1')]);
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock.mock.calls[0]![0]).toBe('/api/waves/w1/inline-comments-visibility');
    expect(a).toEqual({ 'w1:b1': false });
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('does not keep a failed answer, so the next blip asks again', async () => {
    apiMock.mockResolvedValueOnce({ ok: false, status: 500, data: null });
    expect(await loadInlineCommentsPrefs('w2')).toBeNull();
    apiMock.mockResolvedValueOnce({ ok: true, status: 200, data: { prefs: { 'w2:b1': true } } });
    expect(await loadInlineCommentsPrefs('w2')).toEqual({ 'w2:b1': true });
    expect(apiMock).toHaveBeenCalledTimes(2);
  });

  it('a change made on this page is in the cached copy, so a blip opened later does not bring back the older choice', async () => {
    apiMock.mockResolvedValue({ ok: true, status: 200, data: { prefs: { 'w3:b1': true } } });
    const before = await loadInlineCommentsPrefs('w3');
    expect(before!['w3:b1']).toBe(true);
    setInlineCommentsVisibility('w3:b1', false);
    const after = await loadInlineCommentsPrefs('w3');
    expect(after!['w3:b1']).toBe(false);
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it('finds the topic of a blip id', () => {
    expect(waveIdOfBlip('w1:b7')).toBe('w1');
    expect(waveIdOfBlip('noprefix')).toBeNull();
  });
});
