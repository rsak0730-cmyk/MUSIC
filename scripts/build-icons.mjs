/**
 * Generates the PWA icons from one SVG source.
 *
 * The repository previously shipped two 545 KB PNGs (the same file at both
 * sizes), so the 192 px icon alone cost ~1 MB to download. This script renders
 * a single vector mark into correctly sized PNGs: 192, 512, and a maskable 512
 * with the artwork inside the safe zone (80 % of the canvas).
 *
 * Run: npm run icons
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'icons');

/** The mark: aurora gradient rounded square + equaliser bars. */
const svg = (padding = 0) => {
  const size = 512;
  const inset = Math.round((size * padding) / 2);
  const inner = size - inset * 2;
  const radius = Math.round(inner * 0.22);
  const scale = inner / size;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7c3aed"/>
      <stop offset=".55" stop-color="#4f46e5"/>
      <stop offset="1" stop-color="#06b6d4"/>
    </linearGradient>
    <radialGradient id="glow" cx=".3" cy=".18" r=".8">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".5"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="6"/>
    </filter>
  </defs>
  <g transform="translate(${inset} ${inset}) scale(${scale.toFixed(4)})">
    <rect width="${size}" height="${size}" rx="${Math.round(size * 0.22)}" fill="url(#bg)"/>
    <rect width="${size}" height="${size}" rx="${Math.round(size * 0.22)}" fill="url(#glow)"/>
    <rect x="8" y="8" width="${size - 16}" height="${size - 16}" rx="${Math.round(size * 0.2)}"
          fill="none" stroke="#ffffff" stroke-opacity=".28" stroke-width="3"/>
    <g filter="url(#soft)" opacity=".5">
      <rect x="150" y="250" width="34" height="70" rx="17" fill="#0f172a"/>
      <rect x="212" y="170" width="34" height="220" rx="17" fill="#0f172a"/>
      <rect x="274" y="210" width="34" height="150" rx="17" fill="#0f172a"/>
      <rect x="336" y="140" width="34" height="280" rx="17" fill="#0f172a"/>
    </g>
    <g fill="#ffffff" fill-opacity=".96">
      <rect x="150" y="252" width="34" height="66" rx="17"/>
      <rect x="212" y="172" width="34" height="216" rx="17"/>
      <rect x="274" y="212" width="34" height="146" rx="17"/>
      <rect x="336" y="142" width="34" height="276" rx="17"/>
    </g>
  </g>
</svg>`;
};

await mkdir(outDir, { recursive: true });

const targets = [
  { file: 'icon-192.png', size: 192, padding: 0 },
  { file: 'icon-512.png', size: 512, padding: 0 },
  { file: 'icon-maskable-512.png', size: 512, padding: 0.16 },
];

for (const { file, size, padding } of targets) {
  const png = await sharp(Buffer.from(svg(padding)))
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();
  await writeFile(join(outDir, file), png);
  console.log(`${file.padEnd(24)} ${String(Math.round(png.length / 1024)).padStart(5)} KB  ${size}×${size}`);
}

// Also keep the legacy root icons in sync so old installs update in place.
for (const { file, size, padding } of targets.slice(0, 2)) {
  const png = await sharp(Buffer.from(svg(padding))).resize(size, size).png({ compressionLevel: 9, palette: true }).toBuffer();
  await writeFile(join(root, file), png);
}
console.log('root icon-192.png / icon-512.png refreshed');
