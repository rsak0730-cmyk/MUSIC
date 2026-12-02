import { useEffect, useRef } from 'react';
import type { ClientMessage } from '@shared/protocol';
import type { PlayerCapabilities } from '@shared/protocol';
import type { PrepareState } from './useRoom';

/**
 * Connects the room's prepare barrier to whatever is actually playing locally.
 *
 * The barrier only works if READY means something. A device that answers
 * immediately — before its player has the media — makes the room schedule a
 * start that it cannot meet, and it spends the whole track catching up. So the
 * acknowledgement is sent when `loaded` is genuinely true, not when the message
 * arrived.
 *
 * The same effect reports BUFFERING transitions back to the server, which is
 * what lets the room's phase show "stalled" and stops the drift policy from
 * seeking a player that is already waiting for data.
 */
export interface ScheduledPlaybackOptions {
  prepare: PrepareState | null;
  /** True once the local player has the prepared item loaded and seekable. */
  loaded: boolean;
  /** True while the local player is stalled. */
  buffering: boolean;
  /** The item currently loaded locally. */
  loadedVideoId: string | null;
  capabilities: PlayerCapabilities;
  send: (message: ClientMessage) => boolean;
  /** Ask the player to preload a specific item at a position. */
  preload: (videoId: string, positionMs: number) => void;
}

export function useScheduledPlayback({
  prepare,
  loaded,
  buffering,
  loadedVideoId,
  capabilities,
  send,
  preload,
}: ScheduledPlaybackOptions): void {
  const acknowledged = useRef<string | null>(null);
  const bufferingRef = useRef(false);

  // Ask the local player to fetch the prepared item as soon as the barrier
  // opens. This is the whole point of PREPARE: the loading happens before the
  // start is scheduled, not after.
  useEffect(() => {
    if (!prepare) return;
    if (loadedVideoId === prepare.item.videoId) return;
    preload(prepare.item.videoId, prepare.positionMs);
  }, [prepare, loadedVideoId, preload]);

  // Answer READY once the media is genuinely loaded.
  useEffect(() => {
    if (!prepare) return;
    if (!loaded) return;
    if (loadedVideoId !== prepare.item.videoId) return;
    if (acknowledged.current === prepare.prepareId) return;
    acknowledged.current = prepare.prepareId;
    send({ type: 'READY', prepareId: prepare.prepareId, capabilities });
  }, [prepare, loaded, loadedVideoId, capabilities, send]);

  // Reset the acknowledgement when the barrier closes, so the next start is
  // acknowledged too.
  useEffect(() => {
    if (!prepare) acknowledged.current = null;
  }, [prepare]);

  // Report buffering changes, but only when something is loaded: a device with
  // nothing prepared has nothing to stall on.
  useEffect(() => {
    if (buffering === bufferingRef.current) return;
    bufferingRef.current = buffering;
    const itemId = prepare?.item.id ?? loadedVideoId;
    if (!itemId) return;
    send({ type: 'BUFFERING', itemId, buffering });
  }, [buffering, prepare, loadedVideoId, send]);
}
