import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { createMeshData, loadSubdivisionLimit, meshBounds, meshFromGeometry } from '../src/mesh.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';
import { subdivideSmooth } from '../src/mesh-subdivision-limit.js';

const QUAD_CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];

// A cube of side 2 centred on the origin, every face a unit uv square.
function uvCube() {
  const base = meshFromGeometry(box(0, 1));
  const uv = new Float32Array(base.cornerCount * 2);
  for (let face = 0; face < base.faceCount; face++) {
    for (let corner = 0; corner < 4; corner++) uv.set(QUAD_CORNERS[corner], (face * 4 + corner) * 2);
  }
  return createMeshData({
    positions: base.positions.map(value => value * 2),
    faceOffsets: base.faceOffsets,
    cornerVertices: base.cornerVertices,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
}

const plainCube = () => meshFromGeometry(box(0, 1));

function gridMesh(columns, rows, heightOf = () => 0) {
  const positions = new Float32Array(columns * rows * 3);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) positions.set([column, row, heightOf(column, row)], (row * columns + column) * 3);
  }
  const corners = [];
  for (let row = 0; row + 1 < rows; row++) {
    for (let column = 0; column + 1 < columns; column++) {
      const first = row * columns + column;
      corners.push(first, first + 1, first + columns + 1, first + columns);
    }
  }
  const faceCount = corners.length / 4;
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from({ length: faceCount + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(corners),
  });
}

// A closed torus grid: every vertex has four quads. Vertex (i, j) is index j * columns + i.
function torusMesh(columns, rows) {
  const positions = new Float32Array(columns * rows * 3);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const ring = 2 + 0.7 * Math.cos((2 * Math.PI * row) / rows);
      const angle = (2 * Math.PI * column) / columns;
      positions.set([ring * Math.cos(angle), 0.7 * Math.sin((2 * Math.PI * row) / rows), ring * Math.sin(angle)], (row * columns + column) * 3);
    }
  }
  const corners = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const right = (column + 1) % columns;
      const up = (row + 1) % rows;
      corners.push(row * columns + column, row * columns + right, up * columns + right, up * columns + column);
    }
  }
  const faceCount = corners.length / 4;
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from({ length: faceCount + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(corners),
  });
}

function uvMesh(positions, faces, uv) {
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, ...faces.map((_, face) => faces.slice(0, face + 1).reduce((sum, corners) => sum + corners.length, 0))]),
    cornerVertices: Uint32Array.from(faces.flat()),
    attributes: { corner: { uv: { data: Float32Array.from(uv.flat()), size: 2 } } },
  });
}

const vertexAt = (mesh, vertex) => Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
const uvAt = (mesh, corner) => Array.from(mesh.attributes.corner.uv.data.subarray(corner * 2, corner * 2 + 2));

function assertClose(actual, expected, tolerance, label) {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= tolerance, `${label}: got ${actual}, want ${expected}`));
}

function digestOf(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.cornerVertices, mesh.attributes.corner.uv.data]) {
    hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  }
  return hash.digest('hex');
}

test('without the new options the result is the same bytes as subdivideMesh, pinned by a digest recorded before the change', () => {
  const plain = subdivideMesh(uvCube(), { levels: 2 });
  const wrapped = subdivideSmooth(uvCube(), { levels: 2 });
  assert.equal(digestOf(wrapped), digestOf(plain));
  assert.equal(digestOf(plain), 'a58c6d21151ce9c09f1f76af544e6f6acb8faa253a2946178cbc40c433579479');
});

test('the lazy loader hands back subdivideSmooth', async () => {
  const loaded = await loadSubdivisionLimit();
  assert.equal(loaded.subdivideSmooth, subdivideSmooth);
});

