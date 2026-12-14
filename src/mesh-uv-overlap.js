import { triangulateMesh } from './mesh-render.js';
import { faceNormals } from './mesh-normals.js';

// UV overlap check before a bake: where would two surface points land on the same texel? Pure function over a polygon
// mesh with the corner attribute `uv`; the mesh is not changed and nothing here touches the scene.
// Faces are triangulated like the renderer does (shorter quad diagonal, ear clipping above four corners). A uniform
// grid over uv space finds the triangle pairs whose boxes meet, a separating-axis test drops the pairs that only
// touch, and the rest are clipped against each other for the exact overlap area.

export const UV_OVERLAP_LIMITS = Object.freeze({
  maxTriangles: Object.freeze({ default: 2_000_000, min: 1, max: 5_000_000 }),
  maxPairs: Object.freeze({ default: 5_000_000, min: 1, max: 50_000_000 }),
  limit: Object.freeze({ default: 200, min: 0, max: 100_000 }),
  tolerance: Object.freeze({ default: 1e-5, min: 1e-9, max: 0.01 }),
});
const OPTION_NAMES = ['maxTriangles', 'maxPairs', 'limit', 'tolerance', 'udim'];
const UDIM_TILES_ACROSS = 10;
const MAX_GRID_CELLS_PER_AXIS = 1024;
const BIG_TRIANGLE_CELLS = 32;
const MAX_BIG_WORK = 200_000_000;
const MAX_CROSSING_CHECK_CORNERS = 256;
const MAX_CELL_PAIR_VISITS = 400_000_000;
const CLIP_BUFFER_SIZE = 32;

function requireWholeNumber(name, value, range) {
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    throw new RangeError(`findUvOverlaps: ${name} was ${String(value)}; pass a whole number from ${range.min} to ${range.max} (default ${range.default}).`);
  }
  return value;
}

function readOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`findUvOverlaps: options was ${String(options)}; pass an object like { limit: 200, tolerance: 1e-5 } or leave it out.`);
  }
  const unknown = Object.keys(options).filter(name => !OPTION_NAMES.includes(name));
  if (unknown.length) throw new TypeError(`findUvOverlaps: unknown option ${unknown.join(', ')}; pass ${OPTION_NAMES.join(', ')}.`);
  const { maxTriangles, maxPairs, limit, tolerance, udim } = options;
  const range = UV_OVERLAP_LIMITS;
  if (udim !== undefined && typeof udim !== 'boolean') throw new TypeError(`findUvOverlaps: udim was ${JSON.stringify(udim)}; pass true or false.`);
  if (tolerance !== undefined && (typeof tolerance !== 'number' || !(tolerance >= range.tolerance.min && tolerance <= range.tolerance.max))) {
    throw new RangeError(`findUvOverlaps: tolerance was ${String(tolerance)}; pass a number from ${range.tolerance.min} to ${range.tolerance.max}, a share of the uv bounding box (default ${range.tolerance.default}).`);
  }
  return {
    maxTriangles: maxTriangles === undefined ? range.maxTriangles.default : requireWholeNumber('maxTriangles', maxTriangles, range.maxTriangles),
    maxPairs: maxPairs === undefined ? range.maxPairs.default : requireWholeNumber('maxPairs', maxPairs, range.maxPairs),
    limit: limit === undefined ? range.limit.default : requireWholeNumber('limit', limit, range.limit),
    tolerance: tolerance ?? range.tolerance.default,
    udim: udim === true,
  };
}

function requireCornerUv(mesh) {
  const attribute = mesh?.attributes?.corner?.uv;
  if (!attribute || attribute.size !== 2 || !attribute.data) {
    throw new RangeError('findUvOverlaps: the mesh has no corner uv. Run uv_unwrap or uv_project first, or pass a mesh from createMeshData with a corner attribute uv of size 2.');
  }
  const uv = attribute.data;
  if (uv.length < mesh.cornerCount * 2) {
    throw new RangeError(`findUvOverlaps: the corner uv holds ${uv.length} numbers but the mesh has ${mesh.cornerCount} corners and needs ${mesh.cornerCount * 2}, two per corner; pass a uv attribute with one u and one v for every corner.`);
  }
  for (let index = 0; index < uv.length; index++) {
    if (!Number.isFinite(uv[index])) {
      throw new RangeError(`findUvOverlaps: uv value ${index} (corner ${Math.floor(index / 2)}) is ${uv[index]}; every uv must be a finite number.`);
    }
  }
  return uv;
}

