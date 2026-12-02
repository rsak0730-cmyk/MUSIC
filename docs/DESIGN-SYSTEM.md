# SyncBeat design system — mint porcelain

> This document was rewritten after the redesign. The previous version described
> an "aurora glass" dark theme with three palettes, `oklch` tokens, `backdrop-filter`
> frost and an SVG displacement bevel. None of that ships any more: there is one
> palette, the material is opaque porcelain, and the only real glass is the
> WebGL2 dock. The reference-library evaluation below is kept because those
> decisions still stand.

## What the redesign changed, and why

The brief was explicit on two points that pull in opposite directions:

1. **The app is porcelain, not glass.** Glass panels were only ever meant for the
   bottom navigation. Everything else had been given a frosted rectangle, which
   is why the old build looked like a stack of translucent cards.
2. **`backdrop-filter: blur()` is not glass.** It was used as the material in
   ~22 places. On a phone it is expensive, it degrades to a flat tint when the
   backdrop is uniform, and it cannot refract. It is now used **nowhere** — the
   test suite asserts a count of zero.

So the material system is split in two, and the split is enforced rather than
described:

| Surface | Material | Implementation |
| --- | --- | --- |
| The board (page background) | flat mint | `--board-1`, one `linear-gradient` |
| App plates, cards, sheets, controls | **porcelain** | layered gradients + a four-part cast shadow |
| Recessed controls (rails, troughs, wells, code entry) | **sunken porcelain** | inner shadow + rim pair |
| Bottom navigation | **liquid glass** | WebGL2 shader, refracting a live backdrop |

## Tokens

Defined in `src/styles/porcelain.css`, not `tokens.css` — the material owns its
own scale. Values were derived by measuring the reference, not chosen by eye.

| Token | Value | Note |
| --- | --- | --- |
| `--board-0/1/2` | `#c3d2cd` / `#cbd9d5` / `#d7e3de` | the board; `-1` is the canvas |
| `--porcelain-0` | `#d3e0d9` | **+8%** luminance over the board |
| `--porcelain-1` | `#cddbd4` | |
| `--porcelain-2` | `#c6d5ce` | |
| `--porcelain-3` | `#b8c9c2` | **sunken floor only** |
| `--ink-1/2/3/4` | `#26332f` / `#3d4c46` / `#4a5a54` / `#7b8c85` | charcoal-green, never black |
| `--light` / `--light-soft` | white 92% / 62% | one light, above-left |
| `--shade` / `--shade-soft` | mint-ink 26% / 14% | |

**Why +8% and not more.** The first attempt put `porcelain-0` 22% above the
board. On a phone that reads as white paper, not mint ceramic, and the cast
shadow had to be darkened to compensate until it looked like a smudge. Re-derived
from the reference: a plate sits ~8% above its board, and the cast needs ~52%
alpha to produce a shadow the eye reads as an object rather than dirt.

**The sunken floor never carries text.** `ink-3` on `porcelain-3` measures
4.22:1 — below AA. That surface exists for rails, troughs and wells, and the test
suite asserts both the ratio and the rule (`porcelain.test.ts`).

## The two depths

Both are four-part shadows. A single `box-shadow` cannot produce this: you need
a tight contact shadow, a wide diffusion, a lit top edge and a shaded bottom edge,
each with its own geometry.

```
--porcelain-raised
  12px 14px 24px -6px  mint-ink / 52%   ← cast, wide
   4px  5px  9px -1px  mint-ink / 44%   ← cast, tight (contact)
   1px  2px  3px       mint-ink / 22%   ← contact darkening
   inset 0 1px 0 white/90%              ← lit lip
   inset 0 -1px 0 mint-ink/16%          ← shaded foot

--porcelain-sunken
  44% core inner shadow down-right
  + white inner lip bottom
  + a rim pair (top shaded, bottom lit)
```

Press is `translateY(1px)` plus the sunken shadow — the object goes **into** the
board. It does not change size. Scale-down on press reads as a bubble being
squeezed; on this material the plate is solid, so it gets driven down.

## Type of controls

