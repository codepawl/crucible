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
    let totalWeight = 0;
    const weighted = paths[outlets[0]].flowWeight !== undefined;
    for (const i of outlets) {
      const path = paths[i];
      if (Math.abs(path.endY - landing) > 1e-6) {
        throw new RangeError('Connect every jet to the next lip height, or to the same final landing height.');
      }
      if ((path.flowWeight !== undefined) !== weighted) throw new RangeError('Supply weights for every outlet on a tier or none.');
      totalWeight += path.flowWeight ?? 0;
      capacity += path.width * path.outletSpeed;
    }
    const depth = incoming / capacity;
    let outgoing = 0;
    for (const i of outlets) {
      const { time, horizontalSpeed, downwardSpeed, width, outletSpeed } = paths[i];
      const rate = weighted ? incoming * (paths[i].flowWeight / totalWeight) : depth * width * outletSpeed;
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

// Solve Q = integral of local speed times wet depth across an evenly sampled
// channel. A dry bank contributes nothing, even on a disconnected section.
export function solveWaterfallSection({ bed, width, speed, flowRate }) {
  if ((!Array.isArray(bed) && !ArrayBuffer.isView(bed)) || !Number.isInteger(bed.length) || bed.length < 2 || bed.length > 4097) {
    throw new RangeError('Pass 2 to 4097 bed elevations in metres.');
  }
  boundedNumber(width, 'width', .001, 1000, 1);
  boundedNumber(speed, 'speed', .001, 100, 1);
  boundedNumber(flowRate, 'flowRate', 1e-9, 100, .001);
  let low = Infinity;
  let high = -Infinity;
  for (const height of bed) {
    boundedNumber(height, 'bed elevation', -1000, 1000, 0);
    low = Math.min(low, height);
    high = Math.max(high, height);
  }
  const spacing = width / (bed.length - 1);
  const area = flowRate / speed;
  high += area / width;
  for (let iteration = 0; iteration < 52; iteration++) {
    const level = (high + low) / 2;
    let sum = 0;
    for (let i = 0; i < bed.length; i++) {
      const weight = i === 0 || i === bed.length - 1 ? .5 : 1;
      sum += weight * Math.max(0, level - bed[i]);
    }
    if (sum * spacing < area) low = level;
    else high = level;
  }
  const level = (low + high) / 2;
  return { level, depths: Float64Array.from(bed, height => Math.max(0, level - height)) };
}
