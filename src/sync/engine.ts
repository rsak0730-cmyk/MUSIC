/**
 * Client half of the sync engine.
 *
 * Responsibilities, in order of importance:
 *
 *   1. Keep a trustworthy estimate of the server clock.
 *   2. Turn a COMMIT into a local start scheduled against that clock, using a
 *      monotonic time source so a wall-clock adjustment cannot move the start.
 *   3. Compare the provider's actual position with the authoritative timeline
 *      and correct drift within what the provider can actually do.
 *   4. Report what it measured, separately, so a problem can be diagnosed
 *      instead of guessed at.
 *
 * Deliberately free of React: it is driven by the app and tested directly.
 */

import type { SyncFrame } from '@shared/protocol';
import {
  CLOCK_STATS,
  DEFAULT_DRIFT_POLICY,
  EMPTY_METRICS,
  UNCALIBRATED_CLOCK,
  driftActionBufferingAware,
  foldClockSample,
  missedStart,
  positionAtScheduled,
  seekAllowed,
  startDelay,
  syncStatus,
  type ClockEstimate,
  type ClockState,
  type DriftPolicy,
  type SyncMetrics,
  type SyncStatus,
} from '@shared/sync';
import type { ProviderAdapter } from './providers';

export interface EngineOptions {
  provider: ProviderAdapter;
  /** Monotonic clock in ms. `performance.now()` in the app, injectable for tests. */
  monotonic?: () => number;
  /** Wall clock in ms, used only to convert server epoch times. */
  wall?: () => number;
  /** How often to compare provider position with the timeline. */
  pollMs?: number;
  /**
   * Timer host. Defaults to the global timers, which exist in both a browser and
   * Node; tests can inject one. Using `this.timers.setTimeout` here would make the
   * engine unusable outside a browser for no benefit.
   */
  timers?: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;
  policy?: DriftPolicy;
  /** Notified whenever the measured metrics change. */
  onMetrics?: (metrics: SyncMetrics) => void;
  /** Notified when the derived sync status changes. */
  onStatus?: (status: SyncStatus) => void;
  /** Called when the provider reports an error, so the app can explain it. */
  onProviderError?: (message: string) => void;
}

interface ScheduledStart {
  frame: SyncFrame;
  /** Monotonic local instant at which playback must begin. */
  startAtLocal: number;
}

export class SyncEngine {
  private readonly provider: ProviderAdapter;
  private readonly timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;
  private readonly monotonic: () => number;
  private readonly wall: () => number;
  private readonly pollMs: number;
  private readonly policy: DriftPolicy;
  private readonly options: EngineOptions;

  private clock: ClockState = { ...UNCALIBRATED_CLOCK };
  private clockHistory: ClockEstimate[] = [];
  private scheduled: ScheduledStart | null = null;
  private lastFrameSeq = 0;
  private lastSeekAt = -Infinity;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private metrics: SyncMetrics = { ...EMPTY_METRICS };
  private status: SyncStatus = 'idle';
  private unbindState: (() => void) | null = null;
  private bufferStartedAt: number | null = null;
  private recoveryStartedAt: number | null = null;

  constructor(options: EngineOptions) {
    this.options = options;
    this.provider = options.provider;
    this.timers = options.timers ?? globalThis;
    this.monotonic = options.monotonic ?? (() => performance.now());
    this.wall = options.wall ?? (() => Date.now());
    this.pollMs = options.pollMs ?? 1_000;
    this.policy = options.policy ?? DEFAULT_DRIFT_POLICY;
  }

  /* --------------------------------------------------------------- clock */

  /** Server time now, on the page's monotonic reference. */
  serverNow(): number {
    return this.wall() + this.clock.offsetMs;
  }

  get calibrating(): boolean {
    return !this.clock.calibrated;
  }

  get clockState(): ClockState {
    return this.clock;
  }

  /**
   * Fold in a PING/PONG sample.
   *
   * The estimate deliberately keeps a window rather than a single best sample:
   * one unusually fast reply with a skewed path would otherwise own the estimate
   * indefinitely with no way to be outvoted.
   */
  addClockSample(estimate: ClockEstimate): ClockState {
    const folded = foldClockSample(this.clock, estimate, this.clockHistory, CLOCK_STATS);
    this.clock = folded.state;
    this.clockHistory = folded.history;
    this.emitMetrics({ commandRttMs: estimate.rttMs });
    return this.clock;
  }

  /* ------------------------------------------------------------- playback */

