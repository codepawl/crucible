import { createMeshData, DOMAINS } from './mesh-data.js';
import { vertexNormals } from './mesh-normals.js';
import { weldByPosition } from './mesh-relax.js';
import { solidifyMesh } from './mesh-stack.js';
import { applyMeshEdits } from './mesh-recipe.js';

// Library functions that make a sculpt mask from the shape of a mesh, grow it from seed vertices, or cut the mesh along it.
// The mask is the point attribute `mask` (0 to 1, 1 holds a vertex still), the one the sculpt strokes and filters read.
// Every function returns a new mesh and leaves its input alone. They are not on the MCP `sculpt` schema: library code only.

export const MASK_ATTRIBUTE = 'mask';
export const MAX_MASK_SEEDS = 4096;
export const MAX_MASK_STEPS = 256;
export const MAX_MASK_FALLOFF_STEPS = 64;
export const MAX_MASK_FACTOR = 1000;
export const MAX_MASK_FACES = 1_000_000;
const COLOR_ATTRIBUTE = 'color';
const MAX_COLOR_DISTANCE = Math.sqrt(3);

function fail(name, message) {
  return new RangeError(`${name}: ${message}`);
}

function checkMesh(mesh, name) {
  if (!mesh || typeof mesh.faceCount !== 'number' || !mesh.attributes) throw new TypeError(`${name}: pass a polygon mesh from createMeshData.`);
  if (mesh.faceCount > MAX_MASK_FACES) throw fail(name, `the mesh has ${mesh.faceCount} faces; at most ${MAX_MASK_FACES} are supported. Split the mesh or decimate it first.`);
}

