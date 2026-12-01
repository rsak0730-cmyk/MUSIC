// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRIFT_POLICY,
  bestEstimate,
  compensateLatency,
  driftAction,
  estimateClockOffset,
  isNewerFrame,
  positionAt,
  seekAllowed,
} from '@shared/sync';
import type { NowPlaying } from '@shared/protocol';

const np = (over: Partial<NowPlaying> = {}): NowPlaying => ({
  item: {
    id: 't1',
    videoId: 'dQw4w9WgXcQ',
    title: 'T',
    artist: 'A',
    thumbnail: '',
    durationMs: 200_000,
    addedById: 'u1',
    addedByName: 'Ada',
  },
  playing: true,
  positionMs: 10_000,
  anchorServerTime: 1_000,
  seq: 1,
  ...over,
});

describe('clock estimation', () => {
  it('places the server clock at the midpoint of the round trip', () => {
    // Sent at 0, reply says server=10_000, received at 200 → one-way ≈ 100.
    expect(estimateClockOffset(0, 10_000, 200)).toEqual({ offsetMs: 10_000 + 100 - 200, rttMs: 200 });
  });

  it('handles a zero-length round trip', () => {
    expect(estimateClockOffset(500, 2_000, 500)).toEqual({ offsetMs: 1_500, rttMs: 0 });
  });

  it('keeps the lowest-RTT sample', () => {
    const slow = { offsetMs: 100, rttMs: 400 };
    const fast = { offsetMs: 120, rttMs: 90 };
    expect(bestEstimate([slow], fast)).toBe(fast);
    expect(bestEstimate([fast], slow)).toBe(fast);
    expect(bestEstimate([], fast)).toBe(fast);
  });
});

describe('positionAt', () => {
  it('advances while playing', () => {
    expect(positionAt(np(), 3_000)).toBe(12_000);
  });

  it('is frozen while paused', () => {
    expect(positionAt(np({ playing: false }), 99_000)).toBe(10_000);
  });

  it('clamps at zero and at the track duration', () => {
    expect(positionAt(np({ positionMs: 100 }), 500)).toBe(0);
    expect(positionAt(np({ positionMs: 199_000 }), 999_999)).toBe(200_000);
  });

  it('does not clamp when duration is unknown', () => {
    const unknown = np({ item: { ...np().item, durationMs: 0 }, positionMs: 0 });
    expect(positionAt(unknown, 1_000_000)).toBe(999_000);
  });
});

describe('driftAction', () => {
  it('holds inside the deadband', () => {
    expect(driftAction(1_000, 1_100).kind).toBe('hold');
    expect(driftAction(1_100, 1_000).kind).toBe('hold');
    expect(driftAction(1_000, 1_000).kind).toBe('hold');
  });

  it('nudges playback rate for small errors', () => {
    const action = driftAction(1_300, 1_000);
    expect(action.kind).toBe('nudge');
    if (action.kind === 'nudge') {
      expect(action.rate).toBeGreaterThan(1);
      expect(action.rate).toBeLessThanOrEqual(1 + DEFAULT_DRIFT_POLICY.maxRateDelta);
    }
  });

  it('slows down when ahead of the room', () => {
    const action = driftAction(1_000, 1_300);
    if (action.kind !== 'nudge') throw new Error('expected nudge');
    expect(action.rate).toBeLessThan(1);
  });

  it('seeks when the gap is too large to nudge', () => {
    const action = driftAction(30_000, 1_000);
    expect(action).toMatchObject({ kind: 'seek', toMs: 30_000 });
  });

  it('is symmetric in magnitude around the deadband', () => {
    expect(driftAction(1_000, 1_000 - 119).kind).toBe('hold');
    expect(driftAction(1_000, 1_000 + 121).kind).toBe('nudge');
    expect(driftAction(1_000, 1_000 - 121).kind).toBe('nudge');
    expect(driftAction(1_000, 1_000 + 599).kind).toBe('nudge');
    expect(driftAction(1_000, 1_000 + 600).kind).toBe('seek');
  });

  it('never returns NaN rates for non-finite input', () => {
    expect(driftAction(Number.NaN, 0).kind).toBe('hold');
  });

  it('never seeks to a negative position', () => {
    const action = driftAction(-500, 900);
    expect(action.kind).toBe('seek');
    if (action.kind === 'seek') expect(action.toMs).toBe(0);
  });
});

describe('guards', () => {
  it('rate-limits hard seeks', () => {
    expect(seekAllowed(1_000, 2_000)).toBe(false);
    expect(seekAllowed(1_000, 3_500)).toBe(true);
    expect(seekAllowed(1_000, 1_000, 2_500, true)).toBe(true);
  });

  it('only accepts newer frames', () => {
    expect(isNewerFrame(2, 1)).toBe(true);
    expect(isNewerFrame(1, 1)).toBe(false);
    expect(isNewerFrame(0, 5)).toBe(false);
  });

  it('compensates for one-way latency but not infinitely', () => {
    expect(compensateLatency(1_000, 80)).toBe(1_080);
    expect(compensateLatency(1_000, 9_999)).toBe(3_000);
    expect(compensateLatency(1_000, -50)).toBe(1_000);
  });
});
