import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, normalizeMeshEdits } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';
import { sculptFilterMesh } from '../src/sculpt-filters.js';
import { dynamicDetailMesh, MAX_DETAIL_FACES, MAX_DETAIL_OPERATIONS } from '../src/sculpt-detail.js';

// #3901: dynamic detail splits long edges and collapses short ones near a centre. Fixtures are small flat grids and
// spheres of triangles, so the counts below can be checked by hand.

function triangleMeshOf(positions, triangles, attributes = {}) {
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from({ length: triangles.length + 1 }, (_, face) => face * 3),
    cornerVertices: Uint32Array.from(triangles.flat()),
    attributes: { point: {}, face: {}, corner: {}, edge: {}, ...attributes },
  });
}

/** A flat grid of unit squares in the plane z = 0, two triangles each. `stretch` moves vertex (2, 2) to that x. */
function gridMesh(columns, rows, { stretch, mask, withUv = false } = {}) {
  const positions = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) positions.push(column, row, 0);
  if (stretch !== undefined) positions[(2 * columns + 2) * 3] = stretch;
  const indexAt = (column, row) => row * columns + column;
  const triangles = [];
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      triangles.push([indexAt(column, row), indexAt(column + 1, row), indexAt(column + 1, row + 1)]);
      triangles.push([indexAt(column, row), indexAt(column + 1, row + 1), indexAt(column, row + 1)]);
    }
  }
  const attributes = { point: {} };
  if (mask) attributes.point.mask = { data: Float32Array.from(mask), size: 1 };
  if (withUv) {
    const uv = triangles.flat().flatMap(vertex => [positions[vertex * 3] / (columns - 1), positions[vertex * 3 + 1] / (rows - 1)]);
    attributes.corner = { uv: { data: Float32Array.from(uv), size: 2 } };
  }
  return triangleMeshOf(positions, triangles, attributes);
}

