import { mat3, vec3 } from 'gl-matrix';
import { glassEllipsoid } from './primitive-depth.js';

// Match UV seams by position. A boundary, duplicate or inconsistent winding
// cannot define a medium. Never weld a small air gap with a distance threshold.
function closedMesh({ positions, indices }) {
  const vertices = new Map();
  const ids = new Uint32Array(positions.length / 3);
  for (let i = 0; i < positions.length; i += 3) {
    const key = positions[i] + ',' + positions[i + 1] + ',' + positions[i + 2];
    if (!vertices.has(key)) vertices.set(key, vertices.size);
    ids[i / 3] = vertices.get(key);
  }
  const edges = new Set();
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = ids[indices[i + j]];
      const b = ids[indices[i + (j + 1) % 3]];
      const key = a * vertices.size + b;
      if (a === b || edges.has(key)) return false;
      edges.add(key);
    }
  }
  for (const edge of edges) {
    if (!edges.has(edge % vertices.size * vertices.size + Math.floor(edge / vertices.size))) return false;
  }
  return edges.size > 0;
}

// A posed mesh carries world positions but its original normals belong to
// the rest pose. Accumulate area normals across UV seams, retaining creases.
function posedNormals({ positions, indices, normals }) {
  const groups = new Map();
  const sums = [];
  for (let i = 0; i < positions.length; i += 3) {
    const key = positions.slice(i, i + 3).join() + ':' + normals?.slice(i, i + 3).join();
    if (!groups.has(key)) groups.set(key, vec3.create());
    sums.push(groups.get(key));
  }
  const edge = vec3.create();
  const face = vec3.create();
  for (let i = 0; i < indices.length; i += 3) {
    const start = indices[i] * 3;
    for (let axis = 0; axis < 3; axis++) {
      edge[axis] = positions[indices[i + 1] * 3 + axis] - positions[start + axis];
      face[axis] = positions[indices[i + 2] * 3 + axis] - positions[start + axis];
    }
    vec3.cross(face, edge, face);
    for (let j = i; j < i + 3; j++) {
      const sum = sums[indices[j]];
      vec3.add(sum, sum, face);
    }
  }
  const result = new Float32Array(positions.length);
  sums.forEach((sum, i) => result.set(sum, i * 3));
  return result;
}

export function glassVolume(view, first) {
  const { source, matrix, geometry } = view;
  const { material } = source;
  if (!(material.thickness > 0) || material.mediumContinues || material.doubleSided || material.normalMap ||
      material.alphaMode === 'mask' || material.opacity < 1 || view.planes?.length || source.lods?.length || source.assembly || source.crowd) return null;
  const inverse = mat3.fromMat4(mat3.create(), matrix);
  if (!mat3.invert(inverse, inverse)) return null;
  const analytic = Boolean(glassEllipsoid(view));
  if (!analytic && !closedMesh(geometry)) return null;
  return { first, inverse, analytic, view };
}

// Every segment between two interfaces lies within their combined bounds.
// Opaque geometry outside can only be hit by the final outgoing ray.
export function separateOpaque(volumes, triangles, end) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { analytic, view } of volumes) {
    if (!analytic) return false;
    const { matrix } = view;
    for (let axis = 0; axis < 3; axis++) {
      const radius = Math.hypot(matrix[axis], matrix[axis + 4], matrix[axis + 8]);
      low[axis] = Math.min(low[axis], matrix[12 + axis] - radius);
      high[axis] = Math.max(high[axis], matrix[12 + axis] + radius);
    }
  }
  for (let i = 0; i < end; i++) {
    const triangle = triangles[i];
    let outside = false;
    for (let axis = 0; axis < 3; axis++) {
      const first = triangle[axis];
      const second = triangle[4 + axis];
      const third = triangle[8 + axis];
      if (Math.max(first, second, third) <= low[axis] || Math.min(first, second, third) >= high[axis]) outside = true;
    }
    if (!outside) return false;
  }
  return true;
}

// All addresses in the header and shader are RGBA texel indices. Store
// normals only for mesh leaves, independent of BVH traversal order.
export function packVolumes(volumes, accurate) {
  if (volumes.length > 1 && volumes.some(volume => volume?.view.source.material.map)) return null;
  if (!volumes.length || volumes.length > (accurate ? 24 : 8) || volumes.some(volume => !volume)) return null;
  const corners = volumes.reduce((total, volume) => total + (volume.analytic ? 0 : volume.view.geometry.indices.length), 0);
  const data = new Float32Array(4 + volumes.length * 24 + corners * 4);
  data[0] = volumes.length;
  data[3] = accurate ? 64 : 24;
  let cursor = 4 + volumes.length * 24;
  for (const [index, { first, inverse, analytic, view }] of volumes.entries()) {
    const { matrix, geometry, source: { material, skin, morph } } = view;
    const offset = 4 + index * 24;
    data.set([matrix[12], matrix[13], matrix[14], Number(analytic)], offset);
    for (let i = 0; i < 3; i++) data.set(inverse.subarray(i * 3, i * 3 + 3), offset + 4 + i * 4);
    const tint = material.attenuationColor ?? [1, 1, 1];
    const distance = material.attenuationDistance ?? Infinity;
    for (let i = 0; i < 3; i++) {
      data[offset + 16 + i] = Math.log(Math.min(1, Math.max(0.001, tint[i]))) / distance;
      data[offset + 20 + i] = (material.color?.[i] ?? 1) * material.transmission;
    }
    data[offset + 19] = material.ior ?? 1.5;
    if (analytic) continue;
    data[offset + 23] = cursor / 4 - first * 3;
    const normals = skin || morph ? posedNormals(geometry) : geometry.normals;
    const transform = mat3.transpose(mat3.create(), inverse);
    const normal = vec3.create();
    for (const vertex of geometry.indices) {
      if (normals) {
        const start = vertex * 3;
        vec3.set(normal, normals[start], normals[start + 1], normals[start + 2]);
        vec3.transformMat3(normal, normal, transform);
        data.set(vec3.normalize(normal, normal), cursor);
      }
      cursor += 4;
    }
  }
  return data;
}
