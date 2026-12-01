import { useEffect, useRef } from 'react';
import type { MediaItem, SyncFrame } from '@shared/protocol';
import { driftAction, positionAt, seekAllowed, type ClockEstimate } from '@shared/sync';
import type { YouTubeController } from '@/lib/youtubePlayer';

export interface SyncTelemetry {
  driftMs: number;
  rate: number;
  status: 'in-sync' | 'nudging' | 'resyncing' | 'idle';
}

interface Options {
  controller: YouTubeController | null;
  item: MediaItem | null;
  frame: SyncFrame | null;
  /** Whether this device is responsible for driving playback from frames. */
  follow: boolean;
  clock: ClockEstimate;
  onTelemetry?: (telemetry: SyncTelemetry) => void;
  onEnded?: () => void;
}

/**
 * Applies sync frames to the local player.
 *
 * Policy (see shared/sync.ts): differences under 120 ms are inaudible and
 * ignored; 120–600 ms is corrected by nudging `playbackRate` at most ±4 %; above
 * that, or on an explicit seek/track change, the player is repositioned. Hard
 * seeks are rate limited so a flapping network cannot thrash the player.
 */
export function useAudioSync({ controller, item, frame, follow, clock, onTelemetry, onEnded }: Options): void {
  const lastSeekRef = useRef(0);
  const lastFrameAnchor = useRef(-Infinity);
  const lastItemRef = useRef<string | null>(null);
  const endedRef = useRef<string | null>(null);

  // Load / switch track.
  useEffect(() => {
    if (!controller || !item) return;
    if (lastItemRef.current === item.id) return;
    lastItemRef.current = item.id;
    endedRef.current = null;
  }, [controller, item]);

  useEffect(() => {
    if (!controller || !frame || !follow) return;
    if (frame.serverTime < lastFrameAnchor.current) return;
    lastFrameAnchor.current = frame.serverTime;

    const now = Date.now() + clock.offsetMs;
    const expected = positionAt(
      {
        item: item ?? placeholderItem(frame.itemId),
        playing: frame.playing,
        positionMs: frame.positionMs,
        anchorServerTime: frame.serverTime,
        seq: frame.seq,
      },
      now,
    );

    if (!controller.isReady) return;

    if (frame.cause === 'track' && controller.videoId !== frame.itemId) {
      controller.load(frame.itemId, frame.positionMs, frame.playing);
      controller.play();
      return;
    }

    if (!frame.playing) {
      controller.pause();
      controller.setRate(1);
      if (Math.abs(controller.positionMs() - expected) > 400) controller.seek(expected);
      onTelemetry?.({ driftMs: 0, rate: 1, status: 'idle' });
      return;
    }

    if (!controller.isPlaying()) controller.play();

    const actual = controller.positionMs();
    const action = driftAction(expected, actual);

    if (action.kind === 'hold') {
      controller.setRate(1);
      onTelemetry?.({ driftMs: action.kind === 'hold' ? expected - actual : 0, rate: 1, status: 'in-sync' });
      return;
    }

    if (action.kind === 'nudge') {
      controller.setRate(action.rate);
      onTelemetry?.({ driftMs: action.driftMs, rate: action.rate, status: 'nudging' });
      return;
    }

    const force = frame.cause === 'seek' || frame.cause === 'track' || frame.cause === 'ended';
    if (seekAllowed(lastSeekRef.current, Date.now(), 2500, force)) {
      lastSeekRef.current = Date.now();
      controller.setRate(1);
      controller.seek(action.toMs);
      onTelemetry?.({ driftMs: action.driftMs, rate: 1, status: 'resyncing' });
    }
  }, [controller, frame, item, follow, clock.offsetMs, onTelemetry]);

  // Tell the room when the track finishes (host only; the server ignores others).
  useEffect(() => {
    if (!controller || !item) return;
    const onStatus = (): void => {
      if (!controller.isPlaying() && controller.durationMs() > 0) {
        const atEnd = controller.positionMs() >= controller.durationMs() - 1200;
        if (atEnd && endedRef.current !== item.id) {
          endedRef.current = item.id;
          onEnded?.();
        }
      }
    };
    const id = window.setInterval(onStatus, 1000);
    return () => window.clearInterval(id);
  }, [controller, item, onEnded]);
}

function placeholderItem(id: string): MediaItem {
  return {
    id,
    videoId: id,
    title: '',
    artist: '',
    thumbnail: '',
    durationMs: 0,
    addedById: '',
    addedByName: '',
  };
}
