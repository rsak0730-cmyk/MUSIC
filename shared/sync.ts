/**
 * Clock + playback synchronisation maths. Pure functions only so the tricky
 * parts of the product are unit-testable without a browser or a socket.
 */

import type { NowPlaying } from './protocol.ts';

export interface ClockEstimate {
  /** Add to a local timestamp to obtain server time. */
  offsetMs: number;
  /** Round-trip time of the sample that produced the estimate. */
  rttMs: number;
}

/**
 * NTP-style single sample. `t0` is the local send time, `t1` the local receive
 * time, `serverTime` the server's clock at the moment it replied.
 */
export function estimateClockOffset(t0: number, serverTime: number, t1: number): ClockEstimate {
  const rttMs = Math.max(0, t1 - t0);
  return { offsetMs: serverTime + rttMs / 2 - t1, rttMs };
}

/** Keep the sample with the lowest RTT: it has the least asymmetric error. */
export function bestEstimate(samples: ClockEstimate[], next: ClockEstimate): ClockEstimate {
  if (samples.length === 0) return next;
  const best = samples.reduce((a, b) => (a.rttMs <= b.rttMs ? a : b));
  return next.rttMs < best.rttMs ? next : best;
}

/** Position of the current track on the server clock. */
export function positionAt(np: NowPlaying, serverNow: number): number {
  const raw = np.playing ? np.positionMs + (serverNow - np.anchorServerTime) : np.positionMs;
  const clamped = Math.max(0, raw);
  return np.item.durationMs > 0 ? Math.min(clamped, np.item.durationMs) : clamped;
}

export type DriftAction =
  | { kind: 'hold' }
  | { kind: 'nudge'; rate: number; driftMs: number }
  | { kind: 'seek'; toMs: number; driftMs: number };

export interface DriftPolicy {
  /** Below this the difference is inaudible; do nothing. */
  deadbandMs: number;
  /** Above this a hard seek is less jarring than a long rate nudge. */
  hardSeekMs: number;
  /** Maximum playbackRate deviation used to catch up. */
  maxRateDelta: number;
}

export const DEFAULT_DRIFT_POLICY: DriftPolicy = {
  deadbandMs: 120,
  hardSeekMs: 600,
  maxRateDelta: 0.04,
};

/**
 * Decide how a member should correct `actualMs` towards `expectedMs`.
 *
 * Behind (actual < expected) we play slightly faster; ahead we play slightly
 * slower. The nudge rate is proportional to the error so a 150 ms gap closes in
 * ~3 s without an audible seek.
 */
export function driftAction(
  expectedMs: number,
  actualMs: number,
  policy: DriftPolicy = DEFAULT_DRIFT_POLICY,
): DriftAction {
  const driftMs = expectedMs - actualMs;
  const magnitude = Math.abs(driftMs);
  if (!Number.isFinite(driftMs) || magnitude <= policy.deadbandMs) return { kind: 'hold' };
  if (magnitude >= policy.hardSeekMs) return { kind: 'seek', toMs: Math.max(0, expectedMs), driftMs };

  const delta = clamp(driftMs / 3000, -policy.maxRateDelta, policy.maxRateDelta);
  return { kind: 'nudge', rate: 1 + delta, driftMs };
}

