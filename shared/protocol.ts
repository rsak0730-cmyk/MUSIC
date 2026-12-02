/**
 * Wire protocol shared by the browser client and the room server.
 *
 * Every message is a JSON object with a discriminated `type`. The protocol is
 * additive-only: new message types may be introduced, existing field names and
 * semantics must not change without a PROTOCOL_VERSION bump.
 */

export const PROTOCOL_VERSION = 3;

/* ------------------------------------------------------------------ domain */

export interface MediaItem {
  /** Client-generated stable id (nanoid-ish). */
  id: string;
  /** 11 character YouTube video id. */
  videoId: string;
  title: string;
  artist: string;
  /** Absolute https URL, or empty string when unknown. */
  thumbnail: string;
  /** Best-effort duration in ms; 0 when unknown. */
  durationMs: number;
  /**
   * A live stream rather than a finite item.
   *
   * Optional and defaults to false so every existing client keeps working: an
   * older client omits it, which reads as "not live", and that is exactly what
   * it would have assumed anyway. A live item is never drift-corrected by
   * seeking towards a scheduled position — its timeline moves with the encoder,
   * not with the room.
   */
  live?: boolean;
  addedById: string;
  addedByName: string;
}

export type Role = 'host' | 'member';

export interface Peer {
  id: string;
  name: string;
  role: Role;
  joinedAt: number;
  /** Round-trip time in ms as measured by the server from PING/PONG, -1 if unknown. */
  rttMs: number;
}

export interface NowPlaying {
  item: MediaItem;
  playing: boolean;
  /**
   * Playback position, in ms, at `anchorServerTime`. While `playing` the live
   * position is `positionMs + (serverNow - anchorServerTime)`, clamped to
   * `item.durationMs` when known.
   */
  positionMs: number;
  anchorServerTime: number;
  /** Monotonic per-room sequence, lets clients drop out-of-order sync frames. */
  seq: number;
}

export interface ChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  ts: number;
  system?: boolean;
}

export interface RoomSnapshot {
  code: string;
  hostId: string;
  createdAt: number;
  nowPlaying: NowPlaying | null;
  queue: MediaItem[];
  peers: Peer[];
  /** Last 60 messages, oldest first. */
  chat: ChatMessage[];
  /** Server clock at snapshot time. */
  serverTime: number;
}

/* ------------------------------------------------------- client -> server */

/* ------------------------------------------------- playback capabilities */

/**
 * What a provider can actually do. Explicit rather than assumed: YouTube cannot
 * follow every operation an <audio> element can, and the sync policy must know
 * that before it asks.
 */
export interface PlayerCapabilities {
  /** Precise seeking is supported. */
  seek: boolean;
  /** `playbackRate` can be adjusted for drift correction. Not all providers can. */
  rate: boolean;
  /** The provider can report a buffering/ready state at all. */
  bufferState: boolean;
  /** Media length is known up front (false for live). */
  duration: boolean;
  /** A live stream rather than a finite item. */
  live: boolean;
  /** Playback can be paused. False for true live edges. */
  pausable: boolean;
}

export const DEFAULT_CAPABILITIES: PlayerCapabilities = {
  seek: true,
  rate: true,
  bufferState: true,
  duration: true,
  live: false,
  pausable: true,
};

/** A device's report during the prepare barrier. */
export interface ReadyReport {
  /** Server-clock arrival estimate for this member's READY, null if guessed. */
  prepareMs: number | null;
}

/**
 * Lifecycle a room's playback goes through during a scheduled start.
 *
 *   idle      nothing loaded
 *   preparing host asked for a start; members are loading the item
 *   scheduled a commit exists and starts in the future
 *   playing   playback is running
 *   paused    paused at a known position
 *   stalled   playback is running but the server has no live members ready
 */
export type RoomPhase = 'idle' | 'preparing' | 'scheduled' | 'playing' | 'paused' | 'stalled';