test('a cube corner of valence 3 lands at (n^2 v + 4 sum(e) + sum(f)) / (n (n + 5)) = 1/2 of its coordinate', () => {
  // Side-2 cube corner (1,1,1). Level 1: the corner is (5/9)(1,1,1), its three edge points are (3/4,3/4,0) and permutations
  // (sum (3/2,3/2,3/2)) and its three face points are (1,0,0) and permutations (sum (1,1,1)).
  // Limit: (9 * 5/9 + 4 * 3/2 + 1) / 24 = (5 + 6 + 1) / 24 = 1/2.
  const unlimited = subdivideMesh(uvCube(), { levels: 1 });
  const first = vertexAt(unlimited, 0);
  assertClose(first.map(Math.abs), [5 / 9, 5 / 9, 5 / 9], 1e-6, 'level 1 corner');
  const limited = subdivideSmooth(uvCube(), { levels: 1, limitSurface: true });
  for (let vertex = 0; vertex < 8; vertex++) assertClose(vertexAt(limited, vertex).map(Math.abs), [0.5, 0.5, 0.5], 1e-6, `corner ${vertex}`);
  const sign = vertexAt(uvCube(), 0).map(Math.sign);
  assertClose(vertexAt(limited, 0), sign.map(value => value * 0.5), 1e-6, 'the corner keeps its side of the cube');
});

test('the limit does not depend on the level it is taken at, and level 1 with the limit is near level 4 without it', () => {
  const atOne = subdivideSmooth(uvCube(), { levels: 1, limitSurface: true });
  const atTwo = subdivideSmooth(uvCube(), { levels: 2, limitSurface: true });
  for (let vertex = 0; vertex < 8; vertex++) assertClose(vertexAt(atTwo, vertex), vertexAt(atOne, vertex), 1e-6, `corner ${vertex}`);
  const deep = subdivideMesh(uvCube(), { levels: 4 });
  // The 26 vertices of level 1 keep their index at every later level, so they can be compared one to one.
  let worst = 0;
  for (let vertex = 0; vertex < 26; vertex++) {
    for (let axis = 0; axis < 3; axis++) worst = Math.max(worst, Math.abs(atOne.positions[vertex * 3 + axis] - deep.positions[vertex * 3 + axis]));
  }
  assert.ok(worst < 5e-3, `level 1 with limit is within 5e-3 of level 4 without it, measured ${worst}`);
  const withoutLimit = subdivideMesh(uvCube(), { levels: 1 });
  let plainWorst = 0;
  for (let vertex = 0; vertex < 26; vertex++) {
    for (let axis = 0; axis < 3; axis++) plainWorst = Math.max(plainWorst, Math.abs(withoutLimit.positions[vertex * 3 + axis] - deep.positions[vertex * 3 + axis]));
  }
  assert.ok(plainWorst > 10 * worst, `the limit is what brings level 1 close: ${plainWorst} against ${worst}`);
});

test('a flat grid stays flat and keeps its interior; its boundary follows the cubic B-spline limit (1, 4, 1) / 6', () => {
  const flat = subdivideSmooth(gridMesh(5, 3), { levels: 1, limitSurface: true });
  for (let vertex = 0; vertex < 15; vertex++) assertClose(vertexAt(flat, vertex), vertexAt(gridMesh(5, 3), vertex), 1e-6, `vertex ${vertex}`);
  for (let vertex = 0; vertex < flat.vertexCount; vertex++) assert.equal(flat.positions[vertex * 3 + 2], 0);
  // Heights along the bottom edge are 0, 1, 4, 9, 16, so the limit at i = 1, 2, 3 is (0+4+4)/6, (1+16+9)/6 and (4+36+16)/6.
  const bumpy = subdivideSmooth(gridMesh(5, 3, column => column * column), { levels: 1, limitSurface: true });
  assertClose(vertexAt(bumpy, 1), [1, 0, 4 / 3], 1e-6, 'i = 1');
  assertClose(vertexAt(bumpy, 2), [2, 0, 13 / 3], 1e-6, 'i = 2');
  assertClose(vertexAt(bumpy, 3), [3, 0, 28 / 3], 1e-6, 'i = 3');
  assertClose(vertexAt(bumpy, 0), [0, 0, 0], 1e-6, 'the grid corner stays');
  assertClose(vertexAt(bumpy, 4), [4, 0, 16], 1e-6, 'the other grid corner stays');
});

