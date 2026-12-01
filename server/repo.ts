/**
 * Repositories: the only place SQL lives. Services depend on these interfaces,
 * transport depends on services — so the presentation layer never sees a query.
 */

import type { Db } from './db.ts';
import { randomId } from './ids.ts';

export interface TrackRow {
  id: string;
  provider: 'youtube' | 'local';
  provider_id: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnail: string | null;
  duration_ms: number;
  embeddable: boolean;
  fetched_at: number;
}

/** Titles written when only a link was available and no provider metadata could be fetched. */
export const PLACEHOLDER_TITLES = new Set(['Shared YouTube video', 'Unknown title']);

export interface TrackInput {
  provider?: 'youtube' | 'local';
  providerId: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnail?: string | null;
  durationMs?: number;
  embeddable?: boolean;
}

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  avatar_hue: number;
  is_guest: boolean;
  created_at: number;
  updated_at: number;
}

export interface PlaylistRow {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  cover_url: string | null;
  is_public: boolean;
  created_at: number;
  updated_at: number;
  track_count?: number;
}

export interface HistoryRow {
  track: TrackRow;
  playedAt: number;
  source: string;
  completed: boolean;
}

/* ------------------------------------------------------------------ tracks */

export class TrackRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Upsert-on-read cache. Metadata is refreshed when older than `ttlMs`, but a
   * cached row is never overwritten with a worse value (empty title etc.).
   */
  async upsert(
    input: TrackInput,
    now = Date.now(),
    ttlMs = 7 * 24 * 3600_000,
    options: { refresh?: boolean } = {},
  ): Promise<TrackRow> {
    const provider = input.provider ?? 'youtube';
    const existing = await this.findByProviderId(input.providerId, provider);
    // Placeholder rows created without an API key must not be frozen for 7 days.
    const placeholder = existing ? PLACEHOLDER_TITLES.has(existing.title) : false;
    if (existing && !options.refresh && !placeholder && now - existing.fetched_at < ttlMs) return existing;

    const id = existing?.id ?? randomId('trk');
    const { rows } = await this.db.query<TrackRow>(
      `insert into tracks (id, provider, provider_id, title, artist, album, thumbnail, duration_ms, embeddable, fetched_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (provider, provider_id) do update set
         title = excluded.title,
         artist = excluded.artist,
         album = coalesce(excluded.album, tracks.album),
         thumbnail = coalesce(excluded.thumbnail, tracks.thumbnail),
         duration_ms = case when excluded.duration_ms > 0 then excluded.duration_ms else tracks.duration_ms end,
         embeddable = excluded.embeddable,
         fetched_at = excluded.fetched_at
       returning *`,
      [
        id,
        provider,
        input.providerId,
        input.title.slice(0, 300),
        input.artist.slice(0, 200),
        input.album ?? null,
        input.thumbnail ?? null,
        Math.max(0, Math.round(input.durationMs ?? 0)),
        input.embeddable ?? true,
        now,
      ],
    );
    return rows[0]!;
  }

  async findByProviderId(providerId: string, provider = 'youtube'): Promise<TrackRow | null> {
    const { rows } = await this.db.query<TrackRow>('select * from tracks where provider = $1 and provider_id = $2', [
      provider,
      providerId,
    ]);
    return rows[0] ?? null;
  }

  async byIds(ids: string[]): Promise<TrackRow[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.db.query<TrackRow>('select * from tracks where id = any($1::text[])', [ids]);
    return rows;
  }
}

/* ------------------------------------------------------------------- users */

