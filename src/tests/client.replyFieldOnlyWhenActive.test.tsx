import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CollaborationUser } from '../client/components/editor/collaborationIdentity';

const collaborationCalls = vi.hoisted(() => [] as Array<{
  blipId: string;
  enabled: boolean;
  user: CollaborationUser | null;
}>);

vi.mock('../client/components/editor/useCollaboration', () => ({
  useCollaboration: vi.fn((
    _doc: unknown,
    blipId: string,
    enabled: boolean,
    user: CollaborationUser | null,
  ) => {
    collaborationCalls.push({ blipId, enabled, user });
    return null;
  }),
}));

vi.mock('../client/lib/api', () => ({
  // Keep topic-loading effects pending: this test exercises the synchronous
  // collaboration boundary only and must not schedule unrelated state updates.
  api: vi.fn(() => new Promise(() => {})),
  ensureCsrf: vi.fn(async () => 'test-csrf'),
}));

vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/react')>();
  return {
    ...actual,
    useEditor: vi.fn(() => null),
    EditorContent: () => null,
  };
});

import { RizzomaBlip, type BlipData } from '../client/components/blip/RizzomaBlip';
import { ActiveBlipProvider } from '../client/components/blip/ActiveBlipContext';

const blip = (id: string, expanded: boolean): BlipData => ({
  id,
  content: '<ul><li>L2 label</li></ul>',
  authorId: 'u1',
  authorName: 'U',
  createdAt: 1,
  updatedAt: 1,
  isRead: true,
  isCollapsed: !expanded,
  childBlips: [],
  permissions: { canRead: true, canComment: true, canEdit: true },
});

describe('client: an expanded reply that is not active shows no reply field of its own (4 Dec 2026)', () => {
  beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });

  it('renders no "Write a reply..." field and keeps the [-] control', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <ActiveBlipProvider>
          <RizzomaBlip blip={blip('w1:b1', true)} isRoot={false} depth={1} />
          <RizzomaBlip blip={blip('w1:b9', false)} isRoot={false} depth={1} />
        </ActiveBlipProvider>,
      );
    });
    const first = () => container.querySelector('[data-blip-id="w1:b1"]') as HTMLElement;
    act(() => { (first().querySelector('.blip-collapsed-row') as HTMLElement).click(); });
    expect(first().querySelector('.reply-placeholder-input')).not.toBeNull();
    // another blip becomes the active one: the first stays expanded but is no longer active
    act(() => { (container.querySelector('[data-blip-id="w1:b9"]') as HTMLElement).click(); });
    expect(first().classList.contains('expanded')).toBe(true);
    expect(first().classList.contains('active')).toBe(false);
    expect(first().querySelector('.reply-placeholder-input')).toBeNull();
    expect(first().querySelector('[data-testid="blip-expander"]')).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it('shows the reply field once the blip is activated by a click', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => { root.render(<RizzomaBlip blip={blip('w1:b2', true)} isRoot={false} depth={1} />); });
    act(() => { (container.querySelector('.blip-collapsed-row') as HTMLElement).click(); });
    const box = container.querySelector('.blip-container') as HTMLElement;
    act(() => { box.click(); });
    expect(container.querySelector('.blip-container.active')).not.toBeNull();
    expect(container.querySelector('.reply-placeholder-input')).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});
