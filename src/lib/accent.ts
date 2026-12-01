/**
 * Artwork palette extraction.
 *
 * Loads a thumbnail, downsamples it into a tiny canvas and derives three
 * oklch() glow colours that keep the UI's chroma discipline (no muddy greys,
 * no neon): the stage blooms and the accent ring pick these up.
 *
 * Cost control: one decode per artwork, 32x32 canvas, no per-frame work, and
 * results are cached in memory by URL. youtube-nocookie images are CORS-friendly;
 * if a canvas read fails we return null and the default aurora palette stays.
 */

export interface Accent {
  a: string;
  b: string;
  c: string;
  /**
   * Linear-light RGB for the shader. The GLSL backdrop multiplies these
   * directly, so it needs numbers — CSS strings cannot be uploaded to a
   * uniform, and parsing oklch() back in the browser would be wasteful.
   */
  rgb: { a: [number, number, number]; b: [number, number, number]; c: [number, number, number] };
}

const cache = new Map<string, Accent | null>();

const toOklch = (r: number, g: number, b: number, lightness = 0.7): string => {
  // sRGB -> linear -> approximate hue/chroma. Good enough for glow tinting and
  // far cheaper than a full colour-science pipeline.
  const lin = (v: number): number => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);

  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const chroma = Math.sqrt(A * A + Bb * Bb);
  const hue = (Math.atan2(Bb, A) * 180) / Math.PI;
  // Clamp chroma/lightness so the result always reads as a premium glow even
  // from a nearly-black or nearly-white cover.
  const c = Math.min(0.2, Math.max(0.06, chroma));
  const light = Math.min(0.86, Math.max(lightness, L * 0.9 + 0.15));
  return `oklch(${light.toFixed(3)} ${c.toFixed(3)} ${((hue + 360) % 360).toFixed(1)})`;
};

/**
 * sRGB bytes -> linear-light floats, normalised so a full-strength accent lands
 * around 1.0. The shader multiplies these by per-bloom gain; feeding raw sRGB
 * would make the backdrop muddy.
 */
function toLinear(rgb: readonly [number, number, number]): [number, number, number] {
  const lin = (v: number): number => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return [lin(rgb[0]), lin(rgb[1]), lin(rgb[2])];
}

export async function extractAccent(url: string | null | undefined): Promise<Accent | null> {
  if (!url) return null;
  if (cache.has(url)) return cache.get(url) ?? null;
  if (typeof document === 'undefined') return null;

  const result = await new Promise<Accent | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const timer = setTimeout(() => resolve(null), 4000);
    img.onload = () => {
      clearTimeout(timer);
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        let r1 = 0;
        let g1 = 0;
        let b1 = 0;
        let r2 = 0;
        let g2 = 0;
        let b2 = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]!;
          const g = data[i + 1]!;
          const b = data[i + 2]!;
          const alpha = data[i + 3]!;
          if (alpha < 200) continue;
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          if (lum < 18) continue; // ignore letterboxing
          r1 += r;
          g1 += g;
          b1 += b;
          if (lum > 90) {
            r2 += r;
            g2 += g;
            b2 += b;
          }
          n++;
        }
        if (n === 0) return resolve(null);
        const a1 = [r1 / n, g1 / n, b1 / n] as const;
        const b1v = [r2 / Math.max(1, n) || r1 / n, g2 / Math.max(1, n) || g1 / n, b2 / Math.max(1, n) || b1 / n] as const;
        const c1 = [(r1 + r2) / (n + 1), (g1 + g2) / (n + 1), (b1 + b2) / (n + 1)] as const;
        const accent: Accent = {
          a: toOklch(a1[0], a1[1], a1[2], 0.62),
          b: toOklch(b1v[0], b1v[1], b1v[2], 0.78),
          c: toOklch(c1[0], c1[1], c1[2], 0.5),
          rgb: { a: toLinear(a1), b: toLinear(b1v), c: toLinear(c1) },
        };
        resolve(accent);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });

  cache.set(url, result);
  return result;
}

/** Synchronous peek used during render (avoids a flash for cached art). */
export function cachedAccent(url: string | null | undefined): Accent | null {
  return url ? (cache.get(url) ?? null) : null;
}

export function clearAccentCache(): void {
  cache.clear();
}
