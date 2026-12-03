import { apiBase } from './server';

/**
 * Typed REST client.
 *
 * Every call returns a discriminated result instead of throwing, so views can
 * render an honest error state (offline, quota, not configured) rather than an
 * empty shelf that looks like "no results".
 */

/**
 * An artist page, as the backend can honestly construct it.
 *
 * YouTube has no artist entity, so this is the channel that publishes the
 * tracks. `source` is surfaced in the UI because a cached page and a live one
 * are meaningfully different under quota pressure.
 */
export interface ArtistPage {
  artist: { providerId: string; name: string; thumbnail: string | null };
  tracks: SearchHit[];
  nextCursor: string | null;
  source: 'live' | 'cache';
}

export interface TrackDto {
  id: string;
  provider: string;
  providerTrackId: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnail: string | null;
  durationMs: number;
  embeddable: boolean;
}

export interface SearchHit extends TrackDto {
  /** Present on raw search results before the track row exists. */
  source?: 'live' | 'cache';
}

export interface UserDto {
  id: string;
  email: string;
  displayName: string;
  avatarHue: number;
  isGuest: boolean;
}

export interface PreferencesDto {
  palette: 'mint';
  glass: 'full' | 'lite' | 'off';
  reducedMotion: boolean;
  volume: number;
  autoplay: boolean;
  dataSaver: boolean;
}

export interface PlaylistDto {
  id: string;
  title: string;
  description: string;
  isPublic: boolean;
  coverUrl: string | null;
  createdAt: number;
  updatedAt: number;
  trackCount: number;
}

export interface Capabilities {
  playback: 'iframe' | 'audio' | 'none';
  backgroundAudio: boolean;
  offline: boolean;
  adFree: boolean;
  seek: boolean;
  rate: boolean;
  volume: boolean;
  lyrics: boolean;
}

export interface ProviderReport {
  providers: Record<string, Capabilities>;
  lyrics: { available: boolean; reason: string };
}

export interface RecommendationItem {
  track: { providerTrackId: string; title: string; artist: string; thumbnail: string | null; durationMs: number; embeddable: boolean };
  score: number;
  reason: string;
  signals: string[];
}

export interface Recommendations {
  coldStart: boolean;
  seeds: string[];
  items: RecommendationItem[];
}

export type ApiFailure =
  | { kind: 'network'; message: string }
  | { kind: 'http'; status: number; error: string; message?: string; hint?: string }
  | { kind: 'parse'; message: string };

export type Result<T> = { ok: true; data: T } | { ok: false; failure: ApiFailure };

export class ApiClient {
  constructor(private readonly base?: string) {}

  private async request<T>(
    path: string,
    init: RequestInit & { json?: unknown } = {},
    baseOverride?: string,
  ): Promise<Result<T>> {
    const { json, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (json !== undefined) headers.set('content-type', 'application/json');

    let res: Response;
    try {
      // `apiBase()` is empty on the web (relative URLs, same origin) and a real
      // origin inside the Android shell, where the backend is a different host.
      const base = baseOverride ?? this.base ?? apiBase();
      res = await fetch(`${base}${path}`, {
        ...rest,
        headers,
        // Sessions are httpOnly cookies; they must travel cross-origin when the
        // APK talks to a remote backend.
        credentials: 'include',
        ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
      });
    } catch (error) {
      return { ok: false, failure: { kind: 'network', message: (error as Error).message } };
    }

    if (res.status === 204) return { ok: true, data: undefined as T };

    let body: unknown = null;
    const text = await res.text().catch(() => '');
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return { ok: false, failure: { kind: 'parse', message: 'Malformed response' } };
      }
    }