/** A closed unit sphere of triangles with outward winding: one pole at +z, one at -z, `rings - 1` rings between. */
function sphereMesh(rings, segments, { maskAboveZ } = {}) {
  const positions = [0, 0, 1];
  for (let ring = 1; ring < rings; ring++) {
    const polar = (ring * Math.PI) / rings;
    for (let segment = 0; segment < segments; segment++) {
      const azimuth = (segment * 2 * Math.PI) / segments;
      positions.push(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const south = positions.length / 3 - 1;
  const ringVertex = (ring, segment) => 1 + (ring - 1) * segments + (segment % segments);
  const triangles = [];
  for (let segment = 0; segment < segments; segment++) {
    triangles.push([0, ringVertex(1, segment), ringVertex(1, segment + 1)]);
    for (let ring = 1; ring < rings - 1; ring++) {
      const [first, second, third, fourth] = [ringVertex(ring, segment), ringVertex(ring, segment + 1), ringVertex(ring + 1, segment + 1), ringVertex(ring + 1, segment)];
      triangles.push([first, fourth, third], [first, third, second]);
    }
    triangles.push([south, ringVertex(rings - 1, segment + 1), ringVertex(rings - 1, segment)]);
  }
  const attributes = {};
  if (maskAboveZ !== undefined) {
    const mask = Array.from({ length: positions.length / 3 }, (_, vertex) => (positions[vertex * 3 + 2] > maskAboveZ ? 1 : 0));
    attributes.point = { mask: { data: Float32Array.from(mask), size: 1 } };
  }
  return triangleMeshOf(positions, triangles, attributes);
}

const WHOLE = { center: [0, 0, 0], radius: 1000 };
const detail = (extra = {}) => ({ filter: 'detail', ...WHOLE, size: 1, ...extra });
const pointOf = (mesh, vertex) => Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
const allPoints = mesh => Array.from({ length: mesh.vertexCount }, (_, vertex) => pointOf(mesh, vertex).map(value => Math.round(value * 1e4) / 1e4).join(','));

function faceNormal(mesh, face) {
  const corners = [0, 1, 2].map(offset => pointOf(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + offset]));
  const first = corners[1].map((value, axis) => value - corners[0][axis]);
  const second = corners[2].map((value, axis) => value - corners[0][axis]);
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function assertManifold(mesh, { closed = false } = {}) {
  const sides = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    assert.equal(mesh.faceOffsets[face + 1] - mesh.faceOffsets[face], 3, 'every face is a triangle');
    assert.ok(Math.hypot(...faceNormal(mesh, face)) > 1e-9, `face ${face} has area`);
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      sides.set(mesh.cornerEdges[corner], (sides.get(mesh.cornerEdges[corner]) ?? 0) + 1);
    }
  }
  for (const [edge, count] of sides) {
    assert.ok(count <= 2, `edge ${edge} has ${count} faces`);
    if (closed) assert.equal(count, 2, `edge ${edge} is open`);
  }
  const used = new Set(mesh.cornerVertices);
  assert.equal(used.size, mesh.vertexCount, 'no unused vertex is left');
}

function meshDigest(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.faceOffsets, mesh.cornerVertices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  for (const group of Object.values(mesh.attributes)) {
    for (const [name, attribute] of Object.entries(group)) hash.update(name).update(Buffer.from(attribute.data.buffer, attribute.data.byteOffset, attribute.data.byteLength));
  }
  return hash.digest('hex');
}

// ---- split -----------------------------------------------------------------------------------------------------

const SQUARE = () => triangleMeshOf([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], [[0, 1, 2], [0, 2, 3]]);

test('a split cuts the one edge over 4/3 of the size and joins its two faces to the new point', () => {
  const outcome = dynamicDetailMesh(SQUARE(), detail({ size: 1.8 }));
  assert.equal(outcome.splitEdges, 1, 'only the diagonal (2.83) is over 2.4');
  assert.equal(outcome.collapsedEdges, 0);
  assert.equal(outcome.mesh.vertexCount, 5);
  assert.equal(outcome.mesh.faceCount, 4);
  assert.deepEqual(pointOf(outcome.mesh, 4), [1, 1, 0]);
  assertManifold(outcome.mesh);
});

test('an edge at exactly 4/3 of the size is left alone', () => {
  const outcome = dynamicDetailMesh(SQUARE(), detail({ size: 3 }));
  assert.equal(outcome.splitEdges, 0);
});

test('a centre far from the mesh changes nothing and returns the same mesh', () => {
  const mesh = SQUARE();
  const outcome = dynamicDetailMesh(mesh, detail({ center: [50, 0, 0], radius: 1 }));
  assert.equal(outcome.mesh, mesh);
  assert.equal(outcome.splitEdges + outcome.collapsedEdges, 0);
});

test('only edges whose midpoint is inside the radius split', () => {
  const outcome = dynamicDetailMesh(SQUARE(), detail({ size: 1, center: [1, 0, 0], radius: 0.2 }));
  assert.equal(outcome.splitEdges, 1, 'the bottom edge (midpoint at 1, 0, 0) only');
  assert.deepEqual(pointOf(outcome.mesh, 4), [1, 0, 0]);
  assert.equal(outcome.mesh.faceCount, 3, 'one face beside the border edge splits in two');
});

test('splitting a closed sphere keeps it closed, outward and with no edge left over the split length', () => {
  const sphere = sphereMesh(6, 8);
  assertManifold(sphere, { closed: true });
  const outcome = dynamicDetailMesh(sphere, detail({ size: 0.3, center: [0, 0, 1], radius: 0.9 }));
  assert.ok(outcome.splitEdges > 20);
  assert.equal(outcome.limited, false);
  assert.equal(outcome.mesh.vertexCount - outcome.mesh.edgeCount + outcome.mesh.faceCount, 2, 'Euler characteristic of a sphere');
  assertManifold(outcome.mesh, { closed: true });
  for (let edge = 0; edge < outcome.mesh.edgeCount; edge++) {
    const [first, second] = [pointOf(outcome.mesh, outcome.mesh.edgeVertices[edge * 2]), pointOf(outcome.mesh, outcome.mesh.edgeVertices[edge * 2 + 1])];
    const middle = first.map((value, axis) => (value + second[axis]) / 2);
    if (Math.hypot(middle[0], middle[1], middle[2] - 1) <= 0.9) assert.ok(Math.hypot(...first.map((value, axis) => value - second[axis])) <= 0.4 + 1e-6, `edge ${edge} is within 4/3 of the size`);
  }
  for (let face = 0; face < outcome.mesh.faceCount; face++) {
    const [x, y, z] = faceNormal(outcome.mesh, face);
    const corner = outcome.mesh.cornerVertices[outcome.mesh.faceOffsets[face]];
    const [px, py, pz] = pointOf(outcome.mesh, corner);
    assert.ok(x * px + y * py + z * pz > 0, `face ${face} faces outward`);
  }
});

// ---- collapse --------------------------------------------------------------------------------------------------

// A 5 by 5 grid whose middle vertex (index 12) sits at x = 2.3, so its edge to vertex 13 at (3, 2) is 0.7 long. With
// size 1.5 the collapse length is 1.2 and the split length 2, and a radius of 0.3 round (2.65, 2, 0) reaches that one edge.
const SHORT_EDGE = { size: 1.5, center: [2.65, 2, 0], radius: 0.3 };

test('a collapse merges the short edge into the end that keeps every edge short and removes the two faces beside it', () => {
  const outcome = dynamicDetailMesh(gridMesh(5, 5, { stretch: 2.3, withUv: true }), detail({ ...SHORT_EDGE, collapse: true }));
  assert.equal(outcome.collapsedEdges, 1);
  assert.equal(outcome.splitEdges, 0);
  assert.equal(outcome.refusedCollapses, 0);
  assert.equal(outcome.mesh.vertexCount, 24);
  assert.equal(outcome.mesh.faceCount, 30);
  assert.ok(allPoints(outcome.mesh).includes('2.3,2,0'), 'the survivor stays where it was');
  assert.ok(!allPoints(outcome.mesh).includes('3,2,0') && !allPoints(outcome.mesh).includes('2.65,2,0'), 'no midpoint is made, and the other end is gone (merging into it would stretch an edge past the split length)');
  assertManifold(outcome.mesh);
});

test('without collapse the same short edge is left alone', () => {
  const mesh = gridMesh(5, 5, { stretch: 2.3 });
  assert.equal(dynamicDetailMesh(mesh, detail(SHORT_EDGE)).mesh, mesh);
});

test('a collapse carries the corner attribute: every corner keeps the uv of its position', () => {
  const outcome = dynamicDetailMesh(gridMesh(5, 5, { stretch: 2.3, withUv: true }), detail({ ...SHORT_EDGE, collapse: true }));
  const uv = outcome.mesh.attributes.corner.uv.data;
  for (let corner = 0; corner < outcome.mesh.cornerVertices.length; corner++) {
    const [x, y] = pointOf(outcome.mesh, outcome.mesh.cornerVertices[corner]);
    assert.ok(Math.abs(uv[corner * 2] - x / 4) < 1e-6 && Math.abs(uv[corner * 2 + 1] - y / 4) < 1e-6, `corner ${corner}`);
  }
});

test('a split carries the corner attribute too', () => {
  const outcome = dynamicDetailMesh(gridMesh(5, 5, { withUv: true }), detail({ size: 0.8, center: [2, 2, 0], radius: 1 }));
  assert.ok(outcome.splitEdges > 0);
  const uv = outcome.mesh.attributes.corner.uv.data;
  for (let corner = 0; corner < outcome.mesh.cornerVertices.length; corner++) {
    const [x, y] = pointOf(outcome.mesh, outcome.mesh.cornerVertices[corner]);
    assert.ok(Math.abs(uv[corner * 2] - x / 4) < 1e-6 && Math.abs(uv[corner * 2 + 1] - y / 4) < 1e-6, `corner ${corner}`);
  }
});

test('a masked vertex never moves: the free end of the short edge merges into it', () => {
  const mask = new Array(25).fill(0);
  mask[12] = 1;
  const outcome = dynamicDetailMesh(gridMesh(5, 5, { stretch: 2.3, mask }), detail({ ...SHORT_EDGE, collapse: true }));
  assert.equal(outcome.collapsedEdges, 1);
  assert.ok(allPoints(outcome.mesh).includes('2.3,2,0'), 'the masked vertex is where it was');
  assert.ok(!allPoints(outcome.mesh).includes('3,2,0'));
  assert.equal(Math.max(...outcome.mesh.attributes.point.mask.data), 1);
  assertManifold(outcome.mesh);
});

test('an edge between two masked vertices is refused and counted', () => {
  const mask = new Array(25).fill(0);
  mask[12] = 1;
  mask[13] = 1;
  const mesh = gridMesh(5, 5, { stretch: 2.3, mask });
  const outcome = dynamicDetailMesh(mesh, detail({ ...SHORT_EDGE, collapse: true }));
  assert.equal(outcome.collapsedEdges, 0);
  assert.equal(outcome.refusedCollapses, 1);
  assert.equal(outcome.mesh, mesh);
});

test('collapsing a whole flat grid keeps every border vertex, the area and the facing', () => {
  const grid = gridMesh(5, 5);
  const outcome = dynamicDetailMesh(grid, detail({ size: 1.7, collapse: true }));
  assert.ok(outcome.collapsedEdges > 0, 'unit edges are under 1.36');
  assert.ok(outcome.refusedCollapses > 0);
  const kept = new Set(allPoints(outcome.mesh));
  for (let column = 0; column < 5; column++) {
    for (const row of [0, 4]) assert.ok(kept.has(`${column},${row},0`) && kept.has(`${row},${column},0`), `border vertex ${column},${row}`);
  }
  let area = 0;
  for (let face = 0; face < outcome.mesh.faceCount; face++) {
    const normal = faceNormal(outcome.mesh, face);
    assert.ok(normal[2] > 0, `face ${face} did not flip`);
    area += normal[2] / 2;
  }
  assert.ok(Math.abs(area - 16) < 1e-4);
  assertManifold(outcome.mesh);
});

test('collapsing a sphere keeps it closed, outward and one piece', () => {
  const outcome = dynamicDetailMesh(sphereMesh(10, 16), detail({ size: 0.6, collapse: true, center: [1, 0, 0], radius: 0.8 }));
  assert.ok(outcome.collapsedEdges > 3);
  assert.equal(outcome.mesh.vertexCount - outcome.mesh.edgeCount + outcome.mesh.faceCount, 2);
  assertManifold(outcome.mesh, { closed: true });
  for (let face = 0; face < outcome.mesh.faceCount; face++) {
    const [x, y, z] = faceNormal(outcome.mesh, face);
    const [px, py, pz] = pointOf(outcome.mesh, outcome.mesh.cornerVertices[outcome.mesh.faceOffsets[face]]);
    assert.ok(x * px + y * py + z * pz > 0, `face ${face} faces outward`);
  }
});

test('a sphere that is down to a tetrahedron is not collapsed any further', () => {
  const tetrahedron = triangleMeshOf([1, 1, 1, 1, -1, -1, -1, 1, -1, -1, -1, 1], [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]]);
  const outcome = dynamicDetailMesh(tetrahedron, detail({ size: 100, collapse: true }));
  assert.equal(outcome.collapsedEdges, 0);
  assert.equal(outcome.mesh, tetrahedron);
});

