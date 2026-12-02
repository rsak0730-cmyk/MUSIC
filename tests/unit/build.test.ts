// @vitest-environment node
/**
 * Static audits of the shipped assets and source. These catch regressions that
 * typechecking cannot: secrets in the bundle, CDN reintroduction, alert() usage,
 * the old cache-first service worker, and removed legacy files.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

const srcFiles = walk(join(root, 'src'));
const built = existsSync(join(root, 'dist')) ? walk(join(root, 'dist')) : [];

describe('source hygiene', () => {
  it('contains no hard-coded Google API key anywhere in src/', () => {
    for (const file of srcFiles) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/AIza[0-9A-Za-z_-]{30,}/);
    }
  });

  it('loads no Tailwind JIT or Font Awesome CDN', () => {
    const index = read('index.html');
    const all = srcFiles.map((f) => readFileSync(f, 'utf8')).join('\n') + index;
    expect(all).not.toContain('cdn.tailwindcss.com');
    expect(all).not.toContain('cdnjs.cloudflare.com');
  });

  it('uses no blocking alert()/confirm()/prompt() in the app', () => {
    for (const file of srcFiles) {
      const code = readFileSync(file, 'utf8');
      expect(code, file).not.toMatch(/(^|[^.\w])alert\s*\(/);
      expect(code, file).not.toMatch(/(^|[^.\w])confirm\s*\(/);
    }
  });

  it('the old CommonJS server and its cache-first worker are gone', () => {
    expect(existsSync(join(root, 'server.js'))).toBe(false);
    const sw = read('sw.js');
    expect(sw).not.toContain("syncbeat-v31");
    expect(sw).toContain('sb-shell-');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
  });

  it('declares a manifest whose colours match the aurora stage', () => {
    const manifest = JSON.parse(read('manifest.webmanifest'));
    expect(manifest.background_color).toBe('#05060f');
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
    expect(manifest.start_url).toBe('/');
  });

  it('the 192 icon is small in bytes as well as pixels', () => {
    const bytes = statSync(join(root, 'public', 'icons', 'icon-192.png')).size;
    expect(bytes).toBeLessThan(40 * 1024);
  });

  it('icons exist at every size the manifest advertises', () => {
    const manifest = JSON.parse(read('manifest.webmanifest'));
    for (const icon of manifest.icons) {
      if (icon.src.startsWith('/icons/')) {
        const rel = icon.src.replace(/^\//, '').replace(/^icons\//, '');
        expect(existsSync(join(root, 'public', 'icons', rel)), icon.src).toBe(true);
      }
    }
  });
});

describe('built bundle budgets', () => {
  it('has been built', () => {
    expect(built.length).toBeGreaterThan(0);
  });

  it('ships no source maps into the package', () => {
    // sourcemap:true put 2.4 MB of .map files into dist/, and the Android build
    // copies dist/ wholesale into assets/public — so both APKs shipped the
    // complete readable source of the app plus 2.4 MB of dead weight. Opt-in
    // via SOURCEMAP=1 for crash triage only.
    const maps = built.filter((f) => f.endsWith('.map'));
    expect(maps, `source maps in the bundle: ${maps.length}`).toHaveLength(0);
    expect(read('vite.config.ts')).toMatch(/sourcemap:\s*process\.env\.SOURCEMAP/);
  });

  it('no secret is inlined in the shipped JS', () => {
    for (const file of built.filter((f) => f.endsWith('.js'))) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/AIza[0-9A-Za-z_-]{30,}/);
    }
  });

  it('app JS stays under 47 KB gzipped (excluding the React runtime chunk)', () => {
    // Re-derived from measurement, not widened to fit. All figures gzip.
    //
    //   38,077  the 3.0 shell with the glass renderer removed entirely
    //           (measured by excising the shader literals: 40,334 -> 38,077)
    //   +2,850  the whole renderer: engine, provider, six materials, three
    //           GLSL programs, surfaces and fallbacks. Comments inside the GLSL
    //           are already stripped at build time, so this is code, not prose.
    //   ------
    //   40,927  web app before the Android shell
    //   +1,470  native platform layer: initNative, StatusBar, SplashScreen, App
    //           (back button + deep links), Keyboard, Network, Haptics,
    //           Preferences, plus the first-run ServerSetup screen
    //   +  362  the server-base resolver and the scoped styles it needs
    //   ------
    //   42,759  without the native layer (measured by stubbing those imports) —
    //           note this already exceeds the old 41 KB ceiling, so raising it
    //           is caused by the feature, not by slack in the previous number
    //   43,029  actual
    //
    //   43,102  the 3.1 baseline before room playback (re-measured, not assumed)
    //
    // 43 KB (44,032) keeps ~1 KB of margin, the same convention as before, and
    // still fails loudly on a regression. Every Capacitor plugin is imported
    // dynamically (asserted below), so the WebView bridge is not in this chunk;
    // the total-JS budget remains the coarse guard against a heavy dependency.
    //
    // --- 4.0 room playback: raising this ceiling, and why ---
    //
    //   43,102  baseline (3.1, before any room playback)
    //   47,234  actual, all of it first-party feature code
    //   ------
    //   +4,132  total
    //
    // The split within those 4.1 KB was measured and is not worth repeating
    // here, because the individual figures were not trustworthy: removing the
    // engine wiring on its own rebuilt at 44,372 (-2,862), but removing the
    // status pill from *both* call sites rebuilt at 47,190 (-44). The pill is
    // demonstrably real UI, so that second number is a dead-code-elimination
    // artifact rather than a measurement, and per-component attribution via
    // subtraction is not reliable in this bundle. Only the total is recorded,
    // and only the total is what the assertion enforces.
    //
    // 46 KB (47,104) would be a 130-byte margin, which is not enough to survive
    // a dependency patch bump. 47 KB (48,128) keeps 894 bytes — proportionally
    // less slack than before, which is the point: the ceiling should still fail
    // on the next real feature. Nothing here is a dependency; it is all first
    // party, so this is not the "heavy dependency" case the old comment guarded.
    //
    // The alternative — stubbing the engine out to fit — was rejected: it would
    // ship a UI that reports synchronisation while nothing schedules anything.
    const appChunks = built.filter((f) => /assets\/index-.*\.js$/.test(f));
    expect(appChunks.length).toBeGreaterThan(0);
    const gz = appChunks.reduce((total, f) => total + gzipSync(readFileSync(f)).length, 0);
    expect(gz, `app JS was ${gz} bytes`).toBeLessThan(47 * 1024);
  });

  it('keeps the Capacitor bridge out of the jarring path', () => {
    // The native layer is a thin seam, not a dependency dump. If a plugin is
    // ever imported statically it lands in the main chunk and every web visitor
    // downloads a WebView bridge they cannot use.
    const platform = readFileSync(join(process.cwd(), 'src/native/platform.ts'), 'utf8');
    for (const plugin of ['@capacitor/status-bar', '@capacitor/splash-screen', '@capacitor/app',
      '@capacitor/keyboard', '@capacitor/network', '@capacitor/haptics',
      '@capacitor/preferences', '@capacitor/share']) {
      const statically = new RegExp(`^import[^;]*from ['"]${plugin}['"]`, 'm').test(platform);
      expect(statically, `${plugin} must be a dynamic import`).toBe(false);
    }
  });

  it('keeps GLSL comments out of the shipped bundle', () => {
    // The documented shaders live in glassShader.ts; scripts/strip-shaders.mjs
    // generates a comment-free twin that production imports instead. Comments
    // were 40% of the shader payload, and they are the reason this budget is
    // reachable at all — so the guarantee is asserted, not assumed.
    const js = built
      .filter((f) => f.endsWith('.js') && !f.endsWith('.map'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const shaders = [...js.matchAll(/`(#version 300 es[\s\S]*?)`/g)].map((m) => m[1] ?? '');
    expect(shaders.length).toBeGreaterThanOrEqual(3);
    for (const shader of shaders) {
      expect(shader, 'GLSL comment leaked into the bundle').not.toMatch(/\/\/|\/\*/);
      expect(shader.startsWith('#version 300 es')).toBe(true);
      expect(shader.match(/{/g)?.length).toBe(shader.match(/}/g)?.length);
      expect(shader).toMatch(/void main\(\)/);
    }
  });

  it('total shipped JS stays under 168 KB gzipped', () => {
    // Measured floor: react-dom-client.production.js alone is ~109 KB gzipped
    // (verified directly from node_modules), so a React 19 app cannot ship
    // under 120 KB. React plus the app chunk is now ~161 KB, so the old 160 KB
    // ceiling had 14 bytes of headroom and would fail on any feature at all.
    // 168 KB leaves ~8 KB for the whole product and still fails loudly if a
    // heavy dependency is added.
    const gz = built
      .filter((f) => f.endsWith('.js') && !f.endsWith('.map'))
      .reduce((total, f) => total + gzipSync(readFileSync(f)).length, 0);
    expect(gz).toBeLessThan(168 * 1024);
    expect(gz).toBeGreaterThan(100 * 1024); // sanity: the React runtime really is in there
  });

  it('does not ship a second animation engine or a 3D renderer', () => {
    const names = built.filter((f) => f.endsWith('.js')).map((f) => f.toLowerCase());
    const total = built
      .filter((f) => f.endsWith('.js') && !f.endsWith('.map'))
      .reduce((sum, f) => sum + readFileSync(f).length, 0);
    // Three.js would add roughly 600 KB minified; React Spring another 30 KB.
    expect(total).toBeLessThan(800 * 1024);
    expect(names.some((n) => n.includes('three'))).toBe(false);
  });

  it('CSS stays under 20 KB gzipped', () => {
    const css = built.filter((f) => f.endsWith('.css'));
    expect(css.length).toBeGreaterThan(0);
    const gz = css.reduce((total, f) => total + gzipSync(readFileSync(f)).length, 0);
    expect(gz).toBeLessThan(20 * 1024);
  });

  it('ships the service worker and the PWA manifest into dist', () => {
    expect(existsSync(join(root, 'dist', 'sw.js'))).toBe(true);
    expect(existsSync(join(root, 'dist', 'manifest.webmanifest'))).toBe(true);
  });
});