export type ClientMessage =
  | { type: 'PING'; t0: number }
  | { type: 'CREATE_ROOM'; name: string; code?: string }
  | { type: 'JOIN_ROOM'; code: string; name: string }
  | { type: 'LEAVE_ROOM' }
  | { type: 'SET_NAME'; name: string }
  | { type: 'RESYNC' }
  | { type: 'PLAY_MEDIA'; item: MediaItem }
  | { type: 'PLAY_QUEUE_ITEM'; itemId: string }
  | { type: 'CONTROL'; action: 'play' | 'pause' | 'next' | 'previous' }
  | {
      type: 'SEEK';
      positionMs: number;
      /**
       * Sequence the client last applied. The server rejects a seek computed
       * against a timeline the room has already moved past, which is what
       * happens when two hosts-lookalikes (host + promoted host) act at once.
       */
      againstSeq?: number;
    }
  /** A device finished loading the prepared item and is ready to start. */
  | { type: 'READY'; prepareId: string; capabilities?: PlayerCapabilities }
  /** A device's player stalled or recovered; drives buffering-aware correction. */
  | { type: 'BUFFERING'; itemId: string; buffering: boolean }
  | { type: 'ENDED'; itemId: string }
  | { type: 'QUEUE_ADD'; item: MediaItem }
  | { type: 'QUEUE_REMOVE'; itemId: string }
  | { type: 'QUEUE_MOVE'; itemId: string; toIndex: number }
  | { type: 'QUEUE_CLEAR' }
  | { type: 'CHAT_SEND'; text: string }
  | { type: 'REACTION'; emoji: string }
  | { type: 'CLOSE_ROOM' };

/* ------------------------------------------------------- server -> client */

/** A room-state change that drives playback on every device. */
export interface SyncFrame {
  itemId: string;
  playing: boolean;
  positionMs: number;
  /** Server clock (epoch ms) when this frame was produced. */
  serverTime: number;
  seq: number;
  /** What triggered the frame — lets the UI explain corrections. */
  cause:
    | 'play'
    | 'pause'
    | 'seek'
    | 'track'
    | 'tick'
    | 'ended'
    | 'join'
    | 'next'
    | 'previous'
    /** Scheduled commit: every device starts at this server instant. */
    | 'commit';
  /**
   * Server-clock instant at which playback of `positionMs` begins.
   *
   * Present only on `commit` frames. Without it each device can only start
   * "when the message arrived", which differs per device by the whole network
   * path. With it, every device schedules against one shared instant and the
   * difference is its own clock error rather than its own latency.
   *
   * Devices that read the frame after this instant have missed the start; they
   * must seek to the current authoritative position instead of playing from
   * the beginning (see `positionAt`).
   */
  playAtServerTime?: number;
}

export type ServerMessage =
  | { type: 'WELCOME'; clientId: string; serverTime: number; protocol: number }
  | { type: 'PONG'; t0: number; serverTime: number }
  | { type: 'ROOM_STATE'; room: RoomSnapshot; you: { id: string; role: Role; hostToken: string | null } }
  | { type: 'PEER_LIST'; peers: Peer[] }
  | { type: 'SYNC'; frame: SyncFrame }
  /**
   * Prepare barrier. Every device must load `item` and answer READY before the
   * server commits a start time. `deadlineServerTime` bounds the wait: devices
   * that have not answered by then are treated as late and must catch up
   * instead of blocking the room.
   */
  | {
      type: 'PREPARE';
      prepareId: string;
      item: MediaItem;
      positionMs: number;
      /** How many members the barrier is waiting for right now. */
      expect: number;
      deadlineServerTime: number;
    }
  | { type: 'READY_PROGRESS'; prepareId: string; ready: number; expect: number }
  /** The barrier completed; `frame` carries `playAtServerTime`. */
  | { type: 'COMMIT'; frame: SyncFrame }
  | { type: 'BUFFER_STATE'; peerId: string; buffering: boolean; phase: RoomPhase }
  | { type: 'QUEUE_UPDATED'; queue: MediaItem[] }
  | { type: 'NOW_PLAYING'; nowPlaying: NowPlaying | null }
  | { type: 'CHAT'; message: ChatMessage }
  | { type: 'REACTION'; id: string; emoji: string; authorName: string; ts: number }
  | { type: 'HOST_CHANGED'; hostId: string; room: RoomSnapshot; hostToken: string }
  | { type: 'ROOM_CLOSED'; reason: 'host_closed' | 'empty' | 'expired' | 'server_shutdown' }
  | { type: 'ERROR'; code: ErrorCode; message: string };

export type ErrorCode =
  | 'bad_message'
  | 'room_not_found'
  | 'room_full'
  | 'already_in_room'
  | 'not_in_room'
  | 'not_host'
  | 'rate_limited'
  | 'invalid_code'
  | 'invalid_payload'
  | 'server_busy';

/* -------------------------------------------------------------- constants */

