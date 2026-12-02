/**
 * Thin, promise-friendly wrapper around the YouTube IFrame API.
 *
 * The API is only injected when a track is actually selected (previously it
 * loaded on every page view), and it is loaded with the
 * `youtube-nocookie.com` host via the iframe `host` option where supported.
 */

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'buffering' | 'error';

export interface PlayerCallbacks {
  onStatus: (status: PlayerStatus) => void;
  onProgress: (positionMs: number, durationMs: number) => void;
  onError: (code: number) => void;
}

/* Minimal structural types for the globals the API script installs. */
interface YTPlayer {
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setPlaybackRate(rate: number): void;
  getPlaybackRate(): number;
  destroy(): void;
}

interface YTNamespace {
  Player: new (el: HTMLElement | string, options: Record<string, unknown>) => YTPlayer;
  PlayerState: { UNSTARTED: number; ENDED: number; PLAYING: number; PAUSED: number; BUFFERING: number; CUED: number };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;

export function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-yt-api]');
    const timeout = window.setTimeout(() => reject(new Error('YouTube API timed out')), 12_000);

    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout);
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error('YouTube API loaded without YT'));
    };

    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.dataset.ytApi = 'true';
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('YouTube API blocked'));
      };
      document.head.appendChild(script);
    }
  });

  return apiPromise;
}

const statusFromState = (YT: YTNamespace, state: number): PlayerStatus => {
  switch (state) {
    case YT.PlayerState.PLAYING:
      return 'playing';
    case YT.PlayerState.PAUSED:
      return 'paused';
    case YT.PlayerState.ENDED:
      return 'ended';
    case YT.PlayerState.BUFFERING:
      return 'buffering';
    default:
      return 'idle';
  }
};

export class YouTubeController {
  private player: YTPlayer | null = null;
  private YT: YTNamespace | null = null;
  private ready = false;
  private currentId: string | null = null;
  private raf = 0;
  private volume = 0.8;
  private rate = 1;

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: PlayerCallbacks,
  ) {}

  get isReady(): boolean {
    return this.ready && this.player !== null;
  }

  get videoId(): string | null {
    return this.currentId;
  }

  /**
   * True once the *current* video is cued and can start on command.
   *
   * This is the only honest gate for answering READY. `isReady` means the IFrame
   * API object exists, which is true before any video has been loaded — a device
   * that acknowledged on that would tell the room it could start, and then start
   * late because it was still fetching the video.
   */
  get cued(): boolean {
    // CUED (5) is "loaded and ready to start on command". PAUSED (2) also counts
    // when reached without playing: a player that was cued and then had a seek
    // applied is loaded even though it is no longer reporting 5.
    return this.rawState === 5 || this.rawState === 2;
  }

  /**
   * Raw IFrame state for the current video, or null before any has been cued.
   *
   * The mapped status cannot answer this: the API reports CUED (5) and
   * UNSTARTED (-1), and `statusFromState` maps both to 'idle' because the UI does
   * not care about the difference. The barrier does care.
   */
  private rawState: number | null = null;

  async init(): Promise<void> {
    if (this.ready) return;
    const YT = await loadYouTubeApi();
    this.YT = YT;
    await new Promise<void>((resolve) => {
      this.player = new YT.Player(this.host, {
        width: '100%',
        height: '100%',
        host: 'https://www.youtube-nocookie.com',
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          iv_load_policy: 3,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            this.ready = true;
            this.player?.setVolume(this.volume * 100);
            resolve();
          },
          onStateChange: (event: { data: number }) => {
            if (!this.YT) return;
            this.rawState = event.data;
            const status = statusFromState(this.YT, event.data);
            this.callbacks.onStatus(status);
          },
          onError: (event: { data: number }) => {
            this.callbacks.onError(event.data);
          },
        },
      });
    });
    this.startProgressLoop();
  }

  load(videoId: string, startMs = 0, autoplay = true): void {
    if (!this.player) return;
    this.currentId = videoId;
    // A new load is not cued until the player says so; keeping the old value
    // would acknowledge a video that is no longer loaded.
    this.rawState = null;
    this.callbacks.onStatus('loading');
    const startSeconds = Math.max(0, startMs / 1000);
    // cueVideoById, not loadVideoById-then-pause: loading with autoplay off must
    // never begin playback. Pausing after the fact leaves a window where a room
    // member hears half a second of audio before the server's start time, which
    // is exactly what the prepare barrier exists to prevent.
    if (autoplay) this.player.loadVideoById({ videoId, startSeconds });
    else this.player.cueVideoById({ videoId, startSeconds });
    this.player.setVolume(this.volume * 100);
  }

  play(): void {
    this.player?.playVideo();
  }

  pause(): void {
    this.player?.pauseVideo();
  }

  seek(positionMs: number): void {
    if (!this.player) return;
    this.player.seekTo(Math.max(0, positionMs / 1000), true);
  }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    this.player?.setVolume(this.volume * 100);
    if (this.volume > 0) this.player?.unMute();
    else this.player?.mute();
  }

  setMuted(muted: boolean): void {
    if (muted) this.player?.mute();
    else this.player?.unMute();
  }

  /** Capability used by the sync engine: rate is clamped to YouTube's supported range. */
  setRate(value: number): void {
    const clamped = Math.min(2, Math.max(0.25, value));
    if (Math.abs(clamped - this.rate) < 0.005) return;
    this.rate = clamped;
    this.player?.setPlaybackRate(clamped);
  }

  positionMs(): number {
    return (this.player?.getCurrentTime() ?? 0) * 1000;
  }

  durationMs(): number {
    return (this.player?.getDuration() ?? 0) * 1000;
  }

  isPlaying(): boolean {
    return this.player?.getPlayerState() === this.YT?.PlayerState.PLAYING;
  }

  private startProgressLoop(): void {
    const tick = (): void => {
      if (this.player && this.isPlaying()) {
        this.callbacks.onProgress(this.positionMs(), this.durationMs());
      }
      this.raf = window.setTimeout(tick, 250);
    };
    tick();
  }

  destroy(): void {
    window.clearTimeout(this.raf);
    try {
      this.player?.destroy();
    } catch {
      /* iframe already gone */
    }
    this.player = null;
    this.ready = false;
    this.currentId = null;
  }
}
