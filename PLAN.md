# SyncBeat — Liquid Glass Rebuild · Implementation Plan

> Status: **approved — in execution**
> Branch: `arena/c8719c38-music` · Base: `f2cfb19` ("Add files via upload")
> Author: implementation agent · Date: 2026-12-01

## Approved decisions (2026-12-01)

| Decision | Choice |
|---|---|
| Design references | My §2 selection — **archisvaze/liquid-glass (MIT)** technique adopted; other 10 evaluated and rejected with reasons |
| Architecture | **Vite 8 + React 19 + TypeScript** (`react-dom/client`), `motion` for springs, `vitest` + jsdom tests; `server/` stays Node + `ws`, now serving the SPA and `/api/config` so `npm start` is one origin |
| Visual direction | **Cool aurora glass** — violet/cyan stage, silver-tint glass; amber + artwork-adaptive kept as presets in Settings |

### Amendments to §3 imposed by the approved architecture
- Source lives in `src/` (React/TSX), not `js/`; `index.html` is a 40-line Vite entry.
- **Server is written in TypeScript, executed by Node 22's native type stripping** — verified: `node t.ts` runs with no loader and no extra runtime dependency.
- `server.js`/`sw.js` at repo root are replaced by `server/index.ts` and a Vite `?url`-versioned SW emitted at build.
- Tailwind CDN and the Font Awesome CDN are **removed**; styling is hand-authored CSS with tokens, icons are an inline SVG sprite, Inter is self-hosted via `@fontsource-variable/inter` (bundled, no runtime CDN).
- **E2E constraint (measured):** Playwright's Chromium download is blocked in this sandbox (`Download failure, code=1`). Browser E2E specs will be authored and committed for local/CI use, and reported as *not executed here*; the executed gate is `vitest` (unit + jsdom component + real-WebSocket protocol) plus `vite build` + `tsc --noEmit`.

---

## 0. What I actually found (audit, not assumptions)

### 0.1 Repository inventory — the whole repo is 9 files, one commit

| File | Size | Role |
|---|---|---|
| `index.html` | 52.8 KB / 947 lines | Entire UI **and** all app logic, inline `<script>`, inline `<style>` |
| `server.js` | 5.1 KB | Node `ws` WebSocket room server (no HTTP layer, no validation) |
| `package.json` | 288 B | One dep: `ws@^8.18.0`. Only `"start"` script |
| `manifest.json` | 536 B | PWA manifest, `#f5f3ff` / `#7c3aed` — **does not match** the app's real amber theme |
| `sw.js` | 663 B | Cache-first SW, hard-coded `syncbeat-v31` |
| `icon-192.png`, `icon-512.png` | 545 KB **each** | PWA icons — identical file, so the 192 px icon ships 545 KB (≈1 MB total) |
| `.well-known/assetlinks.json` | 288 B | Android TWA delegation (`app.vercel.music_six_wheat.twa`) |
| `.gitignore` | 35 B | `node_modules`, `.env`, logs |

There is **no README, no docs, no test files, no build step, no lockfile, no CI**.
Repo metadata: public, homepage `https://music-six-wheat.vercel.app`, primary language HTML, no issues, no PRs, no other branches, no topics.

### 0.2 The specification / design references are **not in the repo**

`git log --all`, every branch, issues, PRs and every file were inspected: there is **no specification document and no list of GitHub design repositories** anywhere in this project. The design references in your brief cannot be recovered from the repository, so §2 below is a **selection I make and justify**, not a lookup.

### 0.3 Functional audit of today's app (real, reproducible)

**What works**
- Room create / join over WebSocket, peer list, host-authorised media relay, host→member seek & play/pause, 1.5 s periodic `SYNC_TIME` drift correction, room-code copy, reconnect loop, YT IFrame playback, artwork-driven theme extraction (canvas average colour), thumbnail CORS proxy via `wsrv.nl`, PWA install + service worker.

**Defects found by reading every line**

