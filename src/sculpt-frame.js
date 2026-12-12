// A local frame for sculpt symmetry: mirror planes and the radial axis run through `origin` along the frame's own axes
// instead of the world axes. The strokes move into the frame, the world rules run there, and the copies move back.

const FRAME_FIELDS = ['origin', 'rotation', 'axes'];
const TOLERANCE = 1e-4;
const EXPECTED = '{ "origin": optional [x, y, z], and one of "rotation": a unit quaternion [x, y, z, w] or "axes": three orthonormal right-handed basis vectors [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }, such as { "origin": [0, 1, 0], "rotation": [0, 0.3826834, 0, 0.9238795] }';

const isVector = (value, length) => (Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === length && Array.from(value).every(entry => Number.isFinite(entry) && Number.isFinite(Math.fround(entry)));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function axesProblem(axes) {
  if (!Array.isArray(axes) || axes.length !== 3 || !axes.every(axis => isVector(axis, 3))) return 'axes of three vectors with three finite numbers each, for example [[1, 0, 0], [0, 1, 0], [0, 0, 1]]';
  const basis = axes.map(axis => Array.from(axis));
  const unit = basis.every(axis => Math.abs(dot(axis, axis) - 1) <= TOLERANCE);
  const square = dot(basis[0], basis[1]) ** 2 + dot(basis[0], basis[2]) ** 2 + dot(basis[1], basis[2]) ** 2 <= TOLERANCE * TOLERANCE;
  if (!unit || !square) return 'axes that are unit length and at right angles to each other; normalize them or pass a "rotation" quaternion';
  const cross = [basis[0][1] * basis[1][2] - basis[0][2] * basis[1][1], basis[0][2] * basis[1][0] - basis[0][0] * basis[1][2], basis[0][0] * basis[1][1] - basis[0][1] * basis[1][0]];
  return dot(cross, basis[2]) > 0 ? null : 'right-handed axes (x cross y points along z); flip one axis';
}

/** What `frame` should look like when it is wrong, or null when it is fine. */
export function frameProblem(frame) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return `an object ${EXPECTED}`;
  const unknown = Object.keys(frame).find(key => !FRAME_FIELDS.includes(key));
  if (unknown) return `only ${FRAME_FIELDS.join(', ')}; remove "${unknown.slice(0, 32)}"`;
  if (frame.origin !== undefined && !isVector(frame.origin, 3)) return 'an origin of three finite numbers, for example [0, 1, 0]';
  if ((frame.rotation === undefined) === (frame.axes === undefined)) return `exactly one of "rotation" or "axes", for example { "rotation": [0, 0, 0, 1] }`;
  if (frame.axes !== undefined) return axesProblem(frame.axes);
  if (!isVector(frame.rotation, 4)) return 'a rotation of four finite numbers [x, y, z, w]';
  return Math.abs(Math.hypot(...frame.rotation) - 1) <= TOLERANCE ? null : 'a unit quaternion (x, y, z, w squared add up to 1); normalize it first';
}

function basisFromQuaternion([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
}

/** The validated frame as an origin and three world-space basis vectors, or null when none was given. */
export function normalizeFrame(frame) {
  if (frame === undefined || frame === null) return null;
  const problem = frameProblem(frame);
  if (problem) throw new TypeError(`Sculpt frame must be ${problem}.`);
  const axes = frame.axes ? frame.axes.map(axis => Array.from(axis)) : basisFromQuaternion(Array.from(frame.rotation));
  return { origin: frame.origin ? Array.from(frame.origin) : [0, 0, 0], axes };
}

const toLocalVector = (vector, { axes }) => axes.map(axis => dot(axis, vector));
const toWorldVector = (vector, { axes }) => [0, 1, 2].map(row => axes[0][row] * vector[0] + axes[1][row] * vector[1] + axes[2][row] * vector[2]);

function moveStroke(stroke, vectorMove, pointMove) {
  return {
    ...stroke,
    center: pointMove(stroke.center),
    direction: stroke.direction ? vectorMove(stroke.direction) : undefined,
    delta: stroke.delta ? vectorMove(stroke.delta) : undefined,
  };
}

/** Strokes expanded by `expandLocal` (mirror and radial rules) in the frame, then returned in world space. */
export function expandInFrame(strokes, frame, expandLocal) {
  const { origin } = frame;
  const intoFrame = point => toLocalVector([point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]], frame);
  const outOfFrame = point => toWorldVector(point, frame).map((value, axis) => value + origin[axis]);
  const local = strokes.map(stroke => moveStroke(stroke, vector => toLocalVector(vector, frame), intoFrame));
  return expandLocal(local).map(stroke => moveStroke(stroke, vector => toWorldVector(vector, frame), outOfFrame));
}
