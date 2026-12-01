# SyncBeat

Listen together, perfectly in time. A shared listening room where every device
follows one clock, with a **liquid-glass** interface built on a real material
system rather than blur alone.

<p align="center">
  <img src="docs/screenshots/home.png" alt="SyncBeat home screen" width="820">
</p>

---

## Why it is different from the original prototype

| Before (single file, 947 lines) | Now |
| --- | --- |
| UI, styles and all logic in `index.html` | React 19 + TypeScript modules under `src/`, typed protocol shared with the server |
| Tailwind JIT + Font Awesome from CDNs | hand-authored token/CSS system, inline SVG icons, self-hosted Inter |
| YouTube API key hard-coded in the client and committed | served at runtime from `/api/config` (or per-device Settings) — see `SECURITY.md` |
| Members hard-`seekTo`-ed every 1.5 s when drift > 0.5 s | clock-offset estimation + drift policy: <120 ms ignored, 120–600 ms corrected by ±4 % rate, only >600 ms seeks |
| Room died when the host disconnected | host migration with a fresh host token and a full state snapshot |
| Join mid-track received a bare `time` | joiners get the snapshot: track, queue, chat history, paused/playing |
| Server trusted clients; no limits; dead sockets leaked rooms | validation, per-socket rate limit, heartbeat reaping, idle TTL, origin check |
| `alert()` ×6, contrast 2.6:1, no focus management | toast system, contrast-checked tokens, dialog semantics with focus trap |
| 545 KB × 2 identical PWA icons | 10 KB / 53 KB / maskable, generated from one SVG |
| Cache-first SW pinned users to old UI (`syncbeat-v31`) | versioned precache: network-first shell, immutable hashed assets, `/api` never cached |

## Quick start

```bash
npm install
npm run dev          # Vite on :5173 + room server on :8080, /ws and /api proxied
npm test             # 115 tests: protocol, sync maths, room domain, live sockets, UI, build audit
npm run build        # typecheck + production bundle
npm start            # one origin: static SPA + /ws + /api on :8080
```

Node **≥ 22.6** is required: the server is TypeScript executed by Node's native
type stripping, so there is no build step for the backend.

### Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP + WebSocket port (default `8080`) |
| `YOUTUBE_API_KEY` | Enables in-app search. Not required to play links. |
| `ALLOWED_ORIGINS` | Comma-separated extra origins allowed to open `/ws` |
| `WS_TARGET` | Dev proxy target for `/ws` (default `ws://127.0.0.1:8080`) |

## Architecture

```
shared/        protocol.ts (versioned wire format) · sync.ts (clock + drift maths, pure)
server/        index.ts (HTTP + WS) · room.ts (pure domain) · registry.ts
src/
  hooks/       useRoom (socket + snapshots) · useAudioSync (drift engine) · useGlass
  lib/         socket (backoff, clock) · youtube (search) · youtubePlayer · settings
  components/  Home · Artwork · Transport · QueuePanel · PeerList · ChatPanel · Sheets
  styles/      tokens.css · glass.css · base.css · components.css · extras.css
tests/         unit · server (real sockets) · e2e (Playwright)
```

### How the sync actually works

1. The server stamps every playback change with its own clock and a monotonic
   `seq`.
2. Clients measure a clock offset with NTP-style `PING`/`PONG` sampling and keep
   the lowest-RTT estimate.
3. `positionAt(nowPlaying, serverNow)` gives the authoritative position.
4. `driftAction(expected, actual)` decides: hold, nudge `playbackRate` (±4 %),
   or seek (rate-limited to one per 2.5 s). Unit-tested in
   `tests/unit/sync.test.ts`.

### The glass material

Four layers, one `.glass` primitive (`src/styles/glass.css`):

| Layer | What it is | Where |
| --- | --- | --- |
| Frost | `backdrop-filter: blur() saturate() brightness()` | all browsers |
| Refraction | SVG `feDisplacementMap` bevel fed by a radial `feImage` map | Chromium only, `@supports` |
| Tint + sheen | gradient tint, pointer-tracked specular (`--mx/--my`) | all browsers |
| Edge | inset rim light + masked conic highlight | all browsers |

Technique adopted from **[archisvaze/liquid-glass](https://github.com/archisvaze/liquid-glass)** (MIT),
extracted into a parameterised system instead of per-element filters. Budgets:
≤ 12 glass surfaces on screen, three blur tiers, `contain: paint`, and a
full-screen stage that deliberately does **not** use `backdrop-filter`.
`prefers-reduced-transparency`, `prefers-reduced-motion` and a Lite/Off glass
setting are first-class.

## Testing

See [`docs/TESTING.md`](docs/TESTING.md) for the full report with real output.
Browser E2E specs live in `tests/e2e` and run with:

```bash
npx playwright install chromium
npm run e2e
```

## Browser support

Chromium gets the full refracting bevel. Safari and Firefox get the identical
tint, sheen and edge stack without displacement (`@supports` guard), which is the
documented degradation. iOS 15+ / modern evergreen browsers are supported.

## License & credits

The liquid-glass technique follows the MIT-licensed `archisvaze/liquid-glass`
demo; no code is vendored from GPL or unlicensed projects. See
[`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md) for the reference evaluation.
