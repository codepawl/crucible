import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMeshData } from '../src/mesh-data.js';
import { arrayMesh } from '../src/mesh-stack.js';
import { arrayMeshShaped } from '../src/mesh-array-shapes.js';
import './support/load-agent-scene-modules.mjs';
import { createAgentScene } from '../src/agent-scene.js';
import { applyMeshEdits, evaluateMeshStack, normalizeMeshEdits, normalizeMeshStack } from '../src/mesh-recipe.js';

// A unit cube spanning 0 to 1 on every axis, moved by `shift`.
function cube(shift = [0, 0, 0]) {
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  return createMeshData({
    positions: new Float32Array(corners.flatMap(corner => corner.map((value, axis) => value + shift[axis]))),
    faceOffsets: new Uint32Array([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: new Uint32Array([0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 2, 3, 7, 6, 1, 2, 6, 5, 0, 4, 7, 3]),
  });
}

// The centre of copy `copy` (8 vertices each) and where its local corner `vertex` landed.
function copyCentre(mesh, copy) {
  const centre = [0, 0, 0];
  for (let vertex = 0; vertex < 8; vertex++) for (let axis = 0; axis < 3; axis++) centre[axis] += mesh.positions[(copy * 8 + vertex) * 3 + axis] / 8;
  return centre;
}

function cornerOf(mesh, copy, vertex) {
  return Array.from(mesh.positions.slice((copy * 8 + vertex) * 3, (copy * 8 + vertex) * 3 + 3));
}

function assertClose(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-5, `${message ?? ''} expected ${expected} got ${actual}`));
}

function digest(mesh) {
  return createHash('sha256').update(Buffer.from(mesh.positions.buffer)).update(Buffer.from(mesh.cornerVertices.buffer)).update(Buffer.from(mesh.faceOffsets.buffer)).update(JSON.stringify(Object.keys(mesh.attributes.face ?? {}))).digest('hex').slice(0, 16);
}

test('plain arrays keep the exact bytes origin/main gave', () => {
  const pinned = [
    [{}, '2300570ccd8afa64'],
    [{ count: 3 }, '10ac1fd27ab7c500'],
    [{ count: 4, offset: [0.5, 1, 0], relativeOffset: [0, 0, 1] }, 'e10d544796e1f89a'],
    [{ count: 3, merge: 0.001 }, 'f64613f82baaf5e1'],
    [{ count: 1 }, '8362ba93ae40bea2'],
    [{ count: 5, name: 'x' }, 'e48e7943c478eb95'],
  ];
  for (const [options, expected] of pinned) {
    assert.equal(digest(arrayMesh(cube(), options)), expected, JSON.stringify(options));
    assert.equal(digest(arrayMeshShaped(cube(), options)), expected, `shaped ${JSON.stringify(options)}`);
  }
});

test('a circle of 4 copies about +y turns each copy a quarter turn around the centre', () => {
  const small = createMeshData({ ...cube([1.5, -0.5, -0.5]) });
  const result = arrayMeshShaped(small, { shape: 'circle', count: 4 });
  const radius = 2;
  assertClose(copyCentre(result, 0), [radius, 0, 0]);
  assertClose(copyCentre(result, 1), [0, 0, -radius]);
  assertClose(copyCentre(result, 2), [-radius, 0, 0]);
  assertClose(copyCentre(result, 3), [0, 0, radius]);
  // Local corner 1 sits +1 on x of the first copy's corner 0. Each turn carries that edge: +x, -z, -x, +z.
  const edges = [0, 1, 2, 3].map(copy => cornerOf(result, copy, 1).map((value, axis) => value - cornerOf(result, copy, 0)[axis]));
  assertClose(edges[0], [1, 0, 0]);
  assertClose(edges[1], [0, 0, -1]);
  assertClose(edges[2], [-1, 0, 0]);
  assertClose(edges[3], [0, 0, 1]);
});

test('a circle honours axis, centre and a partial angle that reaches both ends', () => {
  const small = cube([-0.5, -0.5, -0.5]);
  const result = arrayMeshShaped(small, { shape: 'circle', count: 3, axis: 'z', center: [0, 2, 0], angle: 180 });
  assertClose(copyCentre(result, 0), [0, 0, 0]);
  assertClose(copyCentre(result, 1), [2, 2, 0]);
  assertClose(copyCentre(result, 2), [0, 4, 0]);
});