test('with boundarySmooth all a lone quad corner takes the curve limit (4v + a + b) / 6 = (1/6, 1/6)', () => {
  const quad = gridMesh(2, 2);
  assertClose(vertexAt(subdivideSmooth(quad, { levels: 1, limitSurface: true }), 0), [0, 0, 0], 1e-6, 'kept corner');
  const smoothed = subdivideSmooth(quad, { levels: 1, limitSurface: true, boundarySmooth: 'all' });
  assertClose(vertexAt(smoothed, 0), [1 / 6, 1 / 6, 0], 1e-6, 'smoothed corner');
});

test('a cube with every edge fully creased stays a cube with the limit, and a crease that is used up gives the smooth limit', () => {
  const sharp = subdivideSmooth(plainCube(), { levels: 2, limitSurface: true, crease: { all: true } });
  assert.deepEqual(meshBounds(sharp), meshBounds(plainCube()));
  for (let vertex = 0; vertex < sharp.vertexCount; vertex++) {
    const reach = Math.max(...vertexAt(sharp, vertex).map(Math.abs));
    assert.ok(Math.abs(reach - 0.5) < 1e-6, `vertex ${vertex} stays on a face of the cube`);
  }
  // A crease of 1 holds for one level and is spent after it, so the limit takes the smooth mask on that level-1 mesh: the
  // corner stays at 0.5 for level 1, its three edge points are (0.5,0.5,0) and permutations (sum (1,1,1)), its three face
  // points (0.5,0,0) and permutations (sum (0.5,0.5,0.5)), and (9 * 0.5 + 4 + 0.5) / 24 = 0.375.
  const spent = subdivideSmooth(plainCube(), { levels: 1, limitSurface: true, crease: { all: true }, sharpness: 1 });
  assertClose(vertexAt(spent, 0).map(Math.abs), [0.375, 0.375, 0.375], 1e-6, 'smooth mask on the held level');
  const held = subdivideSmooth(plainCube(), { levels: 1, limitSurface: true, crease: { all: true }, sharpness: 2 });
  assertClose(vertexAt(held, 0).map(Math.abs), [0.5, 0.5, 0.5], 1e-6, 'one level of crease left keeps the corner');
});

test('a creased edge loop takes the curve mask along the crease', () => {
  // A 3 x 3 grid of 2 x 2 quads, creased along its middle row (vertex 3, 4, 5), raised in the middle of that row.
  const mesh = gridMesh(3, 3, (column, row) => (row === 1 && column === 1 ? 1 : 0));
  const edgeMask = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const ends = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]].sort();
    if ((ends[0] === 3 && ends[1] === 4) || (ends[0] === 4 && ends[1] === 5)) edgeMask[edge] = 1;
  }
  const creased = createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: { edge: { crease: { data: Float32Array.from(edgeMask, value => value * 10), size: 1 } } },
  });
  const unlimited = subdivideMesh(creased, { levels: 1 });
  const limited = subdivideSmooth(creased, { levels: 1, limitSurface: true });
  // Level 1 puts vertex 4 on the crease at (6 * (1,1,1) + (0,1,0) + (2,1,0)) / 8 = (1,1,0.75); its crease neighbours are
  // the crease edge points, the midpoints (0.5,1,0.5) and (1.5,1,0.5). Limit: (4 * (1,1,0.75) + (0.5,1,0.5) + (1.5,1,0.5)) / 6.
  assertClose(vertexAt(unlimited, 4), [1, 1, 0.75], 1e-6, 'level 1 crease vertex');
  assertClose(vertexAt(limited, 4), [6 / 6, 6 / 6, (3 + 1) / 6], 1e-6, 'limit of the crease vertex');
});

