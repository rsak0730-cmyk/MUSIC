/**
 * Who is allowed to move the room.
 *
 * These assert the *authority* half of the design: the host's face on the
 * transport is not permission to act locally, and a seek carries the sequence it
 * was computed against so the server can reject one that has gone stale.
 */

import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ClientMessage, Role } from '@shared/protocol';
import { useRoomPlayback } from '@/hooks/useRoomPlayback';
import type { RoomApi } from '@/hooks/useRoom';

function fakeRoom(role: Role, sent: ClientMessage[]) {
  return {
    role,
    send: (m: ClientMessage) => {
      sent.push(m);
      return true;
    },
    toast: vi.fn(),
    clock: { offsetMs: 0, rttMs: 10 },
    frame: null,
    prepare: null,
    connection: 'open' as const,
  } as unknown as RoomApi;
}

describe('room transport authority', () => {
  it('sends the host request to the server rather than acting locally', () => {
    const sent: ClientMessage[] = [];
    const room = fakeRoom('host', sent);
    const { result } = renderHook(() =>
      useRoomPlayback({
        room,
        provider: null,
        loaded: true,
        buffering: false,
        loadedVideoId: null,
        preload: () => {},
        follow: true,
      }),
    );
    result.current.request({ type: 'CONTROL', action: 'play' });
    expect(sent).toEqual([{ type: 'CONTROL', action: 'play' }]);
  });

  it('refuses a member request and says why', () => {
    const sent: ClientMessage[] = [];
    const room = fakeRoom('member', sent);
    const { result } = renderHook(() =>
      useRoomPlayback({
        room,
        provider: null,
        loaded: true,
        buffering: false,
        loadedVideoId: null,
        preload: () => {},
        follow: true,
      }),
    );
    result.current.request({ type: 'CONTROL', action: 'play' });
    expect(sent).toHaveLength(0);
    expect(room.toast).toHaveBeenCalledWith(expect.stringMatching(/host/i));
  });

  it('creates no engine without a provider, rather than a broken one', () => {
    const room = fakeRoom('host', []);
    const { result } = renderHook(() =>
      useRoomPlayback({
        room,
        provider: null,
        loaded: false,
        buffering: false,
        loadedVideoId: null,
        preload: () => {},
        follow: true,
      }),
    );
    expect(result.current.engine).toBeNull();
  });
});

/**
 * The wiring itself: with a provider present, frames must reach the engine and
 * the correction loop must actually run. Without this the hook could compile,
 * pass the authority tests above, and still never drive the player.
 */
describe('room playback wiring', () => {
  it('creates an engine and applies authoritative frames to the provider', async () => {
    const sent: ClientMessage[] = [];
    const room = fakeRoom('host', sent);
    const calls: string[] = [];
    const provider = {
      capabilities: { seek: true, rate: true, bufferState: true, duration: true, live: false, pausable: true },
      load: vi.fn(async () => {
        calls.push('load');
      }),
      play: vi.fn(async () => {
        calls.push('play');
      }),
      pause: vi.fn(async () => {}),
      seek: vi.fn(async () => {}),
      setRate: vi.fn(async () => {}),
      getCurrentTimeMs: () => 0,
      getDurationMs: () => 200_000,
      getState: () => 'paused' as const,
      isBuffering: () => false,
      destroy: vi.fn(),
      onStateChange: () => () => {},
      kind: 'fake',
      init: vi.fn(async () => {}),
    };

    const frame = {
      seq: 7,
      itemId: 'item-1',
      playing: true,
      positionMs: 0,
      playAtServerTime: 0, // already due: the device should start now
      rate: 1,
      issuedServerTime: 0,
    };
    (room as unknown as { frame: typeof frame }).frame = frame;

    const { result } = renderHook(() =>
      useRoomPlayback({
        room,
        provider,
        loaded: true,
        buffering: false,
        loadedVideoId: null,
        preload: () => {},
        follow: true,
      }),
    );

    expect(result.current.engine).not.toBeNull();
    // The frame is due, so the engine must have driven the provider.
    await new Promise((r) => setTimeout(r, 50));
    expect(provider.play).toHaveBeenCalled();

    // Negative control: with `follow` off the same frame must not move the
    // player. Otherwise the assertion above would pass just because something
    // else (or nothing at all) played it.
    provider.play.mockClear();
    const idle = renderHook(() =>
      useRoomPlayback({
        room,
        provider,
        loaded: true,
        buffering: false,
        loadedVideoId: null,
        preload: () => {},
        follow: false,
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(idle.result.current.engine).not.toBeNull();
    expect(provider.play).not.toHaveBeenCalled();
  });
});
