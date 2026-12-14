import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, TAG_PREFIX } from '../src/mesh-data.js';
import { lintMesh } from '../src/mesh-lint.js';
import { loadSolidifyComplex } from '../src/mesh.js';
import { normalizeMeshEdits } from '../src/mesh-recipe.js';
import { solidifyMesh } from '../src/mesh-stack.js';
import { MATERIAL_SLOT_ATTRIBUTE } from '../src/mesh-operations.js';
import { signedVolume } from '../src/mesh-surface-distance.js';
import { solidifyMeshComplex, solveShellOffset, DEFAULT_MAX_REACH } from '../src/mesh-solidify-complex.js';
import { assertNoCoincidentFaces, measureShellOverlap } from '../src/mesh-solidify-checks.js';
import { cornerFaces, UnionFind } from '../src/mesh-topology.js';

// Issue 3752: solidify complex mode keeps the wall thickness at sharp corners and closes edges shared by three or more faces.
function makeMesh(points, faces, attributes) {
  const offsets = [0];
  for (const face of faces) offsets.push(offsets[offsets.length - 1] + face.length);
  return createMeshData({
    positions: Float32Array.from(points.flat()), faceOffsets: Uint32Array.from(offsets), cornerVertices: Uint32Array.from(faces.flat()), attributes,
  });
}

const problemKinds = mesh => lintMesh(mesh, { topology: false }).problems.map(problem => problem.kind);
const solve = (mesh, options) => solidifyMeshComplex(mesh, { thickness: 0.25, ...options });

// Two sheets along the y axis; sheet A lies in z = 0 toward +x (normal +z), sheet B turns up from A by `degrees`.
function fold(degrees) {
  const angle = degrees * Math.PI / 180;
  const along = [Math.cos(angle), 0, Math.sin(angle)];
  return makeMesh([[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [along[0], 1, along[2]], [along[0], 0, along[2]]], [[0, 3, 2, 1], [0, 1, 4, 5]]);
}

// Three sheets meeting on the edge from (0,0,0) to (0,0,1): left and right halves of a floor, and a wall rising from it.
function tSheet(reversed = []) {
  const faces = [[0, 1, 2, 3], [1, 0, 5, 4], [0, 1, 6, 7]].map((face, index) => (reversed.includes(index) ? [...face].reverse() : face));
  return makeMesh([[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0], [-1, 0, 1], [-1, 0, 0], [0, 1, 1], [0, 1, 0]], faces);
}

function cube() {
  const points = [];
  for (const z of [-1, 1]) for (const y of [-1, 1]) for (const x of [-1, 1]) points.push([x, y, z]);
  return makeMesh(points, [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]);
}

const point = (mesh, vertex) => Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
const dotProduct = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];

/** The inner-shell vertex a face copy puts at one of the source mesh's vertices. */
function innerPoint(result, source, face, vertex) {
  const innerFace = source.faceCount + face;
  const corners = Array.from(source.cornerVertices.subarray(source.faceOffsets[face], source.faceOffsets[face + 1])).reverse();
  return point(result, result.cornerVertices[result.faceOffsets[innerFace] + corners.indexOf(vertex)]);
}

test('simple solidify stays byte for byte what it was', () => {
  const points = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) points.push([column * 2, row * 2, 0]);
  const faces = [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]];
  const result = solidifyMesh(makeMesh(points, faces), { thickness: 1 });
  const text = JSON.stringify([
    Array.from(result.positions), Array.from(result.faceOffsets), Array.from(result.cornerVertices),
    Object.fromEntries(Object.entries(result.attributes.face).map(([name, attribute]) => [name, Array.from(attribute.data)])),
  ]);
  assert.equal(createHash('sha256').update(text).digest('hex'), '2f02b889f32cf3d628d864e51078808169da62da086a7c63ddb8a1095096faec');
});

test('a corner of three planes moves exactly thickness along (1,1,1)', () => {
  const { offset, clamped } = solveShellOffset([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0.5, 0.5, 0.5]);
  assert.deepEqual(offset, [0.5, 0.5, 0.5]);
  assert.equal(clamped, false);
  const source = cube();
  const result = solve(source, { thickness: 0.5 }).mesh;
  assert.deepEqual(innerPoint(result, source, 0, 0), [-0.5, -0.5, -0.5]);
  assert.deepEqual(innerPoint(result, source, 3, 7), [0.5, 0.5, 0.5]);
});

test('a closed cube becomes two closed shells with the hand-computed volume', () => {
  const { mesh, report } = solve(cube(), { thickness: 0.5 });
  assert.deepEqual(problemKinds(mesh), []);
  assert.equal(mesh.vertexCount, 16);
  assert.equal(mesh.faceCount, 12);
  assert.ok(Math.abs(signedVolume(mesh) - 7) < 1e-12);
  assert.equal(report.boundaryEdges, 0);
});