function requireTriangleBudget(mesh, maxTriangles) {
  let count = 0;
  for (let face = 0; face < mesh.faceCount; face++) count += Math.max(0, mesh.faceOffsets[face + 1] - mesh.faceOffsets[face] - 2);
  if (count > maxTriangles) {
    throw new RangeError(`findUvOverlaps: the mesh has ${count} triangles after triangulation, more than maxTriangles ${maxTriangles}; pass a larger maxTriangles (up to ${UV_OVERLAP_LIMITS.maxTriangles.max}) or check a smaller part of the mesh.`);
  }
}

function uvExtent(uv) {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (let index = 0; index < uv.length; index += 2) {
    minU = Math.min(minU, uv[index]);
    maxU = Math.max(maxU, uv[index]);
    minV = Math.min(minV, uv[index + 1]);
    maxV = Math.max(maxV, uv[index + 1]);
  }
  const extent = Math.max(maxU - minU, maxV - minV);
  return { minU, minV, maxU, maxV, extent: extent > 0 ? extent : 1 };
}

/** Triangle uv in float64, wound counter-clockwise, with the original sign, the face and the box of each triangle. */
function buildTriangles(mesh, uv, absoluteTolerance) {
  const { triangleCorners, triangleFaces } = triangulateMesh(mesh, faceNormals(mesh).normals);
  const count = triangleFaces.length;
  const points = new Float64Array(count * 6);
  const boxes = new Float64Array(count * 4);
  const signedAreas = new Float64Array(count);
  const degenerate = new Uint8Array(count);
  for (let triangle = 0; triangle < count; triangle++) {
    const first = triangleCorners[triangle * 3] * 2;
    const second = triangleCorners[triangle * 3 + 1] * 2;
    const third = triangleCorners[triangle * 3 + 2] * 2;
    let [ax, ay, bx, by, cx, cy] = [uv[first], uv[first + 1], uv[second], uv[second + 1], uv[third], uv[third + 1]];
    const cross = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const longestEdge = Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - bx, cy - by), Math.hypot(ax - cx, ay - cy));
    signedAreas[triangle] = cross / 2;
    degenerate[triangle] = Math.abs(cross) <= absoluteTolerance * longestEdge ? 1 : 0;
    if (cross < 0) [bx, by, cx, cy] = [cx, cy, bx, by];
    points.set([ax, ay, bx, by, cx, cy], triangle * 6);
    boxes.set([Math.min(ax, bx, cx), Math.min(ay, by, cy), Math.max(ax, bx, cx), Math.max(ay, by, cy)], triangle * 4);
  }
  return { count, points, boxes, signedAreas, degenerate, triangleFaces };
}

function classifyTriangles(triangles, absoluteTolerance, udim) {
  const { count, boxes, signedAreas, degenerate, triangleFaces } = triangles;
  let positiveArea = 0;
  let negativeArea = 0;
  let usedArea = 0;
  for (let triangle = 0; triangle < count; triangle++) {
    if (degenerate[triangle]) continue;
    usedArea += Math.abs(signedAreas[triangle]);
    if (signedAreas[triangle] > 0) positiveArea += signedAreas[triangle];
    else negativeArea -= signedAreas[triangle];
  }
  const majorityPositive = positiveArea >= negativeArea;
  const degenerateFaces = new Set();
  const flippedFaces = new Set();
  const outOfBoundsFaces = new Set();
  const counts = { degenerate: 0, flipped: 0, outOfBounds: 0 };
  for (let triangle = 0; triangle < count; triangle++) {
    const face = triangleFaces[triangle];
    if (degenerate[triangle]) {
      counts.degenerate++;
      degenerateFaces.add(face);
    } else if ((signedAreas[triangle] > 0) !== majorityPositive) {
      counts.flipped++;
      flippedFaces.add(face);
    }
    if (isOutOfBounds(boxes, triangle, absoluteTolerance, udim)) {
      counts.outOfBounds++;
      outOfBoundsFaces.add(face);
    }
  }
  return { usedArea, counts, degenerateFaces, flippedFaces, outOfBoundsFaces };
}

