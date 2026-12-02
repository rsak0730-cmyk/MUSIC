/**
 * Player store.
 *
 * A single source of truth for "what is playing" that outlives any one view —
 * navigating Home -> Library -> Rooms never tears down the player. The actual
 * browser playback lives behind `PlayerBridge` (see `playerBridge.ts`), so this
 * store is pure state + deterministic reducers and can be unit tested without
 * a DOM or a network.
 *
 * Two modes coexist and never pretend to be each other:
 *  - `solo`  : this device controls playback (YouTube iframe API).
 *  - `room`  : a room host controls playback; the local player follows the sync
 *              frame and the transport is read-only for non-hosts.
 */

import { createContext, useContext, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import type { TrackDto } from '@/lib/api';

export type RepeatMode = 'off' | 'all' | 'one';
export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error' | 'unavailable';

export interface QueueItem extends TrackDto {
  /** Distinguishes the same track queued from different shelves. */
  queueId: string;
}

export interface PlayerState {
  queue: QueueItem[];
  index: number;
  status: PlaybackStatus;
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Seed order so shuffle-off restores the original sequence. */
  order: string[];
  mode: 'solo' | 'room';
  error: string | null;
  /** Set when the provider reports the track as unplayable (age/region/owner). */
  unavailableReason: string | null;
}

export type PlayerAction =
  | { type: 'playQueue'; items: TrackDto[]; startIndex?: number; source?: string }
  | { type: 'playNow'; track: TrackDto }
  | { type: 'next'; auto?: boolean }
  | { type: 'prev' }
  | { type: 'jump'; index: number }
  | { type: 'remove'; queueId: string }
  | { type: 'clear' }
  | { type: 'status'; status: PlaybackStatus }
  | { type: 'progress'; positionMs: number; durationMs?: number; bufferedMs?: number }
  | { type: 'volume'; volume: number }
  | { type: 'mute'; muted: boolean }
  | { type: 'shuffle'; enabled: boolean }
  | { type: 'repeat'; mode: RepeatMode }
  | { type: 'mode'; mode: 'solo' | 'room' }
  | { type: 'error'; message: string; unavailable?: string | null }
  | { type: 'restore'; state: Partial<PlayerState> };

let queueSeq = 0;
export const makeQueueItem = (track: TrackDto): QueueItem => ({ ...track, queueId: `q${++queueSeq}` });

export const INITIAL_PLAYER: PlayerState = {
  queue: [],
  index: -1,
  status: 'idle',
  positionMs: 0,
  durationMs: 0,
  bufferedMs: 0,
  volume: 0.8,
  muted: false,
  shuffle: false,
  repeat: 'off',
  order: [],
  mode: 'solo',
  error: null,
  unavailableReason: null,
};

/** Fisher-Yates with an injected RNG so tests are deterministic. */
export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Next index respecting repeat and shuffle. Returns -1 to stop. */
export function nextIndex(state: PlayerState, random: () => number = Math.random): number {
  if (state.queue.length === 0) return -1;
  if (state.repeat === 'one') return state.index;
  if (state.shuffle) {
    if (state.queue.length === 1) return state.repeat === 'all' ? 0 : -1;
    // Bounded: a bad RNG (or 1-element luck) must never spin the main thread.
    for (let attempt = 0; attempt < 24; attempt++) {
      const candidate = Math.floor(random() * state.queue.length);
      if (candidate !== state.index) return candidate;
    }
    // Deterministic fallback preserves "shuffle, never the same track twice".
    return (state.index + 1) % state.queue.length;
  }
  const last = state.queue.length - 1;
  if (state.index < last) return state.index + 1;
  return state.repeat === 'all' ? 0 : -1;
}

export function prevIndex(state: PlayerState): number {
  if (state.queue.length === 0) return -1;
  // Standard behaviour: restart the track if we are past the first seconds.
  if (state.positionMs > 3000) return state.index;
  if (state.index > 0) return state.index - 1;
  return state.repeat === 'all' ? state.queue.length - 1 : 0;
}

export function playerReducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case 'playQueue': {
      if (action.items.length === 0) return state;
      const items = action.items.map(makeQueueItem);
      const start = Math.max(0, Math.min(action.startIndex ?? 0, items.length - 1));
      return {
        ...state,
        queue: items,
        index: start,
        order: items.map((i) => i.queueId),
        status: 'loading',
        positionMs: 0,
        durationMs: items[start]!.durationMs,
        error: null,
        unavailableReason: null,
        // A queue from the room keeps the player in room mode. Forcing 'solo'
        // here used to undo the mode a join had just set, so the player stopped
        // labelling itself as a listening room the moment the room's track was
        // mirrored into it.
        mode: action.source === 'room' ? 'room' : 'solo',
      };
    }
    case 'playNow': {
      const item = makeQueueItem(action.track);
      const existing = state.queue.findIndex((q) => q.providerTrackId === action.track.providerTrackId);
      if (existing >= 0) {
        return {
          ...state,
          index: existing,
          status: 'loading',
          positionMs: 0,
          error: null,
          unavailableReason: null,
          mode: 'solo',
        };
      }
      const queue = [...state.queue, item];
      return {
        ...state,
        queue,
        index: queue.length - 1,
        order: queue.map((i) => i.queueId),
        status: 'loading',
        positionMs: 0,
        durationMs: item.durationMs,
        error: null,
        unavailableReason: null,
        mode: 'solo',
      };
    }
    case 'next': {
      const target = nextIndex(state);
      if (target < 0 || target === state.index) {
        if (state.repeat === 'one') return { ...state, positionMs: 0, status: 'loading' };
        return { ...state, status: 'ended', positionMs: state.durationMs };
      }
      return {
        ...state,
        index: target,
        status: 'loading',
        positionMs: 0,
        durationMs: state.queue[target]?.durationMs ?? 0,
        error: null,
        unavailableReason: null,
      };
    }
    case 'prev': {
      const target = prevIndex(state);
      if (target < 0) return state;
      if (target === state.index) return { ...state, positionMs: 0, status: 'loading' };
      return {
        ...state,
        index: target,
        status: 'loading',
        positionMs: 0,
        durationMs: state.queue[target]?.durationMs ?? 0,
        error: null,
        unavailableReason: null,
      };
    }
    case 'jump': {
      if (action.index < 0 || action.index >= state.queue.length) return state;
      return {
        ...state,
        index: action.index,
        status: 'loading',
        positionMs: 0,
        durationMs: state.queue[action.index]?.durationMs ?? 0,
        error: null,
        unavailableReason: null,
      };
    }
    case 'remove': {
      const idx = state.queue.findIndex((q) => q.queueId === action.queueId);
      if (idx < 0) return state;
      const queue = state.queue.filter((q) => q.queueId !== action.queueId);
      if (queue.length === 0) return { ...INITIAL_PLAYER, volume: state.volume, muted: state.muted };
      const index = idx < state.index ? state.index - 1 : idx === state.index ? Math.min(state.index, queue.length - 1) : state.index;
      return {
        ...state,
        queue,
        index,
        order: state.order.filter((id) => id !== action.queueId),
        status: idx === state.index ? 'loading' : state.status,
      };
    }
    case 'clear':
      return { ...INITIAL_PLAYER, volume: state.volume, muted: state.muted };
    case 'status':
      return { ...state, status: action.status };
    case 'progress':
      return {
        ...state,
        positionMs: Math.max(0, action.positionMs),
        ...(action.durationMs && action.durationMs > 0 ? { durationMs: action.durationMs } : {}),
        ...(action.bufferedMs !== undefined ? { bufferedMs: Math.max(0, action.bufferedMs) } : {}),
      };
    case 'volume':
      // Dragging to zero mutes; dragging up from zero only unmutes if it was the
      // zero-drag that caused the mute (an explicit mute survives a volume change).
      return {
        ...state,
        volume: Math.min(1, Math.max(0, action.volume)),
        muted: action.volume === 0 ? true : state.muted && state.volume === 0 ? false : state.muted,
      };
    case 'mute':
      return { ...state, muted: action.muted };
    case 'shuffle':
      return {
        ...state,
        shuffle: action.enabled,
        order: action.enabled
          ? shuffled(state.queue.map((q) => q.queueId))
          : state.queue.map((q) => q.queueId),
      };
    case 'repeat':
      return { ...state, repeat: action.mode };
    case 'mode':
      return { ...state, mode: action.mode };
    case 'error':
      return { ...state, status: 'error', error: action.message, unavailableReason: action.unavailable ?? null };
    case 'restore':
      return { ...state, ...action.state };
    default:
      return state;
  }
}

/** The track currently selected, or null. */
export const currentTrack = (state: PlayerState): QueueItem | null =>
  state.index >= 0 && state.index < state.queue.length ? state.queue[state.index]! : null;

interface PlayerContextValue {
  state: PlayerState;
  dispatch: Dispatch<PlayerAction>;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children, initial }: { children: ReactNode; initial?: Partial<PlayerState> }): React.JSX.Element {
  const [state, dispatch] = useReducer(playerReducer, { ...INITIAL_PLAYER, ...initial });
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}