test('a 90 degree fold keeps the requested thickness against both faces', () => {
  const angle = 0.3;
  const normals = [[Math.cos(angle), Math.sin(angle), 0], [-Math.sin(angle), Math.cos(angle), 0]];
  const { offset } = solveShellOffset(normals, [0.25, 0.25]);
  for (const normal of normals) assert.ok(Math.abs(dotProduct(normal, offset) - 0.25) < 1e-9);

  const source = fold(90);
  const { mesh } = solve(source, { offset: -1 });
  const shell = innerPoint(mesh, source, 0, 0);
  assert.ok(Math.abs(-shell[2] - 0.25) < 1e-9, `wall on sheet A is ${-shell[2]}`);
  assert.ok(Math.abs(-shell[0] - 0.25) < 1e-9, `wall on sheet B is ${-shell[0]}`);
  assert.deepEqual(problemKinds(solve(source, { offset: 0 }).mesh), []);
});

test('thickness modes differ at a corner: fixed shrinks the wall, even and constraints keep it', () => {
  const source = fold(90);
  const wallB = mode => -innerPoint(solve(source, { thicknessMode: mode }).mesh, source, 0, 0)[0];
  assert.ok(Math.abs(wallB('fixed') - 0.25 * Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(wallB('even') - 0.25) < 1e-6);
  assert.ok(Math.abs(wallB('constraints') - 0.25) < 1e-9);
});

test('constraints keep the wall on a lopsided corner where even does not', () => {
  const lopsided = makeMesh([[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [0, Math.cos(Math.PI / 6), 0.5]], [[0, 3, 2, 1], [0, 1, 4]]);
  const wallOnB = mode => -innerPoint(solve(lopsided, { thicknessMode: mode }).mesh, lopsided, 1, 0)[0];
  assert.ok(Math.abs(wallOnB('constraints') - 0.25) < 1e-9);
  assert.ok(Math.abs(wallOnB('even') - 0.25) > 0.05);
});

test('a 30 degree fold reaches the clamp at maxReach times the wall', () => {
  const normals = [[0, 0, 1], [Math.sin(Math.PI / 6), 0, -Math.cos(Math.PI / 6)]];
  const free = solveShellOffset(normals, [0.25, 0.25], 100);
  assert.ok(Math.abs(Math.hypot(...free.offset) - 0.25 / Math.sin(Math.PI / 12)) < 1e-9);
  assert.equal(free.clamped, false);
  const clamped = solveShellOffset(normals, [0.25, 0.25]);
  assert.equal(DEFAULT_MAX_REACH, 3);
  assert.equal(clamped.clamped, true);
  assert.ok(Math.abs(Math.hypot(...clamped.offset) - 0.75) < 1e-12);

  const source = fold(30);
  const result = solve(source, { offset: -1 });
  assert.equal(result.report.clampedVertices, 2);
  assert.ok(Math.abs(Math.hypot(...innerPoint(result.mesh, source, 0, 0)) - 0.75) < 1e-6);
  const loose = solve(source, { offset: -1, maxReach: 10 });
  assert.equal(loose.report.clampedVertices, 0);
  assert.ok(Math.abs(Math.hypot(...innerPoint(loose.mesh, source, 0, 0)) - 0.25 / Math.sin(Math.PI / 12)) < 1e-6);
});

test('more than three planes use least squares and a singular set stays finite', () => {
  const slope = Math.SQRT1_2;
  const pyramid = solveShellOffset([[slope, 0, slope], [-slope, 0, slope], [0, slope, slope], [0, -slope, slope]], [1, 1, 1, 1], 100);
  assert.ok(Math.abs(pyramid.offset[2] - Math.SQRT2) < 1e-9);
  assert.ok(Math.abs(pyramid.offset[0]) < 1e-9 && Math.abs(pyramid.offset[1]) < 1e-9);
  const around = [0, 1, 2].map(index => [Math.cos(index * 2 * Math.PI / 3), Math.sin(index * 2 * Math.PI / 3), 0]);
  assert.ok(solveShellOffset(around, [1, 1, 1]).offset.every(Number.isFinite));
  assert.ok(solveShellOffset([[0, 0, 1], [0, 0, -1]], [1, 1]).offset.every(Number.isFinite));
  assert.deepEqual(solveShellOffset([], []).offset, [0, 0, 0]);
});

test('a T sheet becomes a closed, consistently wound solid with nothing inside', () => {
  const { mesh, report } = solve(tSheet(), { thickness: 0.2, offset: 0 });
  assert.deepEqual(problemKinds(mesh), []);
  assert.equal(mesh.vertexCount, 18);
  assert.equal(mesh.faceCount, 17);
  assert.deepEqual(report, { degenerateFaces: 0, boundaryEdges: 9, nonManifoldEdges: 1, clampedVertices: 0, capFaces: 2, unclosedRimEdges: 0 });
  // A floor 2 x 0.2 plus a wall 0.2 wide rising 0.9 above it, each 1 long.
  assert.ok(Math.abs(signedVolume(mesh) - (0.4 + 0.18)) < 1e-6, `volume ${signedVolume(mesh)}`);
});

test('a T sheet is solid whichever way its faces wind', () => {
  for (const reversed of [[], [0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]]) {
    const { mesh } = solve(tSheet(reversed), { thickness: 0.2, offset: 0 });
    assert.deepEqual(problemKinds(mesh), [], `reversed ${reversed}`);
    assert.ok(Math.abs(signedVolume(mesh) - 0.58) < 1e-6, `reversed ${reversed}`);
  }
});

test('simple mode leaves the T sheet with non-manifold edges that complex mode closes', () => {
  assert.ok(problemKinds(solidifyMesh(tSheet(), { thickness: 0.2, offset: 0 })).includes('non-manifold-edge'));
});

test('an open grid matches simple mode volume', () => {
  const points = [];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) points.push([column, row, 0.05 * (column * column + row * row)]);
  const faces = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) faces.push([row * 4 + column, row * 4 + column + 1, row * 4 + column + 5, row * 4 + column + 4]);
  const grid = makeMesh(points, faces);
  const simple = signedVolume(solidifyMesh(grid, { thickness: 0.1 }));
  const complex = solve(grid, { thickness: 0.1 }).mesh;
  assert.deepEqual(problemKinds(complex), []);
  assert.ok(Math.abs(signedVolume(complex) - simple) / simple < 0.02, `${signedVolume(complex)} against ${simple}`);
  const flat = makeMesh(points.map(([x, y]) => [x, y, 0]), faces);
  assert.ok(Math.abs(signedVolume(solve(flat, { thickness: 0.1 }).mesh) - 0.9) < 1e-6);
});

