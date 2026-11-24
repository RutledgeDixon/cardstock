/**
 * A rounded pie slice: the arc out at the rim, back along the inner edge.
 *
 * Shared, because two menus draw the same shape — the radial ring's sectors and the
 * tool strip's fanned groups — and a slice drawn twice is a slice that ends up looking
 * like two different things.
 *
 * Angles are clockwise from north, which is how both callers think about a ring.
 */

export interface Wedge {
  readonly inner: number;
  readonly outer: number;
  readonly from: number;
  readonly to: number;
  /** How far each of the four corners is rounded off, in the same units as the radii. */
  readonly corner: number;
}

/** A point on the ring, in the SVG's own coordinates. */
export const onRing = (radius: number, angle: number) => ({
  x: radius * Math.sin(angle),
  y: -radius * Math.cos(angle),
});

/**
 * Same shape, softer corners. Each corner is cut back along both of the edges that meet
 * there and bridged with a quadratic through where the corner used to be — so the arcs
 * stay arcs at the radii they always had, and only the last few units before each corner
 * change. The inner corners are cut back by a bigger ANGLE than the outer ones for the
 * same distance, since the same arc length is more of a turn on a smaller radius.
 *
 * A span under 180 degrees never needs the large-arc flag; the sweep flags are 1
 * outbound and 0 back, which is what traces the band rather than a bow tie.
 */
export function wedgePath({ inner, outer, from, to, corner }: Wedge): string {
  // Keep the rounding smaller than the edges it has to fit between.
  const r = Math.max(0, Math.min(corner, (outer - inner) / 2, ((to - from) * inner) / 2));
  const outerStep = r / outer;
  const innerStep = r / inner;

  const p = (radius: number, angle: number) => {
    const at = onRing(radius, angle);
    return `${at.x.toFixed(2)} ${at.y.toFixed(2)}`;
  };

  return [
    `M ${p(outer, from + outerStep)}`,
    `A ${outer} ${outer} 0 0 1 ${p(outer, to - outerStep)}`,
    `Q ${p(outer, to)} ${p(outer - r, to)}`,
    `L ${p(inner + r, to)}`,
    `Q ${p(inner, to)} ${p(inner, to - innerStep)}`,
    `A ${inner} ${inner} 0 0 0 ${p(inner, from + innerStep)}`,
    `Q ${p(inner, from)} ${p(inner + r, from)}`,
    `L ${p(outer - r, from)}`,
    `Q ${p(outer, from)} ${p(outer, from + outerStep)}`,
    'Z',
  ].join(' ');
}
