import assert from 'node:assert/strict';
import test from 'node:test';
import { box, cylinder, sphere } from '../src/geometry.js';
import { meshFromGeometry, lintMesh } from '../src/mesh.js';
import { GEOMETRY_LINT_BUDGET } from '../src/mesh-lint-geometry.js';
import { createMeshData } from '../src/mesh-data.js';

function placedBox({ scale = [1, 1, 1], translation = [0, 0, 0] }) {
  const source = box(0, 1);
  const positions = Float32Array.from(source.positions, (value, index) => value * scale[index % 3] + translation[index % 3]);
  return { positions, indices: source.indices };
}

function joined(...geometries) {
  const positions = [];
  const indices = [];
  for (const geometry of geometries) {
    const base = positions.length / 3;
    positions.push(...geometry.positions);
    indices.push(...Array.from(geometry.indices, index => index + base));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function kinds(mesh) {
  return lintMesh(mesh, { geometry: true }).problems.map(problem => problem.kind);
}

test('a single cube and a cylinder raise no spatial warnings', () => {
  assert.deepEqual(kinds(meshFromGeometry(box(0, 1))), []);
  assert.deepEqual(kinds(meshFromGeometry(cylinder(24, 0, 1))), []);
});

test('two boxes that cross are reported as intersecting parts with the pair in the sample', () => {
  const mesh = meshFromGeometry(joined(placedBox({}), placedBox({ translation: [0.5, 0.5, 0.5] })));
  const report = lintMesh(mesh, { geometry: true });
  const crossing = report.problems.find(problem => problem.kind === 'intersecting-parts');
  assert.equal(crossing.count, 1);
  assert.equal(crossing.severity, 'warning');
  assert.match(crossing.fix, /union boolean/);
  assert.equal(report.ok, true);
});

test('a part that touches nothing floats, and a part resting on another does not', () => {
  const apart = meshFromGeometry(joined(placedBox({}), placedBox({ translation: [3, 0, 0] })));
  assert.equal(lintMesh(apart, { geometry: true }).problems.find(problem => problem.kind === 'floating-part').count, 2);
  const resting = meshFromGeometry(joined(placedBox({}), placedBox({ translation: [1, 0, 0] })));
  assert.equal(kinds(resting).includes('floating-part'), false);
});

test('a plate under half a percent of the mesh size is a thin wall, and a slab is not', () => {
  const plate = meshFromGeometry(placedBox({ scale: [1, 0.002, 1] }));
  const thin = lintMesh(plate, { geometry: true }).problems.find(problem => problem.kind === 'thin-wall');
  assert.ok(thin.count > 0);
  assert.match(thin.fix, /solidify/);
  assert.equal(kinds(meshFromGeometry(placedBox({ scale: [1, 0.2, 1] }))).includes('thin-wall'), false);
});

test('a mesh that is mirror-symmetric except for one moved vertex names the axis and the vertex', () => {
  const mesh = meshFromGeometry(sphere(16, 10));
  const symmetric = kinds(mesh);
  assert.equal(symmetric.includes('asymmetric'), false);
  const moved = { ...mesh, positions: Float32Array.from(mesh.positions) };
  const vertex = Array.from({ length: moved.vertexCount }, (value, index) => index).find(index => moved.positions[index * 3] > 0.3);
  moved.positions[vertex * 3] += 0.05;
  const problem = lintMesh(moved, { geometry: true }).problems.find(found => found.kind === 'asymmetric' && found.axis === 'x');
  assert.ok(problem.sample.includes(vertex));
  assert.match(problem.fix, /mirror/);
});

test('plain lintMesh stays free of spatial checks and a clean mesh skips none', () => {
  const mesh = meshFromGeometry(placedBox({ scale: [1, 0.002, 1] }));
  assert.deepEqual(lintMesh(mesh).problems.map(problem => problem.kind), []);
  assert.equal(lintMesh(mesh, { geometry: true }).skippedChecks, undefined);
  assert.ok(GEOMETRY_LINT_BUDGET.maxTotalTriangles >= GEOMETRY_LINT_BUDGET.maxTrianglesPerPart);
});

// A prism over a concave outline: its caps are concave polygons, which a fan from one corner would triangulate across.
function concavePrism(outline) {
  const count = outline.length;
  const positions = [];
  for (const height of [0, 1]) for (const [x, z] of outline) positions.push(x, height, z);
  const faces = [
    Array.from({ length: count }, (_, index) => index),
    Array.from({ length: count }, (_, index) => count + count - 1 - index),
  ];
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    faces.push([index, count + index, count + next, next]);
  }
  const faceOffsets = [0];
  const cornerVertices = [];
  for (const face of faces) {
    cornerVertices.push(...face);
    faceOffsets.push(cornerVertices.length);
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}

test('a prism over a concave outline raises no spatial warning at any starting corner', () => {
  const outline = [[0, 0], [3, 0], [3, 2], [2, 2], [2, 1], [1, 1], [1, 2], [0, 2]];
  for (let shift = 0; shift < outline.length; shift++) {
    const rotated = outline.map((_, index) => outline[(index + shift) % outline.length]);
    const result = lintMesh(concavePrism(rotated), { geometry: true });
    assert.deepEqual(result.problems.map(problem => problem.kind), [], `shift ${shift}`);
    assert.equal(result.skippedChecks, undefined, `shift ${shift}`);
  }
});

test('part pairs stay distinct in the sample once a mesh has more than 1000 parts', () => {
  const boxes = Array.from({ length: 1501 }, (_, index) => placedBox({ translation: [index * 10, 0, 0] }));
  boxes[1500] = placedBox({ translation: [0.5, 0.5, 0.5] });
  boxes[500] = placedBox({ translation: [10.5, 0.5, 0.5] });
  const mesh = meshFromGeometry(joined(...boxes));
  const crossing = lintMesh(mesh, { geometry: true }).problems.find(problem => problem.kind === 'intersecting-parts');
  assert.equal(crossing.count, 2);
  assert.equal(new Set(crossing.sample).size, 2);
});

const WELDED_CUBE_CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const WELDED_CUBE_TRIANGLES = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 6, 2, 3, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];

function foldedThroughItself() {
  const corners = WELDED_CUBE_CORNERS.map(corner => [...corner]);
  corners[6] = [0.5, 0.5, -1];
  return meshFromGeometry({ positions: Float32Array.from(corners.flat()), indices: Uint32Array.from(WELDED_CUBE_TRIANGLES) });
}

const WARNING_MESHES = {
  'thin-wall': () => meshFromGeometry(placedBox({ scale: [1, 0.002, 1] })),
  'self-intersection': foldedThroughItself,
  'floating-part': () => meshFromGeometry(joined(placedBox({}), placedBox({ translation: [3, 0, 0] }))),
};

test('without failOn the result is the one lintMesh always returned, with ok true on warnings', () => {
  for (const [rule, build] of Object.entries(WARNING_MESHES)) {
    const mesh = build();
    const plain = lintMesh(mesh, { geometry: true });
    assert.ok(plain.problems.some(problem => problem.kind === rule), `${rule} is found`);
    assert.equal(plain.ok, true);
    assert.equal('failedOn' in plain, false);
    assert.equal(JSON.stringify(lintMesh(mesh, { geometry: true, failOn: undefined })), JSON.stringify(plain));
    assert.equal(JSON.stringify(lintMesh(mesh, { geometry: true, failOn: [] })), JSON.stringify(plain));
  }
});

test('failOn turns each named warning into a failure and lists it', () => {
  for (const [rule, build] of Object.entries(WARNING_MESHES)) {
    const strict = lintMesh(build(), { geometry: true, failOn: ['thin-wall', 'self-intersection', 'floating-part'] });
    assert.equal(strict.ok, false, rule);
    assert.ok(strict.failedOn.includes(rule), rule);
  }
  const onlyFloating = lintMesh(WARNING_MESHES['floating-part'](), { geometry: true, failOn: ['floating-part', 'thin-wall'] });
  assert.deepEqual(onlyFloating.failedOn, ['floating-part']);
  assert.equal(lintMesh(WARNING_MESHES['floating-part'](), { geometry: true, failOn: ['thin-wall'] }).ok, true);
});

test('failOn rejects unknown names, a long list, and a spatial rule without geometry', () => {
  const cube = meshFromGeometry(box(0, 1));
  assert.throws(() => lintMesh(cube, { geometry: true, failOn: ['bumpy'] }), /unknown rule "bumpy"\. Valid names: .*thin-wall.*floating-part/);
  assert.throws(() => lintMesh(cube, { geometry: true, failOn: 'thin-wall' }), /array of at most \d+ warning names/);
  assert.throws(() => lintMesh(cube, { geometry: true, failOn: Array(40).fill('thin-wall') }), /at most \d+ warning names/);
  assert.throws(() => lintMesh(cube, { failOn: ['thin-wall'] }), /only runs with geometry: true/);
});
