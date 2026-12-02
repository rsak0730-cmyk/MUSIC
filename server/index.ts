/**
 * SyncBeat room server.
 *
 * One process serves three things on one origin/port:
 *   1. `/ws`         the realtime room protocol (WebSocket)
 *   2. `/api/config` runtime configuration (never committed secrets)
 *   3. the built SPA from `dist/` (in dev, Vite proxies 1 and 2 instead)
 *
 * Run: `node server/index.ts` (Node >= 22.6 strips TypeScript natively).
 */

import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

import {
  LIMITS,
  PROTOCOL_VERSION,
  normaliseRoomCode,
  parseClientMessage,
  type ErrorCode,
  type MediaItem,
  type Peer,
  type ServerMessage,
} from '../shared/protocol.ts';
import { RoomRegistry } from './registry.ts';
import { Room, stripControlCharacters } from './room.ts';
import { createDb, type Db } from './db.ts';
import { createRepos, type Repos } from './repo.ts';
import { AuthService } from './auth.ts';
import { createProviders, type ProviderRegistry } from './providers/index.ts';
import { createServices, type AppServices } from './services.ts';
import { buildRouter } from './routes.ts';

export interface SyncServerOptions {
  port?: number;
  host?: string;
  now?: () => number;
  token?: () => string;
  /** Directory containing the built client. Missing directory = API/WS only. */
  staticDir?: string;
  /** Extra origins allowed to open the socket (besides same-host). */
  allowedOrigins?: string[];
  youtubeApiKey?: string | null;
  /** Disable the 2 s sync ticker (tests drive frames explicitly). */
  tickMs?: number;
  /** Postgres URL; omit to use the embedded PGlite database. */
  databaseUrl?: string | null;
  /** PGlite data directory or ':memory:'. */
  pglitePath?: string;
  /** Optional fetch override so provider calls can be stubbed in tests. */
  fetcher?: typeof fetch;
}

interface Client {
  id: string;
  socket: WebSocket;
  roomCode: string | null;
  hostToken: string | null;
  name: string;
  ip: string;
  tokens: number;
  lastRefill: number;
  alive: boolean;
}

