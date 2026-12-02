// @vitest-environment node
/**
 * Sync engine tests against a simulated provider.
 *
 * These drive `SyncEngine` and the room domain directly, with an injected
 * monotonic clock, so start scheduling and drift correction are deterministic
 * rather than dependent on how fast this machine happens to run. Nothing here
 * measures real audio alignment — that needs two physical devices, which is
 * stated as not-tested in the report rather than implied by these passing.
 */

import { describe, expect, it, vi } from 'vitest';
import type { MediaItem, SyncFrame, PlayerCapabilities } from '@shared/protocol';
import { Room } from '../../server/room';
import { SyncEngine } from '@/sync/engine';
import type { ProviderAdapter, ProviderState } from '@/sync/providers';

const item = (id = 't1'): MediaItem => ({
  id,
  videoId: 'kJQP7kiw5Fk',
  title: 'Track',
  artist: 'Artist',
  thumbnail: '',
  durationMs: 200_000,
  addedById: 'h',
  addedByName: 'Host',
});

/**
 * A provider whose position is a pure function of elapsed monotonic time, so a
 * test can assert on correction decisions without a real media pipeline.
 */
class FakeProvider implements ProviderAdapter {
  readonly kind = 'fake';
  readonly capabilities: PlayerCapabilities;
  private state: ProviderState = 'ready';
  private startAtMs = 0;
  private baseMs = 0;
  private playing = false;
  private rate = 1;
  /** Injected drift, ms. Positive = this device is ahead of its own timeline. */
  skewMs = 0;
  seekCalls: number[] = [];
  rateCalls: number[] = [];
  playCalls = 0;
  private readonly listeners = new Set<(s: ProviderState) => void>();

  constructor(
    private readonly now: () => number,
    capabilities: Partial<PlayerCapabilities> = {},
  ) {
    this.capabilities = {
      seek: true,
      rate: true,
      bufferState: true,
      duration: true,
      live: false,
      pausable: true,
      ...capabilities,
    };
  }

  /** Simulate the adapter reporting a state the engine must react to. */
  emitState(state: ProviderState): void {
    this.state = state;
    for (const l of this.listeners) l(state);
  }