test('fitLength picks floor(length / step) + 1 copies and can be told apart from count', () => {
  assert.equal(arrayMeshShaped(cube(), { fitLength: 2.5 }).vertexCount, 3 * 8);
  assert.equal(arrayMeshShaped(cube(), { fitLength: 3 }).vertexCount, 4 * 8);
  assert.equal(arrayMeshShaped(cube(), { fitLength: 0.5 }).vertexCount, 8);
  const stepped = arrayMeshShaped(cube(), { fitLength: 2.5, offset: [0.5, 0, 0], relativeOffset: [0, 0, 0] });
  assert.equal(stepped.vertexCount, 6 * 8);
  assertClose(copyCentre(stepped, 5), [3, 0.5, 0.5]);
});

test('a curve along an L places copies at equal arc lengths and turns +x along it', () => {
  const curve = [[0, 0, 0], [2, 0, 0], [2, 0, 2]];
  const result = arrayMeshShaped(cube(), { shape: 'curve', curve, count: 5 });
  const expectedPoints = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 0, 1], [2, 0, 2]];
  const expectedForward = [[1, 0, 0], [1, 0, 0], [1, 0, 0], [0, 0, 1], [0, 0, 1]];
  expectedPoints.forEach((point, copy) => {
    assertClose(cornerOf(result, copy, 0), point, `copy ${copy} origin`);
    const forward = cornerOf(result, copy, 1).map((value, axis) => value - point[axis]);
    assertClose(forward, expectedForward[copy], `copy ${copy} forward`);
  });
});

test('randomize repeats for one seed, changes with another and does nothing at zero amplitude', () => {
  const options = { count: 6, randomize: { seed: 5, translation: [0.2, 0.2, 0.2], rotation: [10, 20, 30], scale: 0.3 } };
  const first = arrayMeshShaped(cube(), options);
  const again = arrayMeshShaped(cube(), options);
  const other = arrayMeshShaped(cube(), { ...options, randomize: { ...options.randomize, seed: 6 } });
  assert.equal(digest(first), digest(again));
  assert.notEqual(digest(first), digest(other));
  assert.equal(digest(arrayMeshShaped(cube(), { count: 3, randomize: { seed: 9 } })), digest(arrayMesh(cube(), { count: 3 })));
  const slid = arrayMeshShaped(cube(), { count: 4, randomize: { seed: 1, translation: [0.5, 0, 0] } });
  for (let copy = 0; copy < 4; copy++) {
    const centre = copyCentre(slid, copy);
    assert.ok(Math.abs(centre[0] - (0.5 + copy)) <= 0.5 + 1e-6);
    assertClose([centre[1], centre[2]], [0.5, 0.5]);
  }
});

test('randomize scale of 0.5 stays within half a size either way', () => {
  const result = arrayMeshShaped(cube(), { count: 5, offset: [10, 0, 0], relativeOffset: [0, 0, 0], randomize: { seed: 2, scale: 0.5 } });
  for (let copy = 0; copy < 5; copy++) {
    const edge = cornerOf(result, copy, 1)[0] - cornerOf(result, copy, 0)[0];
    assert.ok(edge >= 0.5 - 1e-6 && edge <= 1.5 + 1e-6, `edge ${edge}`);
  }
});

test('the recipe edit takes the new fields and the old defaults are unchanged', () => {
  const [plain] = normalizeMeshEdits([{ op: 'array' }]);
  assert.deepEqual([plain.count, plain.offset, plain.relativeOffset, plain.shape], [2, [0, 0, 0], [1, 0, 0], undefined]);
  const [circle] = normalizeMeshEdits([{ op: 'array', shape: 'circle', count: 4 }]);
  assert.deepEqual([circle.axis, circle.center, circle.angle, circle.offset], ['y', [0, 0, 0], 360, undefined]);
  const [fit] = normalizeMeshEdits([{ op: 'array', fitLength: 2.5 }]);
  assert.equal(fit.count, 256);
  const applied = applyMeshEdits(cube([1.5, -0.5, -0.5]), [{ op: 'array', shape: 'circle', count: 4 }]);
  assertClose(copyCentre(applied.mesh ?? applied, 1), [0, 0, -2]);
});