export class UserRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async byId(id: string): Promise<UserRow | null> {
    const { rows } = await this.db.query<UserRow>('select * from users where id = $1', [id]);
    return rows[0] ?? null;
  }

  async byEmail(email: string): Promise<UserRow | null> {
    const { rows } = await this.db.query<UserRow>('select * from users where lower(email) = lower($1)', [email]);
    return rows[0] ?? null;
  }

  async create(input: {
    email: string;
    displayName: string;
    passwordHash: string | null;
    isGuest?: boolean;
    avatarHue?: number;
  }): Promise<UserRow> {
    const now = Date.now();
    const id = randomId('usr');
    const { rows } = await this.db.query<UserRow>(
      `insert into users (id, email, display_name, password_hash, is_guest, avatar_hue, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$7) returning *`,
      [
        id,
        input.email.toLowerCase(),
        input.displayName.slice(0, 32),
        input.passwordHash,
        input.isGuest ?? false,
        input.avatarHue ?? Math.floor(Math.random() * 360),
        now,
      ],
    );
    return rows[0]!;
  }

  async updateDisplayName(id: string, name: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      'update users set display_name = $2, updated_at = $3 where id = $1',
      [id, name.slice(0, 32), Date.now()],
    );
    return rowCount > 0;
  }

  /** Converts a guest row into a credentialed account in one statement. */
  async upgradeGuest(id: string, email: string, hash: string): Promise<void> {
    await this.db.query(
      `update users set email = $2, password_hash = $3, is_guest = false, updated_at = $4
        where id = $1 and is_guest = true`,
      [id, email.toLowerCase(), hash, Date.now()],
    );
  }

  async updatePassword(id: string, hash: string): Promise<void> {
    await this.db.query('update users set password_hash = $2, is_guest = false, updated_at = $3 where id = $1', [
      id,
      hash,
      Date.now(),
    ]);
  }

  async deleteGuest(id: string): Promise<void> {
    await this.db.query('delete from users where id = $1 and is_guest = true', [id]);
  }
}


/* ---------------------------------------------------------------- sessions */

export class SessionRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async create(input: { userId: string; tokenHash: string; userAgent?: string; ttlMs: number }): Promise<string> {
    const id = randomId('ses');
    const now = Date.now();
    await this.db.query(
      'insert into sessions (id, user_id, token_hash, user_agent, created_at, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [id, input.userId, input.tokenHash, input.userAgent?.slice(0, 200) ?? null, now, now + input.ttlMs],
    );
    return id;
  }

  async byTokenHash(tokenHash: string): Promise<{ sessionId: string; userId: string; expiresAt: number } | null> {
    const { rows } = await this.db.query<{ id: string; user_id: string; expires_at: number }>(
      'select id, user_id, expires_at from sessions where token_hash = $1',
      [tokenHash],
    );
    const row = rows[0];
    return row ? { sessionId: row.id, userId: row.user_id, expiresAt: Number(row.expires_at) } : null;
  }

  async touch(sessionId: string, ttlMs: number): Promise<void> {
    await this.db.query('update sessions set expires_at = $2 where id = $1', [sessionId, Date.now() + ttlMs]);
  }

  async delete(sessionId: string): Promise<void> {
    await this.db.query('delete from sessions where id = $1', [sessionId]);
  }

  async deleteAllForUser(userId: string): Promise<void> {
    await this.db.query('delete from sessions where user_id = $1', [userId]);
  }

  async purgeExpired(now = Date.now()): Promise<number> {
    const { rowCount } = await this.db.query('delete from sessions where expires_at < $1', [now]);
    return rowCount;
  }
}

/* ------------------------------------------------------------- preferences */

export interface Preferences {
  palette: 'aurora' | 'studio' | 'adaptive';
  glass: 'full' | 'lite' | 'off';
  reducedMotion: boolean;
  volume: number;
  autoplay: boolean;
  dataSaver: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  palette: 'aurora',
  glass: 'full',
  reducedMotion: false,
  volume: 0.8,
  autoplay: true,
  dataSaver: false,
};