test('a regular closed quad mesh lands on the bicubic B-spline surface of its control net to 1e-6', () => {
  const columns = 6;
  const rows = 5;
  const net = torusMesh(columns, rows);
  const point = (column, row) => {
    const index = (((row % rows) + rows) % rows) * columns + (((column % columns) + columns) % columns);
    return vertexAt(net, index);
  };
  const atKnot = { offsets: [-1, 0, 1], weights: [1 / 6, 4 / 6, 1 / 6] };
  const atHalf = { offsets: [-1, 0, 1, 2], weights: [1 / 48, 23 / 48, 23 / 48, 1 / 48] };
  const surface = (column, row, across, along) => {
    const sum = [0, 0, 0];
    across.offsets.forEach((columnOffset, first) => {
      along.offsets.forEach((rowOffset, second) => {
        const control = point(column + columnOffset, row + rowOffset);
        for (let axis = 0; axis < 3; axis++) sum[axis] += across.weights[first] * along.weights[second] * control[axis];
      });
    });
    return sum;
  };
  const limited = subdivideSmooth(net, { levels: 1, limitSurface: true });
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      assertClose(vertexAt(limited, row * columns + column), surface(column, row, atKnot, atKnot), 1e-6, `knot ${column},${row}`);
      const face = row * columns + column;
      assertClose(vertexAt(limited, net.vertexCount + net.edgeCount + face), surface(column, row, atHalf, atHalf), 1e-6, `face ${column},${row}`);
    }
  }
  for (let edge = 0; edge < net.edgeCount; edge++) {
    const first = net.edgeVertices[edge * 2];
    const second = net.edgeVertices[edge * 2 + 1];
    const [firstColumn, firstRow] = [first % columns, Math.floor(first / columns)];
    const [secondColumn, secondRow] = [second % columns, Math.floor(second / columns)];
    const alongColumns = firstRow === secondRow;
    const start = alongColumns ? ((firstColumn + 1) % columns === secondColumn ? firstColumn : secondColumn) : ((firstRow + 1) % rows === secondRow ? firstRow : secondRow);
    const expected = alongColumns ? surface(start, firstRow, atHalf, atKnot) : surface(firstColumn, start, atKnot, atHalf);
    assertClose(vertexAt(limited, net.vertexCount + edge), expected, 1e-6, `edge ${edge}`);
  }
});

test('uvSmooth on a lone quad: every mode keeps the corners except all, which pulls them in by 1/8', () => {
  const quad = uvMesh([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [[0, 1, 2, 3]], QUAD_CORNERS);
  const results = {};
  for (const uvSmooth of ['linear', 'keep_corners', 'keep_boundaries', 'all']) results[uvSmooth] = subdivideSmooth(quad, { uvSmooth });
  // Output corner 0 is the old corner 0 (0,0); output corner 1 is the midpoint of the bottom edge, corner 2 the face centre.
  for (const uvSmooth of ['linear', 'keep_corners', 'keep_boundaries']) {
    assertClose(uvAt(results[uvSmooth], 0), [0, 0], 1e-6, `${uvSmooth} corner`);
  }
  assertClose(uvAt(results.all, 0), [1 / 8, 1 / 8], 1e-6, 'all corner');
  assertClose(uvAt(results.all, 4), [7 / 8, 1 / 8], 1e-6, 'all, second old corner (6 * (1,0) + (0,0) + (1,1)) / 8');
  for (const uvSmooth of Object.keys(results)) {
    assertClose(uvAt(results[uvSmooth], 1), [0.5, 0], 1e-6, `${uvSmooth} edge point stays linear`);
    assertClose(uvAt(results[uvSmooth], 2), [0.5, 0.5], 1e-6, `${uvSmooth} face point`);
  }
});

test('on an island border keep_corners slides the points between corners, keep_boundaries holds them, all slides every one', () => {
  // Two quads side by side, the bottom middle point pulled down to v = -0.4 in uv only.
  const positions = [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0];
  const faces = [[0, 1, 4, 3], [1, 2, 5, 4]];
  const uvOf = { 0: [0, 0], 1: [1, -0.4], 2: [2, 0], 3: [0, 1], 4: [1, 1.4], 5: [2, 1] };
  const strip = uvMesh(positions, faces, faces.flat().map(vertex => uvOf[vertex]));
  const bottomMiddleCorner = 1;
  const cornerOfFirstQuad = 0;
  const corner = mode => subdivideSmooth(strip, { uvSmooth: mode });
  assertClose(uvAt(corner('linear'), bottomMiddleCorner * 4), [1, -0.4], 1e-6, 'linear');
  assertClose(uvAt(corner('keep_corners'), bottomMiddleCorner * 4), [1, -0.3], 1e-6, 'keep_corners: (6 * (1,-0.4) + (0,0) + (2,0)) / 8');
  assertClose(uvAt(corner('all'), bottomMiddleCorner * 4), [1, -0.3], 1e-6, 'all');
  assertClose(uvAt(corner('keep_boundaries'), bottomMiddleCorner * 4), [1, -0.4], 1e-6, 'keep_boundaries');
  assertClose(uvAt(corner('keep_corners'), cornerOfFirstQuad * 4), [0, 0], 1e-6, 'keep_corners holds the island corner');
  assertClose(uvAt(corner('all'), cornerOfFirstQuad * 4), [1 / 8, 0.075], 1e-6, 'all: (6 * (0,0) + (1,-0.4) + (0,1)) / 8');
  assertClose(uvAt(corner('keep_boundaries'), cornerOfFirstQuad * 4), [0, 0], 1e-6, 'keep_boundaries');
});

test('inside an island keep_boundaries smooths like keep_corners: the centre of a 2 x 2 grid goes to (1.1125, 1)', () => {
  const positions = [];
  const uvOf = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      positions.push(column, row, 0);
      uvOf.push(column === 1 && row === 1 ? [1.2, 1] : [column, row]);
    }
  }
  const faces = [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]];
  const mesh = uvMesh(positions, faces, faces.flat().map(vertex => uvOf[vertex]));
  // Face points (0.55,0.5), (1.55,0.5), (0.55,1.5), (1.55,1.5) average to (1.05, 1); the four edge midpoints to (1.1, 1).
  // Vertex rule for n = 4: (F + 2R + P) / 4 = ((1.05 + 2.2 + 1.2) / 4, 1).
  const centreCorner = faces[0].indexOf(4);
  for (const uvSmooth of ['keep_corners', 'keep_boundaries', 'all']) {
    assertClose(uvAt(subdivideSmooth(mesh, { uvSmooth }), centreCorner * 4), [1.1125, 1], 1e-6, uvSmooth);
  }
  assertClose(uvAt(subdivideSmooth(mesh, { uvSmooth: 'linear' }), centreCorner * 4), [1.2, 1], 1e-6, 'linear leaves the centre');
});

