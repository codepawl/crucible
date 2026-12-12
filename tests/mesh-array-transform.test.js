import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeshData } from '../src/mesh-data.js';
import { meshBounds } from '../src/mesh-data.js';
import { arrayMesh } from '../src/mesh-stack.js';
import { arrayMeshShaped } from '../src/mesh-array-shapes.js';
import './support/load-agent-scene-modules.mjs';
import { createAgentScene } from '../src/agent-scene.js';
import { applyMeshEdits, evaluateMeshStack } from '../src/mesh-recipe.js';

// A box spanning 0 to `width` in x and 0 to 1 in y and z.
function box(width = 1) {
  const corners = [[0, 0, 0], [width, 0, 0], [width, 1, 0], [0, 1, 0], [0, 0, 1], [width, 0, 1], [width, 1, 1], [0, 1, 1]];
  return createMeshData({
    positions: new Float32Array(corners.flat()),
    faceOffsets: new Uint32Array([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: new Uint32Array([0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 2, 3, 7, 6, 1, 2, 6, 5, 0, 4, 7, 3]),
  });
}

function vertexOf(mesh, copy, vertex) {
  return Array.from(mesh.positions.slice((copy * 8 + vertex) * 3, (copy * 8 + vertex) * 3 + 3));
}

function assertClose(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-5, `${message ?? ''} expected ${expected} got ${actual}`));
}

const QUARTER_TURN = Math.PI / 2;

test('a transform step moves, turns and then repeats: copy 2 of a quarter turn about z plus 1 along x', () => {
  const step = { translation: [1, 0, 0], rotation: [0, 0, QUARTER_TURN] };
  const result = arrayMeshShaped(box(), { shape: 'transform', transform: step, count: 3 });
  assert.equal(result.vertexCount, 24);
  // M v = Rz(v) + [1, 0, 0]; M applied twice is -v + [1, 1, 0].
  assertClose(vertexOf(result, 0, 1), [1, 0, 0]);
  assertClose(vertexOf(result, 1, 0), [1, 0, 0]);
  assertClose(vertexOf(result, 1, 1), [1, 1, 0]);
  assertClose(vertexOf(result, 2, 0), [1, 1, 0]);
  assertClose(vertexOf(result, 2, 1), [0, 1, 0]);
  assertClose(vertexOf(result, 2, 2), [0, 0, 0]);
  assertClose(vertexOf(result, 2, 6), [0, 0, 1]);
});

test('a quaternion, Euler radians and a column-major matrix describe the same step', () => {
  const half = Math.SQRT1_2;
  const euler = arrayMeshShaped(box(), { shape: 'transform', transform: { translation: [1, 0, 0], rotation: [0, 0, QUARTER_TURN] }, count: 3 });
  const quaternion = arrayMeshShaped(box(), { shape: 'transform', transform: { translation: [1, 0, 0], rotation: [0, 0, half, half] }, count: 3 });
  const matrix = arrayMeshShaped(box(), { shape: 'transform', transform: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], count: 3 });
  for (const other of [quaternion, matrix]) {
    euler.positions.forEach((value, index) => assert.ok(Math.abs(value - other.positions[index]) < 1e-5, `position ${index}`));
  }
});

test('the turn direction and the Euler order matter', () => {
  const backwards = arrayMeshShaped(box(), { shape: 'transform', transform: { translation: [1, 0, 0], rotation: [0, 0, -QUARTER_TURN] }, count: 3 });
  // Rz(-90) maps (1, 0, 0) to (0, -1, 0), so copy 1 corner 1 is (0, -1, 0) + (1, 0, 0).
  assertClose(vertexOf(backwards, 1, 1), [1, -1, 0]);
  // Euler XYZ is Rx * Ry * Rz: (1, 0, 0) turns about z to (0, 1, 0), then about x to (0, 0, 1).
  const ordered = arrayMeshShaped(box(), { shape: 'transform', transform: { rotation: [QUARTER_TURN, 0, QUARTER_TURN] }, count: 2 });
  assertClose(vertexOf(ordered, 1, 1), [0, 0, 1]);
});

