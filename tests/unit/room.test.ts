// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { Room, sanitiseChat, sanitiseName } from '../../server/room';
import type { MediaItem } from '@shared/protocol';
import { positionAt } from '@shared/sync';

const item = (id: string, over: Partial<MediaItem> = {}): MediaItem => ({
  id,
  videoId: 'dQw4w9WgXcQ',
  title: `Track ${id}`,
  artist: 'Artist',
  thumbnail: '',
  durationMs: 180_000,
  addedById: 'u1',
  addedByName: 'Ada',
  ...over,
});

let clock = 1_000_000;
let tokenSeq = 0;
const deps = { now: () => clock, token: () => `tok${++tokenSeq}` };

const mkRoom = () => {
  tokenSeq = 0; // deterministic: the creator always receives `tok1`
  const room = new Room('ABCDEF', { id: 'u1', name: 'Ada' }, deps);
  room.join({ id: 'u2', name: 'Bo' });
  room.join({ id: 'u3', name: 'Cy' });
  return room;
};
const host = ['u1', 'tok1'] as const;

beforeEach(() => {
  clock = 1_000_000;
  tokenSeq = 0;
});

describe('membership', () => {
  it('starts with the creator as host and token issued', () => {
    const room = mkRoom();
    expect(room.hostId).toBe('u1');
    expect(room.hostToken).toBe('tok1');
    expect(room.peerList().map((p) => `${p.name}:${p.role}`)).toEqual(['Ada:host', 'Bo:member', 'Cy:member']);
  });

  it('refuses joins past capacity', () => {
    const room = new Room('ABCDEF', { id: 'h', name: 'H' }, deps);
    for (let i = 0; i < 31; i++) expect(room.join({ id: `p${i}`, name: `P${i}` }).ok).toBe(true);
    expect(room.isFull).toBe(true);
    expect(room.join({ id: 'overflow', name: 'X' })).toEqual({ ok: false, code: 'room_full' });
  });

  it('updates names and reports system messages', () => {
    const room = mkRoom();
    expect(room.setName('u2', 'Bobby').ok).toBe(true);
    expect(room.peer('u2')?.name).toBe('Bobby');
    expect(room.setName('ghost', 'X')).toEqual({ ok: false, code: 'not_in_room' });
    expect(room.snapshot().chat.some((m) => m.text === 'Bo joined')).toBe(true);
  });

  it('sanitises control characters and clamps names', () => {
    expect(sanitiseName('  A\u0000da  ')).toBe('Ada');
    expect(sanitiseName('')).toBe('Guest');
    expect(sanitiseName('x'.repeat(50))).toHaveLength(24);
    expect(sanitiseChat('he\u0001y  ')).toBe('hey');
  });
});

describe('host authority', () => {
  it('rejects playback control from a member', () => {
    const room = mkRoom();
    expect(room.play(item('t1'), 'u2', null)).toEqual({ ok: false, code: 'not_host' });
    expect(room.setPlaying(false, 'u2', null)).toEqual({ ok: false, code: 'not_host' });
    expect(room.seek(1_000, 'u2', null)).toEqual({ ok: false, code: 'not_host' });
  });

  it('rejects a member that somehow presents the host token', () => {
    const room = mkRoom();
    expect(room.play(item('t1'), 'u2', room.hostToken)).toEqual({ ok: false, code: 'not_host' });
  });

  it('rejects a stale token after migration', () => {
    const room = mkRoom();
    const oldToken = room.hostToken;
    room.leave('u1');
    expect(room.ownsToken('u2', oldToken)).toBe(false);
    expect(room.ownsToken('u2', room.hostToken)).toBe(true);
  });
});

describe('playback', () => {
  it('anchors position to the server clock', () => {
    const room = mkRoom();
    const result = room.play(item('t1'), ...host);
    if (!result.ok) throw new Error('play failed');
    expect(result.value).toMatchObject({ itemId: 't1', playing: true, positionMs: 0, cause: 'track' });
    clock += 5_000;
    const frame = room.frame('tick');
    expect(frame?.positionMs).toBe(5_000);
    expect(positionAt(room.snapshot().nowPlaying!, clock)).toBe(5_000);
  });

  it('freezes the anchor when paused and resumes from there', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    clock += 4_000;
    room.setPlaying(false, ...host);
    clock += 60_000;
    expect(room.currentPosition()).toBe(4_000);
    room.setPlaying(true, ...host);
    clock += 1_000;
    expect(room.currentPosition()).toBe(5_000);
  });

  it('clamps seeks to the track duration', () => {
    const room = mkRoom();
    room.play(item('t1', { durationMs: 90_000 }), ...host);
    const result = room.seek(500_000, ...host);
    if (!result.ok) throw new Error('seek failed');
    expect(result.value.positionMs).toBe(90_000);
    expect(room.seek(123, 'nobody', null)).toEqual({ ok: false, code: 'not_in_room' });
  });

  it('increments seq monotonically for every frame', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    room.seek(1_000, ...host);
    clock += 500;
    const a = room.frame('tick');
    clock += 500;
    const b = room.frame('tick');
    expect(a!.seq).toBeLessThan(b!.seq);
  });

  it('advances through the queue on ENDED and stops at the end', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    room.queueAdd(item('t2'), 'u2');
    room.queueAdd(item('t3'), 'u3');
    expect(room.ended('t1').ok).toBe(true);
    expect(room.snapshot().nowPlaying?.item.id).toBe('t2');
    expect(room.snapshot().queue.map((q) => q.id)).toEqual(['t3']);
    room.ended('t2');
    room.ended('t3');
    expect(room.snapshot().nowPlaying?.playing).toBe(false);
    expect(room.ended('t3')).toEqual({ ok: true, value: null });
  });

  it('ignores ENDED for a track that is no longer current', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    expect(room.ended('stale')).toEqual({ ok: true, value: null });
  });

  it('previous restarts a track after 3s or goes back in history', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    clock += 5_000;
    const restart = room.previous(...host);
    if (!restart.ok) throw new Error('prev failed');
    expect(restart.value?.positionMs).toBe(0);
    expect(room.snapshot().nowPlaying?.item.id).toBe('t1');
    room.play(item('t2'), ...host);
    const back = room.previous(...host);
    if (!back.ok) throw new Error('prev failed');
    expect(back.value?.itemId).toBe('t1');
  });
});