test('an island seam keeps its corners in keep_corners and keep_boundaries, and all pulls them in', () => {
  // Two quads share the 3D edge 1-2 but sit in separate uv squares, so the shared edge is a seam.
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0];
  const faces = [[0, 1, 2, 3], [1, 4, 5, 2]];
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1], [2, 0], [3, 0], [3, 1], [2, 1]];
  const mesh = uvMesh(positions, faces, uv);
  for (const uvSmooth of ['keep_corners', 'keep_boundaries']) {
    const refined = subdivideSmooth(mesh, { uvSmooth });
    for (let corner = 0; corner < 8; corner++) assertClose(uvAt(refined, corner * 4), uv[corner], 1e-6, `${uvSmooth} corner ${corner}`);
  }
  const pulled = subdivideSmooth(mesh, { uvSmooth: 'all' });
  assertClose(uvAt(pulled, 4 * 4), [2 + 1 / 8, 1 / 8], 1e-6, 'all: second island, corner (2,0)');
});

test('uvs stay inside [0,1] for every mode when the input is, on a closed cube with seams on every edge', () => {
  for (const uvSmooth of ['linear', 'keep_corners', 'keep_boundaries', 'all']) {
    const refined = subdivideSmooth(uvCube(), { levels: 3, uvSmooth, limitSurface: true });
    for (const value of refined.attributes.corner.uv.data) assert.ok(value >= -1e-6 && value <= 1 + 1e-6, `${uvSmooth}: ${value}`);
  }
});