export const LIMITS = {
  roomCodeLength: { min: 4, max: 8 },
  roomCodePattern: /^[A-Z0-9]{4,8}$/,
  nameLength: { min: 1, max: 24 },
  chatLength: 240,
  queueLength: 100,
  roomCapacity: 32,
  chatHistory: 60,
  reactionEmojis: ['❤️', '🔥', '🎉', '😮', '😂', '🎧'] as const,
  rateLimit: { capacity: 40, refillPerSecond: 20 },
  maxFrameBytes: 16 * 1024,
  heartbeatMs: 25_000,
  roomIdleTtlMs: 6 * 60 * 60 * 1000,
} as const;

export const REACTION_EMOJIS: readonly string[] = LIMITS.reactionEmojis;

/* ------------------------------------------------------------- utilities */

/** Room codes avoid ambiguous glyphs (0/O, 1/I/L) so they are readable aloud. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(random: () => number = Math.random, length = 6): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function normaliseRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]/g, '');
}

export function isValidRoomCode(code: string): boolean {
  return LIMITS.roomCodePattern.test(code);
}

export function isValidName(raw: string): boolean {
  const name = raw.trim();
  return name.length >= LIMITS.nameLength.min && name.length <= LIMITS.nameLength.max;
}

export function isSafeText(raw: string, max: number): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  return text.length > 0 && text.length <= max;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

export function isYouTubeId(id: string): boolean {
  return YOUTUBE_ID.test(id);
}

export interface ParsedVideo {
  videoId: string;
  title?: string;
  thumbnail: string;
}

/**
 * Accepts a bare video id, youtu.be/ID, watch?v=ID, /embed/ID, /shorts/ID,
 * with or without extra query parameters.
 */
export function parseYouTubeUrl(input: string): ParsedVideo | null {
  const raw = input.trim();
  if (!raw) return null;
  if (isYouTubeId(raw)) return { videoId: raw, thumbnail: thumb(raw) };

  let url: URL;
  try {
    url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  let id: string | null = null;

  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'v') id = parts[1] ?? null;
    }
  }
  if (!id || !isYouTubeId(id)) return null;
  return { videoId: id, thumbnail: thumb(id) };
}

export function thumb(videoId: string, quality: 'default' | 'hq' | 'maxres' = 'hq'): string {
  return `https://i.ytimg.com/vi/${videoId}/${quality}default.jpg`;
}

/* --------------------------------------------------------------- parsing */

/** Narrowing helper: JSON → ClientMessage with structural validation. */
/**
 * Capabilities arrive from an untrusted device, so each flag is read as a
 * strict boolean rather than trusted. A device claiming `rate: true` when its
 * provider cannot change rate would make the drift policy issue commands that
 * silently do nothing.
 */
export function parseCapabilities(raw: unknown): PlayerCapabilities | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const source = raw as Record<string, unknown>;
  const flag = (key: keyof PlayerCapabilities): boolean => source[key] === true;
  return {
    seek: flag('seek'),
    rate: flag('rate'),
    bufferState: flag('bufferState'),
    duration: flag('duration'),
    live: flag('live'),
    pausable: flag('pausable'),
  };
}

/* --------------------------------------------------------------- limits */

/** Upper bound on the prepare barrier. Beyond this the room starts without them. */
export const PREPARE = {
  /** How long members get to answer READY before the room starts without them. */
  readyTimeoutMs: 6_000,
  /** Minimum lead between commit and the scheduled start instant. */
  minLeadMs: 350,
  /** How far ahead of "now" a commit is scheduled, on top of measured RTT. */
  baseLeadMs: 600,
  /** Ceiling so a pathological RTT cannot delay a start absurdly. */
  maxLeadMs: 3_000,
} as const;