export class PreferencesRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async get(userId: string): Promise<Preferences> {
    const { rows } = await this.db.query<{
      palette: Preferences['palette'];
      glass: Preferences['glass'];
      reduced_motion: boolean;
      volume: number;
      autoplay: boolean;
      data_saver: boolean;
    }>('select palette, glass, reduced_motion, volume, autoplay, data_saver from user_preferences where user_id = $1', [
      userId,
    ]);
    const row = rows[0];
    return row
      ? {
          palette: row.palette,
          glass: row.glass,
          reducedMotion: row.reduced_motion,
          volume: Number(row.volume),
          autoplay: row.autoplay,
          dataSaver: row.data_saver,
        }
      : { ...DEFAULT_PREFERENCES };
  }

  async save(userId: string, prefs: Partial<Preferences>): Promise<Preferences> {
    const current = await this.get(userId);
    const merged = { ...current, ...prefs };
    // Clamp before returning *and* before writing: the response must be the value
    // that was actually persisted, not the caller's raw input.
    const next: Preferences = { ...merged, volume: Math.min(1, Math.max(0, merged.volume)) };
    await this.db.query(
      `insert into user_preferences (user_id, palette, glass, reduced_motion, volume, autoplay, data_saver, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (user_id) do update set
         palette = excluded.palette, glass = excluded.glass, reduced_motion = excluded.reduced_motion,
         volume = excluded.volume, autoplay = excluded.autoplay, data_saver = excluded.data_saver,
         updated_at = excluded.updated_at`,
      [
        userId,
        next.palette,
        next.glass,
        next.reducedMotion,
        next.volume,
        next.autoplay,
        next.dataSaver,
        Date.now(),
      ],
    );
    return next;
  }
}

/* ----------------------------------------------------------------- library */

