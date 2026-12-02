# Deploying SyncBeat

SyncBeat is one Node process that serves the SPA, the REST API and the
WebSocket room protocol on a single origin. There is no separate frontend host.

---

## 1. Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PORT` | no | `8080` | HTTP + WebSocket port |
| `DATABASE_URL` | **production** | – | PostgreSQL connection string. When absent the server runs an **embedded** PostgreSQL (PGlite) persisted to `.data/pglite`. |
| `PGSSL` | no | `require` | Set to `disable` for local Postgres without TLS |
| `PGPOOL_MAX` | no | `10` | Pool size |
| `PGLITE_PATH` | no | `.data/pglite` | Embedded database directory (dev/test only) |
| `YOUTUBE_API_KEY` | for search | – | Official YouTube Data API v3 key. **Server-side only**; it is never sent to the browser (asserted by a build test that scans the shipped JS for `AIza…`). |
| `ALLOWED_ORIGINS` | no | – | Comma-separated extra origins allowed to open the socket |
| `NODE_ENV` | no | – | `production` enables secure cookies behind HTTPS |
| `ALLOW_EMBEDDING` | no | – | `1` relaxes `frame-ancestors` so another origin may frame the app. For a preview or development host only: leave it unset in production, where the `'self'` default prevents clickjacking the transport controls. |

Generate a key at <https://console.cloud.google.com/apis/credentials> after
enabling **YouTube Data API v3**. Without it, search is disabled and the UI says
so; pasting a link still works because resolving a video id needs no key.

> **Security:** never put the key in `VITE_*` variables, `localStorage` or the
> client bundle. A previous version of this project read the key from the
> browser; that path has been removed and any key left in a returning user's
> `localStorage` is deleted on read.

---

## 2. Local development

```bash
npm install
npm run dev            # vite on :5173 + server on :8080, proxied, embedded Postgres
```

The embedded database is created on first boot from
`db/migrations/0001_init.sql` and persists in `.data/pglite` (git-ignored).
Delete `.data/` to start clean.

---

## 3. Production build

```bash
npm ci
npm run build          # dist/
DATABASE_URL=postgres://…  YOUTUBE_API_KEY=…  NODE_ENV=production  npm start
```

`npm start` runs `node server/index.ts`; Node ≥ 22.6 executes the TypeScript
directly (type-stripping), so there is no build step for the server.

### Health check

`GET /api/health` → `{ ok, db: 'pg' | 'pglite', rooms, peers, searchConfigured, uptimeMs }`

Point your platform's health probe at it. A non-`ok` body means the database
did not migrate; the process still serves the shell and the room protocol, and
REST answers `503 {"error":"database_unavailable"}` instead of failing silently.

---

## 4. Database

### PostgreSQL (recommended for production)

Any managed Postgres works (Supabase, Neon, Render, RDS, Fly).

```bash
createdb syncbeat
psql "$DATABASE_URL" -f db/migrations/0001_init.sql
# …or let the app do it: it applies every migration it has not seen yet
```

Migrations are applied on boot, each in its own transaction, and recorded in
`schema_migrations`. A failed migration aborts startup rather than leaving a
half-applied schema. To add one: drop a `NNNN_name.sql` file in
`db/migrations/`; it runs exactly once, in filename order.

### Embedded PostgreSQL (dev / CI / single-user self-host)

`@electric-sql/pglite` is PostgreSQL 19 compiled to WebAssembly. It runs the
same SQL, the same constraints and the same transactions, and persists to disk.
Use it when you do not want to run a database server. It is single-process —
do not share one `.data` directory between two app instances.

### Schema (15 tables)

`users`, `sessions`, `user_preferences`, `tracks`, `artists`, `liked_tracks`,
`followed_artists`, `playlists`, `playlist_items`, `play_history`,
`search_cache`, `search_terms`, `rooms`, `room_events`, `schema_migrations`.

Highlights:

- `tracks` is unique on `(provider, provider_id)` so a second provider can
  coexist without id collisions; a `check` constraint rejects unknown providers.
- `sessions` stores only `sha256(secret)`; the cookie secret is never persisted.
- Deleting a user cascades to sessions, likes, follows, playlists and history.
- `play_history` powers "Continue listening" and the recommendation engine.

