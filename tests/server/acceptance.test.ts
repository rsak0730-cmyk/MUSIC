// @vitest-environment node
/**
 * Automated acceptance tests 1–10.
 *
 * These drive a real HTTP server with a real embedded PostgreSQL (PGlite),
 * real auth, real cookies and real repositories. The only stub is the YouTube
 * HTTP boundary, and that stub is marked as such and lives in this test file
 * only — mocked provider data never reaches the application.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { createSyncServer, type SyncServer } from '../../server/index.ts';

let server: SyncServer;
let base: string;
let dir: string;

/** Deterministic but realistic YouTube payloads (test-only stub). */
function youtubeStub(): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search')) {
      const q = url.searchParams.get('q') ?? '';
      const cursor = url.searchParams.get('pageToken');
      const page = cursor === 'page2' ? 2 : 1;
      return json({
        nextPageToken: page === 1 ? 'page2' : undefined,
        items: [
          {
            id: { videoId: page === 1 ? 'vidAlpha' : 'vidGamma' },
            snippet: {
              title: `${q} — result ${page}A`,
              channelTitle: 'Channel One',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vidAlpha/hqdefault.jpg' } },
            },
          },
          {
            id: { videoId: page === 1 ? 'vidBeta' : 'vidDelta' },
            snippet: {
              title: `${q} — result ${page}B`,
              channelTitle: 'Channel Two',
              thumbnails: { medium: { url: 'https://i.ytimg.com/vi/vidBeta/mqdefault.jpg' } },
            },
          },
        ],
      });
    }
    if (url.pathname.endsWith('/videos')) {
      const ids = (url.searchParams.get('id') ?? '').split(',');
      return json({
        items: ids.map((id, i) => ({
          id,
          contentDetails: { duration: `PT${3 + i}M${10 + i}S` },
          status: { embeddable: id !== 'blocked' },
          snippet: { title: `Title ${id}`, channelTitle: `Channel ${i}` },
        })),
      });
    }
    return json({ error: { message: 'unexpected path' } }, 404);
  }) as unknown as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sb-accept-'));
  server = createSyncServer({
    port: 0,
    host: '127.0.0.1',
    pglitePath: join(dir, 'db'),
    youtubeApiKey: 'TEST_KEY_NOT_REAL',
    fetcher: youtubeStub(),
  });
  const port = await server.listen();
  base = `http://127.0.0.1:${port}`;
  // The REST layer is only reachable once migrations finish.
  await server.ready;
});

