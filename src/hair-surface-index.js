// A bounding box tree over the triangles of a hair root surface, built once per hair build and shared by the strokes that
// need the surface (`add` and `slide`, #3881). Each query visits a handful of boxes, so a stroke costs the strands it
// touches and not the triangles of the surface. The tree splits at the median of the triangle centres, ties broken by
// triangle order, so the same surface always gives the same tree and the same answers. Every node keeps the area of the
// triangles under it, so an area-weighted draw inside a brush walks down the tree instead of listing every triangle.

const LEAF_SIZE = 4;

// Writes the closest point of the triangle to (x, y, z) into `out` (the standard region test on its corners, edges and
// face) with scalar math, so a query allocates nothing per triangle.
function closestOnTriangleInto(out, x, y, z, [cornerA, cornerB, cornerC]) {
  const abx = cornerB[0] - cornerA[0];
  const aby = cornerB[1] - cornerA[1];
  const abz = cornerB[2] - cornerA[2];
  const acx = cornerC[0] - cornerA[0];
  const acy = cornerC[1] - cornerA[1];
  const acz = cornerC[2] - cornerA[2];
  const d1 = abx * (x - cornerA[0]) + aby * (y - cornerA[1]) + abz * (z - cornerA[2]);
  const d2 = acx * (x - cornerA[0]) + acy * (y - cornerA[1]) + acz * (z - cornerA[2]);
  const d3 = abx * (x - cornerB[0]) + aby * (y - cornerB[1]) + abz * (z - cornerB[2]);
  const d4 = acx * (x - cornerB[0]) + acy * (y - cornerB[1]) + acz * (z - cornerB[2]);
  const d5 = abx * (x - cornerC[0]) + aby * (y - cornerC[1]) + abz * (z - cornerC[2]);
  const d6 = acx * (x - cornerC[0]) + acy * (y - cornerC[1]) + acz * (z - cornerC[2]);
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  let along = 0;
  let across = 0;
  if (d1 <= 0 && d2 <= 0) {
    // corner A
  } else if (d3 >= 0 && d4 <= d3) {
    along = 1;
  } else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    along = d1 / (d1 - d3);
  } else if (d6 >= 0 && d5 <= d6) {
    across = 1;
  } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    across = d2 / (d2 - d6);
  } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    across = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    along = 1 - across;
  } else {
    const denominator = 1 / (va + vb + vc);
    along = vb * denominator;
    across = vc * denominator;
  }
  out[0] = cornerA[0] + abx * along + acx * across;
  out[1] = cornerA[1] + aby * along + acy * across;
  out[2] = cornerA[2] + abz * along + acz * across;
  return out;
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

function buildNode(order, boxes, areas, start, end) {
  const bounds = mergedBounds(order.slice(start, end).map(index => boxes[index]));
  if (end - start <= LEAF_SIZE) {
    let area = 0;
    for (let slot = start; slot < end; slot++) area += areas[order[slot]];
    return { ...bounds, area, start, end };
  }
  const extents = bounds.maximum.map((value, axis) => value - bounds.minimum[axis]);
  const axis = extents.indexOf(Math.max(...extents));
  const centre = index => boxes[index].minimum[axis] + boxes[index].maximum[axis];
  const sorted = order.slice(start, end).sort((first, second) => centre(first) - centre(second) || first - second);
  sorted.forEach((index, offset) => { order[start + offset] = index; });
  const middle = (start + end) >> 1;
  const left = buildNode(order, boxes, areas, start, middle);
  const right = buildNode(order, boxes, areas, middle, end);
  return { ...bounds, area: left.area + right.area, left, right };
}

function distanceSquaredToBox(x, y, z, box) {
  const outsideX = Math.max(box.minimum[0] - x, 0, x - box.maximum[0]);
  const outsideY = Math.max(box.minimum[1] - y, 0, y - box.maximum[1]);
  const outsideZ = Math.max(box.minimum[2] - z, 0, z - box.maximum[2]);
  return outsideX * outsideX + outsideY * outsideY + outsideZ * outsideZ;
}