/** Suppress repeated hard seeks while one is still settling. */
export function seekAllowed(
  lastSeekAt: number,
  now: number,
  cooldownMs = 2500,
  force = false,
): boolean {
  return force || now - lastSeekAt >= cooldownMs;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** True when a newer sync frame should replace the current one. */
export function isNewerFrame(incomingSeq: number, currentSeq: number): boolean {
  return incomingSeq > currentSeq;
}

/**
 * Latency compensation when starting playback: the member receives the frame
 * `oneWayMs` after the host acted, so it should start slightly further in.
 */
export function compensateLatency(positionMs: number, oneWayMs: number): number {
  return positionMs + clamp(oneWayMs, 0, 2000);
}

/* ============================================================================
   Scheduled starts, clock sampling, drift measurement
   ========================================================================== */

/**
 * A multi-sample clock estimate.
 *
 * A single PING/PONG gives one offset with an error bounded by half the RTT,
 * because the reply's travel time is unknown and only the round trip is
 * measured. Keeping several samples and preferring the low-RTT ones shrinks
 * that error: the sample that took 20 ms cannot be wrong by more than ~10 ms.
 *
 * Offset convention is the same as `estimateClockOffset`: add it to a local
 * timestamp to obtain server time.
 */
export interface ClockState {
  offsetMs: number;
  /** Round trip of the best sample seen; the error bound is roughly half this. */
  rttMs: number;
  /** How many samples contributed. */
  samples: number;
  /** True once at least one sample has been taken. */
  calibrated: boolean;
}

export const UNCALIBRATED_CLOCK: ClockState = {
  offsetMs: 0,
  rttMs: 0,
  samples: 0,
  calibrated: false,
};

export interface ClockStats {
  /** Samples kept for the estimate. Older ones are dropped. */
  windowSize: number;
  /** How many of the lowest-RTT samples vote on the offset. */
  voteCount: number;
}

export const CLOCK_STATS: ClockStats = { windowSize: 12, voteCount: 5 };

/**
 * Fold a new sample into a running estimate.
 *
 * Rather than keeping only the single best sample, this keeps a window and
 * takes the median offset of the fastest few. The single-best rule is fragile:
 * one unusually fast reply with a skewed path can own the estimate for minutes,
 * and there is no way for it to be outvoted. A median over the fastest samples
 * both prefers low latency and tolerates a bad sample.
 */
export function foldClockSample(
  previous: ClockState,
  next: ClockEstimate,
  history: ClockEstimate[] = [],
  stats: ClockStats = CLOCK_STATS,
): { state: ClockState; history: ClockEstimate[] } {
  const window = [...history, next].slice(-stats.windowSize);

  // Vote only among samples that are actually low-latency. Taking the fastest N
  // unconditionally was wrong: with nine 900 ms samples and one 20 ms sample the
  // "fastest five" are still mostly slow, and the median follows them. A sample
  // whose RTT is more than three times the best one is not evidence about the
  // offset, it is evidence about congestion.
  const bestRtt = Math.min(...window.map((s) => s.rttMs));
  const threshold = Math.max(bestRtt * 3, bestRtt + 40);
  const qualified = window.filter((s) => s.rttMs <= threshold);
  const voters = [...qualified]
    .sort((a, b) => a.rttMs - b.rttMs)
    .slice(0, Math.max(1, stats.voteCount));

  const offsets = voters.map((s) => s.offsetMs).sort((a, b) => a - b);
  const median = offsets[Math.floor((offsets.length - 1) / 2)] ?? previous.offsetMs;

  return {
    state: {
      offsetMs: median,
      rttMs: bestRtt,
      samples: window.length,
      calibrated: true,
    },
    history: window,
  };
}

/**
 * Choose the server instant at which every device should start.
 *
 * The lead has to be long enough that the slowest device has received the
 * commit before the instant arrives, otherwise it starts late and immediately
 * has to catch up. Using the *maximum* measured RTT across the room (not this
 * client's) is deliberate: a device on a bad connection must not be made to
 * chase from the first frame. A floor keeps it from being too tight to act on,
 * and a ceiling stops one pathological client from stalling the room.
 */
export function scheduleLead(maxRttMs: number): number {
  if (!Number.isFinite(maxRttMs) || maxRttMs <= 0) return 600;
  const lead = maxRttMs + 600;
  return Math.round(Math.min(3000, Math.max(350, lead)));
}

/**
 * Where an item should be at `serverNow`, given a scheduled start.
 *
 * Before the start instant the item has not begun, so position is the prepared
 * `positionMs` (usually 0) and it is *not* playing yet. After it, time accrues
 * from the start instant, not from when this device happened to receive the
 * frame — that difference is the whole point of scheduling.
 */
export function positionAtScheduled(
  baseMs: number,
  playAtServerTime: number,
  serverNow: number,
): number {
  if (!Number.isFinite(playAtServerTime)) return Math.max(0, baseMs);
  return Math.max(0, baseMs + Math.max(0, serverNow - playAtServerTime));
}

/** Milliseconds still to wait before the scheduled start; 0 when already due. */
export function startDelay(localNow: number, playAtLocal: number): number {
  if (!Number.isFinite(playAtLocal)) return 0;
  return Math.max(0, playAtLocal - localNow);
}

/**
 * True when this device read a commit after its scheduled start.
 *
 * A late reader must not play from the beginning: it seeks to the position the
 * room is already at. "Late" is not an error, it is the normal case for a device
 * that reconnected or that had a long path.
 */
export function missedStart(playAtServerTime: number, serverNow: number, toleranceMs = 80): boolean {
  if (!Number.isFinite(playAtServerTime)) return false;
  return serverNow - playAtServerTime > toleranceMs;
}

/* --------------------------------------------------------------- buffering */

/**
 * Drift policy that is aware of buffering.
 *
 * Seeking a player that is already stalled does nothing useful — it resets the
 * buffer and makes the stall longer. While buffering, corrections are held; the
 * only useful action is to wait and then measure again. This is the most common
 * way naive sync implementations make things worse on a phone.
 */
export function driftActionBufferingAware(
  expectedMs: number,
  actualMs: number,
  buffering: boolean,
  policy: DriftPolicy = DEFAULT_DRIFT_POLICY,
): DriftAction {
  if (buffering) return { kind: 'hold' };
  return driftAction(expectedMs, actualMs, policy);
}

/* ------------------------------------------------------------- telemetry */

/**
 * Named, separate measurements. These are deliberately not collapsed into a
 * single "latency" number: they have different causes and different fixes, and
 * conflating them is how a sync problem gets misdiagnosed.
 */
export interface SyncMetrics {
  /** Send→receive time of the last command round trip, ms. */
  commandRttMs: number;
  /** Difference between this device's start and the scheduled instant, ms. */
  startOffsetMs: number | null;
  /** Current |expected − actual| playback drift, ms. */
  driftMs: number;
  /** Longest buffering episode observed, ms. */
  worstBufferMs: number;
  /** Time from reconnect to the first in-sync measurement, ms. */
  recoveryMs: number | null;
}

export const EMPTY_METRICS: SyncMetrics = {
  commandRttMs: 0,
  startOffsetMs: null,
  driftMs: 0,
  worstBufferMs: 0,
  recoveryMs: null,
};

/**
 * Classify drift for the UI indicator.
 *
 * Thresholds are for *reporting*, not for correction: correction uses the
 * drift policy's own deadband. Telling someone they are "in sync" when they are
 * 300 ms out would be dishonest, and 300 ms is plainly audible.
 */
export type SyncStatus =
  | 'idle'
  | 'synchronised'
  | 'slight-drift'
  | 'resynchronising'
  /** The local player cannot play: unembeddable video, decode failure, gone. */
  | 'failed';

/**
 * Classify the local player's position relative to the room.
 *
 * `failed` is part of this function rather than something a caller layers on
 * top, because "synchronised" is a claim about *audio*: a device whose provider
 * has errored has no audio to be synchronised. Reporting a drift figure for it
 * would describe a timeline nothing is playing on.
 */
export function syncStatus(driftMs: number, correcting: boolean, failed = false): SyncStatus {
  if (failed) return 'failed';
  if (correcting) return 'resynchronising';
  const magnitude = Math.abs(driftMs);
  if (magnitude <= 150) return 'synchronised';
  if (magnitude <= 500) return 'slight-drift';
  return 'resynchronising';
}
