import { createMeshData, DOMAINS } from './mesh-data.js';
import { cornerCycles, cornerFaces, edgeCornerTable, UnionFind } from './mesh-topology.js';

// UV edit operations on the corner attribute `uv`: islands, weld, stitch, rip, relax, stretch report and a
// bounded stretch minimizer. Every function returns new data and leaves its input mesh untouched.
// Corners that share a vertex belong to one uv point while their uv agree within SAME_UV and their rip group matches.
// The corner attribute `uv_rip` (uint32, 0 = none) holds the rip group written by `ripUvs`; a corner never joins a
// corner of another rip group until `weldUvs` is asked to rejoin them.

export const UV_RIP_ATTRIBUTE = 'uv_rip';
export const MIN_UV_ITERATIONS = 1;
export const MAX_UV_ITERATIONS = 200;
// vertices times iterations; about 2 s of work for the minimizer on a laptop (a 100 x 100 grid took 6.7 s at 200).
export const MAX_MINIMIZE_WORK = 600000;
const SAME_UV = 1e-6;
const SNAP_UV = 1e-5;
const MAX_LINE_SEARCH_HALVINGS = 20;

function requireUv(functionName, mesh) {
  const uv = mesh?.attributes?.corner?.uv?.data;
  if (!uv) throw new RangeError(`${functionName}: the mesh has no corner uv. Run uv_unwrap or uv_project first.`);
  return uv;
}

function requireIterations(functionName, iterations) {
  if (!Number.isInteger(iterations) || iterations < MIN_UV_ITERATIONS || iterations > MAX_UV_ITERATIONS) {
    throw new RangeError(`${functionName}: iterations was ${iterations}; pass a whole number from ${MIN_UV_ITERATIONS} to ${MAX_UV_ITERATIONS}.`);
  }
}

function requireIndexList(functionName, field, list, limit) {
  if (!Array.isArray(list) && !ArrayBuffer.isView(list)) {
    throw new TypeError(`${functionName}: ${field} was ${JSON.stringify(list)}; pass an array of whole numbers from 0 to ${limit - 1}.`);
  }
  for (const value of list) {
    if (!Number.isInteger(value) || value < 0 || value >= limit) {
      throw new RangeError(`${functionName}: ${field} contains ${value}; pass whole numbers from 0 to ${limit - 1}.`);
    }
  }
  return list;
}