test('scale compounds with the copy number', () => {
  const result = arrayMeshShaped(box(), { shape: 'transform', transform: { translation: [1, 0, 0], scale: 2 }, count: 3 });
  // M v = 2v + t, so copy 2 is 4v + 3t: corner (1, 1, 1) lands at (7, 4, 4).
  assertClose(vertexOf(result, 2, 6), [7, 4, 4]);
  assertClose(vertexOf(result, 1, 6), [3, 2, 2]);
});

test('a transform of nothing leaves every copy on the original', () => {
  const result = arrayMeshShaped(box(), { shape: 'transform', transform: {}, count: 2 });
  assertClose(vertexOf(result, 1, 6), [1, 1, 1]);
});

test('a transform that runs off to huge numbers is refused with a way out', () => {
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { scale: 1000 }, count: 256 }), /grows past.*smaller scale/);
});

test('bad transform input names the value and what to pass', () => {
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', count: 2 }), /transform undefined.*needs a step/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { scale: 0 }, count: 2 }), /transform\.scale 0.*positive factors/);
  // A mirroring step would leave every other copy inside out.
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { scale: [-1, 1, 1] }, count: 2 }), /transform\.scale.*add a mirror after the array/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1], count: 2 }), /neither flattens nor mirrors/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { rotation: [1, 2] }, count: 2 }), /transform\.rotation.*3 finite numbers/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { rotation: [0, 0, 0, 0] }, count: 2 }), /not all 0/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: { spin: 1 }, count: 2 }), /transform\.spin.*one of translation, rotation, scale/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: [1, 2, 3], count: 2 }), /transform \[1,2,3\]/);
  assert.throws(() => arrayMeshShaped(box(), { shape: 'transform', transform: {}, offset: [1, 0, 0], count: 2 }), /offset.*left out with shape "transform"/);
  assert.throws(() => arrayMeshShaped(box(), { transform: {}, count: 2 }), /transform.*used with shape "transform"/);
});

test('caps of width 0.5 on a 3 copy line sit one step before the first copy and after the last', () => {
  const cap = box(0.5);
  const result = arrayMeshShaped(box(), { count: 3, startCap: cap, endCap: cap });
  // 3 copies of 8 vertices and 6 faces, plus 2 caps of the same count.
  assert.equal(result.vertexCount, 40);
  assert.equal(result.faceCount, 30);
  const bounds = meshBounds(result);
  assertClose(bounds.min, [-1, 0, 0]);
  assertClose(bounds.max, [3.5, 1, 1]);
});

test('one cap moves only its own end and a cap is not drawn by the other option', () => {
  const cap = box(0.5);
  const endOnly = meshBounds(arrayMeshShaped(box(), { count: 3, endCap: cap }));
  assertClose(endOnly.min, [0, 0, 0]);
  assertClose(endOnly.max, [3.5, 1, 1]);
  const startOnly = meshBounds(arrayMeshShaped(box(), { count: 3, startCap: cap }));
  assertClose(startOnly.min, [-1, 0, 0]);
  assertClose(startOnly.max, [3, 1, 1]);
});

test('merge welds across the caps: 5 unit boxes in a row are one solid of 24 vertices and 22 faces', () => {
  const result = arrayMeshShaped(box(), { count: 3, merge: 0.001, startCap: box(), endCap: box() });
  assert.equal(result.vertexCount, 4 * 6);
  assert.equal(result.faceCount, 4 * 5 + 2);
  const bounds = meshBounds(result);
  assertClose(bounds.min, [-1, 0, 0]);
  assertClose(bounds.max, [4, 1, 1]);
});

