import { createMeshData } from './mesh-data.js';
import { alignInstances, createInstances, MAX_REALIZED_VERTICES, realizeInstances } from './instance-attributes.js';
import { quaternionFromAxisAngle } from './mesh-attribute-sampling.js';
import { particleStateAt, PARTICLE_LIMITS } from './particles.js';

// Explode a mesh along particles (#3752): the faces (or face islands) of a mesh are carried by the particles of a system, and
// the particles can become one real mesh or a list of instance matrices. `particles` is { launches, forces?, scaleMode? }, the
// launch values of a particle system (createParticleLaunches in src/particles.js) with its forces. Nothing here changes its
// input and the same input gives the same bytes. A system with fields, colliders or bounce keeps a step cache inside its
// launches that every sample writes; use closed-form launches (no fields, colliders or bounce) when the input must stay untouched.

export const EXPLODE_LIMITS = Object.freeze({ maxPieces: 20_000, maxParticles: PARTICLE_LIMITS.maxParticles, maxVertices: MAX_REALIZED_VERTICES });
export const PIECE_MODES = Object.freeze(['faces', 'islands']);
export const DEAD_MODES = Object.freeze(['drop', 'keep']);
export const ORIENT_MODES = Object.freeze(['none', 'velocity', 'spin']);
export const SCALE_MODES = Object.freeze(['constant', 'shrink', 'grow']);

const NO_FORCES = Object.freeze({ gravity: Object.freeze([0, 0, 0]), wind: Object.freeze([0, 0, 0]), drag: 0 });
const VELOCITY_SAMPLE_SECONDS = 1e-3;
const END_OF_LIFE_MARGIN = 1e-9;
const MINIMUM_LENGTH = 1e-12;

function requireChoice(value, choices, label) {
  if (!choices.includes(value)) throw new RangeError(`${label} must be one of ${choices.join(', ')}, got ${JSON.stringify(value)}.`);
  return value;
}

function requireOptions(options, label) {
  if (options === undefined) return {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${label} options must be an object like { time }, or left out.`);
  return options;
}

function requireFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${label} must be a finite number, got ${JSON.stringify(value)}.`);
  return value;
}

function requireMesh(mesh, label) {
  const valid = mesh && mesh.positions instanceof Float32Array && mesh.faceOffsets instanceof Uint32Array && mesh.cornerVertices instanceof Uint32Array;
  if (!valid) throw new TypeError(`${label} needs a mesh from createMeshData, an object with positions, faceOffsets and cornerVertices typed arrays.`);
  return mesh;
}

function requireLength(launches, name, perParticle) {
  const values = launches[name];
  if (!ArrayBuffer.isView(values) || values.length !== launches.count * perParticle) {
    throw new RangeError(`particles.launches.${name} needs ${launches.count * perParticle} numbers (${perParticle} per particle), got ${values?.length}; build it with createParticleLaunches.`);
  }
}

/** Checks the shape of `particles` and returns { launches, forces, scaleMode }. */
function readParticles(particles, label) {
  const launches = particles?.launches;
  if (!launches || !Number.isInteger(launches.count) || launches.count < 0) throw new TypeError(`${label} needs particles like { launches, forces? }, the launch values from createParticleLaunches.`);
  if (launches.count > EXPLODE_LIMITS.maxParticles) throw new RangeError(`${label} takes at most ${EXPLODE_LIMITS.maxParticles} particles, got ${launches.count}; pass fewer.`);
  requireLength(launches, 'birth', 1);
  requireLength(launches, 'life', 1);
  requireLength(launches, 'origin', 3);
  requireLength(launches, 'velocity', 3);
  requireLength(launches, 'size', 1);
  const scaleMode = requireChoice(particles.scaleMode ?? 'constant', SCALE_MODES, `${label} particles.scaleMode`);
  return { launches, forces: particles.forces ?? NO_FORCES, scaleMode };
}

function isLive(launches, index, time) {
  const age = time - launches.birth[index];
  return age >= 0 && age < launches.life[index] && launches.birth[index] < (launches.stop ?? Infinity);
}

function createState() {
  return { position: [0, 0, 0], scale: 0, angle: 0, fraction: 0, motionAge: 0 };
}