test('bad input names the value and what to pass', () => {
  const bad = [
    [{ shape: 'spiral' }, /shape.*spiral.*one of line, circle, curve/s],
    [{ shape: 'circle', angle: 0 }, /angle.*0.*other than 0/s],
    [{ shape: 'circle', angle: 400 }, /angle.*400.*-360 to 360/s],
    [{ shape: 'circle', axis: 'w' }, /axis.*"w".*x, y, z/s],
    [{ shape: 'circle', offset: [1, 0, 0] }, /offset.*remove offset/s],
    [{ axis: 'y' }, /axis.*shape "circle"/s],
    [{ shape: 'curve' }, /curve.*2 to 64 points/s],
    [{ shape: 'curve', curve: [[0, 0, 0]] }, /curve.*2 to 64 points/s],
    [{ shape: 'curve', curve: [[1, 1, 1], [1, 1, 1]] }, /curve.*length/s],
    [{ fitLength: 0 }, /fitLength.*0/s],
    [{ fitLength: 2, count: 3 }, /count.*fitLength/s],
    [{ randomize: 3 }, /randomize.*3.*object/s],
    [{ randomize: { seeds: 1 } }, /randomize\.seeds.*one of seed/s],
    [{ randomize: { seed: -1 } }, /randomize\.seed.*-1.*0 to 4294967295/s],
    [{ randomize: { scale: 1 } }, /randomize\.scale.*0 to 0\.99/s],
    [{ randomize: { rotation: [0, 400, 0] } }, /randomize\.rotation.*0 to 360/s],
  ];
  for (const [options, pattern] of bad) {
    assert.throws(() => arrayMeshShaped(cube(), options), pattern, JSON.stringify(options));
    assert.throws(() => normalizeMeshEdits([{ op: 'array', ...options }]), pattern, `edit ${JSON.stringify(options)}`);
  }
});

test('fitLength that needs too many copies or has no step errors when it runs', () => {
  const tooMany = [{ op: 'array', fitLength: 1000 }];
  assert.throws(() => applyMeshEdits(cube(), tooMany), /fitLength 1000 needs 1001 copies.*at most 256/s);
  assert.throws(() => arrayMeshShaped(cube(), { fitLength: 1000 }), /fitLength 1000 needs 1001 copies.*at most 256/s);
  const noStep = { fitLength: 2, offset: [0, 0, 0], relativeOffset: [0, 0, 0] };
  assert.throws(() => arrayMeshShaped(cube(), noStep), /fitLength needs a copy step above 0/);
});

test('a fitLength array is refused up front by the vertex budget, like count', () => {
  const limits = { maxVertices: 100 };
  const byCount = /edits\[0\]\.count.*within 100 vertices.*from 255 copies|count.*255.*within 100 vertices/s;
  assert.throws(() => applyMeshEdits(cube(), [{ op: 'array', count: 255 }], limits), byCount);
  assert.throws(
    () => applyMeshEdits(cube(), [{ op: 'array', fitLength: 254 }], limits),
    /fitLength.*254.*within 100 vertices.*from 255 copies.*shorter fitLength/s,
  );
  assert.equal(applyMeshEdits(cube(), [{ op: 'array', fitLength: 2 }], limits).mesh.vertexCount, 3 * 8);
});

test('a fitLength stack node is refused up front and reports a finite bound for the scene estimate', () => {
  const stack = [{ op: 'array', fitLength: 254 }];
  assert.throws(() => evaluateMeshStack(cube(), stack, { maxVertices: 100 }), /fitLength.*254.*within 100 vertices.*from 255 copies/s);
  assert.equal(evaluateMeshStack(cube(), [{ op: 'array', fitLength: 2 }], { maxVertices: 100 }).mesh.vertexCount, 3 * 8);
  const [loose] = normalizeMeshStack([{ op: 'array', fitLength: 2 }]);
  assert.equal(loose.count, 256);
  const [fixed] = normalizeMeshStack([{ op: 'array', fitLength: 2.5, offset: [0.5, 0, 0], relativeOffset: [0, 0, 0] }]);
  assert.equal(fixed.count, 6);
});

test('a scene with a fitLength stack node is refused by the estimate, not by NaN', () => {
  const recipe = fitLength => ({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'row', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'array', fitLength }] }],
    materials: [{ id: 'm', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'row', geometry: 'row', material: 'm' }],
  });
  assert.throws(() => createAgentScene(recipe(254), { maxVertices: 1000 }), /vertices/);
  const scene = createAgentScene(recipe(2), { maxVertices: 100_000 });
  assert.equal(scene.inspectMeshes().meshes[0].ok, true);
});

test('a bad curve point names its index', () => {
  const curve = [[0, 0, 0], [1, 0, 0], [Number.NaN, 0, 0]];
  assert.throws(() => arrayMeshShaped(cube(), { shape: 'curve', curve, count: 3 }), /curve\[2\]/);
  assert.throws(() => arrayMeshShaped(cube(), { shape: 'curve', curve: [[0, 0, 0], null], count: 3 }), /curve\[1\]/);
});
