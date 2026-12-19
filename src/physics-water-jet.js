import { boundedNumber, rejectUnknownKeys } from './physics-values.js';

const fields = ['horizontalSpeed', 'downwardSpeed', 'gravity', 'time', 'drop'];

/** Steady free jet in its vertical plane. Distances are in metres, down is positive. */
export function sampleWaterJet(options) {
  rejectUnknownKeys(options, fields, 'water jet');
  const { horizontalSpeed = 0, downwardSpeed = 0, gravity = 9.81, time, drop } = options;
  boundedNumber(horizontalSpeed, 'horizontalSpeed', 0, 1e4, 1);
  boundedNumber(downwardSpeed, 'downwardSpeed', 0, 1e4, 1);
  boundedNumber(gravity, 'gravity', 1e-6, 1e4, 9.81);
  const outletSpeed = Math.hypot(horizontalSpeed, downwardSpeed);
  if (outletSpeed < 1e-6) {
    throw new RangeError('Water needs an outlet speed of at least 0.000001 m/s. Try horizontalSpeed = 1.');
  }
  if ((time === undefined) === (drop === undefined)) {
    throw new TypeError('Supply either time in seconds or drop in metres, for example drop = 0.2.');
  }
  if (time === undefined) {
    boundedNumber(drop, 'drop', 0, 1e6, 0.2);
  } else {
    boundedNumber(time, 'time', 0, 1e6, 0.1);
  }

  // Rationalize the positive root to retain short flights at high outlet speed.
  const elapsed = time ?? (drop === 0 ? 0 : 2 * drop / (downwardSpeed + Math.sqrt(downwardSpeed ** 2 + 2 * gravity * drop)));
  const verticalSpeed = downwardSpeed + gravity * elapsed;
  const speed = Math.hypot(horizontalSpeed, verticalSpeed);
  const areaScale = outletSpeed / speed;
  return {
    time: elapsed,
    drop: drop ?? elapsed * (downwardSpeed + 0.5 * gravity * elapsed),
    distance: horizontalSpeed * elapsed,
    verticalSpeed,
    speed,
    areaScale,
    radiusScale: Math.sqrt(areaScale),
  };
}
