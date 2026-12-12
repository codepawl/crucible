import { createMeshData } from './mesh-data.js';
import { creaseSharpness, subdivideMesh } from './mesh-subdivide.js';
import { UnionFind } from './mesh-topology.js';

// Two options on top of `subdivideMesh`, kept in this module so the core scene bundle does not carry them:
// `limitSurface` moves every vertex of the last level onto the Catmull-Clark limit surface, and the `keep_boundaries`
// value of `uvSmooth` smooths UVs inside an island while its boundary stays where it is.

export const SUBDIVIDE_UV_SMOOTH_MODES = Object.freeze(['linear', 'keep_corners', 'keep_boundaries', 'all']);

const UV_TOLERANCE = 1e-6;

function rebuildMesh(mesh, { positions = mesh.positions, uv = null, edgeAttributes = mesh.attributes.edge } = {}) {
  const corner = uv ? { ...mesh.attributes.corner, uv: { data: uv, size: 2 } } : mesh.attributes.corner;
  return createMeshData({
    positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: { point: mesh.attributes.point, edge: edgeAttributes, face: mesh.attributes.face, corner },
  });
}

function sameUv(uv, first, second) {
  return Math.abs(uv[first * 2] - uv[second * 2]) <= UV_TOLERANCE && Math.abs(uv[first * 2 + 1] - uv[second * 2 + 1]) <= UV_TOLERANCE;
}

function nextCornerTable(mesh) {
  const next = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) next[corner] = corner + 1 === end ? start : corner + 1;
  }
  return next;
}

// 1 for every corner whose UV point lies on the border of its island: a mesh boundary or a seam touches it.
function boundaryUvCorners(mesh) {
  const uv = mesh.attributes.corner.uv.data;
  const next = nextCornerTable(mesh);
  const edgeCorners = Array.from({ length: mesh.edgeCount }, () => []);
  for (let corner = 0; corner < mesh.cornerCount; corner++) edgeCorners[mesh.cornerEdges[corner]].push(corner);
  const groups = new UnionFind(mesh.cornerCount);
  const touching = [];
  for (const corners of edgeCorners) {
    const [first, second] = corners;
    const continuous = corners.length === 2
      && mesh.cornerVertices[first] !== mesh.cornerVertices[second]
      && sameUv(uv, first, next[second])
      && sameUv(uv, next[first], second);
    if (continuous) {
      groups.union(first, next[second]);
      groups.union(next[first], second);
      continue;
    }
    for (const corner of corners) touching.push(corner, next[corner]);
  }
  const borderGroup = new Uint8Array(mesh.cornerCount);
  for (const corner of touching) borderGroup[groups.find(corner)] = 1;
  const border = new Uint8Array(mesh.cornerCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) border[corner] = borderGroup[groups.find(corner)];
  return border;
}

// The `all` rule moves border points along the border; this pass puts them back, level by level, so only the inside smooths.
function uvKeepingBoundaries(mesh, { levels, mode, boundarySmooth }) {
  let current = mesh;
  for (let step = 0; step < levels; step++) {
    const border = boundaryUvCorners(current);
    const source = current.attributes.corner.uv.data;
    const refined = subdivideMesh(current, { levels: 1, mode, boundarySmooth, uvSmooth: 'all' });
    const uv = Float32Array.from(refined.attributes.corner.uv.data);
    for (let corner = 0; corner < current.cornerCount; corner++) {
      if (!border[corner]) continue;
      uv[corner * 8] = source[corner * 2];
      uv[corner * 8 + 1] = source[corner * 2 + 1];
    }
    current = rebuildMesh(refined, { uv });
  }
  return current.attributes.corner.uv.data;
}

// An edge is sharp at the limit when it has one face or more than two, or keeps at least one level of crease after `levels`.
function sharpEdgeFlags(mesh, levels) {
  const faceUses = new Uint32Array(mesh.edgeCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) faceUses[mesh.cornerEdges[corner]]++;
  const crease = mesh.attributes.edge.crease?.data;
  const flags = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    flags[edge] = faceUses[edge] !== 2 || (crease !== undefined && crease[edge] - levels >= 1) ? 1 : 0;
  }
  return flags;
}

// Per vertex: edge count, face count, sum of edge neighbours, sum of face-diagonal neighbours and the first two sharp neighbours.
function vertexRings(mesh, sharp) {
  const { positions, vertexCount, edgeCount, edgeVertices, faceCount, faceOffsets, cornerVertices } = mesh;
  const rings = {
    valence: new Uint32Array(vertexCount),
    faces: new Uint32Array(vertexCount),
    sharpCount: new Uint32Array(vertexCount),
    sharpEnds: new Int32Array(vertexCount * 2).fill(-1),
    irregular: new Uint8Array(vertexCount),
    edgeSum: new Float64Array(vertexCount * 3),
    diagonalSum: new Float64Array(vertexCount * 3),
  };
  for (let edge = 0; edge < edgeCount; edge++) {
    for (let end = 0; end < 2; end++) {
      const vertex = edgeVertices[edge * 2 + end];
      const other = edgeVertices[edge * 2 + 1 - end];
      rings.valence[vertex]++;
      for (let axis = 0; axis < 3; axis++) rings.edgeSum[vertex * 3 + axis] += positions[other * 3 + axis];
      if (!sharp[edge]) continue;
      if (rings.sharpCount[vertex] < 2) rings.sharpEnds[vertex * 2 + rings.sharpCount[vertex]] = other;
      rings.sharpCount[vertex]++;
    }
  }
  for (let face = 0; face < faceCount; face++) {
    const start = faceOffsets[face];
    const size = faceOffsets[face + 1] - start;
    for (let corner = start; corner < start + size; corner++) {
      const vertex = cornerVertices[corner];
      rings.faces[vertex]++;
      if (size !== 4) {
        rings.irregular[vertex] = 1;
        continue;
      }
      const diagonal = cornerVertices[start + ((corner - start + 2) % 4)];
      for (let axis = 0; axis < 3; axis++) rings.diagonalSum[vertex * 3 + axis] += positions[diagonal * 3 + axis];
    }
  }
  return rings;
}

