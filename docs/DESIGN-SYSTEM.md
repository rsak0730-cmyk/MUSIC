# SyncBeat design system — "aurora glass"

## Reference evaluation (what was adopted and why)

| Repository | ★ | Stack / licence | Decision |
| --- | --- | --- | --- |
| [archisvaze/liquid-glass](https://github.com/archisvaze/liquid-glass) | 853 | HTML/CSS/JS, **MIT** | **Adopted.** SVG `feDisplacementMap` bevel + `backdrop-filter`. Zero dependencies. Parameters (scale, bevel, map ramp) extracted into `src/components/GlassDefs.tsx` and `glass.css`. |
| [rdev/liquid-glass-react](https://github.com/rdev/liquid-glass-react) | 6 848 | React 19, MIT | Rejected: React-only, one SVG filter per element. Its elasticity/aberration ideas informed the press-spring tokens. |
| [dashersw/liquid-glass-js](https://github.com/dashersw/liquid-glass-js) | 1 907 | ES6 + WebGL, MIT | Rejected: needs `html2canvas` page sampling per container. Nested-glass ordering informed our z-index rules. |
| [naughtyduk/liquidGL](https://github.com/naughtyduk/liquidGL) | 1 124 | WebGPU/WebGL, **NOASSERTION** | Rejected: unclear licence, 260 MB repo, per-frame capture. Its "fluid interaction" (viscosity/radius) inspired the artwork lens and reaction drift. |
| [ybouane/liquidglass](https://github.com/ybouane/liquidglass) | 683 | TypeScript, **no licence** | Rejected: no licence means no redistribution. Fresnel/specular layering informed our `::before/::after` layers. |
| Android/iOS/Flutter/RN kits (KYant0, callstack, CYLTabBarController, DnV1eX, sbaiahmed1, sdegenaar) | — | native | Wrong platform. |
| KVideo, YumaPlayer, LastWave | — | products | Confirmed the "glass over artwork" direction for music UIs. |

No GPL or unlicensed code is vendored. Only the MIT technique is reproduced.

## Tokens

All colours are `oklch` (perceptually uniform, so palettes shift hue without
contrast cliffs). Defined once in `src/styles/tokens.css`:

| Token | Value | Used for |
| --- | --- | --- |
| `--stage-0/1` | `#05060f` → `#0a0c1d` | the aurora stage base |
| `--aurora-1…4` | violet 292°, cyan 215°, magenta 330°, teal 190° | the four drifting fields |
| `--accent` | `oklch(.78 .16 205)` | primary actions, live dots, focus rings |
| `--accent-ink` | `oklch(.2 .04 250)` | text on accent (contrast ≈ 9:1) |
| `--text-1/2/3` | .97 / .86 / .72 lightness | body hierarchy; `--text-3` stays ≥ 4.5:1 on glass |
| `--glass-*` | tint, sheen, edge, blur, sat, bright, refract | the material |
| `--r-xs…pill` | 8 → 999 px | radii |
| `--ease-spring` | `cubic-bezier(.34,1.56,.64,1)` | press/release |
| `--t-fast/med/slow` | 140 / 260 / 520 ms | motion |

### Palettes

- **aurora** (default) — violet/cyan stage, silver-tint glass.
- **studio** — warm amber field with a deep coffee stage.
- **adaptive** — accent and aurora hues derived from artwork (sampled on a 24×24
  canvas, luminance-lifted so dark covers never produce an illegible accent).

## Material layers

```
┌──────────────────────────────┐
│ 4  edge rim  (inset + conic) │  always
│ 3  tint + specular sheen     │  always (pointer-tracked)
│ 2  refraction bevel (SVG)    │  Chromium only
│ 1  frost (backdrop-filter)   │  always
└──────────────────────────────┘
```

Tiers: `hero` (28 px blur, 32 px radius), `panel` (20 px), `dock` (24 px, pill),
`chip` (12 px). Glass quality is user-selectable: Full / Lite (10 px, no
refraction) / Off (opaque). `prefers-reduced-transparency` maps to Lite.

**Budget:** at most 12 glass surfaces visible; the stage itself never uses
`backdrop-filter`; `contain: paint` on every `.glass`.

## Motion

| Interaction | Spec |
| --- | --- |
| Press | scale 0.965, `--ease-spring` 140 ms; release overshoots via spring curve |
| Specular | one delegated `pointermove` → `--mx/--my` on the hovered surface, rAF-throttled |
| Artwork lens | pointer-locked magnifier, parallax ±12 px, blurred refraction ring |
| Slider | native range for semantics, custom fill/thumb, `aria-valuetext` |
| Sheets | spring rise 320 ms, backdrop fade 220 ms, focus trap + Escape |
| Reactions | 3.6 s float with randomised drift/spin, capped at 20 nodes |
| Reduced motion | all of the above collapse to instant via `--t-*: 1ms` and `animation: none` |

## Accessibility contract

- Visible `:focus-visible` ring (2 px accent, 3 px offset) on every control.
- Dialogs use `role="dialog"`, `aria-modal`, focus trap, focus return, scroll lock.
- Sliders expose `aria-valuetext` ("1:23 of 3:04"); icons carry labels or are hidden.
- Body text ≥ 4.5:1; muted text is only used for secondary metadata at ≥ 4.5:1
  against the glass tint.
- Motion, transparency and glass quality all respect OS preferences **and**
  in-app overrides.
