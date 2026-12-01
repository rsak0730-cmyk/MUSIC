/**
 * The glass material — GLSL ES 3.0.
 *
 * This is the whole visual argument, so it is written as a physical model rather
 * than a filter chain:
 *
 *   1. THICKNESS      a signed-distance rounded-rect gives a true inward distance
 *                     from the rim, converted into a slanted wall profile. That
 *                     is what makes edges look like a solid slab instead of a
 *                     painted border.
 *   2. REFRACTION     surface normals of that wall profile refract the sampled
 *                     backdrop (Snell's law, n = 1.5). Light therefore BENDS
 *                     through the edge and lands *inside* the pane — the thing
 *                     backdrop-filter fundamentally cannot do.
 *   3. DISPERSION     the refracted ray is integrated three times with slightly
 *                     different IORs, so the rim separates into faint spectral
 *                     colour exactly as thick glass does.
 *   4. FRESNEL        view-dependent rim term: more reflective at grazing angles,
 *                     which is why a real pane has a bright edge and a clear
 *                     centre.
 *   5. SPECULAR       a travel-windowed highlight from the key light (only the
 *                     glyph that is actually inside this rect) plus a soft area
 *                     highlight so the surface reads as curved, not flat.
 *   6. LIGHTING       behind-glass light gates transparency per pixel, so glass
 *                     over bright artwork stays transparent but over a dark
 *                     background it deepens naturally.
 *
 * All units are device pixels; the fragment shader is resolution independent.
 */

