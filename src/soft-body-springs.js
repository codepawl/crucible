// Spring mesh soft body: every mesh edge is a spring (optionally every pair of triangles across an edge gets a bending
// spring), solved with extended position based dynamics so a stiff spring cannot blow up at any step. A goal pulls
// each vertex toward a rest or animated target, and plasticity lets a spring's rest length creep toward its current
// length. Fixed substeps and fixed-order sums, no random numbers: the same input gives the same bytes.
import { collide, CLOTH_COLLIDER_KINDS } from './cloth.js';

export const SPRING_SOFT_BODY_LIMITS = Object.freeze({
  maxVertices: 5000,
  maxSprings: 60000,
  maxSteps: 100000,
  maxStepSeconds: 1,
  substeps: 16,
  iterations: 1,
  maxSubsteps: 64,
  maxIterations: 32,
  maxStretch: 3,
  // The rest length of a plastic spring never falls under this share of its first length.
  minimumRestShare: 0.05,
});

const DEFAULT_GRAVITY = Object.freeze([0, -9.81, 0]);
const TINY = 1e-12;

function checkNumber(value, field, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`Spring soft body ${field} must be a number from ${minimum} to ${maximum}; found ${value}.`);
  }
  return value;
}

function checkWholeNumber(value, field, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`Spring soft body ${field} must be a whole number from ${minimum} to ${maximum}; found ${value}.`);
  }
  return value;
}

function checkPerVertex(values, field, vertexCount, minimum, maximum) {
  if (values === undefined) return null;
  if (!values || values.length !== vertexCount) {
    throw new RangeError(`Spring soft body ${field} needs one number per vertex (${vertexCount}); found ${values?.length ?? 'none'}.`);
  }
  const copy = new Float64Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    copy[vertex] = checkNumber(values[vertex], `${field}[${vertex}]`, minimum, maximum);
  }
  return copy;
}

function checkMesh(positions, triangles) {
  if (!positions || positions.length % 3 !== 0 || positions.length === 0) {
    throw new RangeError('Spring soft body positions must be a flat list of x, y, z numbers, three per vertex.');
  }
  const vertexCount = positions.length / 3;
  if (vertexCount > SPRING_SOFT_BODY_LIMITS.maxVertices) {
    throw new RangeError(`Spring soft body has ${vertexCount} vertices; the limit is ${SPRING_SOFT_BODY_LIMITS.maxVertices}. Use a coarser mesh.`);
  }
  for (let index = 0; index < positions.length; index++) {
    if (!Number.isFinite(positions[index])) throw new RangeError(`Spring soft body positions[${index}] is not a finite number.`);
  }
  if (!triangles || triangles.length % 3 !== 0) {
    throw new RangeError('Spring soft body triangles must be a flat list of vertex numbers, three per triangle.');
  }
  for (let corner = 0; corner < triangles.length; corner++) {
    const vertex = triangles[corner];
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) {
      throw new RangeError(`Spring soft body triangle corner ${corner} names vertex ${vertex}, but there are ${vertexCount} vertices (0 to ${vertexCount - 1}).`);
    }
  }
  return vertexCount;
}

/** Edge springs as [first, second] pairs in order of first appearance, plus the opposite-vertex pair of every edge shared by two triangles. */
function collectLinks(triangles, includeBending) {
  const edges = new Map();
  const edgeList = [];
  for (let corner = 0; corner < triangles.length; corner += 3) {
    for (let side = 0; side < 3; side++) {
      const first = triangles[corner + side];
      const second = triangles[corner + (side + 1) % 3];
      if (first === second) continue;
      const low = Math.min(first, second);
      const high = Math.max(first, second);
      const key = `${low}:${high}`;
      let entry = edges.get(key);
      if (!entry) {
        entry = { low, high, opposites: [] };
        edges.set(key, entry);
        edgeList.push(entry);
      }
      entry.opposites.push(triangles[corner + (side + 2) % 3]);
    }
  }
  const bending = [];
  if (includeBending) {
    for (const entry of edgeList) {
      if (entry.opposites.length === 2 && entry.opposites[0] !== entry.opposites[1]) {
        bending.push([Math.min(...entry.opposites), Math.max(...entry.opposites)]);
      }
    }
  }
  return { edges: edgeList.map(entry => [entry.low, entry.high]), bending };
}

function distanceBetween(positions, first, second) {
  return Math.hypot(positions[first * 3] - positions[second * 3], positions[first * 3 + 1] - positions[second * 3 + 1], positions[first * 3 + 2] - positions[second * 3 + 2]);
}

