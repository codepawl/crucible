import { GENERIC_JOINT_AXES } from './physics-joint-axes.js';
import { rotateByQuaternion } from './physics-values.js';

export const DEFAULT_MARGINAL_FACTOR = 1.5;
const MAX_MARGINAL_FACTOR = 100;
// A Float32 maxForce can land a hair under the exact load, so a ratio this close to 1 counts as 1.
const RATIO_TOLERANCE = 1e-6;
const NEGATIVE_X_SNAP = 2e-7;
const GENERIC_AXIS_VECTORS = Object.freeze({ X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] });

const toQuaternion = ([x, y, z, w]) => ({ x, y, z, w });
const add = (first, second) => [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
const scale = (vector, factor) => [vector[0] * factor, vector[1] * factor, vector[2] * factor];
const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
const cross = (first, second) => [
  first[1] * second[2] - first[2] * second[1],
  first[2] * second[0] - first[0] * second[2],
  first[0] * second[1] - first[1] * second[0],
];

/** Read and check the options that belong to the preflight; the rest go to the physics scene checks. */
export function splitPreflightOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`preflightPhysicsMotors options must be an object, got ${JSON.stringify(options)}; pass {} or { marginalFactor: 1.5 }`);
  }
  const { marginalFactor = DEFAULT_MARGINAL_FACTOR, ...sceneOptions } = options;
  if (typeof marginalFactor !== 'number' || !Number.isFinite(marginalFactor) || marginalFactor <= 1 || marginalFactor > MAX_MARGINAL_FACTOR) {
    throw new RangeError(`marginalFactor must be a number above 1 and at most ${MAX_MARGINAL_FACTOR}, got ${String(marginalFactor)}; pass marginalFactor: 1.5`);
  }
  return { marginalFactor, sceneOptions };
}

// The mass centre of one collider in its own frame: a cone's sits a quarter of its height above the base, and a hull's is
// estimated at the middle of its bounding box (exact when the points are symmetric about it).
function colliderMassCenter(collider) {
  if (collider.shape === 'cone') return [0, -collider.halfHeight / 2, 0];
  if (collider.shape !== 'convexHull') return [0, 0, 0];
  const lowest = [Infinity, Infinity, Infinity];
  const highest = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < collider.points.length; index++) {
    const axis = index % 3;
    lowest[axis] = Math.min(lowest[axis], collider.points[index]);
    highest[axis] = Math.max(highest[axis], collider.points[index]);
  }
  return [0, 1, 2].map(axis => (lowest[axis] + highest[axis]) / 2);
}

function colliderCenterInBody(collider) {
  const offset = rotateByQuaternion(colliderMassCenter(collider), toQuaternion(collider.rotation));
  return add(collider.translation, offset);
}

function bodyCenters(prepared) {
  const weighted = prepared.bodies.map(() => ({ mass: 0, moment: [0, 0, 0], approximate: false }));
  for (const collider of prepared.colliders) {
    if (collider.shape === 'trimesh') continue;
    const entry = weighted[collider.body];
    entry.mass += collider.effectiveMass;
    entry.moment = add(entry.moment, scale(colliderCenterInBody(collider), collider.effectiveMass));
    if (collider.shape === 'convexHull') entry.approximate = true;
  }
  return prepared.bodies.map((body, index) => {
    const { mass, moment, approximate } = weighted[index];
    const localCenter = mass > 0 ? scale(moment, 1 / mass) : [0, 0, 0];
    const center = add(body.translation, rotateByQuaternion(localCenter, toQuaternion(body.rotation)));
    return { mass: body.type === 'dynamic' && body.enabled ? mass * body.gravityScale : 0, center, approximate };
  });
}

function jointNeighbours(prepared) {
  const neighbours = prepared.bodies.map(() => []);
  prepared.joints.forEach((joint, index) => {
    neighbours[joint.bodyA].push({ body: joint.bodyB, joint: index });
    neighbours[joint.bodyB].push({ body: joint.bodyA, joint: index });
  });
  return neighbours;
}

/** The bodies hanging on the moving side (body B) of one joint, and whether other joints loop back to body A. */
function movingSide(prepared, neighbours, jointIndex) {
  const { bodyA, bodyB } = prepared.joints[jointIndex];
  const isFree = index => prepared.bodies[index].type === 'dynamic' && prepared.bodies[index].enabled;
  if (!isFree(bodyB)) return { bodies: [], closedLoop: false };
  const seen = new Set([bodyB]);
  const queue = [bodyB];
  let closedLoop = false;
  for (let next = 0; next < queue.length; next++) {
    for (const edge of neighbours[queue[next]]) {
      if (edge.joint === jointIndex) continue;
      if (edge.body === bodyA) {
        closedLoop = true;
        continue;
      }
      if (seen.has(edge.body) || !isFree(edge.body)) continue;
      seen.add(edge.body);
      queue.push(edge.body);
    }
  }
  return { bodies: [...seen].sort((first, second) => first - second), closedLoop };
}

