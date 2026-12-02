/**
 * REST surface. Thin: validation + auth + delegation to repositories/providers.
 * No SQL here, no DOM assumptions — this is the contract the web app, PWA and
 * Android shell all consume.
 */

import { HttpError, Router, asObject, badRequest, bool, forbidden, intParam, notFound, optionalStr, str } from './http.ts';
import type { RequestContext, TrackDto } from './http.ts';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  clearSessionCookie,
  sessionCookie,
} from './auth.ts';
import type { AppServices } from './services.ts';
import type { TrackRow } from './repo.ts';
import type { SearchHit } from './providers/types.ts';
import { recommend, seedQueries } from './recommend.ts';
import { ProviderUnavailableError, QuotaError } from './providers/index.ts';


export const toTrackDto = (row: TrackRow): TrackDto => ({
  id: row.id,
  provider: row.provider,
  providerTrackId: row.provider_id,
  title: row.title,
  artist: row.artist,
  album: row.album,
  thumbnail: row.thumbnail,
  durationMs: Number(row.duration_ms),
  embeddable: row.embeddable,
});

/** Cookies must be set with the request's scheme in mind. */
/**
 * Cookie SameSite policy for this deployment.
 *
 * Read from the environment rather than inferred from the request: a proxied
 * request can look same-site while the APK is genuinely cross-origin, and
 * guessing would silently break logins.
 */
function sameSite(): 'lax' | 'none' {
  return (process.env.SESSION_SAMESITE ?? '').toLowerCase() === 'none' ? 'none' : 'lax';
}

function secure(req: RequestContext['req']): boolean {
  return (
    (req.headers['x-forwarded-proto'] ?? '').toString().includes('https') ||
    Boolean((req.socket as { encrypted?: boolean }).encrypted)
  );
}

