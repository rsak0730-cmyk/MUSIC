// @vitest-environment node
/**
 * Multi-client scheduling against a real WebSocket server.
 *
 * These are the scenarios from the brief that need more than one device: two
 * and three clients, late join, buffering, disconnect and reconnect, host loss,
 * and a client that misses the scheduled start. They use real sockets and real
 * timers, so they also exercise the transport, not just the domain.
 *
 * They do NOT measure audio alignment — no real player is involved. See the
 * report for what that leaves untested.
 */

import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createSyncServer, type SyncServer } from '../../server/index';
import type { MediaItem, ServerMessage } from '@shared/protocol';

const servers: SyncServer[] = [];
const sockets: WebSocket[] = [];

interface Client {
  ws: WebSocket;
  name: string;
  inbox: ServerMessage[];
  next<T extends ServerMessage['type']>(
    type: T,
    timeoutMs?: number,
  ): Promise<Extract<ServerMessage, { type: T }>>;
  drain(): Promise<ServerMessage[]>;
  send(message: unknown): void;
  close(): void;
}

async function boot(): Promise<string> {
  const server = createSyncServer({
    port: 0,
    host: '127.0.0.1',
    tickMs: 0,
    staticDir: '/definitely-missing',
  });
  const port = await server.listen();
  servers.push(server);
  return `ws://127.0.0.1:${port}/ws`;
}

function connect(url: string, name: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const inbox: ServerMessage[] = [];
    const waiters: Array<{
      type: string;
      resolve: (m: ServerMessage) => void;
      reject: (e: Error) => void;
    }> = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      const idx = waiters.findIndex((w) => w.type === msg.type);
      if (idx >= 0) {
        const [waiter] = waiters.splice(idx, 1);
        waiter!.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });
    ws.on('open', () =>
      resolve({
        ws,
        name,
        inbox,
        next(type, timeoutMs = 3000) {
          const existing = inbox.find((m) => m.type === type);
          if (existing) {
            inbox.splice(inbox.indexOf(existing), 1);
            return Promise.resolve(existing as never);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`${name}: timed out waiting for ${type}`)), timeoutMs);
            waiters.push({
              type,
              resolve: (m) => {
                clearTimeout(timer);
                res(m as never);
              },
              reject: (e) => {
                clearTimeout(timer);
                rej(e);
              },
            });
          });
        },
        async drain() {
          await new Promise((r) => setTimeout(r, 60));
          return inbox.splice(0);
        },
        send(message) {
          ws.send(JSON.stringify(message));
        },
        close() {
          ws.close();
        },
      }),
    );
    ws.on('close', () => {
      // Reject outstanding waits so a torn-down test cannot leak a waiter that
      // the next test's message would resolve against the wrong client.
      for (const waiter of waiters.splice(0)) {
        waiter.reject(new Error(`${name}: socket closed while waiting for ${waiter.type}`));
      }
    });
    ws.on('error', reject);
  });
}

const track = (id: string): MediaItem => ({
  id,
  videoId: 'kJQP7kiw5Fk',
  title: `Track ${id}`,
  artist: 'Someone',
  thumbnail: '',
  durationMs: 200_000,
  addedById: 'h',
  addedByName: 'Host',
});

/** Create a room and return the host client with its room code. */
async function hostRoom(url: string, name = 'Host'): Promise<{ host: Client; code: string }> {
  const host = await connect(url, name);
  await host.next('WELCOME');
  host.send({ type: 'CREATE_ROOM', name });
  const state = await host.next('ROOM_STATE');
  return { host, code: state.room.code };
}

/** Join an existing room. */
async function join(url: string, code: string, name: string): Promise<Client> {
  const client = await connect(url, name);
  await client.next('WELCOME');
  client.send({ type: 'JOIN_ROOM', code, name });
  await client.next('ROOM_STATE');
  return client;
}

/**
 * Walk a shared start to completion. Returns the commit every client received so
 * a test can assert they were all told the same instant.
 */
