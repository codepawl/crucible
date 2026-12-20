import { vec3 } from 'gl-matrix';

// Weld only exactly coincident positions. Two close surfaces can enclose air.
function uniqueFaces({ positions, indices }) {
  const vertices = new Map();
  const ids = [];
  for (let i = 0; i < positions.length; i += 3) {
    const key = positions[i] + ',' + positions[i + 1] + ',' + positions[i + 2];
    if (!vertices.has(key)) vertices.set(key, i / 3);
    ids.push(vertices.get(key));
  }
  const faces = new Set();
  const corners = [];
  for (let i = 0; i < indices.length; i += 3) {
    const triple = [indices[i], indices[i + 1], indices[i + 2]];
    const sorted = triple.map(index => ids[index]).sort((a, b) => a - b);
    const key = sorted.join();
    if (sorted[0] === sorted[1] || sorted[1] === sorted[2] || faces.has(key)) continue;
    faces.add(key);
    corners.push(...triple);
  }
  return { ids, corners };
}

function boundaryEdges(corners, ids) {
  const edges = new Map();
  for (let i = 0; i < corners.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const from = ids[corners[i + j]];
      const to = ids[corners[i + (j + 1) % 3]];
      const key = from + ',' + to;
      if (edges.has(key)) return null;
      edges.set(key, [from, to]);
    }
  }
  return [...edges.values()].filter(([from, to]) => !edges.has(to + ',' + from));
}

function position(positions, index) {
  return positions.subarray(index * 3, index * 3 + 3);
}

function faceVector(positions, first, second, third) {
  const origin = position(positions, first);
  const edge = vec3.subtract(vec3.create(), position(positions, second), origin);
  const other = vec3.subtract(vec3.create(), position(positions, third), origin);
  return vec3.cross(edge, edge, other);
}

function planar(positions, indices, normal) {
  const origin = position(positions, indices[0]);
  const edge = vec3.create();
  for (const index of indices) {
    vec3.subtract(edge, position(positions, index), origin);
    if (Math.abs(vec3.dot(edge, normal)) > vec3.length(edge) * 1e-6) return false;
  }
  return true;
}

// Fill only unbranched planar convex rings. A fan on a concave or twisted
// boundary could invent glass outside the model.
function cap(positions, edges, corners) {
  const next = new Map(edges);
  if (next.size !== edges.length) return false;
  while (next.size) {
    const start = next.keys().next().value;
    let index = start;
    const loop = [];
    do {
      if (!next.has(index)) return false;
      loop.push(index);
      const following = next.get(index);
      next.delete(index);
      index = following;
    } while (index !== start);
    const count = loop.length;
    if (count < 3) return false;
    const axis = faceVector(positions, loop[0], loop[1], loop[2]);
    vec3.normalize(axis, axis);
    if (!planar(positions, loop, axis)) return false;
    let turning = 0;
    for (let i = 0; i < count; i++) {
      const turn = faceVector(positions, loop[i], loop[(i + 1) % count], loop[(i + 2) % count]);
      if (!(vec3.dot(turn, axis) > 0)) return false;
      const origin = position(positions, loop[(i + 1) % count]);
      const incoming = vec3.subtract(vec3.create(), origin, position(positions, loop[i]));
      const outgoing = vec3.subtract(vec3.create(), position(positions, loop[(i + 2) % count]), origin);
      turning += Math.atan2(vec3.length(turn), vec3.dot(incoming, outgoing));
    }
    // A star polygon can turn in the same direction at every vertex.
    if (Math.abs(turning - 2 * Math.PI) > 0.0001) return false;
    for (let i = 2; i < count; i++) corners.push(start, loop[i], loop[i - 1]);
  }
  return true;
}

function solidify(positions, ids, corners, edges, thickness) {
  const count = ids.length;
  const offsets = new Float32Array(positions.length);
  const result = new Float32Array(positions.length * 2);
  result.set(positions);
  const end = corners.length;
  for (let i = 0; i < end; i += 3) {
    const normal = faceVector(positions, corners[i], corners[i + 1], corners[i + 2]);
    for (let j = i; j < i + 3; j++) {
      const sum = position(offsets, ids[corners[j]]);
      vec3.add(sum, sum, normal);
    }
    corners.push(count + corners[i], count + corners[i + 2], count + corners[i + 1]);
  }
  for (let index = 0; index < count; index++) {
    const normal = position(offsets, ids[index]);
    vec3.normalize(normal, normal);
    vec3.scaleAndAdd(position(result, index + count), position(positions, index), normal, -thickness);
  }
  for (const [from, to] of edges) corners.push(to, from, from + count, to, from + count, to + count);
  return { positions: result, indices: new Uint32Array(corners) };
}

export function glassBoundary(geometry, material) {
  const mode = material.glassBoundary ?? 'auto';
  if (!['auto', 'thin', 'repair', 'solidify', 'solid'].includes(mode)) {
    throw new RangeError('Use auto, thin, repair, solidify or solid for glassBoundary.');
  }
  const { ids, corners } = uniqueFaces(geometry);
  if (!corners.length) return null;
  const edges = boundaryEdges(corners, ids);
  if (!edges && mode !== 'thin') return null;
  const positions = geometry.positions instanceof Float32Array ? geometry.positions : new Float32Array(geometry.positions);
  const axis = faceVector(positions, corners[0], corners[1], corners[2]);
  vec3.normalize(axis, axis);
  const flat = vec3.length(axis) > 0 && planar(positions, corners, axis);
  let kind = 'solid';
  if (mode === 'thin') kind = 'thin';
  else if (edges.length) {
    if (mode === 'solid') return null;
    if (mode === 'solidify') {
      return { kind: 'solidify', geometry: solidify(positions, ids, corners, edges, material.thickness) };
    }
    if (flat && mode === 'auto') {
      // Preserve authored non-geometric prism normals on legacy open sheets.
      if (geometry.normals && Math.abs(vec3.dot(axis, position(geometry.normals, corners[0]))) < 0.999) return null;
      kind = 'thin';
    } else {
      if (flat || !cap(positions, edges, corners)) return null;
      kind = 'repair';
    }
  } else if (flat) return null;
  return { kind, geometry: { ...geometry, positions, indices: new Uint32Array(corners) } };
}