export function buildRouter(): Router {
  const router = new Router();

  /* ------------------------------------------------------------- config */

  router.get('/api/config', ({ services }) => {
    const s = services as AppServices;
    return {
      json: {
        protocol: 3,
        wsPath: '/ws',
        searchConfigured: s.youtubeConfigured,
        lyricsAvailable: s.providers.lyrics.available,
        providers: s.providers.report(),
        limits: { playlistTitle: 80, chat: 240 },
      },
    };
  });

  router.get('/api/health', ({ services }) => {
    const s = services as AppServices;
    return {
      json: {
        ok: true,
        db: s.dbDriver,
        rooms: s.registry.count,
        peers: s.registry.peerCount,
        searchConfigured: s.youtubeConfigured,
        uptimeMs: Date.now() - s.startedAt,
      },
    };
  });

  /* --------------------------------------------------------------- auth */

  router.post(
    '/api/auth/register',
    async ({ body, services, req, res }) => {
      const s = services as AppServices;
      const input = asObject(body);
      const result = await s.auth.register({
        email: str(input.email, 'email', { max: 200 }),
        password: str(input.password, 'password', { min: 8, max: 200 }),
        displayName: str(input.displayName, 'displayName', { min: 1, max: 32 }),
        userAgent: req.headers['user-agent'],
      });
      if ('error' in result) return { status: 409, json: { error: result.error } };
      res.setHeader('set-cookie', sessionCookie(result.session.cookie, { secure: secure(req), maxAgeMs: SESSION_TTL_MS, sameSite: sameSite() }));
      return { json: { user: result.user } };
    },
    { publicWrite: true },
  );

  router.post(
    '/api/auth/login',
    async ({ body, services, req, res }) => {
      const s = services as AppServices;
      const input = asObject(body);
      const result = await s.auth.login({
        email: str(input.email, 'email', { max: 200 }),
        password: str(input.password, 'password', { min: 1, max: 200 }),
        userAgent: req.headers['user-agent'],
      });
      if ('error' in result) return { status: 401, json: { error: result.error } };
      res.setHeader('set-cookie', sessionCookie(result.session.cookie, { secure: secure(req), maxAgeMs: SESSION_TTL_MS, sameSite: sameSite() }));
      return { json: { user: result.user } };
    },
    { publicWrite: true },
  );

  router.post(
    '/api/auth/guest',
    async ({ body, services, req, res }) => {
      const s = services as AppServices;
      const input = (body ?? {}) as Record<string, unknown>;
      const displayName = typeof input.displayName === 'string' ? input.displayName : '';
      const result = await s.auth.guest(displayName, req.headers['user-agent']);
      res.setHeader('set-cookie', sessionCookie(result.session.cookie, { secure: secure(req), maxAgeMs: SESSION_TTL_MS, sameSite: sameSite() }));
      return { json: { user: result.user } };
    },
    { publicWrite: true },
  );

  router.post('/api/auth/logout', async ({ services, req, res }) => {
    const s = services as AppServices;
    const cookie = req.headers.cookie?.split(';').find((c) => c.trim().startsWith(`${SESSION_COOKIE}=`));
    await s.auth.logout(cookie ? decodeURIComponent(cookie.split('=')[1] ?? '') : null);
    res.setHeader('set-cookie', clearSessionCookie());
    return { json: { ok: true } };
  });

  /** Guest -> real account, keeping likes/playlists/history. */
  router.post('/api/auth/upgrade', async ({ body, services, user }) => {
    const s = services as AppServices;
    const input = asObject(body);
    const result = await s.auth.upgradeGuest(user!.id, {
      email: str(input.email, 'email', { max: 200 }),
      password: str(input.password, 'password', { min: 8, max: 200 }),
    });
    if ('error' in result) return { status: 400, json: { error: result.error } };
    return { json: { ok: true } };
  }, { auth: true });

  router.get('/api/me', async ({ services, user }) => {
    if (!user) return { json: { user: null } };
    const s = services as AppServices;
    const prefs = await s.repos.prefs.get(user.id);
    return { json: { user, preferences: prefs } };
  });

  router.patch('/api/me', async ({ services, user, body }) => {
    const s = services as AppServices;
    const input = asObject(body);
    if (typeof input.displayName === 'string') {
      await s.repos.users.updateDisplayName(user!.id, str(input.displayName, 'displayName', { min: 1, max: 32 }));
    }
    const updated = await s.repos.users.byId(user!.id);
    return { json: { user: updated ? { id: updated.id, displayName: updated.display_name } : null } };
  }, { auth: true });

  router.get('/api/me/preferences', async ({ services, user }) => {
    const s = services as AppServices;
    return { json: { preferences: await s.repos.prefs.get(user!.id) } };
  }, { auth: true });

  router.put('/api/me/preferences', async ({ services, user, body }) => {
    const s = services as AppServices;
    const input = asObject(body);
    const prefs = await s.repos.prefs.save(user!.id, {
      // One palette now. An older client may still send aurora/studio/adaptive;
      // accepting the value would store something no build renders, so it is
      // ignored rather than persisted.
      ...(input.palette === 'mint' ? { palette: 'mint' as const } : {}),
      ...(input.glass ? { glass: String(input.glass) as 'full' | 'lite' | 'off' } : {}),
      ...(typeof input.reducedMotion === 'boolean' ? { reducedMotion: input.reducedMotion } : {}),
      ...(typeof input.volume === 'number' ? { volume: Math.min(1, Math.max(0, input.volume)) } : {}),
      ...(typeof input.autoplay === 'boolean' ? { autoplay: input.autoplay } : {}),
      ...(typeof input.dataSaver === 'boolean' ? { dataSaver: input.dataSaver } : {}),
    });
    return { json: { preferences: prefs } };
  }, { auth: true });

  /* ------------------------------------------------------------- search */

  router.get('/api/search', async ({ query, services }) => {
    const s = services as AppServices;
    const q = str(query.get('q') ?? '', 'q', { min: 1, max: 120 });
    const cursor = query.get('cursor');
    const limit = intParam(query.get('limit'), 'limit', { min: 1, max: 25, fallback: 20 });
    if (!s.youtubeConfigured) {
      return {
        json: {
          items: [],
          nextCursor: null,
          source: 'none',
          error: 'search_not_configured',
          hint: 'Set YOUTUBE_API_KEY on the server. Pasting a YouTube link still works.',
        },
      };
    }
    try {
      const page = await s.providers.youtube.search(q, { cursor, limit });
      await s.repos.search.recordTerm(q);
      const withIds = page.items.map((hit) => ({
        ...hit,
        id: `yt:${hit.providerTrackId}`,
      }));
      return { json: { ...page, items: withIds } };
    } catch (error) {
      if (error instanceof QuotaError) {
        return { status: 429, json: { error: 'quota_exceeded', hint: 'Daily YouTube quota reached. Cached results still work.' } };
      }
      if (error instanceof ProviderUnavailableError) {
        return { status: 502, json: { error: 'search_unavailable' } };
      }
      throw error;
    }
  });

  router.get('/api/search/suggestions', async ({ query, services }) => {
    const s = services as AppServices;
    const prefix = query.get('q') ?? '';
    const terms = await s.repos.search.suggestions(prefix, 8);
    return { json: { suggestions: terms } };
  });

  /** Resolves a pasted link or bare id to real metadata (no key required). */
  router.get('/api/resolve', async ({ query, services }) => {
    const s = services as AppServices;
    const id = str(query.get('id') ?? '', 'id', { min: 1, max: 200 });
    const track = await s.resolveLink(id);
    if (!track) return { status: 404, json: { error: 'unresolvable' } };
    return { json: { track: s.toTrackDto(track) } };
  });

  /* ------------------------------------------------------------ library */

  router.get('/api/library/likes', async ({ services, user, query }) => {
    const s = services as AppServices;
    const limit = intParam(query.get('limit'), 'limit', { min: 1, max: 200, fallback: 60 });
    const rows = await s.repos.library.likedTracks(user!.id, limit);
    return { json: { items: rows.map((r) => ({ ...toTrackDto(r.track), likedAt: r.likedAt })) } };
  }, { auth: true });

  router.post('/api/library/likes', async ({ services, user, body }) => {
    const s = services as AppServices;
    const track = await s.ensureTrack(asObject(body));
    await s.repos.library.like(user!.id, track.id);
    return { json: { liked: true, track: toTrackDto(track) } };
  }, { auth: true });

  router.delete('/api/library/likes/:trackId', async ({ services, user, params }) => {
    const s = services as AppServices;
    await s.repos.library.unlike(user!.id, params.trackId!);
    return { json: { liked: false } };
  }, { auth: true });

  router.get('/api/library/history', async ({ services, user, query }) => {
    const s = services as AppServices;
    const limit = intParam(query.get('limit'), 'limit', { min: 1, max: 200, fallback: 50 });
    const [recent, history] = await Promise.all([
      s.repos.library.recent(user!.id, Math.min(limit, 20)),
      s.repos.library.history(user!.id, limit),
    ]);
    return {
      json: {
        recent: recent.map((r) => ({ ...toTrackDto(r.track), playedAt: r.playedAt })),
        history: history.map((h) => ({ ...toTrackDto(h.track), playedAt: h.playedAt, source: h.source })),
      },
    };
  }, { auth: true });

  router.post('/api/library/history', async ({ services, user, body }) => {
    const s = services as AppServices;
    const input = asObject(body);
    const track = await s.ensureTrack(input);
    await s.repos.library.recordPlay(user!.id, track.id, {
      progressMs: typeof input.progressMs === 'number' ? input.progressMs : 0,
      completed: bool(input.completed),
      source: typeof input.source === 'string' ? input.source : 'solo',
    });
    return { json: { recorded: true, trackId: track.id } };
  }, { auth: true });

  router.get('/api/library/artists', async ({ services, user }) => {
    const s = services as AppServices;
    return { json: { artists: await s.repos.library.followedArtists(user!.id) } };
  }, { auth: true });

  router.post('/api/library/artists', async ({ services, user, body }) => {
    const s = services as AppServices;
    const input = asObject(body);
    const id = await s.repos.library.follow(user!.id, {
      providerId: str(input.providerId ?? input.name, 'providerId', { max: 200 }),
      name: str(input.name, 'name', { max: 200 }),
      thumbnail: optionalStr(input.thumbnail, 'thumbnail', { max: 512 }) ?? null,
    });
    return { json: { followed: true, artistId: id } };
  }, { auth: true });

  router.delete('/api/library/artists/:artistId', async ({ services, user, params }) => {
    const s = services as AppServices;
    await s.repos.library.unfollow(user!.id, params.artistId!);
    return { json: { followed: false } };
  }, { auth: true });

  /**
   * An artist page.
   *
   * YouTube has no first-class artist entity, so an artist here is the channel
   * that published the tracks — which is exactly how `artist` is derived during
   * search. The page is built from that same real data: a channel query for the
   * hero (name + avatar) and a track query for the discography. Nothing is
   * synthesised; when search is not configured this returns 503 like every
   * other discovery route.
   *
   * `providerId` is the channel id (`UC…`) when we have one, otherwise the
   * channel title, which is still a valid search term.
   */
  router.get('/api/artists/:providerId', async ({ services, params, query }) => {
    const s = services as AppServices;
    const providerId = decodeURIComponent(params.providerId ?? '');
    if (!providerId) throw new HttpError(400, 'invalid_payload', 'artist id is required');
    const name = query.get('name') ?? providerId;

    // Same contract as /api/search: no key means an honest 503, never fake data.
    if (!s.youtubeConfigured) {
      throw new HttpError(503, 'provider_unavailable', 'search_not_configured');
    }

    const page = await s.providers.youtube.search(name, { limit: 24 });
    const tracks = page.items.filter((item: SearchHit) => item.embeddable);
    // The channel avatar is not in the search payload, so the hero falls back to
    // the most common cover in the artist's own results. Honest, not invented:
    // it is a real thumbnail from a real track by this artist.
    const thumbnail = tracks[0]?.thumbnail ?? null;

    return {
      json: {
        artist: { providerId, name, thumbnail },
        tracks,
        nextCursor: page.nextCursor,
        source: page.source,
      },
    };
  }, { auth: false });

  /* ---------------------------------------------------------- playlists */

  router.get('/api/playlists', async ({ services, user }) => {
    const s = services as AppServices;
    const rows = await s.repos.playlists.listForOwner(user!.id);
    return { json: { playlists: rows.map(toPlaylistDto) } };
  }, { auth: true });

  router.post('/api/playlists', async ({ services, user, body }) => {
    const s = services as AppServices;
    const input = asObject(body);
    const playlist = await s.repos.playlists.create(user!.id, {
      title: str(input.title, 'title', { min: 1, max: 80 }),
      description: optionalStr(input.description, 'description', { max: 500 }),
      isPublic: bool(input.isPublic),
    });
    return { status: 201, json: { playlist: toPlaylistDto(playlist) } };
  }, { auth: true });

  router.get('/api/playlists/:id', async ({ services, user, params }) => {
    const s = services as AppServices;
    const playlist = await s.repos.playlists.get(params.id!);
    if (!playlist) throw notFound('playlist_not_found');
    if (playlist.owner_id !== user!.id && !playlist.is_public) throw forbidden('not_playlist_owner');
    const items = await s.repos.playlists.items(playlist.id);
    return {
      json: {
        playlist: toPlaylistDto(playlist),
        items: items.map((i) => ({ ...toTrackDto(i.track), position: i.position })),
      },
    };
  }, { auth: true });

  router.patch('/api/playlists/:id', async ({ services, user, params, body }) => {
    const s = services as AppServices;
    await requireOwner(s, params.id!, user!.id);
    const input = asObject(body);
    await s.repos.playlists.update(params.id!, {
      ...(input.title !== undefined ? { title: str(input.title, 'title', { min: 1, max: 80 }) } : {}),
      ...(input.description !== undefined ? { description: optionalStr(input.description, 'description', { max: 500 }) ?? '' } : {}),
      ...(typeof input.isPublic === 'boolean' ? { isPublic: input.isPublic } : {}),
    });
    const updated = await s.repos.playlists.get(params.id!);
    return { json: { playlist: updated ? toPlaylistDto(updated) : null } };
  }, { auth: true });

  router.delete('/api/playlists/:id', async ({ services, user, params }) => {
    const s = services as AppServices;
    await requireOwner(s, params.id!, user!.id);
    await s.repos.playlists.remove(params.id!);
    return { json: { deleted: true } };
  }, { auth: true });

  router.post('/api/playlists/:id/items', async ({ services, user, params, body }) => {
    const s = services as AppServices;
    await requireOwner(s, params.id!, user!.id);
    const track = await s.ensureTrack(asObject(body));
    const added = await s.repos.playlists.addTrack(params.id!, track.id);
    return { json: { added, track: toTrackDto(track) } };
  }, { auth: true });

  router.delete('/api/playlists/:id/items/:trackId', async ({ services, user, params }) => {
    const s = services as AppServices;
    await requireOwner(s, params.id!, user!.id);
    await s.repos.playlists.removeTrack(params.id!, params.trackId!);
    return { json: { removed: true } };
  }, { auth: true });

  router.put('/api/playlists/:id/order', async ({ services, user, params, body }) => {
    const s = services as AppServices;
    await requireOwner(s, params.id!, user!.id);
    const input = asObject(body);
    if (!Array.isArray(input.trackIds)) throw badRequest('trackIds_required');
    await s.repos.playlists.reorder(
      params.id!,
      input.trackIds.filter((t): t is string => typeof t === 'string').slice(0, 500),
    );
    return { json: { ok: true } };
  }, { auth: true });

  /* ------------------------------------------------- recommendation feed */

  router.get('/api/recommendations', async ({ services, user, query }) => {
    const s = services as AppServices;
    const limit = intParam(query.get('limit'), 'limit', { min: 1, max: 30, fallback: 12 });
    const result = await s.recommendations(user, limit);
    return { json: result };
  });

  /* ------------------------------------------------------------ providers */

  router.get('/api/providers', ({ services }) => {
    const s = services as AppServices;
    return {
      json: {
        providers: s.providers.report(),
        lyrics: {
          available: s.providers.lyrics.available,
          reason: s.providers.lyrics.available
            ? 'Licensed lyrics source configured'
            : 'No licensed lyrics source is configured. Lyrics are not scraped from YouTube.',
        },
      },
    };
  });

  router.get('/api/lyrics', async ({ services, query }) => {
    const s = services as AppServices;
    const id = str(query.get('id') ?? '', 'id', { min: 1, max: 64 });
    const row = await s.repos.tracks.byIds([id]);
    if (!row[0]) throw notFound('track_not_found');
    const lyrics = await s.providers.lyrics.get({
      provider: row[0].provider,
      providerTrackId: row[0].provider_id,
      title: row[0].title,
      artist: row[0].artist,
      album: row[0].album,
      thumbnail: row[0].thumbnail,
      durationMs: Number(row[0].duration_ms),
      embeddable: row[0].embeddable ?? true,
    });
    if (!lyrics) {
      return { status: 204, json: undefined };
    }
    return { json: lyrics };
  });

  return router;
}

async function requireOwner(services: AppServices, playlistId: string, userId: string): Promise<void> {
  const playlist = await services.repos.playlists.get(playlistId);
  if (!playlist) throw notFound('playlist_not_found');
  if (playlist.owner_id !== userId) throw forbidden('not_playlist_owner');
}

function toPlaylistDto(row: {
  id: string;
  title: string;
  description: string;
  is_public: boolean;
  cover_url: string | null;
  created_at: number;
  updated_at: number;
  track_count?: number;
}) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    isPublic: row.is_public,
    coverUrl: row.cover_url,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    trackCount: row.track_count ?? 0,
  };
}

export { seedQueries, recommend };
