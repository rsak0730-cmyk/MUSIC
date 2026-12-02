import type { ClientMessage, ServerMessage } from '@shared/protocol';
import { socketUrl } from './server';
import { estimateClockOffset, foldClockSample, type ClockEstimate, type ClockState } from '@shared/sync';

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
  private estimate: ClockState = { offsetMs: 0, rttMs: 0, samples: 0, calibrated: false };
  /** How many times this socket has (re)connected; 1 after the first open. */
  private reconnects = 0;
  private readonly listeners = new Set<Listener<ConnectionState>>();
  private state: ConnectionState = 'connecting';
  private url: string;
  private pendingPingT0 = 0;

  constructor(private readonly options: SocketOptions) {
    this.url = options.url ?? defaultSocketUrl();
  }

  /**
   * Watch the browser's view of connectivity.
   *
   * `online` fires when the device rejoins a network, which is the moment the
   * path to the server is most likely to have changed — a phone that moved from
   * wifi to cellular, a laptop that woke up elsewhere. Recording it lets the
   * clock window be discarded before it asserts an offset measured somewhere
   * else. Returns a disposer; the socket owns no global listener permanently.
   */
  watchNetwork(): () => void {
    if (typeof window === 'undefined') return () => {};
    const onChange = (): void => {
      this.resetClock();
      // Re-measure immediately rather than waiting for the next scheduled ping:
      // the first seconds after a change are when a stale offset does the most
      // damage to a scheduled start.
      this.ping();
    };
    window.addEventListener('online', onChange);
    window.addEventListener('offline', onChange);
    return () => {
      window.removeEventListener('online', onChange);
      window.removeEventListener('offline', onChange);
    };
  }

  get currentState(): ConnectionState {
    return this.state;
  }

  get clock(): ClockEstimate {
    // The fold's own result, not a re-derivation from the raw window. Picking
    // the minimum-RTT sample here would quietly reinstate the policy the fold
    // replaced, and the two would disagree after a network change.
    return this.estimate;
  }

  /**
   * Discard the clock window and start measuring again.
   *
   * Called on reconnect and when the browser reports that the network changed.
   * The offset is left as it was rather than zeroed: keeping the old estimate
   * is better than claiming the server and this device agree on nothing, and
   * the next fold will pull it towards the new truth within a few samples.
   */
  resetClock(): void {
    this.samples = [];
    this.estimate = { ...this.estimate, samples: 0, calibrated: false };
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
      // A reconnected socket is a different path. Samples from before the
      // outage describe latency that no longer applies, so the window is reset
      // and re-measured; keeping them would hold the offset at a value measured
      // on a network the device is no longer on.
      if (this.reconnects > 0) this.resetClock();
      this.reconnects += 1;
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
        // A window of samples voted among themselves, preferring low-RTT ones.
        // The previous policy kept the single lowest-RTT sample forever: one
        // lucky measurement on a quiet moment pinned the offset, and it never
        // recovered when the network changed underneath it. foldClockSample is
        // the policy shared with the sync engine, so both halves of the client
        // agree about what time the server thinks it is.
        const folded = foldClockSample(
          this.estimate,
          sample,
          this.samples,
        );
        this.samples = folded.history;
        this.estimate = folded.state;
        this.options.onClock({ ...folded.state, serverOffset: folded.state.offsetMs });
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