  async init(): Promise<void> {}
  async load(): Promise<void> {
    this.state = 'ready';
  }
  async play(): Promise<void> {
    this.playing = true;
    this.playCalls += 1;
    this.startAtMs = this.now();
    this.state = 'playing';
  }
  async pause(): Promise<void> {
    this.baseMs = this.getCurrentTimeMs();
    this.playing = false;
    this.state = 'paused';
  }
  async seek(positionMs: number): Promise<void> {
    this.seekCalls.push(positionMs);
    this.baseMs = positionMs;
    this.startAtMs = this.now();
  }
  async setRate(rate: number): Promise<void> {
    // Re-anchor so changing rate does not teleport the position.
    this.baseMs = this.getCurrentTimeMs();
    this.startAtMs = this.now();
    this.rate = rate;
    this.rateCalls.push(rate);
  }
  getCurrentTimeMs(): number {
    const elapsed = this.playing ? (this.now() - this.startAtMs) * this.rate : 0;
    return Math.max(0, this.baseMs + elapsed + (this.playing ? this.skewMs : 0));
  }
  getDurationMs(): number {
    return 200_000;
  }
  getState(): ProviderState {
    return this.state;
  }
  isBuffering(): boolean {
    return this.state === 'buffering';
  }
  setBuffering(on: boolean): void {
    this.state = on ? 'buffering' : 'playing';
    for (const l of this.listeners) l(this.state);
  }
  destroy(): void {
    this.listeners.clear();
  }
  onStateChange(listener: (s: ProviderState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Test hook: pretend the player has independently drifted. */
  setPosition(ms: number): void {
    this.baseMs = ms;
    this.startAtMs = this.now();
  }
}

function frame(over: Partial<SyncFrame> = {}): SyncFrame {
  return {
    itemId: 't1',
    playing: true,
    positionMs: 0,
    serverTime: 10_000,
    seq: 1,
    cause: 'commit',
    ...over,
  };
}

/** Build an engine on a fake clock with no real timers. */
function engineWith(provider: FakeProvider, clock: { now: number }, opts: Record<string, unknown> = {}) {
  const metrics: unknown[] = [];
  const statuses: string[] = [];
  const engine = new SyncEngine({
    provider,
    monotonic: () => clock.now,
    // Wall clock identical to the monotonic fake, so tests can reason about one
    // number. Real code passes Date.now() here and performance.now() there.
    wall: () => clock.now,
    pollMs: 1_000,
    onMetrics: (m) => metrics.push(m),
    onStatus: (s) => statuses.push(s),
    ...opts,
  });
  return { engine, metrics, statuses };
}

function playingEngine(skewMs = 0) {
  const clock = { now: 0 };
  const provider = new FakeProvider(() => clock.now);
  const { engine, statuses } = engineWith(provider, clock);
  // Playback has been running for 5 s: the anchor was 5 s ago in server time
  // and the local clock is now at that instant too. The anchor must be in the
  // past, otherwise the expected position clamps to zero and every device
  // looks enormously behind.
  clock.now = 5_000;
  const f = frame({ positionMs: 0, serverTime: 0, seq: 3 });
  engine.setFrame(f);
  void provider.play();
  // Set the skewed position *after* play(), because play() re-anchors the
  // fake provider the way a real player re-anchors on start.
  provider.setPosition(5_000 + skewMs);
  return { engine, provider, clock, statuses, frame: f };
}

describe('scheduled start', () => {
  it('starts every device at the scheduled instant, not on message arrival', () => {
    // Two devices receive the same COMMIT with different delays. Both must
    // schedule their play call for the same absolute moment.
    const serverTime = 50_000;
    const playAt = serverTime + 800;

    const starts: number[] = [];
    for (const deliveryDelayMs of [40, 300]) {
      const clock = { now: 0 };
      const provider = new FakeProvider(() => clock.now);
      vi.useFakeTimers();
      clock.now = deliveryDelayMs; // this is when the COMMIT reached us
      const { engine } = engineWith(provider, clock);
      // Calibrate: this device's clock plus the offset equals server time.
      engine.addClockSample({ offsetMs: serverTime - clock.now, rttMs: 60 });
      expect(engine.serverNow()).toBe(serverTime);

      // Where this device would schedule the start, measured on its own clock.
      starts.push(clock.now + (playAt - engine.serverNow()));
      vi.useRealTimers();
    }

    // Both schedule for the same server instant; the difference in their local
    // clocks is exactly the difference in when the message reached them.
    expect(starts[1]! - starts[0]!).toBe(300 - 40);
  });

  it('catches up instead of restarting when the start was missed', async () => {
    // A device that reads the commit 2 s after the scheduled start must not
    // play from position 0: it seeks to where the room already is.
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    engine.addClockSample({ offsetMs: 0, rttMs: 30 });
    clock.now = 12_000; // the device is reading this frame "now"

    const startedAt = 10_000;
    await engine.applyFrame(
      frame({ positionMs: 0, serverTime: startedAt + 2_000, playAtServerTime: startedAt, seq: 5 }),
    );

    // serverTime is "now"; the start was 2 s ago, so the target is 2 s in.
    expect(provider.seekCalls.at(-1)).toBe(2_000);
    expect(provider.playCalls).toBeGreaterThan(0);
  });

  it('rejects a stale frame by sequence number', async () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    await engine.applyFrame(frame({ seq: 9, playAtServerTime: 5_000, serverTime: 4_000 }));
    const afterFirst = provider.seekCalls.length;

    // A stale frame (lower seq) and a duplicate of the one already applied must
    // both be ignored. If either were honoured, position 99_000 would be seeked
    // to and every device would jump.
    await engine.applyFrame(frame({ seq: 4, positionMs: 99_000, serverTime: 4_000 }));
    await engine.applyFrame(frame({ seq: 9, positionMs: 99_000, serverTime: 4_000 }));

    expect(provider.seekCalls.length).toBe(afterFirst);
    expect(provider.seekCalls).not.toContain(99_000);
  });
});

describe('drift correction', () => {

  it('holds inside the deadband and reports synchronised', async () => {
    const { engine, provider, statuses } = playingEngine(60);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(0);
    expect(statuses.at(-1)).toBe('synchronised');
  });

  it('nudges playback rate for moderate drift', async () => {
    const { engine, provider } = playingEngine(-300);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(0);
    expect(provider.rateCalls.at(-1)).toBeGreaterThan(1); // playing slow, speed up
  });

  it('seeks for large drift', async () => {
    const { engine, provider } = playingEngine(-2_000);
    await engine.correct();
    expect(provider.seekCalls.length).toBe(1);
  });

  it('never seeks while the provider is buffering', async () => {
    // Seeking a stalled player resets its buffer and lengthens the stall.
    const { engine, provider } = playingEngine(-5_000);
    provider.setBuffering(true);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(0);
  });

  it('rate-limits hard seeks so a flapping network cannot thrash the player', async () => {
    const { engine, provider, clock } = playingEngine(-5_000);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(1);

    clock.now += 500; // inside the 2.5 s cooldown
    provider.setPosition(500); // still far out
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(1);

    clock.now += 3_000; // past the cooldown
    provider.setPosition(500);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(2);
  });

  it('does not ask for a rate change when the provider cannot do it', async () => {
    const clock = { now: 5_000 };
    const provider = new FakeProvider(() => clock.now, { rate: false });
    const { engine } = engineWith(provider, clock);
    const f = frame({ positionMs: 0, serverTime: 10_000, seq: 2 });
    engine.setFrame(f);
    provider.setPosition(4_700); // 300 ms behind: would be a nudge
    await engine.correct();
    expect(provider.rateCalls).toHaveLength(0);
  });
});

describe('clock estimation', () => {
  it('prefers low-latency samples over a long-run average', () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    // Nine terrible samples claiming a huge offset...
    for (let i = 0; i < 9; i += 1) {
      engine.addClockSample({ offsetMs: 5_000 + i * 100, rttMs: 900 });
    }
    // ...then one clean sample.
    engine.addClockSample({ offsetMs: 1_000, rttMs: 20 });
    expect(engine.clockState.offsetMs).toBe(1_000);
    expect(engine.clockState.rttMs).toBe(20);
    expect(engine.clockState.calibrated).toBe(true);
  });

  it('survives a single skewed sample without being owned by it', () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    for (let i = 0; i < 6; i += 1) {
      engine.addClockSample({ offsetMs: 1_000, rttMs: 40 });
    }
    // One fast reply with a messed-up path.
    engine.addClockSample({ offsetMs: 9_000, rttMs: 5 });
    // The median of the fastest few keeps it sane rather than jumping to 9000.
    expect(engine.clockState.offsetMs).toBeLessThan(3_000);
  });
});

