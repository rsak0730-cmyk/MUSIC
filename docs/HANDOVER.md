# SyncBeat — full project handover

Paste this into a new session. It is written to be sufficient on its own: what the
product is, where everything lives, what is actually proven, what is not, and the
traps that cost time last round. Nothing here is aspiration — where something is
unverified it says so.

---

## 1. The repository and branch

```
repo    github.com/rsak0730-cmyk/MUSIC   (public)
branch  arena/c8719c38-music
tip     7d9883cdf207b64f9bb85801f213b5bd8edd4ef7
base    f2cfb1984abddd71620d95b3be118ab42e1fe319 (main)
```

The branch is the working target. It carries CI-committed build artifacts, so
**it moves on its own after every push** — always
`git fetch origin && git rebase origin/arena/c8719c38-music` before pushing, or the
push is rejected non-fast-forward. CI-committed files are not in the working tree
until you pull; read them with `git show origin/<branch>:path`.

Version `3.0.0` / versionCode `30000`. Package `com.syncbeat.app`.

---

## 2. What the product is

A synchronised listening-room app. Several people join a room by code, one is
host, playback is kept in step across devices, and the queue and chat are shared.
Audio is **YouTube played through the official embedded IFrame player** — not
extracted, not proxied, not re-streamed.

Three deliverables, one codebase, **one backend**:

| Surface | How |
|---|---|
| Web SPA | React 19 + Vite, served by the same Node process as the API |
| PWA | `manifest.webmanifest`, `sw.js`, installable, section shortcuts |
| Android APK | Capacitor 8 WebView shell, native project committed, APKs built in CI |

The APK is not a second product: same bundle, same REST + WebSocket, same
PostgreSQL. It asks for the server address on first run because a self-hosted app
cannot hard-code a hostname.

Scale: ~10,290 lines in `src/`, ~4,030 in `server/`, ~426 in `shared/`, ~3,455 in
`tests/`, plus the Android project.

---

## 3. Layout

```
src/
  App.tsx                  shell, routing, native boot, back-button priority
  views/                   Home, Explore, Library, Rooms, Player, Artist,
                           Features, Settings, ServerSetup
  components/              Stage, Transport, QueuePanel, ChatPanel, PeerList,
                           Track, Artwork, Nav, Sheets, AuthSheet, primitives
  glass/                   GlassEngine (WebGL2), GlassProvider, GlassSurface,
                           glassShader.ts (documented) + .gen.ts (stripped), materials
  hooks/                   useGlass, usePlayerBridge (MediaSession), useRoom,
                           useAudioSync
  lib/                     api, socket, server (base URL), router, settings,
                           youtubePlayer, deeplink, accent
  native/                  platform.ts (all Capacitor, no-ops on web), closeApp.ts
  store/player.tsx         player state
  styles/                  tokens, base, glass, components, extras, app

server/
  index.ts http.ts         Node HTTP + ws, /api/*, /ws
  routes.ts                API surface (see §4)
  auth.ts db.ts repo.ts    sessions, PGlite/Postgres, SQL only in repos
  room.ts                  pure room domain (no I/O, heavily tested)
  services.ts registry.ts providers/  provider registry + YouTube implementation
  recommend.ts             rule-based recommendations

shared/protocol.ts         ClientMessage / ServerMessage / SyncFrame (typed)
shared/sync.ts             clock offset + drift correction
db/migrations/0001_init.sql
android/                   native project (committed, not generated)
scripts/                   strip-shaders, build-icons, build-android-assets,
                           check-android-res, stamp-android-version
docs/                      ARCHITECTURE, DESIGN-SYSTEM, DEPLOYMENT, TESTING, ANDROID
android-artifacts/         syncbeat-debug.apk, syncbeat-release.apk, BUILD-INFO.txt
```

---

## 4. Backend surface

REST (`server/routes.ts`), all under one origin:

```
POST /api/auth/register | login | logout | guest | upgrade
GET  /api/me                      POST /api/me/preferences
GET  /api/config                  GET  /api/health
GET  /api/providers               GET  /api/resolve
GET  /api/search                  GET  /api/search/suggestions
GET  /api/recommendations         GET  /api/lyrics
GET  /api/artists/:providerId
GET  /api/library/likes | history | artists
GET  /api/playlists               POST /api/playlists
GET|PATCH|DELETE /api/playlists/:id
POST /api/playlists/:id/items     POST /api/playlists/:id/order
DELETE /api/library/artists/:artistId
```

WebSocket `/ws`, typed in `shared/protocol.ts`:

