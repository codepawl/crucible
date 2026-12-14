// Flocking boids and keyed particles, as plain library functions (loaded on demand with loadParticleBoids in src/mesh.js).
// A flock is stepped with the three classic rules plus a goal, things to avoid and a soft box. Neighbours come from a uniform grid,
// and each boid reacts to at most `maxNeighbors` others: the lowest-numbered ones within the largest radius. The grid merges its cell
// lists in index order and stops at that many, so a flock packed into one cell stays near linear and the grid gives the brute force bytes.

export const BOID_LIMITS = Object.freeze({ maxCount: 20000, maxAvoid: 64, maxStepSeconds: 0.5, maxNeighbors: 256 });
export const KEYED_LIMITS = Object.freeze({ minKeys: 2, maxKeys: 16, maxPoints: 20000 });

const DEFAULT_RULES = Object.freeze({
  separation: Object.freeze({ weight: 1.5, radius: 1 }),
  alignment: Object.freeze({ weight: 1, radius: 2 }),
  cohesion: Object.freeze({ weight: 1, radius: 2 }),
  maxSpeed: 4,
  maxForce: 8,
});
const DEFAULT_AVOID_RADIUS = 1;
const DEFAULT_MAX_NEIGHBORS = 32;
const DEFAULT_MARGIN_FRACTION = 0.15;
const CELL_OFFSET = 100000;
const CELL_SPAN = 200001;
const FORWARD_AXES = ['x', 'y', 'z'];

function requireVector(value, name) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 3 || !Array.prototype.every.call(value, Number.isFinite)) {
    throw new TypeError(`${name} needs an array of 3 finite numbers [x, y, z], got ${JSON.stringify(value)}.`);
  }
  return [value[0], value[1], value[2]];
}

function requireNumber(value, name, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  const tooLow = exclusiveMin ? value <= min : value < min;
  if (typeof value !== 'number' || !Number.isFinite(value) || tooLow || value > max) {
    throw new RangeError(`${name} needs a finite number ${exclusiveMin ? 'above' : 'from'} ${min}${max === Infinity ? '' : ` up to ${max}`}, got ${value}.`);
  }
  return value;
}

function requireBounds(bounds) {
  if (bounds === null || typeof bounds !== 'object') throw new TypeError('bounds needs { min: [x, y, z], max: [x, y, z] }.');
  const min = requireVector(bounds.min, 'bounds.min');
  const max = requireVector(bounds.max, 'bounds.max');
  for (let axis = 0; axis < 3; axis++) {
    if (!(max[axis] > min[axis])) throw new RangeError(`bounds.max[${axis}] (${max[axis]}) must be above bounds.min[${axis}] (${min[axis]}).`);
  }
  return { min, max };
}

function seededRandom(seed) {
  let state = (seed >>> 0) ^ (Math.floor(seed / 4294967296) | 0) ^ 0x9e3779b1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * A flock of `count` boids (1 to 20,000) scattered by `seed` inside `bounds` ({ min, max }) with random headings and a speed
 * from 0 to `speed` (default 1). Returns { count, positions, velocities, time } with Float64Arrays of count x 3 numbers.
 */
export function createBoids({ count, seed = 0, bounds, speed = 1 } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > BOID_LIMITS.maxCount) {
    throw new RangeError(`createBoids needs count as an integer from 1 to ${BOID_LIMITS.maxCount}, got ${count}.`);
  }
  requireNumber(seed, 'seed');
  requireNumber(speed, 'speed', { min: 0 });
  const box = requireBounds(bounds);
  const random = seededRandom(seed);
  const positions = new Float64Array(count * 3);
  const velocities = new Float64Array(count * 3);
  for (let boid = 0; boid < count; boid++) {
    for (let axis = 0; axis < 3; axis++) positions[boid * 3 + axis] = box.min[axis] + (box.max[axis] - box.min[axis]) * random();
    const heading = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
    const length = Math.hypot(...heading) || 1;
    const magnitude = speed * random();
    for (let axis = 0; axis < 3; axis++) velocities[boid * 3 + axis] = heading[axis] / length * magnitude;
  }
  return { count, positions, velocities, time: 0 };
}