export interface SyncServer {
  httpServer: HttpServer;
  wss: WebSocketServer;
  registry: RoomRegistry;
  listen: () => Promise<number>;
  close: () => Promise<void>;
  /** Exposed for tests that need to inspect state. */
  clients: Map<string, Client>;
  /** Ready once the database has migrated and services exist. */
  ready: Promise<{ db: Db; repos: Repos; auth: AuthService; services: AppServices; providers: ProviderRegistry } | null>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const here = fileURLToPath(new URL('.', import.meta.url));

export function createSyncServer(options: SyncServerOptions = {}): SyncServer {
  const now = options.now ?? Date.now;
  const registry = new RoomRegistry(options.token ? { now, token: options.token } : { now });
  const staticDir = resolve(options.staticDir ?? join(here, '..', 'dist'));
  const hasStatic = existsSync(join(staticDir, 'index.html'));
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const youtubeApiKey = options.youtubeApiKey ?? process.env.YOUTUBE_API_KEY ?? null;

  const clients = new Map<string, Client>();
  const sockets = new WeakMap<WebSocket, Client>();
  let clientSeq = 0;

  const send = (socket: WebSocket, message: ServerMessage): void => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const error = (client: Client, code: ErrorCode, message?: string): void => {
    send(client.socket, { type: 'ERROR', code, message: message ?? code });
  };

  /* ------------------------------------------------------------- services */

  const router = buildRouter();
  let booting = true;
  let services: AppServices | null = null;
  let bootPromise: SyncServer['ready'] = Promise.resolve(null);

  // Sliding-window limiter keyed by IP + route group (REST). The WS protocol
  // keeps its own token bucket, which is tighter because frames are cheap.
  const hits = new Map<string, { count: number; reset: number }>();
  /**
   * Per-IP sliding window.
   *
   * Bucketed every route: a single page view legitimately fires a dozen calls
   * (recommendations, likes, history, playlists, providers...), so bucketing by
   * path meant the next navigation got 429s. The limit is a burst size a human
   * cannot reach by clicking, while still stopping scripted abuse. Auth keeps a
   * much tighter budget because that is the credential-guessing surface.
   */
  const rateLimit = (key: string): boolean => {
    const nowMs = now();
    const windowMs = 60_000;
    const limit = key.includes(':auth') ? 20 : 60;
    const entry = hits.get(key);
    if (!entry || entry.reset < nowMs) {
      hits.set(key, { count: 1, reset: nowMs + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
  if (typeof setInterval === 'function') {
    const cleanup = setInterval(() => {
      const t = now();
      for (const [key, entry] of hits) if (entry.reset < t) hits.delete(key);
    }, 60_000);
    cleanup.unref?.();
  }

  /**
   * CSRF guard for browser writes.
   *
   * Compares the Origin host against the request's own Host header. That is
   * correct behind any proxy or tunnel (the Host the browser used is the Host
   * the proxy forwards) and does not depend on the port this process bound —
   * checking the bound port broke writes through the Vite dev proxy.
   */
  const allowOrigin = (origin: string | undefined, host: string | undefined): boolean => {
    if (!origin) return true; // same-origin navigations and non-browser clients omit it
    if (allowedOrigins.has(origin)) return true;
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return false;
    }
    return Boolean(host) && originHost === host;
  };

  const routerDeps = {
    auth: {
      fromCookie: async (cookie: string | null) => (services ? services.auth.fromCookie(cookie) : null),
      logout: async (cookie: string | null) => (services ? services.auth.logout(cookie) : undefined),
    } as unknown as AuthService,
    get services(): AppServices {
      if (!services) throw new Error('services_unavailable');
      return services;
    },
    rateLimit,
    allowOrigin,
  };

  /* ---------------------------------------------------------------- HTTP */

  /**
   * CORS for the Android shell.
   *
   * The web client is same-origin and never needs these headers. The APK is not:
   * it serves its assets from `https://localhost` and calls this server across
   * origins, with an `Origin: https://localhost` on every request (Capacitor's
   * WebView does not send `null`). Without `allow-credentials` the session
   * cookie is dropped and the user is logged out on every launch, which would
   * make the APK a second-class product.
   *
   * Only origins on the explicit allowlist are echoed back — never `*`, which
   * is incompatible with credentialed requests and would be unsafe anyway.
   */
  const corsHeaders = (req: IncomingMessage): Record<string, string> => {
    const origin = req.headers.origin;
    if (!origin) return {};
    const permitted =
      allowedOrigins.has(origin) ||
      allowedOrigins.has('*') ||
      origin === `http://${req.headers.host}` ||
      origin === `https://${req.headers.host}`;
    if (!permitted) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,last-event-id',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  };

  const httpServer = createServer(async (req, res) => {
    setSecurityHeaders(res);
    const url = new URL(req.url ?? '/', 'http://localhost');

    const cors = corsHeaders(req);
    for (const [key, value] of Object.entries(cors)) res.setHeader(key, value);

    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    if (booting) {
      // API requests that arrive during DB migration get a clear retryable answer
      // instead of a 404 (the SPA itself is served immediately below).
      if (url.pathname.startsWith('/api/')) {
        res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' });
        res.end(JSON.stringify({ error: 'starting' }));
        return;
      }
    } else if (!services && url.pathname.startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'database_unavailable' }));
      return;
    } else if (await router.handle(req, res, routerDeps)) {
      return;
    }

    await serveStatic(req, res, url.pathname);
  });

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!hasStatic) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(
        'SyncBeat API is running, but the client has not been built.\n' +
          'Run `npm run build` then `npm start`, or use `npm run dev`.\n',
      );
      return;
    }

    let filePath = safeJoin(staticDir, pathname);
    if (!filePath) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    const info = await stat(filePath).catch(() => null);
    if (!info || info.isDirectory()) {
      // SPA fallback: /room/ABCDEF and friends all boot the app shell.
      filePath = join(staticDir, 'index.html');
      res.setHeader('Cache-Control', 'no-cache');
    } else if (filePath.includes(`${sep}assets${sep}`)) {
      // Vite emits content-hashed filenames under /assets.
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }

