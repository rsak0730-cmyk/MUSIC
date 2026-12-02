import { useEffect } from 'react';
import type { Settings } from '@/lib/settings';
import { useGlass } from '@/glass/GlassProvider';
import type { Accent } from '@/lib/accent';

/**
 * Bridges the user's material settings to the renderer.
 *
 * The CSS era shipped a document-level pointer loop that painted a fake specular
 * highlight into custom properties. That is gone: the light now lives in the
 * shader, where it belongs, and it follows the *plate* rather than the pointer
 * so the reflection stays physically consistent while you scroll.
 *
 * This hook keeps its original name and signature because `App` already calls
 * it — only the implementation changed.
 */
export function useSpecularTracking(enabled: boolean): void {
  const { setFocus, active } = useGlass();

  useEffect(() => {
    if (!enabled || !active) return;
    // The artwork focus follows the hero art's position in the viewport, so the
    // backdrop's colour pool sits behind the artwork rather than at a fixed spot.
    const art = document.querySelector<HTMLElement>('[data-artwork-focus]');
    if (!art) return;

    let frame = 0;
    const update = (): void => {
      frame = 0;
      const rect = art.getBoundingClientRect();
      if (rect.width === 0) return;
      setFocus(Math.min(1, Math.max(0, rect.width / Math.max(window.innerWidth * 0.45, 1))));
    };

    const onScroll = (): void => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled, active, setFocus]);
}

/**
 * Applies the user's glass and palette preferences.
 *
 * `data-glass` still exists because the CSS fallback and the Lite/Off modes are
 * real product features, but on the WebGL path it now *selects renderer
 * quality* instead of toggling a blur: Off means the CSS material (no shader),
 * Lite means low quality, Full means full quality.
 */
export function useMaterialSettings(settings: {
  glass: Settings['glass'];
  palette: Settings['palette'];
  /**
   * Motion is expressed as a `data-motion` attribute that both the CSS and the
   * renderer read, so it is accepted here and applied by the caller. Kept in
   * the signature because every caller passes it and dropping it would make
   * the omission silent.
   */
  motion?: Settings['motion'];
  accent?: string | null;
  accentRgb?: Accent['rgb'] | null;
}): void {
  const { glass, palette, motion, accentRgb } = settings;
  const { setQuality, setAccent, setReducedMotion, active } = useGlass();

  useEffect(() => {
    const root = document.documentElement;
    if (glass === 'full') root.removeAttribute('data-glass');
    else root.setAttribute('data-glass', glass);
  }, [glass]);

  // The in-app motion setting freezes the shader clock, matching the CSS rule
  // driven by `data-motion` so the two never disagree.
  useEffect(() => {
    if (!active) return;
    setReducedMotion(motion === 'reduced');
  }, [motion, active, setReducedMotion]);

  // Glass level maps onto renderer effort, not onto a blur strength.
  //
  //   full → 'high'   the resolution the renderer is designed around
  //   lite → 'low'    fewer backdrop pixels; the material is unchanged
  //   off  → renderer stopped entirely
  //
  // 'off' previously selected 'low', which kept the shader running at 50% DPR
  // while the UI told the user glass was disabled. Two bugs in one line: a
  // setting that lied, and GPU time spent drawing nothing useful.
  useEffect(() => {
    if (!active) return;
    setQuality(glass === 'lite' ? 'low' : 'high');
  }, [glass, active, setQuality]);

  // Feed the shader the linear-light palette so the backdrop matches the art.
  useEffect(() => {
    if (!accentRgb) return;
    setAccent({ a: accentRgb.a, b: accentRgb.b, c: accentRgb.c });
  }, [accentRgb, setAccent]);

  // Runs during render: the palette is a DOM attribute, and deferring it to an
  // effect makes the whole UI repaint one frame late (visible flash on switch).
  // There is one palette now, so this only clears the artwork-driven accent a
  // previous 'adaptive' build may have left on the root element.
  const root = document.documentElement;
  if (root.getAttribute('data-palette') !== palette) root.setAttribute('data-palette', palette);
  if (root.style.getPropertyValue('--accent')) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-strong');
  }
}

/**
 * Feeds the current cover to the renderer so the glass refracts the artwork
 * itself, not just the aurora.
 *
 * The DOM already displays the cover; this uploads the *same image* and tells
 * the shader where it sits, so the backdrop canvas agrees with the page. The
 * image is loaded with `crossOrigin='anonymous'` because a tainted image cannot
 * be uploaded to WebGL; on failure nothing breaks, the aurora stays behind the
 * glass instead.
 *
 * Position is re-measured on scroll/resize at most once per frame and is
 * expressed in device-independent viewport fractions, which is what the shader
 * expects.
 */
export function useArtworkTexture(url: string | null | undefined): void {
  const { active, setArtwork } = useGlass();

  useEffect(() => {
    if (!active) return;
    if (!url) {
      setArtwork(null);
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const place = (): void => {
      if (cancelled) return;
      const el = document.querySelector<HTMLElement>('[data-artwork-focus]');
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2) return;
      setArtwork(img, {
        x: rect.left / window.innerWidth,
        y: rect.top / window.innerHeight,
        w: rect.width / window.innerWidth,
        h: rect.height / window.innerHeight,
      });
    };

    img.onload = () => {
      if (cancelled) return;
      place();
    };
    img.onerror = () => {
      if (!cancelled) setArtwork(null);
    };
    img.src = url;

    let frame = 0;
    const onMove = (): void => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (img.complete && img.naturalWidth > 0) place();
      });
    };
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', onMove, { passive: true });

    return () => {
      cancelled = true;
      window.removeEventListener('scroll', onMove);
      window.removeEventListener('resize', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [url, active, setArtwork]);
}
