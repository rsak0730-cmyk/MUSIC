/**
 * Renderer integration.
 *
 * jsdom has no WebGL2, so these tests exercise the *contract* rather than the
 * pixels: the provider must degrade to the CSS material instead of throwing,
 * surfaces must still mount and stay interactive, and nothing may crash when a
 * component registers a plate that can never be drawn.
 *
 * The pixels themselves are covered by tests/unit/glass.test.ts, which executes
 * the fragment maths numerically.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createRef } from 'react';

import { GlassProvider, useGlass, useGlassSurface } from '@/glass/GlassProvider';
import { GlassSurface } from '@/glass/GlassSurface';
import { GLASS_MATERIALS } from '@/glass/materials';

afterEach(cleanup);

function Probe(): React.JSX.Element {
  const { active, quality, fps } = useGlass();
  return (
    <p data-testid="probe">
      {`active=${active} quality=${quality} fps=${fps}`}
    </p>
  );
}

describe('GlassProvider in a browser without WebGL2', () => {
  it('renders children and reports the CSS fallback instead of throwing', () => {
    render(
      <GlassProvider>
        <Probe />
      </GlassProvider>,
    );
    // jsdom's getContext returns null for webgl2, so the engine cannot start.
    expect(screen.getByTestId('probe').textContent).toContain('active=false');
  });

  it('always mounts the canvas so the layout is identical either way', () => {
    const { container } = render(
      <GlassProvider>
        <Probe />
      </GlassProvider>,
    );
    const canvas = container.querySelector('canvas.glass-canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
  });

  it('marks the document so CSS can select the fallback material', () => {
    render(
      <GlassProvider>
        <Probe />
      </GlassProvider>,
    );
    expect(document.documentElement.dataset.glassRenderer).toBe('css');
  });

  it('mode="css" never attempts a context at all', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    render(
      <GlassProvider mode="css">
        <Probe />
      </GlassProvider>,
    );
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('GlassSurface', () => {
  it('tags the child with its material so the CSS fallback matches', () => {
    render(
      <GlassProvider>
        <GlassSurface material="player" layer={30}>
          <div className="mini">dock</div>
        </GlassSurface>
      </GlassProvider>,
    );
    const dock = screen.getByText('dock');
    expect(dock.dataset.material).toBe('player');
  });

  it('keeps the child interactive while the renderer is unavailable', () => {
    let clicks = 0;
    render(
      <GlassProvider>
        <GlassSurface material="nav">
          <button type="button" onClick={() => { clicks += 1; }}>
            Play
          </button>
        </GlassSurface>
      </GlassProvider>,
    );
    screen.getByRole('button', { name: 'Play' }).click();
    expect(clicks).toBe(1);
  });

  it('forwards the ref so imperative handles keep working', () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <GlassProvider>
        <GlassSurface material="menu">
          <div ref={ref}>menu</div>
        </GlassSurface>
      </GlassProvider>,
    );
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it('renders every material without error', () => {
    for (const material of Object.keys(GLASS_MATERIALS) as Array<keyof typeof GLASS_MATERIALS>) {
      const { unmount } = render(
        <GlassProvider>
          <GlassSurface material={material}>
            <div>{material}</div>
          </GlassSurface>
        </GlassProvider>,
      );
      expect(screen.getByText(material)).toBeDefined();
      unmount();
    }
  });
});

describe('useGlassSurface', () => {
  it('is a no-op ref when no engine exists (never throws on mount)', () => {
    function Consumer(): React.JSX.Element {
      const attach = useGlassSurface('dialog', 60);
      return <div ref={attach}>surface</div>;
    }
    expect(() =>
      render(
        <GlassProvider>
          <Consumer />
        </GlassProvider>,
      ),
    ).not.toThrow();
    expect(screen.getByText('surface')).toBeDefined();
  });

  it('tolerates unmounting without releasing twice', () => {
    function Consumer(): React.JSX.Element {
      const attach = useGlassSurface('nav');
      return <div ref={attach}>nav</div>;
    }
    const { unmount } = render(
      <GlassProvider>
        <Consumer />
      </GlassProvider>,
    );
    expect(() => unmount()).not.toThrow();
  });
});

describe('renderer defaults', () => {
  it('starts at balanced quality and a sane frame rate', () => {
    function Probe(): React.JSX.Element {
      const { quality, fps, reducedMotion } = useGlass();
      return <p>{`${quality} ${fps} ${reducedMotion}`}</p>;
    }
    render(
      <GlassProvider>
        <Probe />
      </GlassProvider>,
    );
    expect(screen.getByText('balanced 60 false')).toBeDefined();
  });

  it('honours an explicit reduced-motion policy', () => {
    function Probe(): React.JSX.Element {
      const { reducedMotion } = useGlass();
      return <p>{String(reducedMotion)}</p>;
    }
    render(
      <GlassProvider reducedMotion>
        <Probe />
      </GlassProvider>,
    );
    expect(screen.getByText('true')).toBeDefined();
  });
});
