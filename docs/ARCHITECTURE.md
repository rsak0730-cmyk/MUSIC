# SyncBeat 3.0 — architecture, inventory and migration plan

> Phase 1 + 2 deliverables: existing functionality inventory, architecture report,
> proposed architecture, migration plan, new-feature list. Written **before**
> implementation, as required.

---

## 1. Existing functionality inventory

### 1.1 Original project (`f2cfb19`, the 947-line `index.html`)

Every feature, button, modal and interaction found by reading the file:

| # | Feature | Where it lived | Status in 3.0 |
|---|---|---|---|
| 1 | Display-name input, persisted in `localStorage` | home card | **Preserved** — in the account/guest sheet and settings |
| 2 | Host a room (creates code) | `createRoom()` | **Preserved** + server-side code generation and validation |
| 3 | Join room modal + code entry | `showJoinModal()` / `joinRoom()` | **Preserved** — new glass sheet, 6-box code entry, paste support |
| 4 | Copy room code / invite | `copyRoomCode()` | **Preserved** + deep link `?room=` + Web Share |
| 5 | Role badge (host/member) | `roleBadge` | **Preserved** + crown icon and migration notice |
| 6 | Leave room | `leaveRoom()` | **Preserved** — clean socket leave, player teardown |
| 7 | Host search box + results list | `searchMedia()` / `displaySearchResults()` | **Preserved** — now server-proxied, real API, pagination, key-free direct links |
| 8 | Direct YouTube URL / video-id paste | `extractYouTubeId()` | **Preserved** — `parseYouTubeUrl()` with 10 tested forms |
| 9 | Hidden YouTube iframe player | `initYouTubePlayer()` | **Preserved** — wrapped in `YouTubeController` |
| 10 | Play/pause | `togglePlayPause()` | **Preserved** — host-authorised, drift-corrected |
| 11 | Seek slider (+ drag latch) | `seekTimeline()` | **Preserved** and fixed in 2.0 |
| 12 | ±5 s skip buttons | `skipTime()` | **Preserved** as ±10 s |
| 13 | "Master remote" card with LED | host controls | **Preserved** — now a persistent mini-player + transport |
| 14 | Device-audio mute toggle (host) | `toggleHostAudio()` | **Preserved** — volume/mute in the transport |
| 15 | Participants list | `updatePeerList()` | **Preserved** + RTT, crown, host migration |
| 16 | Room chat | `CHAT` messages | **Preserved** — glass chat panel, history in snapshot |
| 17 | Emoji reactions | `REACTION` | **Preserved** — 6 emoji, floating overlay |
| 18 | Settings modal with WebSocket URL | `saveSettings()` | **Preserved** — settings page, server URL + API key |
| 19 | Theme extracted from artwork | `applyThumbnailTheme()` | **Preserved** — palette extraction, `adaptive` palette |
| 20 | `PING`/reconnect loop | `connectWebSocket()` | **Preserved** — backoff + jitter + clock sampling |
| 21 | Room closed / not found alerts | `alert()` | **Replaced** by toasts (equivalent, better) |
| 22 | PWA install, manifest, service worker | `manifest.json`, `sw.js` | **Preserved** — versioned SW, maskable icons |
| 23 | Android app-link file | `.well-known/assetlinks.json` | **Preserved** untouched |

**Nothing was dropped.** The only replacements are deliberate upgrades (`alert` → toast; `currentMedia` blob → snapshot; host-only search → any member can queue, host still controls playback).

### 1.2 What 2.0 already added (this branch)

Liquid-glass material system, drift-correcting sync engine, host migration,
queue, deep links, MediaSession-less transport, keyboard shortcuts, build
budgets, 115 tests. All of it is retained and extended in 3.0.

---

## 2. Existing architecture report

### 2.1 As found (original)

```
Browser (single index.html)                     Node (server.js, ws only)
├─ UI + styles + logic inline                  ├─ rooms{} in memory
├─ Tailwind JIT + Font Awesome CDN             ├─ CREATE/JOIN/LEAVE
├─ YouTube IFrame API                          ├─ PLAY_YOUTUBE / CONTROL / SEEK_TIME / SYNC_TIME
├─ YouTube Data API (key in client!)           ├─ CHAT / REACTION / PEER_LIST
├─ localStorage (name, ws url, account id)     └─ no HTTP, no validation, no auth, no storage
└─ sw.js cache-first
```

Problems measured in Phase 1 of 2.0: key in client, no auth, no persistence, no
validation/rate limits, host loss = room death, hard-seek sync jitter, stale SW.

### 2.2 As of 3.0 start (this branch, `bf6c807`)

```
src/ (React 19 + TS)            server/ (Node 22 + TS, one origin)
├─ hooks: useRoom, useAudioSync ├─ shared protocol + pure room domain + registry
├─ lib: socket, youtube, player ├─ /ws, /api/config, /api/health, static SPA
├─ components + CSS tokens      └─ validation, rate limits, heartbeat, CSP
└─ tests: 115 (unit/socket/UI/build)
```

Gaps for 3.0: no accounts, no database, no library, no discovery beyond a search
box, single room-centric view, no provider abstraction.

---

## 3. Proposed architecture (3.0)

### 3.1 Layers — presentation-independent backend

