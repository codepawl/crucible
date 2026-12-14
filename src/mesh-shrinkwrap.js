import { invalidField } from './field-error.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { triangulatedSurface } from './mesh-surface-distance.js';
import { vertexNormals } from './mesh-normals.js';
import { vertexGroupWeights } from './mesh-data.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { MAX_SHRINKWRAP_TRIANGLE_TESTS } from './mesh-operations.js';
import { projectionNormals, projectVertex } from './mesh-projection-options.js';

// The shrinkwrap mesh edit, after Blender's Shrinkwrap modifier: selected vertices move onto a target surface via
// nearest surface point, nearest vertex, projection along a fixed direction, or projection along the target's normal,
// then stand off according to wrapMode and offset. Targets may be inline primitives or scene geometry references.

const VERTEX_LEAF_SIZE = 8;

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function normalizedVector(vector, fallback) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length > 1e-9 ? [vector[0] / length, vector[1] / length, vector[2] / length] : fallback;
}

function buildVertexTree(positions, indices, start, end) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = start; i < end; i++) {
    const offset = indices[i] * 3;
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[offset + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  if (end - start <= VERTEX_LEAF_SIZE) return { leaf: true, min, max, start, end };
  const spans = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const axis = spans[0] >= spans[1] && spans[0] >= spans[2] ? 0 : spans[1] >= spans[2] ? 1 : 2;
  const slice = Array.from(indices.subarray(start, end)).sort((first, second) => positions[first * 3 + axis] - positions[second * 3 + axis]);
  indices.set(slice, start);
  const mid = (start + end) >> 1;
  return {
    leaf: false,
    min,
    max,
    left: buildVertexTree(positions, indices, start, mid),
    right: buildVertexTree(positions, indices, mid, end),
  };
}

function boxDistanceSquared(point, min, max) {
  let distanceSquared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const coordinate = point[axis];
    if (coordinate < min[axis]) distanceSquared += (min[axis] - coordinate) ** 2;
    else if (coordinate > max[axis]) distanceSquared += (coordinate - max[axis]) ** 2;
  }
  return distanceSquared;
}

export function createVertexNearestIndex(positions) {
  const count = positions.length / 3;
  if (count === 0) return null;
  const indices = Uint32Array.from({ length: count }, (_, index) => index);
  const root = buildVertexTree(positions, indices, 0, indices.length);
  return (origin, maxDistance) => {
    let bestVertex = -1;
    let bestDistSq = maxDistance === undefined ? Infinity : maxDistance * maxDistance + 1e-12;
    const visit = node => {
      if (boxDistanceSquared(origin, node.min, node.max) > bestDistSq) return;
      if (node.leaf) {
        for (let i = node.start; i < node.end; i++) {
          const vertex = indices[i];
          const offset = vertex * 3;
          const dx = positions[offset] - origin[0];
          const dy = positions[offset + 1] - origin[1];
          const dz = positions[offset + 2] - origin[2];
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestVertex = vertex;
          }
        }
        return;
      }
      const leftDist = boxDistanceSquared(origin, node.left.min, node.left.max);
      const rightDist = boxDistanceSquared(origin, node.right.min, node.right.max);
      if (leftDist <= rightDist) {
        visit(node.left);
        visit(node.right);
      } else {
        visit(node.right);
        visit(node.left);
      }
    };
    visit(root);
    return bestVertex < 0 ? null : { vertex: bestVertex, distance: Math.sqrt(bestDistSq) };
  };
}

function createVertexQuery(target) {
  const nearest = createVertexNearestIndex(target.positions);
  if (!nearest) return null;
  const normals = vertexNormals(target);
  return (origin, maxDistance) => {
    const match = nearest(origin, maxDistance);
    if (!match) return { hit: null, triangleTests: 1 };
    const offset = match.vertex * 3;
    const point = [target.positions[offset], target.positions[offset + 1], target.positions[offset + 2]];
    const outward = [origin[0] - point[0], origin[1] - point[1], origin[2] - point[2]];
    const normal = normalizedVector(
      [normals[offset], normals[offset + 1], normals[offset + 2]],
      normalizedVector(outward, [0, 1, 0]),
    );
    return { hit: { point, normal, distance: match.distance }, triangleTests: 1 };
  };
}

function interpolatedHitNormal(surfaceIndices, targetVertexNormals, hit) {
  const base = hit.triangle * 3;
  const weights = hit.barycentric;
  const blended = [0, 0, 0];
  for (let corner = 0; corner < 3; corner++) {
    const vertex = surfaceIndices[base + corner] * 3;
    const weight = weights[corner];
    blended[0] += targetVertexNormals[vertex] * weight;
    blended[1] += targetVertexNormals[vertex + 1] * weight;
    blended[2] += targetVertexNormals[vertex + 2] * weight;
  }
  return normalizedVector(blended, hit.normal);
}

