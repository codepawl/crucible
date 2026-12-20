import { buildTriangleBvh, traverseBvhPairs, traverseTriangleBvh, pointBoxDistance, rayBoxDistance } from './triangle-bvh.js';
import { closestPointOnTriangle, intersectRayTriangle, readTriangle, triangleNormal, trianglesIntersect } from './triangle-math.js';
import { openEdgeCount } from './agent-measure-surface.js';

const axes = [0, 1, 2];
const ray = [1, 0.371390677, 0.692582404];

// A crossing must extend to both sides of both planes. Coplanar faces and a resting edge have zero span.
function crossingSpan(triangle, plane) {
  const normal = triangleNormal(plane, [0, 0, 0]);
  const distances = axes.map(corner => axes.reduce((sum, axis) =>
    sum + (triangle[corner * 3 + axis] - plane[axis]) * normal[axis], 0));
  return Math.min(Math.max(...distances), -Math.min(...distances));
}

function read(surface, index, triangle, budget) {
  if (--budget.tests < 0) throw budget;
  readTriangle(surface.positions, surface.indices, index, triangle);
}

// For closed surfaces also catch containment and aligned edges. Count each ray hit once across a shared edge.
function insideDepth(point, surface, budget) {
  const bounds = surface.tree.nodeBounds;
  if (axes.some(axis => point[axis] <= bounds[axis] || point[axis] >= bounds[axis + 3])) return 0;
  const triangle = new Float64Array(9);
  const hits = [];
  traverseTriangleBvh(surface.tree, (box, offset) => rayBoxDistance(point, ray, box, offset), Number.isFinite, index => {
    read(surface, index, triangle, budget);
    const distance = intersectRayTriangle(point, ray, triangle);
    if (distance >= 0) hits.push(distance);
  });
  hits.sort((left, right) => left - right);
  if (hits.filter((hit, index) => !index || hit - hits[index - 1] > 1e-9).length % 2 === 0) return 0;
  const closest = [0, 0, 0];
  let depth = Infinity;
  traverseTriangleBvh(surface.tree, (box, offset) => pointBoxDistance(point, box, offset), bound => bound < depth, index => {
    read(surface, index, triangle, budget);
    closestPointOnTriangle(point, triangle, closest);
    depth = Math.min(depth, Math.hypot(...axes.map(axis => closest[axis] - point[axis])));
  });
  return depth;
}

function sampleInterior(source, target, budget, record) {
  const triangle = new Float64Array(9);
  const seen = new Set();
  for (let index = 0; index < source.indices.length / 3; index++) {
    read(source, index, triangle, budget);
    for (const corner of axes) {
      const vertex = source.indices[3 * index + corner];
      if (seen.has(vertex)) continue;
      seen.add(vertex);
      const point = triangle.slice(3 * corner, 3 * corner + 3);
      record(insideDepth(point, target, budget), point);
    }
    const centre = axes.map(axis => (triangle[axis] + triangle[3 + axis] + triangle[6 + axis]) / 3);
    record(insideDepth(centre, target, budget), centre);
  }
}

// A measured witness in metres, not the minimum translation that separates arbitrary non-convex solids.
export function contactDepth(first, second, budget) {
  let depth = 0;
  let target;
  function record(distance, point) {
    if (distance <= depth) return;
    depth = distance;
    target = Array.from(point);
  }
  if (axes.some(axis => first.max[axis] < second.min[axis] || second.max[axis] < first.min[axis])) return { depth };
  first.tree ??= buildTriangleBvh(first.positions, first.indices);
  second.tree ??= buildTriangleBvh(second.positions, second.indices);
  const left = new Float64Array(9);
  const right = new Float64Array(9);
  const segment = new Float64Array(6);
  traverseBvhPairs(first.tree, second.tree, second.positions, (one, two) => {
    read(first, one, left, budget);
    read(second, two, right, budget);
    if (!trianglesIntersect(left, right, segment)) return false;
    if (axes.every(axis => segment[axis] === segment[axis + 3])) return false;
    const span = Math.min(crossingSpan(left, right), crossingSpan(right, left));
    record(span, axes.map(axis => (segment[axis] + segment[axis + 3]) / 2));
    return false;
  });
  const firstClosed = openEdgeCount(first) === 0;
  const secondClosed = openEdgeCount(second) === 0;
  if (secondClosed) sampleInterior(first, second, budget, record);
  if (firstClosed) sampleInterior(second, first, budget, record);
  if (firstClosed && secondClosed) {
    // Coincident shells can have no strictly interior surface samples.
    const centre = axes.map(axis => (Math.max(first.min[axis], second.min[axis]) + Math.min(first.max[axis], second.max[axis])) / 2);
    record(Math.min(insideDepth(centre, first, budget), insideDepth(centre, second, budget)), centre);
  }
  return { depth, target };
}
