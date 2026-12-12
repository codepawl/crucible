// Particle children and field influence, library only (#3752). `particleChildren` grows children around point parents or along
// strand parents; `applyParticleInfluence` scales density, size, velocity and strand length by a field read at each position.
// A child is a pure function of the seed, its parent number and its own number, so raising `count` keeps earlier children and
// the inputs are never changed. A particle set is { count, position, velocity?, size?, color?, age?, path? } where `position`
// holds 3 numbers per particle and `path` is { points, positions } with `points` points of 3 numbers per particle, root first.

import { createGenerator, PARTICLE_LIMITS } from './particles.js';
import { CHILD_LIMITS } from './hair-children.js';
import { invalidField } from './field-error.js';
import { finiteNumber } from './agent-recipe-checks.js';
import { evaluateField, pointSetContext } from './mesh-fields.js';
import './field-textures.js';

export const PARTICLE_CHILD_LIMITS = Object.freeze({ maxPerParent: 64, maxChildren: PARTICLE_LIMITS.maxParticles, maxChildStrands: CHILD_LIMITS.maxStrands, maxNeighbors: 4 });
export const PARTICLE_CHILD_MODES = Object.freeze(['simple', 'interpolated']);
export const INFLUENCE_TARGETS = Object.freeze(['density', 'size', 'velocity', 'length']);

const BLENDED = Object.freeze([['velocity', 3], ['size', 1], ['color', 3], ['age', 1]]);
const STRANDS_PER_PARENT_STREAM = 64;
const ROUGHNESS_STREAM = 0x5bd1e995;

function readParents(parents) {
  if (!parents || typeof parents !== 'object' || !Number.isInteger(parents.count) || parents.count < 1 || !(parents.position?.length >= parents.count * 3)) {
    throw invalidField('parents', parents, 'a particle set { count, position } with count of 1 or more and 3 position numbers per particle');
  }
  for (const [name, width] of BLENDED) {
    if (parents[name] !== undefined && !(parents[name].length >= parents.count * width)) {
      throw invalidField(`parents.${name}`, parents[name], `${width} number${width > 1 ? 's' : ''} per particle, ${parents.count * width} in all`);
    }
  }
  const points = parents.path?.points;
  if (parents.path && (!Number.isInteger(points) || points < 2 || !(parents.path.positions?.length >= parents.count * points * 3))) {
    throw invalidField('parents.path', parents.path, 'an object { points, positions } with points from 2 up and points x 3 numbers per particle');
  }
  return parents;
}

function readOptions(parents, options) {
  const settings = options ?? {};
  const mode = settings.mode ?? 'simple';
  if (!PARTICLE_CHILD_MODES.includes(mode)) throw invalidField('mode', mode, `one of ${PARTICLE_CHILD_MODES.join(', ')}`);
  const count = settings.count;
  if (!Number.isInteger(count) || count < 1 || count > PARTICLE_CHILD_LIMITS.maxPerParent) {
    throw invalidField('count', count, `a whole number of children per parent from 1 to ${PARTICLE_CHILD_LIMITS.maxPerParent}, such as 4`);
  }
  const seed = settings.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw invalidField('seed', seed, 'a whole number from 0 to 4294967295, such as 1');
  const neighbors = settings.neighbors ?? 3;
  if (!Number.isInteger(neighbors) || neighbors < 2 || neighbors > PARTICLE_CHILD_LIMITS.maxNeighbors) {
    throw invalidField('neighbors', neighbors, `a whole number of parents to blend from 2 to ${PARTICLE_CHILD_LIMITS.maxNeighbors}, such as 3`);
  }
  if (mode === 'interpolated' && parents.count < 2) {
    throw invalidField('parents.count', parents.count, 'at least 2 parents in interpolated mode; pass more parents or use mode "simple"');
  }
  return {
    mode, count, seed, neighbors,
    radius: finiteNumber(settings.radius ?? 0.1, 'radius', 0, 1000),
    roundness: finiteNumber(settings.roundness ?? 1, 'roundness', 0, 1),
    clump: finiteNumber(settings.clump ?? 0, 'clump', 0, 1),
    clumpShape: finiteNumber(settings.clumpShape ?? 1, 'clumpShape', 0.1, 10),
    roughness: finiteNumber(settings.roughness ?? 0, 'roughness', 0, 100),
  };
}

function checkTotal(parents, settings) {
  const total = parents.count * settings.count;
  const limit = parents.path ? PARTICLE_CHILD_LIMITS.maxChildStrands : PARTICLE_CHILD_LIMITS.maxChildren;
  if (total > limit) {
    const allowed = Math.max(1, Math.floor(limit / parents.count));
    throw invalidField('count', `${parents.count} parents x ${settings.count} children = ${total}`, `at most ${limit} children in total: lower count to ${allowed} or pass fewer parents`);
  }
  return total;
}

