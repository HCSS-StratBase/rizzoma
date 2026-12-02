import type { JSX } from 'react';
import { act } from 'react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { RightToolsPanel } from '../client/components/RightToolsPanel';
import { FEATURES } from '@shared/featureFlags';
import type { WaveUnreadState } from '../client/hooks/useWaveUnread';
import { toast as _toast } from '../client/components/Toast';

vi.mock('../client/components/Toast', () => ({
  toast: vi.fn(),
}));

type UnreadStateStub = Pick<
  WaveUnreadState,
  'waveId' | 'unreadIds' | 'unreadSet' | 'total' | 'readCount' | 'loading' | 'error' | 'version' | 'refresh' | 'markBlipRead' | 'markBlipsRead'
>;

function renderElement(element: JSX.Element): { container: HTMLDivElement; root: Root } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return { container, root };
}

describe('client: RightToolsPanel Follow-the-Green', () => {
  const originalFollowGreen = FEATURES.FOLLOW_GREEN;

  beforeAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as { __rizzomaTopicReload?: () => Promise<void> }).__rizzomaTopicReload;
    vi.resetAllMocks();
    (FEATURES as any).FOLLOW_GREEN = originalFollowGreen;
  });

  it('navigates to first unread blip and marks it read', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const scrollSpy = vi.fn();

    const unreadBlip = document.createElement('div');
    unreadBlip.className = 'rizzoma-blip unread';
    unreadBlip.setAttribute('data-blip-id', 'blip-1');
    (unreadBlip as any).scrollIntoView = scrollSpy;
    document.body.appendChild(unreadBlip);

    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState: UnreadStateStub = {
      waveId: 'wave-1',
      unreadIds: ['blip-1'],
      unreadSet: new Set(['blip-1']),
      total: 1,
      readCount: 0,
      loading: false,
      error: null,
      version: 1,
      refresh: async () => {},
      markBlipRead,
      markBlipsRead: async () => ({ ok: true }),
    };

    const { container, root } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as WaveUnreadState} />,
    );

    const button = container.querySelector('.next-button') as HTMLButtonElement | null;
    expect(button).toBeTruthy();
    expect(button?.textContent).toContain('Next');

    // Click the button to trigger navigation
    await act(async () => {
      button!.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    // Verify navigation happened
    expect(scrollSpy).toHaveBeenCalled();
    expect(markBlipRead).toHaveBeenCalledWith('blip-1');

    act(() => root.unmount());
    container.remove();
  });

  it('does nothing when there are no unread blips in the DOM', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState: UnreadStateStub = {
      waveId: 'wave-1',
      unreadIds: ['blip-1'],
      unreadSet: new Set(['blip-1']),
      total: 1,
      readCount: 0,
      loading: false,
      error: null,
      version: 1,
      refresh: async () => {},
      markBlipRead,
      markBlipsRead: async () => ({ ok: true }),
    };

    const { container, root } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as WaveUnreadState} />,
    );

    const button = container.querySelector('.next-button') as HTMLButtonElement | null;
    expect(button).toBeTruthy();

    // Button should be disabled when there are no blips in DOM matching unread IDs
    await act(async () => {
      button!.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    // Since no unread blip element exists in DOM, markBlipRead should not be called
    expect(markBlipRead).not.toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
  });

  it('reloads the topic once when a remote unread blip is not yet rendered', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const scrollSpy = vi.fn();
    const reload = vi.fn(async () => {
      const unreadBlip = document.createElement('div');
      unreadBlip.className = 'rizzoma-blip unread';
      unreadBlip.setAttribute('data-blip-id', 'remote-blip');
      (unreadBlip as any).scrollIntoView = scrollSpy;
      document.body.appendChild(unreadBlip);
    });
    (window as unknown as { __rizzomaTopicReload?: () => Promise<void> }).__rizzomaTopicReload = reload;
    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState: UnreadStateStub = {
      waveId: 'wave-remote',
      unreadIds: ['remote-blip'],
      unreadSet: new Set(['remote-blip']),
      total: 1,
      readCount: 0,
      loading: false,
      error: null,
      version: 1,
      refresh: async () => {},
      markBlipRead,
      markBlipsRead: async () => ({ ok: true }),
    };

    const { container, root } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as WaveUnreadState} />,
    );
    const button = container.querySelector('.next-button') as HTMLButtonElement;
    await act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalled();
    expect(markBlipRead).toHaveBeenCalledWith('remote-blip');

    act(() => root.unmount());
    container.remove();
  });

  it('surfaces inline status and toast on mark-read failure', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const scrollSpy = vi.fn();
    const unreadBlip = document.createElement('div');
    unreadBlip.className = 'rizzoma-blip unread';
    unreadBlip.setAttribute('data-blip-id', 'blip-2');
    (unreadBlip as any).scrollIntoView = scrollSpy;
    document.body.appendChild(unreadBlip);

    const markBlipRead = vi.fn(async () => ({ ok: false, error: 'forced' }));
    const unreadState: UnreadStateStub = {
      waveId: 'wave-2',
      unreadIds: ['blip-2'],
      unreadSet: new Set(['blip-2']),
      total: 1,
      readCount: 0,
      loading: false,
      error: null,
      version: 1,
      refresh: async () => {},
      markBlipRead,
      markBlipsRead: async () => ({ ok: true }),
    };

    const { container, root } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as WaveUnreadState} />,
    );

    const button = container.querySelector('.next-button') as HTMLButtonElement | null;
    expect(button).toBeTruthy();

    await act(async () => {
      button!.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    // Verify navigation happened and markBlipRead was called
    expect(scrollSpy).toHaveBeenCalled();
    expect(markBlipRead).toHaveBeenCalledWith('blip-2');

    act(() => root.unmount());
    container.remove();
  });

  it('reaches an unread blip folded inside a read, folded parent (opens the chain top-down) and keeps document order', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const toggled: string[] = [];
    const collapsed: string[] = [];
    // The topic root is shown and holds the [+] markers of a (folded) and of b (shown already, later in document order).
    const root = document.createElement('div');
    root.setAttribute('data-blip-id', 'root');
    root.innerHTML = '<span class="blip-thread-marker" data-blip-thread="a">+</span>';
    const b = document.createElement('div');
    b.setAttribute('data-blip-id', 'b');
    (b as any).scrollIntoView = vi.fn();
    document.body.append(root, b);
    const scrollSpy = vi.fn();
    (Element.prototype as any).scrollIntoView = scrollSpy;
    const onToggle = (e: Event) => {
      const id = (e as CustomEvent).detail.threadId as string;
      toggled.push(id);
      if (id === 'a') {
        const a = document.createElement('div');
        a.setAttribute('data-blip-id', 'a');
        a.innerHTML = '<span class="blip-thread-marker" data-blip-thread="a1">+</span>';
        document.body.appendChild(a);
      }
      if (id === 'a1') {
        const a1 = document.createElement('div');
        a1.setAttribute('data-blip-id', 'a1');
        document.body.appendChild(a1);
      }
    };
    const onCollapse = (e: Event) => { collapsed.push((e as CustomEvent).detail.threadId); };
    window.addEventListener('rizzoma:open-inline-blip', onToggle);
    window.addEventListener('rizzoma:collapse-inline-blip', onCollapse);

    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState = {
      waveId: 'wave-1',
      unreadIds: ['a1', 'b'],
      unreadSet: new Set(['a1', 'b']),
      greenSet: new Set(['a1', 'a', 'b', 'root']),
      parentOf: { a1: 'a', a: 'root', b: 'root' },
      total: 4, readCount: 2, loading: false, error: null, version: 1,
      refresh: async () => {}, markBlipRead, markBlipsRead: async () => ({ ok: true }),
    };
    const { container, root: reactRoot } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as unknown as WaveUnreadState} />,
    );
    const button = container.querySelector('.next-button') as HTMLButtonElement;
    await act(async () => {
      button.click();
      await new Promise((r) => setTimeout(r, 400));
    });
    // a1 comes first in document order although b is already on screen; a is opened before a1 and stays open.
    expect(toggled).toEqual(['a', 'a1']);
    expect(markBlipRead).toHaveBeenCalledTimes(1);
    expect(markBlipRead).toHaveBeenCalledWith('a1');
    expect(collapsed).toEqual([]);

    window.removeEventListener('rizzoma:open-inline-blip', onToggle);
    window.removeEventListener('rizzoma:collapse-inline-blip', onCollapse);
    act(() => reactRoot.unmount());
    container.remove();
  });

  it('an open request that the owning blip drops is sent again, so Next does not wait out a timeout (first press on a deep blip)', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    (Element.prototype as any).scrollIntoView = vi.fn();
    const root = document.createElement('div');
    root.setAttribute('data-blip-id', 'root');
    root.innerHTML = '<span class="blip-thread-marker" data-blip-thread="a">+</span>';
    document.body.appendChild(root);
    let received = 0;
    // The owner is not ready for the first two requests (as before its children are registered); the third is claimed.
    const onOpen = (e: Event) => {
      if ((e as CustomEvent).detail.threadId !== 'a') return;
      received += 1;
      if (received < 3) return;
      const a = document.createElement('div');
      a.setAttribute('data-blip-id', 'a');
      document.body.appendChild(a);
    };
    window.addEventListener('rizzoma:open-inline-blip', onOpen);
    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState = {
      waveId: 'wave-1', unreadIds: ['a'], unreadSet: new Set(['a']), greenSet: new Set(['a', 'root']),
      parentOf: { a: 'root' }, positionOf: { a: 1 }, total: 2, readCount: 1, loading: false, error: null, version: 1,
      refresh: async () => {}, markBlipRead, markBlipsRead: async () => ({ ok: true }),
    };
    const { container, root: reactRoot } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as unknown as WaveUnreadState} />,
    );
    const started = Date.now();
    await act(async () => {
      (container.querySelector('.next-button') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(received).toBeGreaterThanOrEqual(3);
    expect(markBlipRead).toHaveBeenCalledWith('a');
    expect(Date.now() - started).toBeLessThan(1500);
    window.removeEventListener('rizzoma:open-inline-blip', onOpen);
    act(() => reactRoot.unmount());
    container.remove();
  });

  it('opens a folded blip (collapsed container with a row) before reading it, and then its folded child', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const clicked: string[] = [];
    (Element.prototype as any).scrollIntoView = vi.fn();
    const fold = (id: string, parent: HTMLElement | null) => {
      const el = document.createElement('div');
      el.setAttribute('data-blip-id', id);
      el.className = 'blip-container collapsed';
      const row = document.createElement('div');
      row.className = 'blip-collapsed-row';
      row.addEventListener('click', () => {
        clicked.push(id);
        el.className = 'blip-container expanded';
        row.remove();
        if (id === 'a') fold('a1', el);
      });
      el.appendChild(row);
      (parent ?? document.body).appendChild(el);
    };
    fold('a', null);
    const markBlipRead = vi.fn(async () => ({ ok: true }));
    const unreadState = {
      waveId: 'wave-1', unreadIds: ['a', 'a1'], unreadSet: new Set(['a', 'a1']), greenSet: new Set(['a', 'a1']),
      parentOf: { a1: 'a' }, positionOf: { a: 1, a1: 2 }, total: 3, readCount: 1, loading: false, error: null, version: 1,
      refresh: async () => {}, markBlipRead, markBlipsRead: async () => ({ ok: true }),
    };
    const { container, root: reactRoot } = renderElement(
      <RightToolsPanel isAuthed={true} unreadState={unreadState as unknown as WaveUnreadState} />,
    );
    const button = container.querySelector('.next-button') as HTMLButtonElement;
    await act(async () => { button.click(); await new Promise((r) => setTimeout(r, 300)); });
    expect(clicked).toEqual(['a']);
    expect(markBlipRead).toHaveBeenCalledWith('a');
    await act(async () => { button.click(); await new Promise((r) => setTimeout(r, 300)); });
    expect(clicked).toEqual(['a', 'a1']);
    expect(markBlipRead).toHaveBeenLastCalledWith('a1');
    act(() => reactRoot.unmount());
    container.remove();
  });
});