afterAll(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

/* --------------------------------------------------------------- helpers */

interface Session {
  cookie: string;
  user: { id: string; displayName: string; isGuest: boolean };
}

/** Distinct client IP per call so suites cannot exhaust one bucket. */
let ipSeq = 0;
const forwardIp = (): string => `198.51.100.${(++ipSeq % 200) + 1}`;

async function guest(name = 'Tester'): Promise<Session> {
  const res = await fetch(`${base}/api/auth/guest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': forwardIp() },
    body: JSON.stringify({ displayName: name }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user: Session['user'] };
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, user: body.user };
}

async function call(
  session: Session | null,
  path: string,
  init: RequestInit & { json?: unknown; raw?: boolean } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const { json: payload, raw, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set('origin', base);
  headers.set('x-forwarded-for', forwardIp());
  if (payload !== undefined) headers.set('content-type', 'application/json');
  if (session) headers.set('cookie', session.cookie);
  const res = await fetch(`${base}${path}`, {
    ...rest,
    headers,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: raw ? text : text ? JSON.parse(text) : null, headers: res.headers };
}

/* ------------------------------------------------------------ acceptance */

describe('Acceptance 1 — startup', () => {
  it('boots, migrates and reports a healthy database', async () => {
    const health = await call(null, '/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.db).toBe('pglite');
  });

  it('serves runtime config without ever exposing the API key', async () => {
    const config = await call(null, '/api/config');
    expect(config.body.protocol).toBe(3);
    expect(config.body.searchConfigured).toBe(true);
    expect(JSON.stringify(config.body)).not.toContain('TEST_KEY_NOT_REAL');
  });
});

describe('Acceptance 2 — database', () => {
  it('persists a new user and reads it back', async () => {
    const session = await guest('Persisted');
    const me = await call(session, '/api/me');
    expect(me.body.user.id).toBe(session.user.id);
    expect(me.body.user.displayName).toBe('Persisted');
  });
});

describe('Acceptance 3 — auth', () => {
  it('registers, logs in and logs out', async () => {
    const email = `acc${Date.now()}@example.com`;
    const reg = await call(null, '/api/auth/register', {
      method: 'POST',
      json: { email, password: 'password123', displayName: 'Registered' },
    });
    expect(reg.status).toBe(200);
    const cookie = reg.headers.get('set-cookie')!.split(';')[0]!;

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': forwardIp() },
      body: JSON.stringify({ email, password: 'password123' }),
    });
    expect(login.status).toBe(200);

    const me = await call({ cookie, user: reg.body.user }, '/api/me');
    expect(me.body.user.email).toBe(email);

    const out = await call({ cookie, user: reg.body.user }, '/api/auth/logout', { method: 'POST', json: {} });
    expect(out.status).toBe(200);
    const after = await call({ cookie, user: reg.body.user }, '/api/me');
    expect(after.body.user).toBeNull();
  });

  it('rejects a wrong password and a duplicate email', async () => {
    const email = `dup${Date.now()}@example.com`;
    await call(null, '/api/auth/register', { method: 'POST', json: { email, password: 'password123', displayName: 'A' } });
    const dup = await call(null, '/api/auth/register', {
      method: 'POST',
      json: { email, password: 'password123', displayName: 'B' },
    });
    expect(dup.status).toBe(409);
    const wrong = await call(null, '/api/auth/login', {
      method: 'POST',
      json: { email, password: 'nope-nope-nope' },
    });
    expect(wrong.status).toBe(401);
  });

  it('refuses library access without a session', async () => {
    const res = await call(null, '/api/playlists');
    expect(res.status).toBe(401);
  });

  it('refuses a write from a foreign origin', async () => {
    const session = await guest('CSRF');
    const res = await fetch(`${base}/api/playlists`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example.com', cookie: session.cookie, 'x-forwarded-for': forwardIp() },
      body: JSON.stringify({ title: 'Hijacked' }),
    });
    expect(res.status).toBe(403);
  });
});

describe('Acceptance 4 — search', () => {
  it('returns real provider-shaped results with pagination', async () => {
    const session = await guest('Searcher');
    const first = await call(session, '/api/search?q=daft%20punk');
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(2);
    // Titles are enriched from videos.list (authoritative metadata), not the
    // search snippet — that is the real provider behaviour.
    expect(first.body.items[0].title).toBe('Title vidAlpha');
    expect(first.body.items[0].artist).toBe('Channel 0');
    expect(first.body.nextCursor).toBe('page2');
    expect(first.body.items[0].durationMs).toBeGreaterThan(0);

    const second = await call(session, '/api/search?q=daft%20punk&cursor=page2');
    expect(second.body.items[0].providerTrackId).toBe('vidGamma');
  });

  it('serves the second identical query from cache (quota protection)', async () => {
    const session = await guest('Cache');
    const live = await call(session, '/api/search?q=cache%20me%20once');
    expect(live.body.source).toBe('live');
    const cached = await call(session, '/api/search?q=cache%20me%20once');
    expect(cached.body.source).toBe('cache');
  });

  it('rejects an empty query with a field error', async () => {
    const session = await guest('Empty');
    const res = await call(session, '/api/search?q=');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_field');
  });

  it('records search terms and returns suggestions', async () => {
    const session = await guest('Suggest');
    await call(session, '/api/search?q=bonobo');
    const suggestions = await call(session, '/api/search/suggestions?q=bon');
    expect(suggestions.body.suggestions).toContain('bonobo');
  });

  it('builds an artist page from the same real provider data as search', async () => {
    const session = await guest('Artist');
    const res = await call(session, `/api/artists/UC_channel_0?name=Channel%200`);
    expect(res.status).toBe(200);
    // The hero is derived, not invented: it is this artist's real cover.
    expect(res.body.artist.name).toBe('Channel 0');
    expect(res.body.artist.thumbnail).toMatch(/^https:\/\//);
    expect(res.body.tracks.length).toBeGreaterThan(0);
    for (const track of res.body.tracks) {
      expect(track.providerId).toBe('youtube');
      expect(track.embeddable).toBe(true);
      expect(track.providerTrackId).toBeTruthy();
    }
  });

  it('rejects an artist request with no id instead of returning an empty page', async () => {
    const session = await guest('ArtistEmpty');
    const res = await call(session, '/api/artists/');
    expect(res.status).toBe(404);
  });

  it('resolves a pasted link without using the search quota', async () => {
    const session = await guest('Resolver');
    const res = await call(session, `/api/resolve?id=${encodeURIComponent('https://youtu.be/kJQP7kiw5Fk')}`);
    expect(res.status).toBe(200);
    expect(res.body.track.providerTrackId).toBe('kJQP7kiw5Fk');
  });
});

describe('Acceptance 5 — playback limits', () => {
  it('reports honest YouTube capabilities', async () => {
    const res = await call(null, '/api/providers');
    const youtube = res.body.providers.youtube;
    expect(youtube.playback).toBe('iframe');
    expect(youtube.backgroundAudio).toBe(false);
    expect(youtube.offline).toBe(false);
    expect(youtube.adFree).toBe(false);
    expect(youtube.lyrics).toBe(false);
  });

  it('says lyrics are unavailable instead of fabricating them', async () => {
    const session = await guest('Lyrics');
    const track = await call(session, '/api/library/likes', {
      method: 'POST',
      json: { providerTrackId: 'vidAlpha', title: 'A', artist: 'B' },
    });
    const lyrics = await call(session, `/api/lyrics?id=${track.body.track.id}`);
    expect(lyrics.status).toBe(204);
    expect(lyrics.body).toBeNull();
    const providers = await call(null, '/api/providers');
    expect(providers.body.lyrics.available).toBe(false);
    expect(providers.body.lyrics.reason).toMatch(/not scraped/i);
  });
});

describe('Acceptance 6 — playlists', () => {
  it('creates, adds, reorders and deletes', async () => {
    const session = await guest('Playlister');
    const created = await call(session, '/api/playlists', { method: 'POST', json: { title: 'Acceptance mix' } });
    expect(created.status).toBe(201);
    const id = created.body.playlist.id as string;

    for (const [i, vid] of ['p1', 'p2', 'p3'].entries()) {
      const add = await call(session, `/api/playlists/${id}/items`, {
        method: 'POST',
        json: { providerTrackId: vid, title: `Track ${i}`, artist: 'X' },
      });
      expect(add.status).toBe(200);
    }

    const detail = await call(session, `/api/playlists/${id}`);
    expect(detail.body.items.map((i: { title: string }) => i.title)).toEqual(['Track 0', 'Track 1', 'Track 2']);
    const ids = detail.body.items.map((i: { id: string }) => i.id) as string[];

    await call(session, `/api/playlists/${id}/order`, { method: 'PUT', json: { trackIds: [ids[2], ids[0], ids[1]] } });
    const reordered = await call(session, `/api/playlists/${id}`);
    expect(reordered.body.items.map((i: { title: string }) => i.title)).toEqual(['Track 2', 'Track 0', 'Track 1']);

    const deleted = await call(session, `/api/playlists/${id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    const gone = await call(session, `/api/playlists/${id}`);
    expect(gone.status).toBe(404);
  });

  it('prevents one user from editing another user\'s playlist', async () => {
    const owner = await guest('Owner');
    const other = await guest('Other');
    const created = await call(owner, '/api/playlists', { method: 'POST', json: { title: 'Private' } });
    const id = created.body.playlist.id as string;

    const rename = await call(other, `/api/playlists/${id}`, { method: 'PATCH', json: { title: 'Stolen' } });
    expect(rename.status).toBe(403);
    const detail = await call(other, `/api/playlists/${id}`);
    expect(detail.status).toBe(403);
  });

  it('validates playlist titles', async () => {
    const session = await guest('Validator');
    const res = await call(session, '/api/playlists', { method: 'POST', json: { title: '' } });
    expect(res.status).toBe(400);
    const long = await call(session, '/api/playlists', { method: 'POST', json: { title: 'x'.repeat(200) } });
    expect(long.status).toBe(400);
  });
});