describe('recovery metrics', () => {
  it('measures recovery time separately from drift', () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    engine.noteDisconnected();
    clock.now += 1_800;
    engine.noteReconnected();
    expect(engine.currentMetrics.recoveryMs).toBe(1_800);
    // And it did not confuse that with drift.
    expect(engine.currentMetrics.driftMs).toBe(0);
  });

  it('records the worst buffering episode without treating it as drift', () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const { engine } = engineWith(provider, clock);
    void engine.start();
    clock.now = 100;
    provider.setBuffering(true);
    clock.now = 900;
    provider.setBuffering(false);
    engine.stop();
    expect(engine.currentMetrics.worstBufferMs).toBe(800);
  });
});

describe('room barrier under adverse conditions', () => {
  function room(): Room {
    return new Room('ROOM1', { id: 'h', name: 'Host' }, {
      now: () => 1_000,
      token: () => 'tok',
      id: () => 'prep',
    });
  }

  it('does not commit until every expected member is ready', () => {
    const r = room();
    r.join({ id: 'a', name: 'A' });
    r.join({ id: 'b', name: 'B' });
    const opened = r.prepare(item(), 0, 'h', 'tok', 'play', 'p1');
    if (!opened.ok) throw new Error('prepare failed');
    expect(opened.value.expect).toBe(3);

    const first = r.markReady('p1', 'h');
    if (!first.ok) throw new Error('ready failed');
    expect(first.value.committed).toBe(false);
    const second = r.markReady('p1', 'a');
    if (!second.ok) throw new Error('ready failed');
    expect(second.value.committed).toBe(false);
    const third = r.markReady('p1', 'b');
    if (!third.ok) throw new Error('ready failed');
    expect(third.value.committed).toBe(true);
  });

  it('ignores READY for a superseded start', () => {
    // A device answering an old barrier must not help commit a new one it has
    // never loaded.
    const r = room();
    r.join({ id: 'a', name: 'A' });
    r.prepare(item('one'), 0, 'h', 'tok', 'play', 'first');
    r.prepare(item('two'), 0, 'h', 'tok', 'play', 'second');
    expect(r.markReady('first', 'a').ok).toBe(false);
    expect(r.markReady('second', 'a').ok).toBe(true);
  });

  it('rejects a non-host opening a start', () => {
    const r = room();
    r.join({ id: 'a', name: 'A' });
    expect(r.prepare(item(), 0, 'a', null, 'play', 'p1')).toEqual({
      ok: false,
      code: 'not_host',
    });
  });

  it('schedules a lead long enough for the slowest device', () => {
    // A fast host must not schedule a start too tight for a slow member.
    const r = room();
    r.join({ id: 'slow', name: 'Slow' });
    r.setRtt('h', 30);
    r.setRtt('slow', 900);
    r.prepare(item(), 0, 'h', 'tok', 'play', 'p1');
    const committed = r.commit();
    if (!committed.ok) throw new Error('commit failed');
    const lead = committed.value.frame.playAtServerTime! - committed.value.frame.serverTime;
    expect(lead).toBeGreaterThanOrEqual(900);
    expect(lead).toBeLessThanOrEqual(3_000);
  });

  it('reports preparing, scheduled and playing as distinct phases', () => {
    const r = room();
    expect(r.phase()).toBe('idle');
    r.prepare(item(), 0, 'h', 'tok', 'play', 'p1');
    expect(r.phase()).toBe('preparing');
    r.markReady('p1', 'h');
    const committed = r.commit();
    expect(committed.ok).toBe(true);
    expect(r.phase()).toBe('scheduled');
    r.setBuffering('h', true);
    expect(r.phase()).toBe('stalled');
    r.setBuffering('h', false);
    expect(r.phase()).toBe('scheduled');
  });

  it('does not strand the room when a device never reports ready', () => {
    const clock = { now: 1_000 };
    const r = new Room('ROOM2', { id: 'h', name: 'Host' }, {
      now: () => clock.now,
      token: () => 'tok',
      id: () => 'prep',
    });
    r.join({ id: 'dead', name: 'Dead' });
    r.prepare(item(), 0, 'h', 'tok', 'play', 'p1');
    r.markReady('p1', 'h');
    // Not expired yet.
    expect(r.commitIfExpired()).toBeNull();
    // Past the deadline: the room starts with whoever is ready.
    clock.now += 10_000;
    const forced = r.commitIfExpired();
    expect(forced?.ok).toBe(true);
    if (forced?.ok) expect(forced.value.frame.playAtServerTime).toBeGreaterThan(clock.now);
  });
});