// A point inside a ball of the radius, flattened in y by the roundness: never farther than the radius from its parent.
function ballOffset(random, radius, roundness) {
  const height = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const ring = Math.sqrt(1 - height * height);
  const reach = radius * Math.cbrt(random());
  return [Math.cos(angle) * ring * reach, height * reach * roundness, Math.sin(angle) * ring * reach];
}

function squaredDistance(position, first, second) {
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) squared += (position[first * 3 + axis] - position[second * 3 + axis]) ** 2;
  return squared;
}

// A uniform grid over the parents, about one parent per cell, stored as a counting sort so the same input gives the same cells.
function buildGrid(position, count) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < count; index++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], position[index * 3 + axis]);
      high[axis] = Math.max(high[axis], position[index * 3 + axis]);
    }
  }
  const widest = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  const cellSize = widest > 0 && Number.isFinite(widest) ? widest / Math.ceil(Math.cbrt(count)) : 1;
  const dims = [0, 1, 2].map(axis => {
    const cells = 1 + Math.floor((high[axis] - low[axis]) / cellSize);
    return Number.isFinite(cells) ? Math.max(1, cells) : 1;
  });
  const cells = Array.from({ length: count }, (unused, index) => [0, 1, 2].map(axis => {
    const raw = Math.floor((position[index * 3 + axis] - low[axis]) / cellSize);
    return Number.isFinite(raw) ? Math.min(dims[axis] - 1, Math.max(0, raw)) : 0;
  }));
  const flat = cell => (cell[2] * dims[1] + cell[1]) * dims[0] + cell[0];
  const start = new Uint32Array(dims[0] * dims[1] * dims[2] + 1);
  for (const cell of cells) start[flat(cell) + 1]++;
  for (let slot = 1; slot < start.length; slot++) start[slot] += start[slot - 1];
  const fill = start.slice(0, -1);
  const members = new Uint32Array(count);
  for (let index = 0; index < count; index++) members[fill[flat(cells[index])]++] = index;
  return { dims, cellSize, cells, start, members, flat };
}

function isCloser(squared, other, held) {
  return squared < held[0] || (squared === held[0] && other < held[1]);
}

// Top-k by (squared distance, number): a short sorted list, so a parent never sorts the others.
function offerNeighbor(best, squared, other, wanted) {
  if (best.length === wanted && !isCloser(squared, other, best[wanted - 1])) return;
  let slot = best.length;
  while (slot > 0 && isCloser(squared, other, best[slot - 1])) slot--;
  best.splice(slot, 0, [squared, other]);
  if (best.length > wanted) best.pop();
}

function scanCell(grid, position, anchor, cellNumber, best, wanted) {
  for (let slot = grid.start[cellNumber]; slot < grid.start[cellNumber + 1]; slot++) {
    const other = grid.members[slot];
    if (other !== anchor) offerNeighbor(best, squaredDistance(position, other, anchor), other, wanted);
  }
}

// The cells whose largest offset from the anchor cell is exactly `ring`: the shell around the rings already scanned.
function scanRing(grid, position, anchor, ring, best, wanted) {
  const [cx, cy, cz] = grid.cells[anchor];
  const [dimX, dimY, dimZ] = grid.dims;
  for (let z = Math.max(0, cz - ring); z <= Math.min(dimZ - 1, cz + ring); z++) {
    for (let y = Math.max(0, cy - ring); y <= Math.min(dimY - 1, cy + ring); y++) {
      const wholeRow = ring === 0 || Math.abs(z - cz) === ring || Math.abs(y - cy) === ring;
      const stride = wholeRow ? 1 : 2 * ring;
      for (let x = cx - ring; x <= cx + ring; x += stride) {
        if (x >= 0 && x < dimX) scanCell(grid, position, anchor, grid.flat([x, y, z]), best, wanted);
      }
    }
  }
}

// Rings of cells grow until the list is full and no unseen parent (at least `ring` cells away) can be closer or tie.
function nearestOthers(grid, position, anchor, wanted) {
  const best = [];
  for (let ring = 0; ring <= Math.max(...grid.dims); ring++) {
    scanRing(grid, position, anchor, ring, best, wanted);
    const reach = ring * grid.cellSize * 0.999999;
    if (best.length === wanted && best[wanted - 1][0] < reach * reach) break;
  }
  return best.map(entry => entry[1]);
}