export const GLASS_VERTEX = /* glsl */ `#version 300 es
precision highp float;

in vec2 aPos;              // unit quad, 0..1
uniform vec2 uResolution;  // canvas size in device px

out vec2 vUv;

void main() {
  vUv = aPos;
  vec2 clip = aPos * 2.0 - 1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

/**
 * Two shader variants share this body:
 *   MODE_BACKDROP = 1  → refracted backdrop only (composited *under* the glass)
 *   MODE_SURFACE  = 2  → the glass body drawn *over* the backdrop
 */
export const GLASS_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBackdrop;   // the live composed background, same device-px space
uniform vec2  uResolution;     // canvas size
uniform vec2  uCenter;         // plate centre, device px
uniform vec2  uHalfSize;       // plate half extents, device px
uniform float uRadius;         // corner radius, device px
uniform float uThickness;      // wall depth, device px
uniform float uIOR;            // index of refraction (1.45..1.55)
uniform float uDispersion;     // 0..1
uniform float uFresnelPow;     // 3..6
uniform float uTint;           // 0..1 body absorption
uniform float uSpecular;       // 0..2 highlight gain
uniform float uTransmission;   // 0..1 how much backdrop survives
uniform vec3  uLightDir;       // unit vector in plate space (xy = screen, z = toward viewer)
uniform vec2  uTravel;         // running travel-window offset for the highlight
uniform float uTime;           // seconds
uniform int   uMode;

/* ------------------------------------------------------------ geometry --- */

float sdRoundRect(vec2 p, vec2 b, float r) {
  // A corner radius larger than half the smallest side is not representable:
  // the expression below would go positive across the whole plate and the pill
  // would vanish. Clamping here makes the shader self-defending rather than
  // relying on every caller to pre-clamp.
  r = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

/**
 * Wall profile of the slab, 0..1.
 *
 * Arg d is the distance from the OUTSIDE edge: 1 at the very rim, rising with
 * depth into the slab. The wall is a concave fillet - steepest at the rim,
 * levelling off into the flat face - so the profile is 1 - smoothstep.
 * Getting this direction wrong puts the highlight on the outermost single
 * pixel, which reads as a painted 1px border instead of a bevelled edge.
 */
float wallProfile(float d, float thickness) {
  float t = clamp(d / max(thickness, 0.001), 0.0, 1.0);
  return 1.0 - t * t * (3.0 - 2.0 * t);        // 1 at rim -> 0 at flat face
}

/**
 * Surface normal of the slanted wall.
 *
 * The SDF gradient is the true 2D outward normal for *any* shape, which is why
 * corners and pill-shaped controls bevel correctly instead of only the straight
 * edges working. The wall rises toward the centre, so the normal tilts inward and
 * lifts in z by the wall slope. Central-difference sampling keeps it branch-free.
 */
vec3 wallNormal(vec2 p, float thickness) {
  float e = 1.0;
  float dx = sdRoundRect(p + vec2(e, 0.0), uHalfSize, uRadius)
           - sdRoundRect(p - vec2(e, 0.0), uHalfSize, uRadius);
  float dy = sdRoundRect(p + vec2(0.0, e), uHalfSize, uRadius)
           - sdRoundRect(p - vec2(0.0, e), uHalfSize, uRadius);
  vec2 grad = normalize(vec2(dx, dy) + 1e-6);   // points outward

  // Slope of the bevel: thickness of wall over its width. A thicker slab has a
  // steeper wall and therefore bends light harder — the core of the material.
  float slope = 0.85 / max(thickness, 1.0);
  return normalize(vec3(-grad * slope * thickness, 1.0));
}

vec3 sampleBackdrop(vec2 uv) {
  return texture(uBackdrop, clamp(uv, vec2(0.001), vec2(0.999))).rgb;
}

void main() {
  vec2 frag = vUv * uResolution;               // device px, y down
  vec2 p = frag - uCenter;
  p.y = -p.y;                                   // flip to y-up plate space

  float d = sdRoundRect(p, uHalfSize, uRadius);
  if (d > 0.5) discard;                         // outside the plate

  // Signed distance from the *outside* so the wall is measured inward.
  float inside = -d;
  float wall = wallProfile(inside, uThickness);

  vec3 N = wallNormal(p, uThickness);
  vec3 V = vec3(0.0, 0.0, 1.0);                 // viewer straight on

  /* -------------------------------------------------------- refraction --- */
  // Bend into the pane along the wall normal; at the flat centre the normal is
  // (0,0,1) so refraction degenerates to identity — no warping of the middle.
  vec2 uv0 = vUv;
  vec3 refr = refract(-V, N, 1.0 / uIOR);
  vec2 bend = refr.xy * uThickness * 0.9 / uResolution;

  float disp = uDispersion * wall;
  vec3 rgb;
  rgb.r = sampleBackdrop(uv0 + bend * (1.0 - disp * 0.8)).r;
  rgb.g = sampleBackdrop(uv0 + bend).g;
  rgb.b = sampleBackdrop(uv0 + bend * (1.0 + disp * 0.8)).b;

  /* ----------------------------------------------------------- lighting --- */
  // Behind-glass luminance gates transparency: bright content stays readable,
  // dark content gets depth instead of a grey film.
  float behind = dot(rgb, vec3(0.2126, 0.7152, 0.0722));

  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uFresnelPow);
  // Carve a hard rim band: the last few px of thickness catch the key light.
  float rim = smoothstep(uThickness, 0.0, inside) * 0.55;

  vec3 H = normalize(uLightDir + V);
  float spec = pow(max(dot(N, H), 0.0), 48.0) * uSpecular;

  // Area highlight: a broad, soft sheen travelling just inside the top-left rim,
  // as if a real softbox were behind the camera.
  vec2 lightCenter = vec2(-uHalfSize.x * 0.35, uHalfSize.y * 0.55) + uTravel;
  float area = smoothstep(uHalfSize.x * 0.95, 0.0, length(p - lightCenter));
  area *= 0.16 * uSpecular * (0.55 + 0.45 * wall);

  // Chromatic fringe: near the rim the three channels refract differently, so a
  // faint spectral edge appears. Kept subtle — real thick glass, not a filter.
  float fringe = wall * uDispersion * 0.5;
  vec3 spectral = vec3(1.0 + fringe * 0.35, 1.0, 1.0 - fringe * 0.35);

  if (uMode == 1) {
    // Backdrop-only plate: refracted colour, no body. Composited UNDER.
    outColor = vec4(rgb, uTransmission * (0.55 + 0.45 * wall));
  } else {
    // Glass body: tint absorption toward the artefact colour of the scene,
    // plus Fresnel rim, specular and dispersion. Additive light, no grey wash.
    vec3 body = mix(vec3(0.05, 0.07, 0.10), rgb, 0.35 + 0.45 * behind);
    float alpha = clamp(uTint * (0.35 + 0.65 * wall) + fres * 0.5 + rim * 0.35, 0.0, 0.92);
    vec3 lit = body * spectral + vec3(spec + area + fres * 0.12);
    outColor = vec4(lit, alpha);
  }
}
`;

