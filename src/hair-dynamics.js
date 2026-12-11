// Strand dynamics: position based dynamics for hair strands. Each strand is a chain of points whose root follows a
// (possibly moving) root transform. Segments keep their groomed length, bending stiffness pulls the points toward the
// groomed shape, gravity and force fields accelerate them and colliders push them out. Fixed substeps, fixed order
// and no random numbers, so the same inputs give the same bytes.

import { pushOutOfMesh } from './cloth-options.js';
import { evaluateForceFields, normalizeForceFields } from './force-fields.js';

export const STRAND_DYNAMICS_LIMITS = Object.freeze({
  maxStrands: 16384,
  minPointsPerStrand: 2,
  maxPointsPerStrand: 64,
  maxColliders: 16,
  maxSubsteps: 32,
  maxIterations: 32,
  maxStepSeconds: 0.1,
  maxBakeFrames: 3600,
  maxBakedPoints: 2000000,
});

const COLLIDER_ALIASES = Object.freeze({ sphere: 'ball' });
const COLLIDER_KINDS = Object.freeze(['ball', 'capsule', 'mesh']);
const DEFAULT_GRAVITY = Object.freeze([0, -9.81, 0]);
const STIFFNESS_RATE = 120;

export function checkedRange(value, label, minimum, maximum) {
  if (typeof value !== 'number' || !(value >= minimum && value <= maximum)) {
    throw new RangeError(`${label} must be a number from ${minimum} to ${maximum}; found ${value}.`);
  }
  return value;
}