// ---- seams, attributes -----------------------------------------------------------------------------------------

test('the two sides of a seam are never split, so no crack opens', () => {
  const seam = triangleMeshOf([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], [[0, 1, 2], [3, 4, 5]]);
  const outcome = dynamicDetailMesh(seam, detail({ size: 1 }));
  assert.ok(outcome.splitEdges > 0, 'the open outer edges still split');
  assert.ok(!allPoints(outcome.mesh).includes('1,1,0'), 'no point on the seam');
});

test('point, face and edge attributes follow a split', () => {
  const mesh = triangleMeshOf([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], [[0, 1, 2], [0, 2, 3]], {
    point: { height: { data: Float32Array.from([0, 1, 2, 3]), size: 1 }, label: { data: Int32Array.from([10, 11, 12, 13]), size: 1 } },
    face: { face_set: { data: Int32Array.from([7, 8]), size: 1 } },
  });
  const outcome = dynamicDetailMesh(mesh, detail({ size: 1.8 }));
  assert.equal(outcome.mesh.attributes.point.height.data[4], 1, 'the new point is halfway between 0 and 2');
  assert.equal(outcome.mesh.attributes.point.label.data[4], 10, 'an integer attribute takes the first of the two');
  assert.deepEqual(Array.from(outcome.mesh.attributes.face.face_set.data).sort(), [7, 7, 8, 8]);
  assert.deepEqual(Array.from(outcome.mesh.attributes.point.height.data.subarray(0, 4)), [0, 1, 2, 3]);
});

