/**
 * Pure room domain. No sockets, no timers, no global state — the transport in
 * `server/index.ts` owns all I/O so this file can be tested exhaustively.
 */

import {
  LIMITS,
  PREPARE,
  isValidName,
  isSafeText,
  type ChatMessage,
  type ErrorCode,
  type MediaItem,
  type Peer,
  type PlayerCapabilities,
  type RoomPhase,
  type RoomSnapshot,
  type SyncFrame,
  type NowPlaying,
} from '../shared/protocol.ts';
import { clamp, positionAt, scheduleLead } from '../shared/sync.ts';

export interface RoomDeps {
  now: () => number;
  /** Opaque secret proving host authority for a room. */
  token: () => string;
  id?: () => string;
}

export interface MemberInput {
  id: string;
  name: string;
}

export type Result<T = void> =
  | ({ ok: true } & (T extends void ? { value?: undefined } : { value: T }))
  | { ok: false; code: ErrorCode };

const ok = <T>(value?: T): Result<T> => ({ ok: true, value } as Result<T>);
const fail = (code: ErrorCode): Result<never> => ({ ok: false, code });

export interface LeaveOutcome {
  /** Everyone still connected, excluding the peer that left. */
  remaining: Peer[];
  roomClosed: boolean;
  /** Present when the host left and a member was promoted. */
  migrated: { peerId: string; hostToken: string } | null;
}

/**
 * A prepare/ready/commit barrier in flight.
 *
 * The barrier is what turns "everyone start now" into "everyone start at the
 * same instant". The host's request opens it, each device answers READY once its
 * player has actually loaded the media, and only then does the room pick a
 * start time far enough in the future for the slowest device to receive it.
 */
interface PendingPrepare {
  prepareId: string;
  item: MediaItem;
  positionMs: number;
  /** Members that have answered READY. */
  ready: Set<string>;
  /** Members the barrier was opened for; late joiners are not added. */
  expect: number;
  openedAt: number;
  deadline: number;
  cause: SyncFrame['cause'];
}

export class Room {
  readonly code: string;
  hostId: string;
  hostToken: string;
  readonly createdAt: number;
  private readonly deps: RoomDeps;
  private readonly peers = new Map<string, Peer>();
  private queue: MediaItem[] = [];
  private history: MediaItem[] = [];
  private messages: ChatMessage[] = [];
  private nowPlaying: NowPlaying | null = null;
  private seq = 0;
  /**
   * An in-flight prepare barrier, or null. At most one exists: a second start
   * request while one is open replaces it, so a host tapping twice cannot leave
   * two barriers racing to commit.
   */
  private pending: PendingPrepare | null = null;
  /** Members whose player is currently stalled, by peer id. Drives the phase. */
  private readonly buffering = new Set<string>();
  /** Capabilities each member last advertised, by peer id. */
  private readonly capabilities = new Map<string, PlayerCapabilities>();
  private lastActivity: number;
  private readonly chatCounter = { n: 0 };

  constructor(code: string, host: MemberInput, deps: RoomDeps) {
    this.code = code;
    this.deps = deps;
    this.hostId = host.id;
    this.hostToken = deps.token();
    this.createdAt = deps.now();
    this.lastActivity = this.createdAt;
    this.peers.set(host.id, {
      id: host.id,
      name: sanitiseName(host.name),
      role: 'host',
      joinedAt: this.createdAt,
      rttMs: -1,
    });
  }

  /* ------------------------------------------------------------- queries */

  get size(): number {
    return this.peers.size;
  }

  get isFull(): boolean {
    return this.peers.size >= LIMITS.roomCapacity;
  }

  get isEmpty(): boolean {
    return this.peers.size === 0;
  }

  get idleSince(): number {
    return this.lastActivity;
  }

  get hostName(): string {
    return this.peers.get(this.hostId)?.name ?? 'Host';
  }

  peer(id: string): Peer | undefined {
    return this.peers.get(id);
  }

  peerList(): Peer[] {
    return [...this.peers.values()].sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  }

  isHost(peerId: string): boolean {
    return peerId === this.hostId;
  }

  ownsToken(peerId: string, token: string | null): boolean {
    return peerId === this.hostId && token !== null && token === this.hostToken;
  }

