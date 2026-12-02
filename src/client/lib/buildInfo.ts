/** The commit this running page was built from ('dev' when built outside a release). */
export const BUILD_SHA: string = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev';
export const shortSha = (sha: string): string => (sha && sha !== 'dev' && sha !== 'unknown' ? sha.slice(0, 7) : sha || 'dev');

/** True when the server runs another release than this page: the page is old and should be reloaded. */
export function isOutdated(serverSha: string | null | undefined, ownSha: string = BUILD_SHA): boolean {
  if (!serverSha || serverSha === 'unknown' || ownSha === 'dev' || ownSha === 'unknown') return false;
  return serverSha !== ownSha;
}

export async function fetchServerSha(): Promise<string | null> {
  try {
    const r = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) return null;
    const j = (await r.json()) as { sha?: unknown };
    return typeof j.sha === 'string' ? j.sha : null;
  } catch { return null; }
}
