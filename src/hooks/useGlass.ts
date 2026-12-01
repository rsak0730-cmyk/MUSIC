import { useEffect } from 'react';
import type { Settings } from '@/lib/settings';

/**
 * One delegated pointer loop for the whole app.
 *
 * Every `.glass` surface gets a specular highlight that follows the pointer
 * (the `--mx/--my` custom properties consumed by `glass.css`). Listening once at
 * the document level and updating only custom properties keeps this off the
 * React render path entirely.
 */
export function useSpecularTracking(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches) return;

    let frame = 0;
    let pending: { el: HTMLElement; x: number; y: number } | null = null;

    const flush = (): void => {
      frame = 0;
      if (!pending) return;
      const { el, x, y } = pending;
      el.style.setProperty('--mx', `${x.toFixed(1)}%`);
      el.style.setProperty('--my', `${y.toFixed(1)}%`);
      pending = null;
    };

    const onMove = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      const surface = target?.closest<HTMLElement>('.glass');
      if (!surface) return;
      const rect = surface.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      pending = {
        el: surface,
        x: ((event.clientX - rect.left) / rect.width) * 100,
        y: ((event.clientY - rect.top) / rect.height) * 100,
      };
      if (!frame) frame = requestAnimationFrame(flush);
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled]);
}

/**
 * Applies the user's glass and palette preferences to the document root. Kept
 * separate from React state so the CSS custom properties switch without a
 * re-render of the tree.
 */
export function useMaterialSettings(settings: {
  glass: Settings['glass'];
  palette: Settings['palette'];
  accent?: string | null;
}): void {
  const { glass, palette, accent } = settings;

  useEffect(() => {
    const root = document.documentElement;
    if (glass === 'full') root.removeAttribute('data-glass');
    else root.setAttribute('data-glass', glass);
  }, [glass]);

  // Runs during render: the palette is a DOM attribute, and deferring it to an
  // effect makes the whole UI repaint one frame late (visible flash on switch).
  const root = document.documentElement;
  if (root.getAttribute('data-palette') !== palette) root.setAttribute('data-palette', palette);
  if (palette === 'adaptive' && accent) {
    if (root.style.getPropertyValue('--accent') !== accent) {
      root.style.setProperty('--accent', accent);
      root.style.setProperty('--accent-strong', accent);
    }
  } else if (root.style.getPropertyValue('--accent')) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-strong');
  }
}
