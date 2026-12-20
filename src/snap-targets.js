// Snap targets and transform pivots as plain numbers: no DOM, no camera. The caller passes world matrices and a point or a
// pointer ray and gets the nearest point back, so a drag, a key move and a test all land on the same spot.
// A spatial grid over the meshes keeps a query to the few cells near the point, so 100k triangles answer in a few ms.

export const SNAP_TARGET_KINDS = Object.freeze(['vertex', 'edge-center', 'face-center', 'edge', 'face', 'grid']);
export const PIVOT_MODES = Object.freeze(['bounds-center', 'median', 'active', 'individual', 'cursor']);

export const SNAP_LIMITS = Object.freeze({ meshes: 512, triangles: 500000, targets: SNAP_TARGET_KINDS.length });

const TIE_EPSILON_FACTOR = 1e-6;
const COPLANAR_DOT = 1 - 1e-6;
const MAX_CELLS_PER_ELEMENT = 64;
const MAX_REGION_TRIANGLES = 4096;
const MAX_RAY_STEPS = 4096;
const TARGETS_BY_PRIORITY = SNAP_TARGET_KINDS;

function requireTargets(targets) {
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > SNAP_LIMITS.targets) {
    throw new RangeError(`targets must list 1 to ${SNAP_LIMITS.targets} of ${SNAP_TARGET_KINDS.join(', ')}.`);
  }
  for (const target of targets) {
    if (!SNAP_TARGET_KINDS.includes(target)) {
      throw new RangeError(`Unknown snap target ${JSON.stringify(target)}. Use one of ${SNAP_TARGET_KINDS.join(', ')}.`);
    }
  }
}

