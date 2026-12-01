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