function normalizeRule(input, fallback, name) {
  const rule = { ...fallback, ...(input ?? {}) };
  requireNumber(rule.weight, `rules.${name}.weight`, { min: 0 });
  requireNumber(rule.radius, `rules.${name}.radius`, { min: 0, exclusiveMin: true });
  return rule;
}

function normalizeAvoid(avoid) {
  if (avoid === undefined) return [];
  if (!Array.isArray(avoid) || avoid.length > BOID_LIMITS.maxAvoid) {
    throw new RangeError(`rules.avoid needs a list of up to ${BOID_LIMITS.maxAvoid} points [x, y, z] or spheres { point, radius }.`);
  }
  return avoid.map((entry, index) => {
    const isPoint = Array.isArray(entry) || ArrayBuffer.isView(entry);
    const point = requireVector(isPoint ? entry : entry?.point, `rules.avoid[${index}]${isPoint ? '' : '.point'}`);
    const radius = isPoint ? DEFAULT_AVOID_RADIUS : entry.radius ?? DEFAULT_AVOID_RADIUS;
    requireNumber(radius, `rules.avoid[${index}].radius`, { min: 0, exclusiveMin: true });
    return { point, radius };
  });
}

function normalizeGoal(goal) {
  if (goal === undefined) return null;
  const isPoint = Array.isArray(goal) || ArrayBuffer.isView(goal);
  const point = requireVector(isPoint ? goal : goal?.point, 'rules.goal');
  const weight = isPoint ? 1 : goal.weight ?? 1;
  requireNumber(weight, 'rules.goal.weight', { min: 0 });
  return { point, weight };
}