/** Direction a particle moves at `time`, from two samples a millisecond apart inside its life; null when it stands still. */
function travelDirection(particles, index, time, scratch) {
  const { launches, forces, scaleMode } = particles;
  const end = launches.birth[index] + launches.life[index] - END_OF_LIFE_MARGIN;
  const later = Math.min(Math.max(time, launches.birth[index]) + VELOCITY_SAMPLE_SECONDS, end);
  const earlier = Math.max(later - 2 * VELOCITY_SAMPLE_SECONDS, launches.birth[index]);
  particleStateAt(launches, index, forces, scaleMode, earlier, scratch);
  const before = [...scratch.position];
  particleStateAt(launches, index, forces, scaleMode, later, scratch);
  const direction = scratch.position.map((value, axis) => value - before[axis]);
  const length = Math.hypot(...direction);
  return length < MINIMUM_LENGTH ? null : direction.map(value => value / length);
}

function spinAxisOf(launches, index) {
  const axis = launches.spinAxis ? [launches.spinAxis[index * 3], launches.spinAxis[index * 3 + 1], launches.spinAxis[index * 3 + 2]] : [0, 1, 0];
  return Math.hypot(...axis) < MINIMUM_LENGTH ? [0, 1, 0] : axis;
}

/** The turn a particle has made since birth, as a quaternion [x, y, z, w]; the identity without spin. */
function spinQuaternion(launches, index, state) {
  if (!launches.hasSpin) return [0, 0, 0, 1];
  return quaternionFromAxisAngle(spinAxisOf(launches, index), state.angle - launches.spinStart[index]);
}

function matrixFromQuaternion([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

// The pieces of a mesh as lists of faces: one per face, or one per set of faces that share a vertex.
function facePieces(mesh, mode) {
  const faceCount = mesh.faceCount;
  if (mode === 'faces') return Array.from({ length: faceCount }, (unused, face) => [face]);
  const parent = Int32Array.from({ length: mesh.vertexCount }, (unused, vertex) => vertex);
  const root = vertex => {
    let current = vertex;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  for (let face = 0; face < faceCount; face++) {
    const first = mesh.cornerVertices[mesh.faceOffsets[face]];
    for (let corner = mesh.faceOffsets[face] + 1; corner < mesh.faceOffsets[face + 1]; corner++) {
      const [low, high] = [root(first), root(mesh.cornerVertices[corner])].sort((a, b) => a - b);
      parent[high] = low;
    }
  }
  const pieces = new Map();
  for (let face = 0; face < faceCount; face++) {
    const key = root(mesh.cornerVertices[mesh.faceOffsets[face]]);
    if (!pieces.has(key)) pieces.set(key, []);
    pieces.get(key).push(face);
  }
  return [...pieces.values()];
}

function pieceVertices(mesh, faces) {
  const order = new Map();
  for (const face of faces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (!order.has(vertex)) order.set(vertex, order.size);
    }
  }
  return order;
}

function pieceCentroid(mesh, vertices) {
  const centroid = [0, 0, 0];
  for (const vertex of vertices.keys()) {
    for (let axis = 0; axis < 3; axis++) centroid[axis] += mesh.positions[vertex * 3 + axis];
  }
  return centroid.map(sum => sum / vertices.size);
}

/**
 * For each query point (count x 3), the index of the nearest particle origin; ties go to the lowest index. A grid of cells
 * over the origins is searched in growing rings, so the work stays near linear in points plus particles.
 */
export function nearestParticles(origins, particleCount, queries, queryCount) {
  const result = new Int32Array(queryCount);
  if (particleCount === 0) return result.fill(-1);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let particle = 0; particle < particleCount; particle++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], origins[particle * 3 + axis]);
      high[axis] = Math.max(high[axis], origins[particle * 3 + axis]);
    }
  }
  const extent = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  const cellsPerAxis = extent > 0 ? Math.max(1, Math.min(64, Math.round(Math.cbrt(particleCount)))) : 1;
  const cellSize = extent > 0 ? extent / cellsPerAxis : 1;
  const cellOf = (value, axis) => Math.min(cellsPerAxis - 1, Math.max(0, Math.floor((value - low[axis]) / cellSize)));
  const cellCount = cellsPerAxis ** 3;
  const starts = new Int32Array(cellCount + 1);
  const cellIndexOfParticle = new Int32Array(particleCount);
  for (let particle = 0; particle < particleCount; particle++) {
    const cell = cellOf(origins[particle * 3], 0) + cellsPerAxis * (cellOf(origins[particle * 3 + 1], 1) + cellsPerAxis * cellOf(origins[particle * 3 + 2], 2));
    cellIndexOfParticle[particle] = cell;
    starts[cell + 1]++;
  }
  for (let cell = 0; cell < cellCount; cell++) starts[cell + 1] += starts[cell];
  const fill = starts.slice(0, cellCount);
  const sorted = new Int32Array(particleCount);
  for (let particle = 0; particle < particleCount; particle++) sorted[fill[cellIndexOfParticle[particle]]++] = particle;
  for (let query = 0; query < queryCount; query++) {
    result[query] = nearestInGrid(origins, queries, query, { low, cellSize, cellsPerAxis, starts, sorted, cellOf });
  }
  return result;
}

