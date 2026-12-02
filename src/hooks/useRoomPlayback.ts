/**
 * Drives the real YouTube player from the room's scheduled timeline.
 *
 * This is the seam that was missing: the sync engine knew how to schedule a
 * start, and the room protocol knew how to agree on one, but nothing connected
 * them to the player that is actually on screen. Everything here is about making
 * that connection honest:
 *
 *  - the local player never decides *when* to start; the COMMIT does
 *  - the host is treated exactly like a member: its own player is driven by the
 *    same authoritative frame
 *  - a member's transport presses are requests to the server, never local
 *    actions, so two devices cannot disagree about what is playing
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ClientMessage } from '@shared/protocol';
import type { DriftPolicy, SyncStatus } from '@shared/sync';
import { SyncEngine } from '@/sync/engine';
import type { ProviderAdapter } from '@/sync/providers';
import type { RoomApi } from './useRoom';
import { useScheduledPlayback } from './useScheduledPlayback';

export interface RoomPlaybackOptions {
  room: RoomApi;
  /** The provider adapter bound to the on-screen player, or null before it exists. */
  provider: ProviderAdapter | null;
  /** True once the local player has the prepared item loaded and seekable. */
  loaded: boolean;
  /** True while the local player is stalled. */
  buffering: boolean;
  /** The video id currently loaded locally. */
  loadedVideoId: string | null;
  /** Ask the player to preload an item at a position. */
  preload: (videoId: string, positionMs: number) => void;
  /** Follow the room timeline (true whenever this device is in a room). */
  follow: boolean;
  /** Reporting hooks for the UI. */
  onStatusChange?: (status: SyncStatus, driftMs: number) => void;
  policy?: DriftPolicy;
}

export interface RoomPlaybackApi {
  /** The engine, for the debug panel. Null until a player exists. */
  engine: SyncEngine | null;
  /**
   * Send a transport request to the server.
   *
   * Deliberately not a local action: the host's own player is driven by the
   * authoritative frame like everyone else's, so a host press cannot put this
   * device ahead of the room.
   */
  request: (message: ClientMessage) => void;
}

export function useRoomPlayback({
  room,
  provider,
  loaded,
  buffering,
  loadedVideoId,
  preload,
  follow,
  onStatusChange,
  policy,
}: RoomPlaybackOptions): RoomPlaybackApi {
  const engineRef = useRef<SyncEngine | null>(null);
  const statusRef = useRef<{ status: SyncStatus; driftMs: number }>({ status: 'idle', driftMs: 0 });

  // One engine per provider. Recreating it on every render would throw away the
  // clock estimate and the last applied sequence number, which are the two
  // things that make recovery work.
  const engine = useMemo(() => {
    if (!provider) return null;
    const created = new SyncEngine({
      provider,
      policy,
      onMetrics: (metrics) => {
        statusRef.current = { ...statusRef.current, driftMs: metrics.driftMs };
        onStatusChange?.(statusRef.current.status, metrics.driftMs);
      },
      onStatus: (status) => {
        statusRef.current = { ...statusRef.current, status };
        onStatusChange?.(status, statusRef.current.driftMs);
      },
      onProviderError: (message) => room.toast(message, 'error'),
    });
    engineRef.current = created;
    return created;
  }, [provider, policy, onStatusChange, room]);

  // Clock samples arrive on the socket; feed them to the engine so scheduling
  // uses the same estimate the server does.
  useEffect(() => {
    if (!engine) return;
    engine.addClockSample(room.clock);
  }, [engine, room.clock]);

  // Start the correction loop with the engine, and stop it with the component.
  useEffect(() => {
    if (!engine || !follow) return;
    engine.start();
    return () => engine.stop();
  }, [engine, follow]);

  // A reconnecting device records when recovery began so the metric is real
  // rather than a guess.
  useEffect(() => {
    if (!engine) return;
    if (room.connection === 'open') engine.noteReconnected();
    else engine.noteDisconnected();
  }, [engine, room.connection]);

  // Apply authoritative frames. The frame is also stored so the correction loop
  // has something to compare the local player against.
  useEffect(() => {
    if (!engine || !follow) return;
    const frame = room.frame;
    if (!frame) return;
    engine.setFrame(frame);
    void engine.applyFrame(frame);
  }, [engine, room.frame, follow]);

  // Tell the engine whether the room is playing a live stream. Read from the
  // room's item rather than the frame, because the frame describes a timeline
  // and a live stream does not have one.
  useEffect(() => {
    if (!engine) return;
    engine.setLive(room.snapshot?.nowPlaying?.item.live === true);
  }, [engine, room.snapshot?.nowPlaying?.item.live, room.snapshot?.nowPlaying?.item.id]);

  // Answer the barrier only when the media is genuinely loaded.
  useScheduledPlayback({
    prepare: room.prepare,
    loaded,
    buffering,
    loadedVideoId,
    capabilities: provider?.capabilities ?? {
      seek: true,
      rate: true,
      bufferState: true,
      duration: true,
      live: false,
      pausable: true,
    },
    send: room.send,
    preload,
  });

  /** Transport request the host makes. Never touches the local player. */
  const request = useCallback(
    (message: Parameters<RoomApi['send']>[0]) => {
      if (room.role !== 'host') {
        room.toast('Only the host can control playback');
        return;
      }
      room.send(message);
    },
    [room],
  );

  return { engine: engineRef.current, request };
}
