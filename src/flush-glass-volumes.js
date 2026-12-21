import { mat3, vec3 } from 'gl-matrix';
import { glassEllipsoid } from './primitive-depth.js';

import { glassBoundary } from './flush-glass-boundaries.js';
import { volumeHierarchy } from './flush-glass-hierarchy.js';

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

export function glassVolume(view, boundaries) {
  const { source, matrix, geometry } = view;
  const { material } = source;
  if (!(material.thickness > 0) || material.mediumContinues || material.doubleSided || material.normalMap ||
      material.alphaMode === 'mask' || (material.opacity ?? 1) + (material.opacityBias ?? 0) < 1 || view.planes?.length || source.lods?.length || source.assembly || source.crowd) return null;
  const inverse = mat3.fromMat4(mat3.create(), matrix);
  if (!mat3.invert(inverse, inverse)) return null;
  const analytic = Boolean(glassEllipsoid(view));
  if (analytic && !material.glassBoundary) return { inverse, analytic, view };
  if (!boundaries.has(geometry)) boundaries.set(geometry, new Map());
  const variants = boundaries.get(geometry);
  const key = (material.glassBoundary ?? 'auto') + '/' + material.thickness;
  if (!variants.has(key)) variants.set(key, glassBoundary(geometry, material));
  const boundary = variants.get(key);
  if (!boundary) return null;
  return { inverse, analytic: false, view, boundary };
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

export function packVolumes(volumes, accurate, history) {
  return volumeHierarchy(volumes, accurate, ({ boundary, view }) => {
    if (boundary.kind === 'solidify') return null;
    if (view.source.skin || view.source.morph) return posedNormals(boundary.geometry);
    return boundary.geometry.normals;
  }, history);
}
