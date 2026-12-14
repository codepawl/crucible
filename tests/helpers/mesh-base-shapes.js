import assert from 'node:assert/strict';
import { createBaseShape, BASE_SHAPES, DEFAULT_BASE_SHAPE_VERTEX_CAP } from '../../src/mesh-base-shapes.js';
import { meshTags } from '../../src/mesh.js';
import { vertexGroupNames } from '../../src/mesh-data.js';

// Stated quality bounds. Measured values are in the pull request.
export const EDGE_LENGTH_RATIO_LIMIT = 2.5;
export const QUAD_SHARE_LIMIT = 0.99;
export const SMALLEST_FACE_AREA_SHARE = 0.005;
export const HEIGHT_TOLERANCE = 1e-6;
export const SYMMETRY_TOLERANCE = 1e-9;

export function createShapeCache() {
  const built = new Map();
  return function shapeAt(name, detail, extra = {}) {
    const key = `${name}|${detail}|${JSON.stringify(extra)}`;
    if (!built.has(key)) built.set(key, createBaseShape(name, { detail, ...extra }));
    return built.get(key);
  };
}

function cornersOf(mesh, face) {
  return Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1]));
}

function triangleNormal(positions, first, second, third) {
  const origin = first * 3;
  const toSecond = second * 3;
  const toThird = third * 3;
  const ux = positions[toSecond] - positions[origin];
  const uy = positions[toSecond + 1] - positions[origin + 1];
  const uz = positions[toSecond + 2] - positions[origin + 2];
  const vx = positions[toThird] - positions[origin];
  const vy = positions[toThird + 1] - positions[origin + 1];
  const vz = positions[toThird + 2] - positions[origin + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

export function inspect(mesh) {
  const positions = mesh.positions;
  const edgeUses = new Map();
  const edgeLengths = [];
  const faceAreas = [];
  let volume = 0;
  let foldedQuads = 0;
  let quads = 0;
  const parent = Int32Array.from({ length: mesh.vertexCount }, (value, index) => index);
  const find = vertex => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  for (let face = 0; face < mesh.faceCount; face++) {
    const corners = cornersOf(mesh, face);
    if (corners.length === 4) quads++;
    let area = 0;
    const normals = [];
    for (let corner = 1; corner + 1 < corners.length; corner++) {
      const normal = triangleNormal(positions, corners[0], corners[corner], corners[corner + 1]);
      normals.push(normal);
      area += Math.hypot(...normal) / 2;
      volume += (positions[corners[0] * 3] * normal[0] + positions[corners[0] * 3 + 1] * normal[1] + positions[corners[0] * 3 + 2] * normal[2]) / 6;
    }
    if (normals.length === 2 && normals[0][0] * normals[1][0] + normals[0][1] * normals[1][1] + normals[0][2] * normals[1][2] <= 0) foldedQuads++;
    faceAreas.push(area);
    corners.forEach((vertex, index) => {
      const next = corners[(index + 1) % corners.length];
      const key = Math.min(vertex, next) * 4_194_304 + Math.max(vertex, next);
      if (!edgeUses.has(key)) {
        edgeUses.set(key, 0);
        edgeLengths.push(Math.hypot(positions[vertex * 3] - positions[next * 3], positions[vertex * 3 + 1] - positions[next * 3 + 1], positions[vertex * 3 + 2] - positions[next * 3 + 2]));
      }
      edgeUses.set(key, edgeUses.get(key) + 1);
      parent[find(vertex)] = find(next);
    });
  }
  edgeLengths.sort((first, second) => first - second);
  faceAreas.sort((first, second) => first - second);
  const roots = new Set();
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) roots.add(find(vertex));
  return {
    edgesNotShared: [...edgeUses.values()].filter(count => count !== 2).length,
    euler: mesh.vertexCount - edgeUses.size + mesh.faceCount,
    components: roots.size,
    volume,
    foldedQuads,
    quadShare: quads / mesh.faceCount,
    edgeRatio: edgeLengths[edgeLengths.length - 1] / edgeLengths[edgeLengths.length >> 1],
    smallestAreaShare: faceAreas[0] / faceAreas[faceAreas.length >> 1],
    repeatedCorners: Array.from({ length: mesh.faceCount }, (value, face) => new Set(cornersOf(mesh, face)).size !== mesh.faceOffsets[face + 1] - mesh.faceOffsets[face]).filter(Boolean).length,
  };
}

export function heightOf(mesh) {
  let low = Infinity;
  let high = -Infinity;
  for (let offset = 1; offset < mesh.positions.length; offset += 3) {
    low = Math.min(low, mesh.positions[offset]);
    high = Math.max(high, mesh.positions[offset]);
  }
  return { low, high };
}

export function assertMirrorImages(mesh, other = mesh) {
  const keys = new Set();
  const positions = other.positions;
  for (let offset = 0; offset < positions.length; offset += 3) keys.add(`${positions[offset] + 0}|${positions[offset + 1]}|${positions[offset + 2]}`);
  let unmatched = 0;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    if (!keys.has(`${-mesh.positions[offset] + 0}|${mesh.positions[offset + 1]}|${mesh.positions[offset + 2]}`)) unmatched++;
  }
  assert.equal(unmatched, 0, `${unmatched} vertices have no mirror image within ${SYMMETRY_TOLERANCE}`);
}