test('the same input gives the same bytes', () => {
  const digest = () => {
    const { mesh, report } = solve(tSheet(), { thickness: 0.2, offset: 0 });
    return createHash('sha256').update(JSON.stringify([Array.from(mesh.positions), Array.from(mesh.cornerVertices), report])).digest('hex');
  };
  assert.equal(digest(), digest());
});

test('material slots, uvs and tags follow the faces the way simple mode does', () => {
  const source = makeMesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]], {
    face: { [MATERIAL_SLOT_ATTRIBUTE]: { data: Uint8Array.from([2]), size: 1 }, [`${TAG_PREFIX}top`]: { data: Uint8Array.from([1]), size: 1 } },
    corner: { uv: { data: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), size: 2 } },
  });
  const { mesh } = solve(source, { materialOffset: 1, rimMaterialOffset: 3 });
  assert.deepEqual(Array.from(mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE].data), [2, 3, 5, 5, 5, 5]);
  assert.deepEqual(Array.from(mesh.attributes.face[`${TAG_PREFIX}top`].data), [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(mesh.attributes.face[`${TAG_PREFIX}solidify.inner`].data), [0, 1, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(mesh.attributes.face[`${TAG_PREFIX}solidify.rim`].data), [0, 0, 1, 1, 1, 1]);
  assert.deepEqual(Array.from(mesh.attributes.corner.uv.data.subarray(0, 8)), [0, 0, 1, 0, 1, 1, 0, 1]);
  assert.deepEqual(Array.from(mesh.attributes.corner.uv.data.subarray(8, 16)), [0, 1, 1, 1, 1, 0, 0, 0]);
  assert.equal(solve(source, { rim: false }).mesh.faceCount, 2);
});

test('a vertex group scales the wall between groupFactor and 1', () => {
  const source = makeMesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]], {
    point: { 'group:mask': { data: Float32Array.from([0, 1, 0, 1]), size: 1 } },
  });
  const { mesh } = solve(source, { thickness: 1, group: 'mask', groupFactor: 0.25 });
  const depth = vertex => -innerPoint(mesh, source, 0, vertex)[2];
  assert.deepEqual([0, 1, 2, 3].map(depth), [0.25, 1, 0.25, 1]);
});

test('degenerate faces are counted, not turned into NaN', () => {
  const source = makeMesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 0], [3, 0, 0]], [[0, 1, 2, 3], [1, 4, 5]]);
  const { mesh, report } = solve(source, {});
  assert.equal(report.degenerateFaces, 1);
  assert.ok(mesh.positions.every(Number.isFinite));
});

test('bad input is refused with a message that says what to pass', () => {
  const source = fold(90);
  for (const thickness of [0, -1, NaN, Infinity, undefined, '0.1']) assert.throws(() => solidifyMeshComplex(source, { thickness }), /thickness must be a finite number above 0/);
  assert.throws(() => solve(source, { offset: 2 }), /offset must be a number from -1 to 1/);
  assert.throws(() => solve(source, { thicknessMode: 'wide' }), /thicknessMode must be one of fixed, even, constraints/);
  assert.throws(() => solve(source, { maxReach: 0.5 }), /maxReach must be a number from 1 to 100/);
  assert.throws(() => solve(source, { mode: 'simple' }), /runs mode "complex"/);
  assert.throws(() => solve(source, { maxFaces: 3 }), /over the limit/);
  assert.throws(() => solve(source, { group: 'missing' }), /Unknown vertex group missing/);
  const broken = { ...source, positions: Float32Array.from([NaN, ...source.positions.subarray(1)]) };
  assert.throws(() => solve(broken, {}), /finite positions/);
});

