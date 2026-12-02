/**
 * Live-stream timing, kept deliberately separate from VOD synchronisation.
 *
 * The two are not the same problem and sharing code between them produces
 * something wrong for both. A VOD item has a fixed timeline: position plus
 * elapsed time, corrected towards an authoritative instant. A live stream has a
 * *moving* edge that the server does not control, a window behind that edge that
 * varies per stream, and — if the stream carries program date time (PDT) —
 * an external clock the room can align to instead of to the wall clock.
 *
 * What this module does NOT do, because no browser API exposes it:
 *   - it cannot create a live edge the encoder is not producing;
 *   - it cannot extend a DVR window the stream does not have;
 *   - it cannot read PDT from an HTML5 media element (the element exposes
 *     `seekable`, and for HLS with PDT the browser's timeline may or may not be
 *     PDT-aligned — it is not queryable);
 *   - it cannot make a live stream pausable.
 *
 * Everything below is arithmetic over values a provider *can* supply, so that
 * the app can behave sensibly when they are available and degrade honestly when
 * they are not.
 */

export interface SeekableRange {
  /** Earliest moment in the window, in the player's own timeline, ms. */
  startMs: number;
  /** Latest moment (the live edge as this browser sees it), ms. */
  endMs: number;
}

/** A live stream's state, as far as the browser will tell us. */
export interface LiveWindow {
  /** Null when the browser reports no seekable range at all. */
  range: SeekableRange | null;
  /** True when the player is at (within `edgeToleranceMs` of) the edge. */
  atEdge: boolean;
  /** How far behind the edge the player is, ms. Null without a range. */
  behindEdgeMs: number | null;
  /** Length of the DVR window, ms. Null without a range. */
  windowMs: number | null;
  /** True when the window is short enough that catching up is worth offering. */
  canCatchUp: boolean;
}

/** How close to the edge counts as "live". */
export const LIVE_EDGE_TOLERANCE_MS = 2_000;
/** Below this, there is effectively no DVR: only the edge is reachable. */
export const MIN_DVR_WINDOW_MS = 10_000;

/**
 * Classify a live player's position.
 *
 * `null` inputs are not errors. A browser with a live stream sometimes reports
 * `seekable.length === 0` during startup, and a live item whose duration is
 * infinite has no meaningful end in the VOD sense. Returning nulls rather than
 * zeros keeps "I do not know" distinct from "at the start".
 */
export function describeLiveWindow(
  range: SeekableRange | null,
  currentMs: number,
  edgeToleranceMs = LIVE_EDGE_TOLERANCE_MS,
): LiveWindow {
  if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs) || range.endMs < range.startMs) {
    return { range: null, atEdge: false, behindEdgeMs: null, windowMs: null, canCatchUp: false };
  }
  const windowMs = Math.max(0, range.endMs - range.startMs);
  // Clamp: a player can briefly report a position outside its own seekable
  // range while a seek is settling, and a negative "behind edge" is nonsense.
  const behindEdgeMs = Math.max(0, range.endMs - currentMs);
  return {
    range,
    atEdge: behindEdgeMs <= edgeToleranceMs,
    behindEdgeMs,
    windowMs,
    canCatchUp: windowMs >= MIN_DVR_WINDOW_MS && behindEdgeMs > edgeToleranceMs,
  };
}

/**
 * Where to seek to reach the live edge.
 *
 * Deliberately a little behind the reported end: seeking exactly to `endMs` on
 * a live stream usually lands beyond it by the time the seek completes, and the
 * player stalls while it waits for data that does not exist yet.
 */
export const LIVE_EDGE_MARGIN_MS = 1_000;

export function liveEdgeTarget(range: SeekableRange, marginMs = LIVE_EDGE_MARGIN_MS): number {
  return Math.max(range.startMs, range.endMs - Math.max(0, marginMs));
}

/**
 * Whether a live item may be paused.
 *
 * A true live edge cannot pause — there is nothing to pause *to*. A stream with
 * DVR can, because the player can hold position inside the window. The truthful
 * answer depends on the window, not on the provider's marketing.
 */
