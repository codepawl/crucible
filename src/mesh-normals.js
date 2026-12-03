import { createMeshData, deriveEdges } from './mesh-data.js';
import { cornerCycles, cornerFaces, edgeCornerTable, UnionFind } from './mesh-topology.js';

let recalcNormalsAccelerator = null;

/** Install an optional Rust or WASM accelerator function for `recalculateNormals`, or pass `null` to clear it. */
export function setRecalcNormalsAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Recalculate normals accelerator must be a function or null.');
  }
  recalcNormalsAccelerator = accelerator;
}

/**
 * Unit face normals by Newell's method, which handles non-planar polygons, and face areas.
 * Degenerate faces get a zero normal and zero area.
 */
export function faceNormals(mesh) {
  const normals = new Float32Array(mesh.faceCount * 3);
  const areas = new Float64Array(mesh.faceCount);
  const positions = mesh.positions;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let normalX = 0;
    let normalY = 0;
    let normalZ = 0;
    for (let corner = start; corner < end; corner++) {
      const current = mesh.cornerVertices[corner] * 3;
      const next = mesh.cornerVertices[corner + 1 === end ? start : corner + 1] * 3;
      normalX += (positions[current + 1] - positions[next + 1]) * (positions[current + 2] + positions[next + 2]);
      normalY += (positions[current + 2] - positions[next + 2]) * (positions[current] + positions[next]);
      normalZ += (positions[current] - positions[next]) * (positions[current + 1] + positions[next + 1]);
    }
    const length = Math.sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ);
    areas[face] = length / 2;
    if (length > 0) {
      normals[face * 3] = normalX / length;
      normals[face * 3 + 1] = normalY / length;
      normals[face * 3 + 2] = normalZ / length;
    }
  }
  return { normals, areas };
}

function cornerAngle(positions, previous, current, next) {
  const firstX = positions[previous] - positions[current];
  const firstY = positions[previous + 1] - positions[current + 1];
  const firstZ = positions[previous + 2] - positions[current + 2];
  const secondX = positions[next] - positions[current];
  const secondY = positions[next + 1] - positions[current + 1];
  const secondZ = positions[next + 2] - positions[current + 2];
  const crossX = firstY * secondZ - firstZ * secondY;
  const crossY = firstZ * secondX - firstX * secondZ;
  const crossZ = firstX * secondY - firstY * secondX;
  const crossLength = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ);
  return Math.atan2(crossLength, firstX * secondX + firstY * secondY + firstZ * secondZ);
}

// 180 degrees converted to radians can land an ulp above pi, so the upper bound keeps a small margin.
const SHARP_ANGLE_MARGIN = 1e-9;

/** Refuse a sharpAngle that would silently smooth or split everything: NaN, negative, or beyond a half turn (Infinity disables the test). */
export function assertSharpAngle(sharpAngle) {
  if (sharpAngle === Infinity) return;
  if (typeof sharpAngle === 'number' && sharpAngle >= 0 && sharpAngle <= Math.PI + SHARP_ANGLE_MARGIN) return;
  throw new RangeError(`sharpAngle is ${sharpAngle}; pass radians from 0 to ${Math.PI} (degrees go through deg * Math.PI / 180), or Infinity to smooth every edge.`);
}

/**
 * Corner normals with hard edges, following Blender's model: corners around a vertex are smoothed together across
 * an edge unless the edge is marked sharp (edge attribute "sharp"), is a boundary or non-manifold edge, has faces
 * with opposite winding, or bends by more than sharpAngle (radians; Infinity disables the angle test).
 * Face normals are weighted by corner angle. Returns one normal per smooth group (groupNormals) and the group of
 * every corner (groupOfCorner); the normal of corner c is groupNormals[groupOfCorner[c]].
 */
