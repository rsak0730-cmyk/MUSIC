/**
 * Application shell integration tests.
 *
 * These render the real App with a fake fetch + fake WebSocket, so they cover
 * the routing, auth-aware states, library wiring and player store behaviour
 * that the sections depend on. They do not hit YouTube or a real database —
 * those are covered by tests/server/* against real Postgres.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { App } from '@/App';
import { playerReducer, INITIAL_PLAYER, nextIndex, prevIndex, currentTrack, shuffled } from '@/store/player';
import type { TrackDto } from '@/lib/api';

/* ---------------------------------------------------------------- fixtures */

const track = (id: string, overrides: Partial<TrackDto> = {}): TrackDto => ({
  id: `trk_${id}`,
  provider: 'youtube',
  providerTrackId: id,
  title: `Song ${id}`,
  artist: `Artist ${id}`,
  album: null,
  thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  durationMs: 180000,
  embeddable: true,
  ...overrides,
});

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    FakeSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
      this.receive({ type: 'WELCOME', clientId: 'u_test', serverTime: Date.now(), protocol: 3 });
    }, 0);
  }

  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const health = { ok: true, db: 'pglite', rooms: 0, peers: 0, searchConfigured: false, uptimeMs: 1000 };
const providerReport = {
  providers: {
    youtube: {
      playback: 'iframe',
      backgroundAudio: false,
      offline: false,
      adFree: false,
      seek: true,
      rate: false,
      volume: true,
      lyrics: false,
    },
  },
  lyrics: { available: false, reason: 'No licensed lyrics source is configured.' },
};

let likedTracks: TrackDto[] = [];
let playlists: { id: string; title: string; description: string; isPublic: boolean; coverUrl: null; createdAt: number; updatedAt: number; trackCount: number }[] = [];
let meResponse: unknown = { user: null };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function installFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/health')) return json(health);
      if (url.includes('/api/config')) return json({ protocol: 3, searchConfigured: false, lyricsAvailable: false });
      if (url.includes('/api/providers')) return json(providerReport);
      if (url.includes('/api/me/preferences')) return json({ preferences: { palette: 'aurora', glass: 'full', reducedMotion: false, volume: 0.8, autoplay: true, dataSaver: false } });
      if (url.includes('/api/auth/logout')) return json({ ok: true });
      if (url.includes('/api/me') && method === 'PATCH') return json({ user: { id: 'u1', displayName: 'Aarav', email: 'a@b.co', avatarHue: 200, isGuest: false } });
      if (url.includes('/api/me')) return json(meResponse);

      if (url.includes('/api/library/likes')) {
        if (method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { providerTrackId: string };
          const created = track(body.providerTrackId);
          likedTracks = [created, ...likedTracks];
          return json({ liked: true, track: created });
        }
        if (method === 'DELETE') {
          const id = url.split('/').pop()!;
          likedTracks = likedTracks.filter((t) => t.id !== id);
          return json({ liked: false });
        }
        return json({ items: likedTracks.map((t) => ({ ...t, likedAt: Date.now() })) });
      }
      if (url.includes('/api/library/history')) return json({ recent: [], history: [] });
      if (url.includes('/api/library/artists')) return json({ artists: [] });
      if (url.includes('/api/playlists')) {
        if (method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { title: string };
          const pl = { id: 'pl_new', title: body.title, description: '', isPublic: false, coverUrl: null, createdAt: Date.now(), updatedAt: Date.now(), trackCount: 0 };
          playlists = [pl, ...playlists];
          return json({ playlist: pl }, 201);
        }
        return json({ playlists });
      }
      if (url.includes('/api/playlists/')) return json({ playlist: playlists[0], items: [] });
      if (url.includes('/api/recommendations')) return json({ coldStart: true, seeds: [], items: [] });
      if (url.includes('/api/search/suggestions')) return json({ suggestions: [] });
      if (url.includes('/api/search')) return json({ items: [], nextCursor: null, source: 'none', error: 'search_not_configured', hint: 'Set YOUTUBE_API_KEY on the server.' });
      if (url.includes('/api/resolve')) return json({ track: track('resolved') });
      return json({});
    }),
  );
}

