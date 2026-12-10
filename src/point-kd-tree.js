// A static k-d tree over a flat list of points (x, y, z per point) for exact nearest-point queries.
// A tie in distance goes to the lowest point index, so the answer never depends on how the tree was built.

function isBefore(points, first, second, axis) {
  const difference = points[first * 3 + axis] - points[second * 3 + axis];
  if (difference !== 0) return difference < 0;
  return first < second;
}

function selectMedian(points, order, low, high, middle, axis) {
  let left = low;
  let right = high;
  while (left < right) {
    const pivot = order[(left + right) >> 1];
    let i = left;
    let j = right;
    while (i <= j) {
      while (isBefore(points, order[i], pivot, axis)) i++;
      while (isBefore(points, pivot, order[j], axis)) j--;
      if (i <= j) {
        const swap = order[i];
        order[i] = order[j];
        order[j] = swap;
        i++;
        j--;
      }
    }
    if (middle <= j) right = j;
    else if (middle >= i) left = i;
    else return;
  }
}

function buildRange(points, order, low, high, depth) {
  if (low >= high) return;
  const middle = (low + high) >> 1;
  selectMedian(points, order, low, high, middle, depth % 3);
  buildRange(points, order, low, middle - 1, depth + 1);
  buildRange(points, order, middle + 1, high, depth + 1);
}

/** Builds the tree over `points` (a Float64Array of x, y, z triples) and returns { nearest(x, y, z) }, the index of the closest point. */
export function buildPointTree(points) {
  const count = points.length / 3;
  const order = Uint32Array.from({ length: count }, (_, index) => index);
  buildRange(points, order, 0, count - 1, 0);
  let bestIndex = -1;
  let bestDistance = Infinity;
  let queryX = 0;
  let queryY = 0;
  let queryZ = 0;

  function visit(low, high, depth) {
    if (low > high) return;
    const middle = (low + high) >> 1;
    const index = order[middle];
    const axis = depth % 3;
    const dx = points[index * 3] - queryX;
    const dy = points[index * 3 + 1] - queryY;
    const dz = points[index * 3 + 2] - queryZ;
    const distance = dx * dx + dy * dy + dz * dz;
    if (distance < bestDistance || (distance === bestDistance && index < bestIndex)) {
      bestDistance = distance;
      bestIndex = index;
    }
    const offset = (axis === 0 ? queryX : axis === 1 ? queryY : queryZ) - points[index * 3 + axis];
    const nearFirst = offset <= 0;
    if (nearFirst) visit(low, middle - 1, depth + 1);
    else visit(middle + 1, high, depth + 1);
    if (offset * offset <= bestDistance) {
      if (nearFirst) visit(middle + 1, high, depth + 1);
      else visit(low, middle - 1, depth + 1);
    }
  }

  return {
    count,
    nearest(x, y, z) {
      bestIndex = -1;
      bestDistance = Infinity;
      queryX = x;
      queryY = y;
      queryZ = z;
      visit(0, count - 1, 0);
      return bestIndex;
    },
  };
}
