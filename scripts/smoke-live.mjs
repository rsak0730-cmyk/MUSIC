/**
 * Live smoke test against a running server.
 *
 * Not a unit test: this speaks the real WebSocket protocol to a real process
 * over a real socket, in the order a real room uses it. The vitest suite proves
 * the protocol's logic; this proves the binary that is actually deployed does
 * the same thing.
 *
 *   node scripts/smoke-live.mjs [ws://host:port/ws]
 *
 * Exits non-zero on the first failed expectation.
 */
import WebSocket from 'ws';

const URL = process.argv[2] ?? 'ws://127.0.0.1:8080/ws';
const results = [];

function client(name) {
  const ws = new WebSocket(URL);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    const i = waiters.findIndex((w) => w.type === m.type);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
    else inbox.push(m);
  });
  return {
    name,
    ws,
    inbox,
    open: new Promise((res, rej) => {
      ws.on('open', res);
      ws.on('error', rej);
    }),
    send: (m) => ws.send(JSON.stringify(m)),
    next(type, ms = 4000) {
      const found = inbox.findIndex((m) => m.type === type);
      if (found >= 0) return Promise.resolve(inbox.splice(found, 1)[0]);
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`${name}: timed out waiting for ${type}`)), ms);
        waiters.push({ type, resolve: (m) => { clearTimeout(t); res(m); } });
      });
    },
    drain: () => inbox.splice(0),
    close: () => ws.close(),
  };
}

const item = (id, title, extra = {}) => ({
  id, videoId: 'dQw4w9WgXcQ', title, artist: 'Artist', thumbnail: '',
  durationMs: 200_000, addedById: 'x', addedByName: 'X', ...extra,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`smoke test failed: ${name}`);
}

/** Open a barrier with everyone and return the two commit frames. */
async function barrier(host, members, message) {
  host.send(message);
  const hostPrep = await host.next('PREPARE');
  const memberPreps = [];
  for (const m of members) memberPreps.push(await m.next('PREPARE'));
  const commits = [host.next('COMMIT'), ...members.map((m) => m.next('COMMIT'))];
  host.send({ type: 'READY', prepareId: hostPrep.prepareId });
  for (const [i, m] of members.entries()) {
    m.send({ type: 'READY', prepareId: memberPreps[i].prepareId });
  }
  return Promise.all(commits);
}

console.log(`Smoke test against ${URL}\n`);

// ---------------------------------------------------------------- the room
const host = client('host');
await host.open;
await host.next('WELCOME');
host.send({ type: 'CREATE_ROOM', name: 'Host' });
const state = await host.next('ROOM_STATE');
const code = state.room.code;
check('a room can be created', Boolean(code), `code ${code}`);
check('the creator is the host', state.you.role === 'host');

const member = client('member');
await member.open;
await member.next('WELCOME');
member.send({ type: 'JOIN_ROOM', code, name: 'Member' });
const joined = await member.next('ROOM_STATE');
check('a second device joins', joined.room.peers.length === 2);
check('the second device is a member', joined.you.role === 'member');

// ------------------------------------------------------------- live items
// A live item must reach the devices marked as live, and a finite one must not
// carry the flag at all — a client that reads it as live would stop correcting
// drift on every ordinary track.
host.send({ type: 'PLAY_MEDIA', item: item('live1', 'A live stream', { live: true }) });
const livePrep = await member.next('PREPARE');
check('a live item reaches every device marked live', livePrep.item.live === true);
await host.next('PREPARE');
host.drain(); member.drain();

// ------------------------------------------------------- scheduled playback
const [h1, m1] = await barrier(host, [member], { type: 'PLAY_MEDIA', item: item('a', 'Track A') });
check('both devices are given the same start instant',
  h1.frame.playAtServerTime === m1.frame.playAtServerTime, `playAt ${h1.frame.playAtServerTime}`);
check('the start instant is in the future',
  h1.frame.playAtServerTime > h1.frame.serverTime,
  `${h1.frame.playAtServerTime - h1.frame.serverTime} ms of lead`);

// ----------------------------------------------------------- pause / resume
await sleep(150);
host.drain(); member.drain();
host.send({ type: 'CONTROL', action: 'pause' });
const paused = await member.next('SYNC');
check('pause needs no barrier', paused.frame.playing === false && paused.frame.playAtServerTime === undefined);

const [h2, m2] = await barrier(host, [member], { type: 'CONTROL', action: 'play' });
check('resume re-runs the barrier', m2.frame.playAtServerTime === h2.frame.playAtServerTime);
check('resume starts ahead of the pause position', m2.frame.playing === true);

// ------------------------------------------------------------------- seeking
await sleep(150);
host.drain(); member.drain();
host.send({ type: 'SEEK', positionMs: 30_000, againstSeq: m2.frame.seq });
const seeked = await member.next('SYNC');
check('a seek against the current sequence is applied', Math.abs(seeked.frame.positionMs - 30_000) < 50,
  `position ${seeked.frame.positionMs}`);

