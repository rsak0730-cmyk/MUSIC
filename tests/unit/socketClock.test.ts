/**
 * Clock estimation in the socket.
 *
 * The socket is where samples actually arrive, so it is where the policy has to
 * be right. These use a fake WebSocket and drive PONGs directly rather than
 * waiting on real timers.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomSocket } from '@/lib/socket';
import type { ServerMessage } from '@shared/protocol';

/** A WebSocket stand-in that lets a test deliver server messages by hand. */
class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.onclose?.();
  }
  deliver(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const original = globalThis.WebSocket;

function bootSocket() {
  FakeSocket.last = null;
  const clocks: Array<{ offsetMs: number; rttMs: number }> = [];
  const socket = new RoomSocket({
    url: 'ws://test/ws',
    onMessage: () => {},
    onState: () => {},
    onClock: (estimate) => clocks.push({ offsetMs: estimate.offsetMs, rttMs: estimate.rttMs }),
  });
  socket.connect();
  const ws = FakeSocket.last as unknown as FakeSocket;
  ws.onopen?.();
  return { socket, clocks, ws };
}

/**
 * Deliver a PONG with a given round trip and asymmetry.
 *
 * Real congestion is asymmetric — the reply is delayed more than the request —
 * and that is what corrupts an offset estimate. A symmetric delay would cancel
 * out and prove nothing, so `backHalf` controls how much of the round trip is
 * assumed to be on the return leg.
 */
function pong(ws: FakeSocket, rttMs: number, backHalf = 0.5) {
  const t0 = Date.now() - rttMs;
  const serverTime = t0 + rttMs * (1 - backHalf) + 5000; // server 5 s ahead
  ws.deliver({ type: 'PONG', t0, serverTime } as ServerMessage);
}

afterEach(() => {
  globalThis.WebSocket = original;
  vi.useRealTimers();
});

describe('socket clock estimation', () => {
  it('adopts a low-RTT sample over a congested one', () => {
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const { socket, ws } = bootSocket();
    // Congested sample: almost all of the delay is on the return leg, so it
    // reads the server clock as far more advanced than it is.
    pong(ws, 900, 0.95);
    const congested = socket.clock.offsetMs;
    pong(ws, 20, 0.5);
    expect(Math.abs(socket.clock.offsetMs - congested)).toBeGreaterThan(1);
    expect(socket.clock.rttMs).toBeLessThan(100);
  });

  it('forgets samples from before a reconnect', () => {
    // The offset measured on wifi must not be trusted after the device has
    // moved to cellular: the samples describe a path that no longer exists.
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const { socket, clocks, ws } = bootSocket();
    pong(ws, 40);
    pong(ws, 40);
    const before = clocks.length;
    expect(before).toBeGreaterThan(0);

    // A *new* socket opening is a reconnect.
    ws.onclose?.();
    socket.connect();
    FakeSocket.last?.onopen?.();

    pong(FakeSocket.last!, 400);
    // The first sample after the reset stands alone rather than being outvoted
    // by two clean pre-reconnect samples.
    expect(socket.clock.rttMs).toBeGreaterThan(100);
  });
});