    res.setHeader('Content-Type', MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream');
    if (req.method === 'HEAD') {
      res.writeHead(200).end();
      return;
    }
    res.writeHead(200);
    createReadStream(filePath)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  /* ----------------------------------------------------------- WebSocket */

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: LIMITS.maxFrameBytes,
    perMessageDeflate: false,
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!originAllowed(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  function originAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    // Non-browser clients (tests, native shells) send no Origin.
    if (!origin) return true;
    if (allowedOrigins.has(origin) || allowedOrigins.has('*')) return true;
    try {
      const host = new URL(origin).host;
      return host === req.headers.host;
    } catch {
      return false;
    }
  }

  wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
    const client: Client = {
      id: `u${(++clientSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      socket,
      roomCode: null,
      hostToken: null,
      name: 'Guest',
      ip: req.socket.remoteAddress ?? 'unknown',
      tokens: LIMITS.rateLimit.capacity,
      lastRefill: now(),
      alive: true,
    };
    clients.set(client.id, client);
    sockets.set(socket, client);
    send(socket, { type: 'WELCOME', clientId: client.id, serverTime: now(), protocol: PROTOCOL_VERSION });

    socket.on('pong', () => {
      client.alive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      if (!takeToken(client)) {
        error(client, 'rate_limited', 'Slow down');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        error(client, 'bad_message');
        return;
      }
      const message = parseClientMessage(parsed);
      if (!message) {
        error(client, 'bad_message');
        return;
      }
      handle(client, message);
    });

    // Order matters. dropFromRoom() promotes a survivor when the departing
    // client was the host, and it reaches that survivor through this map. Deleting
    // the departing client first is correct — but deleting it *instead of* the
    // survivor is not the risk here; the risk is deleting the promoted client,
    // which cannot happen. Kept as a single call so a double-fire of close and
    // error cannot leave a half-processed room.
    let dropped = false;
    const onGone = (): void => {
      if (dropped) return;
      dropped = true;
      clients.delete(client.id);
      dropFromRoom(client, false);
    };
    socket.on('close', onGone);
    socket.on('error', onGone);
  });

  function takeToken(client: Client): boolean {
    const refill = ((now() - client.lastRefill) / 1000) * LIMITS.rateLimit.refillPerSecond;
    client.tokens = Math.min(LIMITS.rateLimit.capacity, client.tokens + refill);
    client.lastRefill = now();
    if (client.tokens < 1) return false;
    client.tokens -= 1;
    return true;
  }

  const broadcast = (roomCode: string, message: ServerMessage, excludeId?: string): void => {
    for (const client of clients.values()) {
      if (client.roomCode !== roomCode) continue;
      if (excludeId && client.id === excludeId) continue;
      send(client.socket, message);
    }
  };

  const peerListFor = (roomCode: string): Peer[] | null => {
    const room = registry.get(roomCode);
    return room ? room.peerList() : null;
  };

  const broadcastPeers = (roomCode: string): void => {
    const peers = peerListFor(roomCode);
    if (peers) broadcast(roomCode, { type: 'PEER_LIST', peers });
  };

  /* ------------------------------------------- scheduled start (transport) */

  /**
   * Broadcast the prepare barrier and arm its deadline.
   *
   * The deadline is enforced by a timer rather than only by the caller, because
   * the room must not hang if the last device never answers: a member with a
   * dead player, a device that slept mid-load, or one that simply lied. When it
   * fires, the room starts with whoever is ready and the straggler catches up.
   */
  const openBarrier = (
    roomCode: string,
    opened: { prepareId: string; expect: number; deadline: number; item: MediaItem; positionMs: number },
  ): void => {
    broadcast(roomCode, {
      type: 'PREPARE',
      prepareId: opened.prepareId,
      item: opened.item,
      positionMs: opened.positionMs,
      expect: opened.expect,
      deadlineServerTime: opened.deadline,
    });
    const room = registry.get(roomCode);
    if (!room) return;
    const wait = Math.max(0, opened.deadline - now());
    const timer = setTimeout(() => {
      const live = registry.get(roomCode);
      if (!live) return;
      const open = live.openPrepare;
      // Only commit if this is still the barrier we armed. A newer start request
      // replaces the pending barrier; committing then would start the old one.
      if (!open || open.prepareId !== opened.prepareId) return;
      commitBarrier(live, roomCode);
    }, wait);
    timer.unref?.();
  };

  /**
   * Close the barrier, commit a scheduled start, and tell everyone.
   *
   * The COMMIT goes to every member including the host, by design: the host's
   * own player must start from the same scheduled instant as everyone else's,
   * not from its button press.
   */
  const commitBarrier = (room: Room, roomCode: string): void => {
    const result = room.commit();
    if (!result.ok) return;
    const snapshot = room.snapshot();
    broadcast(roomCode, { type: 'NOW_PLAYING', nowPlaying: snapshot.nowPlaying });
    broadcast(roomCode, { type: 'QUEUE_UPDATED', queue: snapshot.queue });
    broadcast(roomCode, { type: 'COMMIT', frame: result.value.frame });
    broadcast(roomCode, { type: 'SYNC', frame: result.value.frame });
  };

  /* ------------------------------------------------------------- handlers */

  function handle(client: Client, message: ReturnType<typeof parseClientMessage> & {}): void {
    const room = client.roomCode ? registry.get(client.roomCode) : undefined;

    switch (message.type) {
      case 'PING': {
        send(client.socket, { type: 'PONG', t0: message.t0, serverTime: now() });
        if (room && client.roomCode) {
          room.setRtt(client.id, now() - message.t0);
        }
        return;
      }

      case 'CREATE_ROOM': {
        if (client.roomCode) return error(client, 'already_in_room');
        const result = registry.create({ id: client.id, name: message.name }, message.code);
        if ('error' in result) {
          return error(client, result.error === 'invalid_code' ? 'invalid_code' : 'server_busy');
        }
        client.roomCode = result.room.code;
        client.hostToken = result.room.hostToken;
        client.name = message.name;
        sendRoomState(client, result.room.code);
        return;
      }

      case 'JOIN_ROOM': {
        if (client.roomCode) return error(client, 'already_in_room');
        const code = normaliseRoomCode(message.code);
        const target = registry.get(code);
        if (!target) return error(client, 'room_not_found');
        const joinResult = target.join({ id: client.id, name: message.name });
        if (!joinResult.ok) return error(client, joinResult.code);
        client.roomCode = target.code;
        client.name = message.name;
        sendRoomState(client, target.code);
        broadcastPeers(target.code);
        sendSystemChat(target.code);
        const frame = target.frame('join');
        if (frame) broadcast(target.code, { type: 'SYNC', frame });
        return;
      }

      case 'LEAVE_ROOM': {
        if (!room) return error(client, 'not_in_room');
        dropFromRoom(client, false);
        return;
      }

      case 'SET_NAME': {
        if (!room) return error(client, 'not_in_room');
        const result = room.setName(client.id, message.name);
        if (!result.ok) return error(client, result.code);
        broadcastPeers(room.code);
        return;
      }

      case 'RESYNC': {
        if (!room) return error(client, 'not_in_room');
        // A full snapshot, not just a position. A device that reconnected or
        // slept needs the queue, the chat and the peer list too; sending only a
        // SYNC frame left it with a position and no room around it, which is
        // the recovery gap this fixes.
        sendRoomState(client, room.code);
        broadcastPeers(room.code);
        const frame = room.frame('tick');
        if (frame) send(client.socket, { type: 'SYNC', frame });
        return;
      }

      case 'PLAY_MEDIA': {
        if (!room) return error(client, 'not_in_room');
        const opened = room.prepare(message.item, 0, client.id, client.hostToken, 'play');
        if (!opened.ok) return error(client, opened.code);
        openBarrier(room.code, opened.value);
        return;
      }

      case 'PLAY_QUEUE_ITEM': {
        if (!room) return error(client, 'not_in_room');
        const item = room.snapshot().queue.find((q) => q.id === message.itemId);
        if (!item) return error(client, 'invalid_payload');
        const opened = room.prepare(item, 0, client.id, client.hostToken, 'track');
        if (!opened.ok) return error(client, opened.code);
        openBarrier(room.code, opened.value);
        return;
      }

      case 'CONTROL': {
        if (!room) return error(client, 'not_in_room');
        if (message.action === 'next' || message.action === 'previous') {
          // Skipping is a media change, so it takes the same barrier as any
          // other one. The previous implementation advanced nowPlaying and
          // broadcast a bare SYNC with no playAtServerTime, which meant every
          // device started the new item whenever the frame happened to arrive —
          // the very thing the barrier exists to prevent.
          const skip = room.peekSkip(message.action);
          if (!skip.item) {
            // Nothing to skip to. For `next` that is the end of the queue, which
            // is a stop rather than an error; `previous` with no history is a
            // no-op the client can simply ignore.
            if (skip.atEnd) {
              // Stopping is a state change every device must see, not just a
              // local decision by the host.
              const stopped = room.setPlaying(false, client.id, client.hostToken);
              if (!stopped.ok) return error(client, stopped.code);
              broadcast(room.code, { type: 'NOW_PLAYING', nowPlaying: room.snapshot().nowPlaying });
              broadcast(room.code, { type: 'SYNC', frame: stopped.value });
            }
            return;
          }
          const opened = room.prepare(skip.item, 0, client.id, client.hostToken, 'play');
          if (!opened.ok) return error(client, opened.code);
          openBarrier(room.code, opened.value);
          return;
        }
        if (message.action === 'play') {
          // Authority is checked before state. Answering "invalid_payload" to a
          // non-host would leak whether anything is playing, and the test above
          // (and any client) is right to expect not_host first.
          if (!room.isHost(client.id)) return error(client, 'not_host');
          // Resume is a shared start: the members that were paused must begin at
          // the same instant or they will be out of step for the rest of the
          // track. Re-running the barrier costs one round trip and buys that.
          const playing = room.snapshot().nowPlaying;
          if (!playing) return error(client, 'invalid_payload');
          const opened = room.prepare(
            playing.item,
            playing.positionMs,
            client.id,
            client.hostToken,
            'play',
          );
          if (!opened.ok) return error(client, opened.code);
          openBarrier(room.code, opened.value);
          return;
        }
        const result = room.setPlaying(false, client.id, client.hostToken);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'NOW_PLAYING', nowPlaying: room.snapshot().nowPlaying });
        broadcast(room.code, { type: 'SYNC', frame: result.value });
        return;
      }

      case 'SEEK': {
        if (!room) return error(client, 'not_in_room');
        // Stale-command rejection. The slider sends one seek on release; if the
        // room advanced between the drag starting and the release, that seek was
        // aimed at a timeline nobody is on any more and applying it would yank
        // every device backwards.
        const snapshot = room.snapshot();
        const currentSeq = snapshot.nowPlaying?.seq ?? 0;
        if (typeof message.againstSeq === 'number' && message.againstSeq !== currentSeq) {
          send(client.socket, {
            type: 'ERROR',
            code: 'invalid_payload',
            message: 'stale_seek',
          });
          return;
        }
        const result = room.seek(message.positionMs, client.id, client.hostToken);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'NOW_PLAYING', nowPlaying: room.snapshot().nowPlaying });
        broadcast(room.code, { type: 'SYNC', frame: result.value });
        return;
      }

      case 'READY': {
        if (!room) return error(client, 'not_in_room');
        const result = room.markReady(message.prepareId, client.id, message.capabilities);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, {
          type: 'READY_PROGRESS',
          prepareId: message.prepareId,
          ready: result.value.ready,
          expect: result.value.expect,
        });
        if (result.value.committed) commitBarrier(room, room.code);
        return;
      }

      case 'BUFFERING': {
        if (!room) return error(client, 'not_in_room');
        room.setBuffering(client.id, message.buffering);
        broadcast(room.code, {
          type: 'BUFFER_STATE',
          peerId: client.id,
          buffering: message.buffering,
          phase: room.phase(),
        });
        return;
      }

      case 'ENDED': {
        if (!room) return error(client, 'not_in_room');
        // Members' ENDED is advisory: only the host's own playback advances.
        if (!room.isHost(client.id)) return;
        const result = room.ended(message.itemId);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'NOW_PLAYING', nowPlaying: room.snapshot().nowPlaying });
        broadcast(room.code, { type: 'QUEUE_UPDATED', queue: room.snapshot().queue });
        if (result.value) broadcast(room.code, { type: 'SYNC', frame: result.value });
        return;
      }

      case 'QUEUE_ADD': {
        if (!room) return error(client, 'not_in_room');
        const result = room.queueAdd(
          { ...message.item, addedById: client.id, addedByName: client.name },
          client.id,
        );
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'QUEUE_UPDATED', queue: result.value });
        return;
      }

      case 'QUEUE_REMOVE': {
        if (!room) return error(client, 'not_in_room');
        const result = room.queueRemove(message.itemId, client.id);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'QUEUE_UPDATED', queue: result.value });
        return;
      }

      case 'QUEUE_MOVE': {
        if (!room) return error(client, 'not_in_room');
        const result = room.queueMove(message.itemId, message.toIndex, client.id);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'QUEUE_UPDATED', queue: result.value });
        return;
      }

      case 'QUEUE_CLEAR': {
        if (!room) return error(client, 'not_in_room');
        const result = room.queueClear(client.id, client.hostToken);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'QUEUE_UPDATED', queue: result.value });
        return;
      }

      case 'CHAT_SEND': {
        if (!room) return error(client, 'not_in_room');
        // Strip control characters only; length is validated (not silently
        // truncated) so an over-long message is answered with invalid_payload
        // instead of being quietly accepted in shortened form.
        const result = room.chat(stripControlCharacters(message.text), client.id);
        if (!result.ok) return error(client, result.code);
        broadcast(room.code, { type: 'CHAT', message: result.value });
        return;
      }

      case 'REACTION': {
        if (!room) return error(client, 'not_in_room');
        if (!LIMITS.reactionEmojis.includes(message.emoji as (typeof LIMITS.reactionEmojis)[number])) {
          return error(client, 'invalid_payload');
        }
        broadcast(room.code, {
          type: 'REACTION',
          id: `r${now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
          emoji: message.emoji,
          authorName: room.peer(client.id)?.name ?? 'Guest',
          ts: now(),
        });
        return;
      }