  currentPosition(): number {
    return this.nowPlaying ? positionAt(this.nowPlaying, this.deps.now()) : 0;
  }

  snapshot(): RoomSnapshot {
    return {
      code: this.code,
      hostId: this.hostId,
      createdAt: this.createdAt,
      nowPlaying: this.nowPlaying ? { ...this.nowPlaying } : null,
      queue: [...this.queue],
      peers: this.peerList(),
      chat: [...this.messages],
      serverTime: this.deps.now(),
    };
  }

  /** Frame representing the current playback truth. */
  frame(cause: SyncFrame['cause']): SyncFrame | null {
    if (!this.nowPlaying) return null;
    const now = this.deps.now();
    const position = positionAt(this.nowPlaying, now);
    // Re-anchor so the wire frame is compact and clients do not recompute rate.
    return {
      itemId: this.nowPlaying.item.id,
      playing: this.nowPlaying.playing,
      positionMs: position,
      serverTime: now,
      seq: ++this.seq,
      cause,
    };
  }

  /* ------------------------------------------------------------ presence */

  join(member: MemberInput): Result {
    if (this.isFull) return fail('room_full');
    const existing = this.peers.get(member.id);
    if (existing) {
      existing.name = sanitiseName(member.name);
      existing.rttMs = -1;
      this.touch();
      return ok();
    }
    this.peers.set(member.id, {
      id: member.id,
      name: sanitiseName(member.name),
      role: 'member',
      joinedAt: this.deps.now(),
      rttMs: -1,
    });
    this.pushSystem(`${this.nameOf(member.id)} joined`);
    this.touch();
    return ok();
  }

  leave(peerId: string): LeaveOutcome {
    const peer = this.peers.get(peerId);
    if (!peer) return { remaining: this.peerList(), roomClosed: false, migrated: null };

    this.peers.delete(peerId);
    this.touch();

    if (this.peers.size === 0) {
      return { remaining: [], roomClosed: true, migrated: null };
    }

    if (peer.role === 'host') {
      const next = this.peerList().find((p) => p.role !== 'host');
      if (!next) return { remaining: this.peerList(), roomClosed: this.peers.size === 0, migrated: null };
      this.hostId = next.id;
      next.role = 'host';
      this.hostToken = this.deps.token();
      this.pushSystem(`${next.name} is now hosting`);
      return {
        remaining: this.peerList(),
        roomClosed: false,
        migrated: { peerId: next.id, hostToken: this.hostToken },
      };
    }

    this.pushSystem(`${peer.name} left`);
    return { remaining: this.peerList(), roomClosed: false, migrated: null };
  }

  setName(peerId: string, name: string): Result {
    if (!isValidName(name)) return fail('invalid_payload');
    const peer = this.peers.get(peerId);
    if (!peer) return fail('not_in_room');
    peer.name = sanitiseName(name);
    this.touch();
    return ok();
  }

  setRtt(peerId: string, rttMs: number): void {
    const peer = this.peers.get(peerId);
    if (peer) peer.rttMs = Math.round(clamp(rttMs, 0, 60_000));
  }

  /* ------------------------------------------------------------ playback */

  private assertHost(peerId: string, token: string | null): Result {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    if (!this.ownsToken(peerId, token)) return fail('not_host');
    return ok();
  }

  play(item: MediaItem, peerId: string, token: string | null): Result<SyncFrame> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;