// Shortest turn from +X to the joint axis, the frame the solver builds around a generic joint's axis. The solver reads the
// axis as Float32 and turns it a half turn once it sits within 3 Float32 steps of -X (measured: a Y offset of 0.0006 gives
// the half turn and 0.0007 the shortest turn), so this does the same instead of dividing a cancelled number.
function jointFrameAxis(axis, letter) {
  const unit = GENERIC_AXIS_VECTORS[letter];
  const alignment = dot([1, 0, 0], axis);
  if (alignment < -1 + NEGATIVE_X_SNAP) return [-unit[0], unit[1], -unit[2]];
  const turnAxis = cross([1, 0, 0], axis);
  const half = { x: turnAxis[0], y: turnAxis[1], z: turnAxis[2], w: 1 + alignment };
  const length = Math.hypot(half.x, half.y, half.z, half.w);
  return rotateByQuaternion(unit, { x: half.x / length, y: half.y / length, z: half.z / length, w: half.w / length });
}

function motorEntries(joint) {
  if (joint.type === 'revolute' || joint.type === 'spherical') {
    return joint.motor ? [{ axisName: 'axis', kind: 'angular', drive: 'motor', motor: joint.motor, axis: joint.axis }] : [];
  }
  if (joint.type === 'prismatic') {
    return joint.motor ? [{ axisName: 'axis', kind: 'linear', drive: 'motor', motor: joint.motor, axis: joint.axis }] : [];
  }
  const entries = [];
  for (const control of joint.axisControls ?? []) {
    if (!control.motor && !control.spring) continue;
    const letter = control.axis.slice(3);
    entries.push({
      axisName: control.axis,
      kind: control.axis.startsWith('lin') ? 'linear' : 'angular',
      drive: control.motor ? 'motor' : 'spring',
      motor: control.motor,
      axis: jointFrameAxis(joint.axis, letter),
    });
  }
  return entries.sort((first, second) => GENERIC_JOINT_AXES.indexOf(first.axisName) - GENERIC_JOINT_AXES.indexOf(second.axisName));
}

function gravityLoad(prepared, centers, side, entry, joint) {
  const rotation = toQuaternion(prepared.bodies[joint.bodyA].rotation);
  const worldAxis = rotateByQuaternion(entry.axis, rotation);
  const anchor = add(prepared.bodies[joint.bodyA].translation, rotateByQuaternion(joint.anchorA, rotation));
  let force = [0, 0, 0];
  let torque = [0, 0, 0];
  for (const index of side.bodies) {
    const weight = scale(prepared.gravity, centers[index].mass);
    force = add(force, weight);
    torque = add(torque, cross([centers[index].center[0] - anchor[0], centers[index].center[1] - anchor[1], centers[index].center[2] - anchor[2]], weight));
  }
  return Math.abs(dot(entry.kind === 'linear' ? force : torque, worldAxis));
}

function verdictFor(load, limit, marginalFactor) {
  if (load === 0) return { ratio: null, verdict: 'ok' };
  const ratio = limit / load;
  if (ratio < 1 - RATIO_TOLERANCE) return { ratio, verdict: 'stalls' };
  return { ratio, verdict: ratio < marginalFactor ? 'marginal' : 'ok' };
}

function describeMotor(prepared, centers, side, joint, entry, marginalFactor) {
  const report = {
    joint: joint.name,
    type: joint.type,
    axis: entry.axisName,
    kind: entry.kind,
    drive: entry.drive,
    unit: entry.kind === 'linear' ? 'N' : 'N m',
    mode: entry.motor ? entry.motor.mode : 'position',
    maxForce: entry.motor ? entry.motor.maxForce : null,
    zeroTarget: Boolean(entry.motor && entry.motor.mode === 'velocity' && entry.motor.target === 0),
    movingBodies: side.bodies.map(index => prepared.bodies[index].name),
    closedLoop: side.closedLoop,
    approximateMass: side.bodies.some(index => centers[index].approximate),
    load: 0,
    ratio: null,
    verdict: 'immovable',
  };
  if (side.bodies.length === 0) return report;
  report.load = gravityLoad(prepared, centers, side, entry, joint);
  if (entry.drive === 'spring') return { ...report, verdict: 'unlimited' };
  return { ...report, ...verdictFor(report.load, entry.motor.maxForce, marginalFactor) };
}

/**
 * Check every joint motor of a prepared physics scene against the gravity load of the bodies it moves at the starting pose.
 * Body B of a joint is the moving side. No simulation runs; the same scene gives the same report.
 */
export function preflightPreparedMotors(prepared, marginalFactor) {
  const centers = bodyCenters(prepared);
  const neighbours = jointNeighbours(prepared);
  const motors = [];
  prepared.joints.forEach((joint, index) => {
    const entries = motorEntries(joint);
    if (!entries.length) return;
    const side = movingSide(prepared, neighbours, index);
    for (const entry of entries) motors.push(describeMotor(prepared, centers, side, joint, entry, marginalFactor));
  });
  return { marginalFactor, motors };
}
