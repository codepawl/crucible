import { seededRandom } from './seeded-random.js';

// Point clouds (#3725): points with a radius and a colour, made from numbers or sampled from a mesh. A cloud draws two ways:
// as hard splat discs through createGaussianSplats(pointCloudToSplatData(cloud), { alphaCut: 0.5 }) (WebGL2 only), or as a
// mesh of small octahedra or tetrahedra from pointCloudToMesh, which every backend and the GLB export can take.

export const POINT_CLOUD_MAXIMUM_POINTS = 2_000_000;
export const POINT_CLOUD_SAMPLE_MODES = Object.freeze(['vertices', 'faces', 'surface']);
export const POINT_CLOUD_SHAPES = Object.freeze(['octahedron', 'tetrahedron']);
export const POINT_CLOUD_MAXIMUM_SEED = 0x7fffffff;
const DEFAULT_RADIUS = 0.05;
const MAXIMUM_RADIUS = 1e6;
const DEFAULT_MESH_VERTICES = 250_000;
const MAXIMUM_MESH_VERTICES = 12_000_000;
// A splat at full opacity with alphaCut 0.5 reaches its edge where exp(-r^2 / 2s^2) = 0.5, so scaling by this puts the edge at the radius.
const DISC_SCALE = 1 / Math.sqrt(2 * Math.LN2);

const SHAPES = {
  octahedron: {
    corners: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]],
    triangles: [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]],
  },
  tetrahedron: {
    corners: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(corner => corner.map(value => value / Math.sqrt(3))),
    triangles: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]],
  },
};

function describe(value) {
  if (value === null) return 'null';
  if (ArrayBuffer.isView(value)) return `${value.constructor.name} of ${value.length}`;
  return Array.isArray(value) ? `an array of ${value.length}` : typeof value === 'number' ? String(value) : typeof value;
}

function checkRadius(value, label, fix) {
  if (!(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAXIMUM_RADIUS)) {
    throw new RangeError(`${label} must be a number above 0 and at most ${MAXIMUM_RADIUS}, got ${describe(value)}. ${fix}`);
  }
}

function resolvePositions(positions, caller) {
  const isList = Array.isArray(positions) || positions instanceof Float32Array || positions instanceof Float64Array;
  if (!isList || positions.length === 0 || positions.length % 3 !== 0) {
    throw new TypeError(`${caller} needs positions as a Float32Array, Float64Array or array of x, y, z triples (a multiple of 3, at least 3 numbers), got ${describe(positions)}. Pass for example new Float32Array([0, 0, 0, 1, 0, 0]).`);
  }
  const count = positions.length / 3;
  if (count > POINT_CLOUD_MAXIMUM_POINTS) {
    throw new RangeError(`${caller} holds ${count} points, over the limit of ${POINT_CLOUD_MAXIMUM_POINTS}. Pass fewer positions, or sample fewer points.`);
  }
  const copy = Float32Array.from(positions);
  for (let index = 0; index < copy.length; index++) {
    if (!Number.isFinite(copy[index])) {
      throw new RangeError(`${caller} positions[${index}] is ${positions[index]}; every position must be a finite number. Remove or fix point ${Math.floor(index / 3)}.`);
    }
  }
  return copy;
}

function resolveRadii(options, count, caller) {
  const { radius, radii } = options;
  if (radius !== undefined && radii !== undefined) {
    throw new TypeError(`${caller} takes radius (one number for every point) or radii (one per point), not both. Leave one out.`);
  }
  const result = new Float32Array(count);
  if (radii === undefined) {
    const value = radius === undefined ? DEFAULT_RADIUS : radius;
    checkRadius(value, `${caller} radius`, 'Pass a size in scene units such as 0.05.');
    return result.fill(value);
  }
  const isList = Array.isArray(radii) || radii instanceof Float32Array || radii instanceof Float64Array;
  if (!isList || radii.length !== count) {
    throw new TypeError(`${caller} needs radii with one number per point (${count}), got ${describe(radii)}. Pass radii with ${count} values, or radius for one shared size.`);
  }
  for (let index = 0; index < count; index++) {
    checkRadius(radii[index], `${caller} radii[${index}]`, 'Pass a size in scene units such as 0.05.');
    result[index] = radii[index];
  }
  return result;
}