function isOutOfBounds(boxes, triangle, tolerance, udim) {
  const [minU, minV, maxU, maxV] = boxes.subarray(triangle * 4, triangle * 4 + 4);
  if (!udim) return minU < -tolerance || minV < -tolerance || maxU > 1 + tolerance || maxV > 1 + tolerance;
  if (minU < -tolerance || minV < -tolerance || maxU > UDIM_TILES_ACROSS + tolerance) return true;
  const crossesU = Math.floor(minU + tolerance) !== Math.floor(maxU - tolerance);
  const crossesV = Math.floor(minV + tolerance) !== Math.floor(maxV - tolerance);
  return crossesU || crossesV;
}

/** True when every vertex of `other` is on or outside one edge of `triangle` by no more than the tolerance inside. */
function separatedByEdgeOf(points, triangle, other, tolerance) {
  const base = triangle * 6;
  const otherBase = other * 6;
  for (let edge = 0; edge < 3; edge++) {
    const startX = points[base + edge * 2];
    const startY = points[base + edge * 2 + 1];
    const endX = points[base + ((edge + 1) % 3) * 2];
    const endY = points[base + ((edge + 1) % 3) * 2 + 1];
    const edgeX = endX - startX;
    const edgeY = endY - startY;
    const limit = tolerance * Math.hypot(edgeX, edgeY);
    let inside = false;
    for (let vertex = 0; vertex < 3; vertex++) {
      const cross = edgeX * (points[otherBase + vertex * 2 + 1] - startY) - edgeY * (points[otherBase + vertex * 2] - startX);
      if (cross > limit) {
        inside = true;
        break;
      }
    }
    if (!inside) return true;
  }
  return false;
}

function clipOverlap(points, first, second, buffers) {
  let { current, next } = buffers;
  let size = 3;
  for (let vertex = 0; vertex < 6; vertex++) current[vertex] = points[first * 6 + vertex];
  for (let edge = 0; edge < 3 && size > 0; edge++) {
    const startX = points[second * 6 + edge * 2];
    const startY = points[second * 6 + edge * 2 + 1];
    const edgeX = points[second * 6 + ((edge + 1) % 3) * 2] - startX;
    const edgeY = points[second * 6 + ((edge + 1) % 3) * 2 + 1] - startY;
    let written = 0;
    for (let index = 0; index < size; index++) {
      const previous = (index + size - 1) % size;
      const pointX = current[index * 2];
      const pointY = current[index * 2 + 1];
      const previousX = current[previous * 2];
      const previousY = current[previous * 2 + 1];
      const side = edgeX * (pointY - startY) - edgeY * (pointX - startX);
      const previousSide = edgeX * (previousY - startY) - edgeY * (previousX - startX);
      if ((side >= 0) !== (previousSide >= 0)) {
        const along = previousSide / (previousSide - side);
        next[written * 2] = previousX + (pointX - previousX) * along;
        next[written * 2 + 1] = previousY + (pointY - previousY) * along;
        written++;
      }
      if (side >= 0) {
        next[written * 2] = pointX;
        next[written * 2 + 1] = pointY;
        written++;
      }
    }
    [current, next] = [next, current];
    size = written;
  }
  return polygonMeasure(current, size);
}

function polygonMeasure(polygon, size) {
  let twiceArea = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < size; index++) {
    const following = (index + 1) % size;
    twiceArea += polygon[index * 2] * polygon[following * 2 + 1] - polygon[following * 2] * polygon[index * 2 + 1];
    minX = Math.min(minX, polygon[index * 2]);
    maxX = Math.max(maxX, polygon[index * 2]);
    minY = Math.min(minY, polygon[index * 2 + 1]);
    maxY = Math.max(maxY, polygon[index * 2 + 1]);
  }
  return { area: size < 3 ? 0 : twiceArea / 2, diagonal: size < 3 ? 0 : Math.hypot(maxX - minX, maxY - minY) };
}

