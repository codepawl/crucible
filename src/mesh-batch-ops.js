import { createMeshData } from './mesh-data.js';
import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { selectVertices } from './mesh-dissolve.js';
import { selectFaces, countSelected } from './mesh-select.js';
import { facePolygons, buildPolygonMesh } from './mesh-polygons.js';
import { splitPolygon } from './mesh-bisect.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { editField, editEdgeRule, editRuleObject } from './mesh-edit-field.js';
import { EDGE_RULE_HINT } from './mesh-cut-edits.js';

export const BATCH_OPERATIONS = Object.freeze(['flip_edge', 'extrude_verts', 'intersect']);

const VERTEX_RULE_HINT = 'a vertex rule such as { "all": true }, { "vertices": [0, 1] }, { "valence": 4 } or { "inside": { "min": [x, y, z], "max": [x, y, z] } }';
const SNAP = 1e-5;
const PLANE_EPS = 1e-7;

const edgeKey = (first, second) => (first < second ? `${first}:${second}` : `${second}:${first}`);

const subtract = (first, second) => [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
const cross = (first, second) => [
  first[1] * second[2] - first[2] * second[1],
  first[2] * second[0] - first[0] * second[2],
  first[0] * second[1] - first[1] * second[0],
];
const lerp = (first, second, fraction) => [
  first[0] + (second[0] - first[0]) * fraction,
  first[1] + (second[1] - first[1]) * fraction,
  first[2] + (second[2] - first[2]) * fraction,
];

function cloneAttributes(attributes, copyCornerFrom = null) {
  const result = { point: {}, edge: {}, face: {}, corner: {} };
  for (const domain of ['point', 'edge', 'face']) {
    for (const [name, attribute] of Object.entries(attributes[domain])) {
      result[domain][name] = { data: attribute.data.slice(), size: attribute.size };
    }
  }
  for (const [name, attribute] of Object.entries(attributes.corner)) {
    const size = attribute.size;
    const data = attribute.data.slice();
    if (copyCornerFrom) {
      for (const [target, source] of copyCornerFrom) {
        data.set(attribute.data.subarray(source * size, (source + 1) * size), target * size);
      }
    }
    result.corner[name] = { data, size };
  }
  return result;
}

function findDirectedEdgeInTriangle(cornerVertices, cornerEdges, faceOffset, edge) {
  for (let slot = 0; slot < 3; slot++) {
    const corner = faceOffset + slot;
    if (cornerEdges[corner] !== edge) continue;
    const nextSlot = (slot + 1) % 3;
    const oppSlot = (slot + 2) % 3;
    return {
      startCorner: corner,
      endCorner: faceOffset + nextSlot,
      oppositeCorner: faceOffset + oppSlot,
      startVertex: cornerVertices[corner],
      endVertex: cornerVertices[faceOffset + nextSlot],
      oppositeVertex: cornerVertices[faceOffset + oppSlot],
      outgoingEdge: cornerEdges[faceOffset + nextSlot],
      incomingEdge: cornerEdges[faceOffset + oppSlot],
    };
  }
  return null;
}

/**
 * Flip each selected interior edge shared by two triangles so it connects the two opposite vertices instead.
 * Runs in ascending edge order; throws when an edge is a boundary, non-manifold, non-triangular, or already spanned.
 */
export function flipEdges(mesh, edgeMask) {
  if (!edgeMask || edgeMask.length !== mesh.edgeCount) throw new TypeError('flipEdges needs an edge selection mask.');
  const selected = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (edgeMask[edge]) selected.push(edge);
  }
  if (selected.length === 0) throw new RangeError('The edge selection is empty. Use a rule such as { "all": true } or { "edges": [0] }.');
  const table = edgeFaces(mesh);
  const edgeFaceSets = table.faces.map(faces => new Set(faces));
  const cornerVertices = mesh.cornerVertices.slice();
  const cornerEdges = mesh.cornerEdges.slice();
  const edgeVertices = mesh.edgeVertices.slice();
  const cornerSources = Array.from({ length: mesh.cornerCount }, (_, corner) => corner);
  const existingEdges = new Set();
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    existingEdges.add(edgeKey(edgeVertices[edge * 2], edgeVertices[edge * 2 + 1]));
  }
  for (const edge of selected) {
    const adjacent = [...edgeFaceSets[edge]];
    if (adjacent.length === 1) throw new RangeError(`Edge ${edge} is a boundary edge and cannot be flipped.`);
    if (adjacent.length !== 2) throw new RangeError(`Edge ${edge} has ${adjacent.length} faces; flip_edge needs an interior edge shared by 2 triangles.`);
    const [faceA, faceB] = adjacent;
    const sizeA = mesh.faceOffsets[faceA + 1] - mesh.faceOffsets[faceA];
    const sizeB = mesh.faceOffsets[faceB + 1] - mesh.faceOffsets[faceB];
    if (sizeA !== 3 || sizeB !== 3) {
      throw new RangeError(`Edge ${edge} touches a ${Math.max(sizeA, sizeB)}-sided face; flip_edge only flips edges between triangles.`);
    }
    const triA = findDirectedEdgeInTriangle(cornerVertices, cornerEdges, mesh.faceOffsets[faceA], edge);
    const triB = findDirectedEdgeInTriangle(cornerVertices, cornerEdges, mesh.faceOffsets[faceB], edge);
    if (!triA || !triB || triA.startVertex !== triB.endVertex || triA.endVertex !== triB.startVertex) {
      throw new RangeError(`Faces on edge ${edge} have inconsistent winding; repair or flip normals before flipping.`);
    }
    if (triA.oppositeVertex === triB.oppositeVertex) {
      throw new RangeError(`Edge ${edge} shares the same opposite vertex ${triA.oppositeVertex} on both faces.`);
    }
    const nextPair = edgeKey(triA.oppositeVertex, triB.oppositeVertex);
    if (existingEdges.has(nextPair)) {
      throw new RangeError(`Flipping edge ${edge} would duplicate existing edge between vertices ${triA.oppositeVertex} and ${triB.oppositeVertex}.`);
    }
    const oldPair = edgeKey(triA.startVertex, triA.endVertex);
    existingEdges.delete(oldPair);
    existingEdges.add(nextPair);
    edgeVertices[edge * 2] = triB.oppositeVertex;
    edgeVertices[edge * 2 + 1] = triA.oppositeVertex;
    const offA = mesh.faceOffsets[faceA];
    const offB = mesh.faceOffsets[faceB];
    // Reassign faceA to (startA, oppB, oppA) and faceB to (endA, oppA, oppB) to keep consistent CCW winding.
    cornerVertices[offA] = triA.startVertex;
    cornerVertices[offA + 1] = triB.oppositeVertex;
    cornerVertices[offA + 2] = triA.oppositeVertex;
    cornerEdges[offA] = triB.outgoingEdge;
    cornerEdges[offA + 1] = edge;
    cornerEdges[offA + 2] = triA.incomingEdge;
    const prevTriAStart = cornerSources[triA.startCorner];
    const prevTriAOpp = cornerSources[triA.oppositeCorner];
    const prevTriBStart = cornerSources[triB.startCorner];
    const prevTriBOpp = cornerSources[triB.oppositeCorner];
    cornerSources[offA] = prevTriAStart;
    cornerSources[offA + 1] = prevTriBOpp;
    cornerSources[offA + 2] = prevTriAOpp;
    cornerVertices[offB] = triA.endVertex;
    cornerVertices[offB + 1] = triA.oppositeVertex;
    cornerVertices[offB + 2] = triB.oppositeVertex;
    cornerEdges[offB] = triA.outgoingEdge;
    cornerEdges[offB + 1] = edge;
    cornerEdges[offB + 2] = triB.incomingEdge;
    cornerSources[offB] = prevTriBStart;
    cornerSources[offB + 1] = prevTriAOpp;
    cornerSources[offB + 2] = prevTriBOpp;
    edgeFaceSets[triB.outgoingEdge].delete(faceB);
    edgeFaceSets[triB.outgoingEdge].add(faceA);
    edgeFaceSets[triA.outgoingEdge].delete(faceA);
    edgeFaceSets[triA.outgoingEdge].add(faceB);
  }
  const swaps = cornerSources.map((source, corner) => [corner, source]).filter(([corner, source]) => corner !== source);
  const attributes = cloneAttributes(mesh.attributes, swaps.length ? swaps : null);
  const resultMesh = createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices,
    edgeVertices,
    cornerEdges,
    attributes,
  });
  return { mesh: resultMesh, flippedEdges: selected.length };
}