test('the recipe accepts complex solidify via the lazy hook and rejects unknown modes (#4167)', async () => {
  assert.throws(() => normalizeMeshEdits([{ op: 'solidify', thickness: 0.1, mode: 'wide' }]), /mode/);
  const normalized = normalizeMeshEdits([{ op: 'solidify', thickness: 0.1, mode: 'complex', thicknessMode: 'even', maxReach: 4 }]);
  assert.equal(normalized[0].mode, 'complex');
  assert.equal(normalized[0].thicknessMode, 'even');
  assert.equal(normalized[0].maxReach, 4);
  const module = await loadSolidifyComplex();
  assert.equal(module.solidifyMeshComplex, solidifyMeshComplex);
});

// A flat floor of size by size quads in y = 0 with a wall quad standing on the edge between two floor vertices.
function floorWithWall(size, [fromX, fromZ], [toX, toZ]) {
  const points = [];
  const faces = [];
  const id = (x, z) => z * (size + 1) + x;
  for (let z = 0; z <= size; z++) for (let x = 0; x <= size; x++) points.push([x, 0, z]);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) faces.push([id(x, z), id(x, z + 1), id(x + 1, z + 1), id(x + 1, z)]);
  const top = points.length;
  points.push([fromX, 1, fromZ], [toX, 1, toZ]);
  faces.push([id(fromX, fromZ), id(toX, toZ), top + 1, top]);
  return makeMesh(points, faces);
}

function assertSolid(mesh, expectedVolume, label) {
  assert.deepEqual(problemKinds(mesh), [], label);
  assert.ok(Math.abs(signedVolume(mesh) - expectedVolume) < 1e-6, `${label}: volume ${signedVolume(mesh)} against ${expectedVolume}`);
}

test('a wall that stands on an edge ending at an interior vertex gives a closed solid with the hand volume', () => {
  // Floor area times 0.1 plus the wall of area 1 times 0.1; with offset -1 the slabs grow away from each other and do not overlap.
  const cases = [
    ['2 by 2 floor, wall from the centre to the border', floorWithWall(2, [1, 1], [2, 1]), 0.5],
    ['3 by 3 floor, wall between two interior vertices', floorWithWall(3, [1, 1], [2, 1]), 1],
    ['3 by 3 floor, wall from the border to an interior vertex', floorWithWall(3, [0, 1], [1, 1]), 1],
    ['3 by 3 floor, wall from an interior vertex to the border', floorWithWall(3, [2, 1], [3, 1]), 1],
  ];
  for (const [label, source, volume] of cases) {
    const { mesh, report } = solidifyMeshComplex(source, { thickness: 0.1 });
    assert.equal(report.unclosedRimEdges, 0, label);
    assertSolid(mesh, volume, label);
  }
  const wall = solidifyMeshComplex(floorWithWall(3, [0, 1], [3, 1]), { thickness: 0.1 }).mesh;
  assertSolid(wall, 0.9 + 0.3, 'wall from border to border');
});

test('a wall on one spoke of a closed fan of triangles gives a closed solid', () => {
  const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0.5, 0, 1]];
  const faces = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1], [0, 1, 5]];
  // Floor area 2 and wall area 0.5, each 0.1 thick, so 0.25 (the oblique border edges of the diamond add a sliver of 0.003).
  const { mesh } = solidifyMeshComplex(makeMesh(points, faces), { thickness: 0.1 });
  assert.deepEqual(problemKinds(mesh), []);
  assert.ok(Math.abs(signedVolume(mesh) - 0.25) < 0.005, `volume ${signedVolume(mesh)}`);
});

test('a wall on one spoke of a square fan with straight borders has the exact hand volume', () => {
  const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const points = [[0, 0, 0], ...ring.map(([x, y]) => [x, y, 0]), [0.5, 0, 1]];
  const faces = ring.map((_, index) => [0, index + 1, ((index + 1) % ring.length) + 1]);
  faces.push([0, 1, 9]);
  // Floor 2 by 2 is 4 and the wall 0.5, each 0.1 thick.
  assertSolid(solidifyMeshComplex(makeMesh(points, faces), { thickness: 0.1 }).mesh, 0.45, 'square fan with a wall');
});

test('a wall that ends inside the floor is centred without a gap or a fold', () => {
  const { mesh } = solidifyMeshComplex(floorWithWall(2, [1, 1], [2, 1]), { thickness: 0.1, offset: 0 });
  assert.deepEqual(problemKinds(mesh), []);
  assert.equal(lintMesh(mesh, { topology: false }).parts.count, 1);
});