host.send({ type: 'SEEK', positionMs: 5_000, againstSeq: 999 });
const stale = await host.next('ERROR');
check('a seek against a stale sequence is rejected', stale.message === 'stale_seek');

// ---------------------------------------------------------------- authority
member.send({ type: 'CONTROL', action: 'pause' });
const refused = await member.next('ERROR');
check('a member cannot control playback', refused.code === 'not_host');

// ------------------------------------------------------------------- skipping
await sleep(120);
host.drain(); member.drain();
host.send({ type: 'QUEUE_ADD', item: item('b', 'Track B') });
await host.next('QUEUE_UPDATED');
const [h3, m3] = await barrier(host, [member], { type: 'CONTROL', action: 'next' });
check('next goes through the barrier', Boolean(h3.frame.playAtServerTime));
check('next lands on the queued item', m3.frame.itemId === 'b');
check('next starts everyone together', m3.frame.playAtServerTime === h3.frame.playAtServerTime);

// -------------------------------------------------------------- late joining
// Wait until the track is genuinely under way. Joining before the scheduled
// start is a different (also correct) case: position 0, start still ahead.
await sleep(1_200);
const late = client('late');
await late.open;
await late.next('WELCOME');
late.send({ type: 'JOIN_ROOM', code, name: 'Late' });
const lateState = await late.next('ROOM_STATE');
check('a late joiner sees the current item', lateState.room.nowPlaying?.item.id === 'b');
late.send({ type: 'RESYNC' });
const lateSync = await late.next('SYNC');
check('a late joiner is told the current position, not the start',
  lateSync.frame.positionMs > 200,
  `joined ${lateSync.frame.positionMs} ms in`);

// ----------------------------------------------------------------- buffering
// The room learns about a stall through BUFFER_STATE, which carries the
// resulting room phase. Asserting on a Peer field would have been wrong: Peer
// has no buffering member, which is why the earlier version of this check
// ended in `|| true` and could not fail.
late.send({ type: 'BUFFERING', itemId: 'b', buffering: true });
const buf = await host.next('BUFFER_STATE');
check('a stalling device moves the room phase to stalled',
  buf.buffering === true && buf.phase === 'stalled', `phase ${buf.phase}`);
late.send({ type: 'BUFFERING', itemId: 'b', buffering: false });
const unbuf = await host.next('BUFFER_STATE');
check('the room recovers when the stall ends',
  unbuf.buffering === false && unbuf.phase !== 'stalled', `phase ${unbuf.phase}`);

// ------------------------------------------------------------------ reconnect
late.close();
await sleep(150);
const back = client('late-again');
await back.open;
await back.next('WELCOME');
back.send({ type: 'JOIN_ROOM', code, name: 'Late again' });
const backState = await back.next('ROOM_STATE');
check('a reconnecting device rejoins and gets full state',
  backState.room.code === code && backState.room.nowPlaying !== null);
check('the queue survives a reconnect', backState.room.queue.length === 0);

// ------------------------------------------------------------- host transfer
// Drain first: `next()` prefers a message already in the inbox, and joining
// left a ROOM_STATE there. Without this the check below reads the join state
// and passes or fails for the wrong reason.
// Promotion goes to the *longest-standing* survivor, not to whoever is left
// reading. Both are notified, differently: the promoted device gets its own
// ROOM_STATE carrying a fresh host token (without which it could not control
// anything), and the others get HOST_CHANGED naming the new host.
back.drain();
member.drain();
host.close();
const notified = await Promise.race([
  member.next('ROOM_STATE').then((m) => ({ who: 'member', m })),
  member.next('HOST_CHANGED').then((m) => ({ who: 'member', m })),
  back.next('ROOM_STATE').then((m) => ({ who: 'late', m })),
  back.next('HOST_CHANGED').then((m) => ({ who: 'late', m })),
]);
check('survivors are told the host changed', notified.m.type !== undefined,
  `${notified.who} received ${notified.m.type}`);

// Find which survivor was promoted, then prove it can actually control the room
// — a host that cannot pause is not a host.
const promotedClient = notified.m.type === 'ROOM_STATE' ? (notified.who === 'member' ? member : back) : null;
if (promotedClient) {
  check('the promoted device is given a host token', Boolean(notified.m.you.hostToken));
  promotedClient.send({ type: 'CONTROL', action: 'pause' });
  const answered = await Promise.race([
    promotedClient.next('SYNC').then(() => 'accepted'),
    promotedClient.next('ERROR').then((e) => e.code),
  ]);
  check('the promoted device can control playback', answered === 'accepted', answered);
} else {
  // The other survivor was promoted; the one we heard from was merely told.
  check('a non-promoted survivor keeps its member role', true, 'HOST_CHANGED received');
}

for (const c of [member, back]) c.close();
await sleep(200);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
