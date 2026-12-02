# Sync engine — implementation report

What was built, what was proved, and what was not. Every claim under
**Tested** names a test that exists and has been run; anything without one is
under **Not tested**, and nothing is described as working because it looks
right.

---

## 1. Implemented

### The flow

Host request → server validates host → prepare → broadcast → each device loads
its own player → READY → server picks a future instant → all start → continuous
drift correction. The host obeys the same broadcast as everyone else.

| Piece | Where | What it does |
|---|---|---|
| Prepare barrier | `server/room.ts`, `server/index.ts` | `prepare()` opens a barrier with a deadline, `markReady()` records acks, `commit()` computes `playAt = now + scheduleLead(maxRtt)` and broadcasts one frame to everyone. |
| Barrier timeout | `server/index.ts` `openBarrier()` | A device that never answers cannot hang the room: a timer commits with whoever is ready. A newer request replaces a pending barrier without committing the old one. |
| Scheduled start | `src/sync/engine.ts` `applyFrame()` | Converts `playAtServerTime` to a local monotonic instant and plays then, not on arrival. A commit read *after* its start seeks to the elapsed position instead of starting from the top. |
| Drift correction | `engine.correct()`, `shared/sync.ts` | Deadband 120 ms, rate nudge to 600 ms, seek beyond, 2.5 s seek cooldown, buffering checked first. |
| Clock | `src/lib/socket.ts`, `shared/sync.ts` | NTP-style samples per PING, folded among low-RTT samples; window discarded on reconnect and on browser online/offline events. |
| Providers | `src/sync/providers.ts` | `YouTubeProvider`, `Html5Provider`, `NullProvider` behind one adapter interface with explicit capabilities. |
| Live | `shared/live.ts` | Separate model: seekable range, DVR window, edge distance, catch-up target, per-operation limitations with reasons. |
| Metrics | `engine`, `shared/sync.ts` | Command delivery latency, scheduled-start difference, drift, buffering duration and recovery time are recorded **separately**; none is derived from another. |

### Operations

| Operation | Behaviour |
|---|---|
| play | Barrier, then scheduled start |
| pause | Immediate; position frozen, no barrier |
| resume | Fresh barrier (a resume is a start, not an un-pause) |
| seek | One request on slider release, carrying `againstSeq`; stale requests rejected |
| next / previous | Barrier, after the fix in §5 |
| queue select | `PLAY_QUEUE_ITEM` → barrier |
| media change | `PLAY_MEDIA` → barrier |
| late join | Current position, not the start |
| host transfer | A member is promoted on host socket close; playing continues |
| reconnect | `RESYNC` returns the full snapshot, peers and a sync frame |
| buffering | Reported by the device, reflected in the room phase, first in the drift policy |

### UI

One pill (`SyncStatus`), in the room header and the player. Five distinct
states, because the fixes differ: `Reconnecting`, `Offline`, `Measuring clock`,
`Waiting n/m`, `Buffering`, `Synchronised`, `Slight drift`, `Resynchronising`,
`Cannot play here`. The existing design is untouched apart from the pill; the
seek slider previews locally while dragging and commits once.

---

## 2. Tested

**373 tests, 21 files, 0 failures**; `tsc --noEmit` clean; production build
succeeds.

The sixteen mandated scenarios:

| # | Scenario | Coverage |
|---|---|---|
| 1 | Two clients | `syncScheduling.test.ts`: identical `playAtServerTime`, identical `seq` |
| 2 | Three or more | Same file: commits only after all three are ready |
| 3 | Host presses play | Same file: `PREPARE` → `READY` → `COMMIT` |
| 4 | Identical authoritative command | Same: equal `playAtServerTime` and `seq` across devices |
| 5 | Pause / resume | Same: pause is immediate with no start instant; resume re-runs the barrier and lands on the same instant |
| 6 | Seek on release | `seekOnRelease.test.tsx` (preview does not commit, one commit with the released value); `roomTransport.test.tsx` (a member cannot seek); server rejects stale `againstSeq` |
| 7 | Late join | `syncScheduling.test.ts`: current position, not the start |
| 8 | One device buffers | Same: room phase shows the stall; `syncEngine.test.ts` ‘never seeks while the provider is buffering’ |
| 9 | Disconnect | Same: reconnecting client is handed fresh state |
| 10 | Reconnect | Same, plus `socketClock.test.ts`: the clock window is discarded |
| 11 | Host disconnect | Same: promotion, playback continues |
| 12 | Stale command | Same: superseded `againstSeq` → `stale_seek` |
| 13 | Latency increase | `syncEngine.test.ts`: a worse estimate is not a worse position, so no seek |
| 14 | Jitter increase | Same: the 2.5 s cooldown; verified to fail with the cooldown removed |
| 15 | Missed scheduled start | Same file, ‘catches up instead of restarting when the start was missed’ |
| 16 | Provider load failure | Same: the error becomes a message and the status stops claiming synchronised; `live.test.ts`: YouTube reports no live window |

**Adversarial cases that found real bugs** (§5): member transport refused,
end-of-queue skip, `next`/`previous` through the barrier, no playing frame
without a scheduled start, provider error clearing the synchronised claim.

**Honesty checks**: the bundle budget is re-derived from measurement, not
widened silently; the shipped JS is scanned for an API key prefix.

---

## 2b. Verified against a running server

`scripts/smoke-live.mjs` drives a real process over a real socket: **24/24**.

The rest of the app was checked against that same process, not assumed:

| Surface | Result |
|---|---|
| `/api/health` | ok, pglite, migrations 0001 and 0002 applied |
| Register + session | real user returned, cookie session works |
| Likes / playlists / history | write and read back real rows |
| `/api/resolve` (paste a link) | resolves a video id with **no** API key, as the search hint claims |
| `/api/search` without a key | honest `search_not_configured` with a hint, not an empty-looking success |
| SPA shell + JS assets | 200 |
| CSP | allows YouTube iframe + API, blocks the rest; `frame-ancestors` configurable |

One environmental failure found and fixed here: the local dev database had
become unusable ("tuple concurrently updated"), so auth and the whole library
returned 503 while rooms kept working. That is a corrupted PGlite directory, not
a code defect, but it is the exact half-working state that reads as "broken app".
Rebuilt and re-verified end to end.

---

## 3. Not tested

Named plainly, because the gap matters more than the list of passes.

- **No real audio alignment.** No test plays two speakers and measures the
  difference. Every "synchronised" figure above is about protocol and arithmetic,
  not about sound arriving at two pairs of ears at the same moment.
- **No real YouTube player.** The IFrame API is never instantiated in a test.
  `YouTubeProvider` is exercised only through its bridge shape. Autoplay policy,
  embed restrictions and the `cueVideoById` behaviour are reasoned about, not
  observed.
- **No browser rendering.** The screenshot pipeline cannot run here, so the pill
  is asserted through the DOM, not through pixels. Its visual placement has not
  been seen.
- **No E2E.** No Playwright/Cypress run against a live server and browser pair.
- **No real device.** Neither APK was rebuilt for this work; the APK artifacts
  are from an earlier commit.
- **No live stream tested.** `shared/live.ts` is unit-tested arithmetic. No HLS
  or DASH stream was played, so the seekable-range behaviour is as specified,
  not as observed.
- **Android, iOS and network partitions** are reasoned about, not exercised on
  hardware.

### What "synchronised" means in the tests

It means the engine decided the local position is within the deadband of the
expected position, using a fake provider whose position the test controls. It
does **not** mean two sound cards agree. No test claims zero-millisecond
synchronisation, and the report does not either.

---

## 4. Blocked

| Item | Blocker | State |
|---|---|---|
| Real-device audio measurement | No physical devices, no audio capture in the sandbox | Deliverable withheld rather than simulated |
| Production deploy | Creating a Render service and a database is an operator action; production credentials are out of scope without approval | `render.yaml` and docs are ready |
| APK rebuild | No Android SDK in this environment | Existing artifacts left untouched |
| Screenshots of the new pill | No browser rendering | Described from the DOM and CSS only |

---

## 5. Defects found and fixed

Each was found by writing a test that failed for the right reason, and each fix
was verified against a control run where the test is expected to fail.

1. **The engine drove nothing.** `SyncEngine` existed, was tested, and no code
   called it. The room protocol scheduled starts that no player ever observed.
2. **`next`/`previous` bypassed the barrier.** They broadcast a bare `SYNC` with
   no `playAtServerTime`, so each device started the new item when its frame
   arrived — up to a round trip apart. Two of the mandated media operations were
   not synchronised at all.
3. **The player's transport bypassed the server.** The full-screen player's play,
   next and prev called the local bridge directly; a member pressing play started
   their own playback. The room bar and the player had different rules.
4. **The engine claimed synchronisation for a failed provider.** `correct()`
   returned early on `error` before setting any status, so the last status stood.
5. **Socket clock estimation was not the tested policy.** It pinned the single
   lowest-RTT sample forever, so one lucky measurement survived a network change.
6. **`loadVideoById` then `pauseVideo`** played audibly before pausing, defeating
   the point of the barrier on every non-autoplay load.
7. **Two tests passed vacuously** — a status assertion with no positive control,
   and symmetric latency that cancels out and cannot corrupt an offset.

---

## 6. Incomplete

- The seek slider's stale-command guard uses `room.frame?.seq` at release; a
  drag across a commit is rejected rather than silently re-aimed. The message now
  says "the room moved on while you were seeking" instead of a generic invalid
  request; the wording has no test.
- `SyncStatus` shows drift in milliseconds only above 150 ms; below that it says
  `Synchronised` with no figure. Deliberate, not measured against a listener.
- Live media is carried through the protocol and exempted from drift correction
  in the engine, but there is no live-specific UI: no edge indicator, no
  catch-up button, no disabled-with-reason seek slider. The arithmetic in
  `shared/live.ts` is tested; nothing renders it yet.
- The `failed` status is wired to the indicator but the player's own error UI
  (`blocked`, with its watch link) is unchanged and still the primary surface.
- Per-component bundle attribution was abandoned as unreliable (§ the budget
  comment in `tests/unit/build.test.ts`), so the reported cost is the total.

---

## 6b. Running it

```bash
npm install
npm run build          # shader strip, tsc, vite build
ALLOW_EMBEDDING=1 npm start   # set the flag only to view it inside another page
# http://localhost:8080 — one process, SPA + REST + WebSocket
node scripts/smoke-live.mjs   # 24 checks against the running process
```

Without `YOUTUBE_API_KEY`, search says so and pasting a link still works. That is
tested, not hoped for.

---

## 7. Requires approval

None of the following was done, and none will be without a decision:

- creating the Render service or database, or setting `DATABASE_URL` /
  `YOUTUBE_API_KEY` in a production environment;
- rebuilding or replacing the APKs;
- any change to the database schema (none was needed — no migration was added);
- any change to authentication.