describe('queue', () => {
  it('rejects duplicates of the current or queued items', () => {
    const room = mkRoom();
    room.play(item('t1'), ...host);
    expect(room.queueAdd(item('t1'), 'u2').ok).toBe(false);
    expect(room.queueAdd(item('t2'), 'u2').ok).toBe(true);
    expect(room.queueAdd(item('t2'), 'u3')).toEqual({ ok: false, code: 'invalid_payload' });
  });

  it('moves items and clamps the index', () => {
    const room = mkRoom();
    room.queueAdd(item('a'), 'u2');
    room.queueAdd(item('b'), 'u2');
    room.queueAdd(item('c'), 'u2');
    const moved = room.queueMove('a', 2, 'u2');
    if (!moved.ok) throw new Error('move failed');
    expect(moved.value.map((q) => q.id)).toEqual(['b', 'c', 'a']);
    const clamped = room.queueMove('b', 99, 'u2');
    if (!clamped.ok) throw new Error('move failed');
    expect(clamped.value.map((q) => q.id)).toEqual(['c', 'a', 'b']);
  });

  it('reorders byte-for-byte against the buttons the UI ships', () => {
    // The reorder UI sends index-1 / index+1. Those two calls must be exact
    // inverses of each other or a tap-up followed by a tap-down silently
    // permutes the queue for everyone in the room.
    const room = mkRoom();
    for (const id of ['a', 'b', 'c', 'd']) room.queueAdd(item(id), 'u2');
    const ids = (): string[] => {
      const snap = room.snapshot();
      return snap.queue.map((q) => q.id);
    };
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);

    const down = (id: string, index: number) => room.queueMove(id, index + 1, 'u2');
    const up = (id: string, index: number) => room.queueMove(id, index - 1, 'u2');

    const moved = down('a', 0);
    if (!moved.ok) throw new Error('move failed');
    expect(ids()).toEqual(['b', 'a', 'c', 'd']);

    const back = up('a', 1);
    if (!back.ok) throw new Error('move failed');
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);

    // Moving the last item down must not drop it off the end. The UI disables
    // the button, but the server is the authority and the client can lie.
    const last = down('d', 3);
    if (!last.ok) throw new Error('move failed');
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);

    // ...and moving the first item up must not reorder anything either.
    const first = up('a', 0);
    if (!first.ok) throw new Error('move failed');
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('refuses reorder from a peer who is not in the room', () => {
    const room = mkRoom();
    room.queueAdd(item('a'), 'u2');
    expect(room.queueMove('a', 0, 'stranger')).toEqual({ ok: false, code: 'not_in_room' });
  });

  it('removes items and reports unknown ids', () => {
    const room = mkRoom();
    room.queueAdd(item('a'), 'u2');
    expect(room.queueRemove('a', 'u2').ok).toBe(true);
    expect(room.queueRemove('a', 'u2')).toEqual({ ok: false, code: 'invalid_payload' });
  });

  it('clears only for the host', () => {
    const room = mkRoom();
    room.queueAdd(item('a'), 'u2');
    expect(room.queueClear('u2', null)).toEqual({ ok: false, code: 'not_host' });
    expect(room.queueClear('u1', room.hostToken).ok).toBe(true);
    expect(room.snapshot().queue).toEqual([]);
  });

  it('caps queue length', () => {
    const room = mkRoom();
    for (let i = 0; i < 100; i++) room.queueAdd(item(`q${i}`), 'u1');
    expect(room.queueAdd(item('overflow'), 'u1')).toEqual({ ok: false, code: 'invalid_payload' });
  });
});

describe('chat and reactions', () => {
  it('keeps the last 60 messages', () => {
    const room = mkRoom();
    for (let i = 0; i < 80; i++) room.chat(`message ${i}`, 'u2');
    const chat = room.snapshot().chat;
    expect(chat).toHaveLength(60);
    expect(chat.at(-1)?.text).toBe('message 79');
  });

  it('validaates text and membership', () => {
    const room = mkRoom();
    expect(room.chat('   ', 'u2')).toEqual({ ok: false, code: 'invalid_payload' });
    expect(room.chat('hi', 'stranger')).toEqual({ ok: false, code: 'not_in_room' });
  });
});

describe('migration and lifecycle', () => {
  it('promotes the longest-present member when the host leaves', () => {
    const room = mkRoom();
    const outcome = room.leave('u1');
    expect(outcome.roomClosed).toBe(false);
    expect(outcome.migrated?.peerId).toBe('u2');
    expect(room.hostId).toBe('u2');
    expect(room.peer('u2')?.role).toBe('host');
    expect(outcome.migrated?.hostToken).toBe(room.hostToken);
  });

  it('closes when the last peer leaves', () => {
    const room = mkRoom();
    expect(room.leave('u1').roomClosed).toBe(false);
    expect(room.leave('u2').roomClosed).toBe(false);
    expect(room.leave('u3').roomClosed).toBe(true);
  });

  it('ignores a leave for an unknown peer', () => {
    const room = mkRoom();
    expect(room.leave('nobody')).toEqual({ remaining: room.peerList(), roomClosed: false, migrated: null });
  });
});