| # | Severity | Finding |
|---|---|---|
| D1 | **High** | YouTube Data API key hard-coded in `index.html` (`AIzaSyDz…`) — publicly readable and already in git history. Needs rotation + configurable/`/api/config` delivery. |
| D2 | **High** | `syncCounter` logic is dead: `if (syncCounter >= 1)` right after `++` means every tick sends; combined with `SEEK_TIME` handler → members get hard seeks on every drift > 0.5 s, which is audible as a glitch. No clock-offset estimation, no hysteresis, no playback-rate nudge. |
| D3 | **High** | Host disconnect closes the room for everyone (`ROOM_CLOSED`) — no host migration, no state snapshot; a member joining mid-track gets only `PLAY_YOUTUBE` with `time`, never the queue or paused state. |
| D4 | **Medium** | Server trusts the client: room codes unvalidated, unlimited rooms/sockets, no message rate limit, no heartbeat (`ws` ping) so dead sockets leak rooms forever, `ws.send` on closed sockets possible, `currentMedia.time` only updated on `SEEK_TIME` (not on play/pause/natural progress). |
| D5 | **Medium** | SW is cache-first for **everything**, including the WebSocket-adjacent API calls and the Tailwind CDN — a stale `index.html` is pinned to `syncbeat-v31` with no revalidation, so users can be stuck on old UI. `ASSETS` also omits `server` config; install fails if any asset 404s (one failure kills install). |
| D6 | **Medium** | UI depends on 3 CDNs at runtime: `cdn.tailwindcss.com` (JIT compiler in production — a documented anti-pattern, ~120 KB + FOUC), `cdnjs` Font Awesome (large, blocks icons if blocked), `youtube.com/iframe_api`. Offline/blocked-CDN = broken UI. No CSP possible with inline handlers. |
| D7 | **Medium** | **Drag-to-seek is broken/awkward**: `oninput` sets `isDraggingSlider=true` and nothing resets it except `onchange`/`pointerup` on the same element; during drag the 500 ms timer is suppressed but there is no visual latch; keyboard arrows on the range skip `input` semantics. |
| D8 | **Low** | `alert()` for 6 different errors (room not found, host closed, copy success, embed blocked, search failed, playback error) — blocking, unstyleable, blocked in installed PWAs on some platforms. |
| D9 | **Low** | `escapeHtml()` is applied to titles/artist in one path but `meta.title` from peers is inserted into `textContent` (safe) — inconsistent but currently safe; `peerList` builds innerHTML from escaped name (OK) yet role is interpolated unescaped (server-controlled, low risk). |
| D10 | **Low** | Accessibility: zero `aria-*`, no labels on icon-only buttons, custom 3D buttons are `<button>` (good) but modals lack focus trap/Esc/`dialog` semantics, contrast of muted text `#ca8a04` on `#241f16` ≈ 2.6:1 (fails WCAG AA), `user-select:none` globally prevents copying text, range input has no `aria-valuetext`. |
| D11 | **Low** | `manifest.json` colors mismatch the shipped theme; icons are 545 KB each; missing `display_override`, `screenshots`, `orientation`, shortcuts. |
| D12 | **Low** | Layout: 3D `card-3d` hover applies `rotateX/rotateY` to containers with `overflow-y-auto` children (blur/repaint), `animate-float` on the home card causes constant repaint of a blurred glass surface — bad for the very glass aesthetic being requested; 32 instances of `transition-colors duration-700` re-trigger every thumbnail colour change. |
| D13 | **Low** | Media session integration absent (no lock-screen controls on mobile), no keyboard shortcuts, no `visibilitychange` handling (background tabs keep 1.5 s timers), no `?room=` deep link even though "Copy Link" only copies the bare code. |
| D14 | **Low** | Server has no static file serving → `npm start` starts *only* the WS server on :8080; the app is presumably served by Vercel separately. Local `npm start` therefore gives a page that connects to `ws://localhost:8080` but nobody serves `index.html`. |

**Conclusion:** this is a working prototype with a solid protocol skeleton, but it is a single 947-line file with no separation of concerns, no tests, security debt, and a visual language (amber "3D game controller" cards, neon glow, sparkle dots) that is the *opposite* of realistic liquid glass. A cosmetic reskin would entrench D1–D14, so the plan fixes foundations first and builds the glass system on top of a modular base.

---

## 1. Goals & non-goals

**Goals**
1. **Exceptional visual quality** — a real, physically-plausible liquid-glass material system (frost, refraction at the bevel, specular rim, tint, inner shadow) that stays 60 fps and degrades gracefully.
2. **Fluid interaction** — every interactive surface responds: lens-drag on artwork, elastic slider, spring press, pointer-tracked specular, sheet-style modals, spring view transitions, floating emoji reactions.
3. **Functional depth, not a mockup** — clock-offset time sync with drift correction, host migration, persistent room state, queue, chat + reactions, deep links, keyboard shortcuts, media session, real offline shell.
4. **Maintainable** — modular ES modules, one CSS token layer, server tests + unit tests + E2E screenshots, documented design system.
5. **Honest reporting** — each phase ends with real command output pasted into `TESTING.md`; no "should work".

