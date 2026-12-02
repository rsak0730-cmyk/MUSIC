/**
 * `<GlassSurface>` — attaches a DOM node to the WebGL renderer.
 *
 * Deliberately the smallest possible component: it renders no wrapper element,
 * no extra div, no class. It takes the child's ref through a callback and
 * registers that exact node as a plate, so the element keeps its own layout,
 * semantics and existing CSS.
 *
 * Usage:
 *   <GlassSurface material="player" layer={30}>
 *     <div className="mini">…</div>
 *   </GlassSurface>
 *
 * If the renderer is unavailable the child still renders — it simply keeps the
 * CSS fallback material, which is why no consumer needs to branch.
 */

import { cloneElement, isValidElement, useCallback, useRef, type ReactElement } from 'react';
import { useGlassSurface, type GlassMaterialName } from './GlassProvider';

export interface GlassSurfaceProps {
  material: GlassMaterialName;
  /** Higher paints later (closer to the viewer). Dock 30, sheets 60, menus 70. */
  layer?: number;
  /** Exactly one child element; its ref is captured for the plate. */
  children: ReactElement<{
    ref?: React.Ref<HTMLElement>;
    'data-material'?: string;
    className?: string;
  }>;
}

export function GlassSurface({ material, layer = 0, children }: GlassSurfaceProps): React.JSX.Element {
  const attach = useGlassSurface(material, layer);
  const inner = useRef<HTMLElement | null>(null);

  const setRef = useCallback(
    (node: HTMLElement | null) => {
      inner.current = node;
      attach(node);
      // Preserve the child's own ref so we never break its imperative handle.
      const childRef = (children as { ref?: React.Ref<HTMLElement> }).ref;
      if (typeof childRef === 'function') childRef(node);
      else if (childRef && typeof childRef === 'object') {
        (childRef as { current: HTMLElement | null }).current = node;
      }
    },
    [attach, children],
  );

  if (!isValidElement(children)) return <>{children}</>;

  // The `glass` class is what the CSS material keys off; without it the element
  // is registered with the renderer but has no styling of its own, so on a
  // device without WebGL2 (or with glass Off) it renders as nothing at all.
  // Applying it here means every consumer gets the material by default and
  // cannot forget it — several did.
  const existing = typeof children.props.className === 'string' ? children.props.className : '';
  const className = existing.split(/\s+/).includes('glass')
    ? existing
    : ['glass', existing].filter(Boolean).join(' ');

  return cloneElement(children, {
    ref: setRef,
    'data-material': material,
    className,
  } as { ref: (node: HTMLElement | null) => void; 'data-material': string; className: string });
}