function coincide(points, first, second, tolerance) {
  const matches = (from, to) => {
    for (let vertex = 0; vertex < 3; vertex++) {
      let found = false;
      for (let other = 0; other < 3 && !found; other++) {
        found = Math.hypot(points[from * 6 + vertex * 2] - points[to * 6 + other * 2], points[from * 6 + vertex * 2 + 1] - points[to * 6 + other * 2 + 1]) <= tolerance;
      }
      if (!found) return false;
    }
    return true;
  };
  return matches(first, second) && matches(second, first);
}

function gridFor(triangles, bounds) {
  const { count, boxes, degenerate } = triangles;
  const cellsPerAxis = Math.min(MAX_GRID_CELLS_PER_AXIS, Math.max(1, Math.ceil(Math.sqrt(count))));
  const cellSize = bounds.extent / cellsPerAxis;
  const clampCell = value => Math.min(cellsPerAxis - 1, Math.max(0, Math.floor(value)));
  const cellRange = triangle => [
    clampCell((boxes[triangle * 4] - bounds.minU) / cellSize),
    clampCell((boxes[triangle * 4 + 1] - bounds.minV) / cellSize),
    clampCell((boxes[triangle * 4 + 2] - bounds.minU) / cellSize),
    clampCell((boxes[triangle * 4 + 3] - bounds.minV) / cellSize),
  ];
  const cellStart = new Uint32Array(cellsPerAxis * cellsPerAxis + 1);
  const big = [];
  for (let triangle = 0; triangle < count; triangle++) {
    if (degenerate[triangle]) continue;
    const [firstColumn, firstRow, lastColumn, lastRow] = cellRange(triangle);
    if ((lastColumn - firstColumn + 1) * (lastRow - firstRow + 1) > BIG_TRIANGLE_CELLS) {
      big.push(triangle);
      continue;
    }
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) cellStart[row * cellsPerAxis + column + 1]++;
    }
  }
  for (let cell = 0; cell < cellStart.length - 1; cell++) cellStart[cell + 1] += cellStart[cell];
  const cellFill = cellStart.slice(0, -1);
  const items = new Uint32Array(cellStart[cellStart.length - 1]);
  const isBig = new Uint8Array(count);
  for (const triangle of big) isBig[triangle] = 1;
  for (let triangle = 0; triangle < count; triangle++) {
    if (degenerate[triangle] || isBig[triangle]) continue;
    const [firstColumn, firstRow, lastColumn, lastRow] = cellRange(triangle);
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) items[cellFill[row * cellsPerAxis + column]++] = triangle;
    }
  }
  return { cellsPerAxis, cellSize, clampCell, cellStart, items, big, isBig };
}

function collectOverlaps(triangles, bounds, absoluteTolerance, maxPairs, faceCount) {
  const { count, points, boxes, degenerate, triangleFaces } = triangles;
  const grid = gridFor(triangles, bounds);
  const buffers = { current: new Float64Array(CLIP_BUFFER_SIZE), next: new Float64Array(CLIP_BUFFER_SIZE) };
  const facePairs = new Map();
  const stats = { candidates: 0, overlapArea: 0, stackedPairs: 0, trianglePairs: 0 };

  const test = (first, second) => {
    if (triangleFaces[first] === triangleFaces[second]) return;
    const reach = absoluteTolerance;
    if (boxes[first * 4] >= boxes[second * 4 + 2] - reach || boxes[second * 4] >= boxes[first * 4 + 2] - reach) return;
    if (boxes[first * 4 + 1] >= boxes[second * 4 + 3] - reach || boxes[second * 4 + 1] >= boxes[first * 4 + 3] - reach) return;
    stats.candidates++;
    if (stats.candidates > maxPairs) {
      throw new RangeError(`findUvOverlaps: more than ${maxPairs} triangle pairs have overlapping boxes in uv space, so the layout is stacked or has very large triangles; pass a larger maxPairs (up to ${UV_OVERLAP_LIMITS.maxPairs.max}) or pack the islands apart first.`);
    }
    if (separatedByEdgeOf(points, first, second, absoluteTolerance) || separatedByEdgeOf(points, second, first, absoluteTolerance)) return;
    const { area, diagonal } = clipOverlap(points, first, second, buffers);
    if (!(area > absoluteTolerance * diagonal)) return;
    const stacked = coincide(points, first, second, absoluteTolerance);
    const lowFace = Math.min(triangleFaces[first], triangleFaces[second]);
    const highFace = Math.max(triangleFaces[first], triangleFaces[second]);
    const key = lowFace * faceCount + highFace;
    const record = facePairs.get(key) ?? { faceA: lowFace, faceB: highFace, area: 0, stacked: false };
    record.area += area;
    record.stacked ||= stacked;
    facePairs.set(key, record);
    stats.overlapArea += area;
    stats.trianglePairs++;
    if (stacked) stats.stackedPairs++;
  };

  requireCellWork(grid.cellStart, maxPairs);
  scanGridCells(grid, boxes, bounds, test);
  scanBigTriangles(grid, count, degenerate, test);
  return { facePairs, stats };
}

