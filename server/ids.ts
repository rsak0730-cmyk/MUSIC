import { randomBytes } from 'node:crypto';

/** Short, url-safe, prefixed ids. Prefixes make logs and FKs self-describing. */
export function randomId(prefix: string, bytes = 9): string {
  return `${prefix}_${randomBytes(bytes).toString('base64url')}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
