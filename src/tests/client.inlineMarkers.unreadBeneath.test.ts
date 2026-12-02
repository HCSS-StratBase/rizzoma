import { describe, it, expect } from 'vitest';
import { injectInlineMarkers } from '../client/components/blip/inlineMarkers';

describe('inline [+] marker colour', () => {
  const html = '<p>Oneliner <span class="blip-thread-marker" data-blip-thread="c1">+</span></p>';

  it('is green when the child is read but something beneath it is unread', () => {
    const out = injectInlineMarkers(html, [{ id: 'c1', isRead: true, hasUnreadBeneath: true }]);
    expect(out).toContain('has-unread');
  });

  it('is green when the child itself is unread', () => {
    expect(injectInlineMarkers(html, [{ id: 'c1', isRead: false }])).toContain('has-unread');
  });

  it('is grey when neither the child nor anything beneath it is unread', () => {
    const out = injectInlineMarkers(html, [{ id: 'c1', isRead: true, hasUnreadBeneath: false }]);
    expect(out).not.toContain('has-unread');
  });
});
