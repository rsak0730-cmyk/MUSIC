/**
 * Shared SVG filters for the glass bevel.
 *
 * One set of filters is injected once for the whole document instead of one per
 * element: `backdrop-filter: url(#lg-bevel)` reuses the same map, so 12 glass
 * surfaces cost one filter graph, not twelve.
 *
 * The displacement map is a radial ramp in red/green (the channels
 * feDisplacementMap samples) whose flat centre maps to zero displacement and
 * whose bevelled edge pushes the backdrop inwards — this is what produces the
 * "thick glass" lip instead of a flat blur.
 */

const map = (offset: number, bevel: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">` +
  `<defs><radialGradient id="g" cx="50%" cy="50%" r="72%">` +
  `<stop offset="0" stop-color="#7f7f7f"/>` +
  `<stop offset="${Math.max(0.4, 0.62 - bevel / 100)}" stop-color="#7f7f7f"/>` +
  `<stop offset="${Math.min(1, 0.62 + bevel / 55)}" stop-color="${offset > 0.5 ? '#b0b0b0' : '#505050'}"/>` +
  `<stop offset="1" stop-color="#7f7f7f"/>` +
  `</radialGradient></defs>` +
  `<rect width="100" height="100" fill="url(#g)"/></svg>`;

const dataUri = (svg: string): string => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

export interface GlassFilterSpec {
  id: string;
  /** Displacement strength in the backdrop filter's pixel space. */
  scale: number;
  bevel: number;
  mapUri: string;
}

export const GLASS_FILTERS: GlassFilterSpec[] = [
  { id: 'lg-bevel', scale: 14, bevel: 18, mapUri: dataUri(map(0.78, 18)) },
  { id: 'lg-bevel-hover', scale: 22, bevel: 22, mapUri: dataUri(map(0.86, 22)) },
  { id: 'lg-bevel-press', scale: 8, bevel: 12, mapUri: dataUri(map(0.66, 12)) },
];

export function GlassDefs(): React.JSX.Element {
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" style={{ position: 'absolute' }}>
      <defs>
        {GLASS_FILTERS.map((f) => (
          <filter
            key={f.id}
            id={f.id}
            x="-20%"
            y="-20%"
            width="140%"
            height="140%"
            colorInterpolationFilters="sRGB"
          >
            <feImage href={f.mapUri} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale={f.scale}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        ))}
      </defs>
    </svg>
  );
}