export function parseClientMessage(raw: unknown): ClientMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const msg = raw as Record<string, unknown>;
  if (typeof msg.type !== 'string') return null;

  switch (msg.type) {
    case 'PING':
      return typeof msg.t0 === 'number' ? { type: 'PING', t0: msg.t0 } : null;
    case 'CREATE_ROOM':
      if (typeof msg.name !== 'string') return null;
      if (msg.code !== undefined && typeof msg.code !== 'string') return null;
      return { type: 'CREATE_ROOM', name: msg.name, ...(msg.code ? { code: msg.code } : {}) };
    case 'JOIN_ROOM':
      return typeof msg.code === 'string' && typeof msg.name === 'string'
        ? { type: 'JOIN_ROOM', code: msg.code, name: msg.name }
        : null;
    case 'LEAVE_ROOM':
      return { type: 'LEAVE_ROOM' };
    case 'RESYNC':
      return { type: 'RESYNC' };
    case 'SET_NAME':
      return typeof msg.name === 'string' ? { type: 'SET_NAME', name: msg.name } : null;
    case 'PLAY_MEDIA': {
      const item = parseMediaItem(msg.item);
      return item ? { type: 'PLAY_MEDIA', item } : null;
    }
    case 'PLAY_QUEUE_ITEM':
      return typeof msg.itemId === 'string' ? { type: 'PLAY_QUEUE_ITEM', itemId: msg.itemId } : null;
    case 'CONTROL':
      return msg.action === 'play' || msg.action === 'pause' || msg.action === 'next' || msg.action === 'previous'
        ? { type: 'CONTROL', action: msg.action }
        : null;
    case 'SEEK': {
      if (typeof msg.positionMs !== 'number' || !Number.isFinite(msg.positionMs) || msg.positionMs < 0) {
        return null;
      }
      const againstSeq =
        typeof msg.againstSeq === 'number' && Number.isInteger(msg.againstSeq) && msg.againstSeq >= 0
          ? msg.againstSeq
          : undefined;
      return {
        type: 'SEEK',
        positionMs: Math.min(msg.positionMs, 24 * 60 * 60 * 1000),
        ...(againstSeq === undefined ? {} : { againstSeq }),
      };
    }

    case 'READY': {
      if (typeof msg.prepareId !== 'string' || !msg.prepareId) return null;
      const capabilities = parseCapabilities(msg.capabilities);
      return {
        type: 'READY',
        prepareId: msg.prepareId.slice(0, 64),
        ...(capabilities ? { capabilities } : {}),
      };
    }

    case 'BUFFERING': {
      if (typeof msg.itemId !== 'string' || typeof msg.buffering !== 'boolean') return null;
      return { type: 'BUFFERING', itemId: msg.itemId, buffering: msg.buffering };
    }
    case 'ENDED':
      return typeof msg.itemId === 'string' ? { type: 'ENDED', itemId: msg.itemId } : null;
    case 'QUEUE_ADD': {
      const item = parseMediaItem(msg.item);
      return item ? { type: 'QUEUE_ADD', item } : null;
    }
    case 'QUEUE_REMOVE':
      return typeof msg.itemId === 'string' ? { type: 'QUEUE_REMOVE', itemId: msg.itemId } : null;
    case 'QUEUE_MOVE':
      return typeof msg.itemId === 'string' && Number.isInteger(msg.toIndex)
        ? { type: 'QUEUE_MOVE', itemId: msg.itemId, toIndex: msg.toIndex as number }
        : null;
    case 'QUEUE_CLEAR':
      return { type: 'QUEUE_CLEAR' };
    case 'CHAT_SEND':
      return typeof msg.text === 'string' ? { type: 'CHAT_SEND', text: msg.text } : null;
    case 'REACTION':
      return typeof msg.emoji === 'string' ? { type: 'REACTION', emoji: msg.emoji } : null;
    case 'CLOSE_ROOM':
      return { type: 'CLOSE_ROOM' };
    default:
      return null;
  }
}

export function parseMediaItem(raw: unknown): MediaItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const it = raw as Record<string, unknown>;
  if (typeof it.videoId !== 'string' || !isYouTubeId(it.videoId)) return null;
  return {
    id: typeof it.id === 'string' && it.id ? it.id.slice(0, 48) : `m_${it.videoId}`,
    videoId: it.videoId,
    title: clip(typeof it.title === 'string' ? it.title : 'Unknown title', 160),
    artist: clip(typeof it.artist === 'string' ? it.artist : 'Unknown artist', 120),
    thumbnail: typeof it.thumbnail === 'string' && /^https:\/\//.test(it.thumbnail)
      ? it.thumbnail.slice(0, 512)
      : thumb(it.videoId),
    durationMs:
      typeof it.durationMs === 'number' && Number.isFinite(it.durationMs) && it.durationMs > 0
        ? Math.min(it.durationMs, 24 * 60 * 60 * 1000)
        : 0,
    // Only ever set when the sender actually said so. An absent flag means "not
    // live" for every client that predates it.
    ...(it.live === true ? { live: true } : {}),
    addedById: typeof it.addedById === 'string' ? it.addedById.slice(0, 48) : '',
    addedByName: typeof it.addedByName === 'string' ? clip(it.addedByName, 24) : '',
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
