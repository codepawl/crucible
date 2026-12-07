import { createMeshData, DOMAINS } from './mesh-data.js';
import { faceNormals } from './mesh-normals.js';
import { cornerCycles, cornerFaces, edgeCornerTable, UnionFind } from './mesh-topology.js';
import { bounds2d, packIslands, requireUvMargin, UV_PACK_SHAPES, UV_ROTATION_METHODS } from './mesh-uv.js';
import { requireFiniteInRange } from './modeling-limits.js';

// Projected UVs: cube, cylinder, sphere, and angle-based smart mapping; exact packing (`aabb`, `convex`, `concave`);
// and `warpUv` transform with optional vertex group weights.

export const UV_PROJECTION_MODES = Object.freeze(['cube', 'cylinder', 'sphere', 'smart']);
const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const TWO_PI = Math.PI * 2;
const SAME_UV = 1e-6;
// A cylinder face whose normal leans more than 45 degrees along the axis is a cap and projects flat.
const CAP_THRESHOLD = Math.SQRT1_2;

let uvPackAccelerator = null;

/** Registers an optional accelerator for `packUvIslands`, returning null to fall back to JavaScript. */
export function setUvPackAccelerator(accelerator) {
  uvPackAccelerator = typeof accelerator === 'function' ? accelerator : null;
}

function requireOneOf(field, value, allowed) {
  if (!allowed.includes(value)) throw new RangeError(`projectUv: ${field} was ${value}; pass one of ${allowed.join(', ')}.`);
}

function withCornerUv(mesh, uv) {
  const attributes = {};
  for (const domain of DOMAINS) attributes[domain] = { ...mesh.attributes[domain] };
  attributes.corner.uv = { data: uv, size: 2 };
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function boundsCenter(mesh) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[vertex * 3 + axis];
      low[axis] = Math.min(low[axis], value);
      high[axis] = Math.max(high[axis], value);
    }
  }
  return low.map((value, axis) => (value + high[axis]) / 2);
}

function cornerPoint(mesh, corner, center) {
  const vertex = mesh.cornerVertices[corner];
  return [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] - center[axis]);
}

/** Flat projection along the face's dominant axis, mirrored on the negative side so the picture is never reversed. */
function projectFlat(point, normalAxis, normalNegative) {
  const first = (normalAxis + 1) % 3;
  const second = (normalAxis + 2) % 3;
  return [normalNegative ? -point[first] : point[first], point[second]];
}

function dominantAxis(normals, face) {
  let best = 0;
  for (let axis = 1; axis < 3; axis++) {
    if (Math.abs(normals[face * 3 + axis]) > Math.abs(normals[face * 3 + best])) best = axis;
  }
  return best;
}

/** Longitude of each corner, shifted by whole turns to lie within half a turn of the face's first measurable corner. */
function faceLongitudes(mesh, face, axis, center) {
  const first = (axis + 1) % 3;
  const second = (axis + 2) % 3;
  const angles = [];
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    const point = cornerPoint(mesh, corner, center);
    const onAxis = Math.hypot(point[first], point[second]) < 1e-9;
    angles.push(onAxis ? null : Math.atan2(point[second], point[first]));
  }
  const reference = angles.find(angle => angle !== null) ?? 0;
  return angles.map(angle => {
    if (angle === null) return reference;
    let shifted = angle;
    while (shifted - reference > Math.PI) shifted -= TWO_PI;
    while (shifted - reference < -Math.PI) shifted += TWO_PI;
    return shifted;
  });
}

function meanDistance(mesh, center, distanceOf) {
  let total = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const point = [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] - center[axis]);
    total += distanceOf(point);
  }
  const mean = mesh.vertexCount ? total / mesh.vertexCount : 0;
  return mean > 1e-9 ? mean : 1;
}