export function cornerNormals(mesh, { sharpAngle = Infinity } = {}) {
  assertSharpAngle(sharpAngle);
  const { normals: faceNormal } = faceNormals(mesh);
  const { nextCorner, previousCorner } = cornerCycles(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const table = edgeCornerTable(mesh);
  const sharp = mesh.attributes.edge.sharp?.data;
  const smooth = mesh.attributes.edge.smooth?.data;
  const cosineLimit = Number.isFinite(sharpAngle) ? Math.cos(sharpAngle) : -2;
  const groups = new UnionFind(mesh.cornerCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    if (sharp && sharp[edge]) continue;
    const first = table.edgeCorners[table.edgeOffsets[edge]];
    const second = table.edgeCorners[table.edgeOffsets[edge] + 1];
    // Consistent winding runs the shared edge in opposite directions.
    if (mesh.cornerVertices[first] === mesh.cornerVertices[second]) continue;
    const firstFace = facesOfCorners[first];
    const secondFace = facesOfCorners[second];
    const cosine = faceNormal[firstFace * 3] * faceNormal[secondFace * 3] +
      faceNormal[firstFace * 3 + 1] * faceNormal[secondFace * 3 + 1] +
      faceNormal[firstFace * 3 + 2] * faceNormal[secondFace * 3 + 2];
    if (cosine < cosineLimit && !(smooth && smooth[edge])) continue;
    // first runs a->b and second runs b->a, so the corners at a are first and next(second), at b next(first) and second.
    groups.union(first, nextCorner[second]);
    groups.union(nextCorner[first], second);
  }
  // Number the smooth groups once, so accumulation and lookup avoid repeated find() calls.
  const groupOfCorner = new Uint32Array(mesh.cornerCount);
  const groupOfRoot = new Int32Array(mesh.cornerCount).fill(-1);
  const firstCorners = new Uint32Array(mesh.cornerCount);
  let groupCount = 0;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const root = groups.find(corner);
    if (groupOfRoot[root] === -1) {
      groupOfRoot[root] = groupCount;
      firstCorners[groupCount] = corner;
      groupCount++;
    }
    groupOfCorner[corner] = groupOfRoot[root];
  }
  const groupFirstCorner = firstCorners.subarray(0, groupCount);
  const accumulated = new Float64Array(groupCount * 3);
  const positions = mesh.positions;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const face = facesOfCorners[corner];
    const weight = cornerAngle(
      positions,
      mesh.cornerVertices[previousCorner[corner]] * 3,
      mesh.cornerVertices[corner] * 3,
      mesh.cornerVertices[nextCorner[corner]] * 3,
    );
    const group = groupOfCorner[corner];
    accumulated[group * 3] += faceNormal[face * 3] * weight;
    accumulated[group * 3 + 1] += faceNormal[face * 3 + 1] * weight;
    accumulated[group * 3 + 2] += faceNormal[face * 3 + 2] * weight;
  }
  const groupNormals = new Float32Array(groupCount * 3);
  for (let group = 0; group < groupCount; group++) {
    let normalX = accumulated[group * 3];
    let normalY = accumulated[group * 3 + 1];
    let normalZ = accumulated[group * 3 + 2];
    let length = Math.sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ);
    if (length === 0) {
      // A degenerate fan falls back to its own face normal, then to +Z.
      const face = facesOfCorners[groupFirstCorner[group]];
      normalX = faceNormal[face * 3];
      normalY = faceNormal[face * 3 + 1];
      normalZ = faceNormal[face * 3 + 2];
      length = Math.sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ);
      if (length === 0) {
        normalZ = 1;
        length = 1;
      }
    }
    groupNormals[group * 3] = normalX / length;
    groupNormals[group * 3 + 1] = normalY / length;
    groupNormals[group * 3 + 2] = normalZ / length;
  }
  return {
    groupNormals, groupOfCorner, groupCount, groupFirstCorner, faceNormals: faceNormal,
  };
}

export function faceCentroids(mesh) {
  const centroids = new Float64Array(mesh.faceCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner] * 3;
      centroids[face * 3] += mesh.positions[vertex];
      centroids[face * 3 + 1] += mesh.positions[vertex + 1];
      centroids[face * 3 + 2] += mesh.positions[vertex + 2];
    }
    const size = end - start;
    centroids[face * 3] /= size;
    centroids[face * 3 + 1] /= size;
    centroids[face * 3 + 2] /= size;
  }
  return centroids;
}

/** Angle-weighted vertex normals from face normals. */
export function vertexNormals(mesh) {
  const { normals } = faceNormals(mesh);
  const sums = new Float64Array(mesh.vertexCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const previous = mesh.cornerVertices[corner === start ? end - 1 : corner - 1] * 3;
      const current = mesh.cornerVertices[corner] * 3;
      const next = mesh.cornerVertices[corner + 1 === end ? start : corner + 1] * 3;
      const first = [0, 1, 2].map(axis => mesh.positions[previous + axis] - mesh.positions[current + axis]);
      const second = [0, 1, 2].map(axis => mesh.positions[next + axis] - mesh.positions[current + axis]);
      const lengths = Math.hypot(...first) * Math.hypot(...second);
      const angle = lengths > 0 ? Math.acos(Math.max(-1, Math.min(1, (first[0] * second[0] + first[1] * second[1] + first[2] * second[2]) / lengths))) : 0;
      for (let axis = 0; axis < 3; axis++) sums[current + axis] += normals[face * 3 + axis] * angle;
    }
  }
  const result = new Float64Array(mesh.vertexCount * 3);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const length = Math.hypot(sums[vertex * 3], sums[vertex * 3 + 1], sums[vertex * 3 + 2]);
    if (length === 0) continue;
    for (let axis = 0; axis < 3; axis++) result[vertex * 3 + axis] = sums[vertex * 3 + axis] / length;
  }
  return result;
}

