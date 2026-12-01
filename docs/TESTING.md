# Testing report — SyncBeat 2.0

All output below is copied from real runs in this workspace. Nothing is claimed as
passing unless the command was executed here. Where a tool cannot run in this
sandbox, it is stated explicitly.

Environment: Node `v22.22.3`, npm `10.9.8`, Linux (sandbox), Chromium **unavailable**
(Playwright browser download blocked — see §5).

---

## Phase 0 — foundations, protocol, room server

### Commands

```bash
npx tsc --noEmit      # typecheck client + server + tests
npx vitest run        # unit + room-domain + real-socket integration
```

### Result — 2026-12-01

```
 Test Files  4 passed (4)
      Tests  86 passed (86)
TSC:0
```

### Breakdown

| File | Tests | What it covers |
| --- | --- | --- |
| `tests/unit/protocol.test.ts` | 23 | room-code generation/alphabet, normalisation, name/chat bounds, YouTube URL parsing (10 forms), media-item sanitisation, message parsing/rejection, seek clamping |
| `tests/unit/sync.test.ts` | 17 | NTP offset estimation, best-sample selection, `positionAt` (play/pause/clamp), drift policy deadband & symmetry, hard-seek guard, frame ordering, latency compensation |
| `tests/unit/room.test.ts` | 24 | capacity, naming, host authority (member, stolen token, stale token), anchored playback, pause/resume, seek clamping, monotonic seq, queue advance/stop/idempotent `ENDED`, previous-restart rule, queue dedupe/move/clamp/cap, chat history cap, host migration, lifecycle |
| `tests/server/rooms.test.ts` | 22 | live WebSocket: welcome/ping, malformed JSON, wrong upgrade path, create/join/not-found/already-in-room, member sync fan-out, pause+seek propagation, member playback rejection, resync, queue broadcast, chat both ways, reaction allow-list, host migration with working token, explicit close, room deletion, rate limiting, oversize frame isolation |

### Bugs this phase found and fixed

1. **`ENDED` was not idempotent** — a finished queue kept emitting `ended` frames on every repeat message. `ended()` now short-circuits when the last track is already parked at its end.
2. **Duplicate `chat` identifier** in `Room` (field vs method) made the domain uncompilable; the history array is now `messages`.
3. **`LIMITS.chatLength` / `queueLength`** were objects, not numbers — every length check was a type error, i.e. chat and queue limits were never actually enforced.

### Deliberate behaviour confirmed by tests (not bugs)

- The host receives the `SYNC` frame it triggered, so its own player is corrected against `serverTime` like everyone else's.
- `ws` `maxPayload` closes a socket that sends a >16 KB frame (code 1009). The guarantee asserted is process/room survival, not socket survival.
- Room codes strip spaces and dashes before validation because people read codes aloud.

---

## Protocol compatibility probe (manual, pre-test-suite)

Two real sockets against an ephemeral server on one process:

```
WELCOME host: 2
config: {"protocol":2,"wsPath":"/ws","youtubeApiKey":null,"features":{"reactions":true,...}}
room created: TMXXBU | role: host | token: true
guest joined peers: DJ Ada/host,Bo/member
guest got SYNC: {"itemId":"t1","playing":true,"positionMs":0,"serverTime":1796140687273,"seq":1,"cause":"track"}
guest pause rejected: not_host
chat delivered to host: Bo joined
reaction delivered: 🔥
promoted to: host | new token: true
room closed frame: host_closed
rooms remaining: 0
```

---

## Known limitations of this environment

| Capability | Status |
| --- | --- |
| `tsc`, `vitest`, `vite build` | ✅ available and executed |
| Chromium / Playwright browsers | ❌ download blocked (`Download failure, code=1`) — E2E specs are authored but **not executed here** |
| `sharp` (icon generation) | see Phase 7 report |

Any phase gate that depends on the unavailable tool is reported as such, and the
equivalent non-browser assertion is executed instead.