function readOptions(options, vertexCount, linkCount) {
  const gravity = options.gravity ?? DEFAULT_GRAVITY;
  if (!Array.isArray(gravity) || gravity.length !== 3 || !gravity.every(Number.isFinite)) {
    throw new RangeError('Spring soft body gravity must be [x, y, z] numbers in m/s2, such as [0, -9.81, 0].');
  }
  const colliders = options.colliders ?? [];
  checkColliders(colliders);
  const masses = checkPerVertex(options.masses, 'masses', vertexCount, 1e-6, 1e6);
  const pinned = new Uint8Array(vertexCount);
  for (const vertex of options.pinned ?? []) {
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) {
      throw new RangeError(`Spring soft body pinned vertex ${vertex} does not exist; there are ${vertexCount}.`);
    }
    pinned[vertex] = 1;
  }
  const settings = {
    gravity,
    colliders,
    masses,
    pinned,
    mass: checkNumber(options.mass ?? 1, 'mass', 1e-6, 1e6),
    stiffness: checkNumber(options.stiffness ?? 1000, 'stiffness', 0, 1e7),
    damping: checkNumber(options.damping ?? 10, 'damping', 0, 1e4),
    bendStiffness: checkNumber(options.bendStiffness ?? 0, 'bendStiffness', 0, 1e7),
    goal: checkNumber(options.goal ?? 0, 'goal', 0, 1),
    goalStiffness: checkNumber(options.goalStiffness ?? 2000, 'goalStiffness', 0, 1e7),
    goalDamping: checkNumber(options.goalDamping ?? 10, 'goalDamping', 0, 1e4),
    goalWeights: checkPerVertex(options.goalWeights, 'goalWeights', vertexCount, 0, 1),
    plasticity: checkNumber(options.plasticity ?? 0, 'plasticity', 0, 1),
    yield: checkNumber(options.yield ?? 0.1, 'yield', 0, 10),
    friction: checkNumber(options.friction ?? 0.3, 'friction', 0, 1),
    thickness: checkNumber(options.thickness ?? 0.01, 'thickness', 0, 0.5),
    maxStretch: checkNumber(options.maxStretch ?? SPRING_SOFT_BODY_LIMITS.maxStretch, 'maxStretch', 1, 100),
    substeps: checkWholeNumber(options.substeps ?? SPRING_SOFT_BODY_LIMITS.substeps, 'substeps', 1, SPRING_SOFT_BODY_LIMITS.maxSubsteps),
    iterations: checkWholeNumber(options.iterations ?? SPRING_SOFT_BODY_LIMITS.iterations, 'iterations', 1, SPRING_SOFT_BODY_LIMITS.maxIterations),
  };
  if (linkCount > SPRING_SOFT_BODY_LIMITS.maxSprings) {
    throw new RangeError(`Spring soft body has ${linkCount} springs; the limit is ${SPRING_SOFT_BODY_LIMITS.maxSprings}. Use a coarser mesh or set bendStiffness to 0.`);
  }
  return settings;
}

const COLLIDER_FIELDS = Object.freeze({
  ball: { center: 3, radius: 'number' },
  capsule: { start: 3, end: 3, radius: 'number' },
  box: { center: 3, axes: 'axes', halfExtents: 3 },
  mesh: {},
});

function isNumberList(value, length) {
  return value != null && value.length === length && Array.prototype.every.call(value, Number.isFinite);
}