function normalizeContainment(bounds, containment) {
  if (bounds === undefined) return null;
  const box = requireBounds(bounds);
  const smallestExtent = Math.min(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  const margin = containment?.margin ?? smallestExtent * DEFAULT_MARGIN_FRACTION;
  const weight = containment?.weight ?? 1;
  requireNumber(margin, 'rules.containment.margin', { min: 0, exclusiveMin: true });
  requireNumber(weight, 'rules.containment.weight', { min: 0 });
  return { min: box.min, max: box.max, margin, weight };
}

function requireMaxNeighbors(value) {
  if (!Number.isInteger(value) || value < 1 || value > BOID_LIMITS.maxNeighbors) {
    throw new RangeError(`rules.maxNeighbors needs a whole number from 1 to ${BOID_LIMITS.maxNeighbors}, got ${value}.`);
  }
  return value;
}

function normalizeRules(rules = {}) {
  if (rules === null || typeof rules !== 'object') throw new TypeError('stepBoids needs rules as an object, or leave it out for the defaults.');
  const search = rules.search ?? 'grid';
  if (search !== 'grid' && search !== 'brute') throw new RangeError(`rules.search needs 'grid' or 'brute', got ${JSON.stringify(search)}.`);
  return {
    separation: normalizeRule(rules.separation, DEFAULT_RULES.separation, 'separation'),
    alignment: normalizeRule(rules.alignment, DEFAULT_RULES.alignment, 'alignment'),
    cohesion: normalizeRule(rules.cohesion, DEFAULT_RULES.cohesion, 'cohesion'),
    maxSpeed: requireNumber(rules.maxSpeed ?? DEFAULT_RULES.maxSpeed, 'rules.maxSpeed', { min: 0, exclusiveMin: true }),
    maxForce: requireNumber(rules.maxForce ?? DEFAULT_RULES.maxForce, 'rules.maxForce', { min: 0, exclusiveMin: true }),
    maxNeighbors: requireMaxNeighbors(rules.maxNeighbors ?? DEFAULT_MAX_NEIGHBORS),
    goal: normalizeGoal(rules.goal),
    avoid: normalizeAvoid(rules.avoid),
    containment: normalizeContainment(rules.bounds, rules.containment),
    search,
  };
}

function requireState(state) {
  const valid = state && Number.isInteger(state.count) && state.count >= 1 && state.count <= BOID_LIMITS.maxCount
    && state.positions?.length === state.count * 3 && state.velocities?.length === state.count * 3;
  if (!valid) throw new TypeError('stepBoids needs a state from createBoids or stepBoids: { count, positions, velocities } with count x 3 numbers each.');
  requireFiniteValues(state.positions, 'positions');
  requireFiniteValues(state.velocities, 'velocities');
}

function requireFiniteValues(values, name) {
  for (let index = 0; index < values.length; index++) {
    if (!Number.isFinite(values[index])) {
      throw new RangeError(`state.${name}[${index}] (boid ${Math.floor(index / 3)}) needs a finite number, got ${values[index]}.`);
    }
  }
}

function cellKey(position, boid, cellSize) {
  const cellX = Math.max(-CELL_OFFSET, Math.min(CELL_OFFSET, Math.floor(position[boid * 3] / cellSize)));
  const cellY = Math.max(-CELL_OFFSET, Math.min(CELL_OFFSET, Math.floor(position[boid * 3 + 1] / cellSize)));
  const cellZ = Math.max(-CELL_OFFSET, Math.min(CELL_OFFSET, Math.floor(position[boid * 3 + 2] / cellSize)));
  return { cellX, cellY, cellZ };
}

function keyOf(cellX, cellY, cellZ) {
  return ((cellX + CELL_OFFSET) * CELL_SPAN + (cellY + CELL_OFFSET)) * CELL_SPAN + (cellZ + CELL_OFFSET);
}

// Cells of one boid's neighbours, each list ascending by boid index because boids are inserted in order.
function buildGrid(positions, count, cellSize) {
  const cells = new Map();
  for (let boid = 0; boid < count; boid++) {
    const { cellX, cellY, cellZ } = cellKey(positions, boid, cellSize);
    const key = keyOf(cellX, cellY, cellZ);
    const list = cells.get(key);
    if (list) list.push(boid);
    else cells.set(key, [boid]);
  }
  return cells;
}

function isNeighbour(positions, boid, other, radius) {
  if (other === boid) return false;
  const distance = Math.hypot(positions[other * 3] - positions[boid * 3], positions[other * 3 + 1] - positions[boid * 3 + 1], positions[other * 3 + 2] - positions[boid * 3 + 2]);
  return distance < radius;
}

// The neighbours of `boid`: the first `limit` other boids by index that are closer than `radius`. Merges the 27 cell lists in index
// order (each is ascending) and stops at `limit`. Cells outside the clamped range hold nothing, so they are skipped.
function gridNeighbours(cells, positions, boid, cellSize, limit, found, lists, cursors) {
  found.length = 0;
  lists.length = 0;
  const { cellX, cellY, cellZ } = cellKey(positions, boid, cellSize);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (Math.abs(cellX + dx) > CELL_OFFSET || Math.abs(cellY + dy) > CELL_OFFSET || Math.abs(cellZ + dz) > CELL_OFFSET) continue;
        const list = cells.get(keyOf(cellX + dx, cellY + dy, cellZ + dz));
        if (list) lists.push(list);
      }
    }
  }
  cursors.length = lists.length;
  cursors.fill(0);
  while (found.length < limit) {
    let best = -1;
    let bestBoid = Infinity;
    for (let which = 0; which < lists.length; which++) {
      const head = lists[which][cursors[which]];
      if (head !== undefined && head < bestBoid) {
        best = which;
        bestBoid = head;
      }
    }
    if (best < 0) return;
    cursors[best]++;
    if (isNeighbour(positions, boid, bestBoid, cellSize)) found.push(bestBoid);
  }
}