test('the mask blends across a split and so holds the new point back', () => {
  const mesh = triangleMeshOf([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], [[0, 1, 2], [0, 2, 3]], { point: { mask: { data: Float32Array.from([1, 0, 0, 0]), size: 1 } } });
  const outcome = dynamicDetailMesh(mesh, detail({ size: 1.8 }));
  assert.equal(outcome.mesh.attributes.point.mask.data[4], 0.5);
});

// ---- determinism, bounds, errors -------------------------------------------------------------------------------

test('the same input gives the same bytes every time', () => {
  const run = () => dynamicDetailMesh(sphereMesh(8, 12), [detail({ size: 0.25, collapse: true, center: [0, 0, 1], radius: 1 }), detail({ size: 0.4, collapse: true, center: [1, 0, 0], radius: 0.7 })]);
  const first = run();
  assert.ok(first.splitEdges > 0 && first.collapsedEdges > 0);
  assert.equal(meshDigest(first.mesh), meshDigest(run().mesh));
  assert.match(meshDigest(first.mesh), /^[0-9a-f]{64}$/);
});

test('an entry stops at the operation cap and says so', () => {
  const outcome = dynamicDetailMesh(gridMesh(40, 40), detail({ size: 0.05 }));
  assert.equal(outcome.limited, true);
  assert.equal(outcome.splitEdges, MAX_DETAIL_OPERATIONS);
  assertManifold(outcome.mesh);
});