async function startTogether(
  host: Client,
  members: Client[],
  item: MediaItem,
): Promise<Array<Extract<ServerMessage, { type: 'COMMIT' }>>> {
  host.send({ type: 'PLAY_MEDIA', item });
  const prepares = await Promise.all(members.map((m) => m.next('PREPARE')));
  const hostPrepare = await host.next('PREPARE');
  const commits = Promise.all([
    host.next('COMMIT'),
    ...members.map((m) => m.next('COMMIT')),
  ]);
  host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
  for (const [i, member] of members.entries()) {
    expect(prepares[i]!.prepareId).toBe(hostPrepare.prepareId);
    member.send({ type: 'READY', prepareId: prepares[i]!.prepareId });
  }
  return commits;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    try {
      socket.terminate();
    } catch {
      /* already gone */
    }
  }
  // close() is async: it shuts the websocket server, the http server and the
  // embedded database. Calling it without awaiting lets the next test start
  // while the previous one's database is still closing, and the failures that
  // causes look like protocol bugs rather than test-lifetime bugs.
  for (const server of servers.splice(0)) await server.close();
});

describe('two and three clients', () => {
  it('gives two clients the same scheduled start instant', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');

    const [hostCommit, aCommit] = await startTogether(host, [a], track('t1'));
    if (!hostCommit || !aCommit) throw new Error('a device missed the commit');

    expect(hostCommit.frame.playAtServerTime).toBe(aCommit.frame.playAtServerTime);
    expect(hostCommit.frame.seq).toBe(aCommit.frame.seq);
    // The instant is in the future so both can schedule against it.
    expect(hostCommit.frame.playAtServerTime!).toBeGreaterThan(hostCommit.frame.serverTime);
  });

  it('waits for all three clients before committing', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    const b = await join(url, code, 'B');

    host.send({ type: 'PLAY_MEDIA', item: track('t1') });
    const [hostPrepare, aPrepare, bPrepare] = await Promise.all([
      host.next('PREPARE'),
      a.next('PREPARE'),
      b.next('PREPARE'),
    ]);
    expect(hostPrepare.expect).toBe(3);

    // Two of three ready: nothing may commit yet. Two progress messages are
    // emitted (one per READY), so take both rather than only the first.
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    a.send({ type: 'READY', prepareId: aPrepare.prepareId });
    const first = await b.next('READY_PROGRESS');
    const second = await b.next('READY_PROGRESS');
    const latest = [first, second].sort((x, y) => y.ready - x.ready)[0]!;
    expect(latest.ready).toBe(2);
    expect(latest.expect).toBe(3);
    // And crucially, no commit has been sent while one device is outstanding.
    expect(b.inbox.some((m) => m.type === 'COMMIT')).toBe(false);

    // The third completes the barrier.
    const commitPromise = b.next('COMMIT');
    b.send({ type: 'READY', prepareId: bPrepare.prepareId });
    const commit = await commitPromise;
    expect(commit.frame.itemId).toBe('t1');
  });

  it('rejects a stale seek computed against a superseded timeline', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    await startTogether(host, [a], track('t1'));

    // A seek aimed at a timeline the room has moved past must not be applied.
    host.send({ type: 'SEEK', positionMs: 90_000, againstSeq: 999 });
    const error = await host.next('ERROR');
    expect(error.message).toBe('stale_seek');
  });
});

describe('late join and recovery', () => {
  it('gives a late joiner the current position, not the start', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    const commits = await startTogether(host, [a], track('t1'));
    const playAt = commits[0]!.frame.playAtServerTime!;

    // Wait past the scheduled start so the room is genuinely mid-track.
    await new Promise((r) => setTimeout(r, Math.max(0, playAt - Date.now()) + 400));

    // join() already consumed the ROOM_STATE that arrives on join, so take it
    // from the inbox rather than waiting for a second one that never comes.
    const late = await join(url, code, 'Late');
    late.send({ type: 'RESYNC' });
    const state = await late.next('ROOM_STATE');
    const nowPlaying = state.room.nowPlaying;
    expect(nowPlaying).not.toBeNull();
    expect(nowPlaying!.playing).toBe(true);
    // The anchor is the scheduled instant, and it is now in the past, so the
    // late joiner can compute the live position instead of restarting.
    expect(nowPlaying!.anchorServerTime).toBe(playAt);
    expect(state.room.serverTime).toBeGreaterThan(anchor(nowPlaying!));
  });

  it('accepts a reconnecting client and hands it fresh state', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    await startTogether(host, [a], track('t1'));

    a.close();
    await new Promise((r) => setTimeout(r, 120));

    // Reconnect under a new socket: the room is found and state is complete.
    const back = await join(url, code, 'A again');
    back.send({ type: 'RESYNC' });
    const state = await back.next('ROOM_STATE');
    expect(state.room.nowPlaying?.item.id).toBe('t1');
    expect(state.room.code).toBe(code);
    // The rejoined device is told the authoritative anchor, which is what lets
    // it resume mid-track instead of from the beginning.
    expect(state.room.nowPlaying?.anchorServerTime).toBeGreaterThan(0);
  });

  it('keeps playing when the host disconnects and promotes a member', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    await startTogether(host, [a], track('t1'));

    host.close();
    // A surviving member is promoted and the room continues.
    const promoted = await a.next('ROOM_STATE');
    expect(promoted.you.role).toBe('host');
    expect(promoted.room.nowPlaying?.item.id).toBe('t1');
  });
});

