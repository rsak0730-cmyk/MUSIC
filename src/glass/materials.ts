/**
 * The material library.
 *
 * Six physical glass recipes sharing one optical model, so every surface obeys
 * the same laws and differs only in what real glass would differ in: thickness,
 * index of refraction, how much light the body absorbs, and how hard the edge
 * catches the key light.
 *
 * This is the "consistent optical properties" requirement — components vary
 * within one system instead of each inventing its own blur radius.
 *
 * Guidance used when choosing values:
 *  - nav       thin, very clear, low absorption   → reads as a floating shelf
 *  - player    thickest body, strong edge lensing → the hero object
 *  - controls  medium, high specular              → buttons feel clickable
 *  - search    wide, low thickness                → a lens, not a slab
 *  - menu      deeper tint, moderate dispersion   → separates from content
 *  - dialog    heaviest tint + strongest Fresnel  → clearly modal
 */

import type { GlassMaterialSpec } from './GlassEngine';

export type GlassMaterialName = 'nav' | 'player' | 'controls' | 'search' | 'menu' | 'dialog';

export const GLASS_MATERIALS: Record<GlassMaterialName, GlassMaterialSpec> = {
  nav: {
    thickness: 10,
    ior: 1.46,
    dispersion: 0.16,
    fresnel: 3.4,
    tint: 0.16,
    specular: 0.85,
    transmission: 0.95,
    radius: 28,
    blur: 0,
  },
  player: {
    thickness: 26,
    ior: 1.52,
    dispersion: 0.42,
    fresnel: 4.6,
    tint: 0.26,
    specular: 1.35,
    transmission: 0.88,
    radius: 34,
    blur: 0,
  },
  controls: {
    thickness: 14,
    ior: 1.49,
    dispersion: 0.2,
    fresnel: 3.9,
    tint: 0.2,
    specular: 1.1,
    transmission: 0.92,
    radius: 999,
    blur: 0,
  },
  search: {
    thickness: 12,
    ior: 1.44,
    dispersion: 0.12,
    fresnel: 3.2,
    tint: 0.14,
    specular: 0.75,
    transmission: 0.97,
    radius: 999,
    blur: 0,
  },
  menu: {
    thickness: 18,
    ior: 1.5,
    dispersion: 0.26,
    fresnel: 4.2,
    tint: 0.32,
    specular: 0.95,
    transmission: 0.8,
    radius: 22,
    blur: 0,
  },
  dialog: {
    thickness: 30,
    ior: 1.53,
    dispersion: 0.5,
    fresnel: 5.2,
    tint: 0.46,
    specular: 1.2,
    transmission: 0.66,
    radius: 30,
    blur: 0,
  },
};

/** CSS custom properties so the DOM shell can echo the same numbers. */
export const MATERIAL_CSS_VARS = {} as Record<GlassMaterialName, Record<string, string>>;
for (const name of Object.keys(GLASS_MATERIALS) as GlassMaterialName[]) {
  const spec = GLASS_MATERIALS[name];
  MATERIAL_CSS_VARS[name] = {
    '--glass-thickness': `${spec.thickness}px`,
    '--glass-radius': `${spec.radius}px`,
    '--glass-dispersion': `${spec.dispersion}`,
  };
}
