/**
 * Artist pages.
 *
 * The page is built from a real provider query, so these tests focus on the two
 * things that can silently go wrong: the route must survive a reload (shareable
 * URL), and the view must never invent tracks when the provider is unavailable.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { parsePath, pathFor } from '@/lib/router';
import { ArtistView } from '@/views/ArtistView';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const noop = (): void => {};

describe('artist routing', () => {
  it('parses an artist path with the name as a query parameter', () => {
    const route = parsePath('/artist/Radiohead', '?name=Radiohead');
    expect(route.name).toBe('artist');
    expect(route.param).toBe('Radiohead');
    expect(route.label).toBe('Radiohead');
  });

  it('round-trips through pathFor, so the URL is shareable', () => {
    const path = pathFor({ name: 'artist', param: 'Boards of Canada', label: 'Boards of Canada' });
    expect(path).toBe('/artist/Boards%20of%20Canada?name=Boards%20of%20Canada');
    const back = parsePath('/artist/Boards%20of%20Canada', '?name=Boards%20of%20Canada');
    expect(back.param).toBe('Boards of Canada');
  });

  it('decodes names with characters that break naive URLs', () => {
    const route = parsePath('/artist/AC%2FDC', '?name=AC%2FDC');
    expect(route.param).toBe('AC/DC');
  });

  it('falls back to home for an artist path with no id', () => {
    expect(parsePath('/artist').name).toBe('home');
  });

  it('leaves the existing routes untouched', () => {
    expect(parsePath('/playlist/pl_1').name).toBe('playlist');
    expect(parsePath('/room/abc234').name).toBe('room');
    expect(parsePath('/library').name).toBe('library');
  });
});

describe('ArtistView', () => {
  const baseProps = {
    providerId: 'Radiohead',
    name: 'Radiohead',
    currentTrackId: null,
    isPlaying: false,
    onBack: noop,
    onPlay: noop,
    likedIds: new Set<string>(),
    onLike: noop,
  };

  it('shows an honest error state when the provider is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: 'provider_unavailable', message: 'search_not_configured' }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    render(<ArtistView {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText(/is unavailable/)).toBeDefined();
    });
    // The critical guarantee: no fabricated rows appear behind the error.
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('renders real tracks and credits the provider rather than inventing a catalogue', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            artist: { providerId: 'Radiohead', name: 'Radiohead', thumbnail: null },
            tracks: [
              {
                id: 'trk_1',
                provider: 'youtube',
                providerTrackId: 'abc123',
                title: 'Everything In Its Right Place',
                artist: 'Radiohead',
                album: null,
                thumbnail: null,
                durationMs: 251000,
                embeddable: true,
              },
            ],
            nextCursor: null,
            source: 'live',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    render(<ArtistView {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Radiohead');
    });
    expect(screen.getByText('Everything In Its Right Place')).toBeDefined();
    expect(screen.getByText(/Built from the YouTube channel/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
  });

  it('says so when nothing is embeddable instead of hiding the fact', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            artist: { providerId: 'Radiohead', name: 'Radiohead', thumbnail: null },
            tracks: [],
            nextCursor: null,
            source: 'live',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    render(<ArtistView {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByText('No playable tracks')).toBeDefined();
    });
    expect(screen.getByText(/provider limit, not a gap in SyncBeat/)).toBeDefined();
  });
});