/**
 * Duplicate each selected vertex translated by `offset` and join each source vertex to its copy with a wire edge.
 */
export function extrudeVertices(mesh, vertexMask, { offset, maxVertices } = {}) {
  if (!vertexMask || vertexMask.length !== mesh.vertexCount) throw new TypeError('extrudeVertices needs a vertex selection mask.');
  if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite)) {
    throw new TypeError('extrudeVertices needs a 3D finite offset [dx, dy, dz].');
  }
  const selected = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (vertexMask[vertex]) selected.push(vertex);
  }
  if (selected.length === 0) throw new RangeError('The vertex selection is empty. Use a rule such as { "all": true } or { "vertices": [0] }.');
  const nextVertexCount = mesh.vertexCount + selected.length;
  if (maxVertices !== undefined && nextVertexCount > maxVertices) {
    throw new RangeError(`extrude_verts would grow the mesh to ${nextVertexCount} vertices, over the limit of ${maxVertices}.`);
  }
  const positions = new Float32Array(nextVertexCount * 3);
  positions.set(mesh.positions);
  for (let index = 0; index < selected.length; index++) {
    const source = selected[index];
    const target = mesh.vertexCount + index;
    positions[target * 3] = mesh.positions[source * 3] + offset[0];
    positions[target * 3 + 1] = mesh.positions[source * 3 + 1] + offset[1];
    positions[target * 3 + 2] = mesh.positions[source * 3 + 2] + offset[2];
  }
  const nextEdgeCount = mesh.edgeCount + selected.length;
  const edgeVertices = new Uint32Array(nextEdgeCount * 2);
  edgeVertices.set(mesh.edgeVertices);
  for (let index = 0; index < selected.length; index++) {
    const edge = mesh.edgeCount + index;
    edgeVertices[edge * 2] = selected[index];
    edgeVertices[edge * 2 + 1] = mesh.vertexCount + index;
  }
  const attributes = { point: {}, edge: {}, face: {}, corner: {} };
  for (const [name, attribute] of Object.entries(mesh.attributes.point)) {
    const size = attribute.size;
    const data = new attribute.data.constructor(nextVertexCount * size);
    data.set(attribute.data);
    for (let index = 0; index < selected.length; index++) {
      const source = selected[index];
      const target = mesh.vertexCount + index;
      data.set(attribute.data.subarray(source * size, (source + 1) * size), target * size);
    }
    attributes.point[name] = { data, size };
  }
  for (const [name, attribute] of Object.entries(mesh.attributes.edge)) {
    const size = attribute.size;
    const data = new attribute.data.constructor(nextEdgeCount * size);
    data.set(attribute.data);
    attributes.edge[name] = { data, size };
  }
  for (const domain of ['face', 'corner']) {
    for (const [name, attribute] of Object.entries(mesh.attributes[domain])) {
      attributes[domain][name] = { data: attribute.data.slice(), size: attribute.size };
    }
  }
  const resultMesh = createMeshData({
    positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes,
  });
  return { mesh: resultMesh, extrudedVertices: selected.length, addedEdges: selected.length };
}