export function canPauseLive(window: LiveWindow): boolean {
  return window.windowMs !== null && window.windowMs >= MIN_DVR_WINDOW_MS;
}

/**
 * The operations this app will not pretend to support on live media.
 *
 * Returned as data rather than thrown so the UI can disable controls with a
 * reason, instead of a button that silently does nothing.
 */
export interface LiveLimitations {
  seek: boolean;
  seekReason: string;
  rateCorrection: boolean;
  rateReason: string;
  pause: boolean;
  pauseReason: string;
}

export function liveLimitations(window: LiveWindow, capabilities: { rate: boolean }): LiveLimitations {
  const hasDvr = window.windowMs !== null && window.windowMs >= MIN_DVR_WINDOW_MS;
  return {
    // Seeking is only meaningful inside the window, and a window can be empty.
    seek: window.range !== null,
    seekReason: window.range === null
      ? 'This stream does not report a seekable range.'
      : hasDvr
        ? ''
        : 'This stream is live-only; there is nothing behind the edge to seek to.',
    // Rate correction is refused on live media even where the provider supports
    // it: nudging playback rate rewrites the relationship to a moving edge, and
    // the correction would fight the stream rather than the drift.
    rateCorrection: false,
    rateReason: capabilities.rate
      ? 'Live streams are kept at the edge rather than rate-corrected.'
      : 'This player does not support playback rate changes.',
    pause: hasDvr,
    pauseReason: hasDvr ? '' : 'This stream is live-only and cannot be paused.',
  };
}

/**
 * Program Date Time, when a source can supply it.
 *
 * PDT is the broadcast timestamp for a given position in a live stream. When it
 * is available, two devices can agree on *content time* without either one
 * trusting its own wall clock — which is strictly better than the NTP-style
 * estimate used for VOD, because it does not depend on network symmetry.
 *
 * `available: false` is the case for every browser-native source this app can
 * reach today. It is modelled explicitly so that a future provider that does
 * expose PDT — an HLS manifest parsed in a worker, say — can be plugged in
 * without changing the room protocol.
 */
export type ProgramDateTime =
  | { available: true; /** Content time at the given position. */ epochMsAt: (positionMs: number) => number }
  | { available: false; reason: string };

export const NO_PROGRAM_DATE_TIME: ProgramDateTime = {
  available: false,
  reason: 'The player does not expose program date time for this stream.',
};

/**
 * Compare two devices' live positions as offsets from *content* time.
 *
 * Without PDT there is no shared content clock, so this compares distance from
 * each device's own view of the edge. That is a weaker guarantee: two devices
 * can both be "at the edge" while their edges differ by a segment. The result
 * says so through `confidence`, rather than presenting a weak measurement as a
 * strong one.
 */
export type LiveAlignment = {
  /** Positive: the local device is ahead of the reference in content time. */
  deltaMs: number | null;
  confidence: 'content' | 'edge-relative' | 'none';
  note: string;
};

export function compareLivePosition(
  local: { window: LiveWindow; currentMs: number },
  reference: { window: LiveWindow; currentMs: number; pdt: ProgramDateTime },
  localPdt: ProgramDateTime = NO_PROGRAM_DATE_TIME,
): LiveAlignment {
  if (localPdt.available && reference.pdt.available) {
    return {
      deltaMs: localPdt.epochMsAt(local.currentMs) - reference.pdt.epochMsAt(reference.currentMs),
      confidence: 'content',
      note: 'Aligned on program date time.',
    };
  }
  if (local.window.behindEdgeMs === null || reference.window.behindEdgeMs === null) {
    return { deltaMs: null, confidence: 'none', note: 'Neither device reports a seekable range.' };
  }
  return {
    deltaMs: reference.window.behindEdgeMs - local.window.behindEdgeMs,
    confidence: 'edge-relative',
    note: 'Aligned by distance from each device\'s own live edge; the edges may differ by a segment.',
  };
}
