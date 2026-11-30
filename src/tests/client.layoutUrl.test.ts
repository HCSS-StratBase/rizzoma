import { describe, it, expect } from 'vitest';
import { withLayoutParam } from '../client/lib/layoutUrl';

describe('withLayoutParam (history URLs keep ?layout=rizzoma)', () => {
  it('adds the parameter to a path without a query', () => {
    expect(withLayoutParam('/')).toBe('/?layout=rizzoma');
  });
  it('never glues it into a fragment-only URL (the 30 Nov "Open full topic" case)', () => {
    expect(withLayoutParam('#/topic/03fc5387')).toBe('#/topic/03fc5387');
  });
  it('leaves a URL with a query alone', () => {
    expect(withLayoutParam('/?layout=rizzoma#/topic/x')).toBe('/?layout=rizzoma#/topic/x');
  });
  it('passes non-strings through', () => {
    expect(withLayoutParam(undefined)).toBe(undefined);
    expect(withLayoutParam(null)).toBe(null);
  });
});
