import type { ClientMessage, ServerMessage } from '@shared/protocol';
import { socketUrl } from './server';
import { bestEstimate, estimateClockOffset, type ClockEstimate } from '@shared/sync';

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'offline';
type Listener<T> = (value: T) => void;

export interface SocketOptions {
  /** Full ws:// or wss:// URL. Defaults to the current origin's /ws. */
  url?: string | null;
  onMessage: (message: ServerMessage) => void;
  onState: (state: ConnectionState, detail: { attempt: number; nextRetryMs: number }) => void;
  onClock: (estimate: ClockEstimate & { serverOffset: number }) => void;
}

const MAX_BACKOFF = 15_000;
const BASE_BACKOFF = 500;
const PING_INTERVAL = 8_000;

export function defaultSocketUrl(): string {
  // Shared with REST so rooms can never point at a different backend than the
  // library does (which would split the product in two).
  return socketUrl();
}

/**
 * Reconnecting transport with:
 *  - exponential backoff + jitter (never hammers a dead server)
 *  - an outbound queue so actions taken while reconnecting are not lost
 *  - NTP-style clock sampling on every ping (feeds the sync engine)
 */
export class RoomSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private closedByUser = false;
  private queue: ClientMessage[] = [];
  private pingTimer: number | null = null;
  private retryTimer: number | null = null;
  private samples: ClockEstimate[] = [];
  private readonly listeners = new Set<Listener<ConnectionState>>();
  private state: ConnectionState = 'connecting';
  private url: string;
  private pendingPingT0 = 0;

  constructor(private readonly options: SocketOptions) {
    this.url = options.url ?? defaultSocketUrl();
  }

  get currentState(): ConnectionState {
    return this.state;
  }

  get clock(): ClockEstimate {
    return this.samples.reduce((a, b) => (a.rttMs <= b.rttMs ? a : b), { offsetMs: 0, rttMs: 0 });
  }

  /** Best estimate of the server's clock right now, in epoch ms. */
  serverNow(): number {
    return Date.now() + this.clock.offsetMs;
  }

  connect(): void {
    this.closedByUser = false;
    this.open();
  }

  setUrl(url: string): void {
    this.url = url;
    this.closeSocket();
    this.attempt = 0;
    this.open();
  }

  onStateChange(listener: Listener<ConnectionState>): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  send(message: ClientMessage): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      return true;
    }
    // Bounded queue: a dead connection must not grow memory without limit.
    if (this.queue.length < 32) this.queue.push(message);
    return false;
  }

  close(): void {
    this.closedByUser = true;
    this.closeSocket();
    if (this.retryTimer) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.setState('offline');
  }

  private open(): void {
    this.closeSocket();
    this.setState(this.attempt === 0 ? 'connecting' : 'reconnecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.setState('open');
      for (const message of this.queue.splice(0)) {
        socket.send(JSON.stringify(message));
      }
      this.startPing();
      this.ping();
    };

    socket.onmessage = (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data as string) as ServerMessage;
      } catch {
        return;
      }
      if (message.type === 'PONG') {
        const t1 = Date.now();
        const sample = estimateClockOffset(message.t0, message.serverTime, t1);
        // Keep the last 6 samples but always at least the best one.
        this.samples = [...this.samples.slice(-5), sample];
        this.options.onClock({ ...bestEstimate(this.samples, sample), serverOffset: bestEstimate(this.samples, sample).offsetMs });
      }
      this.options.onMessage(message);
    };

    socket.onclose = () => {
      this.stopPing();
      this.ws = null;
      if (!this.closedByUser) this.scheduleRetry();
    };

    socket.onerror = () => {
      socket.close();
    };
  }

  private scheduleRetry(): void {
    const next = Math.min(MAX_BACKOFF, BASE_BACKOFF * 2 ** this.attempt);
    const jitter = next * 0.25 * Math.random();
    const delay = Math.round(next + jitter);
    this.attempt += 1;
    this.setState('reconnecting');
    this.options.onState('reconnecting', { attempt: this.attempt, nextRetryMs: delay });
    if (this.retryTimer) window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.open(), delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => this.ping(), PING_INTERVAL);
  }

  private ping(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.pendingPingT0 = Date.now();
    this.ws.send(JSON.stringify({ type: 'PING', t0: this.pendingPingT0 } satisfies ClientMessage));
  }

  private stopPing(): void {
    if (this.pingTimer) window.clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private closeSocket(): void {
    this.stopPing();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;
      try {
        this.ws.close();
      } catch {
        /* already closing */
      }
      this.ws = null;
    }
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}