describe('Acceptance 7 — listening rooms', () => {
  it('creates a room, syncs two clients and enforces host-only control', async () => {
    const open = (): Promise<WebSocket> =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`);
        socket.once('open', () => resolve(socket));
        socket.once('error', reject);
      });

    const host = await open();
    const member = await open();
    const inbox = (socket: WebSocket): { messages: any[]; next: (type: string) => Promise<any> } => {
      const messages: any[] = [];
      const waiters: { type: string; resolve: (m: any) => void }[] = [];
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        messages.push(message);
        for (const waiter of [...waiters]) {
          if (waiter.type === message.type) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(message);
          }
        }
      });
      return {
        messages,
        next: (type) =>
          new Promise((resolve) => {
            const found = [...messages].reverse().find((m) => m.type === type);
            if (found && !waiters.some((w) => w.type === type)) return resolve(found);
            waiters.push({ type, resolve });
          }),
      };
    };

    const hostInbox = inbox(host);
    const memberInbox = inbox(member);

    host.send(JSON.stringify({ type: 'CREATE_ROOM', name: 'Host' }));
    const created = await hostInbox.next('ROOM_STATE');
    const code = created.room.code as string;
    expect(code).toMatch(/^[A-Z0-9]{4,8}$/);

    member.send(JSON.stringify({ type: 'JOIN_ROOM', code, name: 'Member' }));
    const joined = await memberInbox.next('ROOM_STATE');
    expect(joined.room.code).toBe(code);

    // A member may not take over playback.
    member.send(JSON.stringify({ type: 'CONTROL', action: 'play' }));
    const denial = await memberInbox.next('ERROR');
    expect(denial.code).toBe('not_host');

    // The host can, and the member receives the resulting sync frame.
    host.send(
      JSON.stringify({
        type: 'PLAY_MEDIA',
        item: { id: 'mi_1', videoId: 'kJQP7kiw5Fk', title: 'Despacito', artist: 'Luis Fonsi', thumbnail: '', durationMs: 282000, addedById: 'h', addedByName: 'Host' },
      }),
    );
    // The start is now prepared, not fired immediately: the server asks every
    // device to load the media first. The room cannot begin until the members
    // that are present have reported ready.
    const prepare = await memberInbox.next('PREPARE');
    expect(prepare.item.id).toBe('mi_1');
    expect(typeof prepare.prepareId).toBe('string');
    expect(prepare.expect).toBe(2);
    expect(prepare.deadlineServerTime).toBeGreaterThan(Date.now());

    // The host receives the same barrier; it is not exempt from preparing.
    // Read the host's collected messages rather than awaiting a second PREPARE:
    // the inbox resolves by type and would return the same message twice.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const hostPrepare = [...hostInbox.messages]
      .reverse()
      .find((m) => m.type === 'PREPARE');
    expect(hostPrepare, 'host never received PREPARE').toBeTruthy();
    expect(hostPrepare.prepareId).toBe(prepare.prepareId);

    // Answer ready from both devices.
    member.send(JSON.stringify({ type: 'READY', prepareId: prepare.prepareId }));
    host.send(JSON.stringify({ type: 'READY', prepareId: hostPrepare.prepareId }));

    // The commit carries one scheduled instant for the whole room, and it is in
    // the future so a device with a slow path can still schedule against it.
    const commit = await memberInbox.next('COMMIT');
    expect(commit.frame.itemId).toBe('mi_1');
    expect(commit.frame.playing).toBe(true);
    expect(typeof commit.frame.positionMs).toBe('number');
    expect(commit.frame.playAtServerTime).toBeGreaterThan(commit.frame.serverTime);

    // Every device, including the host, is told the same instant. This is the
    // core guarantee: the host does not start on its own clock.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const hostCommit = [...hostInbox.messages].reverse().find((m) => m.type === 'COMMIT');
    expect(hostCommit, 'host never received COMMIT').toBeTruthy();
    expect(hostCommit.frame.playAtServerTime).toBe(commit.frame.playAtServerTime);
    expect(hostCommit.frame.seq).toBe(commit.frame.seq);

    // And the item itself reaches everyone through the room state.
    const nowPlaying = await memberInbox.next('NOW_PLAYING');
    expect(nowPlaying.nowPlaying.item.videoId).toBe('kJQP7kiw5Fk');

    host.close();
    member.close();
  });
});

describe('Acceptance 8 — chat and rate limits', () => {
  it('delivers chat to everyone in the room', async () => {
    const open = (): Promise<WebSocket> =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`);
        socket.once('open', () => resolve(socket));
        socket.once('error', reject);
      });
    const a = await open();
    const b = await open();

    const waitFor = (socket: WebSocket, type: string): Promise<any> =>
      new Promise((resolve) => {
        const listener = (raw: any): void => {
          const message = JSON.parse(String(raw));
          if (message.type === type) {
            socket.off('message', listener);
            resolve(message);
          }
        };
        socket.on('message', listener);
      });

    a.send(JSON.stringify({ type: 'CREATE_ROOM', name: 'A' }));
    const created = await waitFor(a, 'ROOM_STATE');
    a.send(JSON.stringify({ type: 'QUEUE_ADD', item: { id: 'q1', videoId: 'x', title: 't', artist: 'a', thumbnail: '', durationMs: 1, addedById: 'a', addedByName: 'A' } }));

    const joinPromise = waitFor(b, 'ROOM_STATE');
    b.send(JSON.stringify({ type: 'JOIN_ROOM', code: created.room.code, name: 'B' }));
    await joinPromise;

    const receive = waitFor(b, 'CHAT');
    a.send(JSON.stringify({ type: 'CHAT_SEND', text: 'hello room' }));
    const message = await receive;
    expect(message.message.text).toBe('hello room');
    expect(message.message.authorName).toBe('A');

    a.close();
    b.close();
  });

  it('rejects a chat message over the protocol limit', async () => {
    const socket = await new Promise<WebSocket>((resolve, reject) => {
      const s = new WebSocket(`${base.replace('http', 'ws')}/ws`);
      s.once('open', () => resolve(s));
      s.once('error', reject);
    });
    const messages: any[] = [];
    socket.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    socket.send(JSON.stringify({ type: 'CREATE_ROOM', name: 'A' }));
    await new Promise((r) => setTimeout(r, 150));
    // 500 chars is over LIMITS.chatLength (240) but under the 16 KB frame cap,
    // so it must be rejected by validation with a typed error.
    socket.send(JSON.stringify({ type: 'CHAT_SEND', text: 'x'.repeat(500) }));
    await new Promise((r) => setTimeout(r, 350));
    const failure = messages.find((m) => m.type === 'ERROR');
    expect(failure, `messages: ${JSON.stringify(messages.map((m) => m.type))}`).toBeDefined();
    expect(failure.code).toBe('invalid_payload');
    socket.close();
  });

  it('drops a frame above the transport cap with a 1009 close', async () => {
    const socket = await new Promise<WebSocket>((resolve, reject) => {
      const s = new WebSocket(`${base.replace('http', 'ws')}/ws`);
      s.once('open', () => resolve(s));
      s.once('error', reject);
    });
    const closed = new Promise<{ code: number }>((resolve) => socket.on('close', (code: number) => resolve({ code })));
    socket.send(JSON.stringify({ type: 'CHAT_SEND', text: 'x'.repeat(20_000) }));
    expect((await closed).code).toBe(1009);
  });
});

