import { seededRandom, requireWholeSeed } from './seeded-random.js';

// Scatter points on a mesh surface by density, inside a closed mesh volume, and turn an ordered point list into a
// curve (#3885). Library only, loaded by loadScatterPoints() in mesh.js. The input mesh is never changed, the same
// input and seed give the same bytes, and every count is bounded before any point is made.

export const DEFAULT_MAX_SCATTER_POINTS = 100_000;
export const HARD_MAX_SCATTER_POINTS = 1_000_000;
export const MAX_CURVE_POINTS = 1024;
const MAX_ATTEMPTS_PER_POINT = 200;
const MIN_ATTEMPTS = 10_000;
const MIN_SEGMENT = 1e-9;
const CHANNEL_TRIANGLE_COUNT = 40;
const CHANNEL_U = 41;
const CHANNEL_V = 42;
const CHANNEL_ACCEPT = 43;
const CHANNEL_VOLUME = 50;

function scatterError(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function requireMesh(tool, mesh) {
  if (!mesh || !(mesh.positions instanceof Float32Array) || !(mesh.faceOffsets instanceof Uint32Array)) {
    throw new TypeError(`${tool}: pass a mesh made by createMeshData.`);
  }
}

function requireOptions(tool, options, allowed) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${tool}: options must be an object.`);
  const unknown = Object.keys(options).filter(key => !allowed.includes(key));
  if (unknown.length) throw new TypeError(`${tool}: unknown option ${unknown.join(', ')}. Use ${allowed.join(', ')}.`);
}

function readNumber(tool, name, value, { minimum, maximum, exclusiveMinimum = false, integer = false }) {
  const valid = typeof value === 'number' && Number.isFinite(value) && (!integer || Number.isInteger(value));
  const aboveMinimum = exclusiveMinimum ? value > minimum : value >= minimum;
  if (!valid || !aboveMinimum || value > maximum) {
    const bound = exclusiveMinimum ? `above ${minimum}` : `from ${minimum}`;
    throw scatterError(tool, `${name} must be ${integer ? 'a whole number' : 'a number'} ${bound} up to ${maximum}, got ${String(value)}.`);
  }
  return value;
}

function readSeed(tool, value) {
  return requireWholeSeed(value ?? 1, `${tool}: seed`);
}

function readMaxPoints(tool, value) {
  if (value === undefined) return DEFAULT_MAX_SCATTER_POINTS;
  return readNumber(tool, 'maxPoints', value, { minimum: 1, maximum: HARD_MAX_SCATTER_POINTS, integer: true });
}

function triangulate(mesh) {
  const corners = [];
  const faceOfTriangle = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start + 1; corner + 1 < end; corner++) {
      corners.push(mesh.cornerVertices[start], mesh.cornerVertices[corner], mesh.cornerVertices[corner + 1]);
      faceOfTriangle.push(face);
    }
  }
  return { corners: Uint32Array.from(corners), faceOfTriangle: Uint32Array.from(faceOfTriangle) };
}

function vertexAt(positions, vertex) {
  return [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
}

function crossProduct(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function difference(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function triangleCrossProduct(positions, corners, triangle) {
  const [first, second, third] = [0, 1, 2].map(slot => vertexAt(positions, corners[triangle * 3 + slot]));
  return crossProduct(difference(second, first), difference(third, first));
}

function readWeights(tool, mesh, weights) {
  if (weights === undefined) return null;
  let values = weights;
  if (typeof weights === 'string') {
    const attribute = mesh.attributes.point[weights];
    if (!attribute || attribute.size !== 1) {
      const known = Object.keys(mesh.attributes.point).filter(name => mesh.attributes.point[name].size === 1);
      throw scatterError(tool, `weights names "${weights}", which is not a one-value point attribute. Known: ${known.join(', ') || 'none'}. A vertex group is "group:<name>".`);
    }
    values = attribute.data;
  }
  if (!values || typeof values.length !== 'number' || values.length !== mesh.vertexCount) {
    throw scatterError(tool, `weights needs one value per vertex (${mesh.vertexCount}) or the name of a point attribute.`);
  }
  for (let vertex = 0; vertex < values.length; vertex++) {
    if (!(values[vertex] >= 0 && values[vertex] <= 1)) {
      throw scatterError(tool, `weights[${vertex}] is ${String(values[vertex])}; every weight is a number from 0 to 1.`);
    }
  }
  return values;
}

function cellOf(position, cellSize) {
  return position.map(value => Math.floor(value / cellSize));
}

function createSpacingFilter(minimumDistance) {
  const cells = new Map();
  const squared = minimumDistance * minimumDistance;
  const keyOf = (x, y, z) => `${x},${y},${z}`;
  return function accept(position) {
    const [cellX, cellY, cellZ] = cellOf(position, minimumDistance);
    for (let x = cellX - 1; x <= cellX + 1; x++) {
      for (let y = cellY - 1; y <= cellY + 1; y++) {
        for (let z = cellZ - 1; z <= cellZ + 1; z++) {
          const neighbours = cells.get(keyOf(x, y, z));
          if (!neighbours) continue;
          for (const other of neighbours) {
            const distance = (other[0] - position[0]) ** 2 + (other[1] - position[1]) ** 2 + (other[2] - position[2]) ** 2;
            if (distance < squared) return false;
          }
        }
      }
    }
    const key = keyOf(cellX, cellY, cellZ);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(position);
    return true;
  };
}

/**
 * Points on a mesh surface, `density` per square unit (at weight 1). Each triangle gets area times density candidates
 * (the fraction is rounded by seeded chance, so the total stays within a hair of area times density), each candidate is
 * kept with the weight interpolated from the vertices, and with `minDistance` a candidate closer than that to a kept
 * point is dropped. Returns { positions, normals, faces, count }: Float32Array xyz, the unit normal of the face each
 * point sits on, and that face's index in the mesh.
 */
export function scatterOnSurface(mesh, options = {}) {
  const tool = 'scatterOnSurface';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['density', 'weights', 'minDistance', 'seed', 'maxPoints']);
  const density = readNumber(tool, 'density', options.density, { minimum: 0, maximum: 1e9, exclusiveMinimum: true });
  const maxPoints = readMaxPoints(tool, options.maxPoints);
  const seed = readSeed(tool, options.seed);
  const weights = readWeights(tool, mesh, options.weights);
  const minimumDistance = options.minDistance === undefined
    ? 0
    : readNumber(tool, 'minDistance', options.minDistance, { minimum: 0, maximum: 1e9, exclusiveMinimum: true });
  const { corners, faceOfTriangle } = triangulate(mesh);
  const triangleCount = faceOfTriangle.length;
  const areas = new Float64Array(triangleCount);
  let totalArea = 0;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const cross = triangleCrossProduct(mesh.positions, corners, triangle);
    areas[triangle] = Math.hypot(...cross) / 2;
    totalArea += areas[triangle];
  }
  if (!(totalArea > 0)) throw scatterError(tool, 'the mesh has no surface area, so there is nowhere to scatter.');
  const expected = totalArea * density;
  if (expected > maxPoints) {
    const largestDensity = maxPoints / totalArea;
    throw scatterError(tool, `density ${density} over an area of ${totalArea.toPrecision(6)} would make about ${Math.round(expected)} points; the cap is ${maxPoints}. Lower density to ${largestDensity.toPrecision(3)} or less, or raise maxPoints (at most ${HARD_MAX_SCATTER_POINTS}).`);
  }
  const accepted = minimumDistance > 0 ? createSpacingFilter(minimumDistance) : () => true;
  const kept = [];
  const keptFaces = [];
  const keptNormals = [];
  let serial = 0;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const want = areas[triangle] * density;
    const whole = Math.floor(want);
    const candidates = whole + (seededRandom(triangle, CHANNEL_TRIANGLE_COUNT, seed) < want - whole ? 1 : 0);
    if (candidates === 0) continue;
    const cross = triangleCrossProduct(mesh.positions, corners, triangle);
    const length = Math.hypot(...cross);
    const normal = cross.map(value => value / length);
    const cornerPositions = [0, 1, 2].map(slot => vertexAt(mesh.positions, corners[triangle * 3 + slot]));
    for (let candidate = 0; candidate < candidates; candidate++) {
      const key = serial++;
      const rootU = Math.sqrt(seededRandom(key, CHANNEL_U, seed));
      const fractionV = seededRandom(key, CHANNEL_V, seed);
      const barycentric = [1 - rootU, rootU * (1 - fractionV), rootU * fractionV];
      if (weights) {
        const weight = barycentric.reduce((sum, factor, slot) => sum + factor * weights[corners[triangle * 3 + slot]], 0);
        if (seededRandom(key, CHANNEL_ACCEPT, seed) >= weight) continue;
      }
      const position = [0, 1, 2].map(axis => barycentric.reduce((sum, factor, slot) => sum + factor * cornerPositions[slot][axis], 0));
      if (!accepted(position)) continue;
      kept.push(position);
      keptFaces.push(faceOfTriangle[triangle]);
      keptNormals.push(normal);
    }
  }
  return {
    positions: Float32Array.from(kept.flat()),
    normals: Float32Array.from(keptNormals.flat()),
    faces: Uint32Array.from(keptFaces),
    count: kept.length,
  };
}

function requireClosedMesh(tool, mesh) {
  const uses = new Uint32Array(mesh.edgeCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) uses[mesh.cornerEdges[corner]]++;
  let open = 0;
  let nonManifold = 0;
  for (let edge = 0; edge < uses.length; edge++) {
    if (uses[edge] === 1) open++;
    else if (uses[edge] > 2) nonManifold++;
  }
  if (open > 0 || nonManifold > 0) {
    const reason = open > 0 ? `${open} edges belong to one face only (a hole)` : `${nonManifold} edges are shared by more than two faces`;
    throw scatterError(tool, `the mesh must be closed, with every edge shared by exactly two faces, but ${reason}. Close the holes or pass a closed mesh; use scatterOnSurface for an open one.`);
  }
}

function signedVolume(positions, corners) {
  let total = 0;
  for (let triangle = 0; triangle < corners.length / 3; triangle++) {
    const [first, second, third] = [0, 1, 2].map(slot => vertexAt(positions, corners[triangle * 3 + slot]));
    const cross = crossProduct(second, third);
    total += (first[0] * cross[0] + first[1] * cross[1] + first[2] * cross[2]) / 6;
  }
  return total;
}

// Triangles projected on the y-z plane and binned in a grid, so a +x ray only tests the triangles over its cell.
function createRayParityTest(positions, corners) {
  const triangleCount = corners.length / 3;
  const triangles = [];
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const [first, second, third] = [0, 1, 2].map(slot => vertexAt(positions, corners[triangle * 3 + slot]));
    const normal = crossProduct(difference(second, first), difference(third, first));
    if (normal[0] === 0) continue;
    triangles.push({ first, second, third, normal });
    for (const vertex of [first, second, third]) {
      minY = Math.min(minY, vertex[1]);
      maxY = Math.max(maxY, vertex[1]);
      minZ = Math.min(minZ, vertex[2]);
      maxZ = Math.max(maxZ, vertex[2]);
    }
  }
  const resolution = Math.max(1, Math.min(256, Math.round(Math.sqrt(triangles.length))));
  const cellY = (maxY - minY) / resolution || 1;
  const cellZ = (maxZ - minZ) / resolution || 1;
  const columnOf = (value, minimum, size) => Math.max(0, Math.min(resolution - 1, Math.floor((value - minimum) / size)));
  const bins = Array.from({ length: resolution * resolution }, () => []);
  for (const triangle of triangles) {
    const vertices = [triangle.first, triangle.second, triangle.third];
    const rangeY = [Math.min(...vertices.map(vertex => vertex[1])), Math.max(...vertices.map(vertex => vertex[1]))];
    const rangeZ = [Math.min(...vertices.map(vertex => vertex[2])), Math.max(...vertices.map(vertex => vertex[2]))];
    for (let row = columnOf(rangeY[0], minY, cellY); row <= columnOf(rangeY[1], minY, cellY); row++) {
      for (let column = columnOf(rangeZ[0], minZ, cellZ); column <= columnOf(rangeZ[1], minZ, cellZ); column++) {
        bins[row * resolution + column].push(triangle);
      }
    }
  }
  const side = (from, to, y, z) => (to[1] - from[1]) * (z - from[2]) - (to[2] - from[2]) * (y - from[1]);
  return function inside(x, y, z) {
    if (y < minY || y > maxY || z < minZ || z > maxZ) return false;
    let crossings = 0;
    for (const { first, second, third, normal } of bins[columnOf(y, minY, cellY) * resolution + columnOf(z, minZ, cellZ)]) {
      const edges = [side(first, second, y, z), side(second, third, y, z), side(third, first, y, z)];
      const covered = edges.every(value => value >= 0) || edges.every(value => value <= 0);
      if (!covered) continue;
      const hitX = first[0] - (normal[1] * (y - first[1]) + normal[2] * (z - first[2])) / normal[0];
      if (hitX > x) crossings++;
    }
    return crossings % 2 === 1;
  };
}

/**
 * Seeded points inside a closed mesh. Give `count` or `density` (points per cubic unit, times the mesh volume).
 * A point is inside when a ray from it along +x crosses the surface an odd number of times. Returns { positions, count, volume }.
 */
export function scatterInVolume(mesh, options = {}) {
  const tool = 'scatterInVolume';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['count', 'density', 'seed', 'maxPoints']);
  if ((options.count === undefined) === (options.density === undefined)) throw scatterError(tool, 'pass count or density, not both and not neither.');
  const maxPoints = readMaxPoints(tool, options.maxPoints);
  const seed = readSeed(tool, options.seed);
  requireClosedMesh(tool, mesh);
  const { corners } = triangulate(mesh);
  const volume = Math.abs(signedVolume(mesh.positions, corners));
  if (!(volume > 0)) throw scatterError(tool, 'the mesh encloses no volume. Pass a closed mesh with thickness.');
  let count;
  if (options.count !== undefined) {
    count = readNumber(tool, 'count', options.count, { minimum: 1, maximum: HARD_MAX_SCATTER_POINTS, integer: true });
  } else {
    const density = readNumber(tool, 'density', options.density, { minimum: 0, maximum: 1e9, exclusiveMinimum: true });
    count = Math.round(volume * density);
    if (count > maxPoints) {
      throw scatterError(tool, `density ${density} in a volume of ${volume.toPrecision(6)} would make ${count} points; the cap is ${maxPoints}. Lower density to ${(maxPoints / volume).toPrecision(3)} or less, or raise maxPoints (at most ${HARD_MAX_SCATTER_POINTS}).`);
    }
    if (count < 1) throw scatterError(tool, `density ${density} in a volume of ${volume.toPrecision(6)} makes no point. Raise density to at least ${(1 / volume).toPrecision(3)}.`);
  }
  if (count > maxPoints) throw scatterError(tool, `count ${count} is over the cap of ${maxPoints}. Lower count or raise maxPoints (at most ${HARD_MAX_SCATTER_POINTS}).`);
  const inside = createRayParityTest(mesh.positions, corners);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], mesh.positions[vertex * 3 + axis]);
      high[axis] = Math.max(high[axis], mesh.positions[vertex * 3 + axis]);
    }
  }
  const found = new Float32Array(count * 3);
  const attemptLimit = Math.max(MIN_ATTEMPTS, count * MAX_ATTEMPTS_PER_POINT);
  let kept = 0;
  for (let attempt = 0; attempt < attemptLimit && kept < count; attempt++) {
    const point = [0, 1, 2].map(axis => low[axis] + (high[axis] - low[axis]) * seededRandom(attempt, CHANNEL_VOLUME + axis, seed));
    if (!inside(...point)) continue;
    found.set(point, kept * 3);
    kept++;
  }
  if (kept < count) {
    throw scatterError(tool, `found only ${kept} of ${count} points inside after ${attemptLimit} tries; the mesh is too thin for that many. Lower count or density.`);
  }
  return { positions: found, count: kept, volume };
}

function readCurvePoints(tool, points) {
  const list = points instanceof Float32Array || points instanceof Float64Array
    ? Array.from({ length: Math.floor(points.length / 3) }, (_, index) => [points[index * 3], points[index * 3 + 1], points[index * 3 + 2]])
    : points;
  if (points?.length % 3 !== 0 && (points instanceof Float32Array || points instanceof Float64Array)) {
    throw new TypeError(`${tool}: a flat position array needs three numbers per point.`);
  }
  if (!Array.isArray(list)) throw new TypeError(`${tool}: points is a list of [x, y, z] or a flat Float32Array.`);
  list.forEach((point, index) => {
    if (!Array.isArray(point) && !ArrayBuffer.isView(point)) throw new TypeError(`${tool}: points[${index}] must be [x, y, z].`);
    if (point.length !== 3 || !Array.from(point).every(value => typeof value === 'number' && Number.isFinite(value))) {
      throw new RangeError(`${tool}: points[${index}] must be three finite numbers [x, y, z].`);
    }
  });
  return list.map(point => Array.from(point));
}

/**
 * An ordered point list as a curve in the shape the `curve` geometry takes: { kind, closed, points }. `kind: 'poly'`
 * joins the points with straight segments; `'smooth'` makes a bezier curve with automatic handles. Both pass through
 * every point, in the order given. `closed` joins the last point back to the first.
 */
export function pointsToCurve(points, options = {}) {
  const tool = 'pointsToCurve';
  requireOptions(tool, options, ['kind', 'closed']);
  const kind = options.kind ?? 'poly';
  if (kind !== 'poly' && kind !== 'smooth') throw scatterError(tool, `kind must be "poly" or "smooth", got ${JSON.stringify(kind)}.`);
  const closed = options.closed ?? false;
  if (typeof closed !== 'boolean') throw scatterError(tool, 'closed must be true or false.');
  const list = readCurvePoints(tool, points);
  const minimum = closed ? 3 : 2;
  if (list.length < minimum || list.length > MAX_CURVE_POINTS) {
    throw scatterError(tool, `a ${closed ? 'closed ' : ''}curve needs ${minimum} to ${MAX_CURVE_POINTS} points, got ${list.length}.`);
  }
  for (let index = 0; index < list.length; index++) {
    const next = list[(index + 1) % list.length];
    if (index + 1 === list.length && !closed) break;
    if (Math.hypot(...difference(next, list[index])) < MIN_SEGMENT) {
      throw scatterError(tool, `points[${index}] and the next point are at the same place, which makes a zero-length segment. Remove the repeat.`);
    }
  }
  return { kind: kind === 'smooth' ? 'bezier' : 'poly', closed, points: list };
}