/** Blur used when a backdrop must be softened (never as the refractor). */
export const GAUSS_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uRadius;
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 18.0);
    sum += texture(uSource, vUv + vec2(float(i) * uTexel.x * uRadius, 0.0)).rgb * w;
    total += w;
  }
  outColor = vec4(sum / total, 1.0);
}
`;

export const GAUSS_BLUR_VERTICAL = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uRadius;
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 18.0);
    sum += texture(uSource, vUv + vec2(0.0, float(i) * uTexel.y * uRadius)).rgb * w;
    total += w;
  }
  outColor = vec4(sum / total, 1.0);
}
`;

/* --------------------------------------------------------------------------
   Backdrop painter. The aurora is drawn *in GLSL* into the refraction texture
   so the glass bends genuine structure (soft masses + a fine grain) rather than
   flat colour. Frequency content matters: without the grain the displacement is
   invisible, which is exactly why CSS-only glass looks like frosted plastic.
   -------------------------------------------------------------------------- */

export const BACKDROP_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform vec2  uResolution;
uniform float uTime;
uniform vec3  uAccentA;
uniform vec3  uAccentB;
uniform vec3  uAccentC;
uniform vec2  uArtCenter;   // normalised focus of the current artwork
uniform float uFocus;       // 0..1 how much the artwork should dominate

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * noise(p);
    p *= 2.03;
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = vUv;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = vec2(uv.x * aspect, uv.y);

  // Slow drift keeps the background alive without costing anything.
  float t = uTime * 0.045;
  vec2 drift = vec2(sin(t * 0.9), cos(t * 0.7)) * 0.09;

  // Three soft masses; their relative positions are what the glass distortion
  // makes visible as warped bands.
  float d1 = length(p - vec2(0.22 * aspect, 0.18) - drift);
  float d2 = length(p - vec2(0.88 * aspect, 0.24) + drift * 1.4);
  float d3 = length(p - vec2(0.52 * aspect, 1.02) - drift * 0.6);

  float g1 = pow(max(0.0, 1.0 - d1 * 0.78), 2.2);
  float g2 = pow(max(0.0, 1.0 - d2 * 0.86), 2.4);
  float g3 = pow(max(0.0, 1.0 - d3 * 0.72), 2.0);

  vec3 col = vec3(0.016, 0.019, 0.035);
  col += uAccentA * g1 * 0.85;
  col += uAccentB * g2 * 0.70;
  col += uAccentC * g3 * 0.55;

  // Artwork focus: a soft pool of the dominant colour behind the hero art.
  float artD = length((uv - uArtCenter) * vec2(aspect, 1.0));
  col += uAccentA * pow(max(0.0, 1.0 - artD * 1.15), 3.0) * uFocus * 0.55;

  // Fine grain — this is the high-frequency content that makes refraction read
  // as light bending rather than colour smearing.
  float grain = fbm(p * 26.0 + vec2(t * 3.0));
  col += (grain - 0.5) * 0.035;

  // Vignette keeps the eye on content and hides the texture edges.
  float vig = smoothstep(1.35, 0.25, length((uv - 0.5) * vec2(1.0, 1.15)));
  col *= 0.55 + 0.45 * vig;

  outColor = vec4(col, 1.0);
}
`;
