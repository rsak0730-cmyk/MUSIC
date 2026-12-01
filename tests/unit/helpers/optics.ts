/**
 * A JS port of the GLASS_FRAGMENT maths.
 *
 * The shader cannot run in the test environment (no GPU, no WebGL2 in jsdom),
 * so the *physics* is reimplemented here from the same equations and asserted
 * numerically. This catches the class of bug that a parse check cannot: a shader
 * that compiles cleanly and renders a flat grey rectangle.
 *
 * Kept in sync with src/glass/glassShader.ts — the tests assert the shader
 * source and this port agree on the same model.
 */

export interface OpticsMaterial {
  thickness: number;
  ior: number;
  dispersion: number;
  fresnel: number;
  radius: number;
}

export interface OpticsSample {
  d: number;
  /** Bevel intensity: 1 at the rim, 0 on the flat face. */
  wall: number;
  normZ: number;
  /** Displacement of the sampled backdrop, in pixels. */
  bendPx: [number, number];
  disp: number;
  rOff: [number, number];
  gOff: [number, number];
  bOff: [number, number];
  fresnel: number;
}

export function sdRoundRect(px: number, py: number, bx: number, by: number, radius: number): number {
  // Mirrors the shader: a radius over half the short side is clamped, otherwise
  // pills evaluate as positive everywhere and disappear.
  const r = Math.min(radius, Math.min(bx, by));
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** 1 at the rim, falling to 0 on the flat face — a concave fillet. */
export const wallProfile = (d: number, thickness: number): number =>
  1 - smoothstep(0, 1, Math.min(1, Math.max(0, d / Math.max(thickness, 0.001))));

export function normal(
  px: number,
  py: number,
  bx: number,
  by: number,
  r: number,
  thickness: number,
): [number, number, number] {
  const e = 1;
  const dx = sdRoundRect(px + e, py, bx, by, r) - sdRoundRect(px - e, py, bx, by, r);
  const dy = sdRoundRect(px, py + e, bx, by, r) - sdRoundRect(px, py - e, bx, by, r);
  const len = Math.hypot(dx, dy) || 1;
  const slope = 0.85 / Math.max(thickness, 1);
  const nx = (-(dx / len)) * slope * thickness;
  const ny = (-(dy / len)) * slope * thickness;
  const nlen = Math.hypot(nx, ny, 1);
  return [nx / nlen, ny / nlen, 1 / nlen];
}

/** GLSL refract() with the viewer looking straight down -Z. */
export function refract(N: readonly number[], eta: number): [number, number, number] {
  const I = [0, 0, -1];
  const dot = I[0]! * N[0]! + I[1]! * N[1]! + I[2]! * N[2]!;
  const k = 1 - eta * eta * (1 - dot * dot);
  if (k < 0) return [0, 0, 0];
  const f = eta * dot + Math.sqrt(k);
  return [eta * I[0]! - f * N[0]!, eta * I[1]! - f * N[1]!, eta * I[2]! - f * N[2]!];
}

/**
 * Evaluates the material at normalised plate coordinates (0..1). Returns null
 * outside the plate, matching the shader's `discard`.
 */
export function samplePlate(
  width: number,
  height: number,
  mat: OpticsMaterial,
  u: number,
  v: number,
): OpticsSample | null {
  const px = u * width;
  const py = (1 - v) * height;
  const bx = width / 2;
  const by = height / 2;
  const p: [number, number] = [px - width / 2, -(py - height / 2)];

  const d = sdRoundRect(p[0], p[1], bx, by, mat.radius);
  if (d > 0.5) return null;

  const inside = -d;
  const wall = wallProfile(inside, mat.thickness);
  const N = normal(p[0], p[1], bx, by, mat.radius, mat.thickness);
  const r = refract(N, 1 / mat.ior);

  const bendX = (r[0] * mat.thickness * 0.9) / width;
  const bendY = (-r[1] * mat.thickness * 0.9) / height;
  const disp = mat.dispersion * wall;
  const off = (k: number): [number, number] => [u + bendX * k, v + bendY * k];

  return {
    d,
    wall,
    normZ: N[2],
    bendPx: [bendX * width, bendY * height],
    disp,
    rOff: off(1 - disp * 0.8),
    gOff: off(1),
    bOff: off(1 + disp * 0.8),
    fresnel: (1 - N[2]) ** mat.fresnel,
  };
}