function triangleSignedVolume(positions, vertexA, vertexB, vertexC) {
  const ax = positions[vertexA * 3];
  const ay = positions[vertexA * 3 + 1];
  const az = positions[vertexA * 3 + 2];
  const bx = positions[vertexB * 3];
  const by = positions[vertexB * 3 + 1];
  const bz = positions[vertexB * 3 + 2];
  const cx = positions[vertexC * 3];
  const cy = positions[vertexC * 3 + 1];
  const cz = positions[vertexC * 3 + 2];
  const crossX = by * cz - bz * cy;
  const crossY = bz * cx - bx * cz;
  const crossZ = bx * cy - by * cx;
  return (ax * crossX + ay * crossY + az * crossZ) / 6;
}

function orientedFaceSignedVolume(positions, cornerVertices, start, end, flipped) {
  if (end - start < 3) return 0;
  const anchor = cornerVertices[start];
  let sum = 0;
  for (let corner = start + 1; corner + 1 < end; corner++) {
    const second = cornerVertices[corner];
    const third = cornerVertices[corner + 1];
    sum += flipped
      ? triangleSignedVolume(positions, anchor, third, second)
      : triangleSignedVolume(positions, anchor, second, third);
  }
  return sum;
}

function orientedFaceNewellNormal(positions, cornerVertices, start, end, flipped) {
  const count = end - start;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let index = 0; index < count; index++) {
    const currentOffset = flipped ? count - 1 - index : index;
    const nextOffset = flipped
      ? (currentOffset === 0 ? count - 1 : currentOffset - 1)
      : (currentOffset + 1 === count ? 0 : currentOffset + 1);
    const a = cornerVertices[start + currentOffset] * 3;
    const b = cornerVertices[start + nextOffset] * 3;
    nx += (positions[a + 1] - positions[b + 1]) * (positions[a + 2] + positions[b + 2]);
    ny += (positions[a + 2] - positions[b + 2]) * (positions[a] + positions[b]);
    nz += (positions[a] - positions[b]) * (positions[a + 1] + positions[b + 1]);
  }
  return [nx, ny, nz];
}

function gatherCornerAttributeColumn(column, cornerSources) {
  const { data, size } = column;
  const Constructor = data.constructor;
  const gathered = new Constructor(cornerSources.length * size);
  for (let destination = 0; destination < cornerSources.length; destination++) {
    const source = cornerSources[destination];
    for (let component = 0; component < size; component++) {
      gathered[destination * size + component] = data[source * size + component];
    }
  }
  return { data: gathered, size };
}

/**
 * Recalculate consistent outward (or inward when `inside: true`) face winding per connected shell.
 * Closed shells use signed volume; open shells fall back to outward centroid alignment. Returns `{ mesh, flippedCount }`.
 */