function bruteNeighbours(positions, count, boid, radius, limit, found) {
  found.length = 0;
  for (let other = 0; other < count && found.length < limit; other++) {
    if (isNeighbour(positions, boid, other, radius)) found.push(other);
  }
}

function limitLength(vector, limit) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (length <= limit || length === 0) return;
  const scale = limit / length;
  vector[0] *= scale;
  vector[1] *= scale;
  vector[2] *= scale;
}

function hashPair(low, high, salt) {
  let mixed = Math.imul(low + 1, 0x9e3779b1) ^ Math.imul(high + 1, 0x85ebca6b) ^ Math.imul(salt + 1, 0xc2b2ae35);
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 0x7feb352d);
  mixed ^= mixed >>> 15;
  mixed = Math.imul(mixed, 0x846ca68b);
  mixed ^= mixed >>> 16;
  return (mixed >>> 0) / 4294967296 * 2 - 1;
}

// For two boids at one point: a direction hashed from the pair, positive for the lower index and negated for the higher, so they part.
function coincidentDirection(boid, other, axis) {
  const low = Math.min(boid, other);
  const high = Math.max(boid, other);
  const direction = [hashPair(low, high, 0), hashPair(low, high, 1), hashPair(low, high, 2)];
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  const unit = length > 1e-9 ? direction[axis] / length : axis === 0 ? 1 : 0;
  return boid < other ? unit : -unit;
}

// Away from `from`, strongest at the point and zero at `radius`. `other` is the index of the boid at `from` (-1 for a fixed point).
function addRepulsion(force, position, boid, from, other, distance, radius, push) {
  const strength = (1 - distance / radius) * push;
  for (let axis = 0; axis < 3; axis++) {
    const away = distance > 0 ? (position[boid * 3 + axis] - from[axis]) / distance : coincidentDirection(boid, other, axis);
    force[axis] += away * strength;
  }
}

function neighbourSteering(state, boid, candidates, rules, force) {
  const { positions, velocities } = state;
  const sums = { alignCount: 0, cohereCount: 0, velocity: [0, 0, 0], centre: [0, 0, 0] };
  const separationForce = [0, 0, 0];
  for (const other of candidates) {
    if (other === boid) continue;
    const offset = [positions[other * 3] - positions[boid * 3], positions[other * 3 + 1] - positions[boid * 3 + 1], positions[other * 3 + 2] - positions[boid * 3 + 2]];
    const distance = Math.hypot(offset[0], offset[1], offset[2]);
    if (distance < rules.separation.radius && rules.separation.weight > 0) {
      addRepulsion(separationForce, positions, boid, [positions[other * 3], positions[other * 3 + 1], positions[other * 3 + 2]], other, distance, rules.separation.radius, rules.maxForce);
    }
    if (distance < rules.alignment.radius) {
      sums.alignCount++;
      for (let axis = 0; axis < 3; axis++) sums.velocity[axis] += velocities[other * 3 + axis];
    }
    if (distance < rules.cohesion.radius) {
      sums.cohereCount++;
      for (let axis = 0; axis < 3; axis++) sums.centre[axis] += positions[other * 3 + axis];
    }
  }
  for (let axis = 0; axis < 3; axis++) {
    force[axis] += separationForce[axis] * rules.separation.weight;
    if (sums.alignCount > 0) force[axis] += (sums.velocity[axis] / sums.alignCount - velocities[boid * 3 + axis]) * rules.alignment.weight;
    if (sums.cohereCount > 0) force[axis] += (sums.centre[axis] / sums.cohereCount - positions[boid * 3 + axis]) * rules.cohesion.weight;
  }
}

function goalSteering(state, boid, rules, force) {
  const { goal } = rules;
  if (!goal || goal.weight === 0) return;
  const toGoal = [0, 1, 2].map(axis => goal.point[axis] - state.positions[boid * 3 + axis]);
  const distance = Math.hypot(...toGoal) || 1;
  for (let axis = 0; axis < 3; axis++) {
    force[axis] += (toGoal[axis] / distance * rules.maxSpeed - state.velocities[boid * 3 + axis]) * goal.weight;
  }
}