  /**
   * Apply an authoritative frame.
   *
   * `commit` frames carry a scheduled instant and are handled by scheduling the
   * provider's play call against the monotonic clock. Ordinary frames (pause,
   * seek, tick) are applied on arrival, because they describe a state rather
   * than a future instant.
   */
  async applyFrame(frame: SyncFrame): Promise<void> {
    // Sequence validation: frames can arrive out of order on a mobile network,
    // and applying an older one would move every device backwards.
    if (frame.seq <= this.lastFrameSeq) return;
    this.lastFrameSeq = frame.seq;

    // A commit supersedes any start already scheduled.
    this.cancelScheduledStart();

    if (frame.playAtServerTime !== undefined && frame.playing) {
      await this.scheduleStart(frame);
      return;
    }

    await this.applyImmediate(frame);
  }

  private async scheduleStart(frame: SyncFrame): Promise<void> {
    const playAt = frame.playAtServerTime!;
    const serverNow = this.serverNow();

    // The device read the commit too late to start with everyone else. Seek to
    // where the room already is and play from there — never from the top.
    if (missedStart(playAt, serverNow)) {
      const target = positionAtScheduled(frame.positionMs, playAt, serverNow);
      await this.provider.seek(target);
      await this.provider.play().catch(() => undefined);
      this.metrics = { ...this.metrics, startOffsetMs: serverNow - playAt };
      this.emitMetrics({});
      return;
    }

    // Convert the server instant to a monotonic local instant. This is the step
    // that has to use a monotonic source: Date.now() can jump if the system
    // clock is corrected mid-wait, which would skew the start by that jump.
    const waitMs = startDelay(this.monotonic(), this.monotonic() + (playAt - serverNow));
    const startAtLocal = this.monotonic() + waitMs;
    this.scheduled = { frame, startAtLocal };

    await new Promise<void>((resolve) => {
      this.startTimer = this.timers.setTimeout(() => {
        this.startTimer = null;
        const scheduledStart = this.scheduled;
        this.scheduled = null;
        // Record how close to the scheduled instant the player was actually
        // started. This is a real measurement of this device, not an estimate.
        const offset = this.monotonic() - startAtLocal;
        this.metrics = { ...this.metrics, startOffsetMs: Math.round(offset) };
        void (async (): Promise<void> => {
          try {
            await this.provider.seek(
              positionAtScheduled(
                scheduledStart?.frame.positionMs ?? frame.positionMs,
                playAt,
                this.serverNow(),
              ),
            );
            await this.provider.play();
          } catch (error) {
            this.options.onProviderError?.(
              error instanceof Error ? error.message : 'Playback failed to start',
            );
          }
          this.emitMetrics({});
          resolve();
        })();
      }, waitMs);
    });
  }

  private async applyImmediate(frame: SyncFrame): Promise<void> {
    const expected = positionAtScheduled(frame.positionMs, frame.serverTime, this.serverNow());
    try {
      if (!frame.playing) {
        await this.provider.pause();
        await this.provider.setRate(1);
        if (Math.abs(this.provider.getCurrentTimeMs() - expected) > 400) {
          await this.provider.seek(expected);
        }
        this.setStatus('idle');
        return;
      }

      // A pause→play resume without a scheduled instant (older server, or a
      // member catching up) still has to land on the right position.
      if (Math.abs(this.provider.getCurrentTimeMs() - expected) > this.policy.deadbandMs) {
        await this.provider.seek(expected);
      }
      await this.provider.play().catch(() => undefined);
    } catch (error) {
      this.options.onProviderError?.(
        error instanceof Error ? error.message : 'Provider rejected the command',
      );
    }
  }

  /** Start comparing provider position with the timeline. */
  start(): void {
    if (this.pollTimer !== null) return;
    this.unbindState = this.provider.onStateChange((state) => {
      if (state === 'buffering') {
        this.bufferStartedAt ??= this.monotonic();
      } else if (this.bufferStartedAt !== null) {
        const duration = this.monotonic() - this.bufferStartedAt;
        this.bufferStartedAt = null;
        this.emitMetrics({ worstBufferMs: Math.max(this.metrics.worstBufferMs, Math.round(duration)) });
      }
      if (state === 'error') {
        this.providerFailed = true;
        // The status must change now, not at the next poll: until it does the
        // UI is still telling the user this device is synchronised to a player
        // that has nothing to play.
        this.setStatus('failed');
        this.options.onProviderError?.('The media provider reported an error');
      } else if (state === 'playing' || state === 'paused') {
        // A provider that is producing frames again is no longer failed.
        this.providerFailed = false;
      }
    });
    this.pollTimer = this.timers.setInterval(() => void this.correct(), this.pollMs);
    void this.provider.init();
  }