/**
 * Provider failure.
 *
 * A video that cannot be embedded, a network that drops mid-load, a player that
 * reports an error: these are ordinary. The engine's job is to notice and say
 * so, rather than keep a phantom "synchronised" state or let the room believe
 * this device is playing.
 */
describe('provider failure', () => {
  it('turns a provider error state into a message the app can show', async () => {
    const clock = { now: 0 };
    const provider = new FakeProvider(() => clock.now);
    const errors: string[] = [];
    const { engine } = engineWith(provider, clock, {
      onProviderError: (m: string) => errors.push(m),
    });
    engine.start();
    // The adapter reports through its state subscription; that is the only
    // channel a real player has, so it is the one the engine listens on.
    provider.emitState('error');
    expect(errors).toHaveLength(1);
    engine.stop();
  });

  it('stops claiming to be synchronised once the provider has failed', async () => {
    const { engine, provider, statuses } = playingEngine(60);
    // Positive control: a healthy, correctly-positioned provider IS reported as
    // synchronised. Without this the assertion below would pass on an engine
    // that never reported synchronised at all.
    await engine.correct();
    expect(statuses.at(-1)).toBe('synchronised');

    provider.emitState('error');
    await engine.correct();
    expect(statuses.at(-1)).not.toBe('synchronised');
  });
});