test('caps follow the step of a transform array and of a fixed offset', () => {
  const cap = box(0.5);
  const moved = arrayMeshShaped(box(), { shape: 'transform', transform: { translation: [2, 0, 0] }, count: 2, startCap: cap, endCap: cap });
  const bounds = meshBounds(moved);
  // The start cap is one step back (x -2 to -1.5) and the end cap two steps on (x 4 to 4.5).
  assertClose(bounds.min, [-2, 0, 0]);
  assertClose(bounds.max, [4.5, 1, 1]);
  const offset = meshBounds(arrayMeshShaped(box(), { count: 2, offset: [0, 3, 0], relativeOffset: [0, 0, 0], endCap: cap }));
  assertClose(offset.max, [1, 7, 1]);
});

test('caps are refused with a circle or a curve, and a cap must be a mesh or a geometry record', () => {
  assert.throws(() => arrayMeshShaped(box(), { shape: 'circle', count: 3, endCap: box() }), /endCap.*left out with shape "circle"/);
  assert.throws(() => arrayMeshShaped(box(), { count: 3, endCap: 5 }), /endCap 5.*a mesh, a recipe geometry/);
  assert.throws(() => arrayMeshShaped(box(), { count: 3, endCap: { geometry: 'post' } }), /names recipe geometry/);
});

test('a plain array and a line given as a transform place the same positions', () => {
  const unitCube = box();
  assert.deepEqual(Array.from(arrayMeshShaped(unitCube, { count: 3 }).positions), Array.from(arrayMesh(unitCube, { count: 3 }).positions));
  const viaTransform = arrayMeshShaped(unitCube, { shape: 'transform', transform: { translation: [1, 0, 0] }, count: 3 });
  assert.deepEqual(Array.from(viaTransform.positions), Array.from(arrayMesh(unitCube, { count: 3 }).positions));
});

const part = (id, extra = {}) => ({ id, type: 'mesh', base: { type: 'box', bevel: 0 }, ...extra });

function sceneWith(stack, extraGeometries = []) {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [part('row', { stack }), ...extraGeometries],
    materials: [{ id: 'm', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'row', geometry: 'row', material: 'm' }],
  }, { maxVertices: 100_000 });
}

test('the recipe edit and stack node take transform and caps named by a geometry or a primitive', () => {
  const resolveCutter = reference => {
    if (reference.geometry === 'post') return box(0.5);
    return box(0.25);
  };
  const resolveJoinMesh = geometry => resolveCutter({ geometry });
  const resolvers = { resolveCutter, resolveJoinMesh };
  const edits = [{ op: 'array', count: 3, startCap: { geometry: 'post' }, endCap: { type: 'box', size: [1, 1, 1] } }];
  const result = applyMeshEdits(box(), edits, resolvers);
  const bounds = meshBounds(result.mesh);
  assertClose(bounds.min, [-1, 0, 0]);
  assertClose(bounds.max, [3.25, 1, 1]);
  const stack = evaluateMeshStack(box(), [{ op: 'array', shape: 'transform', transform: { translation: [2, 0, 0] }, count: 2, endCap: { geometry: 'post' } }], resolvers);
  assertClose(meshBounds(stack.mesh).max, [4.5, 1, 1]);
  assert.throws(() => applyMeshEdits(box(), [{ op: 'array', count: 2, endCap: { geometry: 'post', type: 'box' } }], resolvers), /edits\[0\]\.endCap/);
  assert.throws(() => applyMeshEdits(box(), [{ op: 'array', shape: 'transform', count: 2 }], resolvers), /edits\[0\]\.transform/);
});

test('a scene recipe array reads its caps from another geometry and names a missing one', () => {
  const stack = [{ op: 'array', count: 2, endCap: { geometry: 'post' } }];
  const found = sceneWith(stack, [part('post')]).inspectMeshes().meshes.find(entry => entry.geometry === 'row');
  assert.equal(found.ok, true);
  assert.equal(found.counts.vertices, 24);
  assert.throws(() => sceneWith(stack), /post/);
});
