/**
 * Binds the pure player store to the real YouTube IFrame player.
 *
 * Responsibilities:
 *  - create one controller for the lifetime of the app (survives navigation),
 *  - load the current track and mirror status/progress into the store,
 *  - translate provider errors into honest, human messages,
 *  - publish MediaSession metadata + transport handlers,
 *  - record play history once per track (debounced, not on every tick).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { tapFeedback } from '@/native/platform';
import { YouTubeController, type PlayerStatus } from '@/lib/youtubePlayer';
import { currentTrack, usePlayer } from '@/store/player';
import { api, type TrackDto } from '@/lib/api';
import { extractAccent, type Accent } from '@/lib/accent';

/** YouTube IFrame error codes, in plain language. */
export const PLAYER_ERRORS: Record<number, string> = {
  2: 'This video id is not valid.',
  5: 'This video cannot play in an embedded player.',
  100: 'This video is unavailable — it may be private or removed.',
  101: 'The uploader does not allow this video to be played in other players.',
  150: 'The uploader does not allow this video to be played in other players.',
};

export interface PlayerBridgeApi {
  hostRef: React.RefObject<HTMLDivElement | null>;
  playerReady: boolean;
  accent: Accent | null;
  /** True when the current track cannot be played here; the UI offers a real link. */
  blocked: { reason: string; watchUrl: string } | null;
  toggle: () => void;
  seek: (positionMs: number) => void;
  setVolume: (value: number) => void;
  next: () => void;
  prev: () => void;
  /**
   * The live controller, for the sync engine.
   *
   * The engine needs to drive the same player the UI does; a second controller
   * would mean two players competing over one track. Exposed as a ref-in-value
   * because the controller is created after first paint.
   */
  controllerRef: React.RefObject<YouTubeController | null>;
  /** True while the provider is stalled. */
  buffering: boolean;
  /**
   * True once the *current* video is loaded and can start on command.
   *
   * Distinct from `playerReady`, which only means the IFrame API object exists.
   * Answering the room's prepare barrier with `playerReady` would tell the server
   * this device can start before it has the media.
   */
  cued: boolean;
  /** The video id the local player currently has. */
  loadedVideoId: string | null;
}

