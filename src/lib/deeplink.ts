/**
 * Deep links.
 *
 * Two entry points the original build supported and must keep working:
 *   ?room=ABC123       (query string, used by the share sheet)
 *   /room/ABC123       (path, used by the PWA shortcut and Android app links)
 */

const ROOM_QUERY = 'room';
const CODE = /^[A-Z0-9]{4,8}$/i;

export function parseRoomFromLocation(
  location: { search: string; pathname: string } | null = typeof window !== 'undefined' ? window.location : null,
): string | null {
  if (!location) return null;
  try {
    const fromQuery = new URLSearchParams(location.search).get(ROOM_QUERY);
    if (fromQuery && CODE.test(fromQuery.trim())) return fromQuery.trim().toUpperCase();

    const match = /^\/room\/([A-Z0-9]{4,8})\/?$/i.exec(location.pathname);
    if (match?.[1]) return match[1].toUpperCase();
  } catch {
    return null;
  }
  return null;
}

export function roomUrl(code: string, origin = typeof window !== 'undefined' ? window.location.origin : ''): string {
  return `${origin}/room/${code.toUpperCase()}`;
}

/** Keeps the ?room= param out of the URL once consumed, without a reload. */
export function clearRoomQuery(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(ROOM_QUERY)) return;
  url.searchParams.delete(ROOM_QUERY);
  window.history.replaceState({}, '', url.pathname + (url.search || '') + url.hash);
}
