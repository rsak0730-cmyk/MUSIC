/**
 * Where the backend lives.
 *
 * The web build serves the SPA and the API from one origin, so every request is
 * relative. The Android build cannot: the WebView loads bundled assets from
 * `https://localhost`, while the backend is a real server somewhere else. If the
 * APK shipped relative URLs it would talk to itself and every screen would fail.
 *
 * So the base is resolved once, in this order:
 *
 *   1. A URL captured at runtime (the in-app "Server" setting). This is what a
 *      user types on first launch, and it is persisted with the session.
 *   2. `VITE_API_BASE` at build time, so a custom APK can be pinned to a host.
 *   3. The current origin — the web behaviour, unchanged.
 *
 * One product, one backend, two clients. Nothing here forks the app.
 */

const STORAGE_KEY = 'syncbeat.server';

/** True when running inside the packaged Android shell. */
export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && Boolean((window as { Capacitor?: unknown }).Capacitor);
}

function normalise(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  // Accept a bare host: "music.example.com" -> "https://music.example.com".
  if (!/^https?:\/\//i.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}

let runtimeBase = '';

/** Reads the persisted override, if any. Called once at boot. */
export function loadServerBase(): string {
  try {
    runtimeBase = normalise(localStorage.getItem(STORAGE_KEY) ?? '');
  } catch {
    runtimeBase = '';
  }
  return apiBase();
}

export function setServerBase(value: string): void {
  runtimeBase = normalise(value);
  try {
    if (runtimeBase) localStorage.setItem(STORAGE_KEY, runtimeBase);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private mode: the override simply does not survive a restart.
  }
}

/** The effective backend origin, without a trailing slash. Empty = same origin. */
export function apiBase(): string {
  if (runtimeBase) return runtimeBase;
  const fromEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_API_BASE : undefined;
  return fromEnv ? normalise(String(fromEnv)) : '';
}

/**
 * WebSocket endpoint.
 *
 * Derived from the API base so rooms, chat and sync always reach the same
 * server as REST — two different hosts would silently split the product.
 */
export function socketUrl(): string {
  const base = apiBase();
  if (!base) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws';
  url.search = '';
  return url.toString();
}

/**
 * Resolves a path to a full URL when a remote backend is configured.
 * Cookies must cross origins for sessions, which the server already allows via
 * an explicit CORS allowlist (see server/http.ts).
 */
export function apiUrl(path: string): string {
  const base = apiBase();
  return base ? `${base}${path}` : path;
}
