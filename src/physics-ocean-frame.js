import { boundedNumber, rejectUnknownKeys } from './physics-values.js';

// Project the two horizontal mesh axes onto world XZ. Inverting this map once gives the wave coordinates
// of a vertical buoyancy column. The up axis can move a crest sideways too if the sheet tilts.
export function oceanFrame(input, label) {
  rejectUnknownKeys(input, ['axis', 'matrix'], label);
  const up = ['x', 'y', 'z'].indexOf(input.axis);
  if (up < 0) throw new TypeError(`${label}.axis must be x, y or z`);
  if (!Array.isArray(input.matrix) || input.matrix.length !== 16) {
    throw new TypeError(`${label}.matrix must be a column-major 4 by 4 world matrix`);
  }
  const matrix = Array.from(input.matrix, (value, index) => boundedNumber(value, `${label}.matrix[${index}]`, -1e12, 1e12, 0));
  const first = (up + 1) % 3;
  const second = (up + 2) % 3;
  const [ax, ay, az] = matrix.slice(first * 4);
  const [bx, by, bz] = matrix.slice(second * 4);
  const [ux, uy, uz] = matrix.slice(up * 4);
  const determinant = ax * bz - az * bx;
  if (Math.abs(determinant) <= 1e-6 * Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz)) {
    throw new RangeError(`${label} (physics.ocean.geometry) has a vertical or collapsed sea. Rotate the sheet so local ${input.axis} points up and use nonzero scale.`);
  }
  const riseFirst = (bz * ux - bx * uz) / determinant;
  const riseSecond = (ax * uz - az * ux) / determinant;
  return {
    x: matrix[12], z: matrix[14],
    firstX: bz / determinant, firstZ: -bx / determinant,
    secondX: -az / determinant, secondZ: ax / determinant,
    firstY: ay, secondY: by, riseFirst, riseSecond,
    riseY: uy - riseFirst * ay - riseSecond * by,
    needsPullback: Math.abs(riseFirst) + Math.abs(riseSecond) > 1e-6,
    firstIsLow: first < second,
  };
}

// Wake coordinates, unlike wave coordinates, use the two local axes in ascending order.
export function oceanWakePoint(frame, [x, z, strength, width]) {
  const first = frame.firstX * (x - frame.x) + frame.firstZ * (z - frame.z);
  const second = frame.secondX * (x - frame.x) + frame.secondZ * (z - frame.z);
  return frame.firstIsLow ? [first, second, strength, width] : [second, first, strength, width];
}