// For every parent: itself and its nearest `neighborCount` - 1 others (ties by number), found once per parent and not per child.
function nearestParentLists(parents, neighborCount) {
  const grid = buildGrid(parents.position, parents.count);
  return Array.from({ length: parents.count }, (unused, anchor) => [anchor, ...nearestOthers(grid, parents.position, anchor, neighborCount - 1)]);
}

function barycentricWeights(random, size) {
  const raw = Array.from({ length: size }, () => -Math.log(1 - random()));
  const sum = raw.reduce((total, value) => total + value, 0);
  return raw.map(value => value / sum);
}

function planChild(parents, settings, parent, child) {
  const random = createGenerator(settings.seed, parent * STRANDS_PER_PARENT_STREAM + child);
  if (settings.mode === 'simple') {
    return { sources: [parent], weights: [1], offset: ballOffset(random, settings.radius, settings.roundness) };
  }
  const sources = settings.neighborLists[parent];
  return { sources, weights: barycentricWeights(random, sources.length), offset: [0, 0, 0] };
}

function blendInto(target, targetIndex, source, sourceIndices, weights, width) {
  for (let axis = 0; axis < width; axis++) {
    let value = 0;
    for (let slot = 0; slot < sourceIndices.length; slot++) value += weights[slot] * source[sourceIndices[slot] * width + axis];
    target[targetIndex * width + axis] = value;
  }
}