function triangleBounds(points) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis++) {
      if (point[axis] < min[axis]) min[axis] = point[axis];
      if (point[axis] > max[axis]) max[axis] = point[axis];
    }
  }
  return { min, max };
}

function boundsOverlap(first, second, pad) {
  for (let axis = 0; axis < 3; axis++) {
    if (first.max[axis] + pad < second.min[axis] || second.max[axis] + pad < first.min[axis]) return false;
  }
  return true;
}

function planeCrossInterval(tri, otherNormal, otherOrigin, lineDir, lineOrigin, eps) {
  const distances = tri.map(point => dot(subtract(point, otherOrigin), otherNormal));
  if (distances.every(distance => distance > eps) || distances.every(distance => distance < -eps)) return null;
  if (distances.every(distance => Math.abs(distance) <= eps)) return null;
  const params = tri.map(point => dot(subtract(point, lineOrigin), lineDir));
  const hits = [];
  for (let index = 0; index < 3; index++) {
    const distance = distances[index];
    if (Math.abs(distance) <= eps) hits.push(params[index]);
    const next = (index + 1) % 3;
    const nextDistance = distances[next];
    if ((distance > eps && nextDistance < -eps) || (distance < -eps && nextDistance > eps)) {
      const fraction = distance / (distance - nextDistance);
      hits.push(params[index] + (params[next] - params[index]) * fraction);
    }
  }
  if (hits.length < 2) return null;
  return [Math.min(...hits), Math.max(...hits)];
}

/** Intersection segment [p0, p1] between two non-coplanar triangles, or null when disjoint / point-only. */
function intersectTriangles(triA, triB, eps) {
  const normalA = cross(subtract(triA[1], triA[0]), subtract(triA[2], triA[0]));
  const normalB = cross(subtract(triB[1], triB[0]), subtract(triB[2], triB[0]));
  const lenA = Math.hypot(...normalA);
  const lenB = Math.hypot(...normalB);
  if (lenA <= 1e-12 || lenB <= 1e-12) return null;
  const unitA = normalA.map(value => value / lenA);
  const unitB = normalB.map(value => value / lenB);
  const lineRaw = cross(unitA, unitB);
  const lineLen = Math.hypot(...lineRaw);
  if (lineLen <= 1e-8) return null;
  const lineDir = lineRaw.map(value => value / lineLen);
  const distA = dot(unitA, triA[0]);
  const distB = dot(unitB, triB[0]);
  const lineDet = lineLen * lineLen;
  const termA = cross(unitB, lineRaw);
  const termB = cross(lineRaw, unitA);
  const linePoint = [
    (distA * termA[0] + distB * termB[0]) / lineDet,
    (distA * termA[1] + distB * termB[1]) / lineDet,
    (distA * termA[2] + distB * termB[2]) / lineDet,
  ];
  const intervalA = planeCrossInterval(triA, unitB, triB[0], lineDir, linePoint, eps);
  if (!intervalA) return null;
  const intervalB = planeCrossInterval(triB, unitA, triA[0], lineDir, linePoint, eps);
  if (!intervalB) return null;
  const tMin = Math.max(intervalA[0], intervalB[0]);
  const tMax = Math.min(intervalA[1], intervalB[1]);
  if (tMax - tMin <= eps) return null;
  return [
    [linePoint[0] + lineDir[0] * tMin, linePoint[1] + lineDir[1] * tMin, linePoint[2] + lineDir[2] * tMin],
    [linePoint[0] + lineDir[0] * tMax, linePoint[1] + lineDir[1] * tMax, linePoint[2] + lineDir[2] * tMax],
  ];
}

function pointOnSegmentFraction(point, start, end, tol) {
  const span = subtract(end, start);
  const lenSq = dot(span, span);
  if (lenSq <= 1e-16) return null;
  const t = dot(subtract(point, start), span) / lenSq;
  if (t <= tol || t >= 1 - tol) return null;
  const projected = lerp(start, end, t);
  const dist = Math.hypot(...subtract(point, projected));
  return dist <= tol ? t : null;
}

function makeBasis2d(normal) {
  const weakest = normal.map(Math.abs).indexOf(Math.min(...normal.map(Math.abs)));
  const helper = [0, 0, 0];
  helper[weakest] = 1;
  const uRaw = cross(normal, helper);
  const uLen = Math.hypot(...uRaw) || 1;
  const uAxis = uRaw.map(value => value / uLen);
  const vAxis = cross(normal, uAxis);
  return { uAxis, vAxis };
}