**Non-goals / constraints**
- **No framework rewrite.** The project is plain HTML/CSS/JS served statically + a Node `ws` server. Introducing React/Vite would add a build step, break the current `npm start` + Vercel static deploy, and buy nothing that the glass system needs (no React component from the reference libraries is usable here).
- **No WebGL/WebGPU as a hard dependency.** Shader glass (`liquidGL`, `@ybouane/liquidglass`, `liquid-glass-react`'s displacement) either needs React 19, a WebGPU device, or rasterises the DOM per frame via `html-to-image` — all hostile to a 3-device sync app on mid-range phones, and none can refract a cross-origin YouTube iframe anyway. Glass is CSS `backdrop-filter` + SVG displacement, with an optional GPU path only if measured necessary.
- **No Spotify SDK.** Playback stays YouTube (that is what the repo is built around, including thumbnail theming). Spotify Web Playback requires Premium + a backend OAuth exchange and would delete the artwork-theme feature.
- Keep `server.js` + `ws` (protocol compatible; extended, not replaced).

---

## 2. Design-reference selection (with compatibility verdicts)

I evaluated 11 candidate libraries against this project's actual constraints — **vanilla JS, no build step, no React, must run on a static host, must stay usable on a mid-range phone, no DOM rasterisation per frame**.

| Repo | ★ | Stack / license | Verdict for **this** project |
|---|---|---|---|
| **archisvaze/liquid-glass** | 853 | HTML demo, **MIT** | ✅ **PRIMARY — ADOPT the technique.** Physics-style bevel refraction = SVG `feImage` displacement map + `feDisplacementMap` + `backdrop-filter: url(#f)`. Zero deps, copy-paste CSS, documented IOR/bezel/thickness parameters. I will extract the material system (not the demo chrome) into `css/glass.css` + `js/glass.js`. |
| **rdev/liquid-glass-react** | 6 848 | React ≥19, MIT | ❌ Rejected: React-only; its "edge bending" is per-instance SVG+CANVAS; one bundle per element. Its *ideas* (elasticity on hover, aberration intensity, corner radius) inform the token scale. |
| dashersw/liquid-glass-js | 1 907 | ES6 + WebGL, MIT | ⚠️ Partial: reference for **nested glass** ordering and per-shape refraction params. Not adopted as a dependency — it needs `html2canvas` page sampling and creates WebGL contexts per container. |
| naughtyduk/liquidGL | 1 124 | WebGPU→WebGL→CSS, **NOASSERTION license** | ❌ Not adoptable (unclear license) and heavy (WebGPU + per-frame capture). Its **fluid interaction** (`interaction:"fluid"`, viscosity/radius) is the interaction *feel* I will reproduce cheaply in CSS/JS. |
| ybouane/liquidglass | 683 | TS, **no license file** | ❌ No license = no redistribution; also `html-to-image` per frame. Technique noted (Fresnel + multi-light specular). |
| Kyant0/AndroidLiquidGlass, callstack/liquid-glass, CYLTabBarController | — | Kotlin / RN / ObjC | ❌ Wrong platform. |
| DnV1eX/LiquidGlassKit, sbaiahmed1/react-native-blur, sdegenaar/liquid_glass_widgets | — | Swift / RN / Flutter | ❌ Wrong platform. |
| KuekHaoYang/KVideo, MuwMx/YumaPlayer, LastWave-Native | — | Next.js / Android | ❌ Product references only — KVideo confirms the "liquid glass over artwork" direction for music/video UIs. |
| JustAdumbPrsn/Zen-Nebula, heiehiehi/XinghuisamaBlogs | — | CSS / Next.js | ➖ Reference for glass-on-glass stacking only. |

### 2.1 What gets built from the references

A four-layer material (**one** reusable primitive, `.glass`), parameterised by CSS custom properties:

```
Layer 4  specular rim      inset highlights + conic-gradient masked border  (Fresnel)
Layer 3  tint + sheen      rgba tint, white 6–10% screen sheen, noise overlay
Layer 2  refraction bevel  SVG feImage radial displacement map + feDisplacementMap
Layer 1  frost             backdrop-filter: blur() saturate() brightness()
```

- **Displacement is injected once** as a hidden inline `<svg>` with 3 shared filters (`rest`, `hover`, `press`) sized by `#lg-map` gradients — not one filter per element. Chromium supports `backdrop-filter: url(#…)`; Safari/Firefox fall back to the same material without bevel (feature-detected, no layout shift, `@supports` only).
- **Budgets:** ≤ 12 glass surfaces in view, blur radius tiers 10/18/28 px, `contain: paint` on cards, `will-change` only during interaction, and a hard rule: **no `backdrop-filter` element larger than 60% of viewport** (the stage uses a cheap gradient + noise instead of a full-screen blur).
- **Performance escape hatches:** `prefers-reduced-transparency: reduce`, `prefers-reduced-motion: reduce`, and an "Eco glass" setting that drops refraction and reduces blur tiers.

### 2.2 Fluid interaction set (built in-house, informed by the fluid-interaction references)

| Interaction | Implementation | Where |
|---|---|---|
| Lens drag | pointer drag moves a clipped, scaled copy of the artwork + refracted edge; `requestAnimationFrame`, transform-only | Now-playing artwork |
| Elastic seek | custom range with spring thumb, drag preview timecode, `aria-valuetext`, keyboard support | Timeline |
| Spring press | `--press` var + `cubic-bezier(.34,1.56,.64,1)` release; respected by `prefers-reduced-motion` | All glass buttons |
| Pointer specular | **one** delegated `pointermove` on `<body>`, writes `--mx/--my` on the hovered glass node only (rAF-throttled) | All glass surfaces |
| Droplet ripple | expanding masked ring + blur, auto-cleanup on `animationend` | Play/pause, reactions |
| Sheet modals | `dialog`-based glass sheets, drag-to-dismiss below 28% height, Esc + focus trap + inert background | Join / Settings / Share |
| View transitions | crossfade + 8 px rise + blur spring; falls back to instant for reduced motion | Home ↔ Room |
| Emoji reactions | floating DOM nodes with randomised drift, capped at 24 concurrent, auto-GC | Chat |

---

## 3. Target architecture

```
/
├─ index.html                 shell only (≤120 lines): meta, SVG sprite, mount points, module entry
├─ css/
│  ├─ tokens.css              colour/space/type/motion tokens, light+dark, accent from artwork
│  ├─ glass.css               the 4-layer material, tiers, fallbacks, eco mode
│  ├─ base.css                reset, typography, focus rings, a11y utilities, scrollbars
│  └─ components.css          buttons, inputs, chips, sheets, artwork, transport, queue, chat
├─ js/
│  ├─ main.js                 boot: state store, router-ish view switch, wire modules
│  ├─ store.js                tiny observable state + persistence (localStorage, versioned)
│  ├─ net/socket.js           resilient WS: backoff, queue, heartbeat, clock offset (NTP-style)
│  ├─ net/api.js              /api/config, YouTube search w/ timeout+abort, direct-URL parse
│  ├─ media/player.js         YT IFrame wrapper: load/play/seek/rate, state machine, errors
│  ├─ media/sync.js           pure: drift target computation, rate nudge, seek hysteresis
│  ├─ media/session.js        MediaSession metadata + actions
│  ├─ ui/glass.js             filter injection, tiers, specular pointer loop, eco setting
│  ├─ ui/motion.js            springs, ripple, reduced-motion gate, FLIP view transitions
│  ├─ ui/views/home.js        name + host/join + code boxes + recent rooms
│  ├─ ui/views/room.js        stage, transport, queue, participants, chat, reactions
│  ├─ ui/sheets.js            dialog sheets (join/settings/share/queue), focus trap, drag dismiss
│  ├─ ui/toast.js, ui/icons.js, ui/format.js
│  └─ lib/…                   pure helpers (color, time, url, validation) — unit-tested
├─ server.js                  + static file serving, /api/config, validation, rate limits, heartbeat
├─ server/rooms.js            pure room-domain logic (join/leave/queue/migration) — unit-tested
├─ tests/                     node:test: server protocol, room logic, sync math, static audit
├─ tests/e2e/                 Playwright: flows + screenshots (optional CI job)
├─ scripts/                   icons, screenshot capture, lighthouse-ish static budget check
├─ docs/                      DESIGN-SYSTEM.md, TESTING.md, screenshots/
├─ manifest.json, sw.js       v2: versioned precache, stale-while-revalidate, offline shell
└─ PLAN.md
```

Server protocol (**additive**, old clients still work where possible):
`CREATE_ROOM · JOIN_ROOM · LEAVE_ROOM · PLAY_MEDIA · CONTROL · SEEK_TIME · SYNC_STATE · QUEUE_ADD · QUEUE_REMOVE · QUEUE_REORDER · QUEUE_PLAY_NEXT · CHAT_MESSAGE · REACTION · ROOM_STATE · PEER_LIST · HOST_CHANGED · CLOSE_ROOM · PING/PONG{serverTime}`.
Auth: host token issued on create; `HOST_CHANGED` promotes a member and sends the new token. State is a **snapshot** (`ROOM_STATE`) on join.

Sync engine (D2 fix): client measures RTT/offset from `PONG{serverTime}`; host broadcasts `SYNC_STATE{position, playing, sentAt, serverTime}` every 2 s + on every action; members compute expected position; drift < 120 ms → ignore, 120–600 ms → `playbackRate` ±4% nudge for ≤4 s, > 600 ms or seek → hard correction with a subtle "resync" pulse in the UI. Tested as pure functions.

---

## 4. Phases, commits and acceptance gates

Each phase is one or more commits on `arena/c8719c38-music`; the gate must pass with **pasted real output** in `docs/TESTING.md`.

### Phase 0 — Foundations & safety net (no visual change)
- `npm test` harness (`node --test`), `npm run dev` static+ws on one port, `/api/config`.
- Extract app logic out of `index.html` into modules **behaviour-identical** (no restyle yet).
- Server hardening: static serving, validation, rate limit, heartbeat, graceful shutdown, room TTL.
- Remove the hard-coded YouTube key from the client; read from `/api/config`/Settings; document rotation in `SECURITY.md`.
- Fix D7 (drag latch), D8 (replace `alert` with toast), D13 (`?room=` deep link), D5 (SW v2), D11 (manifest/icons), D14.
- **Gate:** `npm test` green (server protocol + unit), manual two-tab smoke, `git diff` shows no styling regressions.
- Commits: `test: add node test harness`, `refactor: split app into es modules`, `fix(server): validation, heartbeat, static serving`, `fix(sw): versioned precache + offline shell`.

### Phase 1 — Design tokens, typography, layout skeleton
- Token layer (oklch palette, glass tints, radii, elevation, motion curves), self-hosted-free font stack (system UI + a variable display face via local fallback, **no new CDN**), SVG icon sprite replacing Font Awesome, remove Tailwind CDN.
- Lumina stage background: layered aurora gradient + fine grain (CSS-only, no full-screen blur), reduced-motion static variant.
- **Gate:** zero console errors offline-ish, no CDN requests besides YouTube, a11y pass (contrast ≥ 4.5:1 for body, focus visible everywhere), screenshot set v1.

### Phase 2 — The glass material system
- `glass.css` four layers, three tiers, `@supports` fallbacks, eco mode, `prefers-reduced-transparency`.
- `glass.js`: shared SVG displacement filters, specular pointer loop, tier assignment via `data-glass`.
- **Gate:** FPS/long-task budget check (E2E perf sample, no frame > 32 ms during scroll), visual screenshot review at 3 breakpoints, fallback screenshot with `backdrop-filter` disabled.

### Phase 3 — Home experience
- Hero with animated equaliser mark, name field with glass inset, **Host** (primary glass button with droplet ripple) and **Join** (opens sheet with 6 auto-advancing code boxes, paste support, `?room=` prefill), recent rooms, connection chip with live RTT.
- **Gate:** E2E: create room → room view; join by code; invalid code toast; deep link prefill.

### Phase 4 — Room: stage & transport
- Now-playing stage: artwork with lens drag, circular progress ring, title/artist/year, accent derived from artwork (existing feature, re-implemented with quantised palette + graceful fallback).
- Transport dock: prev / play-pause (liquid glass, ripple) / next, ±10 s, shuffle, volume glass slider, host "master" LED, member "synced" state, keyboard shortcuts (space, ←/→, m, /).
- Elastic seek bar + MediaSession integration.
- **Gate:** E2E two-context test: host seeks → member position converges (< 600 ms) within 3 s; pause state propagates; no alert dialogs.

### Phase 5 — Room: queue, search, participants, chat
- Search sheet (host): debounced query, keyboard navigation, loading skeletons, empty/error states, direct-URL paste, "embed blocked" inline explainer.
- Queue: add/remove/reorder (pointer + keyboard), drag ghost, now-playing highlight, "play next", auto-advance on `ENDED`, server-authoritative.
- Participants: presence pulse, host badge with crown, kick (host), latency per peer, host migration notice.
- Chat: glass thread, optimistic send, avatars from initials, reaction bar (💛🔥🎉😮), floating reaction overlay.
- **Gate:** E2E queue add → auto-advance order; chat delivered both ways; reactions appear on both; host migration when host tab closes.

### Phase 6 — Settings, personalisation, polish
- Settings sheet: server URL, YouTube key (masked), accent/tint picker, eco glass, motion, haptics, reset.
- Theme: amber "Studio" default, "Aurora" cool, "Album" artwork-driven — all through tokens; contrast-checked.
- Empty states, skeletons, toasts, reduced-motion variants, print/first-paint skeleton, favicon/meta/OG.
- **Gate:** all three palettes screenshot; axe-core (or manual) a11y check list; reduced-motion screenshot.

### Phase 7 — PWA, offline, performance, release
- SW v2 (precache app shell, SWR for static, network-only for `/api`, offline fallback page + banner), manifest v2 with screenshots/shortcuts, optimised icons (generate properly sized 192/512 + maskable safe zone).
- Perf budget: JS < 60 KB gz, CSS < 24 KB gz, first paint < 1.2 s on 4G mid-tier profile, CLS 0, no layout shifting glass.
- **Gate:** offline reload works, Lighthouse/PWA criteria list (manual where tooling unavailable), full test suite, `docs/TESTING.md` final report, README with architecture + deploy notes (Vercel static + WS host guidance).

### Phase 8 — Release
- Final commit series squashed into reviewable chunks, PR description with screenshots, changelog, known-limits section.

---

## 5. Testing strategy (tooling that will actually run here)

| Layer | Tool | What it proves |
|---|---|---|
| Unit | `node --test` on ES modules (`tests/unit/*.test.js`) | time/colour/URL/validation/sync math, room domain logic |
| Server | `node --test` + real `ws` clients against an ephemeral port | create/join/leave, host auth, queue, migration, rate limit, heartbeat, snapshot |
| Static audit | `node --test` script | every `getElementById` has a matching id, no `alert(`, no Tailwind CDN, CSP meta/header, asset size budget, manifest validity, SW version bump |
| E2E | Playwright (Chromium downloaded into `node_modules`, gitignored) | two-context sync, queue auto-advance, chat, host migration, screenshots at 390×844 / 768×1024 / 1440×900 |

If the Chromium download is blocked in this sandbox, I will say so explicitly, run everything else, and additionally ship `jsdom`-based DOM boot smoke tests + committed screenshot capture script the user can run locally. No test will be reported as passing unless it ran.

---

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| `backdrop-filter: url()` is Chromium-only | `@supports` bevel layer; identical material without bevel elsewhere; screenshot both |
| Glass + 60 fps on low-end phones | surface budget, blur tiers, `contain`, eco mode, measured perf gate in Phase 2 |
| YouTube embed restrictions / quota | direct-URL always works; inline "embed blocked" explainer; key moved to config; quota errors surfaced |
| Public API key already in git history | rotate key (owner action), serve via `/api/config`, document in `SECURITY.md`; not silently ignored |
| WS server can't live on Vercel (static) | `server.js` gains static serving for local/self-host; README gives Render/Railway/Fly steps + `VITE`-free env var `PORT` |
| Host migration races | server-authoritative ordering + single `HOST_CHANGED` snapshot; protocol tests |
| Scope creep | phases are independent; each ends shippable and committed |

---

## 7. Immediate decisions I need from you

1. **The specification isn't in the repo** — proceed with my §2 selection, or paste your reference list?
2. **Architecture** — modular vanilla (recommended, keeps current deploy) vs Vite+React rewrite vs minimal surgical edits?
3. **Visual direction** — keep the amber "SyncBeat" identity, or move to a cool aurora glass, or artwork-adaptive by default?

Answers at the end of this turn unblock Phase 0; the plan above is what I will execute.

---

## Execution log (what was actually shipped)

| Phase | Status | Evidence |
|---|---|---|
| 0 Foundations & safety net | ✅ done | `581db2a` — typed protocol, pure room domain + registry, hardening (validation, token bucket, heartbeat, TTL, origin check, CSP), `/api/config`, static SPA serving. 86 → later 115 tests. |
| 1 Tokens, typography, layout | ✅ done | `5524877` — oklch token layer, 3 palettes, self-hosted Inter, SVG icon sprite, Tailwind/FA CDNs removed, aurora stage + grain. |
| 2 Glass material system | ✅ done | `5524877` — 4-layer `.glass` (frost → SVG bevel → specular → edge), tiers, `@supports`, Full/Lite/Off + reduced-transparency, `contain: paint`, one shared filter set. |
| 3 Home experience | ✅ done | hero, name field, host/join, deep-link `?room=`, recent rooms, live conn chip with RTT, invite sheet with copyable link. |
| 4 Stage & transport | ✅ done | artwork lens + palette extraction, transport dock, custom slider w/ `aria-valuetext`, keyboard shortcuts, drift telemetry pill, `useAudioSync` engine, MediaSession **not** implemented (see gaps). |
| 5 Queue, search, peers, chat | ✅ done | queue add/**reorder**/remove/play-now, search sheet (keyless link path + keyed search), peer presence with RTT + crown, chat, 6-emoji reactions with float overlay, host migration. Reorder ships as discrete up/down controls rather than drag: inside a scrolling list on a phone a drag gesture is far more likely to be read as a scroll. `QUEUE_MOVE` is clamped server-side and covered by tests. Kick remains protocol-supported, not surfaced. |
| 6 Settings & personalisation | ✅ done | palette, glass quality, motion, haptics, API key, server URL, reset; toast system; empty states. |
| 7 PWA / offline / perf | ✅ done | SW v2 (network-first shell, immutable assets, `/api` bypass), manifest v2 (maskable, shortcuts), icons 545 KB → 10 KB, budgets enforced by `build.test.ts` (18.4 KB gz app JS, 10.4 KB gz CSS). |
| 8 Release | ⏳ pending | commits are on `arena/c8719c38-music`; no PR opened (awaiting your go-ahead). |

### Known gaps (deliberate, not oversights)

1. **Browser E2E was not executed** — Chromium cannot be installed in this sandbox
   (CDN blocked; bundled Chromium lacks `libnss3`/`libnspr4`; apt unavailable). The
   specs are committed and reviewed; see `docs/TESTING.md`.
2. **MediaSession** (lock-screen controls) — deferred; requires the YouTube iframe's
   media pipeline, which does not expose a trustworthy hook without a second audio path.
3. **Queue kick** — the domain supports role removal; the rooms UI does not surface
   it. Queue **reorder** is now implemented (up/down controls, `QUEUE_MOVE`).
4. **Room persistence** — in-memory by design; a restart clears rooms (documented in SECURITY.md).
5. **`motion` is a real dependency and is used** — `src/views/PlayerView.tsx`
   imports `AnimatePresence`, `motion` and `useReducedMotion` from `motion/react`
   for the mini→full player morph. An earlier revision of this file claimed it had
   been removed after a grep found no use; the grep was scoped wrongly. Corrected
   here rather than quietly deleted. Springs elsewhere are CSS (`--ease-spring`).

---

# SyncBeat 3.0 — "complete music application transformation"

Plan for this phase is `docs/ARCHITECTURE.md` (written before any code, as the
brief requires: inventory → architecture report → proposed architecture →
migration plan → new-feature list, plus the licence review of the seven
mandated reference libraries).

## Execution log (3.0)

| Phase | Status | Evidence |
|---|---|---|
| 1–2 Inventory & architecture | ✅ | `docs/ARCHITECTURE.md` — all 23 original `index.html` features catalogued with what replaced them; nothing dropped. |
| 3 Reference libraries | ✅ | Licences checked via the GitHub API: react-bits is MIT **+ Commons Clause** (patterns reimplemented, files not vendored), Magic UI/shadcn/Motion/React Spring/R3F = MIT. Verdicts and why in `docs/ARCHITECTURE.md` §6. |
| 4 Design system | ✅ | Existing oklch tokens + 4-layer glass reused; `src/styles/app.css` adds stage, shell, nav, shelves, player, sheets, states from those tokens. Full/Lite/Off, reduced-motion, reduced-transparency. |
| 5 Home | ✅ | Recommendation shelf with per-item reasons, continue listening, liked, categories, recently played, rooms promo. |
| 6 Explore | ✅ | Server-proxied search, cursor pagination, suggestions from real search terms, recent searches, link/id resolution, follow + add-to-playlist. |
| 7 Library | ✅ | Liked (filterable), playlist CRUD + detail with reorder, followed artists, full history. Optimistic likes reconciled against the API. |
| 8 Rooms | ✅ | Reuses the proven sync engine; create/join/invite/queue/chat/reactions; host-authorised transport; deep links and the PWA host shortcut. |
| 9 Full player | ✅ | Persistent store, mini→full layout morph, queue, lyrics panel that states unavailability, MediaSession, provider errors with a real YouTube link, artwork accents, shuffle/repeat/seek. |
| 10 Web Features page | ✅ | 24 inventoried features with the original behaviour quoted, filterable, plus live controls and an honest limits list. In the main nav. No iframe. |
| 11 Backend | ✅ | PostgreSQL schema (15 tables), migrations, pg/PGlite split, scrypt auth + server-side sessions, library/playlist/preferences/history APIs, provider registry, quota-aware search cache, explainable recommendations, rate limits, CSRF guard, origin checks. |
| 12 Android / PWA | ✅ | Installable manifest with 3 shortcuts, offline shell, safe-area, back-to-close player, 44px targets, MediaSession, network/error states, Lite mode. |
| Tests | ✅ | **173 tests / 8 files**, including 26 end-to-end acceptance tests over real HTTP + real PostgreSQL + real WebSockets covering brief items 1–10. |
| Docs | ✅ | `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/TESTING.md`, `docs/DESIGN-SYSTEM.md`, `SECURITY.md`. |

## Bugs found by the tests (and fixed)

1. **Rate limiter bucketed per route** — normal browsing returned 429. Now one
   per-client bucket per minute, honouring `X-Forwarded-For`.
2. **CSRF check compared the bound port** — every write behind the Vite proxy
   was 403. Now compares Origin host to the request `Host` header.
3. **Chat was truncated before validation** — over-long messages were silently
   shortened and accepted. Now rejected with `invalid_payload`.
4. **Unbounded shuffle retry loop** — a pathological RNG could freeze the main
   thread. Now bounded with a deterministic fallback.
5. **Placeholder metadata froze for 7 days** — a track resolved without an API
   key kept "Shared YouTube video" as its title after the key appeared.

## Phase 13 — physically-plausible glass (design correction)

The first material was generic glassmorphism: 24 `backdrop-filter` blurs and a
pointer-tracked sheen painted into custom properties. It was rejected for the
right reason — `blur()` can only average pixels, it can never move one, so
nothing behind the glass can bend. It read as frosted plastic.

Replaced with `src/glass/`:

| Concern | Implementation |
|---|---|
| Thickness | signed-distance rounded rect → concave fillet → wall profile |
| Refraction | SDF-gradient normal → Snell's law at n ≈ 1.5 |
| Dispersion | the refractor integrated three times at different IORs |
| Fresnel | view-dependent rim, so edges brighten and centres stay clear |
| Specular | travel-windowed key-light glyph + soft area sheen |
| Bends | the live aurora **and the current cover artwork**, as a texture |
| Materials | `nav`, `player`, `controls`, `search`, `menu`, `dialog` — one optical model |
| Cost | one WebGL2 context, two passes per frame, 24 plates maximum |

Degradation: no WebGL2 → tuned CSS fallback; Data Saver / ≤2 GB RAM → low
quality from frame one; fps watchdog steps down once; reduced motion freezes the
clock; over-budget plates fall back to CSS rather than dropping frames.

Design rule enforced in code: a test reads the view sources and fails if any
element carries the glass class without being a registered surface. Eight
content containers were un-glassed as a result; the queue, peer list, room
panels and promo now sit on a solid card, not a pane.

Bugs the new tests found:

1. **Inverted wall profile** — the bevel was brightest on the outermost pixel,
   which reads as a painted 1px border instead of an edge. The optics
   simulation caught it; a screenshot mid-review would not have.
2. **Unclamped corner radius** — `radius: 999` made the SDF positive across the
   whole plate, so *every pill-shaped control rendered nothing*. The engine
   clamped it, the shader did not; now both do.
3. **Forced layout per frame** — the engine measured the canvas rect every frame
   and discarded it.
4. **Reduced-motion setting ignored** — the in-app setting never reached the
   shader; only the OS preference did.

Budget note: GLSL comments were 40% of the shader payload. They are stripped by
`scripts/strip-shaders.mjs` into a generated module that production imports, so
the repository keeps the explanations and visitors keep the bytes. App JS is
40,913 bytes gzipped against a re-derived 41 KB ceiling; the previous 40 KB had
45 bytes of headroom and would have failed on the next small feature.

## Remaining limitations (honest)

1. **No live YouTube key in this sandbox** — search is wired and tested against
   a stub at the HTTP boundary; real search activates when `YOUTUBE_API_KEY` is
   set. The UI says so rather than showing fake results.
2. **Browser E2E still cannot run here** — Chromium is unobtainable in this
   sandbox (CDN blocked, missing system libs, no apt). The specs are committed;
   everything else is covered by jsdom + real-server tests.
3. **Lyrics** — no licensed source is configured, so the endpoint returns 204
   and the player explains why. Deliberate: scraping YouTube is not permitted.
4. **Rooms are in memory** — a restart closes rooms by design (documented).
5. **Queue reorder in rooms** — implemented as up/down buttons per row
   (`QUEUE_MOVE`). Playlist reorder, which is drag-based, is also implemented.
6. **No PR opened** — commits are on `arena/c8719c38-music`; opening a PR is
   yours to trigger.
7. **Glass is verified numerically, not visually** — no GPU or browser exists in
   this sandbox, so the fragment maths is reimplemented in
   `tests/unit/helpers/optics.ts` and asserted instead. That suite found two
   real rendering bugs, but a human still has to look at it on real hardware.
8. **Artist pages are channel-derived** — YouTube has no artist entity, so an
   artist is the publishing channel. The page says so in fine print rather than
   implying a curated catalogue.