function requireCellWork(cellStart, maxPairs) {
  // A pair of boxes that meet is visited once per cell they share (up to BIG_TRIANGLE_CELLS), so a larger maxPairs buys the same share of visits.
  const allowed = MAX_CELL_PAIR_VISITS + BIG_TRIANGLE_CELLS * maxPairs;
  let visits = 0;
  for (let cell = 0; cell < cellStart.length - 1; cell++) {
    const inCell = cellStart[cell + 1] - cellStart[cell];
    visits += (inCell * (inCell - 1)) / 2;
    if (visits > allowed) {
      throw new RangeError(`findUvOverlaps: more than ${allowed} triangle pairs share a grid cell, because many small uv triangles are packed into a small part of a much larger layout; spread the islands over the layout, check a smaller part of the mesh or pass a larger maxPairs (up to ${UV_OVERLAP_LIMITS.maxPairs.max}).`);
    }
  }
}

function scanGridCells(grid, boxes, bounds, test) {
  const { cellsPerAxis, cellSize, clampCell, cellStart, items } = grid;
  for (let cell = 0; cell < cellsPerAxis * cellsPerAxis; cell++) {
    for (let a = cellStart[cell]; a < cellStart[cell + 1]; a++) {
      for (let b = a + 1; b < cellStart[cell + 1]; b++) {
        const first = items[a];
        const second = items[b];
        const ownerColumn = clampCell((Math.max(boxes[first * 4], boxes[second * 4]) - bounds.minU) / cellSize);
        const ownerRow = clampCell((Math.max(boxes[first * 4 + 1], boxes[second * 4 + 1]) - bounds.minV) / cellSize);
        if (ownerRow * cellsPerAxis + ownerColumn === cell) test(first, second);
      }
    }
  }
}

function scanBigTriangles(grid, count, degenerate, test) {
  const { big, isBig } = grid;
  if (big.length * count > MAX_BIG_WORK) {
    throw new RangeError(`findUvOverlaps: ${big.length} uv triangles cover a large part of the layout, too many to check against ${count} triangles; pass a smaller mesh or split the very large uv triangles first.`);
  }
  for (const first of big) {
    for (let second = 0; second < count; second++) {
      if (second === first || degenerate[second] || (isBig[second] && second < first)) continue;
      test(first, second);
    }
  }
}

/** True when segment (a, b) and segment (c, d) cross at one point inside both, by more than the tolerance on every side. */
function segmentsCross(uv, firstStart, firstEnd, secondStart, secondEnd, tolerance) {
  const side = (from, to, point) => {
    const edgeU = uv[to * 2] - uv[from * 2];
    const edgeV = uv[to * 2 + 1] - uv[from * 2 + 1];
    const cross = edgeU * (uv[point * 2 + 1] - uv[from * 2 + 1]) - edgeV * (uv[point * 2] - uv[from * 2]);
    const limit = tolerance * Math.hypot(edgeU, edgeV);
    return cross > limit ? 1 : cross < -limit ? -1 : 0;
  };
  const splitsSecond = side(firstStart, firstEnd, secondStart) * side(firstStart, firstEnd, secondEnd) < 0;
  const splitsFirst = side(secondStart, secondEnd, firstStart) * side(secondStart, secondEnd, firstEnd) < 0;
  return splitsSecond && splitsFirst;
}