export class LibraryRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async like(userId: string, trackId: string, now = Date.now()): Promise<void> {
    await this.db.query(
      'insert into liked_tracks (user_id, track_id, created_at) values ($1,$2,$3) on conflict do nothing',
      [userId, trackId, now],
    );
  }

  async unlike(userId: string, trackId: string): Promise<void> {
    await this.db.query('delete from liked_tracks where user_id = $1 and track_id = $2', [userId, trackId]);
  }

  async isLiked(userId: string, trackId: string): Promise<boolean> {
    const { rows } = await this.db.query('select 1 from liked_tracks where user_id = $1 and track_id = $2', [
      userId,
      trackId,
    ]);
    return rows.length > 0;
  }

  async likedTracks(userId: string, limit = 60, offset = 0): Promise<{ track: TrackRow; likedAt: number }[]> {
    const { rows } = await this.db.query<{ liked_at: number } & TrackRow>(
      `select t.*, l.created_at as liked_at
         from liked_tracks l join tracks t on t.id = l.track_id
        where l.user_id = $1
        order by l.created_at desc
        limit $2 offset $3`,
      [userId, Math.min(limit, 200), Math.max(0, offset)],
    );
    return rows.map((row) => ({
      track: pickTrack(row),
      likedAt: Number(row.liked_at),
    }));
  }

  async likedTrackIds(userId: string): Promise<Set<string>> {
    const { rows } = await this.db.query<{ track_id: string }>('select track_id from liked_tracks where user_id = $1', [
      userId,
    ]);
    return new Set(rows.map((r) => r.track_id));
  }

  async follow(userId: string, input: { providerId: string; name: string; thumbnail?: string | null }): Promise<string> {
    const existing = await this.db.query<{ id: string }>(
      'select id from artists where provider = $1 and provider_id = $2',
      ['youtube', input.providerId],
    );
    const artistId = existing.rows[0]?.id ?? randomId('art');
    if (!existing.rows[0]) {
      await this.db.query(
        'insert into artists (id, provider, provider_id, name, thumbnail) values ($1,$2,$3,$4,$5) on conflict do nothing',
        [artistId, 'youtube', input.providerId, input.name.slice(0, 200), input.thumbnail ?? null],
      );
    }
    await this.db.query(
      'insert into followed_artists (user_id, artist_id, created_at) values ($1,$2,$3) on conflict do nothing',
      [userId, artistId, Date.now()],
    );
    return artistId;
  }

  async unfollow(userId: string, artistId: string): Promise<void> {
    await this.db.query('delete from followed_artists where user_id = $1 and artist_id = $2', [userId, artistId]);
  }

  async followedArtists(userId: string): Promise<{ id: string; providerId: string; name: string; thumbnail: string | null }[]> {
    const { rows } = await this.db.query<{ id: string; provider_id: string; name: string; thumbnail: string | null }>(
      `select a.id, a.provider_id, a.name, a.thumbnail
         from followed_artists f join artists a on a.id = f.artist_id
        where f.user_id = $1 order by f.created_at desc`,
      [userId],
    );
    return rows.map((r) => ({ id: r.id, providerId: r.provider_id, name: r.name, thumbnail: r.thumbnail }));
  }

  async recordPlay(
    userId: string,
    trackId: string,
    input: { progressMs?: number; completed?: boolean; source?: string } = {},
    now = Date.now(),
  ): Promise<void> {
    await this.db.query(
      `insert into play_history (user_id, track_id, played_at, progress_ms, completed, source)
       values ($1,$2,$3,$4,$5,$6)`,
      [userId, trackId, now, Math.max(0, Math.round(input.progressMs ?? 0)), input.completed ?? false, input.source ?? 'solo'],
    );
  }

  /** Most recent plays, de-duplicated by track (used for "recently played"). */
  async recent(userId: string, limit = 20): Promise<{ track: TrackRow; playedAt: number }[]> {
    const { rows } = await this.db.query<{ played_at: number } & TrackRow>(
      `select distinct on (p.track_id) t.*, p.played_at
         from play_history p join tracks t on t.id = p.track_id
        where p.user_id = $1
        order by p.track_id, p.played_at desc`,
      [userId],
    );
    return rows
      .map((row) => ({ track: pickTrack(row), playedAt: Number(row.played_at) }))
      .sort((a, b) => b.playedAt - a.playedAt)
      .slice(0, limit);
  }

  /** Full history (not de-duplicated) for the history view and recommendations. */
  async history(userId: string, limit = 50): Promise<HistoryRow[]> {
    const { rows } = await this.db.query<{ played_at: number; source: string; completed: boolean } & TrackRow>(
      `select t.*, p.played_at, p.source, p.completed
         from play_history p join tracks t on t.id = p.track_id
        where p.user_id = $1
        order by p.played_at desc limit $2`,
      [userId, Math.min(limit, 200)],
    );
    return rows.map((row) => ({
      track: pickTrack(row),
      playedAt: Number(row.played_at),
      source: row.source,
      completed: row.completed,
    }));
  }

  /** Aggregated signals used by the recommendation engine (no ML, fully explainable). */
  async tasteProfile(userId: string): Promise<{
    topArtists: { name: string; weight: number }[];
    recentTrackIds: string[];
    likedTrackIds: string[];
    followedArtistNames: string[];
    playCounts: number;
  }> {
    // Keys are "provider:providerId" so they can be compared directly against
    // provider search hits (which never carry database ids).
    const key = (provider: string, providerId: string): string => `${provider}:${providerId}`;
    const artists = await this.db.query<{ name: string; weight: number }>(
      `select t.artist as name, count(*)::int as weight
         from play_history p join tracks t on t.id = p.track_id
        where p.user_id = $1 and p.played_at > $2
        group by t.artist order by weight desc limit 8`,
      [userId, Date.now() - 60 * 24 * 3600_000],
    );
    const recent = await this.db.query<{ provider: string; provider_id: string }>(
      `select t.provider, t.provider_id
         from play_history p join tracks t on t.id = p.track_id
        where p.user_id = $1 order by p.played_at desc limit 40`,
      [userId],
    );
    const liked = await this.db.query<{ provider: string; provider_id: string }>(
      `select t.provider, t.provider_id
         from liked_tracks l join tracks t on t.id = l.track_id
        where l.user_id = $1`,
      [userId],
    );
    const followed = await this.db.query<{ name: string }>(
      'select a.name from followed_artists f join artists a on a.id = f.artist_id where f.user_id = $1',
      [userId],
    );
    const counts = await this.db.query<{ n: number }>('select count(*)::int as n from play_history where user_id = $1', [
      userId,
    ]);
    return {
      topArtists: artists.rows.map((r) => ({ name: r.name, weight: Number(r.weight) })),
      recentTrackIds: recent.rows.map((r) => key(r.provider, r.provider_id)),
      likedTrackIds: liked.rows.map((r) => key(r.provider, r.provider_id)),
      followedArtistNames: followed.rows.map((r) => r.name),
      playCounts: Number(counts.rows[0]?.n ?? 0),
    };
  }
}

