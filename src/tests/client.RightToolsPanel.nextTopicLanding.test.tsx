import { act } from 'react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { RightToolsPanel, pendingNextAfterOpen, scrollIntoPane } from '../client/components/RightToolsPanel';
import { FEATURES } from '@shared/featureFlags';
import type { WaveUnreadState } from '../client/hooks/useWaveUnread';

vi.mock('../client/components/Toast', () => ({ toast: vi.fn() }));

const state = (waveId: string, unread: string[]): WaveUnreadState => ({
  waveId,
  unreadIds: unread,
  unreadSet: new Set(unread),
  total: unread.length,
  readCount: 0,
  loading: false,
  error: null,
  version: 1,
  refresh: async () => {},
  markBlipRead: vi.fn(async () => ({ ok: true })),
  markBlipsRead: async () => ({ ok: true }),
} as unknown as WaveUnreadState);

describe('client: the blue Next lands on the first unread blip of the next topic (4 Dec 2026)', () => {
  const original = FEATURES.FOLLOW_GREEN;
  beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(() => {
    document.body.innerHTML = '';
    pendingNextAfterOpen.topicId = null;
    (FEATURES as any).FOLLOW_GREEN = original;
  });

  it('after a topic switch from the blue Next, the panel presses Next once and the first unread blip is marked read', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const view = document.createElement('div');
    view.className = 'topic-content-view';
    const blip = document.createElement('div');
    blip.className = 'rizzoma-blip blip-container unread';
    blip.setAttribute('data-blip-id', 'w2:b1');
    (blip as any).scrollIntoView = vi.fn();
    view.appendChild(blip);
    document.body.appendChild(view);
    pendingNextAfterOpen.topicId = 'w2';
    pendingNextAfterOpen.at = Date.now();
    const s = state('w2', ['w2:b1', 'w2:b2']);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<RightToolsPanel isAuthed={true} unreadState={s} />);
    });
    // the effect runs when the render is committed; its press is scheduled after it
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(s.markBlipRead).toHaveBeenCalledWith('w2:b1');
    expect(pendingNextAfterOpen.topicId).toBeNull();
    act(() => root.unmount());
  });

  it('the landing blip ends up active even when its listener is attached a few frames after it is shown (390 px hand test)', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const view = document.createElement('div');
    view.className = 'topic-content-view';
    const blip = document.createElement('div');
    blip.className = 'rizzoma-blip blip-container unread';
    blip.setAttribute('data-blip-id', 'w4:b1');
    (blip as any).scrollIntoView = vi.fn();
    view.appendChild(blip);
    document.body.appendChild(view);
    // the blip only starts listening 40 ms after it is on screen, as a just-unfolded blip whose effect is still pending
    const heard: string[] = [];
    const listen = (e: Event) => {
      const id = (e as CustomEvent).detail?.blipId;
      heard.push(id);
      if (id === 'w4:b1') blip.classList.add('active');
    };
    window.setTimeout(() => window.addEventListener('rizzoma:activate-blip', listen), 40);
    pendingNextAfterOpen.topicId = 'w4';
    pendingNextAfterOpen.at = Date.now();
    const s = state('w4', ['w4:b1']);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<RightToolsPanel isAuthed={true} unreadState={s} />);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    window.removeEventListener('rizzoma:activate-blip', listen);
    expect(s.markBlipRead).toHaveBeenCalledWith('w4:b1');
    expect(heard).toContain('w4:b1');
    expect(blip.classList.contains('active')).toBe(true);
    act(() => root.unmount());
  });

  it('the landing blip is made active again when a late effect switches it off right after landing (5 Dec 2026)', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const view = document.createElement('div');
    view.className = 'topic-content-view';
    const blip = document.createElement('div');
    blip.className = 'rizzoma-blip blip-container unread';
    blip.setAttribute('data-blip-id', 'w5:b1');
    (blip as any).scrollIntoView = vi.fn();
    view.appendChild(blip);
    document.body.appendChild(view);
    const listen = (e: Event) => { if ((e as CustomEvent).detail?.blipId === 'w5:b1') blip.classList.add('active'); };
    window.addEventListener('rizzoma:activate-blip', listen);
    // a stale release effect of the just-opened blip switches it off once, shortly after the landing
    let knocked = false;
    const knock = window.setInterval(() => {
      if (!knocked && blip.classList.contains('active')) { knocked = true; blip.classList.remove('active'); }
    }, 5);
    pendingNextAfterOpen.topicId = 'w5';
    pendingNextAfterOpen.at = Date.now();
    const s = state('w5', ['w5:b1']);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<RightToolsPanel isAuthed={true} unreadState={s} />);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    window.clearInterval(knock);
    window.removeEventListener('rizzoma:activate-blip', listen);
    expect(knocked).toBe(true);
    expect(blip.classList.contains('active')).toBe(true);
    act(() => root.unmount());
  });

  it('does nothing for a topic that was not opened by the blue Next', async () => {
    (FEATURES as any).FOLLOW_GREEN = true;
    const s = state('w3', ['w3:b1']);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<RightToolsPanel isAuthed={true} unreadState={s} />);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(s.markBlipRead).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});

describe('client: Next scrolls the topic pane, never the page (4 Dec 2026)', () => {
  it('puts back the scroll position of ancestors that do not scroll by CSS', () => {
    const shell = document.createElement('div');
    shell.style.overflowY = 'hidden';
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    const el = document.createElement('div');
    pane.appendChild(el);
    shell.appendChild(pane);
    document.body.appendChild(shell);
    (el as any).scrollIntoView = () => { shell.scrollTop = 45; pane.scrollTop = 300; };
    Object.defineProperty(shell, 'scrollTop', { value: 0, writable: true, configurable: true });
    Object.defineProperty(pane, 'scrollTop', { value: 0, writable: true, configurable: true });
    scrollIntoPane(el);
    expect(shell.scrollTop).toBe(0);
    expect(pane.scrollTop).toBe(300);
  });
});