describe('buffering and missed starts', () => {
  it('reports a buffering member in the room phase', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const a = await join(url, code, 'A');
    await startTogether(host, [a], track('t1'));

    a.send({ type: 'BUFFERING', itemId: 't1', buffering: true });
    const stalled = await host.next('BUFFER_STATE');
    expect(stalled.buffering).toBe(true);

    a.send({ type: 'BUFFERING', itemId: 't1', buffering: false });
    const recovered = await host.next('BUFFER_STATE');
    expect(recovered.buffering).toBe(false);
  });

  it('commits without a device that never reports ready', async () => {
    // A room must not hang because one device is broken. The barrier expires and
    // the members that answered start together; the silent one catches up.
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const good = await join(url, code, 'Good');
    const silent = await join(url, code, 'Silent');

    host.send({ type: 'PLAY_MEDIA', item: track('t1') });
    const [hostPrepare, goodPrepare] = await Promise.all([host.next('PREPARE'), good.next('PREPARE')]);
    await silent.next('PREPARE');

    const commit = host.next('COMMIT', 12_000);
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    good.send({ type: 'READY', prepareId: goodPrepare.prepareId });

    const committed = await commit;
    expect(committed.frame.itemId).toBe('t1');
    expect(committed.frame.playAtServerTime!).toBeGreaterThan(0);
  }, 15_000);
});

function anchor(np: { anchorServerTime: number }): number {
  return np.anchorServerTime;
}

/**
 * Host transport, end to end through the protocol.
 *
 * These exist because "the host presses play" is not one behaviour: play after a
 * pause is a fresh barrier, pause is immediate, and a media change is a barrier
 * for a different item. Treating them as one path is how a "resume" ends up
 * restarting the track for everyone.
 */