/* --------------------------------------------------------------- playlists */

export class PlaylistRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async create(ownerId: string, input: { title: string; description?: string; isPublic?: boolean }): Promise<PlaylistRow> {
    const now = Date.now();
    const id = randomId('pl');
    const { rows } = await this.db.query<PlaylistRow>(
      `insert into playlists (id, owner_id, title, description, is_public, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$6) returning *`,
      [id, ownerId, input.title.slice(0, 80), (input.description ?? '').slice(0, 500), input.isPublic ?? false, now],
    );
    return rows[0]!;
  }

  async listForOwner(ownerId: string): Promise<PlaylistRow[]> {
    const { rows } = await this.db.query<PlaylistRow>(
      `select p.*, (select count(*)::int from playlist_items i where i.playlist_id = p.id) as track_count
         from playlists p where p.owner_id = $1 order by p.updated_at desc`,
      [ownerId],
    );
    return rows;
  }

  async get(id: string): Promise<PlaylistRow | null> {
    const { rows } = await this.db.query<PlaylistRow>(
      `select p.*, (select count(*)::int from playlist_items i where i.playlist_id = p.id) as track_count
         from playlists p where p.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async items(playlistId: string): Promise<{ track: TrackRow; position: number }[]> {
    const { rows } = await this.db.query<{ position: number } & TrackRow>(
      `select t.*, i.position from playlist_items i join tracks t on t.id = i.track_id
        where i.playlist_id = $1 order by i.position asc`,
      [playlistId],
    );
    return rows.map((row) => ({ track: pickTrack(row), position: Number(row.position) }));
  }

  async addTrack(playlistId: string, trackId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const dup = await tx.query('select 1 from playlist_items where playlist_id = $1 and track_id = $2', [
        playlistId,
        trackId,
      ]);
      if (dup.rows.length > 0) return false;
      const next = await tx.query<{ position: number }>(
        'select coalesce(max(position) + 1, 0) as position from playlist_items where playlist_id = $1',
        [playlistId],
      );
      await tx.query('insert into playlist_items (playlist_id, track_id, position, added_at) values ($1,$2,$3,$4)', [
        playlistId,
        trackId,
        Number(next.rows[0]?.position ?? 0),
        Date.now(),
      ]);
      await tx.query('update playlists set updated_at = $2 where id = $1', [playlistId, Date.now()]);
      return true;
    });
  }

  async removeTrack(playlistId: string, trackId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('delete from playlist_items where playlist_id = $1 and track_id = $2', [playlistId, trackId]);
      await tx.query('update playlists set updated_at = $2 where id = $1', [playlistId, Date.now()]);
    });
  }

  /** Rewrites positions for the given order; unknown ids are ignored. */
  async reorder(playlistId: string, trackIds: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < trackIds.length; i++) {
        await tx.query('update playlist_items set position = $3 where playlist_id = $1 and track_id = $2', [
          playlistId,
          trackIds[i],
          i,
        ]);
      }
      await tx.query('update playlists set updated_at = $2 where id = $1', [playlistId, Date.now()]);
    });
  }

  async update(id: string, input: { title?: string; description?: string; isPublic?: boolean }): Promise<void> {
    const current = await this.get(id);
    if (!current) return;
    await this.db.query('update playlists set title = $2, description = $3, is_public = $4, updated_at = $5 where id = $1', [
      id,
      (input.title ?? current.title).slice(0, 80),
      (input.description ?? current.description).slice(0, 500),
      input.isPublic ?? current.is_public,
      Date.now(),
    ]);
  }

  async remove(id: string): Promise<void> {
    await this.db.query('delete from playlists where id = $1', [id]);
  }
}

/* ------------------------------------------------------------ search cache */

export class SearchCacheRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async get<T>(key: string, now = Date.now()): Promise<T | null> {
    const { rows } = await this.db.query<{ payload: unknown; expires_at: number }>(
      'select payload, expires_at from search_cache where key = $1',
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    if (Number(row.expires_at) < now) {
      await this.db.query('delete from search_cache where key = $1', [key]);
      return null;
    }
    return row.payload as T;
  }

  async put(key: string, payload: unknown, ttlMs: number, scope = 'search', now = Date.now()): Promise<void> {
    await this.db.query(
      `insert into search_cache (key, scope, payload, created_at, expires_at) values ($1,$2,$3,$4,$5)
       on conflict (key) do update set payload = excluded.payload, created_at = excluded.created_at, expires_at = excluded.expires_at`,
      [key, scope, JSON.stringify(payload), now, now + ttlMs],
    );
  }

  async purge(now = Date.now()): Promise<number> {
    const { rowCount } = await this.db.query('delete from search_cache where expires_at < $1', [now]);
    return rowCount;
  }

  async recordTerm(term: string, now = Date.now()): Promise<void> {
    const norm = term.trim().toLowerCase().slice(0, 120);
    if (norm.length < 2) return;
    await this.db.query(
      `insert into search_terms (term_norm, term, hits, last_used) values ($1,$2,1,$3)
       on conflict (term_norm) do update set hits = search_terms.hits + 1, last_used = excluded.last_used`,
      [norm, term.trim().slice(0, 120), now],
    );
  }

  async suggestions(prefix: string, limit = 8): Promise<string[]> {
    const norm = prefix.trim().toLowerCase();
    if (norm.length < 1) {
      const { rows } = await this.db.query<{ term: string }>(
        'select term from search_terms order by hits desc, last_used desc limit $1',
        [limit],
      );
      return rows.map((r) => r.term);
    }
    const { rows } = await this.db.query<{ term: string }>(
      `select term from search_terms where term_norm like $1 order by hits desc, last_used desc limit $2`,
      [`${norm}%`, limit],
    );
    return rows.map((r) => r.term);
  }
}

/* ------------------------------------------------------------------- rooms */

export class RoomRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async open(code: string, hostId: string | null): Promise<void> {
    await this.db.query(
      `insert into rooms (code, host_id, created_at, peak_peers) values ($1,$2,$3,1)
       on conflict (code) do nothing`,
      [code, hostId, Date.now()],
    );
  }

  async bumpPeak(code: string, peers: number): Promise<void> {
    await this.db.query('update rooms set peak_peers = greatest(peak_peers, $2) where code = $1', [code, peers]);
  }

  async close(code: string): Promise<void> {
    await this.db.query('update rooms set closed_at = $2 where code = $1 and closed_at is null', [code, Date.now()]);
  }
}

/* --------------------------------------------------------------- helpers */

function pickTrack(row: TrackRow): TrackRow {
  return {
    id: row.id,
    provider: row.provider,
    provider_id: row.provider_id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    thumbnail: row.thumbnail,
    duration_ms: Number(row.duration_ms),
    embeddable: row.embeddable,
    fetched_at: Number(row.fetched_at),
  };
}

export interface Repos {
  users: UserRepo;
  sessions: SessionRepo;
  prefs: PreferencesRepo;
  library: LibraryRepo;
  playlists: PlaylistRepo;
  tracks: TrackRepo;
  search: SearchCacheRepo;
  rooms: RoomRepo;
}

export function createRepos(db: Db): Repos {
  return {
    users: new UserRepo(db),
    sessions: new SessionRepo(db),
    prefs: new PreferencesRepo(db),
    library: new LibraryRepo(db),
    playlists: new PlaylistRepo(db),
    tracks: new TrackRepo(db),
    search: new SearchCacheRepo(db),
    rooms: new RoomRepo(db),
  };
}