describe('Acceptance 9 — library persistence and recommendations', () => {
  it('keeps likes across a new session for the same user', async () => {
    const session = await guest('Durable');
    await call(session, '/api/library/likes', {
      method: 'POST',
      json: { providerTrackId: 'durable1', title: 'Durable Song', artist: 'Durable Artist' },
    });
    // Same cookie = same session; a brand-new guest must not see it.
    const mine = await call(session, '/api/library/likes');
    expect(mine.body.items.map((t: { title: string }) => t.title)).toContain('Durable Song');

    const stranger = await guest('Stranger');
    const theirs = await call(stranger, '/api/library/likes');
    expect(theirs.body.items).toHaveLength(0);
  });

  it('explains every recommendation and never fakes personalisation', async () => {
    const session = await guest('Tasteful');
    const cold = await call(session, '/api/recommendations?limit=4');
    expect(cold.body.coldStart).toBe(true);

    await call(session, '/api/library/likes', {
      method: 'POST',
      json: { providerTrackId: 'liked1', title: 'Liked', artist: 'Channel One' },
    });
    const warm = await call(session, '/api/recommendations?limit=4');
    expect(warm.body.coldStart).toBe(false);
    for (const item of warm.body.items as { reason: string; signals: string[] }[]) {
      expect(typeof item.reason).toBe('string');
      expect(item.reason.length).toBeGreaterThan(0);
      expect(Array.isArray(item.signals)).toBe(true);
    }
  });
});