function requireOptions(functionName, options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${functionName}: pass an options object, for example { iterations: 10 }.`);
  }
  return options;
}

function ripGroups(mesh) {
  return mesh.attributes.corner[UV_RIP_ATTRIBUTE]?.data ?? new Uint32Array(mesh.cornerCount);
}

function meshWithCornerData(mesh, uv, rip) {
  const attributes = {};
  for (const domain of DOMAINS) attributes[domain] = { ...mesh.attributes[domain] };
  attributes.corner.uv = { data: uv, size: 2 };
  if (rip) attributes.corner[UV_RIP_ATTRIBUTE] = { data: rip, size: 1 };
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function sameUv(uv, left, right) {
  return Math.abs(uv[left * 2] - uv[right * 2]) <= SAME_UV && Math.abs(uv[left * 2 + 1] - uv[right * 2 + 1]) <= SAME_UV;
}

/** Walks every edge once and calls visit(first, second) for the two corners of an edge shared by two faces. */
function forEachSharedEdge(mesh, visit) {
  const table = edgeCornerTable(mesh);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    visit(edge, table.edgeCorners[table.edgeOffsets[edge]], table.edgeCorners[table.edgeOffsets[edge] + 1]);
  }
}

/** True when two faces keep both ends of their shared edge at the same uv in the same rip group. */
function edgeJoined(mesh, uv, rip, nextCorner, first, second) {
  const firstEnd = nextCorner[first];
  const secondEnd = nextCorner[second];
  return sameUv(uv, first, secondEnd) && sameUv(uv, firstEnd, second)
    && rip[first] === rip[secondEnd] && rip[firstEnd] === rip[second];
}

function computeIslands(mesh, uv, rip) {
  const { nextCorner } = cornerCycles(mesh);
  const faceOfCorner = cornerFaces(mesh);
  const faces = new UnionFind(mesh.faceCount);
  forEachSharedEdge(mesh, (edge, first, second) => {
    if (edgeJoined(mesh, uv, rip, nextCorner, first, second)) faces.union(faceOfCorner[first], faceOfCorner[second]);
  });
  const byRoot = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const root = faces.find(face);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(face);
  }
  return [...byRoot.values()];
}

/**
 * UV islands: faces joined across edges whose two ends keep the same uv (within 1e-6) and the same rip group.
 * Returns { islands: number[][] (face indices, ordered by lowest face), islandOfFace: Uint32Array }.
 */
export function uvIslands(mesh) {
  const uv = requireUv('uvIslands', mesh);
  const islands = computeIslands(mesh, uv, ripGroups(mesh));
  const islandOfFace = new Uint32Array(mesh.faceCount);
  islands.forEach((faces, index) => faces.forEach(face => { islandOfFace[face] = index; }));
  return { islands, islandOfFace };
}

/**
 * Corners of one vertex whose uv lie within `distance` (and share a rip group unless `includeRipped`) take their mean.
 * `selection` is an array of corner indices (default every corner). A cluster grows from its lowest corner and takes
 * the corners within `distance` of that seed. Returns { mesh, welded } where welded counts corners that moved or rejoined.
 */
export function weldUvs(mesh, options = {}) {
  const { selection, distance = 0, includeRipped = false } = requireOptions('weldUvs', options);
  const uv = requireUv('weldUvs', mesh);
  if (!Number.isFinite(distance) || distance < 0 || distance > 1) {
    throw new RangeError(`weldUvs: distance was ${distance}; pass a number from 0 to 1 in uv units.`);
  }
  if (typeof includeRipped !== 'boolean') throw new TypeError(`weldUvs: includeRipped was ${includeRipped}; pass true or false.`);
  const corners = selection === undefined ? null : requireIndexList('weldUvs', 'selection', selection, mesh.cornerCount);
  const rip = ripGroups(mesh);
  const nextUv = new Float32Array(uv);
  const nextRip = new Uint32Array(rip);
  const byVertex = new Map();
  const chosen = corners ? [...new Set(corners)].sort((a, b) => a - b) : Array.from({ length: mesh.cornerCount }, (_, corner) => corner);
  for (const corner of chosen) {
    const vertex = mesh.cornerVertices[corner];
    if (!byVertex.has(vertex)) byVertex.set(vertex, []);
    byVertex.get(vertex).push(corner);
  }
  let welded = 0;
  for (const list of byVertex.values()) {
    const taken = new Set();
    for (const seed of list) {
      if (taken.has(seed)) continue;
      const cluster = list.filter(corner => !taken.has(corner)
        && (includeRipped || rip[corner] === rip[seed])
        && Math.hypot(uv[corner * 2] - uv[seed * 2], uv[corner * 2 + 1] - uv[seed * 2 + 1]) <= distance);
      cluster.forEach(corner => taken.add(corner));
      if (cluster.length < 2) continue;
      const meanU = cluster.reduce((sum, corner) => sum + uv[corner * 2], 0) / cluster.length;
      const meanV = cluster.reduce((sum, corner) => sum + uv[corner * 2 + 1], 0) / cluster.length;
      const lowestRip = Math.min(...cluster.map(corner => rip[corner]));
      for (const corner of cluster) {
        const moved = nextUv[corner * 2] !== Math.fround(meanU) || nextUv[corner * 2 + 1] !== Math.fround(meanV);
        const rejoined = nextRip[corner] !== lowestRip && includeRipped;
        if (moved || rejoined) welded++;
        nextUv[corner * 2] = meanU;
        nextUv[corner * 2 + 1] = meanV;
        if (includeRipped) nextRip[corner] = lowestRip;
      }
    }
  }
  return { mesh: meshWithCornerData(mesh, nextUv, includeRipped || mesh.attributes.corner[UV_RIP_ATTRIBUTE] ? nextRip : null), welded };
}

/**
 * Splits the given faces (or corners) from their neighbours in uv. Positions and uv values do not change; the split is
 * written to the corner attribute `uv_rip`, so islands, relax and a weld by distance leave the pieces apart until
 * `weldUvs` is called with `includeRipped: true`. Pass `{ faces }` or `{ corners }`. Returns { mesh, ripped, group }.
 */
export function ripUvs(mesh, options = {}) {
  const { faces, corners } = requireOptions('ripUvs', options);
  const uv = requireUv('ripUvs', mesh);
  if ((faces === undefined) === (corners === undefined)) {
    throw new TypeError('ripUvs: pass exactly one of { faces: [face indices] } or { corners: [corner indices] }.');
  }
  const chosen = new Set();
  if (faces !== undefined) {
    for (const face of requireIndexList('ripUvs', 'faces', faces, mesh.faceCount)) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) chosen.add(corner);
    }
  } else {
    for (const corner of requireIndexList('ripUvs', 'corners', corners, mesh.cornerCount)) chosen.add(corner);
  }
  const rip = new Uint32Array(ripGroups(mesh));
  let group = 0;
  for (const value of rip) group = Math.max(group, value);
  group++;
  for (const corner of chosen) rip[corner] = group;
  return { mesh: meshWithCornerData(mesh, new Float32Array(uv), rip), ripped: chosen.size, group };
}

/** Maps the moving island onto the fixed one with a rotation, uniform scale and shift that carries the two ends of the edge together. */
function similarityBetween(moveStart, moveEnd, targetStart, targetEnd) {
  const moveX = moveEnd[0] - moveStart[0];
  const moveY = moveEnd[1] - moveStart[1];
  const moveLengthSquared = moveX * moveX + moveY * moveY;
  if (moveLengthSquared < 1e-24) return null;
  const targetX = targetEnd[0] - targetStart[0];
  const targetY = targetEnd[1] - targetStart[1];
  const real = (targetX * moveX + targetY * moveY) / moveLengthSquared;
  const imaginary = (targetY * moveX - targetX * moveY) / moveLengthSquared;
  return point => {
    const offsetX = point[0] - moveStart[0];
    const offsetY = point[1] - moveStart[1];
    return [targetStart[0] + real * offsetX - imaginary * offsetY, targetStart[1] + imaginary * offsetX + real * offsetY];
  };
}

/**
 * For each mesh edge in `edges` that is a uv seam, moves the island with fewer faces (rotate, scale, shift) so the edge's
 * two uv copies coincide, and joins the corners. Edges whose copies already coincide, that lie inside one island, or that
 * border one face only are skipped. Returns { mesh, stitched, skipped: [{ edge, reason }] }.
 */
export function stitchUvs(mesh, options = {}) {
  const { edges } = requireOptions('stitchUvs', options);
  const uv = requireUv('stitchUvs', mesh);
  requireIndexList('stitchUvs', 'edges', edges, mesh.edgeCount);
  const table = edgeCornerTable(mesh);
  const { nextCorner } = cornerCycles(mesh);
  const faceOfCorner = cornerFaces(mesh);
  const nextUv = new Float32Array(uv);
  const nextRip = new Uint32Array(ripGroups(mesh));
  let stitched = 0;
  const skipped = [];
  // Islands are computed once and merged as edges are stitched, so many edges do not each rescan every face.
  const islandFaces = computeIslands(mesh, nextUv, nextRip);
  const islandOfFace = new Uint32Array(mesh.faceCount);
  islandFaces.forEach((faces, index) => faces.forEach(face => { islandOfFace[face] = index; }));
  for (const edge of [...new Set(edges)].sort((a, b) => a - b)) {
    const count = table.edgeOffsets[edge + 1] - table.edgeOffsets[edge];
    if (count !== 2) {
      skipped.push({ edge, reason: `edge ${edge} borders ${count} face(s); a seam needs exactly 2` });
      continue;
    }
    const firstCorner = table.edgeCorners[table.edgeOffsets[edge]];
    const secondCorner = table.edgeCorners[table.edgeOffsets[edge] + 1];
    const startVertex = mesh.cornerVertices[firstCorner];
    if (mesh.cornerVertices[secondCorner] === startVertex) {
      skipped.push({ edge, reason: `edge ${edge} joins two faces wound the same way; flip one face first` });
      continue;
    }
    if (edgeJoined(mesh, nextUv, nextRip, nextCorner, firstCorner, secondCorner)) {
      skipped.push({ edge, reason: `edge ${edge} is not a uv seam` });
      continue;
    }
    const firstIsland = islandFaces[islandOfFace[faceOfCorner[firstCorner]]];
    const secondIsland = islandFaces[islandOfFace[faceOfCorner[secondCorner]]];
    if (firstIsland === secondIsland) {
      skipped.push({ edge, reason: `edge ${edge} lies inside one island; rip it first or pick an edge between two islands` });
      continue;
    }
    const moveFirst = firstIsland.length < secondIsland.length;
    const moving = moveFirst ? firstCorner : secondCorner;
    const fixed = moveFirst ? secondCorner : firstCorner;
    const pair = corner => [nextUv[corner * 2], nextUv[corner * 2 + 1]];
    const movingStart = pair(moving);
    const movingEnd = pair(nextCorner[moving]);
    const targetStart = pair(nextCorner[fixed]);
    const targetEnd = pair(fixed);
    const transform = similarityBetween(movingStart, movingEnd, targetStart, targetEnd);
    if (!transform) {
      skipped.push({ edge, reason: `edge ${edge} has zero length in uv on the moving island; unwrap again before stitching` });
      continue;
    }
    const facesToMove = moveFirst ? firstIsland : secondIsland;
    const keptIsland = moveFirst ? secondIsland : firstIsland;
    const keptIndex = islandOfFace[faceOfCorner[moveFirst ? secondCorner : firstCorner]];
    for (const face of facesToMove) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const [u, v] = transform(pair(corner));
        nextUv[corner * 2] = u;
        nextUv[corner * 2 + 1] = v;
      }
    }
    const joins = [[moving, nextCorner[fixed], targetStart], [nextCorner[moving], fixed, targetEnd]];
    for (const [movedCorner, fixedCorner, target] of joins) {
      const vertex = mesh.cornerVertices[movedCorner];
      for (const face of facesToMove) {
        for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
          if (mesh.cornerVertices[corner] !== vertex) continue;
          if (Math.hypot(nextUv[corner * 2] - target[0], nextUv[corner * 2 + 1] - target[1]) > SNAP_UV) continue;
          nextUv[corner * 2] = nextUv[fixedCorner * 2];
          nextUv[corner * 2 + 1] = nextUv[fixedCorner * 2 + 1];
        }
      }
      nextRip[movedCorner] = nextRip[fixedCorner];
    }
    for (const face of facesToMove) {
      islandOfFace[face] = keptIndex;
      keptIsland.push(face);
    }
    facesToMove.length = 0;
    stitched++;
  }
  const keepRip = stitched > 0 || mesh.attributes.corner[UV_RIP_ATTRIBUTE];
  return { mesh: meshWithCornerData(mesh, nextUv, keepRip ? nextRip : null), stitched, skipped };
}

/** Groups corners into uv points (same vertex, joined across edges at the same uv) and flags the points on an island border. */
function buildUvPoints(mesh, uv, rip) {
  const { nextCorner } = cornerCycles(mesh);
  const corners = new UnionFind(mesh.cornerCount);
  const interiorEdge = new Uint8Array(mesh.edgeCount);
  forEachSharedEdge(mesh, (edge, first, second) => {
    if (!edgeJoined(mesh, uv, rip, nextCorner, first, second)) return;
    interiorEdge[edge] = 1;
    corners.union(first, nextCorner[second]);
    corners.union(nextCorner[first], second);
  });
  const pointOfRoot = new Map();
  const pointOfCorner = new Int32Array(mesh.cornerCount);
  const cornersOfPoint = [];
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const root = corners.find(corner);
    if (!pointOfRoot.has(root)) {
      pointOfRoot.set(root, cornersOfPoint.length);
      cornersOfPoint.push([]);
    }
    const point = pointOfRoot.get(root);
    pointOfCorner[corner] = point;
    cornersOfPoint[point].push(corner);
  }
  const onBorder = new Uint8Array(cornersOfPoint.length);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (interiorEdge[mesh.cornerEdges[corner]]) continue;
    onBorder[pointOfCorner[corner]] = 1;
    onBorder[pointOfCorner[nextCorner[corner]]] = 1;
  }
  const position = new Float64Array(cornersOfPoint.length * 2);
  cornersOfPoint.forEach((members, point) => {
    position[point * 2] = uv[members[0] * 2];
    position[point * 2 + 1] = uv[members[0] * 2 + 1];
  });
  return { pointOfCorner, cornersOfPoint, onBorder, position, nextCorner };
}

function pinnedPoints(functionName, mesh, pinned, pointOfCorner) {
  const held = new Set();
  if (pinned === undefined) return held;
  if (pinned === null || typeof pinned !== 'object' || Array.isArray(pinned)) {
    throw new TypeError(`${functionName}: pinned was ${JSON.stringify(pinned)}; pass { corners: [...], vertices: [...] } with either or both.`);
  }
  for (const corner of requireIndexList(functionName, 'pinned.corners', pinned.corners ?? [], mesh.cornerCount)) held.add(pointOfCorner[corner]);
  const vertices = new Set(requireIndexList(functionName, 'pinned.vertices', pinned.vertices ?? [], mesh.vertexCount));
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (vertices.has(mesh.cornerVertices[corner])) held.add(pointOfCorner[corner]);
  }
  return held;
}

function writePointPositions(mesh, uv, points, position, movedPoints) {
  const written = new Float32Array(uv);
  for (const point of movedPoints) {
    for (const corner of points.cornersOfPoint[point]) {
      written[corner * 2] = position[point * 2];
      written[corner * 2 + 1] = position[point * 2 + 1];
    }
  }
  return written;
}

/**
 * Laplacian relax: every uv point strictly inside an island moves to the mean of the points it shares a face edge with,
 * `iterations` times (1 to 200). Island border points and `pinned` ({ corners, vertices }) stay where they are.
 * Returns { mesh, moved } where moved counts the uv points that changed.
 */
export function relaxUvs(mesh, options = {}) {
  const { iterations = 10, pinned } = requireOptions('relaxUvs', options);
  const uv = requireUv('relaxUvs', mesh);
  requireIterations('relaxUvs', iterations);
  const points = buildUvPoints(mesh, uv, ripGroups(mesh));
  const held = pinnedPoints('relaxUvs', mesh, pinned, points.pointOfCorner);
  const neighbours = points.cornersOfPoint.map(() => new Set());
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const from = points.pointOfCorner[corner];
    const to = points.pointOfCorner[points.nextCorner[corner]];
    if (from === to) continue;
    neighbours[from].add(to);
    neighbours[to].add(from);
  }
  const free = [];
  for (let point = 0; point < neighbours.length; point++) {
    if (!points.onBorder[point] && !held.has(point) && neighbours[point].size) free.push(point);
  }
  const lists = neighbours.map(set => [...set].sort((a, b) => a - b));
  let current = points.position;
  for (let step = 0; step < iterations; step++) {
    const next = new Float64Array(current);
    for (const point of free) {
      let sumU = 0;
      let sumV = 0;
      for (const other of lists[point]) {
        sumU += current[other * 2];
        sumV += current[other * 2 + 1];
      }
      next[point * 2] = sumU / lists[point].length;
      next[point * 2 + 1] = sumV / lists[point].length;
    }
    current = next;
  }
  const movedPoints = free.filter(point => Math.fround(current[point * 2]) !== Math.fround(points.position[point * 2])
    || Math.fround(current[point * 2 + 1]) !== Math.fround(points.position[point * 2 + 1]));
  const written = writePointPositions(mesh, uv, points, current, movedPoints);
  return { mesh: meshWithCornerData(mesh, written, mesh.attributes.corner[UV_RIP_ATTRIBUTE] ? new Uint32Array(ripGroups(mesh)) : null), moved: movedPoints.length };
}

/** Fan triangles of every face with the 3D reference frame needed to measure the uv Jacobian. */
function buildTriangles(mesh, pointOfCorner) {
  const triangles = [];
  const position = corner => {
    const vertex = mesh.cornerVertices[corner] * 3;
    return [mesh.positions[vertex], mesh.positions[vertex + 1], mesh.positions[vertex + 2]];
  };
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    for (let corner = start + 1; corner < mesh.faceOffsets[face + 1] - 1; corner++) {
      const origin = position(start);
      const first = position(corner).map((value, axis) => value - origin[axis]);
      const second = position(corner + 1).map((value, axis) => value - origin[axis]);
      const firstLength = Math.hypot(...first);
      const cross = [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
      const crossLength = Math.hypot(...cross);
      const area = crossLength / 2;
      if (firstLength < 1e-12 || area < 1e-20) continue;
      const secondX = (first[0] * second[0] + first[1] * second[1] + first[2] * second[2]) / firstLength;
      const secondY = crossLength / firstLength;
      triangles.push({
        face, area,
        points: [pointOfCorner[start], pointOfCorner[corner], pointOfCorner[corner + 1]],
        inverse: [1 / firstLength, -secondX / (firstLength * secondY), 1 / secondY],
      });
    }
  }
  return triangles;
}

/** Jacobian entries [ux, uy, vx, vy] of the map from the 3D triangle to uv, with uv scaled by `scale`. */
function jacobian(triangle, position, scale) {
  const [origin, first, second] = triangle.points;
  const firstU = (position[first * 2] - position[origin * 2]) * scale;
  const firstV = (position[first * 2 + 1] - position[origin * 2 + 1]) * scale;
  const secondU = (position[second * 2] - position[origin * 2]) * scale;
  const secondV = (position[second * 2 + 1] - position[origin * 2 + 1]) * scale;
  const [m00, m01, m11] = triangle.inverse;
  return [firstU * m00, firstU * m01 + secondU * m11, firstV * m00, firstV * m01 + secondV * m11];
}

function singularValues([ux, uy, vx, vy]) {
  const frobenius = ux * ux + uy * uy + vx * vx + vy * vy;
  const determinant = Math.abs(ux * vy - uy * vx);
  const spread = Math.sqrt(Math.max(frobenius * frobenius - 4 * determinant * determinant, 0));
  return [Math.sqrt((frobenius + spread) / 2), Math.sqrt(Math.max((frobenius - spread) / 2, 0))];
}

/** Uniform scale that gives the uv layout the same total area as the surface. */
function matchingScale(triangles, position) {
  let surface = 0;
  let layout = 0;
  for (const triangle of triangles) {
    surface += triangle.area;
    const [ux, uy, vx, vy] = jacobian(triangle, position, 1);
    layout += Math.abs(ux * vy - uy * vx) * triangle.area;
  }
  return layout > 0 && surface > 0 ? Math.sqrt(surface / layout) : 1;
}

/** Symmetric Dirichlet energy of one triangle: sigma1^2 + sigma2^2 + 1/sigma1^2 + 1/sigma2^2, at least 4. */
function triangleEnergy(entries, orientation) {
  const [ux, uy, vx, vy] = entries;
  const determinant = ux * vy - uy * vx;
  if (determinant * orientation <= 0) return Infinity;
  const frobenius = ux * ux + uy * uy + vx * vx + vy * vy;
  return frobenius + frobenius / (determinant * determinant);
}

function totalEnergy(triangles, orientations, position, scale) {
  let weighted = 0;
  let surface = 0;
  triangles.forEach((triangle, index) => {
    weighted += triangle.area * triangleEnergy(jacobian(triangle, position, scale), orientations[index]);
    surface += triangle.area;
  });
  return surface > 0 ? weighted / (surface * 4) : 1;
}

function triangleOrientation(triangle, position) {
  const [ux, uy, vx, vy] = jacobian(triangle, position, 1);
  return ux * vy - uy * vx < 0 ? -1 : 1;
}

/**
 * Per-face stretch of the uv layout against the 3D surface. Both numbers are 1 for an undistorted layout:
 * `areaStretch` is the face's uv-to-surface area ratio divided by the same ratio over the whole mesh, and
 * `angleStretch` is the area-weighted mean of sigma1 / sigma2, the ratio of the largest to the smallest
 * stretch of the face's triangles (1 means angles are kept). `flipped` is 1 for a face with a reversed triangle.
 * `energy` is the area-weighted mean symmetric Dirichlet energy over 4 at the matching scale (1 is ideal).
 * A face with a zero-area uv triangle has `angleStretch` Infinity and makes `energy` Infinity.
 */
export function uvStretch(mesh) {
  const uv = requireUv('uvStretch', mesh);
  const points = buildUvPoints(mesh, uv, ripGroups(mesh));
  const triangles = buildTriangles(mesh, points.pointOfCorner);
  const scale = matchingScale(triangles, points.position);
  const faceSurface = new Float64Array(mesh.faceCount);
  const faceLayout = new Float64Array(mesh.faceCount);
  const faceAngle = new Float64Array(mesh.faceCount);
  const flipped = new Uint8Array(mesh.faceCount);
  const orientations = [];
  for (const triangle of triangles) {
    const entries = jacobian(triangle, points.position, 1);
    const [ux, uy, vx, vy] = entries;
    const [largest, smallest] = singularValues(entries);
    faceSurface[triangle.face] += triangle.area;
    faceLayout[triangle.face] += Math.abs(ux * vy - uy * vx) * triangle.area;
    const collapsed = ux * vy - uy * vx === 0 || !(smallest > 0);
    faceAngle[triangle.face] += (collapsed ? Infinity : largest / smallest) * triangle.area;
    if (ux * vy - uy * vx < 0) flipped[triangle.face] = 1;
    orientations.push(1);
  }
  const areaStretch = new Float32Array(mesh.faceCount).fill(1);
  const angleStretch = new Float32Array(mesh.faceCount).fill(1);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (faceSurface[face] === 0) continue;
    areaStretch[face] = (faceLayout[face] / faceSurface[face]) * scale * scale;
    angleStretch[face] = faceAngle[face] / faceSurface[face];
  }
  const energy = totalEnergy(triangles, orientations, points.position, scale);
  return { areaStretch, angleStretch, flipped, energy };
}

function incidentTriangles(pointCount, triangles) {
  const lists = Array.from({ length: pointCount }, () => []);
  triangles.forEach((triangle, index) => triangle.points.forEach(point => lists[point].push(index)));
  return lists;
}

/** Gradient of the area-weighted triangle energy with respect to the uv of the triangle's three points. */
function addEnergyGradient(triangle, orientation, position, scale, gradient) {
  const entries = jacobian(triangle, position, scale);
  const [ux, uy, vx, vy] = entries;
  const determinant = ux * vy - uy * vx;
  const frobenius = ux * ux + uy * uy + vx * vx + vy * vy;
  const inverseSquare = 1 / (determinant * determinant);
  const cofactorWeight = (2 * frobenius * inverseSquare) / determinant;
  const dUx = 2 * ux * (1 + inverseSquare) - cofactorWeight * vy;
  const dUy = 2 * uy * (1 + inverseSquare) + cofactorWeight * vx;
  const dVx = 2 * vx * (1 + inverseSquare) + cofactorWeight * uy;
  const dVy = 2 * vy * (1 + inverseSquare) - cofactorWeight * ux;
  const [m00, m01, m11] = triangle.inverse;
  const weight = triangle.area * scale;
  const firstU = (dUx * m00 + dUy * m01) * weight;
  const secondU = dUy * m11 * weight;
  const firstV = (dVx * m00 + dVy * m01) * weight;
  const secondV = dVy * m11 * weight;
  const [origin, first, second] = triangle.points;
  gradient.set(origin, [(gradient.get(origin)?.[0] ?? 0) - firstU - secondU, (gradient.get(origin)?.[1] ?? 0) - firstV - secondV]);
  gradient.set(first, [(gradient.get(first)?.[0] ?? 0) + firstU, (gradient.get(first)?.[1] ?? 0) + firstV]);
  gradient.set(second, [(gradient.get(second)?.[0] ?? 0) + secondU, (gradient.get(second)?.[1] ?? 0) + secondV]);
}

function localEnergy(indices, triangles, orientations, position, scale) {
  let total = 0;
  for (const index of indices) total += triangles[index].area * triangleEnergy(jacobian(triangles[index], position, scale), orientations[index]);
  return total;
}

function pointGradient(point, indices, triangles, orientations, position, scale) {
  const gradient = new Map();
  for (const index of indices) addEnergyGradient(triangles[index], orientations[index], position, scale, gradient);
  return gradient.get(point) ?? [0, 0];
}

function shortestIncidentEdge(point, indices, triangles, position) {
  let shortest = Infinity;
  for (const index of indices) {
    for (const other of triangles[index].points) {
      if (other === point) continue;
      const length = Math.hypot(position[other * 2] - position[point * 2], position[other * 2 + 1] - position[point * 2 + 1]);
      if (length > 0) shortest = Math.min(shortest, length);
    }
  }
  return Number.isFinite(shortest) ? shortest : 0;
}

/** One backtracking step for one point; returns true when the point moved to a lower, flip-free energy. */
function descendPoint(point, indices, triangles, orientations, position, scale) {
  const [gradientU, gradientV] = pointGradient(point, indices, triangles, orientations, position, scale);
  const gradientLength = Math.hypot(gradientU, gradientV);
  const edge = shortestIncidentEdge(point, indices, triangles, position);
  if (gradientLength < 1e-18 || edge === 0) return false;
  const before = localEnergy(indices, triangles, orientations, position, scale);
  const originU = position[point * 2];
  const originV = position[point * 2 + 1];
  let length = edge * 0.25;
  for (let attempt = 0; attempt < MAX_LINE_SEARCH_HALVINGS; attempt++) {
    position[point * 2] = originU - (gradientU / gradientLength) * length;
    position[point * 2 + 1] = originV - (gradientV / gradientLength) * length;
    const after = localEnergy(indices, triangles, orientations, position, scale);
    if (after < before) return true;
    length /= 2;
  }
  position[point * 2] = originU;
  position[point * 2 + 1] = originV;
  return false;
}

function requireNoCollapsedFaces(triangles, orientations, position, scale) {
  const collapsed = new Set();
  triangles.forEach((triangle, index) => {
    if (triangleEnergy(jacobian(triangle, position, scale), orientations[index]) === Infinity) collapsed.add(triangle.face);
  });
  if (collapsed.size) {
    throw new RangeError(`minimizeUvStretch: ${collapsed.size} face(s) have zero uv area (first: face ${Math.min(...collapsed)}), so the stretch energy is infinite. Unwrap the mesh first (uv_unwrap) or run relaxUvs to open them up, then minimize.`);
  }
}

function requireWorkBound(vertexCount, iterations) {
  const work = vertexCount * iterations;
  if (work <= MAX_MINIMIZE_WORK) return;
  const allowed = Math.floor(MAX_MINIMIZE_WORK / vertexCount);
  const advice = allowed >= MIN_UV_ITERATIONS
    ? `pass iterations of ${allowed} or fewer, or run it again on the result`
    : 'minimize a smaller mesh, since even one iteration is over the limit';
  throw new RangeError(`minimizeUvStretch: ${vertexCount} vertices times ${iterations} iterations is ${work}, over the limit of ${MAX_MINIMIZE_WORK} (vertices times iterations); ${advice}.`);
}

/**
 * Bounded stretch reduction. Each iteration moves every free uv point down the gradient of the symmetric Dirichlet
 * energy (Smith and Schaefer, 2015) of its incident triangles with a backtracking step, in point order, so the result is
 * deterministic. A step is kept only when the energy falls and no triangle changes orientation, because the energy is
 * infinite at a flip. `pinned` ({ corners, vertices }) stays byte-identical. The layout scale is fixed at the start so
 * the layout cannot shrink to cheat. `iterations` is 1 to 200. Returns
 * { mesh, energy: { before, after }, flipped: { before, after }, moved }, energy 1 being undistorted.
 */
export function minimizeUvStretch(mesh, options = {}) {
  const { iterations = 20, pinned } = requireOptions('minimizeUvStretch', options);
  const uv = requireUv('minimizeUvStretch', mesh);
  requireIterations('minimizeUvStretch', iterations);
  requireWorkBound(mesh.vertexCount, iterations);
  const points = buildUvPoints(mesh, uv, ripGroups(mesh));
  const held = pinnedPoints('minimizeUvStretch', mesh, pinned, points.pointOfCorner);
  const triangles = buildTriangles(mesh, points.pointOfCorner);
  const position = new Float64Array(points.position);
  const scale = matchingScale(triangles, position);
  const orientations = triangles.map(triangle => triangleOrientation(triangle, position));
  const incident = incidentTriangles(points.cornersOfPoint.length, triangles);
  const before = totalEnergy(triangles, orientations, position, scale);
  requireNoCollapsedFaces(triangles, orientations, position, scale);
  const flippedBefore = orientations.filter(orientation => orientation < 0).length;
  const moved = new Set();
  for (let step = 0; step < iterations; step++) {
    let changed = false;
    for (let point = 0; point < incident.length; point++) {
      if (held.has(point) || !incident[point].length) continue;
      if (descendPoint(point, incident[point], triangles, orientations, position, scale)) {
        moved.add(point);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const after = totalEnergy(triangles, orientations, position, scale);
  const flippedAfter = triangles.filter(triangle => triangleOrientation(triangle, position) < 0).length;
  const written = writePointPositions(mesh, uv, points, position, moved);
  return {
    mesh: meshWithCornerData(mesh, written, mesh.attributes.corner[UV_RIP_ATTRIBUTE] ? new Uint32Array(ripGroups(mesh)) : null),
    energy: { before, after },
    flipped: { before: flippedBefore, after: flippedAfter },
    moved: moved.size,
  };
}