function resolveColors(colors, count, caller) {
  const result = new Uint8Array(count * 4).fill(255);
  if (colors === undefined) return result;
  const isBytes = colors instanceof Uint8Array || colors instanceof Uint8ClampedArray;
  const stride = isBytes ? colors.length / count : 0;
  if (!isBytes || (stride !== 3 && stride !== 4)) {
    throw new TypeError(`${caller} needs colors as a Uint8Array with 3 (red, green, blue) or 4 (plus opacity) bytes per point, ${count * 3} or ${count * 4} in all, got ${describe(colors)}. Pass colors from new Uint8Array(${count * 4}).`);
  }
  for (let point = 0; point < count; point++) {
    for (let channel = 0; channel < stride; channel++) result[point * 4 + channel] = colors[point * stride + channel];
  }
  return result;
}

function boundsOf(positions) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3;
    if (positions[index] < minimum[axis]) minimum[axis] = positions[index];
    if (positions[index] > maximum[axis]) maximum[axis] = positions[index];
  }
  return { minimum, maximum };
}

/**
 * A point cloud from `positions` (x, y, z triples, up to 2,000,000 points). Give `radius` (one size, default 0.05) or `radii`
 * (one per point), and optional `colors` (Uint8Array, 3 or 4 bytes per point; default opaque white). Returns
 * `{ count, positions (Float32Array), radii (Float32Array), colors (Uint8Array, 4 per point), bounds }`. The inputs are copied.
 */
export function createPointCloud(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`createPointCloud needs an object like { positions, radius, colors }, got ${describe(options)}. Pass { positions: new Float32Array([0, 0, 0]) }.`);
  }
  const positions = resolvePositions(options.positions, 'createPointCloud');
  const count = positions.length / 3;
  return {
    count,
    positions,
    radii: resolveRadii(options, count, 'createPointCloud'),
    colors: resolveColors(options.colors, count, 'createPointCloud'),
    bounds: boundsOf(positions),
  };
}

// The triangles of a geometry as three vertex lists, plus the face each came from. A polygon fans from its first corner.
function trianglesOf(geometry, caller) {
  const fix = 'Pass MeshData ({ positions, faceOffsets, cornerVertices }) or triangles ({ positions, indices }).';
  if (geometry === null || typeof geometry !== 'object' || !(geometry.positions?.length >= 3)) {
    throw new TypeError(`${caller} needs a geometry with positions, got ${describe(geometry)}. ${fix}`);
  }
  const first = [];
  const second = [];
  const third = [];
  const faceOf = [];
  const vertexCount = geometry.positions.length / 3;
  const addTriangle = (cornerA, cornerB, cornerC, face) => {
    if (!(cornerA < vertexCount && cornerB < vertexCount && cornerC < vertexCount)) {
      throw new RangeError(`${caller} found a vertex index outside the ${vertexCount} positions (face ${face}). Pass indices below ${vertexCount}.`);
    }
    first.push(cornerA);
    second.push(cornerB);
    third.push(cornerC);
    faceOf.push(face);
  };
  if (geometry.faceOffsets && geometry.cornerVertices) {
    for (let face = 0; face + 1 < geometry.faceOffsets.length; face++) {
      const start = geometry.faceOffsets[face];
      for (let corner = start + 1; corner + 1 < geometry.faceOffsets[face + 1]; corner++) {
        addTriangle(geometry.cornerVertices[start], geometry.cornerVertices[corner], geometry.cornerVertices[corner + 1], face);
      }
    }
  } else if (geometry.indices && geometry.indices.length % 3 === 0) {
    for (let triangle = 0; triangle * 3 < geometry.indices.length; triangle++) {
      addTriangle(geometry.indices[triangle * 3], geometry.indices[triangle * 3 + 1], geometry.indices[triangle * 3 + 2], triangle);
    }
  } else {
    throw new TypeError(`${caller} needs faces in the geometry, got neither faceOffsets with cornerVertices nor indices (a multiple of 3). ${fix}`);
  }
  return { first, second, third, faceOf, faceCount: geometry.faceOffsets ? geometry.faceOffsets.length - 1 : first.length };
}

