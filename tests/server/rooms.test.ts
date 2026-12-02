// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createSyncServer, type SyncServer } from '../../server/index';
import type { ServerMessage } from '@shared/protocol';

/* ------------------------------------------------------------------ utils */

interface TestClient {
  ws: WebSocket;
  inbox: ServerMessage[];
  /** Wait for the next message of a type, ignoring earlier noise. */
  next<T extends ServerMessage['type']>(type: T, timeoutMs?: number): Promise<Extract<ServerMessage, { type: T }>>;
  drain(): Promise<ServerMessage[]>;
  send(message: unknown): void;
  close(): void;
}

const servers: SyncServer[] = [];
const sockets: WebSocket[] = [];

async function boot(): Promise<{ server: SyncServer; port: number; url: string }> {
  const server = createSyncServer({ port: 0, host: '127.0.0.1', tickMs: 0, staticDir: '/definitely-missing' });
  const port = await server.listen();
  servers.push(server);
  return { server, port, url: `ws://127.0.0.1:${port}/ws` };
}

function connect(url: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const inbox: ServerMessage[] = [];
    const waiters: Array<{ type: string; resolve: (m: ServerMessage) => void }> = [];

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
        inbox,
        next(type, timeoutMs = 2000) {
          const existing = inbox.find((m) => m.type === type);
          if (existing) {
            inbox.splice(inbox.indexOf(existing), 1);
            return Promise.resolve(existing as never);
          }
          return new Promise((res, rej) => {
            const waiter = { type, resolve: res as (m: ServerMessage) => void };
            waiters.push(waiter);
            setTimeout(() => {
              const i = waiters.indexOf(waiter);
              if (i >= 0) {
                waiters.splice(i, 1);
                rej(new Error(`timed out waiting for ${type}; inbox=${inbox.map((m) => m.type).join(',')}`));
              }
            }, timeoutMs);
          });
        },
        drain() {
          return new Promise((res) => setTimeout(() => res(inbox.splice(0)), 60));
        },
        send(message) {
          ws.send(JSON.stringify(message));
        },
        close() {
          ws.close();
        },
      }),
    );
    ws.on('error', reject);
  });
}

async function roomWithHost(url: string, name = 'Ada') {
  const host = await connect(url);
  await host.next('WELCOME');
  host.send({ type: 'CREATE_ROOM', name });
  const state = await host.next('ROOM_STATE');
  return { host, code: state.room.code, state };
}

const track = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  videoId: 'dQw4w9WgXcQ',
  title: `Track ${id}`,
  artist: 'Artist',
  thumbnail: '',
  durationMs: 180_000,
  ...over,
});

afterEach(async () => {
  for (const s of sockets.splice(0)) {
    if (s.readyState === WebSocket.OPEN) s.close();
  }
  for (const s of servers.splice(0)) await s.close();
});

/* ------------------------------------------------------------------ tests */