function pointInPolygon2d(point, polyPoints) {
  let inside = false;
  for (let index = 0, prev = polyPoints.length - 1; index < polyPoints.length; prev = index++) {
    const [ax, ay] = polyPoints[index];
    const [bx, by] = polyPoints[prev];
    if ((ay > point[1]) !== (by > point[1]) && point[0] < ((bx - ax) * (point[1] - ay)) / (by - ay) + ax) {
      inside = !inside;
    }
  }
  return inside;
}

function onPolygonBoundary2d(point, polyPoints, tol) {
  for (let index = 0; index < polyPoints.length; index++) {
    const start = polyPoints[index];
    const end = polyPoints[(index + 1) % polyPoints.length];
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-16) continue;
    const t = Math.min(1, Math.max(0, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lenSq));
    const dist = Math.hypot(point[0] - (start[0] + dx * t), point[1] - (start[1] + dy * t));
    if (dist <= tol) return true;
  }
  return false;
}

function cross2(first, second, third) {
  return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0]);
}

function circumcircleContains(p0, p1, p2, point) {
  const ax = p0[0] - point[0];
  const ay = p0[1] - point[1];
  const bx = p1[0] - point[0];
  const by = p1[1] - point[1];
  const cx = p2[0] - point[0];
  const cy = p2[1] - point[1];
  const det = (ax * ax + ay * ay) * (bx * cy - cx * by) -
    (bx * bx + by * by) * (ax * cy - cx * ay) +
    (cx * cx + cy * cy) * (ax * by - bx * ay);
  const orient = cross2(p0, p1, p2);
  return orient >= 0 ? det > 1e-12 : det < -1e-12;
}