function checkColliderField(collider, index, field, shape) {
  const value = collider[field];
  const where = `Spring soft body colliders[${index}] (${collider.kind}) ${field}`;
  if (shape === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${where} must be a finite number, such as 0.5; found ${value}.`);
  } else if (shape === 'axes') {
    const valid = value != null && value.length === 3 && Array.prototype.every.call(value, axis => isNumberList(axis, 3));
    if (!valid) throw new TypeError(`${where} must be three unit axes [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; found ${value}.`);
  } else if (!isNumberList(value, shape)) {
    throw new TypeError(`${where} must be [x, y, z] numbers, such as [0, 0, 0]; found ${value}.`);
  }
}

function checkColliders(colliders) {
  colliders.forEach((collider, index) => {
    if (!CLOTH_COLLIDER_KINDS.includes(collider?.kind)) {
      throw new TypeError(`Spring soft body colliders[${index}] kind must be one of ${CLOTH_COLLIDER_KINDS.join(', ')}; found ${collider?.kind}.`);
    }
    for (const [field, shape] of Object.entries(COLLIDER_FIELDS[collider.kind])) {
      checkColliderField(collider, index, field, shape);
    }
  });
}

function checkTargets(targets, vertexCount) {
  if (!targets || targets.length !== vertexCount * 3 || !Array.prototype.every.call(targets, Number.isFinite)) {
    throw new RangeError(`Spring soft body goalTargets needs ${vertexCount * 3} finite numbers (x, y, z per vertex); found ${targets?.length ?? 'none'}.`);
  }
}

/**
 * A soft body made of springs. `positions` (3 numbers a vertex) and `triangles` give the rest shape; neither is changed.
 * Options: stiffness (N/m, default 1000) and damping (N s/m, default 10) of every edge spring; bendStiffness (N/m, default
 * 0 = no bending springs) for a spring across every pair of triangles that share an edge; mass (kg per vertex, default 1)
 * or masses (one per vertex); pinned (vertex numbers that never move); gravity (default [0, -9.81, 0]); goal (0 to 1,
 * default 0) with goalStiffness (N/m at goal 1, default 2000), goalDamping (default 10) and goalWeights (one 0 to 1 per
 * vertex, such as a vertex group) pull each vertex toward its target (the rest position, or `goalTargets` of a step);
 * plasticity (0 to 1, default 0) is the share of a spring's stretch beyond `yield` (a fraction of its rest length,
 * default 0.1) that becomes its new rest length each step, kept from 0.05 to `maxStretch` (1 to 100, default 3) times its first
 * length; substeps (1 to 64, default 16) and iterations (1 to 32, default 1) of the solver, where more substeps hold stiff or long
 * chains closer to their analytic extension; colliders (the kinds `createCloth` accepts), friction and thickness.
 * Returns { positions (Float32Array), step(deltaSeconds, { colliders, goalTargets }), pin(vertex, position), unpin(vertex),
 * restLengths(), energy(), vertexCount, springCount, bendSpringCount }.
 */
export function createSpringSoftBody(positions, triangles, options = {}) {
  const vertexCount = checkMesh(positions, triangles);
  const links = collectLinks(triangles, (options.bendStiffness ?? 0) > 0);
  const springCount = links.edges.length + links.bending.length;
  const settings = readOptions(options, vertexCount, springCount);
  const { substeps, iterations } = settings;
  const ends = Uint32Array.from([...links.edges, ...links.bending].flat());
  const springStiffness = new Float64Array(springCount);
  const restLengths = new Float64Array(springCount);
  const firstLengths = new Float64Array(springCount);
  for (let spring = 0; spring < springCount; spring++) {
    springStiffness[spring] = spring < links.edges.length ? settings.stiffness : settings.bendStiffness;
    restLengths[spring] = distanceBetween(positions, ends[spring * 2], ends[spring * 2 + 1]);
    firstLengths[spring] = restLengths[spring];
  }
  const inverseMasses = new Float64Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    inverseMasses[vertex] = settings.pinned[vertex] ? 0 : 1 / (settings.masses?.[vertex] ?? settings.mass);
  }
  const goalStrengths = new Float64Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    goalStrengths[vertex] = settings.goal * (settings.goalWeights?.[vertex] ?? 1);
  }
  const restPositions = Float64Array.from(positions);
  const state = {
    positions: Float64Array.from(positions),
    velocities: new Float64Array(positions.length),
    inverseMasses,
    particleCount: vertexCount,
  };
  const previous = new Float64Array(positions.length);
  const springLambda = new Float64Array(springCount);
  const goalLambda = new Float64Array(vertexCount);
  const publicPositions = Float32Array.from(positions);
  let stepsDone = 0;
  let lastTargets = restPositions;

  function solveSprings(compliance) {
    for (let spring = 0; spring < springCount; spring++) {
      if (springStiffness[spring] === 0) continue;
      const first = ends[spring * 2];
      const second = ends[spring * 2 + 1];
      const weightSum = inverseMasses[first] + inverseMasses[second];
      if (weightSum === 0) continue;
      const dx = state.positions[first * 3] - state.positions[second * 3];
      const dy = state.positions[first * 3 + 1] - state.positions[second * 3 + 1];
      const dz = state.positions[first * 3 + 2] - state.positions[second * 3 + 2];
      const length = Math.hypot(dx, dy, dz);
      if (length < TINY) continue;
      const alpha = compliance / springStiffness[spring];
      const change = (-(length - restLengths[spring]) - alpha * springLambda[spring]) / (weightSum + alpha);
      springLambda[spring] += change;
      const scale = change / length;
      state.positions[first * 3] += dx * scale * inverseMasses[first];
      state.positions[first * 3 + 1] += dy * scale * inverseMasses[first];
      state.positions[first * 3 + 2] += dz * scale * inverseMasses[first];
      state.positions[second * 3] -= dx * scale * inverseMasses[second];
      state.positions[second * 3 + 1] -= dy * scale * inverseMasses[second];
      state.positions[second * 3 + 2] -= dz * scale * inverseMasses[second];
    }
  }

  function solveGoals(compliance, targets) {
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      if (goalStrengths[vertex] === 0 || inverseMasses[vertex] === 0) continue;
      const offset = vertex * 3;
      const dx = state.positions[offset] - targets[offset];
      const dy = state.positions[offset + 1] - targets[offset + 1];
      const dz = state.positions[offset + 2] - targets[offset + 2];
      const distance = Math.hypot(dx, dy, dz);
      if (distance < TINY) continue;
      const alpha = compliance / (settings.goalStiffness * goalStrengths[vertex]);
      const change = (-distance - alpha * goalLambda[vertex]) / (inverseMasses[vertex] + alpha);
      goalLambda[vertex] += change;
      const scale = change / distance * inverseMasses[vertex];
      state.positions[offset] += dx * scale;
      state.positions[offset + 1] += dy * scale;
      state.positions[offset + 2] += dz * scale;
    }
  }

  // Removes the share of the relative speed along each spring that its damping can take in one substep.
  function dampSprings(substepSeconds) {
    for (let spring = 0; spring < springCount; spring++) {
      const first = ends[spring * 2];
      const second = ends[spring * 2 + 1];
      const weightSum = inverseMasses[first] + inverseMasses[second];
      if (weightSum === 0 || springStiffness[spring] === 0) continue;
      const dx = state.positions[first * 3] - state.positions[second * 3];
      const dy = state.positions[first * 3 + 1] - state.positions[second * 3 + 1];
      const dz = state.positions[first * 3 + 2] - state.positions[second * 3 + 2];
      const length = Math.hypot(dx, dy, dz);
      if (length < TINY) continue;
      const along = ((state.velocities[first * 3] - state.velocities[second * 3]) * dx
        + (state.velocities[first * 3 + 1] - state.velocities[second * 3 + 1]) * dy
        + (state.velocities[first * 3 + 2] - state.velocities[second * 3 + 2]) * dz) / length;
      const share = Math.min(1, settings.damping * substepSeconds * weightSum);
      const impulse = -along * share / weightSum / length;
      state.velocities[first * 3] += dx * impulse * inverseMasses[first];
      state.velocities[first * 3 + 1] += dy * impulse * inverseMasses[first];
      state.velocities[first * 3 + 2] += dz * impulse * inverseMasses[first];
      state.velocities[second * 3] -= dx * impulse * inverseMasses[second];
      state.velocities[second * 3 + 1] -= dy * impulse * inverseMasses[second];
      state.velocities[second * 3 + 2] -= dz * impulse * inverseMasses[second];
    }
  }

  function dampGoals(substepSeconds) {
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      if (goalStrengths[vertex] === 0 || inverseMasses[vertex] === 0) continue;
      const keep = 1 - Math.min(1, settings.goalDamping * goalStrengths[vertex] * substepSeconds * inverseMasses[vertex]);
      for (let axis = 0; axis < 3; axis++) state.velocities[vertex * 3 + axis] *= keep;
    }
  }

  // A spring stretched or squeezed past `yield` keeps `plasticity` of the excess as its new rest length.
  function creep() {
    const floorShare = SPRING_SOFT_BODY_LIMITS.minimumRestShare;
    for (let spring = 0; spring < springCount; spring++) {
      const length = distanceBetween(state.positions, ends[spring * 2], ends[spring * 2 + 1]);
      const band = settings.yield * restLengths[spring];
      const excess = length - restLengths[spring];
      if (excess > band) restLengths[spring] += settings.plasticity * (excess - band);
      else if (excess < -band) restLengths[spring] += settings.plasticity * (excess + band);
      restLengths[spring] = Math.min(Math.max(restLengths[spring], firstLengths[spring] * floorShare), firstLengths[spring] * settings.maxStretch);
    }
  }

  function step(deltaSeconds, frame = {}) {
    checkNumber(deltaSeconds, 'step deltaSeconds', 0, SPRING_SOFT_BODY_LIMITS.maxStepSeconds);
    if (deltaSeconds === 0) return;
    if (stepsDone >= SPRING_SOFT_BODY_LIMITS.maxSteps) {
      throw new RangeError(`Spring soft body has taken ${stepsDone} steps; the limit is ${SPRING_SOFT_BODY_LIMITS.maxSteps}. Make a new body to go on.`);
    }
    const colliders = frame.colliders ?? settings.colliders;
    checkColliders(colliders);
    if (frame.goalTargets !== undefined) checkTargets(frame.goalTargets, vertexCount);
    const targets = frame.goalTargets ?? restPositions;
    lastTargets = targets;
    const substepSeconds = deltaSeconds / substeps;
    const compliance = 1 / (substepSeconds * substepSeconds);
    for (let substep = 0; substep < substeps; substep++) {
      previous.set(state.positions);
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        if (inverseMasses[vertex] === 0) continue;
        for (let axis = 0; axis < 3; axis++) {
          const index = vertex * 3 + axis;
          state.velocities[index] += settings.gravity[axis] * substepSeconds;
          state.positions[index] += state.velocities[index] * substepSeconds;
        }
      }
      springLambda.fill(0);
      goalLambda.fill(0);
      for (let iteration = 0; iteration < iterations; iteration++) {
        solveSprings(compliance);
        solveGoals(compliance, targets);
        if (colliders.length > 0) collide(state, previous, colliders, settings.thickness, settings.friction, null, 0);
      }
      for (let index = 0; index < state.positions.length; index++) {
        state.velocities[index] = (state.positions[index] - previous[index]) / substepSeconds;
      }
      dampSprings(substepSeconds);
      dampGoals(substepSeconds);
    }
    if (settings.plasticity > 0) creep();
    if (!state.positions.every(Number.isFinite)) {
      throw new RangeError('Spring soft body became unstable (non-finite positions). Lower stiffness or check the colliders and goalTargets.');
    }
    stepsDone++;
    publicPositions.set(state.positions);
  }

  function checkVertex(vertex) {
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) {
      throw new RangeError(`Spring soft body vertex ${vertex} does not exist; there are ${vertexCount}.`);
    }
  }

  return {
    positions: publicPositions,
    vertexCount,
    springCount,
    bendSpringCount: links.bending.length,
    step,
    /** Holds a vertex at `position` (default: where it is) and stops it. */
    pin(vertex, position) {
      checkVertex(vertex);
      const target = position ?? [state.positions[vertex * 3], state.positions[vertex * 3 + 1], state.positions[vertex * 3 + 2]];
      for (let axis = 0; axis < 3; axis++) {
        checkNumber(target[axis], 'pin position', -1e6, 1e6);
        state.positions[vertex * 3 + axis] = target[axis];
        state.velocities[vertex * 3 + axis] = 0;
      }
      inverseMasses[vertex] = 0;
      publicPositions.set(state.positions);
    },
    /** Lets a vertex go; it falls with the rest from standstill. */
    unpin(vertex) {
      checkVertex(vertex);
      inverseMasses[vertex] = 1 / (settings.masses?.[vertex] ?? settings.mass);
    },
    /** Current rest length of every spring (edges first, then bending springs), in metres. */
    restLengths() {
      return Float32Array.from(restLengths);
    },
    /** Kinetic, gravity, spring and goal energy in joules (the goal measured to the targets of the last step). */
    energy() {
      let total = 0;
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        const mass = settings.masses?.[vertex] ?? settings.mass;
        const offset = vertex * 3;
        total += 0.5 * mass * (state.velocities[offset] ** 2 + state.velocities[offset + 1] ** 2 + state.velocities[offset + 2] ** 2);
        total -= mass * (settings.gravity[0] * state.positions[offset] + settings.gravity[1] * state.positions[offset + 1] + settings.gravity[2] * state.positions[offset + 2]);
        const goalPull = goalStrengths[vertex] * settings.goalStiffness;
        total += 0.5 * goalPull * ((state.positions[offset] - lastTargets[offset]) ** 2
          + (state.positions[offset + 1] - lastTargets[offset + 1]) ** 2
          + (state.positions[offset + 2] - lastTargets[offset + 2]) ** 2);
      }
      for (let spring = 0; spring < springCount; spring++) {
        const stretch = distanceBetween(state.positions, ends[spring * 2], ends[spring * 2 + 1]) - restLengths[spring];
        total += 0.5 * springStiffness[spring] * stretch * stretch;
      }
      return total;
    },
  };
}
