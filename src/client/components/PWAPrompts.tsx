import { useState, useEffect } from 'react';
import { useInstallPrompt, useIsPWA } from '../hooks/useServiceWorker';
import { useOfflineIndicator } from '../hooks/useOfflineStatus';
import './PWAPrompts.css';

const DISMISSED_KEY = 'rizzoma:pwa:install-dismissed';
const NOTIF_DISMISSED_KEY = 'rizzoma:pwa:notif-dismissed';
const VISITS_KEY = 'rizzoma:pwa:visits';

/** Counts app loads once per page load; prompts wait until the second visit (1 Dec 2026). */
let visitCounted = false;
function visitCount(): number {
  try {
    const n = Number(localStorage.getItem(VISITS_KEY) || '0') || 0;
    if (visitCounted) return n;
    visitCounted = true;
    localStorage.setItem(VISITS_KEY, String(n + 1));
    return n + 1;
  } catch {
    return 1;
  }
}

/**
 * Compact banner for PWA install prompt and notification opt-in.
 * Auto-hides when already installed, dismissed, or not available.
 */
/**
 * 1 Dec 2026 (SDS's screenshots): the install and notification banners stacked on top of each other at the bottom
 * centre, over the topic and over the search help, from the first visit. Now: at most ONE opt-in prompt at a time
 * (install first, then notifications), only when it cannot cover content (`canShowOptIn`: desktop with no topic open),
 * and never on the first visit. The offline status is a warning, not an opt-in, and keeps its own rules.
 */
export function PWAPrompts({ showOfflineStatus = true, canShowOptIn = true }: { showOfflineStatus?: boolean; canShowOptIn?: boolean }) {
  const [visits] = useState(visitCount);
  const { canInstall, promptInstall } = useInstallPrompt();
  const isPWA = useIsPWA();
  const {
    isOffline,
    hasPending,
    pendingCount,
    failedCount,
    retryFailed,
    discardFailed,
  } = useOfflineIndicator();

  const [installDismissed, setInstallDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [notifDismissed, setNotifDismissed] = useState(() => {
    try { return localStorage.getItem(NOTIF_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });

  // Listen for permission changes
  useEffect(() => {
    if (typeof Notification === 'undefined') return;
    // Re-check on visibility change (permission may have been granted in system settings)
    const check = () => setNotifPermission(Notification.permission);
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);

  const handleInstall = async () => {
    await promptInstall();
  };

  const handleDismissInstall = () => {
    setInstallDismissed(true);
    try { localStorage.setItem(DISMISSED_KEY, '1'); } catch {}
  };

  const handleNotifEnable = async () => {
    if (typeof Notification === 'undefined') return;
    const result = await Notification.requestPermission();
    setNotifPermission(result);
    if (result === 'granted') {
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: 'Notifications enabled', type: 'success' },
      }));
    }
  };

  const handleDismissNotif = () => {
    setNotifDismissed(true);
    try { localStorage.setItem(NOTIF_DISMISSED_KEY, '1'); } catch {}
  };

  const optInAllowed = canShowOptIn && visits >= 2;
  const showInstall = optInAllowed && canInstall && !isPWA && !installDismissed;
  const showNotif = optInAllowed && !showInstall && notifPermission === 'default' && !notifDismissed;
  const showOffline = showOfflineStatus && (isOffline || hasPending);

  if (!showInstall && !showNotif && !showOffline) return null;

  return (
    <div className="pwa-prompts">
      {showOffline && (
        <div className="pwa-prompt pwa-prompt--offline">
          <span className="pwa-prompt__icon">!</span>
          <span className="pwa-prompt__text">
            {failedCount > 0
              ? `${failedCount} offline change${failedCount > 1 ? 's need' : ' needs'} attention`
              : isOffline
              ? (hasPending
                ? `Offline — ${pendingCount} saved change${pendingCount > 1 ? 's' : ''} awaiting recovery`
                : 'Offline — reconnect before editing')
              : `Syncing ${pendingCount} queued change${pendingCount > 1 ? 's' : ''}...`}
          </span>
          {failedCount > 0 && (
            <>
              <button
                className="pwa-prompt__btn pwa-prompt__btn--primary"
                onClick={() => { void retryFailed(); }}
              >
                Retry
              </button>
              <button
                className="pwa-prompt__btn pwa-prompt__btn--dismiss"
                onClick={discardFailed}
                aria-label="Discard failed offline changes"
                title="Discard"
              >
                &times;
              </button>
            </>
          )}
        </div>
      )}
      {showInstall && (
        <div className="pwa-prompt pwa-prompt--install">
          <span className="pwa-prompt__icon">+</span>
          <span className="pwa-prompt__text">Install Rizzoma for faster access</span>
          <button className="pwa-prompt__btn pwa-prompt__btn--primary" onClick={handleInstall}>Install</button>
          <button className="pwa-prompt__btn pwa-prompt__btn--dismiss" onClick={handleDismissInstall} aria-label="Dismiss">&times;</button>
        </div>
      )}
      {showNotif && (
        <div className="pwa-prompt pwa-prompt--notif">
          <span className="pwa-prompt__icon">&#128276;</span>
          <span className="pwa-prompt__text">Enable notifications for updates</span>
          <button className="pwa-prompt__btn pwa-prompt__btn--primary" onClick={handleNotifEnable}>Enable</button>
          <button className="pwa-prompt__btn pwa-prompt__btn--dismiss" onClick={handleDismissNotif} aria-label="Dismiss">&times;</button>
        </div>
      )}
    </div>
  );
}
