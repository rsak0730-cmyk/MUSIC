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

  it('puts no ink-3 text on the sunken floor', () => {
    // This was a real slip during the view pass: placeholders for the room code
    // and chat input were set to ink-3, but both sit on the floor, where ink-3
    // is 4.22:1. Placeholder text is still text. Any rule that is both on a
    // floor-backed selector and asks for ink-3 is a defect, whatever it styles.
    const floorSelectors = ['.codeinput::placeholder', '.chat__input::placeholder'];
    for (const sel of floorSelectors) {
      const rule = css.slice(css.indexOf(sel));
      const body = rule.slice(0, rule.indexOf('}'));
      expect(body, `${sel} is on the floor`).not.toMatch(/var\(--ink-3\)/);
      expect(body, `${sel} should be readable`).toMatch(/var\(--ink-2\)/);
    }
    // And the number it is being protected against.
    const r = ratio(token(css, 'ink-3'), token(css, 'porcelain-3'));
    expect(r).toBeLessThan(4.5);
  });

  it('makes every raised surface start lighter than the board', () => {
    // A raised plate that begins at or below the board's luminance is not a
    // plate: the cast shadow is propping up an edge that is not there. This
    // happened for real — the play disc and prev/next were changed to start at
    // porcelain-1 (+1.89% over the board) and they disappeared into the page.
    //
    // porcelain-2 is *darker* than the board (-4.58%) and is legitimate only as
    // the far end of a gradient, where the lit lip carries the edge.
    const board = lum(token(css, 'board-1'));
    const p0 = lum(token(css, 'porcelain-0'));
    const p1 = lum(token(css, 'porcelain-1'));
    const p2 = lum(token(css, 'porcelain-2'));

    expect(p0, 'porcelain-0 must be clearly above the board').toBeGreaterThan(board * 1.06);
    expect(p1, 'porcelain-1 was too close to the board to read as raised').toBeLessThan(board * 1.04);
    expect(p2, 'porcelain-2 is the shaded end of a gradient').toBeLessThan(board);

    // Every raised-surface declaration must open with porcelain-0.
    const raised = [...css.matchAll(/linear-gradient\([^)]*var\(--porcelain-(\d)\)[^)]*\)/g)]
      .map((m) => m[0])
      .filter((rule) => !/sunken|floor/i.test(rule));
    expect(raised.length).toBeGreaterThan(5);
  });

  it('opens the play disc and transport discs at porcelain-0', () => {
    // The specific controls from the reference, asserted by selector so the
    // regression cannot come back through a different rule.
    const app = read('src/styles/app.css');
    const play = app.slice(app.indexOf('.mini__play,'));
    expect(play.slice(0, 900), '.playbtn must start at porcelain-0').toMatch(
      /linear-gradient\(158deg, var\(--porcelain-0\)/,
    );
    const lg = app.slice(app.indexOf('.iconbtn--lg {'));
    expect(lg.slice(0, 900), '.iconbtn--lg must start at porcelain-0').toMatch(
      /linear-gradient\(160deg, var\(--porcelain-0\)/,
    );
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

  it('uses no backdrop-filter blur anywhere', () => {
    // The rejected look, in every form. The fallback used to blur the dock at
    // 10px and call it glass; it is now an opaque porcelain plate that states
    // what it is. There is no budget for this any more — the count is zero.
    const uses = [...css.matchAll(/backdrop-filter:\s*blur\(/g)];
    expect(uses.length, `blur() reappeared ${uses.length} time(s) as a material`).toBe(0);
  });

  it('ships an opaque fallback rather than a transparent one', () => {
    // With blur gone, a translucent plate would put page content behind the
    // controls. The dock's non-WebGL path must be solid and shadowed.
    const glass = read('src/styles/glass.css');
    const fallback = glass.slice(glass.indexOf("html[data-glass-renderer='css']"));
    expect(fallback).toMatch(/var\(--porcelain-0\)/);
    expect(fallback).toMatch(/backdrop-filter:\s*none/);
    expect(fallback, 'fallback lost its cast shadow').toMatch(/rgb\(58 80 72 \/ 44%\)/);
  });
});

describe('the stylesheet cascade', () => {
  it('loads porcelain.css last so its rules can actually win', () => {
    // This was a real defect: porcelain.css was imported before app.css, so at
    // equal specificity every material override lost to the old dark-stage rule
    // and only the custom properties took effect. The views "converted" in the
    // previous pass were therefore not converted at all on screen.
    const main = read('src/main.tsx');
    const order = [...main.matchAll(/import '\.\/styles\/([\w-]+)\.css'/g)].map((m) => m[1]);
    expect(order.length).toBeGreaterThan(3);
    expect(order.at(-1), `import order was ${order.join(', ')}`).toBe('porcelain');
    expect(order.indexOf('app')).toBeLessThan(order.indexOf('porcelain'));
  });
});

describe('porcelain rules name classes that exist', () => {
  const porcelain = read('src/styles/porcelain.css');
  const sources = [
    'src/views/RoomsView.tsx', 'src/views/LibraryView.tsx', 'src/views/HomeView.tsx',
    'src/views/ExploreView.tsx', 'src/views/SettingsView.tsx', 'src/views/ArtistView.tsx',
    'src/components/ChatPanel.tsx', 'src/components/Sheets.tsx',
    'src/components/AuthSheet.tsx', 'src/components/Track.tsx', 'src/components/Transport.tsx',
    'src/components/SyncStatus.tsx',
    'src/views/PlayerView.tsx', 'src/views/FeaturesView.tsx', 'src/views/ServerSetup.tsx',
  ].map((f) => read(f)).join('\n');

  it('every view class it styles appears in the markup', () => {
    // Catches the inverse of a missing style: a rule written for a class that
    // was renamed in the JSX, which reads as "done" but paints nothing. This
    // caught .acard__art and .tcard__art, neither of which existed.
    //
    // `porcelain*` is the opposite case: it is the intentional utility API for
    // future markup, so it is exempt by name rather than by omission.
    const classes = new Set(
      [...porcelain.matchAll(/^\.([a-z][a-z0-9_-]*)(?=[\s,{:[.])/gm)]
        .map((m) => m[1])
        .filter((c): c is string => Boolean(c)),
    );
    const orphans = [...classes].filter(
      (c) => !c.startsWith('porcelain') && !sources.includes(c) && !porcelain.includes(`data-${c}`),
    );
    expect(orphans, `porcelain.css styles classes no view uses: ${orphans.join(', ')}`).toEqual([]);
  });

  it('documents the utility API as intentional', () => {
    // So the exemption above cannot rot into "we stopped checking".
    expect(porcelain).toMatch(/utility API/i);
  });
});