- client → server: `PING`, `CREATE_ROOM`, `JOIN_ROOM`, `LEAVE_ROOM`, `SET_NAME`,
  `RESYNC`, `PLAY_MEDIA`, `PLAY_QUEUE_ITEM`, `CONTROL`, `SEEK`, `ENDED`,
  `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_MOVE`, `QUEUE_CLEAR`, `CHAT_SEND`,
  `REACTION`, `CLOSE_ROOM`
- server → client: `WELCOME`, `PONG`, `ROOM_STATE`, `PEER_LIST`, `SYNC`,
  `QUEUE_UPDATED`, `NOW_PLAYING`, `CHAT`, `REACTION`, `HOST_CHANGED`,
  `ROOM_CLOSED`, `ERROR`

Sync model: the server is authoritative and emits `SyncFrame { itemId, playing,
positionMs, serverTime, seq, cause }`. Clients estimate clock offset via
`shared/sync.ts` and correct drift; `cause` exists so the UI can explain a
correction instead of appearing to jitter.

Database (15 tables): `schema_migrations`, `users`, `sessions`, `user_preferences`,
`tracks`, `artists`, `liked_tracks`, `followed_artists`, `playlists`,
`playlist_items`, `play_history`, `search_cache`, `search_terms`, `rooms`,
`room_events`.

Environment variables the server reads:

```
PORT  DATABASE_URL  PGSSL  PGPOOL_MAX  PGLITE_PATH
YOUTUBE_API_KEY  ALLOWED_ORIGINS  SESSION_SAMESITE
```

Without `DATABASE_URL` it runs embedded PostgreSQL (PGlite) in `.data/pglite` —
same SQL and migrations, which is why the server tests are real.

---

## 5. Design rules (non-negotiable, user-stated)

1. **Glass is for controls and navigation only.** Track lists, headings, artwork
   and editorial copy are never inside a pane. This is enforced in code and in a
   test, not just observed.
2. **Real refraction, not generic blur.** The material is a WebGL2 shader:
   rounded-rect SDFs, backdrop sampling, refraction of a normal field — not
   `backdrop-filter: blur()`.
3. **No fabricated data.** No invented albums, artist catalogues or placeholder
   tracks. Album pages were deliberately *not* built because the provider supplies
   no album data; artist pages exist because real channel data does.
4. **Honest degradation and honest fine print.** Every fallback is stated in the
   UI; every limitation is written down in docs.

---

## 6. The glass renderer

`src/glass/GlassEngine.ts` (484 lines) — WebGL2, max 24 plates
(`MAX_PLATES`), quality expressed as backdrop render resolution:

```
high      dpr 1.00   blur 1.00
balanced  dpr 0.75   blur 0.85
low       dpr 0.50   blur 0.60
```

Surrounding files: `GlassProvider.tsx` (context, quality, accent, reduced motion),
`GlassSurface.tsx` (DOM plate → engine handle), `materials.ts` (6 materials: nav,
player, controls, search, menu, dialog).

GLSL lives in `glassShader.ts` **with comments**; `scripts/strip-shaders.mjs`
generates `glassShader.gen.ts` at build time and production imports the stripped
one. Comments were ~40% of shader payload. A test asserts no comment survives into
the bundle and that braces balance.

User-facing control: **Settings → Appearance → Glass material [Full | Lite | Off]**
already exists. `full` → engine at `balanced`; `lite`/`off` → `low` plus a
`data-glass` attribute that CSS uses. If someone claims this toggle is missing,
they are wrong — check `src/hooks/useGlass.ts:90` before adding anything.

Known inconsistency to fix, not to defend: `high` is defined but never selected, so
on a strong GPU the renderer runs at `balanced` and "Full" does not reach it.

---

## 7. Tests and CI

```
npx vitest run          269 passing in 12 files (11 unit/server + 1 build budget)
npx playwright test     9 specs committed, NEVER EXECUTED here (see gaps)
npx tsc --noEmit        clean
```

Per-file: android 9, app 23, artist 8, build 16, glass 41, glassProvider 12,
protocol 13, room 24, sync 17, acceptance 28, db 24, rooms 22.

The server suites run **real SQL against real PostgreSQL (PGlite)** and the
acceptance suite drives real HTTP — they are not mocks.

Bundle budgets, in `tests/unit/build.test.ts`, are derived from measurement with
the derivation written in the comment. Current: app chunk 43,029 B under a 43 KB
ceiling; total JS 163,826 B under 168 KB. **When a budget fails, measure what the
feature costs** (stub the imports, rebuild, diff) and re-derive the number — do not
just bump it. That is what was done last time and the comments say so.

CI: `.github/workflows/android-apk.yml` is the only workflow. On every push it
builds web → `cap sync` → icons → validate resources → stamp version → keystore →
`assembleDebug` → `assembleRelease` → verify → upload artifact → **commit APKs
back to the branch**. It fails if an APK is missing, unsigned, or lacks
`AndroidManifest.xml` / `classes.dex` / `assets/public/index.html`.

