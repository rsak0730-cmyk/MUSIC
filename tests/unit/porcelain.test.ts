// @vitest-environment node
/**
 * Mint porcelain — the contract, asserted rather than documented.
 *
 * These tests exist because three defects in this area were previously
 * described in prose as working:
 *
 *   1. "Off" did not disable the renderer. useGlass mapped both 'lite' and
 *      'off' to 'low', so the shader kept running while the UI said otherwise.
 *   2. The non-WebGL fallback was invisible. `html:not([data-glass-renderer])`
 *      was treated as "no renderer", but the attribute is only written after
 *      the engine starts — and a previous 'webgl' value survived teardown.
 *   3. The palette type still advertised three themes that no longer had CSS.
 *
 * Each is checked against the source, so a regression fails here instead of on
 * someone's phone.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');

describe('glass quality mapping', () => {
  const hook = read('src/hooks/useGlass.ts');

  it('sends Full to the high-quality path', () => {
    // The renderer's top level must be reachable; 'high' was defined and never
    // selected, so Full silently rendered at balanced.
    expect(hook).toMatch(/glass === 'lite' \? 'low' : 'high'/);
    expect(hook).not.toMatch(/glass === 'off' \? 'low'/);
  });

  it('documents that Off stops the renderer rather than cheapening it', () => {
    expect(hook).toMatch(/off[^\n]*renderer stopped/i);
  });
});

describe('glass renderer fallback', () => {
  const provider = read('src/glass/GlassProvider.tsx');

  it('marks the document as css when the engine does not start', () => {
    // Without this the CSS material stands down for a renderer that is not
    // there, which is how the dock became invisible without WebGL2.
    const earlyReturn = provider.slice(0, provider.indexOf('new GlassEngine'));
    expect(earlyReturn).toContain("dataset.glassRenderer = 'css'");
  });

  it('clears the webgl marker on teardown', () => {
    const cleanup = provider.slice(provider.indexOf('return () => {'));
    expect(cleanup).toContain("dataset.glassRenderer = 'css'");
  });

  it('is told when glass is off', () => {
    const app = read('src/App.tsx');
    expect(app).toMatch(/mode=\{[^}]*'off' \? 'css' : 'webgl'/);
  });
});

describe('single palette', () => {
  it('types palette as exactly one value on the client and the server', () => {
    for (const file of ['src/lib/settings.ts', 'src/lib/api.ts', 'server/repo.ts']) {
      const source = read(file);
      expect(source, file).toMatch(/palette: 'mint'/);
      expect(source, `${file} still offers a retired palette`)
        .not.toMatch(/palette: '[^']*'\s*\|\s*'(aurora|studio|adaptive)'/);
    }
  });

  it('discards a retired palette persisted by an older build', () => {
    // loadSettings must not trust storage: a returning user with 'aurora' would
    // otherwise paint a theme that has no CSS behind it.
    const settings = read('src/lib/settings.ts');
    expect(settings).toMatch(/out\.palette = 'mint'/);
  });

  it('refuses to persist a retired palette sent by an old client', () => {
    const routes = read('server/routes.ts');
    expect(routes).toMatch(/input\.palette === 'mint'/);
  });
});

describe('porcelain contrast', () => {
  const css = read('src/styles/porcelain.css');
  const tokens = read('src/styles/tokens.css');

  const lum = (hex: string): number => {
    const h = hex.replace('#', '');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const f = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
  };
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const token = (source: string, name: string): string => {
    const m = source.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    expect(m, `--${name} not found as a hex value`).toBeTruthy();
    return m![1]!;
  };

  it('keeps body ink at AA on every surface that can hold text', () => {
    // porcelain-3 is a sunken floor (rails, wells) and never carries text, so it
    // is excluded here and asserted separately below.
    for (const ink of ['ink-1', 'ink-2', 'ink-3']) {
      for (const surface of ['porcelain-0', 'porcelain-1', 'porcelain-2']) {
        const r = ratio(token(css, ink), token(css, surface));
        expect(r, `${ink} on ${surface} was ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('never lets the sunken floor carry body text', () => {
    // A surface that fails AA is allowed to exist only where text cannot go.
    const r = ratio(token(css, 'ink-3'), token(css, 'porcelain-3'));
    expect(r).toBeLessThan(4.5);
    // ...and the file must say so, so the next editor knows the rule.
    expect(css).toMatch(/porcelain-3[^\n]*sunken \*floor\*/i);
  });

  it('keeps secondary ink at AA on the board', () => {
    // Hints sit directly on the board, not on a plate — this is the pairing that
    // measured 3.88:1 before the palette was corrected.
    const r = ratio(token(css, 'ink-3'), token(css, 'board-1'));
    expect(r, `ink-3 on board-1 was ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  });

  it('declares light colour-scheme so native controls match', () => {
    expect(tokens).toMatch(/color-scheme:\s*light/);
  });
});

describe('no fake glass', () => {
  const css = [
    'src/styles/porcelain.css',
    'src/styles/glass.css',
    'src/styles/app.css',
  ].map((f) => read(f)).join('\n');

  it('does not use backdrop-filter as a glass simulation', () => {
    // The rejected look. A backdrop-filter is only legitimate for a scrim or a
    // focus dim, never as the material itself — those are declared in base.css
    // and app.css for scrims only, and this test pins the count.
    const uses = [...css.matchAll(/backdrop-filter:\s*blur\(/g)];
    expect(uses.length, 'blur() reappeared as a material').toBeLessThanOrEqual(3);
  });
});