      case 'CLOSE_ROOM': {
        if (!room) return error(client, 'not_in_room');
        if (!room.ownsToken(client.id, client.hostToken)) return error(client, 'not_host');
        registry.delete(room.code);
        for (const c of clients.values()) {
          if (c.roomCode !== room.code) continue;
          send(c.socket, { type: 'ROOM_CLOSED', reason: 'host_closed' });
          c.roomCode = null;
          c.hostToken = null;
        }
        return;
      }
    }
  }

  function sendRoomState(client: Client, code: string): void {
    const room = registry.get(code);
    if (!room) return;
    send(client.socket, {
      type: 'ROOM_STATE',
      room: room.snapshot(),
      you: { id: client.id, role: room.isHost(client.id) ? 'host' : 'member', hostToken: client.hostToken },
    });
  }

  function sendSystemChat(code: string): void {
    const room = registry.get(code);
    if (!room) return;
    const latest = room.snapshot().chat.at(-1);
    if (latest?.system) broadcast(code, { type: 'CHAT', message: latest });
  }

  function dropFromRoom(client: Client, announce: boolean): void {
    if (!client.roomCode) return;
    const room = registry.get(client.roomCode);
    const code = client.roomCode;
    client.roomCode = null;
    client.hostToken = null;
    if (!room) return;

    const outcome = room.leave(client.id);
    if (outcome.roomClosed) {
      registry.delete(code);
      return;
    }
    if (announce) {
      const latest = room.snapshot().chat.at(-1);
      if (latest?.system) broadcast(code, { type: 'CHAT', message: latest });
    }
    if (outcome.migrated) {
      const promoted = clients.get(outcome.migrated.peerId);
      if (promoted) promoted.hostToken = outcome.migrated.hostToken;
      for (const c of clients.values()) {
        if (c.roomCode !== code) continue;
        if (c.id === outcome.migrated.peerId) {
          send(c.socket, {
            type: 'ROOM_STATE',
            room: room.snapshot(),
            you: { id: c.id, role: 'host', hostToken: outcome.migrated.hostToken },
          });
        } else {
          send(c.socket, {
            type: 'HOST_CHANGED',
            hostId: outcome.migrated.peerId,
            room: room.snapshot(),
            hostToken: '',
          });
        }
      }
    }
    broadcastPeers(code);
  }

  /* -------------------------------------------------------------- tickers */

  const tickMs = options.tickMs ?? 2000;
  const ticker =
    tickMs > 0
      ? setInterval(() => {
          for (const room of registry.list()) {
            if (!room.snapshot().nowPlaying?.playing) continue;
            const frame = room.frame('tick');
            if (frame) broadcast(room.code, { type: 'SYNC', frame });
          }
        }, tickMs)
      : null;
  ticker?.unref?.();

  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      try {
        client.socket.ping();
      } catch {
        /* socket already gone */
      }
    }
  }, LIMITS.heartbeatMs);
  heartbeat.unref?.();

  const sweeper = setInterval(() => registry.sweep(), 5 * 60 * 1000);
  sweeper.unref?.();

  /* ---------------------------------------------------------------- close */

  const listen = (): Promise<number> =>
    new Promise((resolveListen, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(options.port ?? Number(process.env.PORT ?? 8080), options.host ?? '0.0.0.0', () => {
        httpServer.off('error', reject);
        const address = httpServer.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        bootPromise = (async () => {
          try {
            const db = await createDb({
              url: options.databaseUrl ?? process.env.DATABASE_URL ?? null,
              ...(options.pglitePath ? { pglitePath: options.pglitePath } : {}),
              log: (m) => console.log(`[db] ${m}`),
            });
            const repos = createRepos(db);
            const auth = new AuthService(repos);
            const providers = createProviders({
              youtubeApiKey,
              cache: {
                get: (key) => repos.search.get(key),
                put: (key, payload, ttl, scope) => repos.search.put(key, payload, ttl, scope),
              },
              ...(options.fetcher ? { fetcher: options.fetcher } : {}),
            });
            services = createServices({ db, repos, auth, providers, registry, dbDriver: db.driver });
            booting = false;
            return { db, repos, auth, services, providers };
          } catch (error) {
            booting = false;
            console.error('[db] failed to start:', (error as Error).message);
            // The app still serves the shell and the room protocol; REST returns
            // 503 so the failure is visible instead of silently degrading.
            return null;
          }
        })();
        resolveListen(port);
      });
    });

  const close = async (): Promise<void> => {
    if (ticker) clearInterval(ticker);
    clearInterval(heartbeat);
    clearInterval(sweeper);
    for (const client of clients.values()) {
      send(client.socket, { type: 'ROOM_CLOSED', reason: 'server_shutdown' });
      client.socket.close(1001, 'shutting down');
    }
    clients.clear();
    await new Promise<void>((r) => wss.close(() => r()));
    await new Promise<void>((r) => httpServer.close(() => r()));
    const ready = await bootPromise.catch(() => null);
    await ready?.db.close().catch(() => {});
  };

  return { httpServer, wss, registry, listen, close, clients, get ready() { return bootPromise; } };
}