---

## 8. Android

Config: minSdk **24**, compile/target **36**, Gradle **8.14.3**, AGP **8.13.0**,
**JDK 21 required**. Capacitor 8.6.3 (v9 needs Node ≥ 24; the environment has 22).

Permissions are deliberately only `INTERNET`, `ACCESS_NETWORK_STATE`, `VIBRATE`.
**No `FOREGROUND_SERVICE`, no `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, no `WAKE_LOCK`,
no `MEDIA_BUTTON` receiver** — because the YouTube embed cannot legally play in
the background, and holding those would promise it. A test asserts they stay
absent.

Implemented in the shell (`src/native/platform.ts`, `src/App.tsx`):

- back button prioritised: close player → close auth sheet → history back → exit
- deep links `syncbeat://room/<CODE>` and `syncbeat://open`, held until auth ready
- keyboard via `adjustResize` + a `[data-native]` layout that reflows
- edge-to-edge transparent bars, `shortEdges` cutouts, safe-area insets consumed
- OS-driven connectivity → offline banner
- session cookie persisted in the WebView store across reboot
- MediaSession with `setPositionState`; haptics only on transport actions
- splash held until native init resolves, then hidden — not on a timer

`docs/ANDROID.md` (387 lines) covers install, build, signing, SDK requirements,
CORS/cookies, a verified-vs-unverified split, troubleshooting, and why Capacitor.

### The APKs that exist

```
android-artifacts/syncbeat-release.apk   5,095,556 B  com.syncbeat.app   3.0.0 (30000)  not debuggable
android-artifacts/syncbeat-debug.apk     6,246,799 B  com.syncbeat.app   3.0.0 (30000)  debuggable
android-artifacts/BUILD-INFO.txt         commit, timestamp, badging, sha256
```

Built from `daf4568` (2026-12-02T04:53:52Z).

```
sha256  85f53e38dde0a88d26e873fb4d950f65131b46e9aa87b3458af673b6f45787ec  syncbeat-debug.apk
sha256  a1ce74355fe89c215ebd9ed3f5c18c7f0d25ce4c143fa967fbe35bad27f78ede  syncbeat-release.apk
```

Both match `BUILD-INFO.txt`. Both carry a real APK Signing Block with the **v2**
scheme (parsed from the zip, not assumed). Release is signed with a **throwaway
CI key** (`signed with: ci-key`) — installable, not publishable.

**Both packages are ~600 KB smaller than the previous build**, and the reason is
worth knowing: `vite.config` had `sourcemap: true` and the Android build copies
`dist/` wholesale, so every APK was carrying 2.4 MB of `.map` files — the entire
readable source of the app, inside the download. Source maps are now opt-in
(`SOURCEMAP=1`). The current packages contain **zero** `.map` entries, checked by
listing the archive.

Verification of the shipped bundle inside the APK (not of the repo): porcelain
tokens present, `backdrop-filter: blur` count **0**, and the queue-reorder
(`QUEUE_MOVE`) code present in `index-*.js`.

Direct link to send to a phone:

```
https://github.com/rsak0730-cmyk/MUSIC/blob/arena/c8719c38-music/android-artifacts/syncbeat-release.apk
```

### The server setting the APK needs

The WebView origin is `https://localhost`, so the server must allow it:

```bash
ALLOWED_ORIGINS=https://localhost
SESSION_SAMESITE=none     # requires Secure, i.e. HTTPS
```

With the browser-correct `SameSite=Lax` default the cookie is dropped and the app
appears signed out on every launch. This is the single most likely
"it's broken" report.

---

## 9. What is proven, and what is not

**Proven:** both APKs parse, are signed, and contain the current bundle (verified
by unzipping and grepping the shipped JS for the shader, `refract()`, the
Capacitor bridge and `setPositionState`); 269 tests pass; typecheck clean; the
web build is byte-budgeted.

**Not proven — no Android device or emulator existed in the environment.** First
run against a live server, back-button ordering, deep links, keyboard reflow,
offline transitions, session persistence across reboot, lock-screen and Bluetooth
transport keys, and actual frame rate were **never executed**. They are
implemented and reviewed only. `docs/ANDROID.md` § 7 says exactly this; keep it
that way rather than letting a future session quietly promote them to "tested".

**Also never executed:** `tests/e2e` (Chromium cannot be installed here).

---

## 10. Known gaps and defects

Fix these before claiming completeness.

1. **"Full" glass quality is unreachable** — `high` is defined in `QUALITY` but
   `useGlass.ts` maps `full → balanced`. Either map it or delete the level.