beforeEach(() => {
  FakeSocket.instances = [];
  likedTracks = [];
  playlists = [];
  meResponse = { user: null };
  vi.stubGlobal('WebSocket', FakeSocket as unknown as typeof WebSocket);
  installFetch();
  window.history.replaceState({}, '', '/');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('reduced-motion') ? false : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------- tests */

describe('shell', () => {
  it('renders the brand, main navigation and the Home section', async () => {
    render(<App />);
    expect(await screen.findByText('SyncBeat')).toBeDefined();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const label of ['Home', 'Explore', 'Library', 'Rooms', 'Features', 'Settings']) {
      expect(within(nav).getByText(label)).toBeDefined();
    }
    expect(await screen.findByRole('heading', { level: 1 })).toBeDefined();
  });

  it('marks the active section with aria-current', async () => {
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => {
      expect(within(nav).getByRole('button', { name: /Home/ }).getAttribute('aria-current')).toBe('page');
    });
  });

  it('navigates to Explore and shows the real search input', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Explore/ }));
    expect(await screen.findByRole('search')).toBeDefined();
    expect(window.location.pathname).toBe('/explore');
  });

  it('shows the sign-in gate in Library when signed out', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Library/ }));
    expect(await screen.findByText(/Sign in to save your library/i)).toBeDefined();
  });

  it('opening Settings shows the glass material control and an honest capability list', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Settings/ }));

    expect(await screen.findByText('Glass material')).toBeDefined();
    // Capabilities arrive from /api/providers and must state the real limits.
    await waitFor(() => {
      expect(screen.getByText(/Audio with the screen off/i)).toBeDefined();
    });
    expect(screen.getByText(/Offline downloads/i)).toBeDefined();
    expect(screen.getByText(/Audio-only extraction/i)).toBeDefined();
  });

  it('counts every original feature on the Web Features page', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Features/ }));

    expect(await screen.findByText(/Everything the original site could do/i)).toBeDefined();
    // 24 inventoried features, each with its legacy behaviour documented.
    const items = document.querySelectorAll('.feature');
    expect(items.length).toBe(24);
    expect(screen.getByText(/createRoom\(\) generated a 6-character code/i)).toBeDefined();
    expect(screen.getByText(/extractYouTubeId\(\) parsed watch/i)).toBeDefined();
  });

  it('filters the feature inventory by group', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Features/ }));
    await screen.findByText(/Everything the original site could do/i);

    const tabs = screen.getByRole('tablist', { name: 'Feature groups' });
    await user.click(within(tabs).getByRole('tab', { name: 'Library' }));
    await waitFor(() => {
      expect(document.querySelectorAll('.feature').length).toBe(4);
    });
  });

  it('prompts for sign-in when liking while signed out', async () => {
    render(<App />);
    const user = userEvent.setup();
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Library/ }));
    await user.click(await screen.findByRole('button', { name: /Sign in or create an account/i }));
    expect(await screen.findByRole('dialog', { name: /Welcome back/i })).toBeDefined();
  });
});

describe('authenticated library', () => {
  beforeEach(() => {
    meResponse = {
      user: { id: 'u1', email: 'a@b.co', displayName: 'Aarav', avatarHue: 200, isGuest: false },
      preferences: { palette: 'aurora', glass: 'full', reducedMotion: false, volume: 0.8, autoplay: true, dataSaver: false },
    };
  });

  it('lists liked songs from the server', async () => {
    likedTracks = [track('aaa'), track('bbb')];
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Library/ }));

    expect(await screen.findByText('Song aaa')).toBeDefined();
    expect(screen.getByText('Song bbb')).toBeDefined();
    expect(screen.getByText(/2 songs/i)).toBeDefined();
  });

  it('creates a playlist through the API', async () => {
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: /Library/ }));
    await user.click(await screen.findByRole('tab', { name: /Playlists/ }));
    await user.click(await screen.findByRole('button', { name: /New playlist/i }));

    const input = await screen.findByLabelText('Playlist name');
    await user.type(input, 'Commute');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Commute')).toBeDefined();
  });

  it('shows the account name in the sidebar instead of a Sign in button', async () => {
    render(<App />);
    expect(await screen.findByRole('button', { name: /Account: Aarav/i })).toBeDefined();
  });
});

/* ------------------------------------------------------------- player store */