function randomUnit(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

test('120 seeded flat grids with one extra triangle on an edge all give a clean closed solid', () => {
  for (let seed = 1; seed <= 120; seed++) {
    const next = randomUnit(seed);
    const points = [];
    const faces = [];
    for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) points.push([x, y, 0]);
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        const corner = y * 3 + x;
        faces.push([corner, corner + 1, corner + 4], [corner, corner + 4, corner + 3]);
      }
    }
    const base = faces[Math.floor(next() * faces.length)];
    const edge = next() < 0.5 ? [base[0], base[1]] : [base[1], base[2]];
    points.push([next() * 2, next() * 2, 0.3 + next()]);
    faces.push(next() < 0.5 ? [edge[0], edge[1], points.length - 1] : [edge[1], edge[0], points.length - 1]);
    for (const offset of [0, -1]) {
      const { mesh } = solidifyMeshComplex(makeMesh(points, faces), { thickness: 0.02, offset });
      assert.deepEqual(problemKinds(mesh), [], `seed ${seed} offset ${offset}`);
      assert.ok(signedVolume(mesh) > 0, `seed ${seed} offset ${offset}`);
    }
  }
});

test('faces on the same points are refused with both face numbers, whatever their winding', () => {
  const square = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const meshes = [
    makeMesh(square, [[0, 1, 2, 3], [3, 2, 1, 0]]),
    makeMesh(square, [[0, 1, 2, 3], [0, 1, 2, 3]]),
    makeMesh([...square, ...square], [[0, 1, 2, 3], [7, 6, 5, 4]]),
  ];
  for (const source of meshes) {
    for (const offset of [-1, 0, 1]) assert.throws(() => solve(source, { offset }), /faces 0 and 1 on the same points.*Delete one of them, or weld the mesh and remove doubles/);
  }
  const apart = makeMesh([...square, ...square.map(([x, y]) => [x, y, 0.5])], [[0, 1, 2, 3], [4, 5, 6, 7]]);
  assert.doesNotThrow(() => solve(apart, {}));
});

// A channel of the given width: a floor and two walls, wound so that offset -1 grows into the channel.
function channel(width) {
  const points = [[0, 0, 0], [0, 1, 0], [width, 1, 0], [width, 0, 0], [0, 0, 1], [0, 1, 1], [width, 0, 1], [width, 1, 1]];
  return makeMesh(points, [[0, 3, 2, 1], [0, 1, 5, 4], [3, 6, 7, 2]].map(face => [...face].reverse()));
}

test('a thickness larger than the gap of a channel is reported, a wide channel is not', () => {
  const tight = solidifyMeshComplex(channel(0.2), { thickness: 0.5 });
  assert.equal(tight.report.thicknessExceedsGap, true);
  assert.equal(tight.report.overlappingVertices, 8);
  assert.ok(Math.abs(tight.report.smallestGap - 0.2) < 1e-6, `gap ${tight.report.smallestGap}`);
  const wide = solidifyMeshComplex(channel(2), { thickness: 0.5 });
  assert.equal(wide.report.thicknessExceedsGap, undefined);
  assert.equal(solidifyMeshComplex(fold(90), { thickness: 0.25 }).report.thicknessExceedsGap, undefined);
});

test('an option with a misspelt name is refused with the list of valid names', () => {
  assert.throws(() => solve(fold(90), { thicknes: 0.1 }), /does not know the option "thicknes".*Valid options: mode, thickness, offset, thicknessMode/);
});

// A flat triangulated grid with extra triangles that stand on random floor edges, from a seeded generator.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function gridWithStandingTriangles(seed, triangleCount) {
  const random = seededRandom(seed);
  const size = 2 + (seed % 2);
  const points = [];
  const faces = [];
  for (let y = 0; y <= size; y++) for (let x = 0; x <= size; x++) points.push([x, y, 0]);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const corner = y * (size + 1) + x;
      faces.push([corner, corner + 1, corner + size + 2], [corner, corner + size + 2, corner + size + 1]);
    }
  }
  const floorFaces = faces.length;
  for (let index = 0; index < triangleCount; index++) {
    const floor = faces[Math.floor(random() * floorFaces)];
    const edge = random() < 0.5 ? [floor[0], floor[1]] : [floor[1], floor[2]];
    points.push([random() * size, random() * size, 0.3 + random()]);
    faces.push(random() < 0.5 ? [edge[0], edge[1], points.length - 1] : [edge[1], edge[0], points.length - 1]);
  }
  return makeMesh(points, faces);
}

function assertSoundSolid(mesh, label) {
  const uses = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const from = mesh.cornerVertices[corner];
      const to = mesh.cornerVertices[corner + 1 === end ? start : corner + 1];
      const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
      uses.set(key, (uses.get(key) ?? 0) + (from < to ? 1 : 1024));
    }
  }
  for (const [key, total] of uses) assert.equal(total, 1025, `${label}: edge ${key} is not used once in each direction`);
  assert.deepEqual(problemKinds(mesh), [], label);
  assert.deepEqual(verticesWithSeveralFans(mesh), [], `${label}: a vertex joins two separate fans of faces`);
}

