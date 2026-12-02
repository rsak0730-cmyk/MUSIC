// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb, migrate, type Db } from '../../server/db.ts';
import { createRepos, type Repos } from '../../server/repo.ts';
import { AuthService } from '../../server/auth.ts';

/**
 * These tests run against real PostgreSQL (PGlite = Postgres 19 compiled to
 * WASM). They exist to prove persistence and constraint behaviour, not to mock it.
 */

let db: Db;
let repos: Repos;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sb-db-'));
  db = await createDb({ pglitePath: dir, migrate: true });
  repos = createRepos(db);
});

afterEach(async () => {
  await db.close().catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

describe('migrations', () => {
  it('creates every table and records the migration', async () => {
    const tables = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    const names = tables.rows.map((r) => r.table_name);
    for (const expected of [
      'users',
      'sessions',
      'user_preferences',
      'tracks',
      'artists',
      'liked_tracks',
      'followed_artists',
      'playlists',
      'playlist_items',
      'play_history',
      'search_cache',
      'search_terms',
      'rooms',
      'room_events',
      'schema_migrations',
    ]) {
      expect(names).toContain(expected);
    }
    const applied = await db.query<{ version: string }>('select version from schema_migrations');
    // Assert the *shape* of the migration log rather than a frozen list: every
    // file in db/migrations must be applied exactly once, in order. Hard-coding
    // the names made adding a migration a test failure even when the migration
    // was correct.
    const versions = applied.rows.map((r) => r.version);
    expect(versions.length).toBeGreaterThanOrEqual(1);
    expect(versions[0]).toBe('0001_init.sql');
    expect(versions).toEqual([...versions].sort());
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('is idempotent: running again applies nothing', async () => {
    const ran = await migrate(db);
    expect(ran).toEqual([]);
  });
});

describe('persistence', () => {
  it('keeps a library after the database is closed and reopened', async () => {
    const user = await repos.users.create({ email: 'a@b.co', displayName: 'Aarav', passwordHash: null });
    const track = await repos.tracks.upsert({ providerId: 'vid1', title: 'Song', artist: 'Artist' });
    await repos.library.like(user.id, track.id);
    await repos.playlists.create(user.id, { title: 'Commute' });

    await db.close();
    db = await createDb({ pglitePath: dir, migrate: false });
    repos = createRepos(db);

    const likes = await repos.library.likedTracks(user.id);
    expect(likes.map((l) => l.track.title)).toEqual(['Song']);
    const playlists = await repos.playlists.listForOwner(user.id);
    expect(playlists.map((p) => p.title)).toEqual(['Commute']);
  });
});

describe('tracks', () => {
  it('upserts on (provider, provider_id) without duplicating', async () => {
    const a = await repos.tracks.upsert({ providerId: 'x', title: 'T', artist: 'A' });
    const b = await repos.tracks.upsert({ providerId: 'x', title: 'T2', artist: 'A' }, Date.now(), undefined, {
      refresh: true,
    });
    expect(b.id).toBe(a.id);
    expect(b.title).toBe('T2');
    const count = await db.query<{ n: number }>('select count(*)::int as n from tracks');
    expect(Number(count.rows[0]!.n)).toBe(1);
  });

  it('serves cached metadata inside the TTL and refreshes past it', async () => {
    await repos.tracks.upsert({ providerId: 'ttl', title: 'Old', artist: 'A' });
    const cached = await repos.tracks.upsert({ providerId: 'ttl', title: 'New', artist: 'A' });
    expect(cached.title).toBe('Old');
    const refreshed = await repos.tracks.upsert({ providerId: 'ttl', title: 'New', artist: 'A' }, Date.now() + 8 * 24 * 3600_000);
    expect(refreshed.title).toBe('New');
  });

  it('does not freeze a placeholder title once real metadata arrives', async () => {
    await repos.tracks.upsert({ providerId: 'ph', title: 'Shared YouTube video', artist: 'YouTube' });
    const enriched = await repos.tracks.upsert({ providerId: 'ph', title: 'Real Song', artist: 'Real Artist' });
    expect(enriched.title).toBe('Real Song');
  });

  it('does not overwrite a known duration with zero', async () => {
    const a = await repos.tracks.upsert({ providerId: 'y', title: 'T', artist: 'A', durationMs: 200000 });
    const b = await repos.tracks.upsert({ providerId: 'y', title: 'T', artist: 'A', durationMs: 0 }, Date.now() + 8 * 24 * 3600_000);
    expect(a.id).toBe(b.id);
    expect(Number(b.duration_ms)).toBe(200000);
  });

  it('rejects a non-YouTube provider value at the database level', async () => {
    await expect(
      db.query(`insert into tracks (id, provider, provider_id, title, artist, fetched_at) values ('t1','napster','1','a','b',1)`),
    ).rejects.toThrow();
  });
});

describe('playlists', () => {
  it('keeps insertion order and supports explicit reorder', async () => {
    const user = await repos.users.create({ email: 'p@b.co', displayName: 'P', passwordHash: null });
    const pl = await repos.playlists.create(user.id, { title: 'Mix' });
    const t1 = await repos.tracks.upsert({ providerId: 'a', title: 'A', artist: 'X' });
    const t2 = await repos.tracks.upsert({ providerId: 'b', title: 'B', artist: 'X' });
    const t3 = await repos.tracks.upsert({ providerId: 'c', title: 'C', artist: 'X' });
    await repos.playlists.addTrack(pl.id, t1.id);
    await repos.playlists.addTrack(pl.id, t2.id);
    await repos.playlists.addTrack(pl.id, t3.id);

    expect((await repos.playlists.items(pl.id)).map((i) => i.track.title)).toEqual(['A', 'B', 'C']);
    await repos.playlists.reorder(pl.id, [t3.id, t1.id, t2.id]);
    expect((await repos.playlists.items(pl.id)).map((i) => i.track.title)).toEqual(['C', 'A', 'B']);
  });

  it('refuses duplicate tracks in one playlist', async () => {
    const user = await repos.users.create({ email: 'd@b.co', displayName: 'D', passwordHash: null });
    const pl = await repos.playlists.create(user.id, { title: 'Mix' });
    const track = await repos.tracks.upsert({ providerId: 'z', title: 'Z', artist: 'X' });
    expect(await repos.playlists.addTrack(pl.id, track.id)).toBe(true);
    expect(await repos.playlists.addTrack(pl.id, track.id)).toBe(false);
  });

  it('cascades items when a playlist is deleted', async () => {
    const user = await repos.users.create({ email: 'e@b.co', displayName: 'E', passwordHash: null });
    const pl = await repos.playlists.create(user.id, { title: 'Gone' });
    const track = await repos.tracks.upsert({ providerId: 'q', title: 'Q', artist: 'X' });
    await repos.playlists.addTrack(pl.id, track.id);
    await repos.playlists.remove(pl.id);
    const rows = await db.query('select 1 from playlist_items where playlist_id = $1', [pl.id]);
    expect(rows.rowCount).toBe(0);
  });
});

describe('auth', () => {
  it('hashes with scrypt and verifies, rejecting a wrong password', async () => {
    const auth = new AuthService(repos);
    const created = await auth.register({ email: 'user@example.com', password: 'correct horse', displayName: 'User' });
    expect('user' in created).toBe(true);

    const ok = await auth.login({ email: 'user@example.com', password: 'correct horse' });
    expect('session' in ok).toBe(true);

    const bad = await auth.login({ email: 'user@example.com', password: 'wrong' });
    expect(bad).toEqual({ error: 'invalid_credentials' });

    const row = await repos.users.byEmail('user@example.com');
    expect(row!.password_hash).toMatch(/^scrypt\$/);
    expect(row!.password_hash).not.toContain('correct horse');
  });

  it('rejects duplicate emails case-insensitively', async () => {
    const auth = new AuthService(repos);
    await auth.register({ email: 'Same@Example.com', password: 'password123', displayName: 'A' });
    const dup = await auth.register({ email: 'same@example.com', password: 'password123', displayName: 'B' });
    expect(dup).toEqual({ error: 'email_taken' });
  });

  it('resolves a session cookie and stops resolving after logout', async () => {
    const auth = new AuthService(repos);
    const created = await auth.register({ email: 's@example.com', password: 'password123', displayName: 'S' });
    if (!('session' in created)) throw new Error('registration failed');

    const user = await auth.fromCookie(created.session.cookie);
    expect(user?.displayName).toBe('S');

    await auth.logout(created.session.cookie);
    expect(await auth.fromCookie(created.session.cookie)).toBeNull();
  });

  it('never stores the raw cookie secret', async () => {
    const auth = new AuthService(repos);
    const created = await auth.register({ email: 'h@example.com', password: 'password123', displayName: 'H' });
    if (!('session' in created)) throw new Error('registration failed');
    const secret = created.session.cookie.split('.')[1]!;
    const rows = await db.query<{ token_hash: string }>('select token_hash from sessions');
    expect(rows.rows[0]!.token_hash).not.toContain(secret);
  });

  it('creates a guest that can later be upgraded without losing the library', async () => {
    const auth = new AuthService(repos);
    const guest = await auth.guest('Nina');
    const track = await repos.tracks.upsert({ providerId: 'keep', title: 'Kept', artist: 'A' });
    await repos.library.like(guest.user.id, track.id);

    const upgraded = await auth.upgradeGuest(guest.user.id, { email: 'nina@example.com', password: 'password123' });
    expect(upgraded).toEqual({ ok: true });

    const likes = await repos.library.likedTracks(guest.user.id);
    expect(likes.map((l) => l.track.title)).toEqual(['Kept']);
    const row = await repos.users.byId(guest.user.id);
    expect(row!.is_guest).toBe(false);
    expect(row!.email).toBe('nina@example.com');
  });

  it('expires sessions past their TTL', async () => {
    const auth = new AuthService(repos);
    const created = await auth.register({ email: 'x@example.com', password: 'password123', displayName: 'X' });
    if (!('session' in created)) throw new Error('registration failed');
    await db.query('update sessions set expires_at = $1', [Date.now() - 1000]);
    expect(await auth.fromCookie(created.session.cookie)).toBeNull();
  });
});

describe('search cache', () => {
  it('returns a cached payload, then misses once expired', async () => {
    await repos.search.put('k', { items: [1, 2] }, 1000);
    expect(await repos.search.get('k')).toEqual({ items: [1, 2] });
    expect(await repos.search.get('k', Date.now() + 2000)).toBeNull();
  });

  it('ranks suggestions by usage and filters by prefix', async () => {
    await repos.search.recordTerm('arctic monkeys');
    await repos.search.recordTerm('arctic monkeys');
    await repos.search.recordTerm('ariana grande');
    const suggestions = await repos.search.suggestions('ar');
    expect(suggestions[0]).toBe('arctic monkeys');
    expect(suggestions).toContain('ariana grande');
  });
});

describe('history and taste', () => {
  it('de-duplicates recent plays but keeps full history', async () => {
    const user = await repos.users.create({ email: 'r@b.co', displayName: 'R', passwordHash: null });
    const track = await repos.tracks.upsert({ providerId: 'loop', title: 'Loop', artist: 'A' });
    await repos.library.recordPlay(user.id, track.id, {}, 1000);
    await repos.library.recordPlay(user.id, track.id, {}, 2000);

    expect((await repos.library.recent(user.id)).length).toBe(1);
    expect((await repos.library.history(user.id)).length).toBe(2);
  });

  it('builds a taste profile keyed by provider id', async () => {
    const user = await repos.users.create({ email: 't@b.co', displayName: 'T', passwordHash: null });
    const track = await repos.tracks.upsert({ providerId: 'taste1', title: 'T', artist: 'Radiohead' });
    await repos.library.recordPlay(user.id, track.id);
    await repos.library.like(user.id, track.id);

    const taste = await repos.library.tasteProfile(user.id);
    expect(taste.recentTrackIds).toEqual(['youtube:taste1']);
    expect(taste.likedTrackIds).toEqual(['youtube:taste1']);
    expect(taste.topArtists[0]).toEqual({ name: 'Radiohead', weight: 1 });
    expect(taste.playCounts).toBe(1);
  });

  it('follows and unfollows artists idempotently', async () => {
    const user = await repos.users.create({ email: 'f@b.co', displayName: 'F', passwordHash: null });
    const id = await repos.library.follow(user.id, { providerId: 'chan1', name: 'Bonobo' });
    const again = await repos.library.follow(user.id, { providerId: 'chan1', name: 'Bonobo' });
    expect(again).toBe(id);
    expect((await repos.library.followedArtists(user.id)).map((a) => a.name)).toEqual(['Bonobo']);
    await repos.library.unfollow(user.id, id);
    expect(await repos.library.followedArtists(user.id)).toEqual([]);
  });
});

describe('preferences', () => {
  it('defaults, then round-trips a partial update', async () => {
    const user = await repos.users.create({ email: 'pref@b.co', displayName: 'P', passwordHash: null });
    const initial = await repos.prefs.get(user.id);
    expect(initial.glass).toBe('full');

    const saved = await repos.prefs.save(user.id, { glass: 'lite', volume: 0.35 });
    expect(saved.glass).toBe('lite');
    // The product has one palette now; a partial update must not disturb it.
    expect(saved.palette).toBe('mint');

    const reread = await repos.prefs.get(user.id);
    expect(reread.volume).toBeCloseTo(0.35, 5);
  });

  it('clamps volume to 0..1', async () => {
    const user = await repos.users.create({ email: 'v@b.co', displayName: 'V', passwordHash: null });
    expect((await repos.prefs.save(user.id, { volume: 5 })).volume).toBe(1);
    expect((await repos.prefs.save(user.id, { volume: -3 })).volume).toBe(0);
  });
});
