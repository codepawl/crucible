import { vertexGroupWeights } from './mesh-data.js';
import { clampUnit } from './mesh-edit-field.js';
import { requireFiniteInRange } from './modeling-limits.js';

export const DECIMATE_SYMMETRY_AXES = Object.freeze(['x', 'y', 'z']);
export const DECIMATE_DELIMITERS = Object.freeze(['normal', 'material', 'seam', 'sharp', 'uv']);

/** Check `symmetry`, `group`, `invertGroup`, `delimit`, `angleLimit` and `allBoundaries` for collapse mode. */
export function checkCollapseOptions({ symmetry, group, invertGroup, delimit, angleLimit, allBoundaries } = {}) {
  if (symmetry !== undefined && !DECIMATE_SYMMETRY_AXES.includes(symmetry)) {
    throw new RangeError(`decimate symmetry was ${JSON.stringify(symmetry)}; pass one of ${DECIMATE_SYMMETRY_AXES.join(', ')}.`);
  }
  if (group !== undefined && (typeof group !== 'string' || group === '')) {
    throw new RangeError(`decimate group was ${JSON.stringify(group)}; pass the name of a vertex group, such as "keep".`);
  }
  if (invertGroup !== undefined && typeof invertGroup !== 'boolean') {
    throw new RangeError(`decimate invertGroup was ${JSON.stringify(invertGroup)}; pass true or false.`);
  }
  if (invertGroup && group === undefined) {
    throw new RangeError('decimate invertGroup needs a group; pass group with the name of a vertex group.');
  }
  if (delimit !== undefined) {
    if (!Array.isArray(delimit)) {
      throw new TypeError('decimateMesh: delimit must be an array of delimiter names.');
    }
    for (const name of delimit) {
      if (!DECIMATE_DELIMITERS.includes(name)) {
        throw new RangeError(`decimateMesh: unknown delimiter "${name}". Expected one of ${DECIMATE_DELIMITERS.join(', ')}.`);
      }
    }
  }
  if (angleLimit !== undefined) {
    requireFiniteInRange('decimateMesh', 'angleLimit', angleLimit, 0, 180);
  }
  if (allBoundaries !== undefined && typeof allBoundaries !== 'boolean') {
    throw new TypeError('decimateMesh: allBoundaries must be a boolean.');
  }
}

/** Weight of every vertex in 0..1: 1 reduces fully, 0 keeps the vertex. `invertGroup` flips them. */
export function collapseWeights(mesh, { group, invertGroup = false }) {
  const raw = vertexGroupWeights(mesh, group);
  return Float64Array.from(raw, weight => (invertGroup ? 1 - clampUnit(weight) : clampUnit(weight)));
}

/**
 * For each vertex, the vertex at its reflection across the plane through the origin that is normal to `axis`
 * (itself when it lies on the plane), or -1 when the mesh has none there.
 */
export function mirrorVertices(mesh, symmetry) {
  const axis = DECIMATE_SYMMETRY_AXES.indexOf(symmetry);
  let extent = 0;
  for (const value of mesh.positions) extent = Math.max(extent, Math.abs(value));
  const cell = Math.max(extent, 1e-6) * 1e-6;
  const keyOf = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const vertexOfKey = new Map();
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const key = keyOf(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    if (!vertexOfKey.has(key)) vertexOfKey.set(key, vertex);
  }
  return Int32Array.from({ length: mesh.vertexCount }, (unused, vertex) => {
    const reflected = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
    reflected[axis] = -reflected[axis];
    return vertexOfKey.get(keyOf(...reflected)) ?? -1;
  });
}
