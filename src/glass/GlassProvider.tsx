/**
 * GlassProvider — mounts the single WebGL canvas, owns engine lifetime, and
 * hands components a `useGlassSurface` hook.
 *
 * The canvas sits at z-index 0, *under* the DOM (which is z-index ≥ 10). Plates
 * are drawn in two passes: the refracted backdrop goes under the DOM, the glass
 * body goes over it. That split is what lets real text sit on real refraction.
 *
 * Degradation is explicit and backwards-compatible with the CSS material:
 *  - no WebGL2            → `.glass` CSS (frost only), flagged in the DOM
 *  - reduced motion       → shader still runs, but time is frozen
 *  - Data Saver / low RAM → `low` quality from the first frame
 *  - > MAX_PLATES         → the extra surfaces fall back to CSS
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { GlassEngine, type AccentColors, type GlassMaterialSpec, type GlassQuality } from './GlassEngine';
import { GLASS_MATERIALS, type GlassMaterialName } from './materials';

export type { GlassMaterialName, GlassMaterialSpec };

interface GlassContextValue {
  /** Attach to an element to make it a real glass plate. */
  register: (el: HTMLElement | null, material: GlassMaterialName, layer?: number) => void;
  quality: GlassQuality;
  setQuality: (quality: GlassQuality) => void;
  /** True when the WebGL renderer is live; false means CSS fallback. */
  active: boolean;
  fps: number;
  setAccent: (accent: AccentColors | null) => void;
  setFocus: (focus: number) => void;
  setArtwork: (source: TexImageSource | null, rect?: { x: number; y: number; w: number; h: number }) => void;
  /** Runtime override, e.g. the in-app "reduced" motion setting. */
  setReducedMotion: (reduced: boolean) => void;
  reducedMotion: boolean;
}

const GlassContext = createContext<GlassContextValue>({
  register: () => {},
  quality: 'balanced',
  setQuality: () => {},
  active: false,
  fps: 60,
  setAccent: () => {},
  setFocus: () => {},
  setArtwork: () => {},
  setReducedMotion: () => {},
  reducedMotion: false,
});

export interface GlassProviderProps {
  children: ReactNode;
  quality?: GlassQuality;
  reducedMotion?: boolean;
  /** css = never use WebGL (the "Off" setting). */
  mode?: 'webgl' | 'css';
}

export function GlassProvider({
  children,
  quality: initialQuality = 'balanced',
  reducedMotion = false,
  mode = 'webgl',
}: GlassProviderProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GlassEngine | null>(null);
  const [active, setActive] = useState(false);
  const [quality, setQualityState] = useState<GlassQuality>(initialQuality);
  const [fps, setFps] = useState(60);
  const plates = useRef(new Map<HTMLElement, { dispose: () => void }>());

  useEffect(() => {
    if (mode !== 'webgl' || !canvasRef.current) {
      // Glass is off, or there is no canvas to draw into. The CSS material must
      // take over, so the attribute says so — including on teardown. Leaving a
      // stale 'webgl' here is what made the non-glass fallback invisible.
      document.documentElement.dataset.glassRenderer = 'css';
      setActive(false);
      return;
    }
    // Respect Data Saver and low-memory devices before touching WebGL.
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const lowPower = Boolean(conn?.saveData) || deviceMemory <= 2;

    let engine: GlassEngine;
    try {
      engine = new GlassEngine(canvasRef.current, {
        quality: lowPower ? 'low' : initialQuality,
        reducedMotion,
        onPerf: (value) => setFps(value),
      });
    } catch {
      // No WebGL2: the CSS material stays in charge. Not an error state.
      document.documentElement.dataset.glassRenderer = 'css';
      setActive(false);
      return;
    }

    engineRef.current = engine;
    engine.start_();
    document.documentElement.dataset.glassRenderer = 'webgl';
    setActive(true);

    const onVisibility = (): void => {
      if (document.hidden) engine.stop();
      else engine.start_();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      for (const entry of plates.current.values()) entry.dispose();
      plates.current.clear();
      engine.dispose();
      engineRef.current = null;
      document.documentElement.dataset.glassRenderer = 'css';
      setActive(false);
    };
  }, [mode, initialQuality, reducedMotion]);

  const register = useCallback((el: HTMLElement | null, material: GlassMaterialName, layer = 0) => {
    if (!el) return;
    const engine = engineRef.current;
    if (!engine) return;
    const existing = plates.current.get(el);
    // Re-registering the same element with a different material replaces it.
    existing?.dispose();
    const dispose = engine.addPlate(el, GLASS_MATERIALS[material], layer);
    plates.current.set(el, { dispose });
  }, []);

  const setQuality = useCallback((next: GlassQuality) => {
    setQualityState(next);
    engineRef.current?.setQuality(next);
  }, []);

  const setAccent = useCallback((accent: AccentColors | null) => {
    if (!engineRef.current) return;
    if (accent) engineRef.current.setAccent(accent);
    engineRef.current.invalidateBackdrop();
  }, []);

  const setFocus = useCallback((focus: number) => {
    engineRef.current?.setFocus(focus);
  }, []);

  const setArtwork = useCallback(
    (source: TexImageSource | null, rect?: { x: number; y: number; w: number; h: number }) => {
      engineRef.current?.setArtwork(source, rect);
    },
    [],
  );

  const setReducedMotion = useCallback((next: boolean) => {
    engineRef.current?.setReducedMotion(next);
  }, []);

  useEffect(() => {
    engineRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  const value = useMemo<GlassContextValue>(
    () => ({ register, quality, setQuality, active, fps, setAccent, setFocus, setArtwork, setReducedMotion, reducedMotion }),
    [register, quality, setQuality, active, fps, setAccent, setFocus, setArtwork, setReducedMotion, reducedMotion],
  );

  return (
    <GlassContext.Provider value={value}>
      <canvas
        ref={canvasRef}
        className="glass-canvas"
        data-active={active || undefined}
        aria-hidden="true"
      />
      {children}
    </GlassContext.Provider>
  );
}

export function useGlass(): GlassContextValue {
  return useContext(GlassContext);
}

/**
 * Binds a DOM node to a named material.
 *
 * Returns a callback ref (not an object ref) so it survives conditional
 * rendering and re-mounts without extra effects.
 */
export function useGlassSurface(
  material: GlassMaterialName,
  layer = 0,
): (el: HTMLElement | null) => void {
  const { register } = useGlass();
  const last = useRef<HTMLElement | null>(null);

  return useCallback(
    (el: HTMLElement | null) => {
      if (el === last.current) return;
      last.current = el;
      if (el) register(el, material, layer);
    },
    [register, material, layer],
  );
}
