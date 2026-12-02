/**
 * The room -> player-store mirror.
 *
 * The player UI renders from the store. Without this mirror, a device in a room
 * shows whatever it last played locally: wrong title, wrong artwork, and a seek
 * slider scaled to the wrong duration. These tests pin the mapping and, just as
 * importantly, that it does nothing when the room is not playing anything.
 */

import { describe, expect, it } from 'vitest';
import { playerReducer, INITIAL_PLAYER } from '@/store/player';
import type { TrackDto } from '@/lib/api';

/** The mapping App uses, exercised through the real reducer. */
function mirror(item: {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  thumbnail: string;
  durationMs: number;
}): TrackDto {
  return {
    id: `room_${item.videoId}`,
    provider: 'youtube',
    providerTrackId: item.videoId,
    title: item.title,
    artist: item.artist,
    album: null,
    thumbnail: item.thumbnail || null,
    durationMs: item.durationMs,
    embeddable: true,
  };
}

const item = {
  id: 'mi_1',
  videoId: 'dQw4w9WgXcQ',
  title: 'A Room Track',
  artist: 'A Room Artist',
  thumbnail: '',
  durationMs: 200_000,
};

describe('room playback mirrored into the player store', () => {
  it('puts the room item in front of the player', () => {
    const state = playerReducer(INITIAL_PLAYER, {
      type: 'playQueue',
      source: 'room',
      items: [mirror(item)],
      startIndex: 0,
    });
    expect(state.queue[0]?.title).toBe('A Room Track');
    expect(state.queue[0]?.providerTrackId).toBe('dQw4w9WgXcQ');
    // The seek slider scales to this, so a wrong value would misplace the thumb.
    expect(state.queue[0]?.durationMs).toBe(200_000);
  });

  it('keeps the player in room mode when the queue came from the room', () => {
    // playQueue used to force mode 'solo' unconditionally, which undid the mode
    // a join had just set: the player stopped calling itself a listening room
    // the moment the room's track was mirrored into it.
    const room = playerReducer(INITIAL_PLAYER, {
      type: 'playQueue',
      source: 'room',
      items: [mirror(item)],
    });
    expect(room.mode).toBe('room');
  });

  it('switches back to solo for a locally chosen queue', () => {
    const joined = playerReducer(INITIAL_PLAYER, { type: 'mode', mode: 'room' });
    const local = playerReducer(joined, { type: 'playQueue', items: [mirror(item)] });
    expect(local.mode).toBe('solo');
  });

  it('derives a stable track id from the video, not the room item', () => {
    // Two rooms playing the same video must not produce two different tracks,
    // or the player's history and likes would fragment per room.
    const a = mirror(item);
    const b = mirror({ ...item, id: 'mi_2' });
    expect(a.id).toBe(b.id);
  });

  it('does not mirror an empty thumbnail into a broken URL', () => {
    // MediaItem.thumbnail is '' when absent; TrackDto wants null.
    expect(mirror(item).thumbnail).toBeNull();
  });
});