    if (this.nowPlaying) {
      this.history.push(this.nowPlaying.item);
      if (this.history.length > 20) this.history.shift();
    }
    this.queue = this.queue.filter((q) => q.id !== item.id);
    this.nowPlaying = {
      item,
      playing: true,
      positionMs: 0,
      anchorServerTime: this.deps.now(),
      seq: this.seq + 1,
    };
    this.touch();
    return ok(this.frame('track')!);
  }

  playFromQueue(itemId: string, peerId: string, token: string | null): Result<SyncFrame> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    const item = this.queue.find((q) => q.id === itemId);
    if (!item) return fail('invalid_payload');
    return this.play(item, peerId, token) as Result<SyncFrame>;
  }

  setPlaying(playing: boolean, peerId: string, token: string | null): Result<SyncFrame> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    if (!this.nowPlaying) return fail('invalid_payload');
    const now = this.deps.now();
    const position = positionAt(this.nowPlaying, now);
    this.nowPlaying = {
      ...this.nowPlaying,
      positionMs: position,
      anchorServerTime: now,
      playing,
    };
    this.touch();
    return ok(this.frame(playing ? 'play' : 'pause')!);
  }

  /* ------------------------------------------- scheduled start (prepare) */

  /**
   * Open a prepare barrier for `item`.
   *
   * Nothing is committed here. `nowPlaying` is left alone until every member
   * has reported ready (or the deadline passes), so devices that are still on
   * the old track keep receiving frames for it and a failed start never
   * strands the room in a half-changed state.
   */
  prepare(
    item: MediaItem,
    positionMs: number,
    peerId: string,
    token: string | null,
    cause: SyncFrame['cause'] = 'play',
    prepareId?: string,
  ): Result<{ prepareId: string; expect: number; deadline: number; item: MediaItem; positionMs: number }> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    const now = this.deps.now();
    const pending: PendingPrepare = {
      prepareId: prepareId ?? this.deps.id?.() ?? `${now.toString(36)}-${this.seq + 1}`,
      item,
      positionMs: Math.max(0, positionMs),
      ready: new Set(),
      expect: this.peers.size,
      openedAt: now,
      deadline: now + PREPARE.readyTimeoutMs,
      cause,
    };
    this.pending = pending;
    this.touch();
    return ok({
      prepareId: pending.prepareId,
      expect: pending.expect,
      deadline: pending.deadline,
      item: pending.item,
      positionMs: pending.positionMs,
    });
  }

  /**
   * A member's player has the media loaded.
   *
   * `prepareId` is checked against the open barrier so a READY arriving for a
   * superseded start cannot advance the current one — otherwise a slow device
   * answering an old request would help commit a start it never loaded.
   */
  markReady(
    prepareId: string,
    peerId: string,
    capabilities?: PlayerCapabilities,
  ): Result<{ ready: number; expect: number; committed: boolean }> {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    if (!this.pending || this.pending.prepareId !== prepareId) return fail('invalid_payload');
    if (capabilities) this.capabilities.set(peerId, capabilities);
    this.pending.ready.add(peerId);
    this.touch();
    return ok({
      ready: this.pending.ready.size,
      expect: this.pending.expect,
      committed: this.pending.ready.size >= this.pending.expect,
    });
  }

  /**
   * Commit the open barrier, scheduling the start in the future.
   *
   * The lead is derived from the slowest device in the room, so the device that
   * needs longest to receive the commit still has time to schedule. Callers
   * broadcast the returned frame as COMMIT to everyone including the host: the
   * host is not special here, it starts from the same instruction.
   */
  commit(peerId?: string): Result<{ frame: SyncFrame; prepare: PendingPrepare }> {
    if (!this.pending) return fail('invalid_payload');
    if (peerId !== undefined && !this.peers.has(peerId)) return fail('not_in_room');
    const pending = this.pending;
    const now = this.deps.now();
    const lead = scheduleLead(this.maxRtt());
    const playAt = now + lead;

    if (this.nowPlaying && this.nowPlaying.item.id !== pending.item.id) {
      this.history.push(this.nowPlaying.item);
      if (this.history.length > 20) this.history.shift();
    }
    this.queue = this.queue.filter((q) => q.id !== pending.item.id);
    this.seq += 1;
    this.nowPlaying = {
      item: pending.item,
      playing: true,
      positionMs: pending.positionMs,
      anchorServerTime: playAt,
      seq: this.seq,
    };
    this.pending = null;
    this.buffering.clear();
    this.touch();

    const frame: SyncFrame = {
      itemId: pending.item.id,
      playing: true,
      positionMs: pending.positionMs,
      serverTime: now,
      seq: this.seq,
      cause: pending.cause,
      playAtServerTime: playAt,
    };
    return ok({ frame, prepare: pending });
  }

  /**
   * Force the open barrier closed because the deadline passed.
   *
   * A room must not hang because one device is slow: the members that did
   * answer start together and the straggler catches up from the current
   * position. Returns null when there is nothing to commit.
   */
  commitIfExpired(): Result<{ frame: SyncFrame; prepare: PendingPrepare }> | null {
    if (!this.pending) return null;
    if (this.deps.now() < this.pending.deadline) return null;
    return this.commit();
  }

  /** The open barrier, if any. Read-only view for the transport layer. */
  get openPrepare(): { prepareId: string; expect: number; deadline: number } | null {
    return this.pending
      ? { prepareId: this.pending.prepareId, expect: this.pending.expect, deadline: this.pending.deadline }
      : null;
  }

  /**
   * Highest RTT among connected members.
   *
   * The schedule lead uses the slowest device, not the requester: a fast host
   * on a fast connection scheduling a 350 ms lead would leave a device with
   * 900 ms RTT starting 550 ms late on every track change.
   */
  private maxRtt(): number {
    let max = 0;
    for (const peer of this.peers.values()) {
      if (peer.rttMs > max) max = peer.rttMs;
    }
    return max;
  }

  /** A device's player started or stopped buffering. */
  setBuffering(peerId: string, buffering: boolean): void {
    if (!this.peers.has(peerId)) return;
    if (buffering) this.buffering.add(peerId);
    else this.buffering.delete(peerId);
    this.touch();
  }

  /** How many members are currently stalled. */
  get bufferingCount(): number {
    return this.buffering.size;
  }

  /** Capabilities advertised by a member, or null if it never said. */
  capabilitiesOf(peerId: string): PlayerCapabilities | null {
    return this.capabilities.get(peerId) ?? null;
  }

  /**
   * Coarse lifecycle for the UI indicator. Derived, never stored, so it cannot
   * disagree with the state it describes.
   */
  phase(): RoomPhase {
    if (this.pending) return 'preparing';
    if (!this.nowPlaying) return 'idle';
    if (!this.nowPlaying.playing) return 'paused';
    // Buffering is reported before the scheduled/playing distinction: a device
    // that is stalled is stalled whether or not the start instant has arrived,
    // and "scheduled" would hide the thing a user needs to see.
    if (this.buffering.size > 0) return 'stalled';
    if (this.nowPlaying.anchorServerTime > this.deps.now()) return 'scheduled';
    return 'playing';
  }

  seek(positionMs: number, peerId: string, token: string | null): Result<SyncFrame> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    if (!this.nowPlaying) return fail('invalid_payload');
    const duration = this.nowPlaying.item.durationMs;
    const target = duration > 0 ? clamp(positionMs, 0, duration) : Math.max(0, positionMs);
    this.nowPlaying = { ...this.nowPlaying, positionMs: target, anchorServerTime: this.deps.now() };
    this.touch();
    return ok(this.frame('seek')!);
  }

  /**
   * The item a skip would start, without starting it.
   *
   * Skipping now goes through the prepare barrier, so the room needs to know
   * which item to prepare *before* advancing. Peeking rather than advancing and
   * reading back keeps the queue untouched if the barrier cannot be opened.
   */
  peekSkip(direction: 'next' | 'previous'): { item: MediaItem | null; atEnd: boolean } {
    if (direction === 'next') {
      const item = this.queue[0] ?? null;
      // Nothing queued: a skip is a request to stop at the end of the item.
      return { item, atEnd: item === null };
    }
    // Mirrors previous(): more than 3 s in restarts the current item first.
    if (this.nowPlaying && this.currentPosition() > 3000) {
      return { item: this.nowPlaying.item, atEnd: false };
    }
    return { item: this.history[this.history.length - 1] ?? null, atEnd: !this.history.length };
  }

  next(peerId: string, token: string | null): Result<SyncFrame | null> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    return this.advance('next');
  }

  previous(peerId: string, token: string | null): Result<SyncFrame | null> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    // Restart the current track when we are more than 3 s in, else go back.
    if (this.nowPlaying && this.currentPosition() > 3000) {
      return this.seek(0, peerId, token) as Result<SyncFrame | null>;
    }
    const item = this.history.pop();
    if (!item) return ok(null);
    this.nowPlaying = {
      item,
      playing: true,
      positionMs: 0,
      anchorServerTime: this.deps.now(),
      seq: this.seq + 1,
    };
    this.touch();
    return ok(this.frame('track'));
  }

  /**
   * Auto-advance when a track finishes. Ignored if the item is stale, and
   * idempotent once the queue is exhausted (repeat ENDED must not spam frames).
   */
  ended(itemId: string): Result<SyncFrame | null> {
    if (!this.nowPlaying || this.nowPlaying.item.id !== itemId) return ok(null);
    const atEnd =
      !this.nowPlaying.playing &&
      this.nowPlaying.item.durationMs > 0 &&
      this.currentPosition() >= this.nowPlaying.item.durationMs;
    if (atEnd && this.queue.length === 0) return ok(null);
    return this.advance('ended');
  }

  private advance(cause: SyncFrame['cause']): Result<SyncFrame | null> {
    const nextItem = this.queue.shift();
    if (!nextItem) {
      if (!this.nowPlaying) return ok(null);
      this.nowPlaying = { ...this.nowPlaying, playing: false, positionMs: this.nowPlaying.item.durationMs };
      this.touch();
      return ok(this.frame(cause));
    }
    if (this.nowPlaying) {
      this.history.push(this.nowPlaying.item);
      if (this.history.length > 20) this.history.shift();
    }
    this.nowPlaying = {
      item: nextItem,
      playing: true,
      positionMs: 0,
      anchorServerTime: this.deps.now(),
      seq: this.seq + 1,
    };
    this.touch();
    return ok(this.frame(cause));
  }

  /* --------------------------------------------------------------- queue */

  queueAdd(item: MediaItem, peerId: string): Result<MediaItem[]> {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    if (this.queue.length >= LIMITS.queueLength) return fail('invalid_payload');
    if (this.queue.some((q) => q.id === item.id) || this.nowPlaying?.item.id === item.id) {
      return fail('invalid_payload');
    }
    this.queue.push(item);
    this.touch();
    return ok([...this.queue]);
  }

  queueRemove(itemId: string, peerId: string): Result<MediaItem[]> {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.id !== itemId);
    if (this.queue.length === before) return fail('invalid_payload');
    this.touch();
    return ok([...this.queue]);
  }

  queueMove(itemId: string, toIndex: number, peerId: string): Result<MediaItem[]> {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    const from = this.queue.findIndex((q) => q.id === itemId);
    if (from === -1) return fail('invalid_payload');
    const to = clamp(toIndex, 0, this.queue.length - 1);
    const [item] = this.queue.splice(from, 1);
    if (item) this.queue.splice(to, 0, item);
    this.touch();
    return ok([...this.queue]);
  }

  queueClear(peerId: string, token: string | null): Result<MediaItem[]> {
    const auth = this.assertHost(peerId, token);
    if (!auth.ok) return auth;
    this.queue = [];
    this.touch();
    return ok([]);
  }

  /* ---------------------------------------------------------------- chat */

  chat(text: string, peerId: string): Result<ChatMessage> {
    if (!this.peers.has(peerId)) return fail('not_in_room');
    if (!isSafeText(text, LIMITS.chatLength)) return fail('invalid_payload');
    const message: ChatMessage = {
      id: `c${this.deps.now().toString(36)}${(this.chatCounter.n++).toString(36)}`,
      authorId: peerId,
      authorName: this.nameOf(peerId),
      text: text.trim(),
      ts: this.deps.now(),
    };
    this.messages.push(message);
    if (this.messages.length > LIMITS.chatHistory) this.messages.shift();
    this.touch();
    return ok(message);
  }

  private pushSystem(text: string): void {
    this.messages.push({
      id: `s${this.deps.now().toString(36)}${(this.chatCounter.n++).toString(36)}`,
      authorId: 'system',
      authorName: 'SyncBeat',
      text,
      ts: this.deps.now(),
      system: true,
    });
    if (this.messages.length > LIMITS.chatHistory) this.messages.shift();
  }

  private nameOf(peerId: string): string {
    return this.peers.get(peerId)?.name ?? 'Guest';
  }

  private touch(): void {
    this.lastActivity = this.deps.now();
  }
}

export function sanitiseName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, LIMITS.nameLength.max) || 'Guest';
}

/** Removes control characters; deliberately does NOT truncate (see callers). */
export function stripControlCharacters(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, '');
}

/**
 * @deprecated Truncating sanitiser. Kept only for callers that must never
 * reject (system notices); user-authored chat is validated instead so an
 * over-long message is refused rather than silently shortened.
 */
export function sanitiseChat(text: string): string {
  return stripControlCharacters(text).trim().slice(0, LIMITS.chatLength);
}