describe('host transport', () => {
  it('stops the room immediately on pause, with no barrier', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));
    // The barrier broadcast its own SYNC; drain so the next one read is the
    // pause, not the start.
    await member.drain();

    host.send({ type: 'CONTROL', action: 'pause' });
    const frame = await member.next('SYNC');
    // Pause is a state change, not a schedule: the position is frozen and there
    // is no start instant to wait for.
    expect(frame.frame.playing).toBe(false);
    expect(frame.frame.playAtServerTime).toBeUndefined();
  });

  it('resumes through a fresh barrier rather than un-pausing in place', async () => {
    // A resume is a *start*: devices that drifted while paused must be re-aligned
    // and everyone must agree on the new instant. Un-pausing locally would
    // resume each device wherever it happened to be.
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));
    host.send({ type: 'CONTROL', action: 'pause' });
    await member.next('SYNC');

    host.send({ type: 'CONTROL', action: 'play' });
    const prepare = await member.next('PREPARE');
    const hostPrepare = await host.next('PREPARE');
    expect(prepare.prepareId).toBe(hostPrepare.prepareId);
    expect(prepare.item.id).toBe('a');

    const memberCommit = member.next('COMMIT');
    const hostCommit = host.next('COMMIT');
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    member.send({ type: 'READY', prepareId: prepare.prepareId });
    const [hostFrame, memberFrame] = await Promise.all([hostCommit, memberCommit]);
    expect(memberFrame.frame.playAtServerTime).toBe(hostFrame.frame.playAtServerTime);
    expect(memberFrame.frame.seq).toBe(hostFrame.frame.seq);
  });

  it('gives every device the same frame for a media change', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));

    const commits = await startTogether(host, [member], track('b'));
    const [first, second] = commits;
    if (!first || !second) throw new Error('a device missed the commit');
    expect(first.frame.itemId).toBe('b');
    expect(second.frame.itemId).toBe('b');
    expect(first.frame.playAtServerTime).toBe(second.frame.playAtServerTime);
    // A new item starts at the top, not wherever the old one had reached.
    expect(first.frame.positionMs).toBe(0);
  });

  it('advances to the next queued item for the whole room', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));

    // Queue 'b', then skip to it.
    host.send({ type: 'QUEUE_ADD', item: track('b') });
    // Adding to the queue answers with the queue, not the whole room.
    await host.next('QUEUE_UPDATED');
    host.send({ type: 'CONTROL', action: 'next' });

    const prepare = await member.next('PREPARE');
    const hostPrepare = await host.next('PREPARE');
    expect(prepare.item.id).toBe('b');
    const memberCommit = member.next('COMMIT');
    const hostCommit = host.next('COMMIT');
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    member.send({ type: 'READY', prepareId: prepare.prepareId });
    const [hf, mf] = await Promise.all([hostCommit, memberCommit]);
    expect(mf.frame.playAtServerTime).toBe(hf.frame.playAtServerTime);
  });

  it('ignores transport from a member', async () => {
    // Authority is checked before state, and a member pressing play must not
    // open a barrier for everyone.
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));

    member.send({ type: 'CONTROL', action: 'pause' });
    const error = await member.next('ERROR');
    expect(error.code).toBe('not_host');
    // The room is still playing.
    host.send({ type: 'RESYNC' });
    const state = await host.next('ROOM_STATE');
    expect(state.room.nowPlaying?.playing).toBe(true);
  });
});

describe('skipping', () => {
  it('stops at the end of the queue rather than starting nothing', async () => {
    // `next` with an empty queue used to leave a playing room with no item to
    // play. It must become a stop.
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));
    await member.drain();

    host.send({ type: 'CONTROL', action: 'next' });
    const frame = await member.next('SYNC');
    expect(frame.frame.playing).toBe(false);
  });

  it('goes back to the previous item through the barrier', async () => {
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));
    // A second item, so history has something to go back to.
    await startTogether(host, [member], track('b'));

    host.send({ type: 'CONTROL', action: 'previous' });
    const prepare = await member.next('PREPARE');
    const hostPrepare = await host.next('PREPARE');
    expect(prepare.item.id).toBe('a');
    const hostCommit = host.next('COMMIT');
    const memberCommit = member.next('COMMIT');
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    member.send({ type: 'READY', prepareId: prepare.prepareId });
    const [hf, mf] = await Promise.all([hostCommit, memberCommit]);
    expect(mf.frame.playAtServerTime).toBe(hf.frame.playAtServerTime);
  });

  it('never broadcasts a playing frame without a scheduled start', async () => {
    // The regression this guards: `next` used to broadcast a bare SYNC, so a
    // device started the new item when its frame arrived — up to a network
    // round trip apart from everyone else.
    const url = await boot();
    const { host, code } = await hostRoom(url);
    const member = await join(url, code, 'Member');
    await startTogether(host, [member], track('a'));
    host.send({ type: 'QUEUE_ADD', item: track('b') });
    await host.next('QUEUE_UPDATED');
    await member.drain();

    host.send({ type: 'CONTROL', action: 'next' });
    const prepare = await member.next('PREPARE');
    const hostPrepare = await host.next('PREPARE');
    const hostCommit = host.next('COMMIT');
    const memberCommit = member.next('COMMIT');
    host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
    member.send({ type: 'READY', prepareId: prepare.prepareId });
    await Promise.all([hostCommit, memberCommit]);

    for (const message of await member.drain()) {
      if (message.type !== 'SYNC') continue;
      if (!message.frame.playing) continue;
      expect(
        message.frame.playAtServerTime,
        'a playing SYNC frame must carry the instant the room agreed on',
      ).toBeTypeOf('number');
    }
  });
});
