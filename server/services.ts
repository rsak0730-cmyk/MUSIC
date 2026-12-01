/**
 * Application services: the orchestration layer between transport (HTTP/WS)
 * and repositories/providers. Everything here is presentation-agnostic.
 */

import type { AuthService, AuthUser } from './auth.ts';
import type { Db } from './db.ts';
import type { Repos, TrackRow } from './repo.ts';
import type { ProviderRegistry } from './providers/index.ts';
import type { RoomRegistry } from './registry.ts';
import { parseYouTubeUrl } from '../shared/protocol.ts';
import { recommend, seedQueries, type Candidate, type RecommendationSet } from './recommend.ts';
import type { TrackDto } from './http.ts';

export interface AppServices {
  repos: Repos;
  auth: AuthService;
  providers: ProviderRegistry;
  registry: RoomRegistry;
  dbDriver: 'pg' | 'pglite';
  startedAt: number;
  youtubeConfigured: boolean;
  /** Link or bare id -> persisted track (and cached metadata when possible). */
  resolveLink(input: string): Promise<TrackRow | null>;
  /** Accepts either an existing track id or a provider payload from the client. */
  ensureTrack(payload: Record<string, unknown>): Promise<TrackRow>;
  toTrackDto(row: TrackRow): TrackDto;
  recommendations(user: AuthUser | null, limit: number): Promise<RecommendationSet>;
  close(): Promise<void>;
}

export interface ServiceOptions {
  db: Db;
  repos: Repos;
  auth: AuthService;
  providers: ProviderRegistry;
  registry: RoomRegistry;
  dbDriver: 'pg' | 'pglite';
}

export function createServices(options: ServiceOptions): AppServices {
  const { repos, providers, db } = options;
  const startedAt = Date.now();

  const toTrackDto = (row: TrackRow): TrackDto => ({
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

  /** Resolve link/id -> track row, enriching metadata through the provider when configured. */
  async function resolveLink(input: string): Promise<TrackRow | null> {
    const parsed = parseYouTubeUrl(input);
    if (!parsed) return null;

    // If the API key is configured, fetch authoritative metadata (1 quota unit).
    const metadata = providers.metadata('youtube');
    if (metadata) {
      const [detail] = await metadata.getTracks([parsed.videoId]).catch(() => []);
      if (detail) {
        const existing = await repos.tracks.findByProviderId(parsed.videoId);
        // Only force a write when the row is new or still a placeholder.
        const refresh = !existing || existing.title === 'Shared YouTube video';
        return repos.tracks.upsert({
          provider: 'youtube',
          providerId: detail.providerTrackId,
          title: detail.title,
          artist: detail.artist,
          thumbnail: detail.thumbnail,
          durationMs: detail.durationMs,
          embeddable: detail.embeddable,
        }, Date.now(), undefined, { refresh });
      }
    }
    // No key: still a real, playable track — just with honest placeholder metadata
    // that the player replaces once the iframe reports the real title.
    return repos.tracks.upsert({
      provider: 'youtube',
      providerId: parsed.videoId,
      title: 'Shared YouTube video',
      artist: 'YouTube',
      thumbnail: parsed.thumbnail,
      durationMs: 0,
      embeddable: true,
    });
  }

  async function ensureTrack(payload: Record<string, unknown>): Promise<TrackRow> {
    const id = typeof payload.id === 'string' ? payload.id : null;
    if (id) {
      const existing = await repos.tracks.byIds([id]);
      if (existing[0]) return existing[0];
    }
    const providerTrackId =
      (typeof payload.providerTrackId === 'string' && payload.providerTrackId) ||
      (typeof payload.videoId === 'string' && payload.videoId) ||
      null;
    if (!providerTrackId) throw new Error('providerTrackId_required');

    const provider = payload.provider === 'local' ? 'local' : 'youtube';
    return repos.tracks.upsert({
      provider,
      providerId: String(providerTrackId).slice(0, 200),
      title: typeof payload.title === 'string' && payload.title ? payload.title : 'Unknown title',
      artist: typeof payload.artist === 'string' && payload.artist ? payload.artist : 'Unknown artist',
      album: typeof payload.album === 'string' ? payload.album : null,
      thumbnail: typeof payload.thumbnail === 'string' ? payload.thumbnail : null,
      durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : 0,
      embeddable: payload.embeddable !== false,
    });
  }

  /**
   * Recommendations: rule-based, explainable. Candidates come from real liked /
   * recently-played tracks, plus provider search seeded by the user's top
   * artists. With no signals the response is flagged cold_start.
   */
  async function recommendations(user: AuthUser | null, limit: number): Promise<RecommendationSet> {
    const emptyTaste = {
      topArtists: [],
      recentTrackIds: [],
      likedTrackIds: [],
      followedArtistNames: [],
      playCounts: 0,
    };
    const taste = user ? await repos.library.tasteProfile(user.id) : emptyTaste;

    const candidates: Candidate[] = [];
    const push = (row: TrackRow): void => {
      candidates.push({
        providerTrackId: `${row.provider}:${row.provider_id}`,
        title: row.title,
        artist: row.artist,
        thumbnail: row.thumbnail,
        durationMs: Number(row.duration_ms),
        embeddable: row.embeddable,
      });
    };

    // 1. Liked + recently played tracks are the strongest real signals.
    if (user) {
      const liked = await repos.library.likedTracks(user.id, 20);
      liked.forEach((l) => push(l.track));
      const recent = await repos.library.recent(user.id, 20);
      recent.forEach((r) => push(r.track));
    }

    // 2. Fresh candidates from provider search, seeded by the taste profile.
    if (providers.metadata('youtube')) {
      const seeds = seedQueries(taste, 'music');
      for (const seed of seeds.slice(0, 2)) {
        try {
          const page = await providers.youtube.search(seed, { limit: 12 });
          for (const hit of page.items) {
            candidates.push({
              providerTrackId: `youtube:${hit.providerTrackId}`,
              title: hit.title,
              artist: hit.artist,
              thumbnail: hit.thumbnail,
              durationMs: hit.durationMs,
              embeddable: hit.embeddable,
            });
          }
        } catch {
          // Quota or network problems must not break the feed.
        }
      }
    }

    return recommend(taste, candidates, limit);
  }

  return {
    repos,
    auth: options.auth,
    providers,
    registry: options.registry,
    dbDriver: options.dbDriver,
    startedAt,
    youtubeConfigured: providers.youtube.configured,
    resolveLink,
    ensureTrack,
    toTrackDto,
    recommendations,
    async close() {
      await db.close();
    },
  };
}