/** Corner uv in mesh units for one projection, before packing. */
function projectCorners(mesh, mode, axis) {
  const center = boundsCenter(mesh);
  const { normals } = faceNormals(mesh);
  const uv = new Float32Array(mesh.cornerCount * 2);
  const first = (axis + 1) % 3;
  const second = (axis + 2) % 3;
  const radius = mode === 'cylinder'
    ? meanDistance(mesh, center, point => Math.hypot(point[first], point[second]))
    : meanDistance(mesh, center, point => Math.hypot(point[0], point[1], point[2]));
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const isCap = mode === 'cylinder' && Math.abs(normals[face * 3 + axis]) > CAP_THRESHOLD;
    const longitudes = mode === 'cube' || isCap ? null : faceLongitudes(mesh, face, axis, center);
    const flatAxis = mode === 'cube' ? dominantAxis(normals, face) : axis;
    for (let corner = start; corner < end; corner++) {
      const point = cornerPoint(mesh, corner, center);
      let u;
      let v;
      if (!longitudes) {
        [u, v] = projectFlat(point, flatAxis, normals[face * 3 + flatAxis] < 0);
      } else if (mode === 'cylinder') {
        u = longitudes[corner - start] * radius;
        v = point[axis];
      } else {
        u = longitudes[corner - start] * radius;
        v = Math.asin(Math.max(-1, Math.min(1, point[axis] / Math.max(Math.hypot(point[0], point[1], point[2]), 1e-12)))) * radius;
      }
      uv[corner * 2] = u;
      uv[corner * 2 + 1] = v;
    }
  }
  return uv;
}

/** Faces joined across edges where both faces agree on the uv of both ends form one island. */
function uvIslands(mesh, uv) {
  const table = edgeCornerTable(mesh);
  const { nextCorner } = cornerCycles(mesh);
  const faceOfCorner = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) faceOfCorner[corner] = face;
  }
  const same = (left, right) => Math.abs(uv[left * 2] - uv[right * 2]) <= SAME_UV && Math.abs(uv[left * 2 + 1] - uv[right * 2 + 1]) <= SAME_UV;
  const faces = new UnionFind(mesh.faceCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const first = table.edgeCorners[table.edgeOffsets[edge]];
    const second = table.edgeCorners[table.edgeOffsets[edge] + 1];
    if (same(first, nextCorner[second]) && same(nextCorner[first], second)) faces.union(faceOfCorner[first], faceOfCorner[second]);
  }
  const islands = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const root = faces.find(face);
    if (!islands.has(root)) islands.set(root, []);
    islands.get(root).push(face);
  }
  return [...islands.values()];
}

