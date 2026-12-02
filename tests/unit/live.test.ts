/**
 * Live-stream timing.
 *
 * The important assertions here are the *negative* ones: what the app refuses
 * to claim. A live foundation that pretends to support pausing, seeking or rate
 * correction would produce a UI full of buttons that quietly do nothing.
 */

import { describe, expect, it } from 'vitest';
import {
  NO_PROGRAM_DATE_TIME,
  canPauseLive,
  compareLivePosition,
  describeLiveWindow,
  liveEdgeTarget,
  liveLimitations,
  type ProgramDateTime,
} from '@shared/live';
import { Html5Provider, YouTubeProvider } from '@/sync/providers';

const range = (startMs: number, endMs: number) => ({ startMs, endMs });

describe('live window', () => {
  it('reports no window when the browser reports no seekable range', () => {
    const w = describeLiveWindow(null, 0);
    expect(w.range).toBeNull();
    // "I do not know" must not be reported as 0 ms behind the edge.
    expect(w.behindEdgeMs).toBeNull();
    expect(w.atEdge).toBe(false);
  });

  it('treats a live-only stream as having no window rather than a zero one', () => {
    // Browsers report start === end for a stream with no DVR at all.
    const w = describeLiveWindow(range(5_000, 5_000), 5_000);
    expect(w.windowMs).toBe(0);
    expect(w.atEdge).toBe(true);
    expect(w.canCatchUp).toBe(false);
  });

  it('measures distance behind the edge', () => {
    const w = describeLiveWindow(range(0, 60_000), 45_000);
    expect(w.behindEdgeMs).toBe(15_000);
    expect(w.atEdge).toBe(false);
    expect(w.canCatchUp).toBe(true);
  });

  it('clamps a position reported outside the window', () => {
    // A seek settling can briefly report a position past the edge. A negative
    // "behind the edge" would make the UI claim it is ahead of live.
    const w = describeLiveWindow(range(0, 60_000), 61_500);
    expect(w.behindEdgeMs).toBe(0);
    expect(w.atEdge).toBe(true);
  });

  it('ignores a reversed or non-finite range instead of computing nonsense', () => {
    expect(describeLiveWindow(range(60_000, 0), 0).range).toBeNull();
    expect(describeLiveWindow(range(0, Number.POSITIVE_INFINITY), 0).range).toBeNull();
  });

  it('seeks slightly behind the edge, not to it', () => {
    // Seeking exactly to the reported end usually lands past it by the time the
    // seek completes, and the player stalls waiting for data.
    const target = liveEdgeTarget(range(0, 60_000));
    expect(target).toBe(59_000);
    expect(target).toBeLessThan(60_000);
  });
});

describe('live limitations', () => {
  it('refuses to claim pause on a live-only stream', () => {
    const w = describeLiveWindow(range(5_000, 5_000), 5_000);
    expect(canPauseLive(w)).toBe(false);
    const limits = liveLimitations(w, { rate: true });
    expect(limits.pause).toBe(false);
    expect(limits.pauseReason).toMatch(/cannot be paused/i);
  });

  it('allows pause where there is a real DVR window', () => {
    const w = describeLiveWindow(range(0, 600_000), 500_000);
    expect(liveLimitations(w, { rate: true }).pause).toBe(true);
  });

  it('refuses rate correction on live media even when the player supports it', () => {
    // Rate-nudging rewrites the relationship to a moving edge; the correction
    // would fight the stream rather than the drift.
    const w = describeLiveWindow(range(0, 600_000), 500_000);
    const limits = liveLimitations(w, { rate: true });
    expect(limits.rateCorrection).toBe(false);
    expect(limits.rateReason).toMatch(/edge/i);
  });

  it('explains why seeking is unavailable instead of just disabling it', () => {
    const w = describeLiveWindow(range(1_000, 1_000), 1_000);
    const limits = liveLimitations(w, { rate: false });
    expect(limits.seekReason).toMatch(/live-only/i);
    // Every refused operation carries a non-empty reason, so the control can be
    // disabled *with* an explanation rather than silently doing nothing.
    const refusals = [
      { operation: 'seek', allowed: limits.seek, reason: limits.seekReason },
      { operation: 'rateCorrection', allowed: limits.rateCorrection, reason: limits.rateReason },
      { operation: 'pause', allowed: limits.pause, reason: limits.pauseReason },
    ];
    for (const { operation, allowed, reason } of refusals) {
      if (allowed) continue;
      expect(reason.length, `${operation} is refused but has no reason`).toBeGreaterThan(0);
    }
  });
});

describe('program date time', () => {
  it('is unavailable by default, and says why', () => {
    expect(NO_PROGRAM_DATE_TIME.available).toBe(false);
    if (!NO_PROGRAM_DATE_TIME.available) {
      expect(NO_PROGRAM_DATE_TIME.reason).toMatch(/program date time/i);
    }
  });

  it('aligns on content time when both devices have PDT', () => {
    const pdt = (base: number): ProgramDateTime => ({
      available: true,
      epochMsAt: (positionMs) => base + positionMs,
    });
    const w = describeLiveWindow(range(0, 60_000), 50_000);
    // Same content clock, so local is 4 s behind the reference in content time.
    const a = compareLivePosition({ window: w, currentMs: 50_000 }, { window: w, currentMs: 54_000, pdt: pdt(1_000_000) }, pdt(1_000_000));
    expect(a.confidence).toBe('content');
    expect(a.deltaMs).toBe(-4_000);
  });

  it('refuses to promise content alignment without PDT', () => {
    const w = describeLiveWindow(range(0, 60_000), 50_000);
    const r = compareLivePosition({ window: w, currentMs: 50_000 }, { window: w, currentMs: 50_000, pdt: NO_PROGRAM_DATE_TIME });
    // The weak comparison still happens, but it is labelled as weak.
    expect(r.confidence).toBe('edge-relative');
    expect(r.note).toMatch(/segment/i);
  });

  it('returns no comparison at all when neither device knows its window', () => {
    const empty = describeLiveWindow(null, 0);
    const r = compareLivePosition({ window: empty, currentMs: 0 }, { window: empty, currentMs: 0, pdt: NO_PROGRAM_DATE_TIME });
    expect(r.deltaMs).toBeNull();
    expect(r.confidence).toBe('none');
  });
});

describe('provider honesty about live timing', () => {
  it('YouTube reports no live window rather than a guessed one', () => {
    // Its IFrame API exposes duration and current time, not an edge. A computed
    // "window" from those would be a guess presented as a measurement.
    const provider = new YouTubeProvider({
      load: () => {},
      play: () => {},
      pause: () => {},
      seek: () => {},
      setRate: () => {},
      positionMs: () => 0,
      durationMs: () => 0,
      isPlaying: () => false,
      videoId: null,
      isReady: false,
    });
    expect(provider.liveWindow().range).toBeNull();
    expect(provider.liveWindow().behindEdgeMs).toBeNull();
  });

  it('HTML5 reports null when the element exposes no seekable range', () => {
    // jsdom has no real media element; this stub is the shape the browser gives
    // for a live stream that has not buffered a window yet.
    const element = {
      seekable: { length: 0, start: () => 0, end: () => 0 },
      currentTime: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLVideoElement;
    const provider = new Html5Provider(element, { live: true });
    expect(provider.liveWindow().range).toBeNull();
    expect(provider.capabilities.live).toBe(true);
  });
});
