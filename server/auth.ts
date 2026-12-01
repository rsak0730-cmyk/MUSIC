/**
 * Authentication.
 *
 * - Passwords: scrypt (Node crypto) with per-user salt, stored as
 *   `scrypt$N$r$p$salt$hash`. No external auth dependency.
 * - Sessions: server-side rows; the cookie holds `<id>.<secret>` and only
 *   sha256(secret) is stored, so a database leak does not yield live sessions.
 * - Cookie: HttpOnly, SameSite=Lax, Secure when the request is https.
 * - Guests: an anonymous account is created on demand so the original
 *   "pick a name and listen" flow keeps working without a signup wall.
 */

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Repos, UserRow } from './repo.ts';
import { generateRoomCode } from '../shared/protocol.ts';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE = 'sb_session';
export const SESSION_TTL_MS = 30 * 24 * 3600_000;

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarHue: number;
  isGuest: boolean;
}

export function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarHue: row.avatar_hue,
    isGuest: row.is_guest,
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('base64url');
  const hash = await scrypt(password, salt, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [scheme, , , , salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface IssuedSession {
  cookie: string;
  userId: string;
  expiresAt: number;
}

export class AuthService {
  private readonly repos: Repos;
  private readonly now: () => number;
  constructor(repos: Repos, now: () => number = Date.now) {
    this.repos = repos;
    this.now = now;
  }

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    isGuest?: boolean;
    userAgent?: string;
  }): Promise<{ user: AuthUser; session: IssuedSession } | { error: 'email_taken' | 'invalid_input' }> {
    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: 'invalid_input' };
    if (!input.isGuest && input.password.length < 8) return { error: 'invalid_input' };
    if (!input.displayName.trim()) return { error: 'invalid_input' };

    const existing = await this.repos.users.byEmail(email);
    if (existing) return { error: 'email_taken' };

    const row = await this.repos.users.create({
      email,
      displayName: input.displayName,
      passwordHash: input.isGuest ? null : await hashPassword(input.password),
      isGuest: input.isGuest ?? false,
    });
    const session = await this.issue(row.id, input.userAgent);
    return { user: toAuthUser(row), session };
  }

  async login(input: {
    email: string;
    password: string;
    userAgent?: string;
  }): Promise<{ user: AuthUser; session: IssuedSession } | { error: 'invalid_credentials' }> {
    const row = await this.repos.users.byEmail(input.email.trim().toLowerCase());
    if (!row || !(await verifyPassword(input.password, row.password_hash))) {
      // Constant-ish work whether or not the user exists.
      await verifyPassword(input.password, 'scrypt$16384$8$1$AAAA$AAAA');
      return { error: 'invalid_credentials' };
    }
    const session = await this.issue(row.id, input.userAgent);
    return { user: toAuthUser(row), session };
  }

  /** Creates an anonymous account so unauthenticated listeners still work. */
  async guest(displayName: string, userAgent?: string): Promise<{ user: AuthUser; session: IssuedSession }> {
    const name = displayName.trim().slice(0, 32) || `Listener ${Math.floor(Math.random() * 900 + 100)}`;
    const email = `guest_${randomBytes(8).toString('hex')}@guest.syncbeat.local`;
    const row = await this.repos.users.create({ email, displayName: name, passwordHash: null, isGuest: true });
    const session = await this.issue(row.id, userAgent);
    return { user: toAuthUser(row), session };
  }

  /** Turns the current guest into a real account without losing their library. */
  async upgradeGuest(userId: string, input: { email: string; password: string }): Promise<{ ok: true } | { error: string }> {
    const user = await this.repos.users.byId(userId);
    if (!user || !user.is_guest) return { error: 'not_guest' };
    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: 'invalid_email' };
    if (input.password.length < 8) return { error: 'weak_password' };
    if (await this.repos.users.byEmail(email)) return { error: 'email_taken' };
    await this.repos.users.upgradeGuest(userId, email, await hashPassword(input.password));
    return { ok: true };
  }

  private async issue(userId: string, userAgent?: string, ttlMs = SESSION_TTL_MS): Promise<IssuedSession> {
    const secret = randomBytes(32).toString('base64url');
    const id = await this.repos.sessions.create({ userId, tokenHash: sha256(secret), userAgent, ttlMs });
    return { cookie: `${id}.${secret}`, userId, expiresAt: this.now() + ttlMs };
  }

  /** Resolves a cookie value to a user, extending the session on use. */
  async fromCookie(cookie: string | null): Promise<AuthUser | null> {
    if (!cookie) return null;
    const [id, secret] = cookie.split('.');
    if (!id || !secret) return null;
    const session = await this.repos.sessions.byTokenHash(sha256(secret));
    if (!session || session.sessionId !== id) return null;
    if (session.expiresAt < this.now()) {
      await this.repos.sessions.delete(session.sessionId);
      return null;
    }
    const user = await this.repos.users.byId(session.userId);
    if (!user) return null;
    await this.repos.sessions.touch(session.sessionId, SESSION_TTL_MS);
    return toAuthUser(user);
  }

  async logout(cookie: string | null): Promise<void> {
    if (!cookie) return;
    const [id, secret] = cookie.split('.');
    if (!id || !secret) return;
    const session = await this.repos.sessions.byTokenHash(sha256(secret));
    if (session) await this.repos.sessions.delete(session.sessionId);
  }
}

/** Cookie helpers kept here so the transport layer stays dumb. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (!rawKey) continue;
    out[rawKey] = decodeURIComponent(rest.join('='));
  }
  return out;
}

/**
 * Session cookie.
 *
 * `SameSite` is a real decision, not a default:
 *  - `Lax` (default) is correct for the web app, where every request is
 *    same-origin. It also blocks CSRF for free.
 *  - `None` is required by the Android shell, which serves its assets from
 *    `https://localhost` and calls the API on another host. A Lax cookie is
 *    silently dropped there, so the user would be logged out on every launch.
 *    Browsers refuse `SameSite=None` without `Secure`, hence the pairing.
 *
 * The server default stays Lax; the APK deployment sets
 * `SESSION_SAMESITE=none` alongside `ALLOWED_ORIGINS=https://localhost`.
 */
export function sessionCookie(
  value: string,
  opts: { secure: boolean; maxAgeMs: number; sameSite?: 'lax' | 'strict' | 'none' },
): string {
  const sameSite = opts.sameSite ?? 'lax';
  const flags = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite === 'none' ? 'None' : sameSite === 'strict' ? 'Strict' : 'Lax'}`,
    `Max-Age=${Math.floor(opts.maxAgeMs / 1000)}`,
  ];
  // SameSite=None is invalid without Secure; force it rather than emit a cookie
  // the browser will reject.
  if (opts.secure || sameSite === 'none') flags.push('Secure');
  return flags.join('; ');
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** Non-cryptographic per-room socket identity when no account is present. */
export function guestRoomName(seed = generateRoomCode()): string {
  return `Guest ${seed.slice(0, 3)}`;
}