    if (!res.ok) {
      const payload = (body ?? {}) as { error?: string; message?: string; hint?: string };
      return {
        ok: false,
        failure: {
          kind: 'http',
          status: res.status,
          error: payload.error ?? `http_${res.status}`,
          ...(payload.message ? { message: payload.message } : {}),
          ...(payload.hint ? { hint: payload.hint } : {}),
        },
      };
    }
    return { ok: true, data: body as T };
  }

  /* ------------------------------------------------------------ identity */

  me(): Promise<Result<{ user: UserDto | null; preferences?: PreferencesDto }>> {
    return this.request('/api/me');
  }

  guest(displayName: string): Promise<Result<{ user: UserDto }>> {
    return this.request('/api/auth/guest', { method: 'POST', json: { displayName } });
  }

  register(input: { email: string; password: string; displayName: string }): Promise<Result<{ user: UserDto }>> {
    return this.request('/api/auth/register', { method: 'POST', json: input });
  }

  login(input: { email: string; password: string }): Promise<Result<{ user: UserDto }>> {
    return this.request('/api/auth/login', { method: 'POST', json: input });
  }

  logout(): Promise<Result<{ ok: true }>> {
    return this.request('/api/auth/logout', { method: 'POST', json: {} });
  }

  updateProfile(displayName: string): Promise<Result<{ user: UserDto }>> {
    return this.request('/api/me', { method: 'PATCH', json: { displayName } });
  }

  /* ---------------------------------------------------------- preferences */

  savePreferences(prefs: Partial<PreferencesDto>): Promise<Result<{ preferences: PreferencesDto }>> {
    return this.request('/api/me/preferences', { method: 'PUT', json: prefs });
  }

  getPreferences(): Promise<Result<{ preferences: PreferencesDto }>> {
    return this.request('/api/me/preferences');
  }

  /* ------------------------------------------------------------- discovery */

  search(query: string, cursor?: string | null): Promise<Result<{ items: SearchHit[]; nextCursor: string | null; source: string; error?: string; hint?: string }>> {
    const params = new URLSearchParams({ q: query });
    if (cursor) params.set('cursor', cursor);
    const gatewayBase = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_PROVIDER_GATEWAY_URL;
    return this.request<{ items: SearchHit[]; nextCursor: string | null; source: string }>(`/api/provider/youtube/search?${params}`, {}, gatewayBase)
      .then(result => {
        if (result.ok) return result;
        if (result.failure.kind !== 'network' && !(result.failure.kind === 'http' && [404, 405, 503].includes(result.failure.status))) return result;
        return this.request(`/api/search?${params}`);
      });
  }

  suggestions(query: string): Promise<Result<{ suggestions: string[] }>> {
    const params = new URLSearchParams({ q: query });
    return this.request(`/api/search/suggestions?${params}`);
  }

  resolve(input: string): Promise<Result<{ track: TrackDto }>> {
    return this.request(`/api/resolve?id=${encodeURIComponent(input)}`);
  }

  recommendations(limit = 12): Promise<Result<Recommendations>> {
    return this.request(`/api/recommendations?limit=${limit}`);
  }

  providers(): Promise<Result<ProviderReport>> {
    return this.request('/api/providers');
  }

  lyrics(trackId: string): Promise<Result<{ lines: string[]; source: string } | undefined>> {
    return this.request(`/api/lyrics?id=${encodeURIComponent(trackId)}`);
  }

  /* --------------------------------------------------------------- library */

  likes(): Promise<Result<{ items: (TrackDto & { likedAt: number })[] }>> {
    return this.request('/api/library/likes');
  }

  like(track: Partial<TrackDto> & { providerTrackId: string }): Promise<Result<{ liked: boolean; track: TrackDto }>> {
    return this.request('/api/library/likes', { method: 'POST', json: track });
  }

  unlike(trackId: string): Promise<Result<{ liked: boolean }>> {
    return this.request(`/api/library/likes/${encodeURIComponent(trackId)}`, { method: 'DELETE' });
  }

  history(): Promise<
    Result<{ recent: (TrackDto & { playedAt: number })[]; history: (TrackDto & { playedAt: number; source: string })[] }>
  > {
    return this.request('/api/library/history');
  }

  recordPlay(
    track: Partial<TrackDto> & { providerTrackId: string },
    meta: { source?: string; progressMs?: number; completed?: boolean } = {},
  ): Promise<Result<{ recorded: boolean }>> {
    return this.request('/api/library/history', { method: 'POST', json: { ...track, ...meta } });
  }

  artists(): Promise<Result<{ artists: { id: string; providerId: string; name: string; thumbnail: string | null }[] }>> {
    return this.request('/api/library/artists');
  }

  follow(input: { providerId: string; name: string; thumbnail?: string | null }): Promise<Result<{ artistId: string }>> {
    return this.request('/api/library/artists', { method: 'POST', json: input });
  }

  unfollow(artistId: string): Promise<Result<{ followed: boolean }>> {
    return this.request(`/api/library/artists/${encodeURIComponent(artistId)}`, { method: 'DELETE' });
  }

  /* ------------------------------------------------------------- playlists */

  playlists(): Promise<Result<{ playlists: PlaylistDto[] }>> {
    return this.request('/api/playlists');
  }

  createPlaylist(input: { title: string; description?: string; isPublic?: boolean }): Promise<Result<{ playlist: PlaylistDto }>> {
    return this.request('/api/playlists', { method: 'POST', json: input });
  }

  /**
   * An artist page. `providerId` is the YouTube channel id (or its title when
   * that is all we have); `name` is sent as the search term the backend uses to
   * build the discography, which is why the page is honest about being
   * channel-derived rather than a curated artist entity.
   */
  artist(providerId: string, name: string): Promise<Result<ArtistPage>> {
    const q = new URLSearchParams({ name });
    return this.request(`/api/artists/${encodeURIComponent(providerId)}?${q.toString()}`);
  }

  playlist(id: string): Promise<Result<{ playlist: PlaylistDto; items: (TrackDto & { position: number })[] }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}`);
  }

  updatePlaylist(id: string, input: { title?: string; description?: string; isPublic?: boolean }): Promise<Result<{ playlist: PlaylistDto }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}`, { method: 'PATCH', json: input });
  }

  deletePlaylist(id: string): Promise<Result<{ deleted: true }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  addToPlaylist(id: string, track: Partial<TrackDto> & { providerTrackId: string }): Promise<Result<{ added: boolean }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}/items`, { method: 'POST', json: track });
  }

  removeFromPlaylist(id: string, trackId: string): Promise<Result<{ removed: true }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}/items/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    });
  }

  reorderPlaylist(id: string, trackIds: string[]): Promise<Result<{ ok: true }>> {
    return this.request(`/api/playlists/${encodeURIComponent(id)}/order`, { method: 'PUT', json: { trackIds } });
  }
}

export const api = new ApiClient();

/** Human copy for a failed call — never invents success. */
export function describeFailure(failure: ApiFailure): string {
  if (failure.kind === 'network') return 'You look offline. Check your connection and try again.';
  if (failure.kind === 'parse') return 'The server sent something unexpected.';
  if (failure.status === 401) return 'Sign in to use your library.';
  if (failure.status === 403) return 'That action is not allowed for this account.';
  if (failure.status === 404) return 'Not found.';
  if (failure.status === 429) return 'YouTube quota reached for today. Cached results still work.';
  if (failure.status === 503) return 'The database is still starting. Try again in a moment.';
  if (failure.error === 'search_not_configured') return 'Search needs a YouTube API key on the server. Pasting a link still works.';
  return failure.message ?? 'Something went wrong.';
}
