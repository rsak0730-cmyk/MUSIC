/**
 * The READY barrier, from the client side.
 *
 * The server schedules a start once every device has answered. If a device
 * answers before its player has the media, the room schedules a start that
 * device cannot meet. These tests pin the rule that the acknowledgement follows
 * genuine load, not message arrival.
 */

import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ClientMessage } from '@shared/protocol';
import { useScheduledPlayback } from '@/hooks/useScheduledPlayback';
import type { PrepareState } from '@/hooks/useRoom';

const item = {
  id: 'item-1',
  videoId: 'dQw4w9WgXcQ',
  title: 'A Track',
  artist: 'An Artist',
  thumbnail: 'https://img.example/x.jpg',
  durationMs: 200_000,
  provider: 'youtube' as const,
  addedById: 'host-1',
  addedByName: 'Host',
};

const prepare: PrepareState = {
  prepareId: 'prep-1',
  item,
  positionMs: 0,
  expect: 2,
  deadlineServerTime: 10_000,
};

const caps = { seek: true, rate: true, bufferState: true, duration: true, live: false, pausable: true };

function setup(overrides: Partial<Parameters<typeof useScheduledPlayback>[0]> = {}) {
  const sent: ClientMessage[] = [];
  const preload = vi.fn();
  const options = {
    prepare,
    loaded: false,
    buffering: false,
    loadedVideoId: null as string | null,
    capabilities: caps,
    send: (m: ClientMessage) => {
      sent.push(m);
      return true;
    },
    preload,
    ...overrides,
  };
  // The hook reads from a mutable object so rerender can change the inputs; a
  // closure over the original `options` would silently ignore the overrides.
  let current = options;
  const view = renderHook(() => useScheduledPlayback(current));
  const rerender = (o: Partial<typeof options>) => {
    current = { ...current, ...o };
    view.rerender();
  };
  return { sent, preload, view, rerender };
}

describe('scheduled playback barrier', () => {
  it('preloads the prepared item without autoplay', () => {
    const { preload } = setup();
    expect(preload).toHaveBeenCalledWith(item.videoId, 0);
  });

  it('does not answer READY before the media is loaded', () => {
    const { sent } = setup({ loaded: false });
    expect(sent.filter((m) => m.type === 'READY')).toHaveLength(0);
  });

  it('answers READY once the media is loaded, with its capabilities', () => {
    const { sent } = setup({ loaded: true, loadedVideoId: item.videoId });
    const ready = sent.find((m) => m.type === 'READY');
    expect(ready).toEqual({ type: 'READY', prepareId: 'prep-1', capabilities: caps });
  });

  it('does not answer READY for a different item than the one prepared', () => {
    // The player loaded something else; acknowledging would claim readiness for
    // media that is not on screen.
    const { sent } = setup({ loaded: true, loadedVideoId: 'other-video' });
    expect(sent.filter((m) => m.type === 'READY')).toHaveLength(0);
  });

  it('answers exactly once per prepare, however often it re-renders', () => {
    const { sent, rerender } = setup({ loaded: true, loadedVideoId: item.videoId });
    rerender({ loaded: true, loadedVideoId: item.videoId });
    rerender({ loaded: true, loadedVideoId: item.videoId });
    expect(sent.filter((m) => m.type === 'READY')).toHaveLength(1);
  });

  it('reports buffering transitions to the server', () => {
    const { sent, rerender } = setup({ loaded: true, loadedVideoId: item.videoId });
    rerender({ buffering: true });
    rerender({ buffering: false });
    const buffering = sent.filter((m) => m.type === 'BUFFERING');
    expect(buffering).toHaveLength(2);
    expect(buffering[0]).toMatchObject({ buffering: true });
    expect(buffering[1]).toMatchObject({ buffering: false });
  });

  it('does not report buffering when nothing is playing', () => {
    // Filtering on item id, not on "did it change": the transition into
    // buffering must be suppressed precisely because there is no media. Without
    // this, an idle device would put the whole room into "stalled".
    const { sent, rerender } = setup({ prepare: null, loaded: false });
    rerender({ buffering: true });
    expect(sent.filter((m) => m.type === 'BUFFERING')).toHaveLength(0);
  });
});
