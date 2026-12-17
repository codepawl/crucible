export const SUMMIT_LIGHTING = Object.freeze({
  daySun: Object.freeze([0.417, 0.274, -0.9366]),
  duskSun: Object.freeze([-0.19, 0.272, -1]),
  dayFillScale: 0.8,
  dayShadowFloor: 0.85,
  duskFillScale: 1,
  duskShadowFloor: 0.85,
});

export function sunElevationDegrees(direction) {
  const horizontal = Math.hypot(direction[0], direction[2]);
  return (Math.atan2(direction[1], horizontal) * 180) / Math.PI;
}