/** Faces whose own uv outline crosses itself; judged on the outline, so the triangulation of a concave face cannot cause one. */
function selfCrossingFaces(mesh, uv, tolerance) {
  const faces = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const size = mesh.faceOffsets[face + 1] - start;
    if (size < 4 || size > MAX_CROSSING_CHECK_CORNERS) continue;
    let crossing = false;
    for (let edge = 0; edge < size && !crossing; edge++) {
      for (let other = edge + 2; other < size && !crossing; other++) {
        if (edge === 0 && other === size - 1) continue;
        crossing = segmentsCross(uv, start + edge, start + (edge + 1) % size, start + other, start + (other + 1) % size, tolerance);
      }
    }
    if (crossing) faces.push(face);
  }
  return faces;
}

function sortedPairs(facePairs, limit) {
  const records = [...facePairs.values()];
  records.sort((left, right) => right.area - left.area || left.faceA - right.faceA || left.faceB - right.faceB);
  return records.slice(0, limit);
}

function limitedFaces(faceSet, limit) {
  return [...faceSet].sort((left, right) => left - right).slice(0, limit);
}

/**
 * Where a uv layout would make a bake write two surface points to one texel.
 * Options: limit (0 to 100000, 200: how many face pairs and face numbers to list), tolerance (a share of the uv bounding
 * box, 1e-5), udim (true: tiles up to u 10 are allowed, a triangle may not cross a tile line), maxTriangles, maxPairs
 * (each overlapping face pair is a record of about 100 bytes, so the largest maxPairs can hold several gigabytes).
 * A face whose own uv folds over itself is listed as a pair with faceA equal to faceB.
 * Returns { ok, triangleCount, faceCount, usedArea, overlapArea, overlapFraction, counts, pairs, degenerateFaces,
 * flippedFaces, outOfBoundsFaces, truncated, tolerance }. Areas are in uv units; overlapFraction is overlapArea over
 * usedArea (the summed area of the triangles that have one), and a point under three layers counts three pairs.
 */
export function findUvOverlaps(mesh, options = {}) {
  const settings = readOptions(options);
  const uv = requireCornerUv(mesh);
  requireTriangleBudget(mesh, settings.maxTriangles);
  const bounds = uvExtent(uv);
  const absoluteTolerance = settings.tolerance * bounds.extent;
  const triangles = buildTriangles(mesh, uv, absoluteTolerance);
  const classes = classifyTriangles(triangles, absoluteTolerance, settings.udim);
  const { facePairs, stats } = collectOverlaps(triangles, bounds, absoluteTolerance, settings.maxPairs, mesh.faceCount);
  for (const face of selfCrossingFaces(mesh, uv, absoluteTolerance)) {
    facePairs.set(face * mesh.faceCount + face, { faceA: face, faceB: face, area: 0, stacked: false });
  }
  const overlappingFaces = new Set();
  for (const record of facePairs.values()) {
    overlappingFaces.add(record.faceA);
    overlappingFaces.add(record.faceB);
  }
  const counts = {
    overlappingPairs: facePairs.size,
    overlappingFaces: overlappingFaces.size,
    stackedPairs: stats.stackedPairs,
    degenerate: classes.counts.degenerate,
    flipped: classes.counts.flipped,
    outOfBounds: classes.counts.outOfBounds,
  };
  return {
    ok: counts.overlappingPairs === 0 && counts.degenerate === 0 && counts.flipped === 0 && counts.outOfBounds === 0,
    triangleCount: triangles.count,
    faceCount: mesh.faceCount,
    usedArea: classes.usedArea,
    overlapArea: stats.overlapArea,
    overlapFraction: classes.usedArea > 0 ? stats.overlapArea / classes.usedArea : 0,
    counts,
    pairs: sortedPairs(facePairs, settings.limit),
    degenerateFaces: limitedFaces(classes.degenerateFaces, settings.limit),
    flippedFaces: limitedFaces(classes.flippedFaces, settings.limit),
    outOfBoundsFaces: limitedFaces(classes.outOfBoundsFaces, settings.limit),
    truncated: facePairs.size > settings.limit
      || classes.degenerateFaces.size > settings.limit
      || classes.flippedFaces.size > settings.limit
      || classes.outOfBoundsFaces.size > settings.limit,
    tolerance: absoluteTolerance,
  };
}
