#!/usr/bin/env node
/**
 * Generates the Android launcher icon and splash artwork.
 *
 * Deliberately dependency-free: it writes PNG bytes by hand (zlib is in Node's
 * standard library) rather than pulling in a canvas or ImageMagick, because the
 * build has to run on a bare CI runner and on a laptop with nothing installed.
 *
 * The mark is the app's own: a violet-to-cyan refractive ring on the near-black
 * stage colour, with the SyncBeat beat line across the middle. It is drawn with
 * anti-aliased signed distances, so it stays crisp at 48px and at 1024px.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const RES = join(root, 'android/app/src/main/res');

/* ------------------------------------------------------------- PNG writer */

function crc32(bytes) {
  let c;
  const table = crc32.table ?? (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Encodes RGBA pixels (Uint8Array, width*height*4) as a PNG buffer. */
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // One filter byte (0 = none) per scanline.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ colour */

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

const STAGE = [7, 8, 15];
const VIOLET = [124, 108, 246];
const CYAN = [89, 211, 232];
const PINK = [232, 92, 176];

/** Anti-aliased coverage for a distance field, in pixels. */
const coverage = (d, feather = 1) => clamp01(0.5 - d / feather);

/**
 * The mark, rendered into a size×size RGBA buffer.
 *
 * @param size     output resolution
 * @param inset    fraction of the canvas kept clear around the mark
 * @param rounded  corner radius as a fraction of size (launcher masks handle
 *                 this themselves, so the adaptive icon passes 0)
 * @param opaque   fill the background (icon) or leave it transparent (foreground)
 */
function drawMark(size, { inset = 0.16, rounded = 0.22, opaque = true } = {}) {
  const px = new Uint8Array(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * (0.5 - inset);
  const ring = Math.max(1.2, size * 0.055);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);

      // Background: the stage colour with a soft violet bloom, edge-rounded so
      // the legacy icon reads as an app tile on launchers that do not mask.
      let rgb = STAGE;
      const bloom = Math.pow(clamp01(1 - dist / (size * 0.85)), 2.2);
      rgb = mix(rgb, VIOLET.map((v) => v * 0.5), bloom * 0.85);

      let alpha = opaque ? 1 : 0;

      if (opaque && rounded > 0) {
        // Rounded-square tile.
        const half = size / 2 - size * 0.02;
        const r = size * rounded;
        const qx = Math.abs(dx) - (half - r);
        const qy = Math.abs(dy) - (half - r);
        const sd = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
        alpha = coverage(sd);
      }

      // The refractive ring: a gradient stroke, brightest top-left (key light).
      const ringDist = Math.abs(dist - radius) - ring / 2;
      const ringCov = coverage(ringDist, Math.max(1, size * 0.006));
      if (ringCov > 0) {
        // angular position drives the violet -> cyan -> pink sweep
        const angle = (Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2);
        const along = (angle + dist / (size * 2.4)) % 1;
        const stroke =
          along < 0.5
            ? mix(VIOLET, CYAN, along / 0.5)
            : mix(CYAN, PINK, (along - 0.5) / 0.5);
        // specular hotspot where the key light hits the ring
        const lightAngle = Math.atan2(cy - y, cx - x);
        const spec = Math.pow(clamp01(Math.cos(lightAngle - 2.35)), 8) * 0.85;
        const lit = mix(stroke, [255, 255, 255], spec);
        rgb = mix(rgb, lit, ringCov);
        alpha = Math.max(alpha, ringCov);
      }

      // The beat line: three bars, the app's equaliser glyph.
      const barW = size * 0.055;
      const gap = size * 0.085;
      const heights = [0.16, 0.30, 0.21];
      for (let b = 0; b < 3; b++) {
        const bx = cx + (b - 1) * gap;
        const bh = size * heights[b];
        const bd = Math.max(Math.abs(x + 0.5 - bx) - barW / 2, Math.abs(y + 0.5 - cy) - bh / 2);
        const cov = coverage(bd, Math.max(1, size * 0.008));
        if (cov > 0) {
          const grad = mix(CYAN, [255, 255, 255], 0.35);
          rgb = mix(rgb, grad, cov);
          alpha = Math.max(alpha, cov);
        }
      }

      px[i] = Math.round(rgb[0]);
      px[i + 1] = Math.round(rgb[1]);
      px[i + 2] = Math.round(rgb[2]);
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  return px;
}

/** Vertical gradient used for the Android 12 splash background. */
function drawSplash(width, height) {
  const px = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const t = y / height;
    const rgb = mix(STAGE, VIOLET.map((v) => v * 0.28), Math.pow(1 - t, 1.6) * 0.9);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const d = Math.hypot((x - width * 0.5) / width, (y - height * 0.34) / height);
      const bloom = Math.pow(clamp01(1 - d * 2.1), 2.4) * 0.45;
      const c = mix(rgb, CYAN.map((v) => v * 0.55), bloom);
      px[i] = Math.round(c[0]);
      px[i + 1] = Math.round(c[1]);
      px[i + 2] = Math.round(c[2]);
      px[i + 3] = 255;
    }
  }
  return px;
}