function nearestInGrid(origins, queries, query, grid) {
  const { cellSize, cellsPerAxis, starts, sorted, cellOf } = grid;
  const point = [queries[query * 3], queries[query * 3 + 1], queries[query * 3 + 2]];
  const home = [0, 1, 2].map(axis => cellOf(point[axis], axis));
  let best = -1;
  let bestDistance = Infinity;
  for (let ring = 0; ring < cellsPerAxis; ring++) {
    // Anything in a ring farther out is at least (ring - 1) cells away from the query, which sits inside its home cell.
    // Strictly closer, so a lower-numbered particle at exactly that distance still gets its turn.
    if (best >= 0 && bestDistance < ((ring - 1) * cellSize) ** 2) break;
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dy = -ring; dy <= ring; dy++) {
        const onShell = Math.abs(dz) === ring || Math.abs(dy) === ring;
        const step = onShell ? 1 : Math.max(1, 2 * ring);
        for (let dx = -ring; dx <= ring; dx += step) {
          const cx = home[0] + dx;
          const cy = home[1] + dy;
          const cz = home[2] + dz;
          if (cx < 0 || cy < 0 || cz < 0 || cx >= cellsPerAxis || cy >= cellsPerAxis || cz >= cellsPerAxis) continue;
          const cell = cx + cellsPerAxis * (cy + cellsPerAxis * cz);
          for (let slot = starts[cell]; slot < starts[cell + 1]; slot++) {
            const particle = sorted[slot];
            const distance = (origins[particle * 3] - point[0]) ** 2 + (origins[particle * 3 + 1] - point[1]) ** 2 + (origins[particle * 3 + 2] - point[2]) ** 2;
            if (distance < bestDistance || (distance === bestDistance && particle < best)) {
              best = particle;
              bestDistance = distance;
            }
          }
        }
      }
    }
  }
  return best;
}

/**
 * The mesh at `options.time` with each piece carried by the particle nearest to it at birth. A piece moves by what its
 * particle has travelled since birth, turns about its own centre by the particle's spin (`spin: false` keeps it still) and
 * scales about its centre by the particle's size change over life (`scaleMode` of the particles). Pieces whose particle is not
 * born yet stay in place. Pieces whose particle is dead are dropped (`dead: 'drop'`, the default) or kept where the particle died
 * (`dead: 'keep'`). Options: `time` (seconds, 0), `pieces` ('faces' or 'islands'), `dead`, `spin` (true), `maxVertices`.
 * The result has the pieces' own vertices only; the mesh's attributes are not carried over.
 */
export function explodeMesh(mesh, particles, options) {
  const settings = requireOptions(options, 'explodeMesh');
  requireMesh(mesh, 'explodeMesh');
  const system = readParticles(particles, 'explodeMesh');
  const time = requireFiniteNumber(settings.time ?? 0, 'explodeMesh time');
  const pieceMode = requireChoice(settings.pieces ?? 'faces', PIECE_MODES, 'explodeMesh pieces');
  const deadMode = requireChoice(settings.dead ?? 'drop', DEAD_MODES, 'explodeMesh dead');
  const maxVertices = settings.maxVertices ?? EXPLODE_LIMITS.maxVertices;
  if (!Number.isInteger(maxVertices) || maxVertices < 1 || maxVertices > EXPLODE_LIMITS.maxVertices) {
    throw new RangeError(`explodeMesh maxVertices must be a whole number from 1 to ${EXPLODE_LIMITS.maxVertices}, got ${JSON.stringify(settings.maxVertices)}.`);
  }
  if (system.launches.count === 0) throw new RangeError('explodeMesh needs at least one particle; pass particles with a count above 0.');
  if (mesh.faceCount > EXPLODE_LIMITS.maxPieces) throw new RangeError(`explodeMesh takes a mesh of at most ${EXPLODE_LIMITS.maxPieces} faces, got ${mesh.faceCount}; split the mesh or decimate it first.`);
  const pieces = facePieces(mesh, pieceMode);
  const vertexSets = pieces.map(faces => pieceVertices(mesh, faces));
  const totalVertices = vertexSets.reduce((sum, vertices) => sum + vertices.size, 0);
  if (totalVertices > maxVertices) throw new RangeError(`Exploding ${pieces.length} pieces makes ${totalVertices} vertices, over the limit of ${maxVertices}; use a smaller mesh or the islands option.`);
  const centroids = vertexSets.map(vertices => pieceCentroid(mesh, vertices));
  const queries = new Float64Array(pieces.length * 3);
  centroids.forEach((centroid, piece) => queries.set(centroid, piece * 3));
  const owner = nearestParticles(system.launches.origin, system.launches.count, queries, pieces.length);
  return movePieces(mesh, system, { time, deadMode, spin: settings.spin ?? true, pieces, vertexSets, centroids, owner });
}