function resolveSampleOptions(options, caller) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${caller} needs options like { at: "surface", count: 1000, seed: 1 } or { at: "vertices" }, got ${describe(options)}.`);
  }
  const at = options.at === undefined ? 'vertices' : options.at;
  if (!POINT_CLOUD_SAMPLE_MODES.includes(at)) {
    throw new TypeError(`${caller} at must be one of ${POINT_CLOUD_SAMPLE_MODES.join(', ')}, got ${describe(at)}. Use "surface" with a count for random points on the faces.`);
  }
  if (at === 'surface') {
    if (!Number.isInteger(options.count) || options.count < 1 || options.count > POINT_CLOUD_MAXIMUM_POINTS) {
      throw new RangeError(`${caller} count must be a whole number from 1 to ${POINT_CLOUD_MAXIMUM_POINTS} with at "surface", got ${describe(options.count)}. Pass for example count: 1000.`);
    }
  } else if (options.count !== undefined) {
    throw new TypeError(`${caller} count is only used with at "surface", and at is "${at}". Leave count out, or set at to "surface".`);
  }
  const seed = options.seed === undefined ? 0 : options.seed;
  if (!Number.isInteger(seed) || seed < 0 || seed > POINT_CLOUD_MAXIMUM_SEED) {
    throw new RangeError(`${caller} seed must be a whole number from 0 to ${POINT_CLOUD_MAXIMUM_SEED}, got ${describe(seed)}. Pass for example seed: 1.`);
  }
  if (options.faceMask !== undefined && !(options.faceMask instanceof Uint8Array)) {
    throw new TypeError(`${caller} faceMask must be a Uint8Array with one 0 or 1 per face, got ${describe(options.faceMask)}.`);
  }
  return { at, count: options.count, seed };
}

function pickTriangle(cumulative, target) {
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cumulative[middle] > target) high = middle;
    else low = middle + 1;
  }
  return low;
}

function surfaceSamples(geometry, triangles, count, seed, faceAllowed) {
  const { first, second, third, faceOf } = triangles;
  const { positions } = geometry;
  const cumulative = new Float64Array(first.length);
  let total = 0;
  for (let triangle = 0; triangle < first.length; triangle++) {
    const [originOffset, secondOffset, thirdOffset] = [first[triangle], second[triangle], third[triangle]].map(vertex => vertex * 3);
    const edgeOne = [positions[secondOffset] - positions[originOffset], positions[secondOffset + 1] - positions[originOffset + 1], positions[secondOffset + 2] - positions[originOffset + 2]];
    const edgeTwo = [positions[thirdOffset] - positions[originOffset], positions[thirdOffset + 1] - positions[originOffset + 1], positions[thirdOffset + 2] - positions[originOffset + 2]];
    const area = faceAllowed(faceOf[triangle]) ? Math.hypot(
      edgeOne[1] * edgeTwo[2] - edgeOne[2] * edgeTwo[1], edgeOne[2] * edgeTwo[0] - edgeOne[0] * edgeTwo[2], edgeOne[0] * edgeTwo[1] - edgeOne[1] * edgeTwo[0]) / 2 : 0;
    total += area;
    cumulative[triangle] = total;
  }
  if (!(total > 0)) {
    throw new RangeError('pointCloudFromMesh found no surface area to sample (every selected face has zero area). Pass a mesh with faces, or use at "vertices".');
  }
  const result = new Float32Array(count * 3);
  const sources = new Uint32Array(count);
  for (let point = 0; point < count; point++) {
    const triangle = pickTriangle(cumulative, seededRandom(point, 1, seed) * total);
    const root = Math.sqrt(seededRandom(point, 2, seed));
    const along = seededRandom(point, 3, seed);
    const weights = [1 - root, root * (1 - along), root * along];
    const corners = [first[triangle], second[triangle], third[triangle]];
    for (let axis = 0; axis < 3; axis++) {
      result[point * 3 + axis] = corners.reduce((sum, vertex, corner) => sum + positions[vertex * 3 + axis] * weights[corner], 0);
    }
    sources[point] = faceOf[triangle];
  }
  return { positions: result, sources };
}

function elementSamples(geometry, triangles, at, faceAllowed) {
  const { positions } = geometry;
  if (at === 'vertices') {
    const used = new Uint8Array(positions.length / 3);
    for (let triangle = 0; triangle < triangles.first.length; triangle++) {
      if (!faceAllowed(triangles.faceOf[triangle])) continue;
      used[triangles.first[triangle]] = used[triangles.second[triangle]] = used[triangles.third[triangle]] = 1;
    }
    // A mesh with no faces still has vertices; without a mask every vertex counts.
    const keep = [];
    for (let vertex = 0; vertex < used.length; vertex++) if (used[vertex] || (!triangles.faceOf.length && faceAllowed(0))) keep.push(vertex);
    const result = new Float32Array(keep.length * 3);
    keep.forEach((vertex, point) => result.set(positions.subarray(vertex * 3, vertex * 3 + 3), point * 3));
    return { positions: result, sources: Uint32Array.from(keep) };
  }
  const sums = new Float64Array(triangles.faceCount * 3);
  const sizes = new Uint32Array(triangles.faceCount);
  const seen = new Set();
  for (let triangle = 0; triangle < triangles.first.length; triangle++) {
    const face = triangles.faceOf[triangle];
    if (!faceAllowed(face)) continue;
    // The centroid of a polygon is the mean of its distinct corners; a fan reaches each corner of the face in turn.
    for (const vertex of [triangles.first[triangle], triangles.second[triangle], triangles.third[triangle]]) {
      const key = face * 2 ** 26 + vertex;
      if (seen.has(key)) continue;
      seen.add(key);
      for (let axis = 0; axis < 3; axis++) sums[face * 3 + axis] += positions[vertex * 3 + axis];
      sizes[face]++;
    }
  }
  const keep = [];
  for (let face = 0; face < triangles.faceCount; face++) if (sizes[face] > 0) keep.push(face);
  const result = new Float32Array(keep.length * 3);
  keep.forEach((face, point) => {
    for (let axis = 0; axis < 3; axis++) result[point * 3 + axis] = sums[face * 3 + axis] / sizes[face];
  });
  return { positions: result, sources: Uint32Array.from(keep) };
}

/**
 * A point cloud sampled from a mesh: MeshData (`positions`, `faceOffsets`, `cornerVertices`) or triangles (`positions`,
 * `indices`). `at` is "vertices" (default, one point per vertex), "faces" (one per face, at its centre) or "surface"
 * (exactly `count` points, 1 to 2,000,000, spread over the faces by area, the same for the same `seed`, a whole number from
 * 0). `radius` sets the point size as in createPointCloud. `faceMask` (a Uint8Array, one 0 or 1 per face) limits the
 * sampling to the faces marked 1; vertices count when a marked face uses them. The cloud also carries `sources`: the vertex
 * (at "vertices") or face (otherwise) each point came from, and `sourceDomain` naming which.
 */
export function pointCloudFromMesh(geometry, options = {}) {
  const { at, count, seed } = resolveSampleOptions(options, 'pointCloudFromMesh');
  const triangles = trianglesOf(geometry, 'pointCloudFromMesh');
  const { faceMask } = options;
  if (faceMask && faceMask.length !== triangles.faceCount) {
    throw new RangeError(`pointCloudFromMesh faceMask has ${faceMask.length} entries but the geometry has ${triangles.faceCount} faces. Pass one entry per face.`);
  }
  const faceAllowed = faceMask ? face => faceMask[face] !== 0 : () => true;
  const sampled = at === 'surface'
    ? surfaceSamples(geometry, triangles, count, seed, faceAllowed)
    : elementSamples(geometry, triangles, at, faceAllowed);
  if (sampled.sources.length === 0) {
    throw new RangeError(`pointCloudFromMesh found no ${at === 'vertices' ? 'vertices' : 'faces'} to sample (faceMask marks no face). Mark at least one face, or leave faceMask out.`);
  }
  const cloud = createPointCloud({ positions: sampled.positions, radius: options.radius });
  return { ...cloud, sources: sampled.sources, sourceDomain: at === 'vertices' ? 'vertex' : 'face' };
}

/**
 * Splat data for `createGaussianSplats(data, { alphaCut: 0.5 })`: round splats whose hard disc edge sits at each point's
 * radius. Returns `{ count, positions, scales, rotations, colors, bounds }`, the shape the splat packer reads.
 */
export function pointCloudToSplatData(cloud) {
  checkCloud(cloud, 'pointCloudToSplatData');
  const scales = new Float32Array(cloud.count * 3);
  const rotations = new Float32Array(cloud.count * 4);
  for (let point = 0; point < cloud.count; point++) {
    scales.fill(cloud.radii[point] * DISC_SCALE, point * 3, point * 3 + 3);
    rotations[point * 4] = 1;
  }
  return { count: cloud.count, positions: cloud.positions.slice(), scales, rotations, colors: cloud.colors.slice(), bounds: cloud.bounds };
}

function checkCloud(cloud, caller) {
  const valid = cloud && Number.isInteger(cloud.count) && cloud.count > 0 && cloud.positions instanceof Float32Array
    && cloud.positions.length === cloud.count * 3 && cloud.radii instanceof Float32Array && cloud.radii.length === cloud.count
    && cloud.colors instanceof Uint8Array && cloud.colors.length === cloud.count * 4 && cloud.bounds;
  if (!valid) throw new TypeError(`${caller} needs a point cloud from createPointCloud or pointCloudFromMesh, got ${describe(cloud)}.`);
}

/**
 * The cloud as one mesh of small shapes: `shape` "octahedron" (default, 6 vertices and 8 triangles a point) or "tetrahedron"
 * (4 and 4), each as big as the point's radius and coloured like it. `maxVertices` (default 250,000) bounds the result; a
 * cloud that would need more throws instead of building. Returns render geometry `{ positions, normals, colors (rgb 0 to 1),
 * indices, pointCount, vertexCount }` that every backend draws and the GLB export writes.
 */
export function pointCloudToMesh(cloud, options = {}) {
  checkCloud(cloud, 'pointCloudToMesh');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`pointCloudToMesh options must be an object like { shape: "octahedron", maxVertices: 100000 } or left out, got ${describe(options)}.`);
  }
  const { shape = 'octahedron', maxVertices = DEFAULT_MESH_VERTICES } = options;
  if (!POINT_CLOUD_SHAPES.includes(shape)) {
    throw new TypeError(`pointCloudToMesh shape must be one of ${POINT_CLOUD_SHAPES.join(', ')}, got ${describe(shape)}. Use "octahedron" for the rounder look.`);
  }
  if (!Number.isInteger(maxVertices) || maxVertices < 1 || maxVertices > MAXIMUM_MESH_VERTICES) {
    throw new RangeError(`pointCloudToMesh maxVertices must be a whole number from 1 to ${MAXIMUM_MESH_VERTICES}, got ${describe(maxVertices)}. Pass for example 250000.`);
  }
  const { corners, triangles } = SHAPES[shape];
  const vertexCount = cloud.count * corners.length;
  if (vertexCount > maxVertices) {
    throw new RangeError(`pointCloudToMesh would need ${vertexCount} vertices (${cloud.count} points x ${corners.length}), over maxVertices ${maxVertices}. Pass at most ${Math.floor(maxVertices / corners.length)} points, a tetrahedron shape, or a higher maxVertices.`);
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(cloud.count * triangles.length * 3);
  for (let point = 0; point < cloud.count; point++) {
    const radius = cloud.radii[point];
    corners.forEach((corner, cornerIndex) => {
      const vertex = point * corners.length + cornerIndex;
      for (let axis = 0; axis < 3; axis++) {
        positions[vertex * 3 + axis] = cloud.positions[point * 3 + axis] + corner[axis] * radius;
        normals[vertex * 3 + axis] = corner[axis];
        colors[vertex * 3 + axis] = cloud.colors[point * 4 + axis] / 255;
      }
    });
    triangles.forEach((triangle, triangleIndex) => {
      for (let corner = 0; corner < 3; corner++) indices[(point * triangles.length + triangleIndex) * 3 + corner] = point * corners.length + triangle[corner];
    });
  }
  return { positions, normals, colors, indices, pointCount: cloud.count, vertexCount };
}