function findSurface(queryState, origin, edit, remainingTests, vertex) {
  const { mode, maxDistance } = edit;
  if (mode === 'nearest_vertex') return queryState.nearestVertex(origin, maxDistance);
  if (mode === 'project') return projectVertex(queryState.index, origin, vertex, edit, queryState.sourceNormals, remainingTests);
  const nearest = queryState.index.nearest(origin, { maxDistance, maxTriangleTests: remainingTests });
  if (mode !== 'target_normal_project' || !nearest.hit) return nearest;
  let totalTests = nearest.triangleTests;
  const targetNormal = interpolatedHitNormal(queryState.surface.indices, queryState.targetNormals, nearest.hit);
  let best = null;
  for (const rayDirection of [targetNormal, [-targetNormal[0], -targetNormal[1], -targetNormal[2]]]) {
    const budget = remainingTests - totalTests;
    if (budget <= 0) break;
    const projected = queryState.index.project({ origin, direction: rayDirection, maxDistance, maxTriangleTests: budget });
    totalTests += projected.triangleTests;
    if (projected.hit && (!best || projected.hit.distance < best.distance)) best = projected.hit;
  }
  return { hit: best ?? nearest.hit, triangleTests: totalTests };
}

// A projected vertex in on_surface stands off on the side it came from, as in Blender, so a sheet projected from outside a
// closed target stays outside and one projected from inside stays inside. Nearest modes stand off along the surface normal.
function standOffSide(normal, { mode, direction }, hit) {
  if (mode !== 'project') return 1;
  return dot(normal, hit.rayDirection ?? direction) > 0 ? -1 : 1;
}

export function wrappedPoint(origin, hit, edit) {
  const { wrapMode = 'on_surface', offset = 0 } = edit;
  const { point, normal } = hit;
  if (wrapMode === 'on_surface') {
    const side = standOffSide(normal, edit, hit);
    return point.map((coordinate, axis) => coordinate + normal[axis] * side * offset);
  }
  if (wrapMode === 'above_surface' || wrapMode === 'outside_surface') {
    return point.map((coordinate, axis) => coordinate + normal[axis] * offset);
  }
  const signedDistance = (origin[0] - point[0]) * normal[0] + (origin[1] - point[1]) * normal[1] + (origin[2] - point[2]) * normal[2];
  if (wrapMode === 'outside') {
    if (signedDistance >= offset) return origin;
    return point.map((coordinate, axis) => coordinate + normal[axis] * offset);
  }
  if (signedDistance <= -offset) return origin;
  return point.map((coordinate, axis) => coordinate - normal[axis] * offset);
}

/**
 * Move the selected vertices onto `target` (MeshData in the same space as `mesh`). Returns the new mesh, how many
 * vertices moved and how many found no surface (kept in place when `onMiss` is "keep", an error otherwise).
 */
export function shrinkwrapMesh(mesh, target, edit) {
  const { select, onMiss, mode = 'nearest', group } = edit;
  const weights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const flags = selectedVertices(mesh, select);
  const usesTriangleIndex = mode !== 'nearest_vertex';
  const surface = usesTriangleIndex ? triangulatedSurface(target) : null;
  const index = usesTriangleIndex ? createMeshQueryIndex({ positions: new Float32Array(surface.positions), indices: surface.indices }) : null;
  const queryState = {
    surface,
    index,
    targetNormals: mode === 'target_normal_project' ? vertexNormals(target) : null,
    sourceNormals: projectionNormals(mesh, edit),
    nearestVertex: mode === 'nearest_vertex' ? createVertexQuery(target) : null,
  };
  const positions = new Float32Array(mesh.positions);
  let movedVertices = 0;
  let missedVertices = 0;
  let triangleTests = 0;
  try {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (!flags[vertex]) continue;
      const weight = weights ? weights[vertex] : 1;
      if (!(weight > 0)) continue;
      if (mode === 'nearest_vertex' && !queryState.nearestVertex) {
        missedVertices++;
        if (onMiss === 'error') throw invalidField('target', target, 'a non-empty target mesh with at least one vertex');
        continue;
      }
      const remainingTests = MAX_SHRINKWRAP_TRIANGLE_TESTS - triangleTests;
      if (remainingTests <= 0) throw invalidField('select', 'a selection that needs too many triangle tests', 'fewer faces or a simpler target, such as a smaller select');
      const origin = Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
      const found = findSurface(queryState, origin, edit, remainingTests, vertex);
      triangleTests += found.triangleTests;
      if (!found.hit) {
        missedVertices++;
        if (onMiss === 'error') throw invalidField('onMiss', onMiss, `"keep", such as onMiss "keep", to leave vertices that find no surface in place (vertex ${vertex} found none); or raise maxDistance, or change the direction`);
        continue;
      }
      const destination = wrappedPoint(origin, found.hit, edit);
      for (let axis = 0; axis < 3; axis++) {
        positions[vertex * 3 + axis] = origin[axis] + (destination[axis] - origin[axis]) * weight;
      }
      movedVertices++;
    }
  } finally {
    index?.dispose();
  }
  return { mesh: withPositions(mesh, positions), movedVertices, missedVertices };
}