function movePieces(mesh, system, { time, deadMode, spin, pieces, vertexSets, centroids, owner }) {
  const { launches, forces, scaleMode } = system;
  const state = createState();
  const kept = [];
  for (let piece = 0; piece < pieces.length; piece++) {
    const particle = owner[piece];
    const age = time - launches.birth[particle];
    const born = age >= 0 && launches.birth[particle] < (launches.stop ?? Infinity);
    const dead = born && age >= launches.life[particle];
    if (dead && deadMode === 'drop') continue;
    const sampleTime = dead ? launches.birth[particle] + launches.life[particle] - END_OF_LIFE_MARGIN : time;
    kept.push({ piece, born, transform: born ? pieceTransform(launches, forces, scaleMode, particle, sampleTime, spin, state) : null });
  }
  if (kept.length === 0) throw new RangeError('explodeMesh left no pieces: every particle is dead at this time and dead is "drop"; pass dead: "keep" or an earlier time.');
  const faceOffsets = [0];
  const cornerVertices = [];
  let vertexTotal = 0;
  for (const { piece } of kept) vertexTotal += vertexSets[piece].size;
  const positions = new Float32Array(vertexTotal * 3);
  let base = 0;
  for (const { piece, transform } of kept) {
    writePiece(mesh, vertexSets[piece], centroids[piece], transform, positions, base);
    for (const face of pieces[piece]) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        cornerVertices.push(vertexSets[piece].get(mesh.cornerVertices[corner]) + base);
      }
      faceOffsets.push(cornerVertices.length);
    }
    base += vertexSets[piece].size;
  }
  return createMeshData({ positions, faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}

// What a piece does at `time`: the travel since birth, the turn matrix and the size change over life.
function pieceTransform(launches, forces, scaleMode, particle, time, spin, state) {
  particleStateAt(launches, particle, forces, scaleMode, time, state);
  const travel = [0, 1, 2].map(axis => state.position[axis] - launches.origin[particle * 3 + axis]);
  const matrix = spin ? matrixFromQuaternion(spinQuaternion(launches, particle, state)) : matrixFromQuaternion([0, 0, 0, 1]);
  const size = launches.size[particle];
  const sizeChange = size > 0 ? state.scale / size : 1;
  return { travel, matrix, sizeChange };
}

function writePiece(mesh, vertices, centroid, transform, positions, base) {
  for (const [vertex, local] of vertices) {
    const offset = (base + local) * 3;
    const relative = [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] - centroid[axis]);
    for (let axis = 0; axis < 3; axis++) {
      if (!transform) {
        positions[offset + axis] = mesh.positions[vertex * 3 + axis];
        continue;
      }
      const turned = transform.matrix[axis * 3] * relative[0] + transform.matrix[axis * 3 + 1] * relative[1] + transform.matrix[axis * 3 + 2] * relative[2];
      positions[offset + axis] = centroid[axis] + turned * transform.sizeChange + transform.travel[axis];
    }
  }
}

function liveIndices(launches, time) {
  const live = [];
  for (let index = 0; index < launches.count; index++) {
    if (isLive(launches, index, time)) live.push(index);
  }
  return live;
}

function liveParticles(system, time, label) {
  const live = liveIndices(system.launches, time);
  if (live.length === 0) throw new RangeError(`${label} found no live particle at time ${time}; pass a time between a birth and the end of that particle's life.`);
  return live;
}

