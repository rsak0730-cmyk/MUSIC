/**
 * The environmental stage behind every pane of glass.
 *
 * This is what the glass physically refracts: four slow drifting aurora blooms
 * on a near-black gradient, plus a grain layer that kills the "flat gradient"
 * look. It is deliberately CSS transform-only animation (compositor work, no
 * layout, no JS per frame) and is replaced by a static gradient when the user
 * asks for reduced motion or selects Lite/Off glass.
 */

import { useEffect, useRef } from 'react';

export interface StageProps {
  /** Artwork-derived accent colours (oklch strings); empty = default aurora. */
  accent?: { a: string; b: string; c: string } | null;
  intensity?: 'full' | 'lite' | 'off';
}

export function Stage({ accent, intensity = 'full' }: StageProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || !accent) return;
    node.style.setProperty('--aurora-1', accent.a);
    node.style.setProperty('--aurora-2', accent.b);
    node.style.setProperty('--aurora-3', accent.c);
    return () => {
      node.style.removeProperty('--aurora-1');
      node.style.removeProperty('--aurora-2');
      node.style.removeProperty('--aurora-3');
    };
  }, [accent]);

  return (
    <div className="stage" data-intensity={intensity} aria-hidden="true" ref={ref}>
      <div className="stage__bloom stage__bloom--a" />
      <div className="stage__bloom stage__bloom--b" />
      <div className="stage__bloom stage__bloom--c" />
      <div className="stage__bloom stage__bloom--d" />
      <div className="stage__grain" />
    </div>
  );
}