| Element | Depth | Notes |
| --- | --- | --- |
| Play disc | raised, 68 px, deeper gradient | the largest control in the app |
| Prev / next | raised, 46 px | smaller objects catch less light, so a narrower gradient |
| Shuttle / secondary | flat ink, no plate | 34 px glyphs on the board |
| Search bar | raised, pill | the one big input |
| Fields, chat, room code | **sunken** | you type *into* a groove, not onto a plate |
| Segmented / tabs / chips | trough + raised active pill | active reads pressed, not brighter |
| Switch | sunken track, raised knob | on-state is a deeper mint, not an accent block |
| Sheets | raised, heaviest cast | must have a boundary against a light board |

## Where the line is

**Content is never panelled.** Track rows, headings, artwork, editorial copy and
the queue list sit directly on the board. The rule is: a plate means "this is a
control or a container you can act on", not "this is a grouping of text".

## The dock

The one genuinely glass surface. See `docs/ARCHITECTURE.md` §5 for the renderer.

- Full → WebGL2 refraction at device-pixel resolution.
- Lite → same shader, reduced DPR, no dispersion.
- Off / no WebGL2 → **opaque porcelain plate**, with a real cast shadow. It does
  not blur the page behind it and it does not pretend to refract. It is honest
  about being solid.

An earlier fallback used `backdrop-filter: blur(10px)` and called the result
glass. That is the exact technique the brief rejects, and it is gone.

## Motion

| Interaction | Spec |
| --- | --- |
| Press | `translateY(1px)` + shadow swap, `--t-fast` |
| Sheet rise | spring 320 ms, backdrop fade 220 ms, focus trap + Escape |
| Mini → full player | `motion/react` (`AnimatePresence`, `useReducedMotion`) |
| Reactions | 3.6 s float, randomised drift, capped at 20 nodes |
| Reduced motion | collapses to instant via `--t-*: 1ms` and `animation: none` |

`motion/react` is a real dependency (`PlayerView.tsx`). An earlier revision of
PLAN.md claimed it had been removed; that was wrong and is corrected there.

## Accessibility contract

- Body text ≥ 4.5:1 on every surface that can hold it — asserted per token pair,
  not once.
- **Placeholder text counts as text.** This was a real defect: the room-code and
  chat placeholders were `ink-3` on the sunken floor (4.22:1). They are `ink-2`
  (5.25:1), and a test pins it.
- Visible `:focus-visible` ring on every control; the ring sits outside the plate
  so the sunken shadow does not clip it.
- Dialogs: `role="dialog"`, `aria-modal`, focus trap, focus return, scroll lock.
- Reorder buttons are real buttons with labels — "Move X up" — not drag-only, so
  they work with a screen reader and a switch.
- Motion, transparency and glass quality respect OS preferences **and** in-app
  overrides.

## Reference evaluation (kept from the previous revision)

| Repository | ★ | Stack / licence | Decision |
| --- | --- | --- | --- |
| [archisvaze/liquid-glass](https://github.com/archisvaze/liquid-glass) | 853 | HTML/CSS/JS, **MIT** | Technique studied (bevel + refraction). Its `backdrop-filter` approach was **not** adopted; the renderer is WebGL2. |
| [rdev/liquid-glass-react](https://github.com/rdev/liquid-glass-react) | 6 848 | React 19, MIT | Rejected: React-only, one SVG filter per element. Informed the press-spring tokens. |
| [dashersw/liquid-glass-js](https://github.com/dashersw/liquid-glass-js) | 1 907 | ES6 + WebGL, MIT | Rejected: needs `html2canvas` page sampling per container. Nested-glass ordering informed the z-index rules. |
| [naughtyduk/liquidGL](https://github.com/naughtyduk/liquidGL) | 1 124 | WebGPU/WebGL, **NOASSERTION** | Rejected: unclear licence, per-frame capture. "Fluid interaction" inspired the artwork lens. |
| [ybouane/liquidglass](https://github.com/ybouane/liquidglass) | 683 | TypeScript, **no licence** | Rejected: no licence means no redistribution. |
| Native Android/iOS/Flutter kits | — | native | Wrong platform. |

No GPL or unlicensed code is vendored.
