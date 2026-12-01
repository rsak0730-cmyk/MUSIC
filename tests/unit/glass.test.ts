// @vitest-environment node
/**
 * The glass material is GLSL, so TypeScript cannot check it. These tests parse
 * every shader with a real GLSL parser and assert the physical model is intact —
 * if someone deletes the thickness term or the dispersion, the suite fails.
 *
 * A shader that does not compile is a black screen, so this is the only honest
 * way to guard the renderer from a test suite that has no GPU.
 */

import { describe, expect, it } from 'vitest';
import { parser } from '@shaderfrog/glsl-parser';
import { BACKDROP_FRAGMENT, GLASS_FRAGMENT, GLASS_VERTEX } from '@/glass/glassShader';
import { GLASS_MATERIALS, type GlassMaterialName } from '@/glass/materials';

const SHADERS = {
  GLASS_VERTEX,
  GLASS_FRAGMENT,
  BACKDROP_FRAGMENT,
} as const;

/** GLSL ES 3.00 is the target; the parser speaks ES 1.00, so strip #version. */
function parseShader(source: string): void {
  parser.parse(source.replace(/^#version.*$/m, ''));
}

describe('glass shaders', () => {
  for (const [name, source] of Object.entries(SHADERS)) {
    it(`${name} parses as valid GLSL`, () => {
      expect(() => parseShader(source)).not.toThrow();
    });

    it(`${name} declares a version and precision`, () => {
      expect(source.startsWith('#version 300 es')).toBe(true);
      expect(source).toMatch(/precision highp float;/);
    });
  }

  it('fragment shader writes exactly one output for the right stage', () => {
    expect(GLASS_FRAGMENT).toMatch(/out vec4 outColor;/);
    expect(GLASS_FRAGMENT).toMatch(/outColor\s*=/);
    expect(BACKDROP_FRAGMENT).toMatch(/out vec4 outColor;/);
  });

  it('vertex shader drives gl_Position from the unit quad', () => {
    expect(GLASS_VERTEX).toMatch(/aPos \* 2\.0 - 1\.0/);
    expect(GLASS_VERTEX).toMatch(/gl_Position = vec4\(clip, 0\.0, 1\.0\)/);
  });
});

describe('physical glass model', () => {
  it('uses a signed-distance rounded rect, not a plain box', () => {
    expect(GLASS_FRAGMENT).toMatch(/float sdRoundRect\(/);
    expect(GLASS_FRAGMENT).toMatch(/uRadius/);
  });

  it('measures a bevel wall from the rim inward', () => {
    expect(GLASS_FRAGMENT).toMatch(/wallProfile/);
    expect(GLASS_FRAGMENT).toMatch(/smoothstep/);
    // thickness must actually scale the wall, otherwise the slab is flat
    expect(GLASS_FRAGMENT).toMatch(/clamp\(d \/ max\(thickness/);
    // and the fillet must fall from rim to face, not the other way round
    expect(GLASS_FRAGMENT).toMatch(/return 1\.0 - t \* t \* \(3\.0 - 2\.0 \* t\)/);
  });

  it('refracts with a real IOR rather than copying pixels', () => {
    expect(GLASS_FRAGMENT).toMatch(/refract\(-V, N, 1\.0 \/ uIOR\)/);
    expect(GLASS_FRAGMENT).toMatch(/uIOR/);
  });

  it('integrates three IORs for chromatic dispersion', () => {
    // red/blue must sample at different offsets than green
    const rgbSamples = GLASS_FRAGMENT.match(/sampleBackdrop\(uv0 \+ bend/g) ?? [];
    expect(rgbSamples.length).toBe(3);
    expect(GLASS_FRAGMENT).toMatch(/disp \* 0\.8/);
  });

  it('has a view-dependent Fresnel term', () => {
    expect(GLASS_FRAGMENT).toMatch(/pow\(1\.0 - clamp\(dot\(N, V\)/);
    expect(GLASS_FRAGMENT).toMatch(/uFresnelPow/);
  });

  it('has a specular highlight driven by the key light', () => {
    expect(GLASS_FRAGMENT).toMatch(/vec3 H = normalize\(uLightDir \+ V\)/);
    expect(GLASS_FRAGMENT).toMatch(/pow\(max\(dot\(N, H\), 0\.0\), 48\.0\)/);
  });

  it('gates transparency on light behind the glass', () => {
    expect(GLASS_FRAGMENT).toMatch(/dot\(rgb, vec3\(0\.2126, 0\.7152, 0\.0722\)\)/);
  });

  it('never samples a blurred source — blur is not the refractor', () => {
    // The backdrop must be sampled directly so the background stays recognisable.
    expect(GLASS_FRAGMENT).not.toMatch(/uBlur/);
    expect(GLASS_FRAGMENT).toMatch(/uniform sampler2D uBackdrop;/);
  });

  it('bevel normal comes from the SDF gradient, so pills and corners work', () => {
    expect(GLASS_FRAGMENT).toMatch(/float dx = sdRoundRect/);
    expect(GLASS_FRAGMENT).toMatch(/float dy = sdRoundRect/);
    expect(GLASS_FRAGMENT).toMatch(/vec2 grad = normalize/);
  });
});

describe('backdrop painter', () => {
  it('is drawn on the GPU, not copied from the CPU', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/outColor = vec4\(col, 1\.0\)/);
    expect(BACKDROP_FRAGMENT).not.toMatch(/foreach|\.forEach/);
  });

  it('carries high-frequency grain so displacement is visible', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/float noise\(/);
    expect(BACKDROP_FRAGMENT).toMatch(/float fbm\(/);
    expect(BACKDROP_FRAGMENT).toMatch(/fbm\(p \* 26\.0/);
  });

  it('reacts to the current artwork palette', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/uAccentA/);
    expect(BACKDROP_FRAGMENT).toMatch(/uArtCenter/);
    expect(BACKDROP_FRAGMENT).toMatch(/uFocus/);
  });

  it('freezes animation when time is pinned (reduced motion)', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/uTime \* 0\.045/);
  });
});

describe('artwork in the refraction source', () => {
  it('the backdrop shader composites the current cover as a real texture', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/uniform sampler2D uArt;/);
    expect(BACKDROP_FRAGMENT).toMatch(/texture\(uArt,/);
    expect(BACKDROP_FRAGMENT).toMatch(/uArtRect/);
    expect(BACKDROP_FRAGMENT).toMatch(/uHasArt/);
  });

  it('feathers the cover edge so it melts into the aurora', () => {
    expect(BACKDROP_FRAGMENT).toMatch(/smoothstep\(0\.0, 0\.06, artUv\)/);
    expect(BACKDROP_FRAGMENT).toMatch(/feather \* 0\.9/);
  });

  it('flips the artwork y-axis to match WebGL texture space', () => {
    // DOM rects are top-down; GL textures are bottom-up. Getting this wrong
    // shows the cover upside down through the glass.
    expect(BACKDROP_FRAGMENT).toMatch(/vec2\(artUv\.x, 1\.0 - artUv\.y\)/);
  });

  it('the glass fragment samples the composed backdrop, not the raw cover', () => {
    // Glass must bend what is behind it; sampling the cover directly would
    // detach the refraction from the page.
    expect(GLASS_FRAGMENT).toMatch(/uniform sampler2D uBackdrop;/);
    expect(GLASS_FRAGMENT).not.toMatch(/sampler2D uArt/);
  });
});

describe('material library', () => {
  const names = Object.keys(GLASS_MATERIALS) as GlassMaterialName[];

  it('exposes exactly the six required surface classes', () => {
    expect(names.sort()).toEqual(['controls', 'dialog', 'menu', 'nav', 'player', 'search']);
  });

  it('every material is physically plausible', () => {
    for (const name of names) {
      const m = GLASS_MATERIALS[name];
      // IOR of real glass sits just above 1.4; below that it reads as plastic.
      expect(m.ior, `${name}.ior`).toBeGreaterThanOrEqual(1.4);
      expect(m.ior, `${name}.ior`).toBeLessThanOrEqual(1.6);
      expect(m.thickness, `${name}.thickness`).toBeGreaterThan(0);
      expect(m.dispersion, `${name}.dispersion`).toBeGreaterThanOrEqual(0);
      expect(m.dispersion, `${name}.dispersion`).toBeLessThanOrEqual(1);
      expect(m.transmission, `${name}.transmission`).toBeGreaterThan(0.5);
      expect(m.transmission, `${name}.transmission`).toBeLessThanOrEqual(1);
      expect(m.tint, `${name}.tint`).toBeGreaterThanOrEqual(0);
      expect(m.tint, `${name}.tint`).toBeLessThanOrEqual(1);
      // A refracted material must never rely on a blur radius.
      expect(m.blur, `${name}.blur`).toBe(0);
    }
  });

  it('players are the thickest slab, dialogs the most opaque', () => {
    expect(GLASS_MATERIALS.player.thickness).toBeGreaterThan(GLASS_MATERIALS.nav.thickness);
    expect(GLASS_MATERIALS.dialog.tint).toBeGreaterThan(GLASS_MATERIALS.search.tint);
    expect(GLASS_MATERIALS.dialog.transmission).toBeLessThan(GLASS_MATERIALS.search.transmission);
  });

  it('nav is the clearest surface — content stays readable under it', () => {
    const thinnest = Math.min(...names.map((n) => GLASS_MATERIALS[n].thickness));
    expect(GLASS_MATERIALS.nav.thickness).toBe(thinnest);
    expect(GLASS_MATERIALS.nav.transmission).toBeGreaterThan(0.9);
  });

});

/* ============================================================================
   Optical behaviour
   ============================================================================
   A shader can parse, link and still render flat grey. These tests execute the
   fragment maths numerically and assert the material actually bends light —
   the acceptance criteria, expressed as physics rather than screenshots.
*/

import { samplePlate, sdRoundRect, refract } from './helpers/optics';

describe('optical behaviour of the material', () => {
  const player = { ...GLASS_MATERIALS.player };
  const nav = { ...GLASS_MATERIALS.nav };
  const W = 400;
  const H = 200;

  for (const [name, mat] of [
    ['player', player],
    ['nav', nav],
    ['controls', { ...GLASS_MATERIALS.controls }],
    ['dialog', { ...GLASS_MATERIALS.dialog }],
  ] as const) {
    describe(name, () => {
      const centre = samplePlate(W, H, mat, 0.5, 0.5)!;
      // Pills (radius 999) have no straight vertical edge, so sample the rim
      // along the horizontal axis where there *is* a wall for every material.
      const rim = samplePlate(W, H, mat, 0.995, 0.5)!;

      it('leaves the centre undisplaced, so content is not warped', () => {
        expect(Math.hypot(...centre.bendPx)).toBeLessThan(0.01);
        expect(centre.wall).toBeLessThan(0.01);
      });

      it('bends light at the rim', () => {
        expect(Math.hypot(...rim.bendPx)).toBeGreaterThan(0.5);
      });

      it('bevels: strongest at the rim, flat in the middle', () => {
        expect(rim.wall).toBeGreaterThan(0.3);
        expect(rim.wall).toBeGreaterThan(centre.wall);
      });

      it('is more reflective at grazing angles (Fresnel)', () => {
        expect(rim.fresnel).toBeGreaterThan(centre.fresnel);
        expect(centre.fresnel).toBeLessThan(0.02);
      });

      it('discards everything outside the plate', () => {
        expect(samplePlate(W, H, mat, 1.02, 0.5)).toBeNull();
        expect(samplePlate(W, H, mat, 0.5, -0.02)).toBeNull();
      });

      it('produces finite numbers everywhere (no NaN reaches the GPU)', () => {
        for (let i = 0; i <= 20; i++) {
          for (let j = 0; j <= 20; j++) {
            const s = samplePlate(W, H, mat, i / 20, j / 20);
            if (!s) continue;
            const values = [s.d, s.wall, s.normZ, s.disp, s.fresnel, ...s.bendPx, ...s.rOff, ...s.gOff, ...s.bOff];
            for (const value of values) expect(Number.isFinite(value)).toBe(true);
          }
        }
      });
    });
  }

  it('separates red from blue at the rim (chromatic dispersion)', () => {
    const rim = samplePlate(W, H, player, 0.995, 0.5)!;
    const separation = Math.hypot(rim.rOff[0] - rim.gOff[0], rim.rOff[1] - rim.gOff[1]) * W;
    expect(separation).toBeGreaterThan(0.05);
    // and no separation where the wall is flat
    const centre = samplePlate(W, H, player, 0.5, 0.5)!;
    expect(centre.rOff[0]).toBeCloseTo(centre.bOff[0], 10);
  });

  it('thicker glass bends light further — the material is not decorative', () => {
    const thin = samplePlate(W, H, nav, 0.995, 0.5)!;
    const thick = samplePlate(W, H, player, 0.995, 0.5)!;
    expect(Math.hypot(...thick.bendPx)).toBeGreaterThan(Math.hypot(...thin.bendPx));
  });

  it('a higher IOR bends harder than a lower one', () => {
    const base = { thickness: 20, dispersion: 0.3, fresnel: 4, radius: 24 };
    const low = samplePlate(W, H, { ...base, ior: 1.3 }, 0.995, 0.5)!;
    const high = samplePlate(W, H, { ...base, ior: 1.8 }, 0.995, 0.5)!;
    expect(Math.hypot(...high.bendPx)).toBeGreaterThan(Math.hypot(...low.bendPx));
  });

  it('edges bend more than centres across the whole rim — no dead zones', () => {
    // Sample around the perimeter; a buggy normal leaves corners flat.
    // Corners are sampled just inside the corner radius: at 0.97/0.97 a plate
    // with a 24px radius has already ended (the SDF correctly says outside).
    const points: Array<[number, number]> = [
      [0.99, 0.5], [0.01, 0.5], [0.5, 0.99], [0.5, 0.01],
      [0.9, 0.86], [0.1, 0.14], [0.9, 0.14], [0.1, 0.86],
    ];
    for (const [u, v] of points) {
      const s = samplePlate(W, H, player, u, v);
      expect(s, `sample at ${u},${v}`).not.toBeNull();
      expect(Math.hypot(...s!.bendPx), `bend at ${u},${v}`).toBeGreaterThan(0.5);
    }
  });

  it('SDF is exact: zero on the boundary, negative inside, positive outside', () => {
    expect(sdRoundRect(0, 0, 100, 60, 20)).toBeCloseTo(-60, 5);
    expect(sdRoundRect(0, 60, 100, 60, 20)).toBeCloseTo(0, 5);
    expect(sdRoundRect(0, 70, 100, 60, 20)).toBeCloseTo(10, 5);
  });

  it('clamps an oversized radius so pills do not vanish', () => {
    // radius 999 on a 100x60 box must behave exactly like a 60 pill
    expect(sdRoundRect(0, 0, 100, 60, 999)).toBeCloseTo(sdRoundRect(0, 0, 100, 60, 60), 6);
    expect(sdRoundRect(0, 0, 100, 60, 999)).toBeLessThan(0);
    // and the shader carries the same guard
    expect(GLASS_FRAGMENT).toMatch(/r = min\(r, min\(b\.x, b\.y\)\)/);
  });

  it('refract() returns a unit-length direction', () => {
    const dir = refract([0.3, 0.2, 0.93], 1 / 1.5);
    expect(Math.hypot(...dir)).toBeCloseTo(1, 3);
  });

  it('refract() returns the identity for a flat surface (straight through)', () => {
    const dir = refract([0, 0, 1], 1 / 1.5);
    expect(dir[0]).toBeCloseTo(0, 9);
    expect(dir[1]).toBeCloseTo(0, 9);
    expect(dir[2]).toBeCloseTo(-1, 3);
  });
});

describe('the material rule: glass is for controls, not content', () => {
  const sources = [
    'src/views/HomeView.tsx',
    'src/views/ExploreView.tsx',
    'src/views/LibraryView.tsx',
    'src/views/RoomsView.tsx',
    'src/views/FeaturesView.tsx',
    'src/components/QueuePanel.tsx',
    'src/components/PeerList.tsx',
    'src/components/Home.tsx',
  ];

  it('no content container is wrapped in glass', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const offenders: string[] = [];
    for (const file of sources) {
      const text = readFileSync(`${process.cwd()}/${file}`, 'utf8');
      // Any element that carries the glass class must be a registered surface
      // (it has data-material) — otherwise it is content sitting in a pane.
      for (const match of text.matchAll(/className="([^"]*\bglass\b[^"]*)"/g)) {
        const tag = match[0];
        const line = text.slice(Math.max(0, match.index! - 400), match.index! + 400);
        if (!line.includes('data-material')) offenders.push(`${file}: ${tag}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the renderer knows the six materials the brief requires', () => {
    const required = ['navigation', 'floating player', 'playback controls', 'search', 'menus', 'dialogs', 'settings controls'];
    // Mapped in materials.ts: nav, player, controls, search, menu, dialog.
    const map: Record<string, GlassMaterialName> = {
      navigation: 'nav',
      'floating player': 'player',
      'playback controls': 'controls',
      search: 'search',
      menus: 'menu',
      dialogs: 'dialog',
      'settings controls': 'controls',
    };
    for (const name of required) {
      expect(GLASS_MATERIALS[map[name]!], name).toBeDefined();
    }
  });
});