test('a mesh at the face cap cannot grow past it', () => {
  const side = Math.round(Math.sqrt(MAX_DETAIL_FACES / 2)) + 1;
  const mesh = gridMesh(side, side);
  assert.ok(mesh.faceCount <= MAX_DETAIL_FACES && mesh.faceCount > MAX_DETAIL_FACES - 500);
  const outcome = dynamicDetailMesh(mesh, detail({ size: 0.1 }));
  assert.equal(outcome.limited, true);
  assert.ok(outcome.mesh.faceCount <= MAX_DETAIL_FACES);
});

test('a mesh over the face cap is refused with what to pass instead', () => {
  const side = Math.round(Math.sqrt(MAX_DETAIL_FACES / 2)) + 3;
  assert.throws(() => dynamicDetailMesh(gridMesh(side, side), detail()), /up to 40000 faces.*run decimate or retopo first, or pass a coarser mesh/);
});

test('the largest allowed case finishes in a loose time bound', () => {
  const side = Math.round(Math.sqrt(MAX_DETAIL_FACES / 2)) + 1;
  const split = performance.now();
  const splitOutcome = dynamicDetailMesh(gridMesh(side, side), detail({ size: 0.5 }));
  const collapse = performance.now();
  const collapseOutcome = dynamicDetailMesh(gridMesh(side, side), detail({ size: 2, collapse: true }));
  const done = performance.now();
  assert.ok(splitOutcome.splitEdges > 0 && collapseOutcome.collapsedEdges > 0);
  assert.ok(collapse - split < 20_000, `split took ${Math.round(collapse - split)} ms`);
  assert.ok(done - collapse < 20_000, `collapse took ${Math.round(done - collapse)} ms`);
});

test('every field is validated with what to pass instead', () => {
  const mesh = SQUARE();
  const refused = (entry, pattern) => assert.throws(() => dynamicDetailMesh(mesh, entry), pattern);
  refused(detail({ size: 0 }), /size must be a target edge length above 0/);
  refused(detail({ size: Infinity }), /size must be/);
  refused(detail({ size: undefined }), /size must be/);
  refused(detail({ radius: -1 }), /radius must be a number above 0/);
  refused(detail({ center: [0, 0] }), /center must be an array of three numbers/);
  refused(detail({ center: [0, 0, NaN] }), /center must be/);
  refused(detail({ collapse: 'yes' }), /collapse must be true or false/);
  refused(detail({ speed: 2 }), /one of filter, center, radius, size, collapse for detail; remove "speed"/);
});

test('a recipe names the field that is wrong', () => {
  assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes: [{ filter: 'detail', center: [0, 0, 0], radius: 1, size: -1 }] }]), /edits\[0\]\.strokes\[0\]\.size.*target edge length above 0/);
  const [normalized] = normalizeMeshEdits([{ op: 'sculpt', strokes: [{ filter: 'detail', center: [0, 0, 0], radius: 1, size: 0.2 }] }]);
  assert.deepEqual(normalized.strokes[0], { filter: 'detail', center: [0, 0, 0], radius: 1, size: 0.2, collapse: false });
});

// ---- the sculpt edit -------------------------------------------------------------------------------------------