```
┌──────────────────────────────────────────────────────────────────┐
│ apps: web (React) · PWA · Android TWA                            │
└───────────────▲──────────────────────────▲──────────────────────┘
                │ HTTPS /api               │ WSS /ws
┌───────────────┴──────────────────────────┴──────────────────────┐
│ transport: http router (REST) │ websocket rooms (existing proto) │
├──────────────────────────────────────────────────────────────────┤
│ services: auth · library · playlists · history · recommendations │
│           search (cache+quota) · rooms · preferences             │
├──────────────────────────────────────────────────────────────────┤
│ providers (interfaces, no provider leaks upward):                │
│   discovery │ metadata │ playback │ lyrics │ local-files         │
│   └ YouTube (implemented)  └ Local (interface) └ Lyrics (n/c)    │
├──────────────────────────────────────────────────────────────────┤
│ repositories (SQL only) → PostgreSQL via pg | PGlite (dev/test)  │
└──────────────────────────────────────────────────────────────────┘
```

### 3.2 Provider contracts (real, not decorative)

```ts
interface DiscoveryProvider { search(q, cursor): Promise<Page<TrackRef>>; trending(): ...; suggestions(q): ... }
interface MetadataProvider  { getTracks(ids): Promise<Track[]>; capabilities: Capabilities }
interface PlaybackProvider  { kind: 'iframe' | 'audio'; mount(el): Controller; capabilities }
interface LyricsProvider    { get(trackId): Promise<Lyrics | null> }
```

`Capabilities` is surfaced to the UI verbatim (`/api/providers`), so the client
never promises what a provider cannot do. YouTube: `{ playback: 'iframe',
backgroundAudio: false, offline: false, adFree: false, seek: true, rate: false }`.

### 3.3 Data model (PostgreSQL)

`users`, `sessions`, `user_preferences`, `tracks` (provider-qualified metadata
cache), `liked_tracks`, `playlists`, `playlist_items`, `followed_artists`,
`play_history`, `search_cache`, `schema_migrations`. See `db/migrations/0001_init.sql`.

### 3.4 Auth

Email + password (scrypt, Node `crypto`), server-side session rows + HttpOnly
`SameSite=Lax` cookie holding an HMAC-signed token whose hash is stored. **Guests
keep working** (auto guest session) so the original "type a name and listen"
flow is not broken; library features require an account.

---

## 4. Migration plan (existing repo → 3.0, no rewrite from zero)

| Step | Change | Risk | Rollback |
|---|---|---|---|
| M1 | Add `db/` + `server/db.ts` with `pg`/PGlite selection; run migrations on boot | low | migrations are additive; `npm start` still works without DB (falls back to PGlite file) |
| M2 | Add `server/providers/*`; move YouTube search **server-side**; keep client direct-link path | low | client keeps `searchMusic()` as fallback when `/api/search` is absent |
| M3 | Extend WS protocol with `HELLO` (identity) — additive, old clients still work | low | version already negotiated in `WELCOME` |
| M4 | Frontend shell: add nav + views around existing components; keep room view intact | medium | components are reused, not rewritten; route state in memory |
| M5 | Move player to a persistent store so it survives navigation | medium | transport props unchanged |
| M6 | Web Features page re-implements the 1.1 inventory items that are not naturally part of a player | medium | each item links to its old handler behaviour |
| M7 | PWA: manifest/SW v3, back navigation, safe area, low-end mode | low | SW is versioned and self-healing |

Every step is a separate commit with tests; no step deletes a working file
before its replacement is tested.

---

## 5. Features requiring new implementation

**Backend:** REST router, DB layer + migrations, users/sessions/auth, preferences,
likes, playlists CRUD + ordering, follow artists, play history, search proxy with
quota-aware cache, recommendations engine, provider registry, honest capability
reporting, `/api/lyrics` (explicit "not configured").

**Frontend:** app shell + 5 sections + settings, persistent player store, mini →
full player morph, queue drawer, lyrics panel (availability-aware), WebGL
visualiser (progressive), library views with real CRUD, explore with real search
+ pagination + suggestions, recommendations with "why" labels, auth sheet,
offline/error states, Android back handling, low-end render mode.

**Not implemented (and labelled as such in the UI):** background audio, audio
extraction, offline downloads, ad removal, licensed lyrics — with the reason
shown, never faked.

---

## 6. Licence review of the reference libraries (Phase 3 input)

| Library | Licence | Verdict |
|---|---|---|
| **react-bits** | MIT **+ Commons Clause** | May be used inside an application; **components may not be redistributed**. Therefore: **reimplement the patterns, do not vendor their files.** Adopted patterns: `GlassSurface` (backdrop-sampled bevel), `ElasticSlider`, `Dock` magnification, `SpecularButton`, `Aurora` stage. |
| **Magic UI** | MIT | Reimplemented 3 primitives inline (marquee shelf, blur-fade, shimmer) instead of shipping Tailwind/MDX tooling. |
| **shadcn/ui** | MIT | Adopted **patterns** (`data-state`, dialog focus trap, toast live region) — already present in `Sheets.tsx`/`primitives.tsx`; no Radix/Tailwind stack added. |
| **Motion** | MIT | **Installed** — the only animation dependency. Used for the mini→full player layout morph, sheet drag with velocity, list reorder springs. |
| **React Spring** | MIT | Not installed; CSS/`--ease-spring` covers the remaining cases. Avoids a second physics engine. |
| **React Three Fiber** | MIT | Not installed: +600 KB for a visualiser that a ~2 KB raw WebGL2 analyser does. |
| **react-magic-ui** | MIT | Reference for the shell API shape (`<Glass>`, topbar, sidebar, tabs, toast). Reimplemented in the existing CSS system. |

`GlassSurface`'s key limitation is documented in `docs/DESIGN-SYSTEM.md`: it
refracts an explicit image/video/canvas node, **not** arbitrary DOM, so CSS
`backdrop-filter` remains the right general mechanism and the WebGL path is used
only for the artwork hero where it measurably beats CSS.