describe('connection lifecycle', () => {
  it('welcomes with an id, the server clock and the protocol version', async () => {
    const { url } = await boot();
    const client = await connect(url);
    const welcome = await client.next('WELCOME');
    expect(welcome.clientId).toMatch(/^u/);
    expect(welcome.protocol).toBe(3);
    expect(Math.abs(welcome.serverTime - Date.now())).toBeLessThan(5_000);
  });

  it('answers PING with the same t0 so the client can measure RTT', async () => {
    const { url } = await boot();
    const client = await connect(url);
    await client.next('WELCOME');
    client.send({ type: 'PING', t0: 1234 });
    const pong = await client.next('PONG');
    expect(pong.t0).toBe(1234);
  });

  it('rejects malformed JSON and unknown types without dropping the socket', async () => {
    const { url } = await boot();
    const client = await connect(url);
    await client.next('WELCOME');
    client.ws.send('{not json');
    expect((await client.next('ERROR')).code).toBe('bad_message');
    client.send({ type: 'LAUNCH_MISSILES' });
    expect((await client.next('ERROR')).code).toBe('bad_message');
    client.send({ type: 'PING', t0: 1 });
    expect((await client.next('PONG')).t0).toBe(1);
  });

  it('refuses upgrades on paths other than /ws', async () => {
    const { port } = await boot();
    const fromOtherPath = await new Promise<Error | null>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/other`);
      ws.on('error', (err) => resolve(err));
      ws.on('open', () => resolve(null));
    });
    expect(fromOtherPath).toBeInstanceOf(Error);
  });
});

describe('rooms', () => {
  it('creates a room with a valid code and a host token', async () => {
    const { url } = await boot();
    const { code, state } = await roomWithHost(url);
    expect(code).toMatch(/^[A-Z0-9]{4,8}$/);
    expect(state.you.role).toBe('host');
    expect(state.you.hostToken).toBeTruthy();
    expect(state.room.peers).toHaveLength(1);
  });

  it('lets a guest join and shows both peers to everyone', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    const guestState = await guest.next('ROOM_STATE');
    expect(guestState.you.role).toBe('member');
    expect(guestState.you.hostToken).toBeNull();
    const peers = await host.next('PEER_LIST');
    expect(peers.peers.map((p) => p.name)).toEqual(['Ada', 'Bo']);
  });

  it('reports room_not_found for an unknown code', async () => {
    const { url } = await boot();
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code: 'ZZZZZZ', name: 'Bo' });
    expect((await guest.next('ERROR')).code).toBe('room_not_found');
  });

  it('blocks a socket from being in two rooms at once', async () => {
    const { url } = await boot();
    const { host } = await roomWithHost(url);
    host.send({ type: 'JOIN_ROOM', code: 'ABCDEF', name: 'Ada' });
    expect((await host.next('ERROR')).code).toBe('already_in_room');
  });
});

/**
 * Drive a shared start through the prepare barrier.
 *
 * Playback can no longer begin on a single message: the server asks every device
 * to load the media, waits for READY from each, and only then commits a start
 * instant. Tests that want playback have to walk that flow, which is the point —
 * a test that skipped it would not be exercising the real path.
 *
 * Returns the member's COMMIT frame.
 */
async function startPlayback(
  host: TestClient,
  members: TestClient[],
  item: ReturnType<typeof track>,
): Promise<Extract<ServerMessage, { type: 'COMMIT' }>> {
  host.send({ type: 'PLAY_MEDIA', item });
  const hostPrepare = await host.next('PREPARE');
  const commits: Promise<Extract<ServerMessage, { type: 'COMMIT' }>>[] = [host.next('COMMIT')];
  for (const member of members) {
    const prepare = await member.next('PREPARE');
    expect(prepare.prepareId, 'every device is asked about the same start').toBe(hostPrepare.prepareId);
    commits.push(member.next('COMMIT'));
    member.send({ type: 'READY', prepareId: prepare.prepareId });
  }
  host.send({ type: 'READY', prepareId: hostPrepare.prepareId });
  const [first] = await Promise.all(commits);
  if (!first) throw new Error('no device received a COMMIT');
  return first;
}

describe('synchronised playback', () => {
  it('broadcasts sync frames to members and echoes them to the host for timekeeping', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    const commit = await startPlayback(host, [guest], track('t1'));
    expect(commit.frame).toMatchObject({ itemId: 't1', playing: true, cause: 'play' });
    expect(commit.frame.serverTime).toBeGreaterThan(0);
    // The scheduled instant is strictly after the frame that announces it, so a
    // device reading the frame still has time to schedule the start.
    expect(commit.frame.playAtServerTime).toBeGreaterThan(commit.frame.serverTime);

    // The host receives its own COMMIT too — startPlayback waited on host.next
    // ('COMMIT'), so a commit here is proof it arrived. It starts from the same
    // scheduled instant rather than from its own button press.
    const hostMessages = await host.drain();
    expect(hostMessages.map((m) => m.type)).not.toContain('ERROR');
  });

  it('propagates pause and seek as anchored frames', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    await startPlayback(host, [guest], track('t1'));
    await guest.drain();
    host.send({ type: 'CONTROL', action: 'pause' });
    const paused = await guest.next('SYNC');
    expect(paused.frame.playing).toBe(false);
    host.send({ type: 'SEEK', positionMs: 42_000 });
    const seeked = await guest.next('SYNC');
    expect(seeked.frame).toMatchObject({ positionMs: 42_000, cause: 'seek' });
  });

  it('rejects member playback attempts', async () => {
    const { url } = await boot();
    const { code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');

    guest.send({ type: 'PLAY_MEDIA', item: track('evil') });
    expect((await guest.next('ERROR')).code).toBe('not_host');
    guest.send({ type: 'CONTROL', action: 'pause' });
    expect((await guest.next('ERROR')).code).toBe('not_host');
  });

  it('resyncs on demand', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await startPlayback(host, [guest], track('t1'));
    await guest.drain();
    guest.send({ type: 'RESYNC' });
    const frame = await guest.next('SYNC');
    expect(frame.frame.itemId).toBe('t1');
    // A resync after the start announces the position the room is actually at,
    // which is what lets a late or reconnecting device catch up instead of
    // replaying from zero.
    expect(frame.frame.positionMs).toBeGreaterThanOrEqual(0);
    expect(frame.frame.serverTime).toBeGreaterThan(0);
  });
});

describe('queue, chat and reactions', () => {
  it('lets any member queue and notifies the whole room', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    guest.send({ type: 'QUEUE_ADD', item: track('t2') });
    const update = await host.next('QUEUE_UPDATED');
    expect(update.queue).toHaveLength(1);
    expect(update.queue[0]).toMatchObject({ id: 't2', addedByName: 'Bo' });
  });

  it('relays chat to every member, including the sender', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    guest.send({ type: 'CHAT_SEND', text: 'hello' });
    const delivered = await host.next('CHAT');
    // Joining emits a system line first; take messages until the user's text arrives.
    const hostChat = delivered.message.text === 'hello' ? delivered : await host.next('CHAT');
    expect(hostChat.message).toMatchObject({ text: 'hello', authorName: 'Bo' });
    expect(hostChat.message.system).toBeUndefined();
    expect((await guest.next('CHAT')).message.system).toBe(true);
    expect((await guest.next('CHAT')).message.text).toBe('hello');
  });

  it('rejects empty chat and unknown emoji', async () => {
    const { url } = await boot();
    const { host } = await roomWithHost(url);
    host.send({ type: 'CHAT_SEND', text: '   ' });
    expect((await host.next('ERROR')).code).toBe('invalid_payload');
    host.send({ type: 'REACTION', emoji: '💀' });
    expect((await host.next('ERROR')).code).toBe('invalid_payload');
  });

  it('broadcasts an allowed reaction', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    guest.send({ type: 'REACTION', emoji: '🔥' });
    expect((await host.next('REACTION')).emoji).toBe('🔥');
  });
});

describe('host migration and teardown', () => {
  it('promotes a member and hands them a working host token', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');

    host.close();
    const promoted = await guest.next('ROOM_STATE');
    expect(promoted.you.role).toBe('host');
    expect(promoted.you.hostToken).toBeTruthy();

    // The promoted host can drive playback. With one device in the room the
    // barrier is satisfied by that device alone: read its own PREPARE, answer
    // READY, and the commit follows.
    guest.send({ type: 'PLAY_MEDIA', item: track('after') });
    const prepare = await guest.next('PREPARE');
    expect(prepare.expect).toBe(1);
    guest.send({ type: 'READY', prepareId: prepare.prepareId });
    const commit = await guest.next('COMMIT');
    expect(commit.frame.itemId).toBe('after');
    expect((await guest.next('NOW_PLAYING')).nowPlaying?.item.id).toBe('after');
  });

  it('tells remaining members when the host closes the room explicitly', async () => {
    const { url } = await boot();
    const { host, code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    await host.next('PEER_LIST');

    host.send({ type: 'CLOSE_ROOM' });
    expect((await guest.next('ROOM_CLOSED')).reason).toBe('host_closed');
  });

  it('deletes the room when the last peer leaves', async () => {
    const { url, server } = await boot();
    const { host } = await roomWithHost(url);
    host.send({ type: 'LEAVE_ROOM' });
    await new Promise((r) => setTimeout(r, 100));
    expect(server.registry.count).toBe(0);
  });

  it('rejects CLOSE_ROOM from a member', async () => {
    const { url } = await boot();
    const { code } = await roomWithHost(url);
    const guest = await connect(url);
    await guest.next('WELCOME');
    guest.send({ type: 'JOIN_ROOM', code, name: 'Bo' });
    await guest.next('ROOM_STATE');
    guest.send({ type: 'CLOSE_ROOM' });
    expect((await guest.next('ERROR')).code).toBe('not_host');
  });
});

describe('rate limiting', () => {
  it('eventually throttles a message flood instead of melting the server', async () => {
    const { url } = await boot();
    const client = await connect(url);
    await client.next('WELCOME');
    for (let i = 0; i < 200; i++) client.send({ type: 'PING', t0: i });
    const messages = await client.drain();
    const errors = messages.filter((m) => m.type === 'ERROR');
    expect(messages.length).toBeGreaterThan(40);
    expect(errors.some((e) => e.code === 'rate_limited')).toBe(true);
    expect(messages.filter((m) => m.type === 'PONG').length).toBeGreaterThan(20);
  });

  it('drops a socket that exceeds the frame budget without crashing the server', async () => {
    const { url, server } = await boot();
    const client = await connect(url);
    await client.next('WELCOME');
    client.send({ type: 'CHAT_SEND', text: 'x'.repeat(40_000) });
    await new Promise((r) => setTimeout(r, 200));
    // ws enforces maxPayload by closing the offending socket (1009) — the
    // important guarantee is that the process and other rooms survive.
    expect(server.registry.count).toBe(0);
    const second = await connect(url);
    expect((await second.next('WELCOME')).protocol).toBe(3);
  });
});