test('a sculpt edit runs the strokes and detail entries in order, each on the mesh as it then is', () => {
  const push = { type: 'inflate', center: [0, 0, 1], radius: 0.5, strength: 0.3, falloff: 'constant' };
  const outcome = sculptMesh(sphereMesh(6, 8), { strokes: [push, detail({ size: 0.3, center: [0, 0, 1], radius: 0.6 }), { ...push, strength: -0.1 }] });
  assert.ok(outcome.mesh.faceCount > sphereMesh(6, 8).faceCount);
  assert.ok(outcome.movedVertices > 0);
  assertManifold(outcome.mesh, { closed: true });
});

test('symmetry mirrors the detail centre', () => {
  const mesh = triangleMeshOf([-3, 0, 0, 3, 0, 0, 3, 1, 0, -3, 1, 0], [[0, 1, 2], [0, 2, 3]]);
  const entry = detail({ size: 0.5, center: [3, 0.5, 0], radius: 0.2 });
  const one = sculptMesh(mesh, { strokes: [entry] }).mesh;
  const both = sculptMesh(mesh, { strokes: [entry], symmetry: ['x'] }).mesh;
  assert.ok(both.faceCount > one.faceCount);
  assert.ok(allPoints(both).includes('-3,0.5,0') && allPoints(both).includes('3,0.5,0'));
  assert.ok(!allPoints(one).includes('-3,0.5,0'));
});

test('a detail entry shares no sculpt edit with select, radial, hide or the filter call', () => {
  const mesh = SQUARE();
  assert.throws(() => sculptMesh(mesh, { select: { tag: 'top' }, strokes: [detail()] }), /own sculpt edit without select/);
  assert.throws(() => sculptMesh(mesh, { radial: { axis: 'z', count: 3 }, strokes: [detail()] }), /cannot be combined with radial/);
  assert.throws(() => sculptMesh(mesh, { strokes: [detail(), { filter: 'hide', maskAbove: 0.5 }] }), /cannot share a sculpt edit with hide or show_all/);
  assert.throws(() => sculptFilterMesh(mesh, detail()), /not through sculptFilterMesh/);
});

// ---- the collapse keeps the surface ----------------------------------------------------------------------------
// Each shape below is collapsed at several sizes and every output face is held against the original surface: its normal
// must point within about 78 degrees (dot above 0.2) of the true surface normal there, and it must not be a sliver.

const REFERENCE_DOT_FLOOR = 0.2;
const QUALITY_FLOOR = 0.05;