export function usePlayerBridge(enabled: boolean): PlayerBridgeApi {
  const { state, dispatch } = usePlayer();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<YouTubeController | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [accent, setAccent] = useState<Accent | null>(null);
  const [blocked, setBlocked] = useState<{ reason: string; watchUrl: string } | null>(null);
  // The store filters 'buffering' out because it flickers in the UI, but the
  // sync engine needs it: a stalled player must not be seeked.
  const [buffering, setBuffering] = useState(false);
  // Re-read on every status change; a cue transition is a status change.
  const [cued, setCued] = useState(false);
  // Which video is actually loaded. State rather than a ref read, because the
  // room's READY gate re-runs when this changes and a ref would not re-render.
  const [loadedVideoId, setLoadedVideoId] = useState<string | null>(null);
  const recordedRef = useRef<string | null>(null);
  const track = currentTrack(state);

  /* ------------------------------------------------------- create player */

  useEffect(() => {
    if (!enabled || !hostRef.current || controllerRef.current) return;
    const host = hostRef.current;
    const controller = new YouTubeController(host, {
      onStatus: (status: PlayerStatus) => {
        setBuffering(status === 'buffering');
        // The controller knows whether the current video is cued; the status
        // alone cannot say, because CUED and UNSTARTED both surface as 'idle'.
        setCued(controller.cued);
        setLoadedVideoId(controller.videoId);
        if (status === 'buffering') return;
        dispatch({ type: 'status', status: status === 'idle' ? 'idle' : status });
      },
      onProgress: (positionMs, durationMs) => {
        dispatch({ type: 'progress', positionMs, durationMs });
      },
      onError: (code) => {
        const reason = PLAYER_ERRORS[code] ?? 'This track could not be played.';
        const id = controllerRef.current?.videoId;
        dispatch({ type: 'error', message: reason, unavailable: code === 100 || code === 150 ? reason : null });
        if (id) setBlocked({ reason, watchUrl: `https://www.youtube.com/watch?v=${id}` });
      },
    });
    controllerRef.current = controller;
    void controller.init().then(() => setPlayerReady(true));
    return () => {
      controller.destroy();
      controllerRef.current = null;
      setPlayerReady(false);
    };
  }, [enabled, dispatch]);

  /* --------------------------------------------------------- load tracks */

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !playerReady) return;
    if (!track) return;
    if (controller.videoId === track.providerTrackId) return;

    setBlocked(null);
    recordedRef.current = null;
    controller.load(track.providerTrackId, 0, true);
    dispatch({ type: 'status', status: 'loading' });

    // Accent colours for the stage come from the artwork.
    void extractAccent(track.thumbnail).then(setAccent);

    // One history write per track, so recommendations have real signals.
    const source = state.mode === 'room' ? 'room' : 'solo';
    void api.recordPlay(
      {
        providerTrackId: track.providerTrackId,
        title: track.title,
        artist: track.artist,
        thumbnail: track.thumbnail,
        durationMs: track.durationMs,
      },
      { source },
    );
    recordedRef.current = track.providerTrackId;
  }, [track, playerReady, dispatch, state.mode]);

  /* -------------------------------------------------------- MediaSession */

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album ?? 'SyncBeat',
        artwork: track.thumbnail
          ? [
              { src: track.thumbnail, sizes: '320x180', type: 'image/jpeg' },
              { src: track.thumbnail.replace('mqdefault', 'hqdefault'), sizes: '480x360', type: 'image/jpeg' },
            ]
          : [],
      });
      navigator.mediaSession.playbackState = state.status === 'playing' ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => controllerRef.current?.play());
      navigator.mediaSession.setActionHandler('pause', () => controllerRef.current?.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => dispatch({ type: 'prev' }));
      navigator.mediaSession.setActionHandler('nexttrack', () => dispatch({ type: 'next' }));
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') controllerRef.current?.seek(details.seekTime * 1000);
      });

      // Android's media notification draws a progress bar from `positionState`.
      // Without it the system shows an indeterminate bar, which looks broken on
      // the lock screen. `duration` must be finite or the call throws.
      if (Number.isFinite(state.durationMs) && state.durationMs > 0) {
        const position = Math.min(state.positionMs / 1000, state.durationMs / 1000);
        navigator.mediaSession.setPositionState({
          duration: state.durationMs / 1000,
          position: Math.max(0, position),
          playbackRate: 1,
        });
      }
    } catch {
      /* MediaSession is best-effort; a failure must not break playback */
    }
  }, [track, state.status, state.positionMs, state.durationMs, dispatch]);

  /* ------------------------------------------------------------ controls */

  const toggle = useCallback(() => {
    // A transport press is the one interaction that should always feel
    // physical on a phone. No-op on the web.
    void tapFeedback();
    const controller = controllerRef.current;
    if (!controller || !track) return;
    if (state.status === 'playing') controller.pause();
    else controller.play();
  }, [state.status, track]);

  const seek = useCallback((positionMs: number) => {
    // Deliberately no haptic here: scrubbing fires continuously and would buzz
    // the whole way through a track.
    controllerRef.current?.seek(positionMs);
    dispatch({ type: 'progress', positionMs });
  }, [dispatch]);

  const setVolume = useCallback(
    (value: number) => {
      dispatch({ type: 'volume', volume: value });
      controllerRef.current?.setVolume(value);
    },
    [dispatch],
  );

  const next = useCallback(() => dispatch({ type: 'next' }), [dispatch]);
  const prev = useCallback(() => dispatch({ type: 'prev' }), [dispatch]);

  return {
    hostRef,
    playerReady,
    accent,
    blocked,
    toggle,
    seek,
    setVolume,
    next,
    prev,
    controllerRef,
    buffering,
    cued,
    loadedVideoId,

  };
}

/** Adds a track to the queue without stealing playback (used by "Play next"). */
export function useEnqueue(): (track: TrackDto) => void {
  const { state, dispatch } = usePlayer();
  return useCallback(
    (trackToAdd: TrackDto) => {
      dispatch({ type: 'playQueue', items: [...state.queue, trackToAdd], startIndex: state.index < 0 ? 0 : state.index });
    },
    [state.queue, state.index, dispatch],
  );
}
