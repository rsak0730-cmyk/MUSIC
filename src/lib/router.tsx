/**
 * Tiny history router.
 *
 * Chosen over react-router because the app has 6 flat sections and needs one
 * behaviour that matters on Android: a hardware Back press must close the
 * player/sheet before it leaves the app. That maps cleanly onto
 * `history.pushState` + a single `popstate` listener.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

export type RouteName =
  | 'home'
  | 'explore'
  | 'library'
  | 'rooms'
  | 'features'
  | 'settings'
  | 'playlist'
  | 'room'
  | 'artist';

export interface Route {
  name: RouteName;
  /** e.g. playlist id, room code, or artist provider id. */
  param?: string;
  /** Artist pages also need the channel name as a search term. */
  label?: string;
  query?: string;
}

const SECTIONS: RouteName[] = ['home', 'explore', 'library', 'rooms', 'features', 'settings'];

export function parsePath(pathname: string, search = ''): Route {
  const parts = pathname.split('/').filter(Boolean);
  const head = (parts[0] ?? 'home') as RouteName;
  const params = new URLSearchParams(search);
  const query = params.get('q') ?? undefined;

  if (head === 'playlist' && parts[1]) return { name: 'playlist', param: decodeURIComponent(parts[1]) };
  if (head === 'room' && parts[1]) return { name: 'room', param: parts[1].toUpperCase() };
  if (head === 'artist' && parts[1]) {
    // `?name=` carries the channel title used as the search term; it is separate
    // from `?q=` so an artist page does not read as a search route.
    const label = params.get('name') ?? undefined;
    return { name: 'artist', param: decodeURIComponent(parts[1]), label };
  }
  if (SECTIONS.includes(head)) {
    return query && head === 'explore' ? { name: head, query } : { name: head };
  }
  return { name: 'home' };
}

export function pathFor(route: Route): string {
  if (route.name === 'playlist' && route.param) return `/playlist/${encodeURIComponent(route.param)}`;
  if (route.name === 'room' && route.param) return `/room/${route.param}`;
  if (route.name === 'artist' && route.param) {
    const base = `/artist/${encodeURIComponent(route.param)}`;
    return route.label ? `${base}?name=${encodeURIComponent(route.label)}` : base;
  }
  if (route.name === 'home') return '/';
  return `/${route.name}`;
}

export interface RouterApi {
  route: Route;
  navigate: (route: Route, opts?: { replace?: boolean }) => void;
  /** False when the previous entry was outside the app (so Back leaves the app). */
  canGoBack: () => boolean;
}

export function useRouter(initialLocation?: { pathname: string; search: string }): RouterApi {
  const [route, setRoute] = useState<Route>(() => {
    if (initialLocation) return parsePath(initialLocation.pathname, initialLocation.search);
    if (typeof window === 'undefined') return { name: 'home' };
    return parsePath(window.location.pathname, window.location.search);
  });
  const [depth, setDepth] = useState(() => (typeof window !== 'undefined' ? window.history.length : 1));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = (): void => {
      setRoute(parsePath(window.location.pathname, window.location.search));
      setDepth((d) => Math.max(1, d - 1));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: Route, opts: { replace?: boolean } = {}) => {
    if (typeof window === 'undefined') {
      setRoute(next);
      return;
    }
    const path = pathFor(next);
    const current = window.location.pathname + window.location.search;
    const target = next.name === 'explore' && next.query ? `${path}?q=${encodeURIComponent(next.query)}` : path;
    if (target === current) {
      setRoute(next);
      return;
    }
    if (opts.replace) window.history.replaceState({ route: next }, '', target);
    else window.history.pushState({ route: next }, '', target);
    setDepth((d) => (opts.replace ? d : d + 1));
    setRoute(next);
  }, []);

  const canGoBack = useCallback(() => depth > 1, [depth]);

  return useMemo(() => ({ route, navigate, canGoBack }), [route, navigate, canGoBack]);
}