function earClip2d(points2d, ring) {
  const poly = [...ring];
  let area = 0;
  for (let index = 0; index < poly.length; index++) {
    const a = points2d[poly[index]];
    const b = points2d[poly[(index + 1) % poly.length]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (area < 0) poly.reverse();
  const triangles = [];
  let guard = 0;
  const maxGuard = poly.length * poly.length + 4;
  while (poly.length > 3 && guard < maxGuard) {
    guard++;
    let clipped = false;
    for (let index = 0; index < poly.length; index++) {
      const previous = poly[(index - 1 + poly.length) % poly.length];
      const current = poly[index];
      const next = poly[(index + 1) % poly.length];
      if (cross2(points2d[previous], points2d[current], points2d[next]) <= 1e-12) continue;
      let containsOther = false;
      for (let otherIndex = 0; otherIndex < poly.length; otherIndex++) {
        const candidate = poly[otherIndex];
        if (candidate === previous || candidate === current || candidate === next) continue;
        const c0 = cross2(points2d[previous], points2d[current], points2d[candidate]);
        const c1 = cross2(points2d[current], points2d[next], points2d[candidate]);
        const c2 = cross2(points2d[next], points2d[previous], points2d[candidate]);
        if (c0 >= -1e-12 && c1 >= -1e-12 && c2 >= -1e-12) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;
      triangles.push([previous, current, next]);
      poly.splice(index, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (poly.length === 3) triangles.push([poly[0], poly[1], poly[2]]);
  else if (poly.length > 3) {
    for (let index = 1; index + 1 < poly.length; index++) triangles.push([poly[0], poly[index], poly[index + 1]]);
  }
  return triangles;
}

function segmentsCrossStrictly2d(a0, a1, b0, b1) {
  const c1 = cross2(a0, a1, b0);
  const c2 = cross2(a0, a1, b1);
  const c3 = cross2(b0, b1, a0);
  const c4 = cross2(b0, b1, a1);
  return ((c1 > 1e-9 && c2 < -1e-9) || (c1 < -1e-9 && c2 > 1e-9)) &&
    ((c3 > 1e-9 && c4 < -1e-9) || (c3 < -1e-9 && c4 > 1e-9));
}

function delaunayWithConstraints2d(points2d, outlineIndices, constraintPairs) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points2d) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const baseCount = points2d.length;
  const allPts = [
    ...points2d,
    [midX - 20 * span, midY - 10 * span],
    [midX, midY + 20 * span],
    [midX + 20 * span, midY - 10 * span],
  ];
  let triangles = [[baseCount, baseCount + 1, baseCount + 2]];
  for (let vertex = 0; vertex < baseCount; vertex++) {
    const point = allPts[vertex];
    const bad = [];
    const kept = [];
    for (const tri of triangles) {
      if (circumcircleContains(allPts[tri[0]], allPts[tri[1]], allPts[tri[2]], point)) bad.push(tri);
      else kept.push(tri);
    }
    const edgeUse = new Map();
    for (const tri of bad) {
      for (let slot = 0; slot < 3; slot++) {
        const a = tri[slot];
        const b = tri[(slot + 1) % 3];
        const key = edgeKey(a, b);
        if (edgeUse.has(key)) edgeUse.delete(key);
        else edgeUse.set(key, [a, b]);
      }
    }
    for (const [a, b] of edgeUse.values()) {
      const tri = cross2(allPts[a], allPts[b], point) >= 0 ? [a, b, vertex] : [b, a, vertex];
      kept.push(tri);
    }
    triangles = kept;
  }
  triangles = triangles.filter(tri => tri.every(vertex => vertex < baseCount));
  for (const [cA, cB] of constraintPairs) {
    if (cA === cB) continue;
    const hasEdge = triangles.some(tri => {
      for (let slot = 0; slot < 3; slot++) {
        const u = tri[slot];
        const v = tri[(slot + 1) % 3];
        if ((u === cA && v === cB) || (u === cB && v === cA)) return true;
      }
      return false;
    });
    if (hasEdge) continue;
    const crossed = [];
    const remaining = [];
    for (const tri of triangles) {
      let hits = false;
      for (let slot = 0; slot < 3; slot++) {
        const u = tri[slot];
        const v = tri[(slot + 1) % 3];
        if (u === cA || u === cB || v === cA || v === cB) continue;
        if (segmentsCrossStrictly2d(allPts[cA], allPts[cB], allPts[u], allPts[v])) {
          hits = true;
          break;
        }
      }
      if (hits) crossed.push(tri);
      else remaining.push(tri);
    }
    if (crossed.length === 0) continue;
    const cavityEdges = new Map();
    for (const tri of crossed) {
      for (let slot = 0; slot < 3; slot++) {
        const u = tri[slot];
        const v = tri[(slot + 1) % 3];
        const key = edgeKey(u, v);
        if (cavityEdges.has(key)) cavityEdges.delete(key);
        else cavityEdges.set(key, [u, v]);
      }
    }
    const nextOf = new Map();
    for (const [u, v] of cavityEdges.values()) nextOf.set(u, v);
    const loop = [];
    let current = cA;
    while (nextOf.has(current) && loop.length <= cavityEdges.size + 1) {
      loop.push(current);
      current = nextOf.get(current);
      if (current === cA) break;
    }
    const idxB = loop.indexOf(cB);
    if (idxB > 0) {
      const upper = loop.slice(0, idxB + 1);
      const lower = [...loop.slice(idxB), loop[0]];
      if (upper.length >= 3) remaining.push(...earClip2d(allPts, upper));
      if (lower.length >= 3) remaining.push(...earClip2d(allPts, lower));
      triangles = remaining;
    }
  }
  const outlinePoly = outlineIndices.map(index => allPts[index]);
  return triangles.filter(tri => {
    const cx = (allPts[tri[0]][0] + allPts[tri[1]][0] + allPts[tri[2]][0]) / 3;
    const cy = (allPts[tri[0]][1] + allPts[tri[1]][1] + allPts[tri[2]][1]) / 3;
    return pointInPolygon2d([cx, cy], outlinePoly);
  });
}

function mergeCollinearSegments(segments, posOf, protectedVertices) {
  let list = segments.map(([a, b]) => [a, b]);
  let merged = true;
  while (merged) {
    merged = false;
    const touching = new Map();
    for (let index = 0; index < list.length; index++) {
      for (const vertex of list[index]) {
        if (!touching.has(vertex)) touching.set(vertex, []);
        touching.get(vertex).push(index);
      }
    }
    for (const [mid, indices] of touching) {
      if (indices.length !== 2 || protectedVertices.has(mid)) continue;
      const [firstIndex, secondIndex] = indices;
      if (firstIndex === secondIndex) continue;
      const segA = list[firstIndex];
      const segB = list[secondIndex];
      const endA = segA[0] === mid ? segA[1] : segA[0];
      const endB = segB[0] === mid ? segB[1] : segB[0];
      if (endA === endB) continue;
      const pMid = posOf(mid);
      const dirA = subtract(posOf(endA), pMid);
      const dirB = subtract(posOf(endB), pMid);
      const lenA = Math.hypot(...dirA);
      const lenB = Math.hypot(...dirB);
      if (lenA <= 1e-9 || lenB <= 1e-9) continue;
      const cos = dot(dirA, dirB) / (lenA * lenB);
      if (cos > -1 + 1e-5) continue;
      const high = Math.max(firstIndex, secondIndex);
      const low = Math.min(firstIndex, secondIndex);
      list.splice(high, 1);
      list.splice(low, 1);
      list.push([endA, endB]);
      merged = true;
      break;
    }
  }
  return list;
}

function cornerSourceForVertex(outline, vertex, fallbackCorner) {
  const match = outline.vertices.indexOf(vertex);
  if (match >= 0) return outline.sourceCorners[match];
  return fallbackCorner;
}

/**
 * Intersect faces of a single mesh along triangle-triangle crossings and split crossed faces cleanly with shared
 * edge vertices so no T-junctions are left behind.
 */
export function intersectFaces(mesh, faceMask = null, { name = 'intersect', maxFaces, maxVertices } = {}) {
  const allSelected = !faceMask || faceMask.every(Boolean);
  if (!allSelected && countSelected(faceMask) === 0) {
    throw new RangeError('The selection holds no face to intersect. Use a rule such as { "all": true } or { "tag": "cutter" }.');
  }
  const polygons = facePolygons(mesh);
  const faceVertSets = polygons.map(polygon => new Set(polygon.vertices));
  const facesShareVertex = (faceA, faceB) => {
    for (const vertex of faceVertSets[faceA]) {
      if (faceVertSets[faceB].has(vertex)) return true;
    }
    return false;
  };
  const { normals } = faceNormals(mesh);
  const { triangleCorners, triangleFaces } = triangulateMesh(mesh, normals);
  const triCount = triangleFaces.length;
  const vertexPos = vertex => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
  const triPoints = new Array(triCount);
  const triBoxes = new Array(triCount);
  for (let tri = 0; tri < triCount; tri++) {
    const pts = [
      vertexPos(mesh.cornerVertices[triangleCorners[tri * 3]]),
      vertexPos(mesh.cornerVertices[triangleCorners[tri * 3 + 1]]),
      vertexPos(mesh.cornerVertices[triangleCorners[tri * 3 + 2]]),
    ];
    triPoints[tri] = pts;
    triBoxes[tri] = triangleBounds(pts);
  }
  const extraPositions = [];
  const extraSources = [];
  const existingBuckets = new Map();
  const bucketKey = (point, cell) => `${Math.round(point[0] / cell)},${Math.round(point[1] / cell)},${Math.round(point[2] / cell)}`;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const pos = vertexPos(vertex);
    const key = bucketKey(pos, SNAP * 2);
    if (!existingBuckets.has(key)) existingBuckets.set(key, []);
    existingBuckets.get(key).push(vertex);
  }
  const extraBuckets = new Map();
  const anyPos = vertex => (vertex < mesh.vertexCount ? vertexPos(vertex) : extraPositions[vertex - mesh.vertexCount]);
  const internVertex = point => {
    const cell = SNAP * 2;
    const gx = Math.round(point[0] / cell);
    const gy = Math.round(point[1] / cell);
    const gz = Math.round(point[2] / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const key = `${gx + dx},${gy + dy},${gz + dz}`;
          for (const candidate of existingBuckets.get(key) ?? []) {
            if (Math.hypot(...subtract(point, vertexPos(candidate))) <= SNAP) return candidate;
          }
          for (const candidate of extraBuckets.get(key) ?? []) {
            if (Math.hypot(...subtract(point, extraPositions[candidate - mesh.vertexCount])) <= SNAP) return candidate;
          }
        }
      }
    }
    const index = mesh.vertexCount + extraPositions.length;
    extraPositions.push(point);
    extraSources.push(-1);
    const key = `${gx},${gy},${gz}`;
    if (!extraBuckets.has(key)) extraBuckets.set(key, []);
    extraBuckets.get(key).push(index);
    return index;
  };
  const faceSegments = new Map();
  const addFaceSegment = (face, v0, v1) => {
    if (v0 === v1) return;
    if (!faceSegments.has(face)) faceSegments.set(face, []);
    const list = faceSegments.get(face);
    const exists = list.some(seg => (seg[0] === v0 && seg[1] === v1) || (seg[0] === v1 && seg[1] === v0));
    if (!exists) list.push([v0, v1]);
  };
  for (let triA = 0; triA < triCount; triA++) {
    const faceA = triangleFaces[triA];
    for (let triB = triA + 1; triB < triCount; triB++) {
      const faceB = triangleFaces[triB];
      if (faceA === faceB) continue;
      if (facesShareVertex(faceA, faceB)) continue;
      if (!allSelected && Boolean(faceMask[faceA]) === Boolean(faceMask[faceB])) continue;
      if (!boundsOverlap(triBoxes[triA], triBoxes[triB], SNAP)) continue;
      const segment = intersectTriangles(triPoints[triA], triPoints[triB], PLANE_EPS);
      if (!segment) continue;
      const v0 = internVertex(segment[0]);
      const v1 = internVertex(segment[1]);
      if (v0 === v1) continue;
      addFaceSegment(faceA, v0, v1);
      addFaceSegment(faceB, v0, v1);
    }
  }
  if (faceSegments.size === 0) {
    throw new RangeError('The selected faces do not intersect with any other faces.');
  }
  // Register every intersection vertex onto any mesh edge it lies on so shared edges split uniformly without T-junctions.
  const edgeCrossings = new Map();
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const pFirst = vertexPos(first);
    const pSecond = vertexPos(second);
    const box = triangleBounds([pFirst, pSecond]);
    const hits = [];
    for (let extra = 0; extra < extraPositions.length; extra++) {
      const pos = extraPositions[extra];
      if (pos[0] < box.min[0] - SNAP || pos[0] > box.max[0] + SNAP) continue;
      if (pos[1] < box.min[1] - SNAP || pos[1] > box.max[1] + SNAP) continue;
      if (pos[2] < box.min[2] - SNAP || pos[2] > box.max[2] + SNAP) continue;
      const t = pointOnSegmentFraction(pos, pFirst, pSecond, SNAP);
      if (t === null) continue;
      const vertex = mesh.vertexCount + extra;
      if (extraSources[extra] === -1) extraSources[extra] = { from: first, to: second, t };
      hits.push({ t, vertex });
    }
    if (hits.length) {
      hits.sort((left, right) => left.t - right.t);
      const unique = [];
      for (const hit of hits) {
        if (!unique.some(existing => existing.vertex === hit.vertex)) unique.push(hit);
      }
      edgeCrossings.set(edge, unique);
    }
  }
  const output = [];
  let cutFaces = 0;
  for (let face = 0; face < polygons.length; face++) {
    const polygon = polygons[face];
    const hasEdgeSplit = polygon.sourceEdges.some(edge => edgeCrossings.has(edge));
    const segments = faceSegments.get(face);
    if (!hasEdgeSplit && !segments) {
      output.push(polygon);
      continue;
    }
    const outline = { ...polygon, vertices: [], sourceCorners: [], sourceEdges: [] };
    const size = polygon.vertices.length;
    for (let index = 0; index < size; index++) {
      const vertex = polygon.vertices[index];
      const corner = polygon.sourceCorners[index];
      const edge = polygon.sourceEdges[index];
      outline.vertices.push(vertex);
      outline.sourceCorners.push(corner);
      outline.sourceEdges.push(edge);
      const hits = edgeCrossings.get(edge);
      if (!hits) continue;
      const forward = vertex === mesh.edgeVertices[edge * 2];
      const nextCorner = polygon.sourceCorners[(index + 1) % size];
      for (const hit of forward ? hits : [...hits].reverse()) {
        if (outline.vertices.includes(hit.vertex)) continue;
        outline.vertices.push(hit.vertex);
        outline.sourceCorners.push({ from: corner, to: nextCorner, t: forward ? hit.t : 1 - hit.t });
        outline.sourceEdges.push(edge);
      }
    }
    if (!segments || segments.length === 0) {
      output.push(outline);
      continue;
    }
    const normal = [normals[face * 3], normals[face * 3 + 1], normals[face * 3 + 2]];
    const basis = makeBasis2d(normal);
    const origin3 = anyPos(outline.vertices[0]);
    const project2 = vertex => {
      const delta = subtract(anyPos(vertex), origin3);
      return [dot(delta, basis.uAxis), dot(delta, basis.vAxis)];
    };
    const outlineSet = new Set(outline.vertices);
    const mergedSegments = mergeCollinearSegments(segments, anyPos, outlineSet);
    const outline2d = outline.vertices.map(project2);
    // Split any 2D crossing cut segments inside this face first so constrained triangulation gets planar inputs.
    const resolvedSegments = [];
    for (const [sA, sB] of mergedSegments) {
      resolvedSegments.push([sA, sB]);
    }
    let splitLoop = true;
    let splitPasses = 0;
    const maxSplitPasses = Math.max(64, resolvedSegments.length * resolvedSegments.length * 2);
    while (splitLoop && splitPasses < maxSplitPasses) {
      splitPasses++;
      splitLoop = false;
      for (let i = 0; i < resolvedSegments.length && !splitLoop; i++) {
        for (let j = i + 1; j < resolvedSegments.length; j++) {
          const [a0, a1] = resolvedSegments[i];
          const [b0, b1] = resolvedSegments[j];
          if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
          const pA0 = project2(a0);
          const pA1 = project2(a1);
          const pB0 = project2(b0);
          const pB1 = project2(b1);
          if (!segmentsCrossStrictly2d(pA0, pA1, pB0, pB1)) continue;
          const denom = (pA0[0] - pA1[0]) * (pB0[1] - pB1[1]) - (pA0[1] - pA1[1]) * (pB0[0] - pB1[0]);
          if (Math.abs(denom) <= 1e-12) continue;
          const t = ((pA0[0] - pB0[0]) * (pB0[1] - pB1[1]) - (pA0[1] - pB0[1]) * (pB0[0] - pB1[0])) / denom;
          const cross3 = lerp(anyPos(a0), anyPos(a1), t);
          const crossVertex = internVertex(cross3);
          resolvedSegments.splice(j, 1);
          resolvedSegments.splice(i, 1);
          if (a0 !== crossVertex) resolvedSegments.push([a0, crossVertex]);
          if (a1 !== crossVertex) resolvedSegments.push([crossVertex, a1]);
          if (b0 !== crossVertex) resolvedSegments.push([b0, crossVertex]);
          if (b1 !== crossVertex) resolvedSegments.push([crossVertex, b1]);
          splitLoop = true;
          break;
        }
      }
    }
    const outlineSetForParts = outlineSet;
    const hasInteriorVertex = resolvedSegments.some(([a, b]) => !outlineSetForParts.has(a) || !outlineSetForParts.has(b));
    let parts = null;
    if (!hasInteriorVertex && resolvedSegments.length === 1) {
      const [firstV, lastV] = resolvedSegments[0];
      const firstIdx = outline.vertices.indexOf(firstV);
      const lastIdx = outline.vertices.indexOf(lastV);
      const count = outline.vertices.length;
      const adjacent = (firstIdx + 1) % count === lastIdx || (lastIdx + 1) % count === firstIdx;
      if (firstIdx >= 0 && lastIdx >= 0 && !adjacent) {
        const mid2 = [(outline2d[firstIdx][0] + outline2d[lastIdx][0]) / 2, (outline2d[firstIdx][1] + outline2d[lastIdx][1]) / 2];
        if (pointInPolygon2d(mid2, outline2d)) {
          parts = splitPolygon(outline, firstIdx, lastIdx, [], outline.sourceCorners[firstIdx])
            .filter(piece => piece.vertices.length >= 3)
            .map(piece => ({ ...piece, tags: [...polygon.tags, `${name}.cut`] }));
        }
      }
    }
    if (!parts || parts.length <= 1) {
      const uniqueVertices = [...outline.vertices];
      const indexOfVertex = new Map();
      outline.vertices.forEach((vertex, index) => indexOfVertex.set(vertex, index));
      for (const [sA, sB] of resolvedSegments) {
        for (const v of [sA, sB]) {
          if (indexOfVertex.has(v)) continue;
          const pt2 = project2(v);
          if (!pointInPolygon2d(pt2, outline2d) && !onPolygonBoundary2d(pt2, outline2d, SNAP)) continue;
          indexOfVertex.set(v, uniqueVertices.length);
          uniqueVertices.push(v);
        }
      }
      const points2d = uniqueVertices.map(project2);
      const outlineIndices = outline.vertices.map(vertex => indexOfVertex.get(vertex));
      const constraints = [];
      for (let index = 0; index < outlineIndices.length; index++) {
        constraints.push([outlineIndices[index], outlineIndices[(index + 1) % outlineIndices.length]]);
      }
      for (const [sA, sB] of resolvedSegments) {
        const iA = indexOfVertex.get(sA);
        const iB = indexOfVertex.get(sB);
        if (iA !== undefined && iB !== undefined && iA !== iB) constraints.push([iA, iB]);
      }
      const tris = delaunayWithConstraints2d(points2d, outlineIndices, constraints);
      if (tris.length > 0) {
        const fallbackCorner = outline.sourceCorners[0];
        parts = tris.map(tri => {
          const verts = tri.map(index => uniqueVertices[index]);
          const triNormal = cross(subtract(anyPos(verts[1]), anyPos(verts[0])), subtract(anyPos(verts[2]), anyPos(verts[0])));
          if (dot(triNormal, normal) < 0) verts.reverse();
          return {
            vertices: verts,
            sourceFace: polygon.sourceFace,
            sourceCorners: verts.map(vertex => cornerSourceForVertex(outline, vertex, fallbackCorner)),
            sourceEdges: verts.map(() => -1),
            keepTags: polygon.keepTags ?? true,
            tags: [...polygon.tags, `${name}.cut`],
          };
        });
      }
    }
    if (parts && parts.length > 1) {
      cutFaces++;
      output.push(...parts);
    } else if (parts && parts.length === 1) {
      output.push({ ...parts[0], tags: [...polygon.tags, `${name}.cut`] });
    } else {
      output.push(outline);
    }
  }
  if (cutFaces === 0 && extraPositions.length === 0) {
    throw new RangeError('The selected faces do not cross any other face interior.');
  }
  const totalVertices = mesh.vertexCount + extraPositions.length;
  if (maxVertices !== undefined && totalVertices > maxVertices) {
    throw new RangeError(`intersect would grow the mesh to ${totalVertices} vertices, over the limit of ${maxVertices}.`);
  }
  if (maxFaces !== undefined && output.length > maxFaces) {
    throw new RangeError(`intersect would grow the mesh to ${output.length} faces, over the limit of ${maxFaces}.`);
  }
  const resultMesh = buildPolygonMesh(mesh, output, extraPositions, extraSources);
  return {
    mesh: resultMesh,
    cutFaces,
    newVertices: Math.max(0, resultMesh.vertexCount - mesh.vertexCount),
  };
}

