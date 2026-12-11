import { expandSymmetryStrokes } from './sculpt-strokes.js';
import { MAX_SCULPT_VISITS } from './mesh-operations.js';

// Radial symmetry for sculpt strokes: each dab is repeated `count` times at equal angles around an axis. Order: the
// mirror `symmetry` planes (always through the origin) apply first, then each mirrored dab is rotated about the radial
// axis. Drag vectors (`delta`, `direction`) rotate with the dab. A dab on the axis, and any dab that lands on an
// earlier copy of the same stroke, is applied once.

export const RADIAL_AXES = ['x', 'y', 'z'];
export const MAX_RADIAL_COUNT = 64;
const AXIS_INDEX = { x: 0, y: 1, z: 2 };
const ON_AXIS_TOLERANCE = 1e-6;
const KEY_SCALE = 1e5;
const RADIAL_FIELDS = ['axis', 'count', 'center'];
const EXPECTED = `{ "axis": "x" | "y" | "z", "count": an integer from 2 to ${MAX_RADIAL_COUNT}, "center": optional [x, y, z] point on the axis, default [0, 0, 0] }, such as { "axis": "y", "count": 6 }`;

/** What `radial` should look like when it is wrong, or null when it is fine. */
export function radialProblem(radial) {
  if (!radial || typeof radial !== 'object' || Array.isArray(radial)) return `an object ${EXPECTED}`;
  const unknown = Object.keys(radial).find(key => !RADIAL_FIELDS.includes(key));
  if (unknown) return `only ${RADIAL_FIELDS.join(', ')}; remove "${unknown.slice(0, 32)}"`;
  if (!RADIAL_AXES.includes(radial.axis)) return `an axis of ${RADIAL_AXES.join(', ')}, for example { "axis": "y", "count": 6 }`;
  if (!Number.isInteger(radial.count) || radial.count < 2 || radial.count > MAX_RADIAL_COUNT) {
    return `a count that is an integer from 2 to ${MAX_RADIAL_COUNT}, for example { "axis": "${radial.axis}", "count": 6 }`;
  }
  if (radial.center !== undefined) {
    const center = radial.center;
    const isVector = (Array.isArray(center) || ArrayBuffer.isView(center)) && center.length === 3;
    if (!isVector || !Array.from(center).every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value)))) {
      return 'a center of three finite numbers, for example [0, 0, 0]';
    }
  }
  return null;
}

/** The validated radial setting with a centre, or null when none was given. */
export function normalizeRadial(radial) {
  if (radial === undefined || radial === null) return null;
  const problem = radialProblem(radial);
  if (problem) throw new TypeError(`Sculpt radial must be ${problem}.`);
  return { axis: radial.axis, count: radial.count, center: radial.center ? Array.from(radial.center) : [0, 0, 0] };
}

function rotateAbout(vector, axisIndex, cosine, sine) {
  const first = (axisIndex + 1) % 3;
  const second = (axisIndex + 2) % 3;
  const rotated = [vector[0], vector[1], vector[2]];
  rotated[first] = vector[first] * cosine - vector[second] * sine;
  rotated[second] = vector[first] * sine + vector[second] * cosine;
  return rotated;
}

function rotatePoint(point, setting, axisIndex, cosine, sine) {
  const offset = [point[0] - setting.center[0], point[1] - setting.center[1], point[2] - setting.center[2]];
  const turned = rotateAbout(offset, axisIndex, cosine, sine);
  return [turned[0] + setting.center[0], turned[1] + setting.center[1], turned[2] + setting.center[2]];
}

function isOnAxis(stroke, setting, axisIndex) {
  const first = (axisIndex + 1) % 3;
  const second = (axisIndex + 2) % 3;
  const distance = Math.hypot(stroke.center[first] - setting.center[first], stroke.center[second] - setting.center[second]);
  return distance <= ON_AXIS_TOLERANCE * Math.max(1, stroke.radius);
}

function dabKey(stroke) {
  const round = vector => (vector ? vector.map(value => Math.round(value * KEY_SCALE)).join(',') : '');
  return `${round(stroke.center)}|${round(stroke.direction)}|${round(stroke.delta)}`;
}

function radialCopies(stroke, setting, axisIndex) {
  if (isOnAxis(stroke, setting, axisIndex)) return [stroke];
  const copies = [];
  for (let step = 0; step < setting.count; step++) {
    if (step === 0) {
      copies.push(stroke);
      continue;
    }
    const angle = (2 * Math.PI * step) / setting.count;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    copies.push({
      ...stroke,
      center: rotatePoint(stroke.center, setting, axisIndex, cosine, sine),
      direction: stroke.direction ? rotateAbout(stroke.direction, axisIndex, cosine, sine) : undefined,
      delta: stroke.delta ? rotateAbout(stroke.delta, axisIndex, cosine, sine) : undefined,
    });
  }
  return copies;
}

/** Prepared strokes mirrored by `mirrorAxes`, then repeated around the radial axis; refuses an expansion too big to run. */
export function expandRadialStrokes(mesh, strokes, mirrorAxes, radial) {
  const setting = normalizeRadial(radial);
  const axisIndex = AXIS_INDEX[setting.axis];
  const expanded = [];
  for (const stroke of strokes) {
    const seen = new Set();
    for (const mirrored of expandSymmetryStrokes([stroke], mirrorAxes)) {
      for (const copy of radialCopies(mirrored, setting, axisIndex)) {
        const key = dabKey(copy);
        if (seen.has(key)) continue;
        seen.add(key);
        expanded.push(copy);
      }
    }
  }
  if (mesh.vertexCount * expanded.length > MAX_SCULPT_VISITS) {
    throw new RangeError(`Radial symmetry makes ${expanded.length} dabs, which would visit too many vertices. Use a lower count, fewer strokes or a coarser mesh.`);
  }
  return expanded;
}
