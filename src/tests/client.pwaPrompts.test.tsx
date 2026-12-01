import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 1 Dec 2026: the install and notification banners stacked at the bottom centre over the topic, from the first visit.
vi.mock('../client/hooks/useServiceWorker', () => ({
  useInstallPrompt: () => ({ canInstall: true, promptInstall: vi.fn() }),
  useIsPWA: () => false,
}));
vi.mock('../client/hooks/useOfflineStatus', () => ({
  useOfflineIndicator: () => ({
    isOffline: false, hasPending: false, pendingCount: 0, failedCount: 0, retryFailed: vi.fn(), discardFailed: vi.fn(),
  }),
}));

let host: HTMLDivElement;
let root: Root;

async function mount(canShowOptIn: boolean) {
  vi.resetModules();
  const { PWAPrompts } = await import('../client/components/PWAPrompts');
  await act(async () => { root.render(<PWAPrompts showOfflineStatus={false} canShowOptIn={canShowOptIn} />); });
}

describe('PWA prompts', () => {
  beforeEach(() => {
    localStorage.clear();
    (globalThis as any).Notification = { permission: 'default', requestPermission: vi.fn() };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('shows nothing on the first visit', async () => {
    await mount(true);
    expect(host.querySelectorAll('.pwa-prompt').length).toBe(0);
  });

  it('shows at most one prompt from the second visit, install first', async () => {
    localStorage.setItem('rizzoma:pwa:visits', '1');
    await mount(true);
    const prompts = host.querySelectorAll('.pwa-prompt');
    expect(prompts.length).toBe(1);
    expect(prompts[0].textContent).toContain('Install Rizzoma');
  });

  it('shows the notification prompt only after install was dismissed', async () => {
    localStorage.setItem('rizzoma:pwa:visits', '3');
    localStorage.setItem('rizzoma:pwa:install-dismissed', '1');
    await mount(true);
    const prompts = host.querySelectorAll('.pwa-prompt');
    expect(prompts.length).toBe(1);
    expect(prompts[0].textContent).toContain('Enable notifications');
  });

  it('shows nothing while a topic is open or on a phone', async () => {
    localStorage.setItem('rizzoma:pwa:visits', '5');
    await mount(false);
    expect(host.querySelectorAll('.pwa-prompt').length).toBe(0);
  });
});
