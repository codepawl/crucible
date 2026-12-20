import { isLiveGeometry } from './live-geometry.js';

// A camera ray intersects a closed convex surface at most once per facing.
// Keep the proof outside the public mesh data. A copied or edited primitive
// must not inherit a bound that could drop a layer.
const primitives = new WeakMap();

export function rememberConvex(mesh, rebuild, sphere = false) {
  if (mesh.positions.length <= 3 * 65536) primitives.set(mesh, { rebuild, sphere });
  return mesh;
}

function matches(values, reference) {
  if (values.length !== reference.length) return false;
  for (let i = 0; i < values.length; i++) if (values[i] !== reference[i]) return false;
  return true;
}

function rigidSolid(part) {
  const { geometry, material } = part;
  const entry = primitives.get(geometry);
  if (!entry || !material || material.snippet || geometry.skinIndices || geometry.morphTargets ||
      isLiveGeometry(geometry) || part.skin || part.morph || part.crowd || part.assembly ||
      (material.tag && material.tag !== 'surface')) return false;
  // Recreate only on first transparent use, since the application can modify
  // vertices or winding after construction. Never trust just an array length.
  const original = entry.original ??= entry.rebuild();
  return matches(geometry.positions, original.positions) && matches(geometry.indices, original.indices);
}

export function glassEllipsoid({ source, geometry, matrix, planes }) {
  const entry = primitives.get(geometry);
  const { material } = source;
  if (!entry?.sphere || geometry !== source.geometry || !(material.transmission > 0 && material.thickness > 0) ||
      planes?.length || source.lods?.length || material.doubleSided || material.normalMap ||
      !rigidSolid(source) || !geometry.normals || !matches(geometry.normals, entry.original.normals)) return false;
  if (matrix[3] || matrix[7] || matrix[11] || matrix[15] !== 1) return false;
  return true;
}

// Equal axis lengths alone cannot rule out shear. Check the Gram matrix.
export function glassSphereRadius(view) {
  if (!glassEllipsoid(view)) return 0;
  const { matrix } = view;
  const radius = Math.hypot(matrix[0], matrix[1], matrix[2]);
  const squared = radius * radius;
  for (let i = 0; i <= 8; i += 4) {
    for (let j = i; j <= 8; j += 4) {
      const dot = matrix[i] * matrix[j] + matrix[i + 1] * matrix[j + 1] + matrix[i + 2] * matrix[j + 2];
      if (!(Math.abs(dot - (i === j ? squared : 0)) <= squared * 1e-6)) return 0;
    }
  }
  return radius;
}

export function solidLayerBound(batches, triangles) {
  let bound = 0;
  for (const batch of batches) {
    if (!batch.parts?.length || batch.deformed || batch.deform || batch.frameRanges || batch.lods?.length ||
        batch.parts.length !== batch.instanceCount) return triangles;
    for (const part of batch.parts) {
      if (!rigidSolid(part)) return triangles;
      bound += batch.doubleSided || batch.cullMode === 'none' || part.material.doubleSided ? 2 : 1;
    }
  }
  return Math.min(bound, triangles);
}