/** A unit sphere of rings and segments with the seam column duplicated, as a UV sphere from a modelling tool has it. */
function seamSphereMesh(rings, segments) {
  const columns = segments + 1;
  const positions = [0, 0, 1];
  for (let ring = 1; ring < rings; ring++) {
    for (let column = 0; column < columns; column++) {
      const polar = (ring * Math.PI) / rings;
      const azimuth = (column * 2 * Math.PI) / segments;
      positions.push(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const south = positions.length / 3 - 1;
  const ringVertex = (ring, column) => 1 + (ring - 1) * columns + column;
  const triangles = [];
  for (let segment = 0; segment < segments; segment++) {
    triangles.push([0, ringVertex(1, segment), ringVertex(1, segment + 1)]);
    for (let ring = 1; ring < rings - 1; ring++) {
      const [first, second, third, fourth] = [ringVertex(ring, segment), ringVertex(ring + 1, segment), ringVertex(ring + 1, segment + 1), ringVertex(ring, segment + 1)];
      triangles.push([first, second, third], [first, third, fourth]);
    }
    triangles.push([south, ringVertex(rings - 1, segment + 1), ringVertex(rings - 1, segment)]);
  }
  return triangleMeshOf(positions, triangles);
}

function torusMesh(majorCount, minorCount) {
  const positions = [];
  for (let major = 0; major < majorCount; major++) {
    for (let minor = 0; minor < minorCount; minor++) {
      const around = (major * 2 * Math.PI) / majorCount;
      const tube = (minor * 2 * Math.PI) / minorCount;
      positions.push((1 + 0.4 * Math.cos(tube)) * Math.cos(around), (1 + 0.4 * Math.cos(tube)) * Math.sin(around), 0.4 * Math.sin(tube));
    }
  }
  const vertexAt = (major, minor) => (major % majorCount) * minorCount + (minor % minorCount);
  const triangles = [];
  for (let major = 0; major < majorCount; major++) {
    for (let minor = 0; minor < minorCount; minor++) {
      triangles.push([vertexAt(major, minor), vertexAt(major + 1, minor), vertexAt(major + 1, minor + 1)]);
      triangles.push([vertexAt(major, minor), vertexAt(major + 1, minor + 1), vertexAt(major, minor + 1)]);
    }
  }
  return triangleMeshOf(positions, triangles);
}

/** A cube of side 2 with its own vertices on every side (hard edges), each side a grid of `count` squares per edge. */
function cubeMesh(count) {
  const sides = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  const positions = [];
  const triangles = [];
  for (const [normal, across, down] of sides) {
    const base = positions.length / 3;
    for (let row = 0; row <= count; row++) {
      for (let column = 0; column <= count; column++) {
        const [u, v] = [(column / count) * 2 - 1, (row / count) * 2 - 1];
        positions.push(...normal.map((value, axis) => value + across[axis] * u + down[axis] * v));
      }
    }
    const vertexAt = (column, row) => base + row * (count + 1) + column;
    for (let row = 0; row < count; row++) {
      for (let column = 0; column < count; column++) {
        triangles.push([vertexAt(column, row), vertexAt(column + 1, row), vertexAt(column + 1, row + 1)]);
        triangles.push([vertexAt(column, row), vertexAt(column + 1, row + 1), vertexAt(column, row + 1)]);
      }
    }
  }
  return triangleMeshOf(positions, triangles);
}

const unit = vector => vector.map(value => value / Math.hypot(...vector));
const centroidOf = (mesh, face) => [0, 1, 2].map(axis => [0, 1, 2].reduce((sum, corner) => sum + pointOf(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + corner])[axis], 0) / 3);

const SURFACES = {
  sphere: centroid => unit(centroid),
  torus: centroid => {
    const ringRadius = Math.hypot(centroid[0], centroid[1]);
    return unit([centroid[0] - centroid[0] / ringRadius, centroid[1] - centroid[1] / ringRadius, centroid[2]]);
  },
  plane: () => [0, 0, 1],
};

/** The side of the cube a face lies on, or null for a face that reaches across two sides. */
function cubeSideNormal(mesh, face) {
  const corners = [0, 1, 2].map(corner => pointOf(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + corner]));
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [1, -1]) {
      if (corners.every(point => Math.abs(point[axis] - sign) < 1e-6)) return [0, 1, 2].map(other => (other === axis ? sign : 0));
    }
  }
  return null;
}

function assertKeepsSurface(mesh, referenceAt, label) {
  let worstDot = 1;
  let worstQuality = 1;
  for (let face = 0; face < mesh.faceCount; face++) {
    const normal = faceNormal(mesh, face);
    const area = Math.hypot(...normal);
    const [first, second, third] = [0, 1, 2].map(corner => pointOf(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + corner]));
    const longestSquared = Math.max(...[[first, second], [second, third], [third, first]].map(([from, to]) => from.reduce((sum, value, axis) => sum + (value - to[axis]) ** 2, 0)));
    const reference = referenceAt(centroidOf(mesh, face), face);
    assert.ok(reference, `${label}: face ${face} lies across two sides of the surface`);
    worstDot = Math.min(worstDot, unit(normal).reduce((sum, value, axis) => sum + value * reference[axis], 0));
    worstQuality = Math.min(worstQuality, area / longestSquared);
  }
  assert.ok(worstDot > REFERENCE_DOT_FLOOR, `${label}: a face turns to dot ${worstDot.toFixed(3)} with the surface normal`);
  assert.ok(worstQuality >= QUALITY_FLOOR, `${label}: a face is a sliver of quality ${worstQuality.toFixed(3)}`);
}

const collapseEntry = (center, radius, size) => detail({ center, radius, size, collapse: true });

test('a collapse on a sphere with a duplicated seam leaves no edge-on fin, at the sizes that made them', () => {
  const sphere = seamSphereMesh(32, 48);
  const runs = [[[0, 0, 1], 0.3, 0.15], [[1, 0, 0], 0.6, 0.3], [[0, 0, 1], 1, 0.25], [[0, 0, 1], 1, 0.35], [[0, 0, 1], 0.5, 0.35], [[1, 0, 0], 3, 0.5]];
  for (const [center, radius, size] of runs) {
    const outcome = dynamicDetailMesh(sphere, collapseEntry(center, radius, size));
    assert.ok(outcome.collapsedEdges > 0, `size ${size} still collapses`);
    assertKeepsSurface(outcome.mesh, SURFACES.sphere, `seam sphere at ${center} radius ${radius} size ${size}`);
  }
  const coarse = dynamicDetailMesh(seamSphereMesh(16, 24), collapseEntry([1, 0, 0], 3, 0.5));
  assertKeepsSurface(coarse.mesh, SURFACES.sphere, 'seam sphere 16 by 24 at size 0.5');
});

