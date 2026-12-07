export const ROUND_PRECISION = 10000;

export function roundValue(value, precision = ROUND_PRECISION) {
  return Math.round(value * precision) / precision;
}

export function roundVector(values, precision = ROUND_PRECISION) {
  return Array.from(values, component => roundValue(component, precision));
}