/* ------------------------------------------------------------- utilities */

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), interest-cohort=(), payment=()',
  );
  // Embedding: `ALLOW_EMBEDDING=1` relaxes frame-ancestors for a development or
  // preview host that frames the app from a different origin. Set only there —
  // in production the safe default stands.
  const frameAncestors =
    process.env.ALLOW_EMBEDDING === '1' ? "'self' https: http:" : "'self'";
  // CSP is intentionally permissive for YouTube's iframe + API but blocks everything else.
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://www.youtube.com https://s.ytimg.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' https://i.ytimg.com https://yt3.ggpht.com data: blob:",
      "font-src 'self' data:",
      "media-src 'self' blob:",
      "connect-src 'self' ws: wss: https://www.googleapis.com",
      'frame-src https://www.youtube.com https://www.youtube-nocookie.com',
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
      // Configurable because the only reason to change it is to embed the app
      // somewhere else, and that is a deployment decision, not a code one. The
      // default stays the safe value: this app has no business being framed by
      // a third party, and a permissive default would let any site wrap it and
      // clickjack the transport controls.
      `frame-ancestors ${frameAncestors}`,
    ].join('; '),
  );
}


function safeJoin(root: string, pathname: string): string | null {
  const decoded = decodeURIComponent(pathname.split('?')[0] ?? '/');
  const target = normalize(join(root, decoded));
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

/* ---------------------------------------------------------- boot script */

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const server = createSyncServer({
    youtubeApiKey: process.env.YOUTUBE_API_KEY ?? null,
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
  });
  const port = await server.listen();
  console.log(`SyncBeat listening on http://localhost:${port} (ws: /ws)`);
  console.log(
    server.registry.count === 0
      ? 'Rooms are in-memory: restarting clears them.'
      : `Restored ${server.registry.count} rooms`,
  );
  if (!process.env.YOUTUBE_API_KEY) {
    console.warn('YOUTUBE_API_KEY is not set — search is disabled until one is provided in Settings.');
  }

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\n${signal} received — closing`);
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}