describe('player store', () => {
  const a = track('a');
  const b = track('b');
  const c = track('c');

  it('starts idle with no track', () => {
    expect(INITIAL_PLAYER.status).toBe('idle');
    expect(currentTrack(INITIAL_PLAYER)).toBeNull();
  });

  it('plays a queue from a chosen index', () => {
    const state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b, c], startIndex: 1 });
    expect(currentTrack(state)?.providerTrackId).toBe('b');
    expect(state.status).toBe('loading');
    expect(state.queue).toHaveLength(3);
  });

  it('advances and stops at the end without repeat', () => {
    let state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b], startIndex: 0 });
    state = playerReducer(state, { type: 'next' });
    expect(currentTrack(state)?.providerTrackId).toBe('b');
    const ended = playerReducer(state, { type: 'next' });
    expect(ended.status).toBe('ended');
    expect(currentTrack(ended)?.providerTrackId).toBe('b');
  });

  it('wraps with repeat all and repeats one', () => {
    let state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b], startIndex: 1 });
    state = playerReducer(state, { type: 'repeat', mode: 'all' });
    expect(currentTrack(playerReducer(state, { type: 'next' }))?.providerTrackId).toBe('a');

    let one = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b], startIndex: 0 });
    one = playerReducer(one, { type: 'repeat', mode: 'one' });
    expect(nextIndex(one)).toBe(0);
  });

  it('restarts the track on prev when past 3 seconds', () => {
    const state = playerReducer(
      playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b], startIndex: 1 }),
      { type: 'progress', positionMs: 9000 },
    );
    expect(prevIndex(state)).toBe(1);
    const early = playerReducer(state, { type: 'progress', positionMs: 500 });
    expect(prevIndex(early)).toBe(0);
  });

  it('shuffle never picks the current index twice in a row', () => {
    let state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b, c], startIndex: 0 });
    state = playerReducer(state, { type: 'shuffle', enabled: true });
    for (let i = 0; i < 40; i++) {
      const next = nextIndex(state, () => 0.01 * i);
      expect(next).not.toBe(state.index);
    }
  });

  it('shuffled() is a permutation', () => {
    const input = [1, 2, 3, 4, 5];
    const output = shuffled(input, () => 0.42);
    expect([...output].sort()).toEqual([...input].sort());
    expect(output).toHaveLength(5);
  });

  it('removing the current track selects the neighbour and keeps volume', () => {
    let state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a, b, c], startIndex: 1 });
    state = playerReducer(state, { type: 'volume', volume: 0.3 });
    state = playerReducer(state, { type: 'remove', queueId: state.queue[1]!.queueId });
    expect(state.queue).toHaveLength(2);
    expect(currentTrack(state)?.providerTrackId).toBe('c');
    expect(state.volume).toBeCloseTo(0.3, 5);
  });

  it('clearing the queue stops playback but keeps the volume', () => {
    let state = playerReducer(INITIAL_PLAYER, { type: 'playQueue', items: [a], startIndex: 0 });
    state = playerReducer(state, { type: 'volume', volume: 0.55 });
    state = playerReducer(state, { type: 'clear' });
    expect(state.queue).toHaveLength(0);
    expect(state.status).toBe('idle');
    expect(state.volume).toBeCloseTo(0.55, 5);
  });

  it('clamps progress and volume', () => {
    const state = playerReducer(INITIAL_PLAYER, { type: 'progress', positionMs: -50 });
    expect(state.positionMs).toBe(0);
    const loud = playerReducer(INITIAL_PLAYER, { type: 'volume', volume: 4 });
    expect(loud.volume).toBe(1);
  });

  it('records an error with a provider reason', () => {
    const state = playerReducer(INITIAL_PLAYER, {
      type: 'error',
      message: 'This video is unavailable.',
      unavailable: 'private',
    });
    expect(state.status).toBe('error');
    expect(state.unavailableReason).toBe('private');
  });
});

describe('deep links', () => {
  it('reads a room code from the path', async () => {
    const { parseRoomFromLocation } = await import('@/lib/deeplink');
    expect(parseRoomFromLocation({ pathname: '/room/ABC123', search: '' })).toBe('ABC123');
    expect(parseRoomFromLocation({ pathname: '/', search: '?room=xyz789' })).toBe('XYZ789');
    expect(parseRoomFromLocation({ pathname: '/', search: '?room=!!' })).toBeNull();
  });
});