/** Vertices whose faces split into more than one group when faces count as linked by a shared edge at that vertex. */
function verticesWithSeveralFans(mesh) {
  const fans = new UnionFind(mesh.cornerCount);
  const faceOfCorner = cornerFaces(mesh);
  const nextOf = corner => (corner + 1 === mesh.faceOffsets[faceOfCorner[corner] + 1] ? mesh.faceOffsets[faceOfCorner[corner]] : corner + 1);
  const firstUse = new Map();
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const next = nextOf(corner);
    const key = [mesh.cornerVertices[corner], mesh.cornerVertices[next]].sort((first, second) => first - second).join(':');
    if (!firstUse.has(key)) {
      firstUse.set(key, corner);
      continue;
    }
    fans.union(firstUse.get(key), next);
    fans.union(nextOf(firstUse.get(key)), corner);
  }
  const rootsOfVertex = new Map();
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const roots = rootsOfVertex.get(mesh.cornerVertices[corner]) ?? new Set();
    roots.add(fans.find(corner));
    rootsOfVertex.set(mesh.cornerVertices[corner], roots);
  }
  return [...rootsOfVertex].filter(([, roots]) => roots.size > 1).map(([vertex]) => vertex);
}

const REFUSAL = /cannot build a closed solid at source edge \d+-\d+: an edge there has 2 forward and 2 backward faces.*set offset to 0, lower thickness, or separate the walls/;

test('two walls that meet at one floor vertex weld their shell vertices and build a clean solid', () => {
  for (const seed of [5036, 5074]) {
    const { mesh: solid } = solidifyMeshComplex(gridWithStandingTriangles(seed, 2), { thickness: 0.02, offset: -1 });
    assertSoundSolid(solid, `seed ${seed} offset -1`);
    assert.ok(signedVolume(solid) > 0);
  }
});

test('two narrow walls on one floor edge are refused with the edge named, never returned as a bad solid', () => {
  for (const [seed, offsets] of [[5020, [-1, 1]], [5126, [-1, 1]], [5127, [-1, 0, 1]]]) {
    for (const offset of offsets) {
      assert.throws(() => solidifyMeshComplex(gridWithStandingTriangles(seed, 2), { thickness: 0.02, offset }), REFUSAL, `seed ${seed} offset ${offset}`);
    }
  }
  assertSoundSolid(solidifyMeshComplex(gridWithStandingTriangles(5020, 2), { thickness: 0.02, offset: 0 }).mesh, 'seed 5020 offset 0');
});

test('130 random grids with two standing triangles at three offsets are clean or refused, and at most 10 of 390 are refused', () => {
  let refused = 0;
  for (let seed = 5001; seed <= 5130; seed++) {
    for (const offset of [0, -1, 1]) {
      try {
        assertSoundSolid(solidifyMeshComplex(gridWithStandingTriangles(seed, 2), { thickness: 0.02, offset }).mesh, `seed ${seed} offset ${offset}`);
      } catch (error) {
        if (!REFUSAL.test(error.message)) throw error;
        refused++;
      }
    }
  }
  assert.ok(refused <= 10, `${refused} refused`);
});

// Review of #4086: cases found by reading the code, each pinned by a hand-computed result.
test('a concave face is read at the shared edge, so its neighbour joins the side that faces it', () => {
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [-1, 1, 0], [-1, 3, 0], [-2, 3, 0], [-2, -1, 0]];
  const source = makeMesh(points, [[0, 1, 2, 3], [1, 0, 4, 5, 6, 7]]);
  const { mesh } = solve(source, { thickness: 0.2, offset: 0 });
  assertSoundSolid(mesh, 'concave pair');
  // The faces cover 1 + 5 square units and lie side by side, so the slab is 6 x 0.2.
  assert.ok(Math.abs(signedVolume(mesh) - 1.2) < 1e-6, `volume ${signedVolume(mesh)}`);
});

test('two quads that touch at one vertex stay two separate fans after a zero-weight edge forces the weld', () => {
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, -1, 0], [-1, -1, 0], [-1, 0, 0]];
  const weights = [1, 0, 0, 1, 1, 1, 1];
  const source = makeMesh(points, [[0, 1, 2, 3], [0, 6, 5, 4]], { point: { 'group:mask': { data: Float32Array.from(weights), size: 1 } } });
  const { mesh } = solve(source, { thickness: 0.2, offset: 0, group: 'mask', groupFactor: 0 });
  assertSoundSolid(mesh, 'touching quads');
  // The first quad tapers from 0.2 at x = 0 to nothing at x = 1 (volume 0.1), the second is 0.2 thick (volume 0.2).
  assert.ok(Math.abs(signedVolume(mesh) - 0.3) < 1e-6, `volume ${signedVolume(mesh)}`);
});