/** Smart UV projection: cluster faces within `angleLimit` degrees and flatten onto each island's mean normal plane. */
function smartProjectCorners(mesh, angleLimitDegrees) {
  const { normals, areas } = faceNormals(mesh);
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const adjacency = Array.from({ length: mesh.faceCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const faceA = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge]]];
    const faceB = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge] + 1]];
    if (faceA === faceB) continue;
    adjacency[faceA].push(faceB);
    adjacency[faceB].push(faceA);
  }
  const cosLimit = Math.cos((angleLimitDegrees * Math.PI) / 180);
  const order = Array.from({ length: mesh.faceCount }, (_, face) => face).sort((a, b) => areas[b] - areas[a] || a - b);
  const visited = new Uint8Array(mesh.faceCount);
  const uv = new Float32Array(mesh.cornerCount * 2);

  for (const seed of order) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    const cluster = [seed];
    const seedWeight = Math.max(areas[seed], 1e-12);
    const sumNormal = [normals[seed * 3] * seedWeight, normals[seed * 3 + 1] * seedWeight, normals[seed * 3 + 2] * seedWeight];
    for (let head = 0; head < cluster.length; head++) {
      const current = cluster[head];
      const len = Math.hypot(sumNormal[0], sumNormal[1], sumNormal[2]) || 1;
      const meanNormal = [sumNormal[0] / len, sumNormal[1] / len, sumNormal[2] / len];
      for (const neighbor of adjacency[current]) {
        if (visited[neighbor]) continue;
        const edgeDot = normals[current * 3] * normals[neighbor * 3]
          + normals[current * 3 + 1] * normals[neighbor * 3 + 1]
          + normals[current * 3 + 2] * normals[neighbor * 3 + 2];
        const clusterDot = meanNormal[0] * normals[neighbor * 3]
          + meanNormal[1] * normals[neighbor * 3 + 1]
          + meanNormal[2] * normals[neighbor * 3 + 2];
        if (edgeDot < cosLimit - 1e-9 || clusterDot < cosLimit - 1e-9) continue;
        visited[neighbor] = 1;
        cluster.push(neighbor);
        const weight = Math.max(areas[neighbor], 1e-12);
        sumNormal[0] += normals[neighbor * 3] * weight;
        sumNormal[1] += normals[neighbor * 3 + 1] * weight;
        sumNormal[2] += normals[neighbor * 3 + 2] * weight;
      }
    }
    const len = Math.hypot(sumNormal[0], sumNormal[1], sumNormal[2]) || 1;
    const normal = [sumNormal[0] / len, sumNormal[1] / len, sumNormal[2] / len];
    const reference = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const tx = reference[1] * normal[2] - reference[2] * normal[1];
    const ty = reference[2] * normal[0] - reference[0] * normal[2];
    const tz = reference[0] * normal[1] - reference[1] * normal[0];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    const tangent = [tx / tLen, ty / tLen, tz / tLen];
    const bitangent = [
      normal[1] * tangent[2] - normal[2] * tangent[1],
      normal[2] * tangent[0] - normal[0] * tangent[2],
      normal[0] * tangent[1] - normal[1] * tangent[0],
    ];
    for (const face of cluster) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const vertex = mesh.cornerVertices[corner];
        const px = mesh.positions[vertex * 3];
        const py = mesh.positions[vertex * 3 + 1];
        const pz = mesh.positions[vertex * 3 + 2];
        uv[corner * 2] = px * tangent[0] + py * tangent[1] + pz * tangent[2];
        uv[corner * 2 + 1] = px * bitangent[0] + py * bitangent[1] + pz * bitangent[2];
      }
    }
  }
  return uv;
}