export function assertSolid(mesh, label) {
  const report = inspect(mesh);
  assert.equal(report.edgesNotShared, 0, `${label}: every edge must join exactly two faces`);
  assert.equal(report.euler, 2, `${label}: Euler characteristic of one closed sphere-like surface`);
  assert.equal(report.components, 1, `${label}: one connected piece`);
  assert.ok(report.volume > 0, `${label}: signed volume ${report.volume} must be positive (outward winding)`);
  assert.equal(report.foldedQuads, 0, `${label}: no folded quads`);
  assert.equal(report.repeatedCorners, 0, `${label}: no face repeats a vertex`);
  assert.ok(report.smallestAreaShare > SMALLEST_FACE_AREA_SHARE, `${label}: smallest face is ${report.smallestAreaShare} of the median`);
  return report;
}

export function tagExtent(mesh, tag, axis) {
  const flags = mesh.attributes.face[`tag:${tag}`].data;
  let low = Infinity;
  let high = -Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!flags[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const value = mesh.positions[mesh.cornerVertices[corner] * 3 + axis];
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  return { low, high, length: high - low };
}

export function widthAt(mesh, tag, low, high) {
  const flags = mesh.attributes.face[`tag:${tag}`].data;
  let left = Infinity;
  let right = -Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!flags[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner] * 3;
      const height = mesh.positions[vertex + 1];
      if (height < low || height > high) continue;
      left = Math.min(left, mesh.positions[vertex]);
      right = Math.max(right, mesh.positions[vertex]);
    }
  }
  return { width: right - left, gap: left };
}

export function assertShapeDetail(name, detail, shapeAt) {
  const mesh = shapeAt(name, detail);
  const report = assertSolid(mesh, `${name} detail ${detail}`);
  assert.ok(report.quadShare >= QUAD_SHARE_LIMIT, `quad share ${report.quadShare}`);
  assert.ok(report.edgeRatio < EDGE_LENGTH_RATIO_LIMIT, `longest edge over median edge is ${report.edgeRatio}`);
  const { low, high } = heightOf(mesh);
  assert.ok(Math.abs(high - low - 1) < HEIGHT_TOLERANCE, `height ${high - low}`);
  assert.equal(low, 0, 'stands on y = 0');
  assert.ok(mesh.vertexCount <= DEFAULT_BASE_SHAPE_VERTEX_CAP);
  if (name !== 'hand') assertMirrorImages(mesh);
}

export function assertShapeRegionsAndTags(name, shapeAt) {
  const mesh = shapeAt(name, 2);
  const groups = vertexGroupNames(mesh);
  assert.ok(groups.length >= 3, 'at least three regions');
  for (const group of groups) assert.ok(BASE_SHAPES[name].regions.includes(group), `${group} is a listed region`);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    let total = 0;
    for (const group of groups) total += mesh.attributes.point[`group:${group}`].data[vertex];
    assert.ok(Math.abs(total - 1) < 1e-5, `vertex ${vertex} has group weight ${total}`);
  }
  const tags = meshTags(mesh);
  assert.deepEqual([...tags].sort(), [...groups].sort());
  for (let face = 0; face < mesh.faceCount; face++) {
    assert.ok(tags.some(tag => mesh.attributes.face[`tag:${tag}`].data[face] === 1), `face ${face} has no tag`);
  }
}

export function assertShapeDeterministic(name) {
  const options = { detail: 1, size: 1.7 };
  const first = createBaseShape(name, options);
  const second = createBaseShape(name, options);
  assert.deepEqual(Buffer.from(first.positions.buffer), Buffer.from(second.positions.buffer));
  assert.deepEqual(Buffer.from(first.cornerVertices.buffer), Buffer.from(second.cornerVertices.buffer));
}

export function assertShapeSizeBounds(name) {
  for (const size of [0.01, 4]) {
    const { low, high } = heightOf(createBaseShape(name, { detail: 0, size }));
    assert.ok(Math.abs(high - low - size) < HEIGHT_TOLERANCE, `size ${size} gave height ${high - low}`);
  }
}

export function assertShapeProportionExtremes(name) {
  const parameters = BASE_SHAPES[name].parameters;
  const variants = [];
  for (const [parameter, { min, max }] of Object.entries(parameters)) variants.push({ [parameter]: min }, { [parameter]: max });
  variants.push(Object.fromEntries(Object.entries(parameters).map(([parameter, { min }]) => [parameter, min])));
  variants.push(Object.fromEntries(Object.entries(parameters).map(([parameter, { max }]) => [parameter, max])));
  const details = name === 'biped' ? [0, 1, 2] : [0, 1];
  for (const variant of variants) {
    for (const detail of details) {
      if (detail === 2 && !('limbThickness' in variant)) continue;
      const mesh = createBaseShape(name, { detail, ...variant });
      assertSolid(mesh, `${name} detail ${detail} ${JSON.stringify(variant)}`);
      if (name !== 'hand' && detail === 0) assertMirrorImages(mesh);
    }
  }
}