export function checkedWhole(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be a whole number from ${minimum} to ${maximum}; found ${value}.`);
  }
  return value;
}

function checkedVector(value, label) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) {
    throw new TypeError(`${label} must be 3 numbers [x, y, z].`);
  }
  if (value.length !== 3 || !Array.prototype.every.call(value, Number.isFinite)) {
    throw new RangeError(`${label} must be 3 finite numbers [x, y, z].`);
  }
  return [value[0], value[1], value[2]];
}

function normalizeStrands(strands) {
  if (!Array.isArray(strands) || strands.length < 1 || strands.length > STRAND_DYNAMICS_LIMITS.maxStrands) {
    throw new RangeError(`Strands must be a list of 1 to ${STRAND_DYNAMICS_LIMITS.maxStrands} polylines (root point first, each point [x, y, z]); found ${Array.isArray(strands) ? strands.length : typeof strands}.`);
  }
  const starts = new Int32Array(strands.length + 1);
  strands.forEach((polyline, index) => {
    const count = Array.isArray(polyline) ? polyline.length : -1;
    if (count < STRAND_DYNAMICS_LIMITS.minPointsPerStrand || count > STRAND_DYNAMICS_LIMITS.maxPointsPerStrand) {
      throw new RangeError(`Strand ${index} must have ${STRAND_DYNAMICS_LIMITS.minPointsPerStrand} to ${STRAND_DYNAMICS_LIMITS.maxPointsPerStrand} points (root first); found ${count}.`);
    }
    starts[index + 1] = starts[index] + count;
  });
  const rest = new Float64Array(starts[strands.length] * 3);
  strands.forEach((polyline, index) => {
    polyline.forEach((point, pointIndex) => {
      checkedVector(point, `Strand ${index} point ${pointIndex}`);
      rest.set(point, (starts[index] + pointIndex) * 3);
    });
  });
  return { starts, rest };
}

function normalizeCollider(collider, index) {
  const name = `Strand collider ${index + 1}`;
  if (collider === null || typeof collider !== 'object') {
    throw new TypeError(`${name} must be an object such as { kind: 'ball', center, radius }.`);
  }
  const kind = COLLIDER_ALIASES[collider.kind] ?? collider.kind;
  if (!COLLIDER_KINDS.includes(kind)) {
    throw new RangeError(`${name} kind must be one of ball (or sphere), capsule or mesh; found ${collider.kind}.`);
  }
  if (kind === 'ball') {
    checkedVector(collider.center, `${name} center`);
    checkedRange(collider.radius, `${name} radius`, 0, 1000);
  } else if (kind === 'capsule') {
    checkedVector(collider.start, `${name} start`);
    checkedVector(collider.end, `${name} end`);
    checkedRange(collider.radius, `${name} radius`, 0, 1000);
  } else if (!collider.grid) {
    throw new TypeError(`${name} of kind 'mesh' must come from createMeshCollider(positions, triangles) in cloth-options.js.`);
  }
  return kind === collider.kind ? collider : { ...collider, kind };
}

function normalizeColliders(colliders) {
  if (!Array.isArray(colliders) || colliders.length > STRAND_DYNAMICS_LIMITS.maxColliders) {
    throw new RangeError(`Strand colliders must be a list of at most ${STRAND_DYNAMICS_LIMITS.maxColliders} ball, capsule or mesh colliders.`);
  }
  return colliders.map(normalizeCollider);
}

function normalizeRootMotion(rootMotion) {
  if (rootMotion !== undefined && typeof rootMotion !== 'function') {
    throw new TypeError('Strand rootMotion must be a function (seconds) => { position: [x, y, z], rotation: [x, y, z, w] } (rotation is optional).');
  }
  return rootMotion ?? null;
}

/** Validate dynamics options into plain bounded values. Every default is listed in docs/physics.md. */
export function normalizeStrandOptions(options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('Strand options must be an object.');
  }
  return {
    gravity: checkedVector(options.gravity ?? DEFAULT_GRAVITY, 'Strand gravity'),
    damping: checkedRange(options.damping ?? 2, 'Strand damping (1/s)', 0, 1000),
    stiffness: checkedRange(options.stiffness ?? 0, 'Strand stiffness (0 rope, 1 stiff)', 0, 1),
    friction: checkedRange(options.friction ?? 0, 'Strand friction', 0, 1),
    strandRadius: checkedRange(options.strandRadius ?? 0.002, 'Strand strandRadius (m)', 0, 1),
    substeps: checkedWhole(options.substeps ?? 4, 'Strand substeps', 1, STRAND_DYNAMICS_LIMITS.maxSubsteps),
    iterations: checkedWhole(options.iterations ?? 6, 'Strand iterations', 1, STRAND_DYNAMICS_LIMITS.maxIterations),
    fields: normalizeForceFields(options.fields ?? [], 'Strand force fields'),
    colliders: normalizeColliders(options.colliders ?? []),
    rootMotion: normalizeRootMotion(options.rootMotion),
    rootPivot: checkedVector(options.rootPivot ?? [0, 0, 0], 'Strand rootPivot'),
  };
}

function rotateByQuaternion(rotation, x, y, z, out) {
  const [qx, qy, qz, qw] = rotation;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + qy * tz - qz * ty;
  out[1] = y + qw * ty + qz * tx - qx * tz;
  out[2] = z + qw * tz + qx * ty - qy * tx;
}

function readRootTransform(options, time) {
  if (!options.rootMotion) return { position: [0, 0, 0], rotation: null };
  const motion = options.rootMotion(time) ?? {};
  const rotation = motion.rotation === undefined ? null : checkedVector4(motion.rotation);
  return { position: checkedVector(motion.position ?? [0, 0, 0], 'Strand rootMotion position'), rotation };
}

function checkedVector4(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) {
    throw new RangeError('Strand rootMotion rotation must be a quaternion [x, y, z, w] of finite numbers.');
  }
  const length = Math.hypot(...value);
  if (length < 1e-9) {
    throw new RangeError('Strand rootMotion rotation must not be the zero quaternion; pass [0, 0, 0, 1] for no turn.');
  }
  return value.map(component => component / length);
}

function fillGoals(state, time) {
  const { options, rest, goals } = state;
  const { position, rotation } = readRootTransform(options, time);
  const pivot = options.rootPivot;
  const turned = [0, 0, 0];
  for (let offset = 0; offset < rest.length; offset += 3) {
    const x = rest[offset] - pivot[0];
    const y = rest[offset + 1] - pivot[1];
    const z = rest[offset + 2] - pivot[2];
    if (rotation) rotateByQuaternion(rotation, x, y, z, turned);
    else {
      turned[0] = x;
      turned[1] = y;
      turned[2] = z;
    }
    for (let axis = 0; axis < 3; axis++) goals[offset + axis] = turned[axis] + pivot[axis] + position[axis];
  }
}

function applyForces(state, step, time) {
  const { positions, velocities, starts, options } = state;
  const acceleration = [0, 0, 0];
  const point = [0, 0, 0];
  const velocity = [0, 0, 0];
  const keep = Math.max(0, 1 - options.damping * step);
  for (let strand = 0; strand < state.strandCount; strand++) {
    for (let index = starts[strand] + 1; index < starts[strand + 1]; index++) {
      const offset = index * 3;
      for (let axis = 0; axis < 3; axis++) {
        point[axis] = positions[offset + axis];
        velocity[axis] = velocities[offset + axis];
      }
      evaluateForceFields(options.fields, point, velocity, time, acceleration);
      for (let axis = 0; axis < 3; axis++) {
        velocities[offset + axis] = velocity[axis] * keep + (acceleration[axis] + options.gravity[axis]) * step;
        positions[offset + axis] += velocities[offset + axis] * step;
      }
    }
  }
}

function pullTowardGoals(state, step) {
  const { positions, goals, starts } = state;
  const blend = state.options.stiffness >= 1 ? 1 : 1 - Math.pow(1 - state.options.stiffness, step * STIFFNESS_RATE);
  if (blend === 0) return;
  for (let strand = 0; strand < state.strandCount; strand++) {
    for (let offset = (starts[strand] + 1) * 3; offset < starts[strand + 1] * 3; offset++) {
      positions[offset] += (goals[offset] - positions[offset]) * blend;
    }
  }
}

// Two-sided projection of every segment (the root is fixed), or with `childOnly` the exact root-to-tip pass.
function projectLengths(state, childOnly) {
  const { positions, restLengths, starts } = state;
  for (let strand = 0; strand < state.strandCount; strand++) {
    for (let index = starts[strand] + 1; index < starts[strand + 1]; index++) {
      const parent = (index - 1) * 3;
      const child = index * 3;
      const dx = positions[child] - positions[parent];
      const dy = positions[child + 1] - positions[parent + 1];
      const dz = positions[child + 2] - positions[parent + 2];
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (length < 1e-12) continue;
      const error = (length - restLengths[index]) / length;
      const parentShare = childOnly || index - 1 === starts[strand] ? 0 : 0.5;
      const childShare = 1 - parentShare;
      positions[parent] += dx * error * parentShare;
      positions[parent + 1] += dy * error * parentShare;
      positions[parent + 2] += dz * error * parentShare;
      positions[child] -= dx * error * childShare;
      positions[child + 1] -= dy * error * childShare;
      positions[child + 2] -= dz * error * childShare;
    }
  }
}

// A capsule is a ball whose centre slides to the closest point of its axis segment (a ball has start equal to end).
function pushOutOfCapsule(point, collider, thickness, normal) {
  const start = collider.start ?? collider.center;
  const end = collider.end ?? collider.center;
  const axis = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
  const lengthSquared = axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2];
  const along = (point[0] - start[0]) * axis[0] + (point[1] - start[1]) * axis[1] + (point[2] - start[2]) * axis[2];
  const fraction = lengthSquared > 0 ? Math.min(Math.max(along / lengthSquared, 0), 1) : 0;
  const reach = collider.radius + thickness;
  const offset = [0, 0, 0];
  for (let index = 0; index < 3; index++) offset[index] = point[index] - (start[index] + axis[index] * fraction);
  const distance = Math.hypot(offset[0], offset[1], offset[2]);
  if (distance >= reach) return false;
  const centre = [0, 0, 0];
  for (let index = 0; index < 3; index++) centre[index] = start[index] + axis[index] * fraction;
  normal[0] = distance > 1e-12 ? offset[0] / distance : 0;
  normal[1] = distance > 1e-12 ? offset[1] / distance : 1;
  normal[2] = distance > 1e-12 ? offset[2] / distance : 0;
  for (let index = 0; index < 3; index++) point[index] = centre[index] + normal[index] * reach;
  return true;
}

const PUSH_OUT = { ball: pushOutOfCapsule, capsule: pushOutOfCapsule, mesh: pushOutOfMesh };

// The sideways friction is the cloth solver's: the point leaves along the surface normal and loses
// `friction` of the sideways travel it made this substep.
function collide(state) {
  const { positions, previous, starts, options } = state;
  if (options.colliders.length === 0) return;
  const point = [0, 0, 0];
  const origin = [0, 0, 0];
  const normal = [0, 0, 0];
  for (let strand = 0; strand < state.strandCount; strand++) {
    for (let index = starts[strand] + 1; index < starts[strand + 1]; index++) {
      const offset = index * 3;
      for (let axis = 0; axis < 3; axis++) {
        point[axis] = positions[offset + axis];
        origin[axis] = previous[offset + axis];
      }
      for (const collider of options.colliders) {
        if (!PUSH_OUT[collider.kind](point, collider, options.strandRadius, normal, origin)) continue;
        const travel = [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
        const along = travel[0] * normal[0] + travel[1] * normal[1] + travel[2] * normal[2];
        for (let axis = 0; axis < 3; axis++) point[axis] -= (travel[axis] - along * normal[axis]) * options.friction;
      }
      for (let axis = 0; axis < 3; axis++) positions[offset + axis] = point[axis];
    }
  }
}

function substep(state, step) {
  const time = state.time + step;
  fillGoals(state, time);
  state.previous.set(state.positions);
  const { positions, previous, velocities, goals, starts } = state;
  for (let strand = 0; strand < state.strandCount; strand++) {
    const root = starts[strand] * 3;
    for (let axis = 0; axis < 3; axis++) positions[root + axis] = goals[root + axis];
  }
  applyForces(state, step, time);
  pullTowardGoals(state, step);
  for (let iteration = 0; iteration < state.options.iterations; iteration++) {
    projectLengths(state, false);
    collide(state);
  }
  projectLengths(state, true);
  for (let offset = 0; offset < positions.length; offset++) velocities[offset] = (positions[offset] - previous[offset]) / step;
  state.time = time;
}

/**
 * Create a strand simulation. `strands` is a list of polylines, root point first, each point [x, y, z] in world space:
 * the groomed rest shape, as `restControls` or a groomed `controls` list returns it. The result is the state that
 * `stepStrands` advances and `readStrands` reads. Pass `seconds` to advance it at once in steps of `stepSeconds`
 * (default 1/60).
 *
 * Options: `gravity` ([0, -9.81, 0]), `damping` (1/s, 2), `stiffness` (0 rope to 1 stiff, pulls the points toward the
 * groomed shape, 0), `friction` (0 to 1, one scalar for every collider, 0), `strandRadius` (metres kept from every
 * collider, 0.002), `substeps` (4), `iterations` (6 constraint passes a substep), `fields` (the force fields of
 * force-fields.js, wind among them), `colliders` (cloth forms: ball or sphere, capsule, or a mesh from
 * createMeshCollider) and `rootMotion` (a function of time giving `position` and an optional quaternion `rotation`
 * about `rootPivot`, which moves every root and the shape the strand is pulled toward).
 */
export function simulateStrands(strands, options = {}) {
  const { starts, rest } = normalizeStrands(strands);
  const settings = normalizeStrandOptions(options);
  const stepSeconds = options.stepSeconds === undefined ? 1 / 60 : checkedRange(options.stepSeconds, 'Strand stepSeconds', 1e-4, STRAND_DYNAMICS_LIMITS.maxStepSeconds);
  const restLengths = new Float64Array(rest.length / 3);
  for (let strand = 0; strand < starts.length - 1; strand++) {
    for (let index = starts[strand] + 1; index < starts[strand + 1]; index++) {
      restLengths[index] = Math.hypot(rest[index * 3] - rest[index * 3 - 3], rest[index * 3 + 1] - rest[index * 3 - 2], rest[index * 3 + 2] - rest[index * 3 - 1]);
    }
  }
  const state = {
    strandCount: starts.length - 1,
    starts,
    rest,
    restLengths,
    positions: new Float64Array(rest),
    previous: new Float64Array(rest.length),
    velocities: new Float64Array(rest.length),
    goals: new Float64Array(rest.length),
    options: settings,
    stepSeconds,
    time: 0,
  };
  state.positions.set(rest);
  const seconds = options.seconds === undefined ? 0 : checkedRange(options.seconds, 'Strand seconds', 0, 3600);
  for (let done = 0; done < seconds - 1e-9; done += stepSeconds) stepStrands(state, stepSeconds);
  return state;
}

/**
 * Advance the simulation by `dt` seconds (above 0, at most 0.1), as `options.substeps` equal substeps. Returns `state`.
 * `{ colliders }` as the third argument replaces the state's colliders first (same forms as the option), which is how
 * hair follows a body that moves: build the colliders at the new pose and pass them before each step.
 */
export function stepStrands(state, dt, { colliders } = {}) {
  if (!state || !state.positions || !state.options) {
    throw new TypeError('stepStrands needs the state that simulateStrands returned.');
  }
  checkedRange(dt, 'Strand step dt (seconds)', 1e-6, STRAND_DYNAMICS_LIMITS.maxStepSeconds);
  if (colliders !== undefined) state.options.colliders = normalizeColliders(colliders);
  const step = dt / state.options.substeps;
  for (let count = 0; count < state.options.substeps; count++) substep(state, step);
  return state;
}

/** The current polylines, root first, each point [x, y, z]: the same form `simulateStrands` takes. */
export function readStrands(state) {
  return Array.from({ length: state.strandCount }, (_, strand) => {
    const points = [];
    for (let index = state.starts[strand]; index < state.starts[strand + 1]; index++) {
      points.push([state.positions[index * 3], state.positions[index * 3 + 1], state.positions[index * 3 + 2]]);
    }
    return points;
  });
}

/**
 * Run the simulation for `frameCount` frames at `framesPerSecond` and return `{ frames, strandCount, pointCounts,
 * framesPerSecond }`: `frames[k]` is a Float64Array of every point (3 numbers each, strand after strand) at time
 * k / framesPerSecond, frame 0 being the input shape (`options.seconds` is ignored: a bake never pre-rolls).
 * Strands times points times frames may not pass 2,000,000.
 */
export function bakeStrands(strands, options = {}, { frameCount = 60, framesPerSecond = 30 } = {}) {
  checkedWhole(frameCount, 'Strand bake frameCount', 1, STRAND_DYNAMICS_LIMITS.maxBakeFrames);
  checkedRange(framesPerSecond, 'Strand bake framesPerSecond', 10, 240);
  const state = simulateStrands(strands, { ...options, seconds: 0 });
  const pointTotal = state.positions.length / 3;
  const bakedPoints = pointTotal * frameCount;
  if (bakedPoints > STRAND_DYNAMICS_LIMITS.maxBakedPoints) {
    const affordableFrames = Math.floor(STRAND_DYNAMICS_LIMITS.maxBakedPoints / pointTotal);
    throw new RangeError(`Baking ${state.strandCount} strands (${pointTotal} points) for ${frameCount} frames is ${bakedPoints} points; the limit is ${STRAND_DYNAMICS_LIMITS.maxBakedPoints}. Lower frameCount to ${affordableFrames} or fewer, or bake fewer strands.`);
  }
  const frames = [new Float64Array(state.positions)];
  for (let frame = 1; frame < frameCount; frame++) {
    stepStrands(state, 1 / framesPerSecond);
    frames.push(new Float64Array(state.positions));
  }
  const pointCounts = Array.from({ length: state.strandCount }, (_, strand) => state.starts[strand + 1] - state.starts[strand]);
  return { frames, strandCount: state.strandCount, pointCounts, framesPerSecond };
}