function avoidSteering(state, boid, rules, force) {
  for (const obstacle of rules.avoid) {
    const position = [state.positions[boid * 3], state.positions[boid * 3 + 1], state.positions[boid * 3 + 2]];
    const distance = Math.hypot(position[0] - obstacle.point[0], position[1] - obstacle.point[1], position[2] - obstacle.point[2]);
    if (distance < obstacle.radius) addRepulsion(force, state.positions, boid, obstacle.point, -1, distance, obstacle.radius, rules.maxForce);
  }
}

function containmentSteering(state, boid, rules, force) {
  const box = rules.containment;
  if (!box) return;
  for (let axis = 0; axis < 3; axis++) {
    const value = state.positions[boid * 3 + axis];
    const lowGap = box.min[axis] + box.margin - value;
    const highGap = value - (box.max[axis] - box.margin);
    if (lowGap > 0) force[axis] += Math.min(1, lowGap / box.margin) * rules.maxForce * box.weight;
    if (highGap > 0) force[axis] -= Math.min(1, highGap / box.margin) * rules.maxForce * box.weight;
  }
}

/**
 * One step of `dt` seconds (above 0, up to 0.5) of the flock. Returns a new state and leaves `state` unchanged.
 * Rules (all optional): separation, alignment, cohesion as { weight, radius }, maxSpeed, maxForce, goal ([x, y, z] or { point, weight }),
 * maxNeighbors (whole number 1 to 256, default 32: each boid reacts to its lowest-numbered neighbours in range), avoid (a list of [x, y, z] or { point, radius }), bounds ({ min, max }, a soft box with containment { margin, weight }) and search ('grid' or 'brute').
 */
export function stepBoids(state, dt, rules) {
  requireState(state);
  requireNumber(dt, 'dt', { min: 0, max: BOID_LIMITS.maxStepSeconds, exclusiveMin: true });
  const settings = normalizeRules(rules);
  const { count } = state;
  const activeRadii = ['separation', 'alignment', 'cohesion'].filter(name => settings[name].weight > 0).map(name => settings[name].radius);
  const cellSize = Math.max(...activeRadii, Number.MIN_VALUE);
  const useGrid = settings.search === 'grid' && activeRadii.length > 0;
  const cells = useGrid ? buildGrid(state.positions, count, cellSize) : null;
  const positions = new Float64Array(count * 3);
  const velocities = new Float64Array(count * 3);
  const neighbours = [];
  const lists = [];
  const cursors = [];
  const force = [0, 0, 0];
  for (let boid = 0; boid < count; boid++) {
    force[0] = force[1] = force[2] = 0;
    if (activeRadii.length > 0) {
      if (useGrid) gridNeighbours(cells, state.positions, boid, cellSize, settings.maxNeighbors, neighbours, lists, cursors);
      else bruteNeighbours(state.positions, count, boid, cellSize, settings.maxNeighbors, neighbours);
      neighbourSteering(state, boid, neighbours, settings, force);
    }
    goalSteering(state, boid, settings, force);
    avoidSteering(state, boid, settings, force);
    containmentSteering(state, boid, settings, force);
    limitLength(force, settings.maxForce);
    const velocity = [0, 1, 2].map(axis => state.velocities[boid * 3 + axis] + force[axis] * dt);
    limitLength(velocity, settings.maxSpeed);
    for (let axis = 0; axis < 3; axis++) {
      velocities[boid * 3 + axis] = velocity[axis];
      positions[boid * 3 + axis] = state.positions[boid * 3 + axis] + velocity[axis] * dt;
    }
  }
  return { count, positions, velocities, time: (state.time ?? 0) + dt };
}

function normalizedOrFallback(vector, fallback) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length > 1e-9 ? [vector[0] / length, vector[1] / length, vector[2] / length] : fallback;
}