/* ------------------------------------------------------------------- write */

function write(path, width, height, rgba) {
  mkdirSync(dirname(path), { recursive: true });
  const png = encodePng(width, height, rgba);
  writeFileSync(path, png);
  return png.length;
}

const DENSITIES = {
  mdpi: 1,
  hdpi: 1.5,
  xhdpi: 2,
  xxhdpi: 3,
  xxxhdpi: 4,
};

let total = 0;

// Legacy square icons (pre-Android 8 launchers).
for (const [name, scale] of Object.entries(DENSITIES)) {
  const size = Math.round(48 * scale);
  total += write(join(RES, `mipmap-${name}/ic_launcher.png`), size, size, drawMark(size));
  total += write(join(RES, `mipmap-${name}/ic_launcher_round.png`), size, size, drawMark(size, { rounded: 0.5 }));
}

// Adaptive icon layers (Android 8+). 108dp canvas, 72dp safe zone.
for (const [name, scale] of Object.entries(DENSITIES)) {
  const size = Math.round(108 * scale);
  total += write(join(RES, `mipmap-${name}/ic_launcher_foreground.png`), size, size, drawMark(size, { inset: 0.28, rounded: 0, opaque: false }));
  total += write(join(RES, `mipmap-${name}/ic_launcher_background.png`), size, size, drawMark(size, { inset: 1.2, rounded: 0, opaque: true }));
}

// Splash: portrait and landscape at a few densities.
const SPLASH = { 'drawable-port-mdpi': [320, 480], 'drawable-port-hdpi': [480, 800], 'drawable-port-xhdpi': [720, 1280], 'drawable-port-xxhdpi': [960, 1600], 'drawable-port-xxxhdpi': [1280, 1920], 'drawable-land-mdpi': [480, 320], 'drawable-land-hdpi': [800, 480], 'drawable-land-xhdpi': [1280, 720], 'drawable-land-xxhdpi': [1600, 960], 'drawable-land-xxxhdpi': [1920, 1280] };
// Density-qualified splash art. A default (unqualified) copy is written below:
// without it, lint's MissingDefaultResource check fails the release build, and
// more importantly the drawable would crash on any configuration that does not
// match one of these qualifiers.
for (const [dir, [w, h]] of Object.entries(SPLASH)) {
  total += write(join(RES, dir, 'splash_bg.png'), w, h, drawSplash(w, h));
}
total += write(join(RES, 'drawable/splash_bg.png'), 1080, 1920, drawSplash(1080, 1920));

// The pre-Android-12 layer-list needs one density-independent bitmap. Named
// uniquely: a drawable/splash.png would collide with drawable/splash.xml and
// fail resource merging with "Duplicate resources".
total += write(join(RES, 'drawable/splash_image.png'), 1280, 1920, drawSplash(1280, 1920));

console.log(`android-assets: wrote launcher icons and splash art (${(total / 1024).toFixed(1)} kB)`);