2. **`motion` is a real dependency again** and PLAN.md still says it was removed
   (`6ee0a93`). `src/views/PlayerView.tsx:11` imports `motion/react`
   (`AnimatePresence`, `motion`, `useReducedMotion`), and the animation library is
   bundled into the 113 KB-gzip react chunk; a segment measurement puts roughly
   40 KB gzip of that chunk on the motion side of the boundary, so the animation
   library is a meaningful share of it. Either remove the import and drop the
   dependency, or correct PLAN.md's claim. **Do not leave the docs asserting
   something false.**
3. **Queue reorder is not wired in the UI.** Server and domain support
   `QUEUE_MOVE`; `src/components/QueuePanel.tsx` has no drag or reorder affordance.
4. **E2E specs are committed but unrun.**
5. **Rooms are in-memory** — a server restart clears them. Documented in
   SECURITY.md; do not treat as a bug.
6. **Album pages do not exist** and should not be invented (no provider data).
7. Extra touch gestures beyond back/transport are unimplemented.

---

## 11. Traps that already cost time — do not rediscover

- **JDK 25 breaks Gradle 8.14**: `Unsupported class file major version 69` at
  `semantic analysis`. Pin Temurin 21 in CI. Do not bump Gradle.
- **A `--` inside an XML comment is illegal.** A comment quoting `--stage-0` broke
  resource merging with a message about a column. `scripts/check-android-res.mjs`
  now guards it.
- **Two files producing the same resource name in one folder** (`drawable/splash.png`
  next to `splash.xml`) → "Duplicate resources". Same script guards that too.
- **Lint's `MissingDefaultResource` is a real crash**, not a nit: splash art that
  exists only in density-qualified folders fails on any configuration matching no
  qualifier. Keep the unqualified default and keep lint's fatal checks on.
- **GitHub Actions raw logs are unreachable from the sandbox** (blob URL is
  blocked). Diagnose by having CI commit a file to the branch, then
  `git show origin/<branch>:path`. Capture the `* What went wrong:` block, not the
  stack frames.
- **Pushes get rejected** because CI commits artifacts back. Fetch and rebase first.
- **No local Android toolchain** (no javac/SDK); `pip install` is PEP-668-blocked;
  the JDK from jdk4py is JRE-only. Android builds happen in Actions, not locally.
- **PGlite is single-writer**: a running dev server locks `.data/pglite`, so tests
  fail while `npm run dev` is up. Stop the server first.
- **`pkill -f "node server/index.ts"` kills the calling shell.** Use the process
  tools.
- **`node -e` swallows backticks** in shell quoting — use a heredoc or a file.
- **`@capacitor/core` etc. must stay dynamic imports.** A test asserts it so the
  WebView bridge never lands in the web chunk.

---

## 12. How to work here

```bash
npm ci
npm run dev                 # vite :5173 + server :8080, embedded Postgres
npx vitest run              # 269 expected
npx tsc --noEmit
npm run build               # strip shaders + typecheck + vite build
cd android && ./gradlew assembleDebug     # needs JDK 21 + SDK; use CI otherwise
```

For an APK: push, wait ~5 minutes, then `git pull` and check
`android-artifacts/BUILD-INFO.txt` names the commit you pushed. **Never claim an
APK exists because a workflow started** — only when the artifacts are committed
and `BUILD-INFO.txt` is present. Never claim a device test that did not happen.

---

## 13. Standing instructions from the user

- Real APK, not a PWA. Do not stop at "its a PWA" or a TWA.
- Do not claim an APK was generated unless the build actually succeeded.
- Respect YouTube embedded-playback restrictions: no background-audio promises, no
  native audio extraction.
- No fake data, no fabricated albums or catalogues, no placeholder tracks.
- Glass only on controls and navigation; never behind lists, headings, artwork or
  editorial copy.
- Honest fine print everywhere; document limitations instead of hiding them.
- Web app and APK share one backend and one database.

---

## 14. First things to do in the new session

1. `git fetch && git rebase origin/arena/c8719c38-music`, confirm tip and that
   `android-artifacts/` still holds both APKs with a `BUILD-INFO.txt` matching.
2. `npx vitest run` and `npx tsc --noEmit` to confirm the baseline before touching
   anything.
3. Ask the user what the phone did on first launch. That is the only unblocked
   information in the whole project — everything else is either done or listed in
   § 10.


## 2026-12-03 — Premium emerald liquid-glass visual pass

See `CHANGES-liquid-glass.md` for the design-only update. The visual system now uses dark emerald/black with restrained violet and cyan ambient light. CSS blur and backdrop-filter declarations have been removed from application styles; surfaces use layered gradients, translucent fills, thin luminous rims and the existing WebGL renderer. Existing screens and business logic are unchanged. Typecheck, tests, build, browser/GPU and device verification remain pending.
