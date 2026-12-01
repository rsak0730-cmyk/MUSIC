/**
 * Minimal, dependency-free REST router.
 *
 * Chosen over Express because this process already owns an http.Server for the
 * WebSocket upgrade; a ~120-line router keeps one server, one port, one origin.
 * Everything is explicit: typed context, JSON in/out, central error mapping,
 * per-route auth, and a token bucket per IP+route group.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthService, AuthUser } from './auth.ts';
import type { Capabilities } from './providers/types.ts';

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  /** Resolved session user, or null for anonymous requests. */
  user: AuthUser | null;
  ip: string;
  /** Services attached by the app (typed loosely to avoid a cyclic import). */
  services: unknown;
}

export interface Route {
  method: Method;
  /** Path pattern with `:param` segments, e.g. `/api/playlists/:id/items`. */
  path: string;
  /** Requires a session; answered with 401 otherwise. */
  auth?: boolean;
  /** Skip CSRF-ish origin check for login/register (no session yet). */
  publicWrite?: boolean;
  handler: (ctx: RequestContext) => Promise<RouteResult> | RouteResult;
}

export interface RouteResult {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  /** Raw body for cookies / no-content responses. */
  raw?: string | Buffer;
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code = 'bad_request'): HttpError => new HttpError(400, code);
export const unauthorized = (code = 'unauthorized'): HttpError => new HttpError(401, code);
export const forbidden = (code = 'forbidden'): HttpError => new HttpError(403, code);
export const notFound = (code = 'not_found'): HttpError => new HttpError(404, code);
export const tooMany = (code = 'rate_limited'): HttpError => new HttpError(429, code);

const MAX_BODY = 256 * 1024;

export class Router {
  private readonly routes: Route[] = [];

  add(route: Route): this {
    this.routes.push(route);
    return this;
  }

  get(path: string, handler: Route['handler'], opts: Omit<Route, 'method' | 'path' | 'handler'> = {}): this {
    return this.add({ method: 'GET', path, handler, ...opts });
  }
  post(path: string, handler: Route['handler'], opts: Omit<Route, 'method' | 'path' | 'handler'> = {}): this {
    return this.add({ method: 'POST', path, handler, ...opts });
  }
  patch(path: string, handler: Route['handler'], opts: Omit<Route, 'method' | 'path' | 'handler'> = {}): this {
    return this.add({ method: 'PATCH', path, handler, ...opts });
  }
  put(path: string, handler: Route['handler'], opts: Omit<Route, 'method' | 'path' | 'handler'> = {}): this {
    return this.add({ method: 'PUT', path, handler, ...opts });
  }
  delete(path: string, handler: Route['handler'], opts: Omit<Route, 'method' | 'path' | 'handler'> = {}): this {
    return this.add({ method: 'DELETE', path, handler, ...opts });
  }

  /** True when the path belongs to the API namespace (so the SPA won't handle it). */
  matches(pathname: string): boolean {
    return this.routes.some((route) => matchPath(route.path, pathname) !== null);
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    deps: {
      auth: AuthService;
      services: unknown;
      rateLimit: (key: string) => boolean;
      allowOrigin: (origin: string | undefined, host: string | undefined) => boolean;
    },
  ): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return false;

    const method = (req.method ?? 'GET').toUpperCase() as Method;
    let matched: { route: Route; params: Record<string, string> } | null = null;
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const params = matchPath(route.path, url.pathname);
      if (params) {
        matched = { route, params };
        break;
      }
    }

    if (!matched) {
      json(res, 404, { error: 'not_found', path: url.pathname });
      return true;
    }

    // Behind a proxy/tunnel every request shares the proxy's socket address, so
    // a naive IP limit would throttle all users together. Prefer the first
    // X-Forwarded-For hop when present; fall back to the socket address.
    const forwarded = (req.headers['x-forwarded-for'] ?? '').toString().split(',')[0]?.trim();
    const ip = forwarded || req.socket.remoteAddress || 'unknown';
    const group = url.pathname.startsWith('/api/auth/') ? 'auth' : 'api';
    if (!deps.rateLimit(`${ip}:${group}`)) {
      json(res, 429, { error: 'rate_limited' });
      return true;
    }

    // Writes from a browser must come from an allowed origin (CSRF defence).
    if (method !== 'GET' && !matched.route.publicWrite && !deps.allowOrigin(req.headers.origin, req.headers.host)) {
      json(res, 403, { error: 'bad_origin' });
      return true;
    }

    try {
      const cookies = parseCookieHeader(req.headers.cookie);
      const user = await deps.auth.fromCookie(cookies.sb_session ?? null);
      if (matched.route.auth && !user) {
        json(res, 401, { error: 'unauthorized' });
        return true;
      }

      const body = method === 'GET' || method === 'DELETE' ? null : await readJson(req);
      const result = await matched.route.handler({
        req,
        res,
        url,
        params: matched.params,
        query: url.searchParams,
        body,
        user,
        ip,
        services: deps.services,
      });
      sendResult(res, req, result);
      return true;
    } catch (error) {
      if (error instanceof HttpError) {
        json(res, error.status, { error: error.code, message: error.message });
        return true;
      }
      const code = (error as { code?: string }).code;
      if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
        json(res, 504, { error: 'upstream_timeout' });
        return true;
      }
      json(res, 500, { error: 'internal_error' });
      return true;
    }
  }
}

/* --------------------------------------------------------------- helpers */

export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i++) {
    const p = patternParts[i]!;
    const value = pathParts[i]!;
    if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(value);
    else if (p !== value) return null;
  }
  return params;
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'payload_too_large');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return null;
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('invalid_json');
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function sendResult(res: ServerResponse, req: IncomingMessage, result: RouteResult): void {
  const status = result.status ?? 200;
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    ...result.headers,
  };
  if (result.raw !== undefined) {
    headers['content-type'] ??= 'text/plain; charset=utf-8';
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : result.raw);
    return;
  }
  if (result.json === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  json(res, status, result.json, headers);
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

/* ------------------------------------------------------------- validation */

export function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('invalid_body');
  return body as Record<string, unknown>;
}

export function str(value: unknown, name: string, opts: { min?: number; max?: number } = {}): string {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_field', `${name} must be a string`);
  const trimmed = value.trim();
  if (opts.min !== undefined && trimmed.length < opts.min) throw new HttpError(400, 'invalid_field', `${name} too short`);
  if (opts.max !== undefined && trimmed.length > opts.max) throw new HttpError(400, 'invalid_field', `${name} too long`);
  return trimmed;
}

export function optionalStr(value: unknown, name: string, opts: { min?: number; max?: number } = {}): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return str(value, name, opts);
}

export function intParam(value: unknown, name: string, opts: { min?: number; max?: number; fallback?: number } = {}): number {
  if (value === undefined || value === null || value === '') {
    if (opts.fallback !== undefined) return opts.fallback;
    throw new HttpError(400, 'invalid_field', `${name} is required`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new HttpError(400, 'invalid_field', `${name} must be an integer`);
  if (opts.min !== undefined && n < opts.min) throw new HttpError(400, 'invalid_field', `${name} too small`);
  if (opts.max !== undefined && n > opts.max) throw new HttpError(400, 'invalid_field', `${name} too large`);
  return n;
}

export function bool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

/** Slides a track into the shape the client already understands. */
export interface TrackDto {
  id: string;
  provider: string;
  providerTrackId: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnail: string | null;
  durationMs: number;
  embeddable: boolean;
}

export interface CapabilityReport {
  providers: Record<string, Capabilities>;
  lyrics: { available: boolean; reason: string };
  search: { configured: boolean };
}