test('a vertex group that is zero everywhere with groupFactor 0 is refused, and a taper to zero on one edge is not', () => {
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const grouped = weights => makeMesh(points, [[0, 1, 2, 3]], { point: { 'group:mask': { data: Float32Array.from(weights), size: 1 } } });
  assert.throws(() => solve(grouped([0, 0, 0, 0]), { offset: 0, group: 'mask' }), /two faces on the same points.*no thickness.*raise groupFactor/);
  const { mesh } = solve(grouped([0, 0, 1, 1]), { thickness: 0.2, offset: 0, group: 'mask' });
  assertSoundSolid(mesh, 'taper');
  assert.ok(Math.abs(signedVolume(mesh) - 0.1) < 1e-6, `volume ${signedVolume(mesh)}`);
});

test('a unit square far from the origin gets the same wall as one at the origin', () => {
  const square = x => makeMesh([[x, 0, 0], [x + 1, 0, 0], [x + 1, 1, 0], [x, 1, 0]], [[0, 1, 2, 3]]);
  const far = solve(square(1_000_000), { thickness: 0.2, offset: 0 });
  assert.equal(far.report.degenerateFaces, 0);
  assert.deepEqual([...new Set(Array.from(far.mesh.positions).filter((_, index) => index % 3 === 2))].sort(), [-Math.fround(0.1), Math.fround(0.1)].sort());
});

test('the face limit counts the cap faces of a wall of three sheets', () => {
  assert.throws(() => solve(tSheet(), { thickness: 0.2, offset: 0, maxFaces: 15 }), /made 18 vertices and 17 faces, over the limit of 250000 vertices or 15 faces/);
  assert.equal(solve(tSheet(), { thickness: 0.2, offset: 0, maxFaces: 17 }).mesh.faceCount, 17);
});

test('faces closer than the tolerance are refused even when their points fall in different grid cells', () => {
  const layer = z => [[0, 0, z], [1, 0, z], [1, 1, z], [0, 1, z]];
  const source = makeMesh([...layer(7e-7), ...layer(7.2e-7)], [[0, 1, 2, 3], [4, 5, 6, 7]]);
  assert.throws(() => solve(source, { thickness: 0.25, offset: 0 }), /faces 0 and 1 on the same points/);
  const apart = makeMesh([...layer(0), ...layer(1e-3)], [[0, 1, 2, 3], [4, 5, 6, 7]]);
  assert.doesNotThrow(() => solve(apart, { thickness: 1e-4, offset: 0 }));
});

test('200 seeded positions of a pair closer than the tolerance are refused, a pair twice as far apart is not', () => {
  let state = 12345;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const layer = (x, y, z) => [[x, y, z], [x + 1, y, z], [x + 1, y + 1, z], [x, y + 1, z]];
  const diagonal = Math.hypot(1, 1, 0);
  for (let trial = 0; trial < 200; trial++) {
    const origin = [(next() - 0.5) * 2, (next() - 0.5) * 2, (next() - 0.5) * 2];
    const tolerance = 1e-6 * diagonal;
    const direction = [next() - 0.5, next() - 0.5, next() - 0.5];
    const length = Math.hypot(...direction);
    const move = distance => direction.map(value => value / length * distance);
    const pair = distance => makeMesh([...layer(...origin), ...layer(...origin.map((value, axis) => value + move(distance)[axis]))], [[0, 1, 2, 3], [4, 5, 6, 7]]);
    assert.throws(() => solve(pair(tolerance * 0.5), { offset: 0 }), /faces 0 and 1 on the same points/, `trial ${trial} at ${origin}`);
    assert.doesNotThrow(() => solve(pair(tolerance * 20), { thickness: 1e-6, offset: 0 }), `trial ${trial} at ${origin}`);
  }
});

test('the overlap check samples the shell vertices that move and says when it sampled', () => {
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, -0.125], [0, 1, -0.125], [1, 1, -0.125], [1, 0, -0.125]];
  const facing = makeMesh(points, [[0, 1, 2, 3], [4, 5, 6, 7]]);
  const sources = Uint32Array.from({ length: 16 }, (_, index) => index >> 1);
  const shifts = depth => Float64Array.from({ length: 48 }, (_, index) => (index % 6 === 5 ? (index < 24 ? -depth : depth) : 0));
  const all = measureShellOverlap(facing, sources, shifts(0.25), 8);
  assert.deepEqual([all.overlappingVertices, all.smallestGap, all.overlapSampled], [8, 0.125, undefined]);
  const half = measureShellOverlap(facing, sources, shifts(0.25), 4);
  assert.deepEqual([half.overlappingVertices, half.overlapSampled], [4, true]);
  assert.deepEqual(measureShellOverlap(facing, sources, shifts(0.01), 4), { overlapSampled: true });
  assert.deepEqual(measureShellOverlap(facing, sources, shifts(0.01), 8), {});
});

test('rim must be a boolean, and leaving it out keeps the rim', () => {
  const quad = makeMesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]]);
  assert.throws(() => solve(quad, { rim: 'false' }), /rim must be true or false, got "false"/);
  assert.equal(solve(quad, { rim: false }).mesh.faceCount, 2);
  assert.equal(solve(quad, { rim: undefined }).mesh.faceCount, 6);
});

