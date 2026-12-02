import { useEffect, useState } from 'react';
import { fetchServerSha, isOutdated } from '../lib/buildInfo';

const EVERY_MS = 5 * 60 * 1000;

/**
 * A tab or installed app that stays open across a deploy keeps running the old code (so a new feature simply "is not
 * there"). This checks the server's release now and then, and when the tab regains focus, and offers a reload.
 */
export function VersionWatch() {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      const sha = await fetchServerSha();
      if (!stopped && isOutdated(sha)) setOutdated(true);
    };
    void check();
    const t = window.setInterval(() => { void check(); }, EVERY_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { stopped = true; window.clearInterval(t); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
  }, []);
  if (!outdated) return null;
  return (
    <div className="version-watch-banner" role="status" aria-live="polite" data-testid="version-watch-banner"
      style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 2000, background: '#dbad50', color: '#0d1f3c', padding: '8px 12px', display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>
      <span>A newer version of Rizzoma is available.</span>
      <button type="button" onClick={() => window.location.reload()}
        style={{ background: '#0d1f3c', color: '#fff', border: 0, borderRadius: 4, padding: '4px 12px', cursor: 'pointer' }}>Reload</button>
    </div>
  );
}