---

## 5. Vercel / serverless note

The SPA alone deploys to Vercel as a static build, but **the WebSocket room
protocol needs a long-lived process**. Recommended split:

- **Vercel** — the built `dist/` static files.
- **Railway / Render / Fly / a VPS** — `npm start` for `/api/*` and `/ws`.
- Set the client's server URL in **Settings → Server** (the original build had
  the same control) so the static frontend talks to the API host.

If you deploy the whole thing on one long-lived host (Railway, Render, Fly, a
VPS behind Caddy/Nginx), everything lives on one origin: no configuration.

### Render blueprint

`render.yaml` in the repository root declares the service and its database.

| Setting | Value | Why |
|---|---|---|
| `buildCommand` | `npm ci && npm run build` | `build` runs the shader stripper, `tsc --noEmit` and `vite build`; a type error fails the deploy rather than shipping. |
| `startCommand` | `npm start` | `node server/index.ts`, which serves `dist/`, `/api/*` and `/ws` on one origin. |
| `healthCheckPath` | `/api/health` | Defined in `server/routes.ts`. |
| `plan` | starter | Must not scale to zero. Rooms, barriers and scheduled starts are in-memory; a sleeping instance ends every session mid-track. |
| `autoDeploy` | false | A deploy drops every live room. Promote deliberately. |

`DATABASE_URL` and `YOUTUBE_API_KEY` are `sync: false`, meaning Render prompts
for them in the dashboard. They are not in the file, which is in Git.

**What this does not do:** it does not deploy anything. Creating the service,
the database, and setting those two variables is an operator action, and a
production database is not something to create without being asked.

#### WSS

Render terminates TLS at its proxy, so the browser's `wss://` connection arrives
as plain HTTP on `PORT`. The server upgrades it normally; no extra configuration
and no certificate handling is needed. The client derives the scheme from
`location` (see `src/lib/socket.ts`), so an `https://` page opens `wss://`
automatically. `ALLOWED_ORIGINS` is only needed when the page and the socket are
on different hosts.

### Reverse proxy requirements

- Forward `Upgrade` and `Connection` headers to `/ws`.
- Forward `X-Forwarded-For` (the rate limiter uses the first hop, so one
  abusive client cannot exhaust every user's budget) and `X-Forwarded-Proto`
  (session cookies become `Secure` on HTTPS).
- Raise `read` timeouts above the 25 s WebSocket heartbeat interval.

Caddy:

```
example.com {
  reverse_proxy localhost:8080
}
```

---

## 6. Android / TWA

`manifest.webmanifest` is installable (`display: standalone`, maskable icons,
three shortcuts, `id: "/"`). For a Play Store listing wrap it with
[Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap):

```bash
bubblewrap init --manifest https://your-host/manifest.webmanifest
```

`.well-known/assetlinks.json` is already served and will need your signing
certificate fingerprint added after the first build.

Android specifics handled in the app: `viewport-fit=cover` with `env(safe-area-inset-*)`
padding, hardware Back closes the full player before leaving the app, 44 px
minimum touch targets, MediaSession metadata and transport handlers, and
`data-saver` / Lite-glass modes for mid-range devices.

---

## 7. Operational limits to plan for

- **YouTube quota**: `search.list` costs 100 units (default 10 000/day), so
  ~100 searches/day without caching. SyncBeat caches each page for 6 hours and
  records search terms for suggestions, so repeated queries cost 0 units.
  `videos.list` costs 1 unit per 50 ids. When quota is exhausted the API returns
  `429 { error: 'quota_exceeded' }` and the UI says so.
- **Rooms are in memory.** A restart closes rooms (clients receive
  `ROOM_CLOSED`). Ownership and lifecycle are recorded in `rooms`/`room_events`
  for diagnostics.
- **No background audio, downloads or ad removal** — these are YouTube player
  constraints, not gaps, and the UI states them explicitly.

---

## 8. Verifying a deployment

```bash
curl -s https://your-host/api/health
curl -s https://your-host/api/config          # must NOT contain the key
curl -s https://your-host/api/providers       # capability report
curl -s -o /dev/null -w '%{http_code}\n' https://your-host/library   # 200 (SPA)
npm test                                      # 173 tests
```