  stop(): void {
    if (this.pollTimer !== null) {
      this.timers.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.cancelScheduledStart();
    this.unbindState?.();
    this.unbindState = null;
    this.bufferStartedAt = null;
  }

  private cancelScheduledStart(): void {
    if (this.startTimer !== null) {
      this.timers.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    this.scheduled = null;
  }

  /**
   * One drift-correction cycle.
   *
   * Buffering is checked first: seeking a player that is already stalled resets
   * its buffer and makes the stall longer. That single ordering decision is the
   * difference between a correction that helps and one that makes a phone worse.
   */
  async correct(): Promise<void> {
    // Checked before anything else: every early return below would otherwise
    // leave the last status standing, and "synchronised" is the wrong claim to
    // leave standing for a player that cannot play.
    const providerState = this.provider.getState();
    if (providerState === 'error') this.providerFailed = true;
    if (this.providerFailed) {
      this.setStatus('failed');
      return;
    }

    const frame = this.currentFrame();
    if (!frame || !frame.playing) return;
    if (providerState === 'loading') return;

    // A live stream is kept playing at the edge, not corrected towards a
    // position. Seeking a live stream to an expected VOD position chases an edge
    // that is itself moving, and the result is worse than doing nothing.
    if (this.live) {
      this.setStatus('synchronised');
      return;
    }

    const serverNow = this.serverNow();
    const expected = positionAtScheduled(frame.positionMs, frame.serverTime, serverNow);
    const buffering = this.provider.isBuffering();

    if (buffering) {
      this.setStatus('slight-drift');
      return;
    }

    const actual = this.provider.getCurrentTimeMs();
    const decision = driftActionBufferingAware(
      expected,
      actual,
      buffering,
      this.policy,
    );
    this.emitMetrics({ driftMs: Math.round(expected - actual) });

    if (decision.kind === 'hold') {
      if (this.provider.capabilities.rate) await this.provider.setRate(1);
      this.setStatus(syncStatus(expected - actual, false, this.providerFailed));
      this.markRecovered();
      return;
    }

    if (decision.kind === 'nudge') {
      if (this.provider.capabilities.rate) {
        await this.provider.setRate(decision.rate);
      }
      this.setStatus(syncStatus(expected - actual, true, this.providerFailed));
      return;
    }

    // Hard seek, rate limited so a flapping network cannot thrash the player.
    if (!seekAllowed(this.lastSeekAt, this.monotonic(), 2_500)) {
      this.setStatus('slight-drift');
      return;
    }
    this.lastSeekAt = this.monotonic();
    this.setStatus('resynchronising');
    if (this.provider.capabilities.rate) await this.provider.setRate(1);
    await this.provider.seek(decision.toMs);
  }

  /** The most recent frame that describes current playback. */
  private currentFrame(): SyncFrame | null {
    return this.lastFrame;
  }

  private lastFrame: SyncFrame | null = null;

  /** Remember the frame so the correction loop has something to compare against. */
  setFrame(frame: SyncFrame): void {
    this.lastFrame = frame;
  }

  /**
   * Tell the engine that the current item is a live stream.
   *
   * A frame carries a position and a scheduled instant, which are VOD concepts:
   * a live stream's timeline moves with the encoder, and seeking towards an
   * "expected" position derived from a scheduled start would chase the edge
   * while the edge moves away. The engine therefore keeps playing and reports a
   * live status instead of correcting, and the room's phase is what tells every
   * device where they are.
   *
   * Reset by the caller when the room moves to a non-live item.
   */
  setLive(live: boolean): void {
    this.live = live;
  }

  /* ------------------------------------------------------------ recovery */

  /** Called when the socket drops: record when recovery started. */
  noteDisconnected(): void {
    this.recoveryStartedAt = this.monotonic();
    this.cancelScheduledStart();
  }

  /** Called when fresh state arrives after a reconnect. */
  noteReconnected(): void {
    if (this.recoveryStartedAt === null) return;
    this.metrics = {
      ...this.metrics,
      recoveryMs: Math.round(this.monotonic() - this.recoveryStartedAt),
    };
    this.recoveryStartedAt = null;
    this.emitMetrics({});
  }

  private markRecovered(): void {
    if (this.recoveryStartedAt !== null) this.noteReconnected();
  }

  get currentMetrics(): SyncMetrics {
    return this.metrics;
  }

  get currentStatus(): SyncStatus {
    return this.status;
  }

  /** True after the provider reported an error and until it plays again. */
  private providerFailed = false;
  /** True while the current room item is a live stream. */
  private live = false;

  private setStatus(next: SyncStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.options.onStatus?.(next);
  }

  private emitMetrics(patch: Partial<SyncMetrics>): void {
    this.metrics = { ...this.metrics, ...patch };
    this.options.onMetrics?.(this.metrics);
  }
}