function requirePositive(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number, got ${JSON.stringify(value)}.`);
  }
}

function requirePoint(point, name) {
  if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
    throw new TypeError(`${name} must be [x, y, z] with finite numbers, got ${JSON.stringify(point)}.`);
  }
}

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lengthOf = a => Math.hypot(a[0], a[1], a[2]);
const along = (origin, direction, amount) => [origin[0] + direction[0] * amount, origin[1] + direction[1] * amount, origin[2] + direction[2] * amount];

function worldPoint(matrix, positions, vertex) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  if (!matrix) {
    return [x, y, z];
  }
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function triangleList(mesh) {
  if (mesh.indices?.length >= 3) {
    return mesh.indices;
  }
  const count = Math.floor(mesh.positions.length / 3);
  return Array.from({ length: count - (count % 3) }, (_, vertex) => vertex);
}

function weldKey(point, weld) {
  return `${Math.round(point[0] / weld)},${Math.round(point[1] / weld)},${Math.round(point[2] / weld)}`;
}

function findRoot(parents, index) {
  let root = index;
  while (parents[root] !== root) {
    root = parents[root];
  }
  let walker = index;
  while (parents[walker] !== root) {
    const next = parents[walker];
    parents[walker] = root;
    walker = next;
  }
  return root;
}

// Flat faces: triangles that share an edge and face the same way make one face, so a box side is one face, not two triangles.
function buildFaceRegions(triangles, weldedCorners, normals) {
  const parents = triangles.map((_, index) => index);
  const owners = new Map();
  const sizes = new Map();
  triangles.forEach((triangle, index) => {
    for (let corner = 0; corner < 3; corner += 1) {
      const first = weldedCorners[index * 3 + corner];
      const second = weldedCorners[index * 3 + ((corner + 1) % 3)];
      const key = first < second ? `${first}|${second}` : `${second}|${first}`;
      const other = owners.get(key);
      if (other === undefined) {
        owners.set(key, index);
        continue;
      }
      const sameFace = dot(normals[index], normals[other]) >= COPLANAR_DOT;
      const rootA = findRoot(parents, index);
      const rootB = findRoot(parents, other);
      const combined = (sizes.get(rootA) ?? 1) + (sizes.get(rootB) ?? 1);
      if (sameFace && rootA !== rootB && combined <= MAX_REGION_TRIANGLES) {
        parents[rootA] = rootB;
        sizes.set(rootB, combined);
      }
    }
  });
  return triangles.map((_, index) => findRoot(parents, index));
}

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

class SpatialGrid {
  constructor(cellSize) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.large = [];
    this.lowestCell = [Infinity, Infinity, Infinity];
    this.highestCell = [-Infinity, -Infinity, -Infinity];
    this.cellsVisited = 0;
  }

  cellOf(value) {
    return Math.floor(value / this.cellSize);
  }

  add(low, high, entry) {
    const lowCells = low.map(value => this.cellOf(value));
    const highCells = high.map(value => this.cellOf(value));
    const span = (highCells[0] - lowCells[0] + 1) * (highCells[1] - lowCells[1] + 1) * (highCells[2] - lowCells[2] + 1);
    if (span > MAX_CELLS_PER_ELEMENT) {
      this.large.push(entry);
      return;
    }
    for (let x = lowCells[0]; x <= highCells[0]; x += 1) {
      for (let y = lowCells[1]; y <= highCells[1]; y += 1) {
        for (let z = lowCells[2]; z <= highCells[2]; z += 1) {
          const key = cellKey(x, y, z);
          const cell = this.cells.get(key);
          if (cell) {
            cell.entries.push(entry);
          } else {
            this.cells.set(key, { x, y, z, entries: [entry] });
          }
          this.lowestCell = [Math.min(this.lowestCell[0], x), Math.min(this.lowestCell[1], y), Math.min(this.lowestCell[2], z)];
          this.highestCell = [Math.max(this.highestCell[0], x), Math.max(this.highestCell[1], y), Math.max(this.highestCell[2], z)];
        }
      }
    }
  }

  // The cost follows the occupied cells, never the radius: a box wider than the grid is clipped to the cells in use, and a
  // box that still covers more cells than are occupied walks the occupied cells instead.
  collect(low, high, into) {
    this.cellsVisited = 0;
    if (this.cells.size === 0) {
      return;
    }
    const lowCells = low.map((value, axis) => Math.max(this.cellOf(value), this.lowestCell[axis]));
    const highCells = high.map((value, axis) => Math.min(this.cellOf(value), this.highestCell[axis]));
    const boxCells = [0, 1, 2].reduce((total, axis) => total * Math.max(0, highCells[axis] - lowCells[axis] + 1), 1);
    if (boxCells > this.cells.size) {
      for (const cell of this.cells.values()) {
        this.cellsVisited += 1;
        const inside = [cell.x, cell.y, cell.z].every((value, axis) => value >= lowCells[axis] && value <= highCells[axis]);
        if (inside) {
          cell.entries.forEach(entry => into.add(entry));
        }
      }
      return;
    }
    for (let x = lowCells[0]; x <= highCells[0]; x += 1) {
      for (let y = lowCells[1]; y <= highCells[1]; y += 1) {
        for (let z = lowCells[2]; z <= highCells[2]; z += 1) {
          this.cellsVisited += 1;
          const cell = this.cells.get(cellKey(x, y, z));
          if (cell) {
            cell.entries.forEach(entry => into.add(entry));
          }
        }
      }
    }
  }
}

function boundsOf(points) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], point[axis]);
      high[axis] = Math.max(high[axis], point[axis]);
    }
  }
  return { low, high };
}

function featureEdges(mesh, triangles, weldedCorners, normals) {
  if (mesh.edgeVertices?.length >= 2) {
    return Array.from({ length: Math.floor(mesh.edgeVertices.length / 2) }, (_, edge) => [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]);
  }
  const seen = new Map();
  triangles.forEach((triangle, index) => {
    for (let corner = 0; corner < 3; corner += 1) {
      const first = weldedCorners[index * 3 + corner];
      const second = weldedCorners[index * 3 + ((corner + 1) % 3)];
      const key = first < second ? `${first}|${second}` : `${second}|${first}`;
      const entry = seen.get(key) ?? { ends: [triangle[corner], triangle[(corner + 1) % 3]], faces: [] };
      entry.faces.push(index);
      seen.set(key, entry);
    }
  });
  const edges = [];
  for (const entry of seen.values()) {
    const sharp = entry.faces.length !== 2 || dot(normals[entry.faces[0]], normals[entry.faces[1]]) < COPLANAR_DOT;
    if (sharp) {
      edges.push(entry.ends);
    }
  }
  return edges;
}

function indexMesh(mesh, meshIndex, options, collected) {
  const flat = triangleList(mesh);
  const triangles = [];
  for (let base = 0; base + 2 < flat.length; base += 3) {
    triangles.push([flat[base], flat[base + 1], flat[base + 2]]);
  }
  const worldVertices = new Map();
  const world = vertex => {
    if (!worldVertices.has(vertex)) {
      worldVertices.set(vertex, worldPoint(mesh.matrix, mesh.positions, vertex));
    }
    return worldVertices.get(vertex);
  };
  const weldIds = new Map();
  const weldedCorners = [];
  const corners = [];
  for (const triangle of triangles) {
    for (const vertex of triangle) {
      const key = weldKey(world(vertex), options.weld);
      if (!weldIds.has(key)) {
        weldIds.set(key, weldIds.size);
      }
      weldedCorners.push(weldIds.get(key));
      corners.push(world(vertex));
    }
  }
  const normals = triangles.map((_, index) => {
    const normal = cross(subtract(corners[index * 3 + 1], corners[index * 3]), subtract(corners[index * 3 + 2], corners[index * 3]));
    const length = lengthOf(normal);
    return length > 0 ? normal.map(component => component / length) : [0, 0, 0];
  });
  collected.triangleCount += triangles.length;
  const seenVertices = new Set();
  triangles.forEach((triangle, index) => {
    for (const vertex of triangle) {
      const welded = weldedCorners[index * 3 + triangle.indexOf(vertex)];
      if (!seenVertices.has(welded)) {
        seenVertices.add(welded);
        collected.points.push({ kind: 'vertex', meshIndex, elementIndex: vertex, point: world(vertex) });
      }
    }
  });
  const regions = buildFaceRegions(triangles, weldedCorners, normals);
  const regionSums = new Map();
  triangles.forEach((triangle, index) => {
    const first = corners[index * 3];
    const second = corners[index * 3 + 1];
    const third = corners[index * 3 + 2];
    const area = lengthOf(cross(subtract(second, first), subtract(third, first))) / 2;
    const entry = regionSums.get(regions[index]) ?? { sum: [0, 0, 0], area: 0, first: index };
    for (let axis = 0; axis < 3; axis += 1) {
      entry.sum[axis] += ((first[axis] + second[axis] + third[axis]) / 3) * area;
    }
    entry.area += area;
    regionSums.set(regions[index], entry);
  });
  for (const entry of regionSums.values()) {
    if (entry.area > 0) {
      collected.points.push({ kind: 'face-center', meshIndex, elementIndex: entry.first, point: entry.sum.map(component => component / entry.area) });
    }
  }
  for (const [first, second] of featureEdges(mesh, triangles, weldedCorners, normals)) {
    const start = world(first);
    const end = world(second);
    collected.edges.push({ kind: 'edge', meshIndex, elementIndex: collected.edges.length, start, end });
    collected.points.push({ kind: 'edge-center', meshIndex, elementIndex: collected.edges.length - 1, point: along(start, subtract(end, start), 0.5) });
  }
  triangles.forEach((triangle, index) => {
    collected.faces.push({ kind: 'face', meshIndex, elementIndex: index, a: corners[index * 3], b: corners[index * 3 + 1], c: corners[index * 3 + 2], normal: normals[index] });
  });
}

/**
 * Builds the search index for `meshes`, each `{ positions, indices?, edgeVertices?, matrix? }` with a 16-number column-major
 * world matrix. Throws a RangeError past 512 meshes or 500000 triangles. Build once per drag; query many times.
 */
export function buildSnapIndex(meshes, { cellSize = null, weld = 1e-5 } = {}) {
  if (!Array.isArray(meshes) || meshes.length > SNAP_LIMITS.meshes) {
    throw new RangeError(`meshes must be a list of at most ${SNAP_LIMITS.meshes} meshes, got ${Array.isArray(meshes) ? meshes.length : typeof meshes}.`);
  }
  requirePositive(weld, 'weld');
  const collected = { points: [], edges: [], faces: [], triangleCount: 0 };
  meshes.forEach((mesh, meshIndex) => {
    if (!mesh?.positions || mesh.positions.length % 3 !== 0) {
      throw new TypeError(`meshes[${meshIndex}].positions must hold x, y, z triples.`);
    }
    indexMesh(mesh, meshIndex, { weld }, collected);
    if (collected.triangleCount > SNAP_LIMITS.triangles) {
      throw new RangeError(`Snap index holds at most ${SNAP_LIMITS.triangles} triangles; pass fewer or simpler meshes.`);
    }
  });
  const everyPoint = [...collected.points.map(entry => entry.point), ...collected.edges.flatMap(edge => [edge.start, edge.end])];
  const extent = everyPoint.length ? boundsOf(everyPoint) : { low: [0, 0, 0], high: [1, 1, 1] };
  const diagonal = Math.max(1e-6, lengthOf(subtract(extent.high, extent.low)));
  const chosenCell = cellSize ?? Math.max(diagonal / Math.max(4, Math.cbrt(Math.max(1, collected.triangleCount))), 1e-6);
  requirePositive(chosenCell, 'cellSize');
  const grid = new SpatialGrid(chosenCell);
  for (const entry of collected.points) {
    grid.add(entry.point, entry.point, entry);
  }
  for (const edge of collected.edges) {
    const { low, high } = boundsOf([edge.start, edge.end]);
    grid.add(low, high, edge);
  }
  for (const face of collected.faces) {
    const { low, high } = boundsOf([face.a, face.b, face.c]);
    grid.add(low, high, face);
  }
  return { grid, cellSize: chosenCell, bounds: extent, triangleCount: collected.triangleCount, points: collected.points, lastExamined: 0, lastCellsVisited: 0 };
}

/** Every indexed world point of one point kind (`vertex`, `edge-center` or `face-center`), in index order. */
export function listSnapPoints(index, kind) {
  if (!['vertex', 'edge-center', 'face-center'].includes(kind)) {
    throw new RangeError(`kind must be vertex, edge-center or face-center, got ${JSON.stringify(kind)}.`);
  }
  return index.points.filter(entry => entry.kind === kind);
}

function closestOnSegment(point, start, end) {
  const segment = subtract(end, start);
  const lengthSquared = dot(segment, segment);
  const factor = lengthSquared > 0 ? Math.max(0, Math.min(1, dot(subtract(point, start), segment) / lengthSquared)) : 0;
  return along(start, segment, factor);
}

function closestOnTriangle(point, face) {
  const edgeAB = subtract(face.b, face.a);
  const edgeAC = subtract(face.c, face.a);
  const toPoint = subtract(point, face.a);
  const depth = dot(toPoint, face.normal);
  const projected = subtract(point, face.normal.map(component => component * depth));
  const local = subtract(projected, face.a);
  const d00 = dot(edgeAB, edgeAB);
  const d01 = dot(edgeAB, edgeAC);
  const d11 = dot(edgeAC, edgeAC);
  const denominator = d00 * d11 - d01 * d01;
  if (Math.abs(denominator) > 0) {
    const v = (d11 * dot(local, edgeAB) - d01 * dot(local, edgeAC)) / denominator;
    const w = (d00 * dot(local, edgeAC) - d01 * dot(local, edgeAB)) / denominator;
    if (v >= 0 && w >= 0 && v + w <= 1) {
      return projected;
    }
  }
  const candidates = [closestOnSegment(point, face.a, face.b), closestOnSegment(point, face.b, face.c), closestOnSegment(point, face.c, face.a)];
  return candidates.reduce((best, candidate) => (lengthOf(subtract(candidate, point)) < lengthOf(subtract(best, point)) ? candidate : best));
}

function closestBetweenRayAndSegment(ray, start, end) {
  const segment = subtract(end, start);
  const offset = subtract(start, ray.origin);
  const rayLengthSquared = dot(ray.direction, ray.direction);
  const alignment = dot(ray.direction, segment);
  const segmentLengthSquared = dot(segment, segment);
  const rayToStart = dot(ray.direction, offset);
  const segmentToStart = dot(segment, offset);
  const denominator = rayLengthSquared * segmentLengthSquared - alignment * alignment;
  let factor = denominator > 1e-12 ? (alignment * rayToStart - rayLengthSquared * segmentToStart) / denominator : 0;
  factor = Math.max(0, Math.min(1, factor));
  let rayParameter = (alignment * factor + rayToStart) / rayLengthSquared;
  if (rayParameter < 0) {
    rayParameter = 0;
    factor = segmentLengthSquared > 0 ? Math.max(0, Math.min(1, -segmentToStart / segmentLengthSquared)) : 0;
  }
  const onSegment = along(start, segment, factor);
  const onRay = along(ray.origin, ray.direction, rayParameter);
  return { point: onSegment, distance: lengthOf(subtract(onSegment, onRay)) };
}

function rayHitsTriangle(ray, face) {
  const edgeAB = subtract(face.b, face.a);
  const edgeAC = subtract(face.c, face.a);
  const pvec = cross(ray.direction, edgeAC);
  const determinant = dot(edgeAB, pvec);
  if (Math.abs(determinant) < 1e-12) {
    return null;
  }
  const toOrigin = subtract(ray.origin, face.a);
  const u = dot(toOrigin, pvec) / determinant;
  const qvec = cross(toOrigin, edgeAB);
  const v = dot(ray.direction, qvec) / determinant;
  const t = dot(edgeAC, qvec) / determinant;
  if (u < 0 || v < 0 || u + v > 1 || t < 0) {
    return null;
  }
  return along(ray.origin, ray.direction, t);
}

function betterCandidate(candidate, best, epsilon) {
  if (!best) {
    return true;
  }
  if (Math.abs(candidate.distance - best.distance) > epsilon) {
    return candidate.distance < best.distance;
  }
  const priority = TARGETS_BY_PRIORITY.indexOf(candidate.kind) - TARGETS_BY_PRIORITY.indexOf(best.kind);
  if (priority !== 0) {
    return priority < 0;
  }
  if (Math.abs((candidate.alongRay ?? 0) - (best.alongRay ?? 0)) > epsilon) {
    return candidate.alongRay < best.alongRay;
  }
  if (candidate.meshIndex !== best.meshIndex) {
    return candidate.meshIndex < best.meshIndex;
  }
  return candidate.elementIndex < best.elementIndex;
}

function gridCandidate(reference, step) {
  const point = reference.map(component => Math.round(component / step) * step + 0);
  return { kind: 'grid', meshIndex: -1, elementIndex: 0, point, distance: lengthOf(subtract(point, reference)) };
}

function evaluate(entry, measure, wanted) {
  if (!wanted.has(entry.kind)) {
    return null;
  }
  return measure(entry);
}

function nearest(index, region, measure, targets, radius, gridStep, gridReference, gridMeasure) {
  const wanted = new Set(targets);
  const epsilon = index.cellSize * TIE_EPSILON_FACTOR;
  const found = new Set();
  index.grid.collect(region.low, region.high, found);
  for (const entry of index.grid.large) {
    found.add(entry);
  }
  index.lastExamined = found.size;
  index.lastCellsVisited = index.grid.cellsVisited;
  let best = null;
  for (const entry of found) {
    const candidate = evaluate(entry, measure, wanted);
    if (candidate && candidate.distance <= radius && betterCandidate(candidate, best, epsilon)) {
      best = candidate;
    }
  }
  if (wanted.has('grid') && gridReference) {
    const candidate = gridMeasure(gridCandidate(gridReference, gridStep));
    if (candidate.distance <= radius && betterCandidate(candidate, best, epsilon)) {
      best = candidate;
    }
  }
  return best;
}

function publicResult(best) {
  return best ? { kind: best.kind, point: best.point, distance: best.distance, meshIndex: best.meshIndex, elementIndex: best.elementIndex } : null;
}

/**
 * The nearest snap point to a world `point` within `radius`, for the enabled `targets` (any of vertex, edge-center,
 * face-center, edge, face, grid), or null. Ties within a millionth of a cell go to the target listed first in
 * SNAP_TARGET_KINDS, then the lower mesh index, then the lower element index. `gridStep` is needed for `grid`.
 */
export function snapPoint(index, { point, radius, targets, gridStep = null }) {
  requireTargets(targets);
  requirePoint(point, 'point');
  requirePositive(radius, 'radius');
  if (targets.includes('grid')) {
    requirePositive(gridStep, 'gridStep');
  }
  const region = { low: point.map(value => value - radius), high: point.map(value => value + radius) };
  const measure = entry => {
    if (entry.point) {
      return { ...entry, distance: lengthOf(subtract(entry.point, point)) };
    }
    const closest = entry.kind === 'edge' ? closestOnSegment(point, entry.start, entry.end) : closestOnTriangle(point, entry);
    return { ...entry, point: closest, distance: lengthOf(subtract(closest, point)) };
  };
  return publicResult(nearest(index, region, measure, targets, radius, gridStep, point, candidate => candidate));
}

function rayRegion(index, ray, radius) {
  const reach = Math.max(lengthOf(subtract(index.bounds.high, index.bounds.low)) + lengthOf(subtract(ray.origin, index.bounds.low)), 1);
  const steps = Math.min(MAX_RAY_STEPS, Math.ceil(reach / index.cellSize));
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let step = 0; step <= steps; step += 1) {
    const sample = along(ray.origin, ray.direction, (reach * step) / steps);
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], sample[axis] - radius);
      high[axis] = Math.max(high[axis], sample[axis] + radius);
    }
  }
  return { low: low.map((value, axis) => Math.max(value, index.bounds.low[axis] - radius)), high: high.map((value, axis) => Math.min(value, index.bounds.high[axis] + radius)) };
}

/**
 * The nearest snap point to a pointer `ray` ({ origin, direction }, direction unit length) within `radius` world units of
 * the ray, or null. A face counts where the ray enters it; the grid snaps the point where the ray crosses y = `gridPlaneY`.
 */
export function snapRay(index, { ray, radius, targets, gridStep = null, gridPlaneY = 0 }) {
  requireTargets(targets);
  requirePoint(ray?.origin, 'ray.origin');
  requirePoint(ray?.direction, 'ray.direction');
  requirePositive(radius, 'radius');
  if (targets.includes('grid')) {
    requirePositive(gridStep, 'gridStep');
  }
  const measure = entry => {
    if (entry.point) {
      const toPoint = subtract(entry.point, ray.origin);
      const parameter = Math.max(0, dot(toPoint, ray.direction));
      return { ...entry, distance: lengthOf(subtract(entry.point, along(ray.origin, ray.direction, parameter))), alongRay: parameter };
    }
    if (entry.kind === 'edge') {
      const closest = closestBetweenRayAndSegment(ray, entry.start, entry.end);
      return { ...entry, point: closest.point, distance: closest.distance };
    }
    const hit = rayHitsTriangle(ray, entry);
    return hit ? { ...entry, point: hit, distance: 0, alongRay: lengthOf(subtract(hit, ray.origin)) } : null;
  };
  const planeStep = Math.abs(ray.direction[1]) > 1e-9 ? (gridPlaneY - ray.origin[1]) / ray.direction[1] : -1;
  const planeHit = planeStep >= 0 ? along(ray.origin, ray.direction, planeStep) : null;
  const gridMeasure = candidate => ({ ...candidate, distance: 0 });
  return publicResult(nearest(index, rayRegion(index, ray, radius), measure, targets, radius, gridStep, planeHit, gridMeasure));
}

function sumOf(points) {
  return points.reduce((total, point) => [total[0] + point[0], total[1] + point[1], total[2] + point[2]], [0, 0, 0]);
}

function requireParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > SNAP_LIMITS.meshes) {
    throw new RangeError(`parts must list 1 to ${SNAP_LIMITS.meshes} parts, each { id, origin: [x, y, z], bounds?: { min, max } }.`);
  }
  parts.forEach((part, position) => requirePoint(part?.origin, `parts[${position}].origin`));
}

/**
 * The world pivot for a selection. `parts` are in selection order, each with its world `origin` (a part's own pivot
 * point included) and optional world `bounds` { min, max }. `active` is the last part's origin unless `activeId` names
 * another; `individual` returns one pivot per part; `cursor` returns the given `cursor` point.
 */
export function pivotForSelection({ mode, parts, activeId = null, cursor = null }) {
  if (!PIVOT_MODES.includes(mode)) {
    throw new RangeError(`Unknown pivot mode ${JSON.stringify(mode)}. Use one of ${PIVOT_MODES.join(', ')}.`);
  }
  requireParts(parts);
  if (mode === 'individual') {
    return parts.map(part => [...part.origin]);
  }
  if (mode === 'cursor') {
    requirePoint(cursor, 'cursor');
    return [...cursor];
  }
  if (mode === 'active') {
    const active = activeId === null ? parts[parts.length - 1] : parts.find(part => part.id === activeId);
    if (!active) {
      throw new RangeError(`activeId ${JSON.stringify(activeId)} is not one of the parts: ${parts.map(part => part.id).join(', ')}.`);
    }
    return [...active.origin];
  }
  if (mode === 'median') {
    return sumOf(parts.map(part => part.origin)).map(total => total / parts.length);
  }
  const corners = parts.flatMap(part => (part.bounds ? [part.bounds.min, part.bounds.max] : [part.origin]));
  const { low, high } = boundsOf(corners);
  return low.map((value, axis) => (value + high[axis]) / 2);
}

function rotateByQuaternion(vector, quaternion) {
  const [x, y, z, w] = quaternion;
  const uv = cross([x, y, z], vector);
  const uuv = cross([x, y, z], uv);
  return [
    vector[0] + 2 * (w * uv[0] + uuv[0]),
    vector[1] + 2 * (w * uv[1] + uuv[1]),
    vector[2] + 2 * (w * uv[2] + uuv[2]),
  ];
}

function multiplyQuaternions(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/**
 * Rotates or scales several parts about the pivot of `mode`. Each part is `{ id, origin, position, rotation, scale, bounds? }`
 * in world terms (`rotation` an x, y, z, w quaternion, `scale` three numbers). Give `rotate` (a world quaternion) or `scale`
 * (three factors along the world axes). Returns `{ id, position, rotation, scale }` per part in the same order; a part's
 * rotation is premultiplied and its scale is multiplied per axis, which is exact for a uniform factor.
 */
export function transformAboutPivot({ mode, parts, activeId = null, cursor = null, rotate = null, scale = null }) {
  if ((rotate === null) === (scale === null)) {
    throw new TypeError('Pass exactly one of rotate (a quaternion [x, y, z, w]) or scale ([x, y, z] factors).');
  }
  const pivots = pivotForSelection({ mode, parts, activeId, cursor });
  return parts.map((part, position) => {
    requirePoint(part.position, `parts[${position}].position`);
    const pivot = mode === 'individual' ? pivots[position] : pivots;
    const offset = subtract(part.position, pivot);
    if (rotate) {
      return {
        id: part.id,
        position: [0, 1, 2].map(axis => pivot[axis] + rotateByQuaternion(offset, rotate)[axis]),
        rotation: multiplyQuaternions(rotate, part.rotation ?? [0, 0, 0, 1]),
        scale: [...(part.scale ?? [1, 1, 1])],
      };
    }
    return {
      id: part.id,
      position: [0, 1, 2].map(axis => pivot[axis] + offset[axis] * scale[axis]),
      rotation: [...(part.rotation ?? [0, 0, 0, 1])],
      scale: [0, 1, 2].map(axis => (part.scale ?? [1, 1, 1])[axis] * scale[axis]),
    };
  });
}