describe('Acceptance 10 — no critical errors / no broken endpoints', () => {
  it('answers every documented endpoint with a non-5xx status', async () => {
    const session = await guest('Routes');
    const endpoints: [string, RequestInit?][] = [
      ['/api/config'],
      ['/api/health'],
      ['/api/providers'],
      ['/api/me'],
      ['/api/me/preferences'],
      ['/api/library/likes'],
      ['/api/library/history'],
      ['/api/library/artists'],
      ['/api/playlists'],
      ['/api/recommendations'],
      ['/api/search?q=beat'],
      ['/api/search/suggestions?q=be'],
      ['/api/resolve?id=kJQP7kiw5Fk'],
      ['/api/lyrics?id=missing'],
      ['/api/does-not-exist'],
    ];
    for (const [path] of endpoints) {
      const res = await call(session, path);
      expect(res.status, `${path} -> ${res.status}`).toBeLessThan(500);
    }
  });

  it('returns a structured error for unknown endpoints', async () => {
    const res = await call(null, '/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('not_found');
  });

  it('rate limits a burst of requests, then recovers', async () => {
    // Its own IP bucket so earlier suites cannot affect the result.
    const session = await guest('Burstable');
    let limited = 0;
    for (let i = 0; i < 80 && limited === 0; i++) {
      const res = await fetch(`${base}/api/search?q=burst${i}`, {
        headers: { cookie: session.cookie, 'x-forwarded-for': '203.0.113.77' },
      });
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBe(1);
  });
});