function limitPositions(mesh, { levels, boundarySmooth }) {
  const { positions, vertexCount } = mesh;
  const rings = vertexRings(mesh, sharpEdgeFlags(mesh, levels));
  const limited = new Float32Array(positions.length);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const valence = rings.valence[vertex];
    const sharpCount = rings.sharpCount[vertex];
    const isCorner = sharpCount >= 3 || (sharpCount === 2 && boundarySmooth !== 'all' && rings.faces[vertex] === 1 && valence === 2);
    const isCrease = sharpCount === 2 && !isCorner;
    const isInterior = sharpCount < 2 && rings.faces[vertex] === valence && valence >= 2 && !rings.irregular[vertex];
    for (let axis = 0; axis < 3; axis++) {
      const here = positions[vertex * 3 + axis];
      let value = here;
      if (isCrease) {
        const ends = rings.sharpEnds.subarray(vertex * 2, vertex * 2 + 2);
        value = (4 * here + positions[ends[0] * 3 + axis] + positions[ends[1] * 3 + axis]) / 6;
      } else if (isInterior) {
        value = (valence * valence * here + 4 * rings.edgeSum[vertex * 3 + axis] + rings.diagonalSum[vertex * 3 + axis]) / (valence * (valence + 5));
      }
      limited[vertex * 3 + axis] = value;
    }
  }
  return limited;
}

// Rounds toward zero, so a value just under a whole number (1.999999999) stays under it in Float32 and the
// "at least one level left" test at the limit sees the same side of the line as the Float64 value.
function floatDown(value) {
  const rounded = Math.fround(value);
  if (rounded <= value) return rounded;
  const bits = new Uint32Array(Float32Array.of(rounded).buffer);
  bits[0] -= 1;
  return new Float32Array(bits.buffer)[0];
}

// Bakes the crease rule into an edge column, so the last level can tell which edges still hold a crease.
function withCreaseColumn(mesh, crease, sharpness) {
  const column = Float32Array.from(creaseSharpness(mesh, crease, sharpness), floatDown);
  return rebuildMesh(mesh, { edgeAttributes: { ...mesh.attributes.edge, crease: { data: column, size: 1 } } });
}

/**
 * `subdivideMesh` with two more options.
 * `limitSurface: true` moves every vertex of the last level onto the Catmull-Clark limit surface.
 * `uvSmooth: 'keep_boundaries'` smooths UVs inside an island and leaves island borders where they are.
 * Everything else is passed to `subdivideMesh` unchanged, and without the two options the result is the same bytes.
 */
export function subdivideSmooth(mesh, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('subdivideSmooth: options must be an object like { levels: 2, limitSurface: true }.');
  }
  const { limitSurface = false, uvSmooth = 'linear', ...rest } = options;
  if (typeof limitSurface !== 'boolean') throw new RangeError(`subdivideSmooth: limitSurface was ${limitSurface}; pass true or false.`);
  if (!SUBDIVIDE_UV_SMOOTH_MODES.includes(uvSmooth)) {
    throw new RangeError(`subdivideSmooth: uvSmooth was ${uvSmooth}; pass one of ${SUBDIVIDE_UV_SMOOTH_MODES.join(', ')}.`);
  }
  if (limitSurface && rest.mode === 'simple') {
    throw new RangeError('subdivideSmooth: limitSurface was true with mode simple; the limit surface belongs to catmull_clark, so pass mode catmull_clark or limitSurface false.');
  }
  const uvColumn = mesh.attributes.corner.uv;
  const keepsBoundaries = uvSmooth === 'keep_boundaries' && uvColumn?.size === 2 && uvColumn.data instanceof Float32Array;
  const bakeCrease = limitSurface && rest.crease !== undefined;
  const source = bakeCrease ? withCreaseColumn(mesh, rest.crease, rest.sharpness ?? 10) : mesh;
  const passed = { ...rest, uvSmooth: uvSmooth === 'keep_boundaries' ? 'linear' : uvSmooth };
  if (bakeCrease) delete passed.crease;
  let result = subdivideMesh(source, passed);
  const levels = rest.levels ?? 1;
  if (keepsBoundaries) {
    const uv = uvKeepingBoundaries(source, { levels, mode: rest.mode ?? 'catmull_clark', boundarySmooth: rest.boundarySmooth ?? 'keep_corners' });
    result = rebuildMesh(result, { uv });
  }
  if (limitSurface) {
    result = rebuildMesh(result, { positions: limitPositions(result, { levels, boundarySmooth: rest.boundarySmooth ?? 'keep_corners' }) });
  }
  return result;
}