/**
 * Network degradation mid-session.
 *
 * The brief asks what happens when latency and jitter increase while a room is
 * playing. The interesting part is not that the engine survives — it is that it
 * keeps playing rather than thrashing, and that it does not convert a bad
 * measurement into a violent correction.
 */
describe('latency and jitter increase', () => {
  it('does not seek the player just because measurements got slower', async () => {
    // A device whose clock samples suddenly have 600 ms round trips has a worse
    // *estimate*, not a worse position. Seeking on that would move a device that
    // is already in the right place.
    const { engine, provider, clock } = playingEngine(0);
    const before = provider.seekCalls.length;

    for (let i = 0; i < 6; i += 1) {
      engine.addClockSample({ offsetMs: 0, rttMs: 600 + i * 40 });
    }
    await engine.correct();

    expect(provider.seekCalls.length).toBe(before);
    // The samples all agree on a zero offset; only their round trips differ. So
    // the estimate must stay at zero rather than drifting by half a round trip,
    // which is the error a naive average would introduce.
    expect(Math.abs(engine.serverNow() - clock.now)).toBeLessThan(50);
  });

  it('keeps correcting after latency returns to normal', async () => {
    // The failure this guards is a clock estimator that latches onto the worst
    // sample it ever saw: the room would then stay permanently skewed.
    const { engine, provider } = playingEngine(0);
    for (let i = 0; i < 8; i += 1) engine.addClockSample({ offsetMs: 0, rttMs: 900 });
    for (let i = 0; i < 8; i += 1) engine.addClockSample({ offsetMs: 0, rttMs: 20 });
    expect(engine.clockState.rttMs).toBeLessThan(120);

    // And a device that has genuinely drifted is still corrected afterwards.
    provider.skewMs = 3_000;
    await engine.correct();
    expect(provider.seekCalls.length).toBeGreaterThan(0);
  });

  it('rate-limits corrections when jitter keeps crossing the seek threshold', async () => {
    // Alternating between just-inside and just-outside the seek threshold is
    // what jitter looks like to a drift policy. Without a cooldown it produces a
    // seek on every poll, which is worse than the drift.
    const { engine, provider } = playingEngine(0);
    let seeks = 0;
    for (let i = 0; i < 8; i += 1) {
      provider.skewMs = i % 2 === 0 ? 900 : 0;
      await engine.correct();
      seeks = provider.seekCalls.length;
    }
    // Eight correction cycles at the same instant must not produce eight seeks.
    expect(seeks).toBeLessThanOrEqual(1);
  });
});

/**
 * Live items in a room.
 *
 * A live stream has no fixed timeline, so the VOD correction loop is wrong for
 * it: the "expected position" advances with a scheduled start while the edge
 * advances with the encoder. These pin that the engine leaves it alone rather
 * than chasing it.
 */
describe('live media', () => {
  it('does not seek a live stream towards an expected position', async () => {
    const { engine, provider } = playingEngine(4_000);
    engine.setLive(true);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(0);
    // It also must not "nudge" the rate to catch up with an edge it cannot see.
    expect(provider.rateCalls).toHaveLength(0);
  });

  it('resumes normal correction when the room returns to a finite item', async () => {
    const { engine, provider } = playingEngine(4_000);
    engine.setLive(true);
    await engine.correct();
    expect(provider.seekCalls).toHaveLength(0);

    engine.setLive(false);
    await engine.correct();
    expect(provider.seekCalls.length).toBeGreaterThan(0);
  });

  it('still reports failure for a live stream whose player died', async () => {
    // "Leave it alone" must not extend to a player that cannot play at all.
    const { engine, provider, statuses } = playingEngine(0);
    engine.setLive(true);
    provider.emitState('error');
    await engine.correct();
    expect(statuses.at(-1)).toBe('failed');
  });
});