test('a collapse never joins a pole to its far neighbours across the surface', () => {
  for (const [radius, size] of [[0.5, 0.35], [1, 0.25], [3, 0.3]]) {
    const outcome = dynamicDetailMesh(sphereMesh(32, 48), collapseEntry([0, 0, 1], radius, size));
    assertKeepsSurface(outcome.mesh, SURFACES.sphere, `sphere pole radius ${radius} size ${size}`);
    assertManifold(outcome.mesh, { closed: true });
  }
});

test('a collapse keeps a torus, a cube, an open plane and a masked sphere on their surfaces at several sizes', () => {
  for (const size of [0.2, 0.35, 0.6]) {
    const torus = dynamicDetailMesh(torusMesh(24, 12), collapseEntry([1, 0, 0.4], 3, size));
    assertKeepsSurface(torus.mesh, SURFACES.torus, `torus size ${size}`);
    assertManifold(torus.mesh, { closed: true });
  }
  const cube = cubeMesh(6);
  for (const size of [0.5, 0.8, 1.2]) {
    const outcome = dynamicDetailMesh(cube, collapseEntry([0, 0, 0], 5, size));
    assertKeepsSurface(outcome.mesh, (_, face) => cubeSideNormal(outcome.mesh, face), `cube size ${size}`);
  }
  for (const size of [1.7, 2.5, 4]) {
    const outcome = dynamicDetailMesh(gridMesh(12, 12), collapseEntry([5, 5, 0], 20, size));
    assert.ok(outcome.collapsedEdges > 0, `plane size ${size}`);
    assertKeepsSurface(outcome.mesh, SURFACES.plane, `plane size ${size}`);
  }
  const masked = sphereMesh(16, 24, { maskAboveZ: 0.5 });
  const mask = masked.attributes.point.mask.data;
  for (const size of [0.3, 0.5]) {
    const outcome = dynamicDetailMesh(masked, collapseEntry([0, 0, 0], 5, size));
    assertKeepsSurface(outcome.mesh, SURFACES.sphere, `masked sphere size ${size}`);
    const kept = new Set(allPoints(outcome.mesh));
    for (let vertex = 0; vertex < masked.vertexCount; vertex++) {
      if (mask[vertex] > 0) assert.ok(kept.has(pointOf(masked, vertex).map(value => Math.round(value * 1e4) / 1e4).join(',')), `masked vertex ${vertex} stays`);
    }
  }
});

test('a collapse never moves a vertex: every point of the result was a point of the input', () => {
  const sphere = sphereMesh(16, 24);
  const before = new Set(allPoints(sphere));
  const outcome = dynamicDetailMesh(sphere, collapseEntry([0, 0, 1], 3, 0.5));
  assert.ok(outcome.collapsedEdges > 0);
  for (const point of allPoints(outcome.mesh)) assert.ok(before.has(point), `${point} is not a vertex of the input`);
});

// ---- limits ----------------------------------------------------------------------------------------------------

test('a sculpt edit that reaches the operation cap throws with what to pass instead of returning a half-done mesh', () => {
  assert.throws(() => sculptMesh(gridMesh(40, 40), { strokes: [detail({ size: 0.05 })] }), error => error instanceof RangeError && /4096 operations/.test(error.message) && /larger size or a smaller radius/.test(error.message));
});

test('a sculpt edit that reaches the face cap throws the same error', () => {
  const side = Math.round(Math.sqrt(MAX_DETAIL_FACES / 2)) + 1;
  assert.throws(() => sculptMesh(gridMesh(side, side), { strokes: [detail({ size: 0.1 })] }), /pass a larger size or a smaller radius/);
});

test('a size that is not a number is named as it was given', () => {
  assert.throws(() => dynamicDetailMesh(SQUARE(), detail({ size: NaN })), /size must be a target edge length above 0.*got NaN\./);
  assert.throws(() => dynamicDetailMesh(SQUARE(), detail({ size: '0.1' })), /got "0.1"\./);
});