function checkOptions(options, allowed, name) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${name}: options must be an object like { ${allowed[0]} }.`);
  const extra = Object.keys(options).filter(key => !allowed.includes(key));
  if (extra.length) throw new TypeError(`${name}: unknown option ${extra.join(', ')}; this function takes ${allowed.join(', ')}.`);
}

function checkNumber(value, { minimum, maximum, exclusiveMinimum = false }, label, name, example) {
  const belowRange = exclusiveMinimum ? value <= minimum : value < minimum;
  if (typeof value !== 'number' || !Number.isFinite(value) || belowRange || value > maximum) {
    const lower = exclusiveMinimum ? `above ${minimum}` : `at least ${minimum}`;
    throw fail(name, `${label} must be a number ${lower} and at most ${maximum}, such as ${example}; got ${JSON.stringify(value)}.`);
  }
}

function checkBoolean(value, label, name) {
  if (typeof value !== 'boolean') throw fail(name, `${label} must be true or false; got ${JSON.stringify(value)}.`);
}

function withPointMask(mesh, mask) {
  const attributes = Object.fromEntries(DOMAINS.map(domain => [domain, { ...mesh.attributes[domain] }]));
  attributes.point[MASK_ATTRIBUTE] = { data: mask, size: 1 };
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function countAbove(mask, threshold) {
  let count = 0;
  for (const value of mask) if (value >= threshold) count++;
  return count;
}

function smoothstep(fraction) {
  const clamped = Math.min(1, Math.max(0, fraction));
  return clamped * clamped * (3 - 2 * clamped);
}

/** 1 up to `reach`, then a smooth fall to 0 over `falloff` more. */
function bandValue(distance, reach, falloff) {
  if (distance <= reach) return 1;
  if (falloff === 0 || distance >= reach + falloff) return 0;
  return 1 - smoothstep((distance - reach) / falloff);
}

/** Edge neighbours over vertices at distinct positions, so the two sides of a UV seam count as one vertex. */
function weldedGraph(mesh) {
  const { mesh: welded, groupOfVertex } = weldByPosition(mesh);
  const neighbours = Array.from({ length: welded.vertexCount }, () => []);
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2];
    const second = welded.edgeVertices[edge * 2 + 1];
    const length = Math.hypot(
      welded.positions[first * 3] - welded.positions[second * 3],
      welded.positions[first * 3 + 1] - welded.positions[second * 3 + 1],
      welded.positions[first * 3 + 2] - welded.positions[second * 3 + 2],
    );
    neighbours[first].push({ vertex: second, length });
    neighbours[second].push({ vertex: first, length });
  }
  return { neighbours, groupOfVertex, groupCount: welded.vertexCount };
}

/** A binary min-heap of (distance, vertex) entries: nearest first, and the lower vertex index first among equal distances. */
export class DistanceHeap {
  constructor() {
    this.distances = [];
    this.vertices = [];
  }

  get size() {
    return this.vertices.length;
  }

  isBefore(distance, vertex, otherDistance, otherVertex) {
    return distance < otherDistance || (distance === otherDistance && vertex < otherVertex);
  }

  push(distance, vertex) {
    const { distances, vertices } = this;
    let index = vertices.length;
    distances.push(distance);
    vertices.push(vertex);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.isBefore(distance, vertex, distances[parent], vertices[parent])) break;
      distances[index] = distances[parent];
      vertices[index] = vertices[parent];
      index = parent;
    }
    distances[index] = distance;
    vertices[index] = vertex;
  }

  /** Removes the nearest entry and returns its vertex. */
  pop() {
    const { distances, vertices } = this;
    const top = vertices[0];
    const lastDistance = distances.pop();
    const lastVertex = vertices.pop();
    if (vertices.length === 0) return top;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      if (left >= vertices.length) break;
      const right = left + 1;
      const child = right < vertices.length && this.isBefore(distances[right], vertices[right], distances[left], vertices[left]) ? right : left;
      if (!this.isBefore(distances[child], vertices[child], lastDistance, lastVertex)) break;
      distances[index] = distances[child];
      vertices[index] = vertices[child];
      index = child;
    }
    distances[index] = lastDistance;
    vertices[index] = lastVertex;
    return top;
  }
}

/**
 * Shortest distance along edges from any seed, giving up past `limit`. The heap settles the nearest vertex first and the lower
 * vertex index among equals; a vertex queued again at a shorter distance leaves a stale entry that the settled flag skips.
 */
function distancesFromSeeds(neighbours, seedGroups, limit, weightOf) {
  const distance = new Float64Array(neighbours.length).fill(Infinity);
  const done = new Uint8Array(neighbours.length);
  const queue = new DistanceHeap();
  for (const seed of seedGroups) {
    distance[seed] = 0;
    queue.push(0, seed);
  }
  while (queue.size > 0) {
    const next = queue.pop();
    if (done[next]) continue;
    done[next] = 1;
    for (const edge of neighbours[next]) {
      const candidate = distance[next] + weightOf(edge);
      if (candidate >= distance[edge.vertex]) continue;
      distance[edge.vertex] = candidate;
      if (candidate <= limit) queue.push(candidate, edge.vertex);
    }
  }
  return distance;
}

function checkSeeds(mesh, seeds, name) {
  const valid = Array.isArray(seeds) && seeds.length >= 1 && seeds.length <= MAX_MASK_SEEDS
    && seeds.every(seed => Number.isInteger(seed) && seed >= 0 && seed < mesh.vertexCount);
  if (!valid) {
    throw fail(name, `seeds must be a list of 1 to ${MAX_MASK_SEEDS} vertex indices from 0 to ${mesh.vertexCount - 1}, such as [12]; got ${JSON.stringify(seeds)?.slice(0, 80)}.`);
  }
}

function checkExpandOptions(mesh, options) {
  const name = 'expandMask';
  checkOptions(options, ['seeds', 'steps', 'distance', 'falloff'], name);
  checkSeeds(mesh, options.seeds, name);
  const { steps, distance, falloff } = options;
  if ((steps === undefined) === (distance === undefined)) {
    throw fail(name, `pass exactly one of steps (a whole number of edges, such as 2) or distance (a length along the edges, such as 1.5); got steps ${JSON.stringify(steps)} and distance ${JSON.stringify(distance)}.`);
  }
  if (steps !== undefined && !(Number.isInteger(steps) && steps >= 1 && steps <= MAX_MASK_STEPS)) {
    throw fail(name, `steps must be a whole number from 1 to ${MAX_MASK_STEPS}, such as 2; got ${JSON.stringify(steps)}.`);
  }
  if (distance !== undefined) checkNumber(distance, { minimum: 0, maximum: 1e9, exclusiveMinimum: true }, 'distance', name, 1.5);
  if (falloff === undefined) return;
  if (steps !== undefined && !(Number.isInteger(falloff) && falloff >= 0 && falloff <= MAX_MASK_FALLOFF_STEPS)) {
    throw fail(name, `with steps, falloff is a whole number of extra edges from 0 to ${MAX_MASK_FALLOFF_STEPS}, such as 2; got ${JSON.stringify(falloff)}.`);
  }
  if (steps === undefined) checkNumber(falloff, { minimum: 0, maximum: 1e9 }, 'falloff', name, 0.5);
}

/**
 * Mask everything within reach of the seed vertices, measured by `steps` (whole edges) or by `distance` (length along the edges).
 * `falloff` adds a band beyond the reach (extra edges with steps, extra length with distance) where the mask eases from 1 to 0.
 * Returns { mesh, mask, summary: { masked } } with the mask stored as the point attribute `mask`; an older mask is replaced.
 */
export function expandMask(mesh, options = {}) {
  checkMesh(mesh, 'expandMask');
  checkExpandOptions(mesh, options);
  const { seeds, steps, distance, falloff = 0 } = options;
  const { neighbours, groupOfVertex } = weldedGraph(mesh);
  const reach = steps ?? distance;
  const byEdgeCount = steps !== undefined;
  const weightOf = byEdgeCount ? () => 1 : edge => edge.length;
  const fromSeeds = distancesFromSeeds(neighbours, seeds.map(seed => groupOfVertex[seed]), reach + falloff, weightOf);
  // A tiny slack keeps an edge sum such as 0.1 + 0.2 inside a reach of 0.3.
  const slack = byEdgeCount ? 0 : reach * 1e-9;
  const mask = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    mask[vertex] = bandValue(fromSeeds[groupOfVertex[vertex]] - slack, reach, falloff);
  }
  return { mesh: withPointMask(mesh, mask), mask, summary: { masked: countAbove(mask, 0.5) } };
}

function vertexNeighbourLists(mesh) {
  const neighbours = Array.from({ length: mesh.vertexCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    neighbours[first].push(second);
    neighbours[second].push(first);
  }
  return neighbours;
}

/** How far a vertex sits below the average of its neighbours along its normal, in mean edge lengths. Positive means a dent. */
function cavityValues(mesh) {
  const normals = vertexNormals(mesh);
  const neighbours = vertexNeighbourLists(mesh);
  const values = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const around = neighbours[vertex];
    if (around.length === 0) continue;
    const offset = [0, 0, 0];
    let lengthSum = 0;
    for (const other of around) {
      for (let axis = 0; axis < 3; axis++) offset[axis] += mesh.positions[other * 3 + axis] - mesh.positions[vertex * 3 + axis];
      lengthSum += Math.hypot(
        mesh.positions[other * 3] - mesh.positions[vertex * 3],
        mesh.positions[other * 3 + 1] - mesh.positions[vertex * 3 + 1],
        mesh.positions[other * 3 + 2] - mesh.positions[vertex * 3 + 2],
      );
    }
    const meanLength = lengthSum / around.length;
    if (meanLength === 0) continue;
    const alongNormal = (offset[0] * normals[vertex * 3] + offset[1] * normals[vertex * 3 + 1] + offset[2] * normals[vertex * 3 + 2]) / around.length;
    values[vertex] = alongNormal / meanLength;
  }
  return values;
}

/**
 * Mask the dents of a mesh: a vertex that sits below the average of its edge neighbours, along its normal, gets
 * mask = clamp(depth * factor) where depth is that gap in mean edge lengths. Flat and bulging vertices get 0.
 * `invert: true` masks the bulges (peaks and ridges) instead. Returns { mesh, mask, summary: { masked } }.
 */
export function maskByCavity(mesh, options = {}) {
  const name = 'maskByCavity';
  checkMesh(mesh, name);
  checkOptions(options, ['factor', 'invert'], name);
  const { factor = 1, invert = false } = options;
  checkNumber(factor, { minimum: 0, maximum: MAX_MASK_FACTOR, exclusiveMinimum: true }, 'factor', name, 2);
  checkBoolean(invert, 'invert', name);
  const sign = invert ? -1 : 1;
  const cavity = cavityValues(mesh);
  const mask = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) mask[vertex] = Math.min(1, Math.max(0, sign * cavity[vertex] * factor));
  return { mesh: withPointMask(mesh, mask), mask, summary: { masked: countAbove(mask, 0.5) } };
}

function vertexColors(mesh, name) {
  const attribute = mesh.attributes.corner[COLOR_ATTRIBUTE];
  if (!attribute || attribute.size < 3) {
    throw fail(name, `the mesh has no corner attribute "${COLOR_ATTRIBUTE}" with red, green and blue. Paint one with a { "type": "color" } sculpt stroke or a vertex_color edit first.`);
  }
  const sums = new Float64Array(mesh.vertexCount * 3);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    counts[vertex]++;
    for (let channel = 0; channel < 3; channel++) sums[vertex * 3 + channel] += attribute.data[corner * attribute.size + channel];
  }
  return { sums, counts };
}

function checkColor(color, name) {
  const valid = Array.isArray(color) && color.length === 3 && color.every(channel => typeof channel === 'number' && Number.isFinite(channel) && channel >= 0 && channel <= 1);
  if (!valid) throw fail(name, `color must be three numbers from 0 to 1 (red, green, blue), such as [1, 0, 0]; got ${JSON.stringify(color)?.slice(0, 80)}.`);
}

/**
 * Mask the vertices whose colour (the mean of its corner colours in the corner attribute `color`) lies within `threshold`
 * of `color` (straight RGB distance, 0 to 1.732). `falloff` adds a band beyond the threshold where the mask eases to 0.
 * Throws when the mesh carries no colour. Returns { mesh, mask, summary: { masked } }.
 */
export function maskByColor(mesh, options = {}) {
  const name = 'maskByColor';
  checkMesh(mesh, name);
  checkOptions(options, ['color', 'threshold', 'falloff'], name);
  const { color, threshold = 0.1, falloff = 0 } = options;
  checkColor(color, name);
  checkNumber(threshold, { minimum: 0, maximum: MAX_COLOR_DISTANCE }, 'threshold', name, 0.1);
  checkNumber(falloff, { minimum: 0, maximum: MAX_COLOR_DISTANCE }, 'falloff', name, 0.1);
  const { sums, counts } = vertexColors(mesh, name);
  const mask = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (counts[vertex] === 0) continue;
    const gap = Math.hypot(...[0, 1, 2].map(channel => sums[vertex * 3 + channel] / counts[vertex] - color[channel]));
    mask[vertex] = bandValue(gap, threshold, falloff);
  }
  return { mesh: withPointMask(mesh, mask), mask, summary: { masked: countAbove(mask, 0.5) } };
}

function readMask(mesh, name) {
  const attribute = mesh.attributes.point[MASK_ATTRIBUTE];
  if (!attribute || attribute.size !== 1) {
    throw fail(name, `the mesh has no point attribute "${MASK_ATTRIBUTE}". Make one with expandMask, maskByCavity, maskByColor or maskFromFaceSet first, or paint it with a { "type": "mask" } sculpt stroke.`);
  }
  return attribute.data;
}

function faceSplit(mesh, mask, threshold) {
  const masked = [];
  const rest = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    let whole = true;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      if (mask[mesh.cornerVertices[corner]] < threshold) whole = false;
    }
    (whole ? masked : rest).push(face);
  }
  return { masked, rest };
}

function dropFaces(mesh, droppedFaces) {
  if (droppedFaces.length === 0) return mesh;
  return applyMeshEdits(mesh, [{ op: 'delete', select: { faces: droppedFaces } }], { maxVertices: mesh.vertexCount, maxFaces: mesh.faceCount }).mesh;
}

function checkThreshold(options, name) {
  const { threshold = 0.5 } = options;
  checkNumber(threshold, { minimum: 0, maximum: 1, exclusiveMinimum: true }, 'threshold', name, 0.5);
  return threshold;
}

/**
 * A new mesh from the faces whose every vertex has mask at or above `threshold` (default 0.5). Unused vertices are dropped and
 * the attributes follow their faces. With `thickness` the piece is given depth by solidifyMesh (`offset` -1 to 1, default -1).
 * Returns { mesh, summary: { faces, source } }. Throws when no face qualifies.
 */
export function extractMask(mesh, options = {}) {
  const name = 'extractMask';
  checkMesh(mesh, name);
  checkOptions(options, ['threshold', 'thickness', 'offset'], name);
  const threshold = checkThreshold(options, name);
  const { thickness, offset = -1 } = options;
  if (thickness !== undefined) checkNumber(thickness, { minimum: 0, maximum: 1e9, exclusiveMinimum: true }, 'thickness', name, 0.1);
  checkNumber(offset, { minimum: -1, maximum: 1 }, 'offset', name, -1);
  const { masked, rest } = faceSplit(mesh, readMask(mesh, name), threshold);
  if (masked.length === 0) throw fail(name, `no face has all of its vertices at mask ${threshold} or above. Lower threshold or mask a larger region.`);
  const piece = dropFaces(mesh, rest);
  const result = thickness === undefined ? piece : solidifyMesh(piece, { thickness, offset });
  return { mesh: result, summary: { faces: masked.length, source: mesh.faceCount } };
}

/**
 * Split a mesh into the masked part (faces whose every vertex has mask at or above `threshold`) and everything else.
 * The two face counts add up to the source. The cut is left open; nothing fills the hole. Returns { masked, rest, summary }.
 * Throws when either side would be empty, because there is nothing to split.
 */
export function sliceMask(mesh, options = {}) {
  const name = 'sliceMask';
  checkMesh(mesh, name);
  checkOptions(options, ['threshold'], name);
  const threshold = checkThreshold(options, name);
  const { masked, rest } = faceSplit(mesh, readMask(mesh, name), threshold);
  if (masked.length === 0 || rest.length === 0) {
    const side = masked.length === 0 ? 'no face has all of its vertices' : 'every face has all of its vertices';
    throw fail(name, `${side} at mask ${threshold} or above, so there is nothing to split. Change threshold or the mask.`);
  }
  return {
    masked: dropFaces(mesh, rest),
    rest: dropFaces(mesh, masked),
    summary: { maskedFaces: masked.length, restFaces: rest.length },
  };
}
