/**
 * Wire protocol shared by the browser client and the room server.
 *
 * Every message is a JSON object with a discriminated `type`. The protocol is
 * additive-only: new message types may be introduced, existing field names and
 * semantics must not change without a PROTOCOL_VERSION bump.
 */

export const PROTOCOL_VERSION = 2;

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
  | { type: 'SEEK'; positionMs: number }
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
  cause: 'play' | 'pause' | 'seek' | 'track' | 'tick' | 'ended' | 'join' | 'next' | 'previous';
}

export type ServerMessage =
  | { type: 'WELCOME'; clientId: string; serverTime: number; protocol: number }
  | { type: 'PONG'; t0: number; serverTime: number }
  | { type: 'ROOM_STATE'; room: RoomSnapshot; you: { id: string; role: Role; hostToken: string | null } }
  | { type: 'PEER_LIST'; peers: Peer[] }
  | { type: 'SYNC'; frame: SyncFrame }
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
    case 'SEEK':
      return typeof msg.positionMs === 'number' && Number.isFinite(msg.positionMs) && msg.positionMs >= 0
        ? { type: 'SEEK', positionMs: Math.min(msg.positionMs, 24 * 60 * 60 * 1000) }
        : null;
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
    addedById: typeof it.addedById === 'string' ? it.addedById.slice(0, 48) : '',
    addedByName: typeof it.addedByName === 'string' ? clip(it.addedByName, 24) : '',
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
