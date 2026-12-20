import { sampleWaterJet } from '../../src/physics-water-jet.js';

// Calibrated metres at each lip and landing, using the same lens as the pond.
const height = (v, distance) => 1.56 + ((472 - v) * distance) / 795;
export const stages = [
  [551.05, 10.91, 555.7, 10.735, 0.08],
  [555.7, 10.69, 563.85, 10.518, 0.12],
  [563.85, 10.472, 582.15, 10.237, 0.15],
].map(([row, depth, endRow, endDepth, downwardSpeed], index, rows) => {
  const lip = height(row, depth),
    base = height(endRow, rows[index + 1]?.[1] ?? endDepth);
  const duration = sampleWaterJet({
    downwardSpeed,
    drop: lip - base,
  }).time;
  const horizontalSpeed = (depth - endDepth) / duration;
  const outlet = {
    horizontalSpeed,
    downwardSpeed,
  };
  return {
    lip,
    base,
    duration,
    outlet,
    age(y) {
      return sampleWaterJet({
        ...outlet,
        drop: Math.max(0, lip - y),
      }).time;
    },
    path(dx) {
      const length = Math.hypot(depth - endDepth, dx);
      const opts = {
        downwardSpeed,
        horizontalSpeed: length / duration,
      };
      return (t) => {
        const sample = sampleWaterJet({
          ...opts,
          time: Math.max(0, t) * duration,
        });
        return {
          ...sample,
          fraction: sample.distance / length,
        };
      };
    },
  };
});
