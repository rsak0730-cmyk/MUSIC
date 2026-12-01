/**
 * Database access.
 *
 * Production: any PostgreSQL server via `pg` (DATABASE_URL).
 * Development/test: PGlite — the real PostgreSQL engine compiled to WASM,
 * persisted to a directory. Both speak the same dialect and run the same
 * migrations, so there is no "works in tests, fails in prod" gap.
 *
 * The rest of the server only sees `Db` (query/exec/transaction), never a
 * driver, which keeps SQL out of transport code.
 */

import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly driver: 'pg' | 'pglite';
}

const here = fileURLToPath(new URL('.', import.meta.url));
export const MIGRATIONS_DIR = join(here, '..', 'db', 'migrations');

/* ------------------------------------------------------------------- pg --- */

class PgDb implements Db {
  readonly driver = 'pg' as const;
  private readonly pool: import('pg').Pool;
  constructor(pool: import('pg').Pool) {
    this.pool = pool;
  }
  async query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params as never[]);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? 0 };
  }
  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const tx: Db = {
        driver: 'pg',
        query: async <R>(sql: string, params: unknown[] = []) => {
          const res = await client.query(sql, params as never[]);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? 0 };
        },
        exec: async (sql: string) => {
          await client.query(sql);
        },
        transaction: <R>(inner: (t: Db) => Promise<R>) => inner(tx),
        close: async () => {},
      };
      const out = await fn(tx);
      await client.query('commit');
      return out;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  async close(): Promise<void> {
    await this.pool.end();
  }
}

/* --------------------------------------------------------------- pglite --- */

class PgliteDb implements Db {
  readonly driver = 'pglite' as const;
  private readonly db: import('@electric-sql/pglite').PGlite;
  constructor(db: import('@electric-sql/pglite').PGlite) {
    this.db = db;
  }
  async query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await this.db.query<T>(sql, params as never[]);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }
  async exec(sql: string): Promise<void> {
    await this.db.exec(sql);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.db.transaction(async (inner) => {
      const tx: Db = {
        driver: 'pglite',
        query: async <R>(sql: string, params: unknown[] = []) => {
          const res = await inner.query<R>(sql, params as never[]);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
        exec: async (sql: string) => {
          await inner.exec(sql);
        },
        transaction: <R>(nested: (t: Db) => Promise<R>) => nested(tx),
        close: async () => {},
      };
      return fn(tx);
    });
  }
  async close(): Promise<void> {
    await this.db.close();
  }
}

/* ---------------------------------------------------------------- factory --- */

export interface DbOptions {
  /** Postgres connection string. When absent, an embedded PGlite database is used. */
  url?: string | null;
  /** Directory/text identifier for PGlite; ':memory:' keeps everything in RAM. */
  pglitePath?: string;
  /** Run migrations on connect (default true). */
  migrate?: boolean;
  log?: (message: string) => void;
}

export async function createDb(options: DbOptions = {}): Promise<Db> {
  const log = options.log ?? (() => {});
  const url = options.url ?? process.env.DATABASE_URL ?? null;

  let db: Db;
  if (url) {
    const { Pool } = await import('pg');
    const pool = new Pool({
      connectionString: url,
      max: Number(process.env.PGPOOL_MAX ?? 10),
      // Managed Postgres (Render/Supabase/Fly) terminates TLS with a CA the
      // container may not have; allow opt-out rather than failing opaquely.
      ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
    });
    db = new PgDb(pool);
    log('database: postgres via DATABASE_URL');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const path = options.pglitePath ?? process.env.PGLITE_PATH ?? join(here, '..', '.data', 'pglite');
    // PGlite creates the leaf directory but not its parents.
    if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
    db = new PgliteDb(await PGlite.create({ dataDir: path }));
    log(`database: embedded postgres (PGlite) at ${path}`);
  }

  if (options.migrate !== false) await migrate(db, log);
  return db;
}

/**
 * Applies every `db/migrations/*.sql` exactly once, in filename order, each in
 * its own transaction. A failed migration aborts boot instead of leaving a
 * half-applied schema.
 */
export async function migrate(db: Db, log: (message: string) => void = () => {}): Promise<string[]> {
  await db.exec(`create table if not exists schema_migrations (version text primary key, applied_at bigint not null);`);
  const applied = new Set(
    (await db.query<{ version: string }>('select version from schema_migrations')).rows.map((r) => r.version),
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const ran: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into schema_migrations (version, applied_at) values ($1, $2)', [file, Date.now()]);
    });
    ran.push(file);
    log(`migration applied: ${file}`);
  }
  return ran;
}