/** Validate and normalize `flip_edge`, `extrude_verts`, and `intersect` recipe edits. */
export function normalizeBatchEdit(edit, normalized, index, { vector }) {
  switch (edit.op) {
    case 'flip_edge':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      break;
    case 'extrude_verts':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.offset = vector(edit.offset, index, 'offset');
      break;
    case 'intersect':
      if (edit.select !== undefined) {
        normalized.select = editRuleObject(edit.select, index, 'select', 'a face rule such as { "all": true } or { "tag": "cutter" }');
      }
      break;
  }
}

/** Enforce vertex budget before allocating in `extrude_verts`. */
export function checkBatchBudget(mesh, edit, limits, index, editFailure) {
  if (edit.op !== 'extrude_verts' || !limits?.maxVertices) return;
  let mask;
  try {
    mask = selectVertices(mesh, edit.verts);
  } catch (error) {
    throw editFailure(error, index, 'extrude_verts');
  }
  const added = countSelected(mask);
  if (mesh.vertexCount + added > limits.maxVertices) {
    throw editField(
      index,
      'verts',
      edit.verts,
      `a vertex selection that keeps the mesh within ${limits.maxVertices} vertices (this edit would add ${added} to ${mesh.vertexCount})`,
      RangeError,
    );
  }
}

/** Execute a validated batch operation (`flip_edge`, `extrude_verts`, `intersect`). */
export function runBatchEdit(mesh, edit, limits) {
  switch (edit.op) {
    case 'flip_edge': {
      const outcome = flipEdges(mesh, selectEdges(mesh, edit.edges, edgeFaces(mesh)));
      return { mesh: outcome.mesh, result: { flippedEdges: outcome.flippedEdges } };
    }
    case 'extrude_verts': {
      const outcome = extrudeVertices(mesh, selectVertices(mesh, edit.verts), {
        offset: edit.offset,
        maxVertices: limits?.maxVertices,
      });
      return { mesh: outcome.mesh, result: { extrudedVertices: outcome.extrudedVertices, addedEdges: outcome.addedEdges } };
    }
    case 'intersect': {
      const mask = edit.select ? selectFaces(mesh, edit.select) : null;
      const outcome = intersectFaces(mesh, mask, {
        name: edit.name,
        maxFaces: limits?.maxFaces,
        maxVertices: limits?.maxVertices,
      });
      return { mesh: outcome.mesh, result: { cutFaces: outcome.cutFaces, newVertices: outcome.newVertices } };
    }
  }
  throw new TypeError(`Not a batch mesh edit: ${edit.op}`);
}