test('a big n-gon with a neighbour on every edge reads its corners a linear number of times', () => {
  const sides = 3000;
  const points = [];
  for (let side = 0; side < sides; side++) points.push([Math.cos(side / sides * 2 * Math.PI), Math.sin(side / sides * 2 * Math.PI), 0]);
  for (const [x, y] of points.slice()) points.push([x * 1.5, y * 1.5, 0]);
  const faces = [Array.from({ length: sides }, (_, side) => side)];
  for (let side = 0; side < sides; side++) faces.push([(side + 1) % sides, side, sides + side, sides + (side + 1) % sides]);
  const source = makeMesh(points, faces);
  let reads = 0;
  const counted = new Proxy(source.cornerVertices, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  solidifyMeshComplex({ ...source, cornerVertices: counted }, { thickness: 0.01, offset: 0, rim: false });
  assert.ok(reads < source.cornerCount * 100, `${reads} reads for ${source.cornerCount} corners`);
});

test('two large faces on the same points are found in linear time, whichever way they wind', () => {
  const corners = 60_000;
  const points = Array.from({ length: corners }, (_, index) => [Math.cos(2 * Math.PI * index / corners), Math.sin(2 * Math.PI * index / corners), 0]);
  const forward = Array.from({ length: corners }, (_, index) => index);
  const source = makeMesh(points, [forward, [...forward].reverse()]);
  const started = performance.now();
  assert.throws(() => assertNoCoincidentFaces(source), /faces 0 and 1 on the same points/);
  // About 0.5 s here; checking every pair of corners takes about 50 s.
  assert.ok(performance.now() - started < 20_000, `took ${performance.now() - started} ms`);
});

test('faces on the same points are found whatever corner the second face starts at', () => {
  const first = [[0, 0, 0], [1e-6, 0, 0], [0, 1, 0]];
  const second = [[0.5e-6, 0, 0], [-0.5e-6, 0, 0], [0, 1, 0]];
  for (const turn of [0, 1, 2]) {
    const rotated = [...second.slice(turn), ...second.slice(0, turn)];
    for (const order of [rotated, [...rotated].reverse()]) {
      const source = makeMesh([...first, ...order], [[0, 1, 2], [3, 4, 5]]);
      assert.throws(() => assertNoCoincidentFaces(source), /faces 0 and 1 on the same points/, `turn ${turn} of ${JSON.stringify(order)}`);
    }
  }
});

test('thousands of concentric faces are not compared with each other, and the size limit is checked first', () => {
  const count = 20_000;
  const points = [];
  const faces = [];
  for (let index = 0; index < count; index++) {
    const radius = 1 + index * 0.01;
    faces.push([0, 1, 2, 3].map(corner => points.length + corner));
    points.push([-radius, -radius, 0], [radius, -radius, 0], [radius, radius, 0], [-radius, radius, 0]);
  }
  const source = makeMesh(points, faces);
  const started = performance.now();
  assertNoCoincidentFaces(source);
  assert.throws(() => solve(source, { maxFaces: 1 }), /at least 40000 faces.*over the limit of 1 faces/);
  // About 0.1 s here; comparing every pair of faces in one bin takes about 25 s.
  assert.ok(performance.now() - started < 5000, `took ${performance.now() - started} ms`);
});

test('a closed solid or an open quad whose weights are all zero is refused whatever rim says, and a taper that ends in a zero is not', () => {
  const zero = count => ({ point: { 'group:mask': { data: new Float32Array(count), size: 1 } } });
  const tetrahedron = makeMesh([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]], zero(4));
  assert.throws(() => solve(tetrahedron, { group: 'mask', groupFactor: 0 }), /two faces on the same points.*no thickness.*raise groupFactor/);
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  for (const rim of [true, false]) {
    assert.throws(() => solve(makeMesh(points, [[0, 1, 2, 3]], zero(4)), { group: 'mask', groupFactor: 0, rim }), /two faces on the same points.*no thickness.*raise groupFactor/, `rim ${rim}`);
    const taper = makeMesh(points, [[0, 1, 2, 3]], { point: { 'group:mask': { data: Float32Array.from([0, 0, 1, 1]), size: 1 } } });
    assert.doesNotThrow(() => solve(taper, { thickness: 0.2, offset: 0, group: 'mask', groupFactor: 0, rim }), `taper, rim ${rim}`);
  }
});

test('faces whose corners cover each other are refused even when a repeated corner shifts their corner mean', async () => {
  const { assertNoCoincidentFaces } = await import('../src/mesh-solidify-checks.js');
  const { createMeshData } = await import('../src/mesh-data.js');
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1e-7, 0, 0, 0, 0, 1, 0, 0, 1, 1e-7, 0, 1, 1, 0, 0, 1, 0];
  const mesh = createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 5, 10]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  });
  assert.throws(() => assertNoCoincidentFaces(mesh), /faces 0 and 1 on the same points/);
});