test('keep_boundaries differs from keep_corners and all only where the border moves, so ignoring the option would fail', () => {
  const smoothed = subdivideSmooth(uvCube(), { levels: 2, uvSmooth: 'all' }).attributes.corner.uv.data;
  const kept = subdivideSmooth(uvCube(), { levels: 2, uvSmooth: 'keep_boundaries' }).attributes.corner.uv.data;
  const linear = subdivideSmooth(uvCube(), { levels: 2, uvSmooth: 'linear' }).attributes.corner.uv.data;
  assert.notDeepEqual(Array.from(kept), Array.from(smoothed));
  // Every cube face is its own square, so the borders hold and the inside of a regular grid smooths onto itself.
  assertClose(Array.from(kept), Array.from(linear), 1e-6, 'keep_boundaries on separate squares');
  assert.ok(Array.from(smoothed).some((value, index) => Math.abs(value - linear[index]) > 0.01), 'all moves the borders');
});

test('subdivideSmooth is deterministic, leaves its input alone and keeps geometry and uvs in step', () => {
  const input = uvCube();
  const positionsBefore = Array.from(input.positions);
  const uvBefore = Array.from(input.attributes.corner.uv.data);
  const options = { levels: 2, limitSurface: true, uvSmooth: 'keep_boundaries', crease: { angle: 30 }, sharpness: 3 };
  const first = subdivideSmooth(input, options);
  const second = subdivideSmooth(input, options);
  assert.equal(digestOf(first), digestOf(second));
  assert.deepEqual(Array.from(input.positions), positionsBefore);
  assert.deepEqual(Array.from(input.attributes.corner.uv.data), uvBefore);
  assert.equal(input.attributes.edge.crease, undefined, 'a crease rule is not written into the input');
  assert.equal(first.attributes.corner.uv.data.length, first.cornerCount * 2);
});

test('bad option values are refused and the message says what to pass', () => {
  const mesh = plainCube();
  assert.throws(() => subdivideSmooth(mesh, { limitSurface: 'yes' }), /limitSurface was yes; pass true or false/);
  assert.throws(() => subdivideSmooth(mesh, { uvSmooth: 'none' }), /uvSmooth was none; pass one of linear, keep_corners, keep_boundaries, all/);
  assert.throws(() => subdivideSmooth(mesh, { limitSurface: true, mode: 'simple' }), /pass mode catmull_clark or limitSurface false/);
  assert.throws(() => subdivideSmooth(mesh, { levels: 9 }), /levels was 9; pass a whole number from 1 to 4/);
  assert.throws(() => subdivideSmooth(mesh, 'x'), /options must be an object/);
});

test('a crease just under a whole number is spent at the limit, not rounded up to the next level', () => {
  const nearlyTwo = subdivideSmooth(plainCube(), { levels: 1, limitSurface: true, crease: { all: true }, sharpness: 1.999999999 });
  assertClose(Array.from(nearlyTwo.positions.slice(0, 3), Math.abs), [0.375, 0.375, 0.375], 1e-6, 'under 2 takes the smooth mask');
  const exactlyTwo = subdivideSmooth(plainCube(), { levels: 1, limitSurface: true, crease: { all: true }, sharpness: 2 });
  assertClose(Array.from(exactlyTwo.positions.slice(0, 3), Math.abs), [0.5, 0.5, 0.5], 1e-6, 'exactly 2 keeps the corner');
});

test('a vertex of valence 2 between two quads that share two edges reaches the limit 3/7 at every level', () => {
  // Vertex 0 has edge neighbours 1 and 2 and the diagonal neighbours 3 and 4: level 1 puts it at (0.5, 0.5, 0), the
  // limit is (4 v + 4 sum(e) + sum(f)) / 14 on the refined ring, and eight further levels of plain subdivision settle at 0.42859.
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0.5, 1, 1, -0.5]);
  const folded = createMeshData({ positions, faceOffsets: Uint32Array.from([0, 4, 8]), cornerVertices: Uint32Array.from([0, 1, 3, 2, 0, 2, 4, 1]) });
  for (const levels of [1, 2]) {
    const limited = subdivideSmooth(folded, { levels, limitSurface: true });
    assertClose(vertexAt(limited, 0), [3 / 7, 3 / 7, 0], 1e-6, `limit at level ${levels}`);
  }
  const deep = subdivideMesh(subdivideMesh(folded, { levels: 4 }), { levels: 3 });
  assertClose(vertexAt(deep, 0), [3 / 7, 3 / 7, 0], 1e-3, 'plain subdivision converges to the same point');
});