// Instance set of the live particles: position, size and a turn from the velocity or the spin.
function instanceSetOf(system, live, time, settings, label) {
  const { launches, forces, scaleMode } = system;
  const orient = requireChoice(settings.orient ?? 'none', ORIENT_MODES, `${label} orient`);
  const sizeOption = settings.size ?? 'particle';
  if (sizeOption !== 'particle' && !(Number.isFinite(sizeOption) && sizeOption > 0)) throw new RangeError(`${label} size must be "particle" or a number above 0, got ${JSON.stringify(sizeOption)}.`);
  const state = createState();
  const positions = new Float32Array(live.length * 3);
  const scales = new Float32Array(live.length * 3);
  const rotations = new Float32Array(live.length * 4);
  const directions = new Float32Array(live.length * 3);
  live.forEach((particle, slot) => {
    particleStateAt(launches, particle, forces, scaleMode, time, state);
    positions.set(state.position, slot * 3);
    scales.fill(sizeOption === 'particle' ? state.scale : sizeOption, slot * 3, slot * 3 + 3);
    rotations.set(orient === 'spin' ? spinQuaternion(launches, particle, state) : [0, 0, 0, 1], slot * 4);
    if (orient === 'velocity') directions.set(travelDirection(system, particle, time, state) ?? [0, 1, 0], slot * 3);
  });
  const set = createInstances({ positions, rotations, scales });
  return orient === 'velocity' ? alignInstances(set, { normals: directions, axis: settings.axis ?? [0, 1, 0] }) : set;
}

/**
 * One mesh with `instanceMesh` copied at each live particle at `options.time`: at the particle's position, as large as the
 * particle (`size` a number sets one size for all), turned along its velocity (`orient: 'velocity'`, the copy's `axis`,
 * default [0, 1, 0], points the way it moves) or by its spin (`orient: 'spin'`), or not turned (`'none'`, the default). The
 * vertex count is checked before building (`maxVertices`, default 250000). Throws when no particle is live.
 */
export function particlesToMesh(particles, instanceMesh, options) {
  const settings = requireOptions(options, 'particlesToMesh');
  const system = readParticles(particles, 'particlesToMesh');
  requireMesh(instanceMesh, 'particlesToMesh');
  const time = requireFiniteNumber(settings.time ?? 0, 'particlesToMesh time');
  const maxVertices = settings.maxVertices ?? EXPLODE_LIMITS.maxVertices;
  if (!Number.isInteger(maxVertices) || maxVertices < 1 || maxVertices > EXPLODE_LIMITS.maxVertices) {
    throw new RangeError(`particlesToMesh maxVertices must be a whole number from 1 to ${EXPLODE_LIMITS.maxVertices}, got ${JSON.stringify(settings.maxVertices)}.`);
  }
  const live = liveParticles(system, time, 'particlesToMesh');
  const totalVertices = live.length * instanceMesh.vertexCount;
  if (totalVertices > maxVertices) throw new RangeError(`particlesToMesh with ${live.length} live particles of a ${instanceMesh.vertexCount} vertex mesh makes ${totalVertices} vertices, over the limit of ${maxVertices}; use fewer particles or a smaller mesh.`);
  return realizeInstances(instanceSetOf(system, live, time, settings, 'particlesToMesh'), instanceMesh, { maxVertices });
}

/**
 * The live particles at `options.time` as plain instance transforms: `[{ particle, matrix }]` where `matrix` is 16 numbers,
 * a 4 x 4 matrix in column-major order (translation at 12 to 14), scale then rotation then translation. `size`, `orient`
 * and `axis` work as in particlesToMesh. Returns an empty list when no particle is live.
 */
export function particlesToInstances(particles, options) {
  const settings = requireOptions(options, 'particlesToInstances');
  const system = readParticles(particles, 'particlesToInstances');
  const time = requireFiniteNumber(settings.time ?? 0, 'particlesToInstances time');
  const live = liveIndices(system.launches, time);
  if (live.length === 0) return [];
  const set = instanceSetOf(system, live, time, settings, 'particlesToInstances');
  return live.map((particle, slot) => ({ particle, matrix: instanceMatrix(set, slot) }));
}

function instanceMatrix(set, slot) {
  const [x, y, z, w] = set.rotations.subarray(slot * 4, slot * 4 + 4);
  const turn = matrixFromQuaternion([x, y, z, w]);
  const scales = set.scales.subarray(slot * 3, slot * 3 + 3);
  const matrix = new Array(16).fill(0);
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) matrix[column * 4 + row] = turn[row * 3 + column] * scales[column];
  }
  for (let axis = 0; axis < 3; axis++) matrix[12 + axis] = set.positions[slot * 3 + axis];
  matrix[15] = 1;
  return matrix;
}