function overlapsCube(box, centre, reach) {
  return box.maximum[0] >= centre[0] - reach && box.minimum[0] <= centre[0] + reach
    && box.maximum[1] >= centre[1] - reach && box.minimum[1] <= centre[1] + reach
    && box.maximum[2] >= centre[2] - reach && box.minimum[2] <= centre[2] + reach;
}

function insideCube(box, centre, reach) {
  return box.minimum[0] >= centre[0] - reach && box.maximum[0] <= centre[0] + reach
    && box.minimum[1] >= centre[1] - reach && box.maximum[1] <= centre[1] + reach
    && box.minimum[2] >= centre[2] - reach && box.maximum[2] <= centre[2] + reach;
}

/** `triangles` are `{ points, area }` entries as hair.js `surfaceTriangles` makes them. Returns `closestPoint` and `areaSampler`. */
export function buildSurfaceIndex(triangles) {
  const boxes = triangles.map(boundsOf);
  const areas = triangles.map(triangle => triangle.area);
  const order = triangles.map((_, index) => index);
  const root = triangles.length ? buildNode(order, boxes, areas, 0, triangles.length) : null;
  const scratch = [0, 0, 0];

  /** The point of the surface closest to `point`, or null for a surface with no triangles. */
  function closestPoint(point) {
    const [x, y, z] = point;
    let best = null;
    let bestDistanceSquared = Infinity;
    const stack = root ? [root] : [];
    while (stack.length) {
      const node = stack.pop();
      if (distanceSquaredToBox(x, y, z, node) >= bestDistanceSquared) continue;
      if (!node.left) {
        for (let slot = node.start; slot < node.end; slot++) {
          closestOnTriangleInto(scratch, x, y, z, triangles[order[slot]].points);
          const distanceSquared = (scratch[0] - x) ** 2 + (scratch[1] - y) ** 2 + (scratch[2] - z) ** 2;
          if (distanceSquared < bestDistanceSquared) {
            best = scratch.slice();
            bestDistanceSquared = distanceSquared;
          }
        }
        continue;
      }
      const nearLeft = distanceSquaredToBox(x, y, z, node.left) <= distanceSquaredToBox(x, y, z, node.right);
      stack.push(nearLeft ? node.right : node.left, nearLeft ? node.left : node.right);
    }
    return best;
  }

  /**
   * The triangles whose box overlaps the cube of half-size `reach` around `centre`, as pieces of the tree: a node wholly
   * inside the cube counts as one piece with its stored area, and only triangles in the nodes that cross the cube's faces
   * are listed one by one. `pick(fraction)` returns the triangle an area-weighted draw of `fraction` (0 to 1) falls in, in
   * a fixed tree order, and `visited` is the number of nodes the collection looked at.
   */
  function areaSampler(centre, reach) {
    const pieces = [];
    const cumulative = [];
    let total = 0;
    let visited = 0;
    const stack = root ? [root] : [];
    while (stack.length) {
      const node = stack.pop();
      visited++;
      if (!overlapsCube(node, centre, reach)) continue;
      if (insideCube(node, centre, reach)) {
        pieces.push({ node });
        cumulative.push(total += node.area);
      } else if (node.left) {
        stack.push(node.right, node.left);
      } else {
        for (let slot = node.start; slot < node.end; slot++) {
          if (!overlapsCube(boxes[order[slot]], centre, reach)) continue;
          pieces.push({ triangle: order[slot] });
          cumulative.push(total += areas[order[slot]]);
        }
      }
    }

    function pick(fraction) {
      const target = Math.min(Math.max(fraction, 0), 1) * total;
      let low = 0;
      let high = pieces.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (cumulative[middle] >= target) high = middle;
        else low = middle + 1;
      }
      const piece = pieces[low];
      if (piece.triangle !== undefined) return triangles[piece.triangle];
      let remaining = target - (low ? cumulative[low - 1] : 0);
      let node = piece.node;
      while (node.left) {
        if (remaining <= node.left.area) {
          node = node.left;
        } else {
          remaining -= node.left.area;
          node = node.right;
        }
      }
      for (let slot = node.start; slot < node.end - 1; slot++) {
        remaining -= areas[order[slot]];
        if (remaining <= 0) return triangles[order[slot]];
      }
      return triangles[order[node.end - 1]];
    }

    return { totalArea: total, visited, pick };
  }

  return { closestPoint, areaSampler };
}