function roughnessOffset(settings, childNumber, point) {
  const random = createGenerator(settings.seed ^ ROUGHNESS_STREAM, childNumber * 4096 + point);
  return [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
}

// Offset left at a point along the strand: the full root offset at clump 0, none at the tip at clump 1.
function writeStrand(output, childNumber, plan, parents, settings) {
  const points = parents.path.points;
  const base = childNumber * points * 3;
  const blended = new Float64Array(3);
  for (let point = 0; point < points; point++) {
    const along = point / (points - 1);
    const keep = 1 - settings.clump * along ** settings.clumpShape;
    const shake = roughnessOffset(settings, childNumber, point);
    for (let axis = 0; axis < 3; axis++) {
      blended[axis] = 0;
      for (let slot = 0; slot < plan.sources.length; slot++) blended[axis] += plan.weights[slot] * parents.path.positions[(plan.sources[slot] * points + point) * 3 + axis];
      output.positions[base + point * 3 + axis] = blended[axis] + plan.offset[axis] * keep + shake[axis] * settings.roughness * along;
    }
  }
}

/**
 * Children of point or strand parents. Returns a particle set with `parent` (the number of the parent each child grew around)
 * and, in interpolated mode, `sources` and `weights` (the parents blended and their weights, `neighbors` slots per child).
 */
export function particleChildren(parents, options) {
  readParents(parents);
  const settings = readOptions(parents, options);
  const total = checkTotal(parents, settings);
  const result = { count: total, position: new Float64Array(total * 3), parent: new Uint32Array(total) };
  const slots = Math.min(settings.neighbors, parents.count);
  if (settings.mode === 'interpolated') settings.neighborLists = nearestParentLists(parents, slots);
  if (settings.mode === 'interpolated') {
    result.sources = new Uint32Array(total * slots);
    result.weights = new Float64Array(total * slots);
  }
  for (const [name, width] of BLENDED) if (parents[name]) result[name] = new Float64Array(total * width);
  if (parents.path) result.path = { points: parents.path.points, positions: new Float64Array(total * parents.path.points * 3) };
  for (let parent = 0; parent < parents.count; parent++) {
    for (let child = 0; child < settings.count; child++) {
      const childNumber = parent * settings.count + child;
      const plan = planChild(parents, settings, parent, child);
      result.parent[childNumber] = parent;
      blendInto(result.position, childNumber, parents.position, plan.sources, plan.weights, 3);
      for (let axis = 0; axis < 3; axis++) result.position[childNumber * 3 + axis] += plan.offset[axis];
      for (const [name, width] of BLENDED) if (parents[name]) blendInto(result[name], childNumber, parents[name], plan.sources, plan.weights, width);
      if (parents.path) writeStrand(result.path, childNumber, plan, parents, settings);
      if (result.sources) {
        result.sources.set(plan.sources, childNumber * slots);
        result.weights.set(plan.weights, childNumber * slots);
      }
    }
  }
  return result;
}

function checkedValues(values, name, count) {
  for (let index = 0; index < count; index++) {
    if (typeof values[index] !== 'number' || !Number.isFinite(values[index])) {
      throw invalidField(`influence.${name}`, values[index], `a finite number at particle ${index}; pass a field or function that returns a finite number for every particle position`);
    }
  }
  return values;
}

function fieldValues(source, particles, name) {
  if (typeof source === 'function') {
    const values = Array.from({ length: particles.count }, (unused, index) => source([particles.position[index * 3], particles.position[index * 3 + 1], particles.position[index * 3 + 2]], index));
    return Float64Array.from(checkedValues(values, name, particles.count));
  }
  if (!source || typeof source !== 'object') throw invalidField(name, source, 'a field expression such as { "texture": { "type": "fractal", "scale": 2 } } or a function (position, index) => number');
  const positions = Float64Array.from(particles.position.subarray ? particles.position.subarray(0, particles.count * 3) : particles.position.slice(0, particles.count * 3));
  return checkedValues(evaluateField(source, pointSetContext(positions, new Float64Array(positions.length)), { kind: 'scalar' }).values, name, particles.count);
}

function readIds(particles) {
  const ids = particles.id;
  if (ids === undefined) return;
  const valid = ids.length >= particles.count && Array.from({ length: particles.count }, (unused, index) => ids[index]).every(id => Number.isInteger(id) && id >= 0 && id <= 0xffffffff);
  if (!valid) throw invalidField('particles.id', ids, `one whole number from 0 to 4294967295 per particle, ${particles.count} in all, or leave id out to key the density by position in the set`);
}

function keepList(particles, fields, seed) {
  if (!fields.density) return Uint32Array.from({ length: particles.count }, (unused, index) => index);
  const kept = [];
  for (let index = 0; index < particles.count; index++) {
    if (createGenerator(seed, particles.id ? particles.id[index] : index)() < Math.min(1, Math.max(0, fields.density[index]))) kept.push(index);
  }
  return Uint32Array.from(kept);
}

function scaleList(output, source, kept, scales, width) {
  for (let slot = 0; slot < kept.length; slot++) {
    const scale = Math.max(0, scales ? scales[kept[slot]] : 1);
    for (let axis = 0; axis < width; axis++) output[slot * width + axis] = source[kept[slot] * width + axis] * scale;
  }
}

function scaleStrand(output, source, kept, scales) {
  const points = source.points;
  for (let slot = 0; slot < kept.length; slot++) {
    const scale = Math.max(0, scales ? scales[kept[slot]] : 1);
    const root = (kept[slot] * points) * 3;
    for (let point = 0; point < points; point++) {
      for (let axis = 0; axis < 3; axis++) {
        const rootValue = source.positions[root + axis];
        output.positions[(slot * points + point) * 3 + axis] = rootValue + (source.positions[root + point * 3 + axis] - rootValue) * scale;
      }
    }
  }
}

/**
 * Scale particle quantities by a field read at each particle position. `density` keeps a particle when a seeded hash of its
 * number is below the field value (0 to 1), so the same seed keeps the same ones (a set with an `id` array hashes the id, otherwise its number in the given set); `size`, `velocity` and `length` (strands,
 * from the root) multiply by the value, never below 0. The result lists the kept particle numbers in `source`.
 */
export function applyParticleInfluence(particles, influence) {
  readParents(particles);
  const settings = influence ?? {};
  const given = INFLUENCE_TARGETS.filter(name => settings[name] !== undefined);
  if (!given.length) throw invalidField('influence', influence, `an object with at least one of ${INFLUENCE_TARGETS.join(', ')}, each a field expression or a function (position, index) => number`);
  const seed = settings.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw invalidField('seed', seed, 'a whole number from 0 to 4294967295, such as 1');
  readIds(particles);
  for (const name of given) {
    if (name === 'size' && !particles.size) throw invalidField('size', 'a particle set without size', 'particles that carry a size array, or leave size out');
    if (name === 'velocity' && !particles.velocity) throw invalidField('velocity', 'a particle set without velocity', 'particles that carry a velocity array, or leave velocity out');
    if (name === 'length' && !particles.path) throw invalidField('length', 'a particle set without path', 'strand particles that carry a path, or leave length out');
  }
  const fields = Object.fromEntries(given.map(name => [name, fieldValues(settings[name], particles, name)]));
  const kept = keepList(particles, fields, seed);
  const result = { count: kept.length, position: new Float64Array(kept.length * 3), source: kept };
  scaleList(result.position, particles.position, kept, undefined, 3);
  if (particles.id) result.id = Uint32Array.from(kept, index => particles.id[index]);
  for (const [name, width] of BLENDED) {
    if (!particles[name]) continue;
    result[name] = new Float64Array(kept.length * width);
    scaleList(result[name], particles[name], kept, name === 'size' || name === 'velocity' ? fields[name] : undefined, width);
  }
  if (particles.path) {
    result.path = { points: particles.path.points, positions: new Float64Array(kept.length * particles.path.points * 3) };
    scaleStrand(result.path, particles.path, kept, fields.length);
  }
  return result;
}
