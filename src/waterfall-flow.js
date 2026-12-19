import { boundedNumber } from './physics-values.js';
import { sampleWaterJet } from './physics-water-jet.js';

// All outlets on one lip draw from the same sheet depth. Each lower
// ledge remixes the arriving jets, without storage or side losses.
export function routeWaterfallFlow(paths, flowRate) {
  boundedNumber(flowRate, 'flowRate in cubic metres per second', 1e-9, 100, .001);
  const levels = new Map();
  for (const [i, path] of paths.entries()) {
    if (!levels.has(path.y)) levels.set(path.y, []);
    levels.get(path.y).push(i);
  }
  const heights = [...levels.keys()].sort((a, b) => b - a);
  const jets = new Array(paths.length);
  let incoming = flowRate;
  const tiers = heights.map((lip, index) => {
    const outlets = levels.get(lip);
    const landing = heights[index + 1] ?? paths[outlets[0]].endY;
    let capacity = 0;
    for (const i of outlets) {
      const path = paths[i];
      if (Math.abs(path.endY - landing) > 1e-6) {
        throw new RangeError('Connect every jet to the next lip height, or to the same final landing height.');
      }
      capacity += path.width * path.outletSpeed;
    }
    const depth = incoming / capacity;
    let outgoing = 0;
    for (const i of outlets) {
      const { time, horizontalSpeed, downwardSpeed, width, outletSpeed } = paths[i];
      const rate = depth * width * outletSpeed;
      outgoing += rate;
      function sample(fraction) {
        boundedNumber(fraction, 'fraction', 0, 1, .5);
        const state = sampleWaterJet({ time: fraction * time, horizontalSpeed, downwardSpeed });
        // A sheet contracts more in thickness than in width. The split
        // is a shape approximation, while the area follows Q = A v.
        const span = width * state.areaScale ** .25;
        return { ...state, width: span, depth: rate / (span * state.speed) };
      }
      jets[i] = { flowRate: rate, sample };
    }
    const tier = { lip, landing, outlets, depth, incoming, outgoing };
    incoming = outgoing;
    return tier;
  });
  return { tiers, jets };
}
