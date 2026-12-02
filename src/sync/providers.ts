/**
 * Provider adapters: one shape over every player the app can drive.
 *
 * The app has exactly one real provider today (the YouTube IFrame). This layer
 * exists so the sync engine can reason about a player without knowing which one
 * it is, and so capabilities are *stated* rather than assumed. A provider that
 * cannot change playback rate must say so, because the drift policy has a
 * different (slower, seek-only) correction path for it — silently issuing
 * `setRate` calls that do nothing would look like the engine was correcting when
 * it was not.
 *
 * Nothing here extracts, proxies or relays media. Every adapter drives the
 * provider's own official player on the device.
 */

import type { PlayerCapabilities } from '@shared/protocol';
import { describeLiveWindow, type LiveWindow } from '@shared/live';

/** What a provider reports about itself at any instant. */
export type ProviderState =
  | 'uninitialised'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error';

export interface ProviderAdapter {
  /** Which provider this drives: 'youtube' | 'html5'. */
  readonly kind: string;
  /** Stated up front, never inferred from behaviour. */
  readonly capabilities: PlayerCapabilities;

  /** Instantiate the underlying player and wait until it can accept commands. */
  init(): Promise<void>;
  /** Load a media item and wait until it is seekable. */
  load(mediaId: string, startMs: number): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  /** Only meaningful when `capabilities.rate` is true. */
  setRate(rate: number): Promise<void>;
  getCurrentTimeMs(): number;
  getDurationMs(): number;
  getState(): ProviderState;
  /** True while the provider is reloading data and cannot advance. */
  isBuffering(): boolean;
  destroy(): void;
  /** Register a listener for state transitions relevant to sync. */
  onStateChange(listener: (state: ProviderState) => void): () => void;
}

/**
 * YouTube via the official IFrame Player API.
 *
 * Capabilities, stated honestly:
 *   seek      yes — `seekTo` is part of the public API
 *   rate      yes — `setPlaybackRate`, but only within the rates YouTube allows
 *   buffer    yes — BUFFERING is a documented player state
 *   duration  yes for VOD; 0 for live
 *   live      partially: the embed can play a live stream, but it exposes no
 *             live-edge/DVR information through this API. A live item is marked
 *             live and the engine does not apply VOD drift correction to it.
 *   pausable  yes
 */
export interface YouTubeBridge {
  load(videoId: string, startMs: number, autoplay: boolean): void;
  play(): void;
  pause(): void;
  seek(positionMs: number): void;
  setRate(rate: number): void;
  positionMs(): number;
  durationMs(): number;
  isPlaying(): boolean;
  videoId: string | null;
  readonly isReady: boolean;
}

/**
 * YouTube through the official IFrame API.
 *
 * Live timing: the IFrame API exposes `getDuration()`, `getCurrentTime()` and
 * `getVideoLoadedFraction()`, and nothing about a live edge, a DVR window or
 * program date time. There is no API to ask "how far behind live am I". The
 * player will happily show a live stream, but the room cannot align devices to
 * its edge, so a live YouTube item is treated as un-aligned rather than
 * silently aligned to a guess. `liveWindow()` returns a null range to say so.
 */
export class YouTubeProvider implements ProviderAdapter {
  readonly kind = 'youtube';
  readonly capabilities: PlayerCapabilities = {
    seek: true,
    rate: true,
    bufferState: true,
    duration: true,
    live: false,
    pausable: true,
  };

  private state: ProviderState = 'uninitialised';
  private readonly listeners = new Set<(state: ProviderState) => void>();
  /** Live readiness poll, cleared on success, timeout or destroy. */
  private pollTimer: number | null = null;

  constructor(private readonly bridge: YouTubeBridge) {}

  /**
   * Always unavailable.
   *
   * Returning a computed window from `getCurrentTime()` would be a guess
   * dressed as a measurement: the API does not distinguish a live stream's
   * edge from a VOD duration. A null range is the honest answer.
   */
  liveWindow(): LiveWindow {
    return describeLiveWindow(null, 0);
  }

  async init(): Promise<void> {
    // The controller is created by PlayerView and reports readiness itself.
    this.transition(this.bridge.isReady ? 'ready' : 'loading');
  }

  async load(mediaId: string, startMs: number): Promise<void> {
    this.transition('loading');
    // autoplay=false: the server decides when playback begins, not the load.
    this.bridge.load(mediaId, startMs, false);
    await this.waitFor(() => this.bridge.videoId === mediaId && this.bridge.isReady, 20_000);
    this.transition('ready');
  }

  async play(): Promise<void> {
    this.bridge.play();
  }

  async pause(): Promise<void> {
    this.bridge.pause();
  }

  async seek(positionMs: number): Promise<void> {
    this.bridge.seek(Math.max(0, positionMs));
  }

  async setRate(rate: number): Promise<void> {
    // The bridge already clamps to YouTube's supported range.
    this.bridge.setRate(rate);
  }

  getCurrentTimeMs(): number {
    return this.bridge.positionMs();
  }

  getDurationMs(): number {
    return this.bridge.durationMs();
  }

  getState(): ProviderState {
    return this.state;
  }

  isBuffering(): boolean {
    return this.state === 'buffering';
  }

  destroy(): void {
    if (this.pollTimer !== null) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.listeners.clear();
  }

  onStateChange(listener: (state: ProviderState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called by the view when the underlying player changes state. */
  report(status: 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'buffering' | 'error'): void {
    const mapped: ProviderState =
      status === 'idle' ? 'ready' : status === 'error' ? 'error' : status;
    this.transition(mapped);
  }

  private transition(next: ProviderState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }

  private waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = (): void => {
        if (predicate()) {
          this.pollTimer = null;
          return resolve();
        }
        if (Date.now() - started > timeoutMs) {
          this.pollTimer = null;
          return reject(new Error('Provider readiness timeout'));
        }
        this.pollTimer = window.setTimeout(poll, 120);
      };
      poll();
    });
  }
}