export function recalculateNormals(mesh, { inside = false } = {}) {
  if (typeof inside !== 'boolean') {
    throw new TypeError(`recalculateNormals: inside was ${inside}; expected true or false.`);
  }
  if (recalcNormalsAccelerator) {
    const accelerated = recalcNormalsAccelerator(mesh, { inside });
    if (accelerated) return accelerated;
  }

  const faceCount = mesh.faceCount;
  const cornerCount = mesh.cornerCount;
  let edgeVertices = mesh.edgeVertices;
  let cornerEdges = mesh.cornerEdges;
  if (!edgeVertices || !cornerEdges || cornerEdges.length !== cornerCount) {
    const derived = deriveEdges(mesh.vertexCount, mesh.faceOffsets, mesh.cornerVertices);
    edgeVertices = derived.edgeVertices;
    cornerEdges = derived.cornerEdges;
  }
  const edgeCount = edgeVertices.length / 2;
  const edgeLinks = Array.from({ length: edgeCount }, () => []);
  for (let face = 0; face < faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const edge = cornerEdges[corner];
      const vertex = mesh.cornerVertices[corner];
      const nextVertex = corner + 1 === end ? mesh.cornerVertices[start] : mesh.cornerVertices[corner + 1];
      const forward = vertex === edgeVertices[edge * 2] && nextVertex === edgeVertices[edge * 2 + 1];
      edgeLinks[edge].push({ face, forward });
    }
  }

  const visited = new Uint8Array(faceCount);
  const flip = new Uint8Array(faceCount);
  const queue = [];

  for (let seed = 0; seed < faceCount; seed++) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    flip[seed] = 0;
    queue.length = 0;
    let head = 0;
    queue.push(seed);

    while (head < queue.length) {
      const face = queue[head++];
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      for (let corner = start; corner < end; corner++) {
        const edge = cornerEdges[corner];
        const links = edgeLinks[edge];
        if (links.length !== 2) continue;
        const firstLink = links[0];
        const secondLink = links[1];
        const selfForward = firstLink.face === face ? firstLink.forward : secondLink.forward;
        const otherLink = firstLink.face === face ? secondLink : firstLink;
        if (visited[otherLink.face]) continue;
        const effectiveSelf = selfForward !== (flip[face] !== 0);
        flip[otherLink.face] = otherLink.forward === effectiveSelf ? 1 : 0;
        visited[otherLink.face] = 1;
        queue.push(otherLink.face);
      }
    }

    let signedVolume = 0;
    for (const face of queue) {
      signedVolume += orientedFaceSignedVolume(
        mesh.positions,
        mesh.cornerVertices,
        mesh.faceOffsets[face],
        mesh.faceOffsets[face + 1],
        flip[face] !== 0,
      );
    }

    let wrongSign = false;
    if (Math.abs(signedVolume) > 1e-12) {
      wrongSign = inside ? signedVolume > 0 : signedVolume < 0;
    } else {
      const componentVertices = new Set();
      for (const face of queue) {
        for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
          componentVertices.add(mesh.cornerVertices[corner]);
        }
      }
      let centroidX = 0;
      let centroidY = 0;
      let centroidZ = 0;
      const count = Math.max(1, componentVertices.size);
      for (const vertex of componentVertices) {
        centroidX += mesh.positions[vertex * 3] / count;
        centroidY += mesh.positions[vertex * 3 + 1] / count;
        centroidZ += mesh.positions[vertex * 3 + 2] / count;
      }
      let alignment = 0;
      for (const face of queue) {
        const start = mesh.faceOffsets[face];
        const end = mesh.faceOffsets[face + 1];
        const length = end - start;
        if (length < 3) continue;
        let faceCenterX = 0;
        let faceCenterY = 0;
        let faceCenterZ = 0;
        for (let corner = start; corner < end; corner++) {
          const base = mesh.cornerVertices[corner] * 3;
          faceCenterX += mesh.positions[base] / length;
          faceCenterY += mesh.positions[base + 1] / length;
          faceCenterZ += mesh.positions[base + 2] / length;
        }
        const [normalX, normalY, normalZ] = orientedFaceNewellNormal(
          mesh.positions,
          mesh.cornerVertices,
          start,
          end,
          flip[face] !== 0,
        );
        alignment += normalX * (faceCenterX - centroidX) + normalY * (faceCenterY - centroidY) + normalZ * (faceCenterZ - centroidZ);
      }
      if (Math.abs(alignment) > 1e-12) {
        wrongSign = inside ? alignment > 0 : alignment < 0;
      }
    }

    if (wrongSign) {
      for (const face of queue) flip[face] = flip[face] ? 0 : 1;
    }
  }

  let flippedCount = 0;
  for (let face = 0; face < faceCount; face++) {
    if (flip[face]) flippedCount++;
  }
  if (flippedCount === 0) {
    return { mesh, flippedCount: 0 };
  }

  const newCornerVertices = new Uint32Array(mesh.cornerVertices);
  const newCornerEdges = new Uint32Array(cornerEdges);
  const cornerSources = new Uint32Array(cornerCount);
  for (let corner = 0; corner < cornerCount; corner++) cornerSources[corner] = corner;

  for (let face = 0; face < faceCount; face++) {
    if (!flip[face]) continue;
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const length = end - start;
    for (let offset = 0; offset < length; offset++) {
      const sourceCorner = start + (length - 1 - offset);
      newCornerVertices[start + offset] = mesh.cornerVertices[sourceCorner];
      cornerSources[start + offset] = sourceCorner;
      const edgeSource = sourceCorner === start ? end - 1 : sourceCorner - 1;
      newCornerEdges[start + offset] = cornerEdges[edgeSource];
    }
  }

  const newCornerAttributes = {};
  for (const [name, column] of Object.entries(mesh.attributes.corner)) {
    newCornerAttributes[name] = gatherCornerAttributeColumn(column, cornerSources);
  }

  return {
    mesh: createMeshData({
      positions: mesh.positions,
      faceOffsets: mesh.faceOffsets,
      cornerVertices: newCornerVertices,
      edgeVertices,
      cornerEdges: newCornerEdges,
      attributes: {
        ...mesh.attributes,
        corner: newCornerAttributes,
      },
    }),
    flippedCount,
  };
}
