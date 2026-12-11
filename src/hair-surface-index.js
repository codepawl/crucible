// A bounding box tree over the triangles of a hair root surface, built once per hair build and shared by the strokes that
// need the surface (`add` and `slide`, #3881). Each query visits a handful of boxes, so a stroke costs the strands it
// touches and not the triangles of the surface. The tree splits at the median of the triangle centres, ties broken by
// triangle order, so the same surface always gives the same tree and the same answers.

const LEAF_SIZE = 4;

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const scale = (a, factor) => a.map(value => value * factor);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The closest point of the triangle to `point` (the standard region test on its corners, edges and face). */
export function closestOnTriangle(point, [cornerA, cornerB, cornerC]) {
  const edgeAB = subtract(cornerB, cornerA);
  const edgeAC = subtract(cornerC, cornerA);
  const toA = subtract(point, cornerA);
  const d1 = dot(edgeAB, toA);
  const d2 = dot(edgeAC, toA);
  if (d1 <= 0 && d2 <= 0) return cornerA;
  const toB = subtract(point, cornerB);
  const d3 = dot(edgeAB, toB);
  const d4 = dot(edgeAC, toB);
  if (d3 >= 0 && d4 <= d3) return cornerB;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(cornerA, scale(edgeAB, d1 / (d1 - d3)));
  const toC = subtract(point, cornerC);
  const d5 = dot(edgeAB, toC);
  const d6 = dot(edgeAC, toC);
  if (d6 >= 0 && d5 <= d6) return cornerC;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(cornerA, scale(edgeAC, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(cornerB, scale(subtract(cornerC, cornerB), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const denominator = 1 / (va + vb + vc);
  return add(cornerA, add(scale(edgeAB, vb * denominator), scale(edgeAC, vc * denominator)));
}

function boundsOf(triangle) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const point of triangle.points) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], point[axis]);
      maximum[axis] = Math.max(maximum[axis], point[axis]);
    }
  }
  return { minimum, maximum };
}

function mergedBounds(boxes) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], box.minimum[axis]);
      maximum[axis] = Math.max(maximum[axis], box.maximum[axis]);
    }
  }
  return { minimum, maximum };
}

function buildNode(order, boxes, start, end) {
  const bounds = mergedBounds(order.slice(start, end).map(index => boxes[index]));
  if (end - start <= LEAF_SIZE) return { ...bounds, start, end };
  const extents = bounds.maximum.map((value, axis) => value - bounds.minimum[axis]);
  const axis = extents.indexOf(Math.max(...extents));
  const centre = index => boxes[index].minimum[axis] + boxes[index].maximum[axis];
  const sorted = order.slice(start, end).sort((first, second) => centre(first) - centre(second) || first - second);
  sorted.forEach((index, offset) => { order[start + offset] = index; });
  const middle = (start + end) >> 1;
  return { ...bounds, left: buildNode(order, boxes, start, middle), right: buildNode(order, boxes, middle, end) };
}

function distanceSquaredToBox(point, box) {
  let sum = 0;
  for (let axis = 0; axis < 3; axis++) {
    const outside = Math.max(box.minimum[axis] - point[axis], 0, point[axis] - box.maximum[axis]);
    sum += outside * outside;
  }
  return sum;
}

/** `triangles` are `{ points }` entries as hair.js `surfaceTriangles` makes them. Returns `closestPoint` and `trianglesInBox`. */
export function buildSurfaceIndex(triangles) {
  const boxes = triangles.map(boundsOf);
  const order = triangles.map((_, index) => index);
  const root = triangles.length ? buildNode(order, boxes, 0, triangles.length) : null;

  /** The point of the surface closest to `point`, or null for a surface with no triangles. */
  function closestPoint(point) {
    let best = null;
    let bestDistanceSquared = Infinity;
    const stack = root ? [root] : [];
    while (stack.length) {
      const node = stack.pop();
      if (distanceSquaredToBox(point, node) >= bestDistanceSquared) continue;
      if (!node.left) {
        for (let slot = node.start; slot < node.end; slot++) {
          const candidate = closestOnTriangle(point, triangles[order[slot]].points);
          const distanceSquared = dot(subtract(candidate, point), subtract(candidate, point));
          if (distanceSquared < bestDistanceSquared) {
            best = candidate;
            bestDistanceSquared = distanceSquared;
          }
        }
        continue;
      }
      const nearLeft = distanceSquaredToBox(point, node.left) <= distanceSquaredToBox(point, node.right);
      stack.push(nearLeft ? node.right : node.left, nearLeft ? node.left : node.right);
    }
    return best;
  }

  /** The triangles whose box overlaps the cube of half-size `reach` around `centre`, in surface order. */
  function trianglesInBox(centre, reach) {
    const found = [];
    const stack = root ? [root] : [];
    while (stack.length) {
      const node = stack.pop();
      if (![0, 1, 2].every(axis => node.maximum[axis] >= centre[axis] - reach && node.minimum[axis] <= centre[axis] + reach)) continue;
      if (node.left) {
        stack.push(node.right, node.left);
        continue;
      }
      for (let slot = node.start; slot < node.end; slot++) {
        const index = order[slot];
        const box = boxes[index];
        if ([0, 1, 2].every(axis => box.maximum[axis] >= centre[axis] - reach && box.minimum[axis] <= centre[axis] + reach)) found.push(index);
      }
    }
    return found.sort((first, second) => first - second).map(index => triangles[index]);
  }

  return { closestPoint, trianglesInBox };
}