function requireBoolean(name, value) {
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be true or false.`);
}

/**
 * Pack the uv islands of corner attribute `uv` into the unit square with one common scale, so texel density keeps its
 * ratio between islands. Supports `shape` (`aabb`, `convex`, `concave`) and `rotationMethod` (`none`, `axis_aligned`,
 * `cardinal`, `any`) plus legacy `rotate`.
 */
export function packUvIslands(mesh, { margin = 0.01, rotate = true, shape = 'aabb', rotationMethod } = {}) {
  requireUvMargin('packUvIslands', margin);
  requireBoolean('rotate', rotate);
  requireOneOf('shape', shape, UV_PACK_SHAPES);
  const resolvedRotation = rotationMethod ?? (rotate ? 'axis_aligned' : 'none');
  requireOneOf('rotationMethod', resolvedRotation, UV_ROTATION_METHODS);
  const uv = mesh.attributes.corner.uv?.data;
  if (!uv) throw new RangeError('the mesh has no uv to pack. Put uv_unwrap, or uv_project with pack false, before uv_pack.');
  const islands = uvIslands(mesh, uv);
  if (!islands.length) return { mesh, islands: 0 };
  const accelerated = uvPackAccelerator?.(mesh, { margin, shape, rotationMethod: resolvedRotation, islandCount: islands.length });
  if (accelerated) return { mesh: accelerated.mesh, islands: accelerated.islands };
  const placed = islands.map(faces => {
    const corners = [];
    const cornerToLocal = new Map();
    for (const face of faces) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        cornerToLocal.set(corner, corners.length);
        corners.push(corner);
      }
    }
    const triangles = [];
    for (const face of faces) {
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      const first = cornerToLocal.get(start);
      for (let corner = start + 1; corner < end - 1; corner++) {
        triangles.push([first, cornerToLocal.get(corner), cornerToLocal.get(corner + 1)]);
      }
    }
    const points = corners.map(corner => [uv[corner * 2], uv[corner * 2 + 1]]);
    return { corners, points, triangles, box: bounds2d(points), offset: [0, 0] };
  });
  const scale = packIslands(placed, margin, { shape, rotationMethod: resolvedRotation });
  const packed = new Float32Array(mesh.cornerCount * 2);
  for (const item of placed) {
    item.corners.forEach((corner, index) => {
      packed[corner * 2] = margin + (item.points[index][0] + item.offset[0]) * scale;
      packed[corner * 2 + 1] = margin + (item.points[index][1] + item.offset[1]) * scale;
    });
  }
  return { mesh: withCornerUv(mesh, packed), islands: placed.length };
}

/**
 * Project the mesh to uv. mode cube: each face by its dominant axis; cylinder: side faces wrap around axis; sphere:
 * longitude and latitude; smart: angle-based planar clusters within `angleLimit` degrees.
 */
export function projectUv(mesh, { mode = 'cube', axis = 'y', pack = true, margin = 0.01, rotate = true, angleLimit = 66, shape = 'aabb', rotationMethod } = {}) {
  requireOneOf('mode', mode, UV_PROJECTION_MODES);
  requireOneOf('axis', axis, Object.keys(AXIS_INDEX));
  requireUvMargin('projectUv', margin);
  requireBoolean('pack', pack);
  requireBoolean('rotate', rotate);
  requireFiniteInRange('projectUv', 'angleLimit', angleLimit, 1, 89);
  requireOneOf('shape', shape, UV_PACK_SHAPES);
  const resolvedRotation = rotationMethod ?? (rotate ? 'axis_aligned' : 'none');
  requireOneOf('rotationMethod', resolvedRotation, UV_ROTATION_METHODS);
  const uv = mode === 'smart'
    ? smartProjectCorners(mesh, angleLimit)
    : projectCorners(mesh, mode, AXIS_INDEX[axis]);
  const projected = withCornerUv(mesh, uv);
  if (!pack) return { mesh: projected, islands: uvIslands(projected, projected.attributes.corner.uv.data).length };
  return packUvIslands(projected, { margin, rotate, shape, rotationMethod: resolvedRotation });
}

/**
 * Transform existing corner UVs around `center` by `scale`, `rotation` (degrees), and `offset`, optionally weighted
 * per vertex by vertex group `group`.
 */
export function warpUv(mesh, { offset = [0, 0], scale = [1, 1], rotation = 0, center = [0.5, 0.5], group } = {}) {
  const uv = mesh.attributes.corner.uv?.data;
  if (!uv) throw new RangeError('the mesh has no uv to warp. Put uv_unwrap or uv_project before uv_warp.');
  let weights = null;
  if (group !== undefined) {
    weights = mesh.attributes.point[`group:${group}`]?.data;
    if (!weights) throw new RangeError(`the mesh has no vertex group "${group}". Create it with vertex_group before uv_warp.`);
  }
  const scalePair = Array.isArray(scale) ? scale : [scale, scale];
  const radians = (rotation * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const warped = new Float32Array(uv.length);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const sourceU = uv[corner * 2];
    const sourceV = uv[corner * 2 + 1];
    const localU = (sourceU - center[0]) * scalePair[0];
    const localV = (sourceV - center[1]) * scalePair[1];
    const targetU = center[0] + (localU * cosine - localV * sine) + offset[0];
    const targetV = center[1] + (localU * sine + localV * cosine) + offset[1];
    const influence = weights ? Math.max(0, Math.min(1, weights[mesh.cornerVertices[corner]])) : 1;
    warped[corner * 2] = sourceU + (targetU - sourceU) * influence;
    warped[corner * 2 + 1] = sourceV + (targetV - sourceV) * influence;
  }
  return { mesh: withCornerUv(mesh, warped), warpedCorners: mesh.cornerCount };
}
