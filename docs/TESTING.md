# Testing report — SyncBeat 2.0

Every result below is copied from a real run in this workspace. Nothing is
claimed as passing unless the command was executed here. Where a tool cannot run
in this sandbox, that is stated plainly and an alternative assertion is run
instead.

Environment: Node `v22.22.3`, npm `10.9.8`, Linux sandbox.
**Browser E2E is not executable here** (see "Environment limits").

---

## Live smoke test

The vitest suite uses an in-process server. `scripts/smoke-live.mjs` speaks the
real WebSocket protocol to a **running** process, so it also proves the binary
that would be deployed:

```bash
npm start &                      # or npx tsx server/index.ts
node scripts/smoke-live.mjs      # defaults to ws://127.0.0.1:8080/ws
```

24 checks: create, join, live-item flag, barrier, identical start instant,
pause, resume, seek, stale seek, member refusal, skip, late join, buffering and
recovery, reconnect, queue survival, host transfer.

It is worth running precisely because it is not the same code path as the unit
tests: it found two wrong assertions of mine (a check ending in `|| true` that
could not fail, and a host-transfer check reading the wrong device's mailbox)
within minutes of existing.

---

## Final run (phase 8)

```bash
npx tsc --noEmit      # typecheck client + server + tests
npx vitest run        # unit + room domain + live sockets + UI + build audit
npm run build         # production bundle
```

```
 Test Files  6 passed (6)
      Tests  115 passed (115)
TSC: exit 0

dist/assets/index-*.js     56.6 kB │ gzip: 18.4 kB
dist/assets/react-*.js    218.3 kB │ gzip: 68.2 kB
dist/assets/style-*.css    42.5 kB │ gzip: 10.4 kB
✓ built in ~230 ms
```

| Suite | Tests | Covers |
| --- | --- | --- |
| `tests/unit/protocol.test.ts` | 23 | code alphabet/normalisation, name & chat bounds, 10 YouTube URL forms, media sanitisation, message parsing, seek clamp |
| `tests/unit/sync.test.ts` | 17 | NTP offset, best-sample, `positionAt` play/pause/clamp, drift deadband symmetry, hard-seek guard, frame ordering, latency compensation |
| `tests/unit/room.test.ts` | 24 | capacity, host authority (member / stolen token / stale token), anchored playback, pause-resume, seek clamp, monotonic seq, auto-advance + idempotent ENDED, previous rule, queue dedupe/move/cap, chat cap, migration, lifecycle |
| `tests/server/rooms.test.ts` | 22 | live sockets: welcome/ping, bad JSON, wrong upgrade path, create/join/not-found, sync fan-out, pause+seek propagation, member rejection, resync, queue broadcast, chat both ways, reaction allow-list, migration token, explicit close, room deletion, rate limiting, oversize frame isolation |
| `tests/unit/app.test.tsx` | 16 | mounts the real App in jsdom: hero+form, LIVE status from the socket, room view from a pushed snapshot, PONG clock chip, error toast (not `alert`), settings dialog + Escape + focus return, palette applied only on save and persisted, name persistence, join validation, transport host/member states, keyboard space, drift pill, button/field/slider a11y |
| `tests/unit/build.test.ts` | 13 | no `AIza…` in `src/` or dist, no Tailwind/Font Awesome CDN, no `alert()`/`confirm()`, old `server.js` + `syncbeat-v31` gone, manifest validity (maskable, colours, start_url), icons exist, 192 px icon < 40 KB, app JS < 40 KB gz, total JS < 120 KB gz, CSS < 20 KB gz, SW + manifest emitted |

---

## Defects found and fixed by the tests (not by guesswork)

| # | Found by | Defect | Fix |
| --- | --- | --- | --- |
| 1 | `room.test` | `ENDED` was not idempotent — a finished queue emitted a frame on every repeat | short-circuit when the last track is parked at its end |
| 2 | `tsc` | `Room` had a field **and** a method named `chat`; the domain did not compile | history array renamed `messages` |
| 3 | `tsc` | `LIMITS.chatLength` / `queueLength` were objects, so every length check was a type error — chat and queue limits were **never enforced** | plain numbers |
| 4 | `app.test` | join-code validation was unreachable: the button was disabled below 4 characters, so the error could never be shown | button stays enabled and explains the failure |
| 5 | `app.test` | palette applied one frame late (effect) causing a visible repaint | applied during render |
| 6 | `useGlass` review | `window.matchMedia` assumed present (crashes in old webviews / test envs) | guarded |
| 7 | prod probe | `/manifest.webmanifest` was not emitted into `dist`, so the server SPA-fell back to HTML for it | manifest copied at build; `manifest.json` alias kept for old installs |
| 8 | prod probe | 545 KB × 2 identical icons | generated 10 KB / 53 KB / maskable from one SVG |

## Deliberate behaviours confirmed by tests

- The host receives the `SYNC` frame it triggered, so its own player is corrected against `serverTime` like everyone else's (no separate host path to drift).
- `ws` `maxPayload` closes a socket that sends a > 16 KB frame (1009 by design, not 1009 = "message too big") — the asserted guarantee is process/room survival.
- Room codes strip spaces and dashes before validation, because people read codes aloud.
- A palette change is a draft until **Save**; it is not applied live. Asserted.

## Environment limits (measured, not assumed)

| Attempt | Result |
| --- | --- |
| `npx playwright install chromium` | `Download failure, code=1` (CDN not reachable) |
| `node_modules/@sparticuz/chromium` (75 MB bundled Chromium) | extracts, then `libnspr4.so: cannot open shared object file` |
| `apt-get download libnspr4` | `Unable to locate package` |
| `puppeteer` browser download | same CDN class, blocked |
| pip mirror | unreachable |

Therefore: `tests/e2e/*.spec.ts` + `playwright.config.ts` are committed and
reviewed, but **not executed here**. The equivalent guarantees that *can* run
are covered by the 22 real-socket server tests and the jsdom App tests. Run
`npx playwright install chromium && npm run e2e` locally to execute them.

## Zero-network assertion

The client no longer requests any third-party CSS/JS: the only external origins
are YouTube (iframe API, thumbnails) and `googleapis.com` for search when a key
is configured. Verified by `build.test.ts` (no Tailwind/Font Awesome) and by
inspecting the built HTML.