/**
 * A plain <video> element, for provider URLs the user is authorized to play.
 *
 * Not wired into the app's own UI (the catalogue is YouTube), but implemented
 * because the brief asks for it and because it is the honest way to test the
 * engine against a provider that supports rate changes *and* live streams.
 */
export class Html5Provider implements ProviderAdapter {
  readonly kind = 'html5';
  readonly capabilities: PlayerCapabilities;

  private readonly listeners = new Set<(state: ProviderState) => void>();
  private state: ProviderState = 'uninitialised';
  private cleanup: Array<() => void> = [];

  constructor(private readonly element: HTMLVideoElement, options: { live?: boolean } = {}) {
    this.capabilities = {
      seek: true,
      rate: true,
      bufferState: true,
      duration: !options.live,
      live: Boolean(options.live),
      pausable: true,
    };
  }

  async init(): Promise<void> {
    const on = <K extends keyof HTMLMediaElementEventMap>(
      type: K,
      handler: (event: HTMLMediaElementEventMap[K]) => void,
    ): void => {
      this.element.addEventListener(type, handler as EventListener);
      this.cleanup.push(() => this.element.removeEventListener(type, handler as EventListener));
    };
    on('playing', () => this.transition('playing'));
    on('pause', () => this.transition('paused'));
    on('waiting', () => this.transition('buffering'));
    on('ended', () => this.transition('ended'));
    on('error', () => this.transition('error'));
    this.transition('ready');
  }

  /**
   * The live window, if this element is playing a live stream.
   *
   * `seekable` is the only live-timing information an HTML5 media element
   * exposes. For a live stream its last entry is the edge as this browser sees
   * it; the first entry is the start of whatever DVR window the stream gave it.
   * Both are in the element's own timeline, so they are only comparable between
   * devices after accounting for that (see shared/live.ts).
   */
  liveWindow(): LiveWindow {
    const { seekable } = this.element;
    const range =
      seekable.length > 0
        ? { startMs: seekable.start(0) * 1000, endMs: seekable.end(seekable.length - 1) * 1000 }
        : null;
    return describeLiveWindow(range, this.getCurrentTimeMs());
  }

  async load(mediaId: string, startMs: number): Promise<void> {
    this.transition('loading');
    if (this.element.src !== mediaId) this.element.src = mediaId;
    this.element.load();
    await this.waitFor(() => this.element.readyState >= 1, 20_000);
    // Position is set on load so the first frame is the right one when the
    // scheduled start arrives.
    this.element.currentTime = Math.max(0, startMs / 1000);
    this.transition('ready');
  }

  async play(): Promise<void> {
    await this.element.play();
  }

  async pause(): Promise<void> {
    this.element.pause();
  }

  async seek(positionMs: number): Promise<void> {
    if (this.element.readyState < 1) return;
    this.element.currentTime = Math.max(0, positionMs / 1000);
  }

  async setRate(rate: number): Promise<void> {
    // Clamped: browsers behave badly outside roughly 0.25–4, and the sync engine
    // only ever asks for ±4%.
    this.element.playbackRate = Math.min(1.04, Math.max(0.96, rate));
  }

  getCurrentTimeMs(): number {
    return this.element.currentTime * 1000;
  }

  getDurationMs(): number {
    const duration = this.element.duration;
    return Number.isFinite(duration) ? duration * 1000 : 0;
  }

  getState(): ProviderState {
    return this.state;
  }

  isBuffering(): boolean {
    return this.state === 'buffering' || this.element.readyState < 3;
  }

  destroy(): void {
    for (const off of this.cleanup) off();
    this.cleanup = [];
    this.listeners.clear();
    this.element.removeAttribute('src');
    this.element.load();
  }

  onStateChange(listener: (state: ProviderState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private transition(next: ProviderState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }

  private waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = (): void => {
        if (predicate()) return resolve();
        if (Date.now() - started > timeoutMs) return reject(new Error('Media load timeout'));
        window.setTimeout(poll, 100);
      };
      poll();
    });
  }
}

/**
 * A provider that does nothing, for devices with no usable player.
 *
 * Honest degradation: the brief requires handling an unavailable provider
 * gracefully, and the alternative — pretending to load — would make the room
 * wait for a device that can never be ready.
 */
export class NullProvider implements ProviderAdapter {
  readonly kind = 'none';
  readonly capabilities: PlayerCapabilities = {
    seek: false,
    rate: false,
    bufferState: false,
    duration: false,
    live: false,
    pausable: false,
  };
  private state: ProviderState = 'error';
  private readonly listeners = new Set<(state: ProviderState) => void>();

  async init(): Promise<void> {
    /* nothing to initialise */
  }
  async load(): Promise<void> {
    throw new Error('No media provider is available on this device');
  }
  async play(): Promise<void> {}
  async pause(): Promise<void> {}
  async seek(): Promise<void> {}
  async setRate(): Promise<void> {}
  getCurrentTimeMs(): number {
    return 0;
  }
  getDurationMs(): number {
    return 0;
  }
  getState(): ProviderState {
    return this.state;
  }
  isBuffering(): boolean {
    return false;
  }
  destroy(): void {
    this.listeners.clear();
  }
  onStateChange(listener: (state: ProviderState) => void): () => void {
    this.listeners.add(listener);
    this.state = 'error';
    return () => this.listeners.delete(listener);
  }
}
