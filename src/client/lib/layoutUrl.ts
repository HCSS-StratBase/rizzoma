/**
 * Keep `?layout=rizzoma` on history URLs. A fragment-only URL ('#/topic/x') keeps the current path and query when
 * pushed, so the parameter must not be glued INTO the fragment ('#/topic/x?layout=rizzoma', seen after "Open full
 * topic", 30 Nov 2026). URLs that already carry a query are left alone.
 */
export function withLayoutParam(url: unknown): unknown {
  if (!url || typeof url !== 'string' || url.startsWith('#') || url.includes('?')) return url;
  return `${url}?layout=rizzoma`;
}