function crossProduct(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

// A right handed frame { right, up, forward } with `forward` along the velocity and `up` as close to +Y as it can be.
function headingFrame(velocity, forwardFallback) {
  const forward = normalizedOrFallback(velocity, forwardFallback);
  const upHint = Math.abs(forward[1]) > 0.999 ? [1, 0, 0] : [0, 1, 0];
  const right = normalizedOrFallback(crossProduct(upHint, forward), [1, 0, 0]);
  return { right, up: crossProduct(forward, right), forward };
}

/**
 * Column major 4 x 4 matrices (Float32Array, count x 16) that put an instance at each boid. With `orient: 'velocity'` (default) the
 * `forward` axis ('x', 'y' or 'z', default 'z') of the instance points along the velocity and +Y stays up; `orient: 'none'` keeps
 * the instance upright. `scale` (default 1) sizes every instance.
 */
export function boidsToInstances(state, { orient = 'velocity', forward = 'z', scale = 1 } = {}) {
  requireState(state);
  if (orient !== 'velocity' && orient !== 'none') throw new RangeError(`orient needs 'velocity' or 'none', got ${JSON.stringify(orient)}.`);
  if (!FORWARD_AXES.includes(forward)) throw new RangeError(`forward needs 'x', 'y' or 'z', got ${JSON.stringify(forward)}.`);
  requireNumber(scale, 'scale', { min: 0, exclusiveMin: true });
  const matrices = new Float32Array(state.count * 16);
  const fallback = forward === 'x' ? [1, 0, 0] : forward === 'y' ? [0, 1, 0] : [0, 0, 1];
  for (let boid = 0; boid < state.count; boid++) {
    const velocity = orient === 'none' ? [0, 0, 0] : [state.velocities[boid * 3], state.velocities[boid * 3 + 1], state.velocities[boid * 3 + 2]];
    const frame = headingFrame(velocity, fallback);
    const negatedRight = frame.right.map(value => -value);
    const negatedUp = frame.up.map(value => -value);
    const columns = forward === 'z' ? [frame.right, frame.up, frame.forward]
      : forward === 'x' ? [frame.forward, frame.up, negatedRight]
        : [frame.right, frame.forward, negatedUp];
    const base = boid * 16;
    for (let column = 0; column < 3; column++) {
      for (let row = 0; row < 3; row++) matrices[base + column * 4 + row] = columns[column][row] * scale;
    }
    matrices[base + 12] = state.positions[boid * 3];
    matrices[base + 13] = state.positions[boid * 3 + 1];
    matrices[base + 14] = state.positions[boid * 3 + 2];
    matrices[base + 15] = 1;
  }
  return matrices;
}

function normalizeKeys(keys) {
  if (!Array.isArray(keys) || keys.length < KEYED_LIMITS.minKeys || keys.length > KEYED_LIMITS.maxKeys) {
    throw new RangeError(`keys needs a list of ${KEYED_LIMITS.minKeys} to ${KEYED_LIMITS.maxKeys} { time, points } entries, got ${Array.isArray(keys) ? keys.length : typeof keys}.`);
  }
  const pointCount = keys[0]?.points?.length / 3;
  if (!Number.isInteger(pointCount) || pointCount < 1 || pointCount > KEYED_LIMITS.maxPoints) {
    throw new RangeError(`keys[0].points needs count x 3 numbers with count from 1 to ${KEYED_LIMITS.maxPoints}.`);
  }
  keys.forEach((key, index) => {
    requireNumber(key?.time, `keys[${index}].time`);
    if (index > 0 && !(key.time > keys[index - 1].time)) throw new RangeError(`keys[${index}].time (${key.time}) must be above keys[${index - 1}].time (${keys[index - 1].time}).`);
    const points = key.points;
    if ((!Array.isArray(points) && !ArrayBuffer.isView(points)) || points.length !== pointCount * 3) {
      throw new RangeError(`keys[${index}].points needs ${pointCount * 3} numbers like keys[0] (${pointCount} points), got ${points?.length}.`);
    }
    if (!Array.prototype.every.call(points, Number.isFinite)) throw new TypeError(`keys[${index}].points must hold only finite numbers.`);
  });
  return pointCount;
}

// Where `time` falls: the key before it, the key after it and the fraction between, wrapping through a closing segment when looped.
function locateSegment(keys, time, loop) {
  const lastIndex = keys.length - 1;
  const firstTime = keys[0].time;
  const span = keys[lastIndex].time - firstTime;
  if (!loop) {
    if (time <= firstTime) return { from: 0, to: 0, fraction: 0 };
    if (time >= keys[lastIndex].time) return { from: lastIndex, to: lastIndex, fraction: 0 };
  }
  const closing = span / lastIndex;
  const period = span + closing;
  const local = loop ? ((time - firstTime) % period + period) % period : time - firstTime;
  for (let index = 0; index < lastIndex; index++) {
    const start = keys[index].time - firstTime;
    const end = keys[index + 1].time - firstTime;
    if (local < end) return { from: index, to: index + 1, fraction: (local - start) / (end - start) };
  }
  return { from: lastIndex, to: 0, fraction: (local - span) / closing };
}

function neighbourKeyIndex(index, count, loop) {
  if (index >= 0 && index < count) return index;
  return loop ? (index + count) % count : -1;
}

function catmullRom(before, start, end, after, fraction) {
  const squared = fraction * fraction;
  const cubed = squared * fraction;
  return 0.5 * (2 * start + (end - before) * fraction + (2 * before - 5 * start + 4 * end - after) * squared + (3 * start - before - 3 * end + after) * cubed);
}

/**
 * The positions at `time` of the particles that travel through `keys`, a list of 2 to 16 { time, points } (times rising, the same
 * count x 3 numbers in every key). Particle i goes from its point in one key to its point in the next. `interpolation` is 'spline'
 * (default, Catmull-Rom through every key, straight at the ends) or 'linear'. Before the first key and after the last it holds
 * unless `loop` is true: then the path continues from the last key back to the first over the average gap between keys.
 * Returns a Float64Array of count x 3 numbers, or fills `target` when it is given.
 */
export function keyedParticlePath(keys, time, { loop = false, interpolation = 'spline', target } = {}) {
  const pointCount = normalizeKeys(keys);
  requireNumber(time, 'time');
  if (interpolation !== 'spline' && interpolation !== 'linear') throw new RangeError(`interpolation needs 'spline' or 'linear', got ${JSON.stringify(interpolation)}.`);
  if (target !== undefined && target.length !== pointCount * 3) throw new RangeError(`target needs ${pointCount * 3} numbers, got ${target.length}.`);
  const sharedKey = target === undefined ? -1 : keys.findIndex(key => key.points === target || (ArrayBuffer.isView(target) && ArrayBuffer.isView(key.points) && key.points.buffer === target.buffer));
  if (sharedKey >= 0) throw new RangeError(`target is the same memory as keys[${sharedKey}].points and would overwrite that key. Pass a separate array, or leave target out.`);
  const result = target ?? new Float64Array(pointCount * 3);
  const { from, to, fraction } = locateSegment(keys, time, loop === true);
  const count = keys.length;
  const beforeIndex = neighbourKeyIndex(from - 1, count, loop);
  const afterIndex = neighbourKeyIndex(to + 1, count, loop);
  for (let value = 0; value < pointCount * 3; value++) {
    const start = keys[from].points[value];
    const end = keys[to].points[value];
    if (interpolation === 'linear' || from === to) {
      result[value] = start + (end - start) * fraction;
      continue;
    }
    const before = beforeIndex >= 0 ? keys[beforeIndex].points[value] : 2 * start - end;
    const after = afterIndex >= 0 ? keys[afterIndex].points[value] : 2 * end - start;
    result[value] = catmullRom(before, start, end, after, fraction);
  }
  return result;
}
