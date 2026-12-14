import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMeshData } from '../src/mesh-data.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';
import { loadShapeBlend } from '../src/mesh.js';

const { blendFromShape, propagateToShapes, setVertexCrease } = await loadShapeBlend();

// Three vertices at (0,0,0) (2,0,0) (0,4,0). `smile` moves them by (1,0,0) (0,2,0) (0,0,6); `wink` by (2,0,0) (0,3,0) (0,0,0).
function threeVertexGeometry() {
  return {
    positions: Float32Array.of(0, 0, 0, 2, 0, 0, 0, 4, 0),
    morphTargets: [
      { positions: Float32Array.of(1, 0, 0, 0, 2, 0, 0, 0, 6) },
      { positions: Float32Array.of(2, 0, 0, 0, 3, 0, 0, 0, 0) },
    ],
    morphTargetNames: ['smile', 'wink'],
  };
}

const bytesOf = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('hex');

function cubeMesh() {
  const positions = new Float32Array(24);
  for (let vertex = 0; vertex < 8; vertex++) {
    positions.set([vertex & 1 ? 1 : -1, vertex & 2 ? 1 : -1, vertex & 4 ? 1 : -1], vertex * 3);
  }
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from([0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3]),
  });
}

test('blend at 0.5 moves the selected vertices halfway to the shape and leaves the others byte for byte', () => {
  const geometry = threeVertexGeometry();
  const { geometry: blended, changedVertices } = blendFromShape(geometry, { shape: 'smile', factor: 0.5, selection: { vertices: [0, 2] } });
  assert.deepEqual(Array.from(blended.positions), [0.5, 0, 0, 2, 0, 0, 0, 4, 3]);
  assert.equal(bytesOf(blended.positions.subarray(3, 6)), bytesOf(geometry.positions.subarray(3, 6)));
  assert.equal(changedVertices, 2);
});

test('the factor reaches the shape at 1, overshoots at 2 and goes the other way when negative', () => {
  const geometry = threeVertexGeometry();
  const at = factor => Array.from(blendFromShape(geometry, { shape: 'smile', factor, selection: { vertices: [0] } }).geometry.positions.subarray(0, 3));
  assert.deepEqual(at(1), [1, 0, 0]);
  assert.deepEqual(at(2), [2, 0, 0]);
  assert.deepEqual(at(-1), [-1, 0, 0]);
  assert.deepEqual(at(0), [0, 0, 0]);
});

test('into a target shape, plain blend lerps toward the shape and add adds the shape offset', () => {
  const geometry = threeVertexGeometry();
  const selection = { vertices: [0] };
  // Vertex 0: base 0, wink offset 2, smile offset 1. Plain: 2 + 0.5 * (1 - 2) = 1.5. Add: 2 + 0.5 * 1 = 2.5.
  const plain = blendFromShape(geometry, { shape: 'smile', target: 'wink', factor: 0.5, selection }).geometry;
  const added = blendFromShape(geometry, { shape: 'smile', target: 'wink', factor: 0.5, add: true, selection }).geometry;
  assert.equal(plain.morphTargets[1].positions[0], 1.5);
  assert.equal(added.morphTargets[1].positions[0], 2.5);
  assert.deepEqual(Array.from(plain.positions), Array.from(geometry.positions));
  assert.equal(plain.morphTargets[0], geometry.morphTargets[0]);
  assert.equal(bytesOf(plain.morphTargets[1].positions.subarray(3)), bytesOf(geometry.morphTargets[1].positions.subarray(3)));
});

test('blending into the base with add gives the same numbers as the plain blend', () => {
  const geometry = threeVertexGeometry();
  const options = { shape: 'wink', factor: 0.25, selection: { all: true } };
  const plain = blendFromShape(geometry, options).geometry.positions;
  const added = blendFromShape(geometry, { ...options, add: true }).geometry.positions;
  assert.deepEqual(Array.from(plain), [0.5, 0, 0, 2, 0.75, 0, 0, 4, 0]);
  assert.deepEqual(Array.from(added), Array.from(plain));
});

test('blend does not mutate its input and gives the same bytes twice', () => {
  const geometry = threeVertexGeometry();
  const before = [bytesOf(geometry.positions), ...geometry.morphTargets.map(target => bytesOf(target.positions))];
  const options = { shape: 'smile', target: 'wink', factor: 0.3, selection: { vertices: [1, 0] } };
  const first = blendFromShape(geometry, options).geometry;
  const second = blendFromShape(geometry, options).geometry;
  assert.deepEqual([bytesOf(geometry.positions), ...geometry.morphTargets.map(target => bytesOf(target.positions))], before);
  assert.equal(bytesOf(first.morphTargets[1].positions), bytesOf(second.morphTargets[1].positions));
});

test('blend refuses bad input and says what to pass', () => {
  const geometry = threeVertexGeometry();
  const selection = { vertices: [0] };
  assert.throws(() => blendFromShape(geometry, { shape: 'frown', factor: 1, selection }), /"frown" is not a shape.*smile, wink/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', target: 'frown', factor: 1, selection }), /target "frown".*smile, wink/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', target: 'smile', factor: 1, selection }), /is the shape you blend from/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: 5, selection }), /from -4 to 4/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: Number.NaN, selection }), /finite number/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: 1 }), /selection is required.*vertices/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: 1, selection: { vertices: [3] } }), /vertex 3 does not exist.*3 vertices/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: 1, selection: { vertices: [] } }), /empty/);
  assert.throws(() => blendFromShape(geometry, { shape: 'smile', factor: 1, selection, speed: 2 }), /unknown option speed/);
  assert.throws(() => blendFromShape({ positions: geometry.positions }, { shape: 'smile', factor: 1, selection }), /no shape keys/);
});

test('propagate zeroes the selected vertices of every shape and counts what changed', () => {
  const geometry = threeVertexGeometry();
  const { geometry: propagated, changedVertices, changedShapes } = propagateToShapes(geometry, { selection: { vertices: [0, 1] } });
  assert.deepEqual(Array.from(propagated.morphTargets[0].positions), [0, 0, 0, 0, 0, 0, 0, 0, 6]);
  assert.deepEqual(Array.from(propagated.morphTargets[1].positions), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(changedVertices, 2);
  assert.equal(changedShapes, 2);
});

test('propagate to a listed shape leaves the others, and counts only real changes', () => {
  const geometry = threeVertexGeometry();
  const listed = propagateToShapes(geometry, { selection: { vertices: [1] }, shapes: ['smile'] });
  assert.deepEqual(Array.from(listed.geometry.morphTargets[0].positions), [1, 0, 0, 0, 0, 0, 0, 0, 6]);
  assert.equal(listed.geometry.morphTargets[1], geometry.morphTargets[1]);
  assert.equal(listed.changedShapes, 1);
  const alreadyZero = propagateToShapes(geometry, { selection: { vertices: [2] }, shapes: ['wink'] });
  assert.equal(alreadyZero.changedVertices, 0);
  assert.equal(alreadyZero.changedShapes, 0);
});

test('after a base edit, propagate makes shapes agree with the base and propagateDelta keeps each shape offset', () => {
  const geometry = threeVertexGeometry();
  // Pull vertex 0 of the base by the smile shape twice: base x goes 0 to 2. The smile shape sat at 0 + 1 before the edit.
  const edited = blendFromShape(geometry, { shape: 'smile', factor: 2, selection: { vertices: [0] } }).geometry;
  assert.equal(edited.positions[0], 2);
  const shapeX = shaped => shaped.positions[0] + shaped.morphTargets[0].positions[0];
  assert.equal(shapeX(edited), 3, 'the offset is kept by default: new base 2 + old offset 1');
  const agreed = propagateToShapes(edited, { selection: { vertices: [0] } }).geometry;
  assert.equal(shapeX(agreed), 2, 'propagate: the shape sits at the new base');
  const kept = propagateToShapes(edited, { selection: { vertices: [0] }, propagateDelta: true });
  assert.equal(shapeX(kept.geometry), 3, 'propagateDelta: new base + (old shape - old base) = 2 + (1 - 0)');
  assert.equal(kept.changedShapes, 0);
  assert.equal(bytesOf(kept.geometry.morphTargets[0].positions), bytesOf(edited.morphTargets[0].positions));
});

test('propagate refuses bad input, does not mutate and is deterministic', () => {
  const geometry = threeVertexGeometry();
  const before = bytesOf(geometry.morphTargets[0].positions);
  const options = { selection: { vertices: [0, 1] } };
  const first = propagateToShapes(geometry, options).geometry.morphTargets[0].positions;
  const second = propagateToShapes(geometry, options).geometry.morphTargets[0].positions;
  assert.equal(bytesOf(first), bytesOf(second));
  assert.equal(bytesOf(geometry.morphTargets[0].positions), before);
  assert.throws(() => propagateToShapes(geometry, { selection: { vertices: [0] }, shapes: ['frown'] }), /"frown" is not a shape.*smile, wink/);
  assert.throws(() => propagateToShapes(geometry, { selection: { vertices: [0] }, shapes: [] }), /list shape names/);
  assert.throws(() => propagateToShapes(geometry, { shapes: ['smile'] }), /selection is required/);
  assert.throws(() => propagateToShapes(geometry, { selection: { vertices: [0] }, propagateDelta: 'yes' }), /true or false/);
  assert.throws(() => propagateToShapes(geometry, { selection: { vertices: [0] }, previousBase: geometry.positions }), /previousBase is not needed.*propagateDelta: true/);
});

test('setVertexCrease writes a point crease column, keeps other vertices and does not mutate', () => {
  const cube = cubeMesh();
  const first = setVertexCrease(cube, { selection: { vertices: [0] }, value: 3 });
  assert.equal(first.changedVertices, 1);
  assert.deepEqual(Array.from(first.mesh.attributes.point.crease.data), [3, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(cube.attributes.point.crease, undefined);
  const second = setVertexCrease(first.mesh, { selection: { vertices: [7] }, value: 0.5 });
  assert.deepEqual(Array.from(second.mesh.attributes.point.crease.data), [3, 0, 0, 0, 0, 0, 0, 0.5]);
  assert.equal(setVertexCrease(first.mesh, { selection: { vertices: [0] }, value: 3 }).changedVertices, 0);
  assert.equal(bytesOf(setVertexCrease(cube, { selection: { all: true }, value: 2 }).mesh.attributes.point.crease.data), bytesOf(new Float32Array(8).fill(2)));
});

test('setVertexCrease refuses bad input and says what to pass', () => {
  const cube = cubeMesh();
  assert.throws(() => setVertexCrease(cube, { selection: { vertices: [0] }, value: 11 }), /from 0 to 10/);
  assert.throws(() => setVertexCrease(cube, { selection: { vertices: [0] }, value: -1 }), /from 0 to 10/);
  assert.throws(() => setVertexCrease(cube, { selection: { vertices: [0] } }), /from 0 to 10/);
  assert.throws(() => setVertexCrease(cube, { selection: { vertices: [8] }, value: 1 }), /vertex 8 does not exist.*8 vertices/);
  assert.throws(() => setVertexCrease(cube, { value: 1 }), /selection is required/);
});

// The cube has corners at plus or minus 1. One Catmull-Clark level moves a corner (valence 3) to (F + 2R) / 3 with F = 1/3 and
// R = 2/3 per axis, so 5/9 of the way out; the same corner after two and three levels is 55/108 and 0.5015432 (measured on the
// code before this change).
const USUAL_CORNER = [5 / 9, 0.5092592835426331, 0.5015432238578796];

function cornerAfter(mesh, levels) {
  return subdivideMesh(mesh, { levels }).positions[0];
}

test('without a vertex crease, subdivision gives the bytes it gave before the attribute existed', () => {
  const digests = [1, 2, 3].map(levels => createHash('sha256').update(Buffer.from(subdivideMesh(cubeMesh(), { levels }).positions.buffer)).digest('hex'));
  assert.deepEqual(digests, [
    '8c797bc3db70f8a353df1348f738fca595f0241cf4e4e51b8781ee062a6941dc',
    'bb8bb0b07c7fbacd22803c4a0ee66c88f8f4835beaed9564e73ad0f71e9e9a8d',
    'fe605beb598f0d15a8c3a7bbcb9d25375da88f09466d3c4e882d85d4fdbf992a',
  ]);
  const zeroed = setVertexCrease(cubeMesh(), { selection: { all: true }, value: 0 }).mesh;
  assert.equal(bytesOf(subdivideMesh(zeroed, { levels: 3 }).positions), bytesOf(subdivideMesh(cubeMesh(), { levels: 3 }).positions));
});

test('a corner with crease 3 stays at its place for 3 levels while the other corners shrink to the usual positions', () => {
  const creased = setVertexCrease(cubeMesh(), { selection: { vertices: [0] }, value: 3 }).mesh;
  for (let levels = 1; levels <= 3; levels++) {
    const result = subdivideMesh(creased, { levels });
    assert.deepEqual(Array.from(result.positions.subarray(0, 3)), [-1, -1, -1], `level ${levels}`);
    assert.ok(Math.abs(result.positions[3] - USUAL_CORNER[levels - 1]) < 1e-6, `corner 1 after ${levels} levels: ${result.positions[3]}`);
  }
  assert.ok(Math.abs(cornerAfter(cubeMesh(), 1) + 5 / 9) < 1e-6);
});

test('the vertex crease drops by one per level, so crease 1 holds one level and then smooths', () => {
  const creased = setVertexCrease(cubeMesh(), { selection: { vertices: [0] }, value: 1 }).mesh;
  assert.deepEqual(Array.from(subdivideMesh(creased, { levels: 1 }).positions.subarray(0, 3)), [-1, -1, -1]);
  const afterThree = cornerAfter(creased, 3);
  assert.ok(afterThree > -1 && afterThree < -0.6, `crease 1 is gone after level 1, so level 2 and 3 smooth it: ${afterThree}`);
  const refined = subdivideMesh(setVertexCrease(cubeMesh(), { selection: { vertices: [0] }, value: 3 }).mesh, { levels: 2 });
  assert.equal(refined.attributes.point.crease.data[0], 1, 'crease 3 is 1 after two levels');
  assert.equal(refined.attributes.point.crease.data[refined.vertexCount - 1], 0, 'vertices added by a level start at 0');
});

test('crease 0.5 lands halfway between the smooth position and the corner after one level', () => {
  const half = setVertexCrease(cubeMesh(), { selection: { vertices: [0] }, value: 0.5 }).mesh;
  // Smooth is -5/9, the corner is -1, so halfway is -7/9.
  assert.ok(Math.abs(cornerAfter(half, 1) + 7 / 9) < 1e-6, `got ${cornerAfter(half, 1)}`);
  const afterThree = cornerAfter(half, 3);
  assert.ok(afterThree < -USUAL_CORNER[2] && afterThree > -1, `between the usual corner and the creased one: ${afterThree}`);
});

test('subdivision with a vertex crease is deterministic and does not mutate the mesh', () => {
  const creased = setVertexCrease(cubeMesh(), { selection: { vertices: [0, 5] }, value: 2 }).mesh;
  const before = bytesOf(creased.positions) + bytesOf(creased.attributes.point.crease.data);
  const first = subdivideMesh(creased, { levels: 2 });
  const second = subdivideMesh(creased, { levels: 2 });
  assert.equal(bytesOf(first.positions), bytesOf(second.positions));
  assert.equal(bytesOf(creased.positions) + bytesOf(creased.attributes.point.crease.data), before);
});

test('blend refuses a shape or base holding NaN and names the channel and component', () => {
  const nanShape = threeVertexGeometry();
  nanShape.morphTargets[0].positions[4] = NaN;
  assert.throws(() => blendFromShape(nanShape, { shape: 'smile', factor: 0, selection: { all: true } }), /shape "smile" offsets hold NaN at vertex 1, component y/);
  const infiniteBase = threeVertexGeometry();
  infiniteBase.positions[8] = Infinity;
  assert.throws(() => propagateToShapes(infiniteBase, { selection: { all: true } }), /base positions hold Infinity at vertex 2, component z/);
});

test('blending into a target works in offset space, so factor 0 keeps the offset next to a huge coordinate', () => {
  const huge = Math.fround(1e20);
  const geometry = {
    positions: Float32Array.of(huge, 0, 0),
    morphTargets: [{ positions: Float32Array.of(2, 0, 0) }, { positions: Float32Array.of(1, 0, 0) }],
    morphTargetNames: ['source', 'other'],
  };
  const kept = blendFromShape(geometry, { shape: 'source', factor: 0, target: 'other', selection: { all: true } });
  assert.equal(kept.geometry.morphTargets[1].positions[0], 1);
  assert.equal(kept.changedVertices, 0);
  const half = blendFromShape(geometry, { shape: 'source', factor: 0.5, target: 'other', selection: { all: true } });
  assert.equal(half.geometry.morphTargets[1].positions[0], 1.5);
});

test('blending into the base recomputes the normals of indexed geometry and leaves the input alone', () => {
  const geometry = {
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2),
    morphTargets: [{ positions: Float32Array.of(0, 0, 0, 0, 0, 0, 0, 0, 1) }],
    morphTargetNames: ['lift'],
  };
  const { geometry: blended } = blendFromShape(geometry, { shape: 'lift', factor: 1, selection: { vertices: [2] } });
  const root = Math.SQRT1_2;
  const expected = [0, -root, root];
  for (let vertex = 0; vertex < 3; vertex++) {
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(blended.normals[vertex * 3 + axis] - expected[axis]) < 1e-6);
  }
  assert.deepEqual(Array.from(geometry.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
});

test('a fully creased vertex stays exactly where it was even next to huge coordinates', () => {
  const huge = Math.fround(1e20);
  const tetrahedron = createMeshData({
    positions: Float32Array.of(1, 0, 0, huge, 0, 0, huge, 1, 0, huge, 0, 1),
    faceOffsets: Uint32Array.of(0, 3, 6, 9, 12),
    cornerVertices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
  });
  const creased = setVertexCrease(tetrahedron, { selection: { vertices: [0] }, value: 1 }).mesh;
  assert.equal(subdivideMesh(creased, { levels: 1 }).positions[0], 1);
});

test('subdivision refuses a point crease attribute that is not one number per vertex', () => {
  const cube = cubeMesh();
  const wide = createMeshData({
    positions: cube.positions,
    faceOffsets: cube.faceOffsets,
    cornerVertices: cube.cornerVertices,
    attributes: { point: { crease: { data: new Float32Array(16), size: 2 } } },
  });
  assert.throws(() => subdivideMesh(wide, { levels: 1 }), /2 values per vertex; pass one crease number per vertex/);
});

test('plain blend into a target at factor 1 writes the shape offset exactly next to a huge target offset', () => {
  const geometry = {
    positions: Float32Array.of(0, 0, 0),
    morphTargets: [{ positions: Float32Array.of(1, 0, 0) }, { positions: Float32Array.of(Math.fround(1e20), 0, 0) }],
    morphTargetNames: ['source', 'other'],
  };
  const reached = blendFromShape(geometry, { shape: 'source', factor: 1, target: 'other', selection: { all: true } });
  assert.equal(reached.geometry.morphTargets[1].positions[0], 1);
});

test('normals of a vertex that stays put do not mix with a vertex that was at the same place and moved', () => {
  const geometry = {
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, -1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
    morphTargets: [{ positions: Float32Array.of(0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }],
    morphTargetNames: ['lift'],
  };
  const { geometry: blended } = blendFromShape(geometry, { shape: 'lift', factor: 1, selection: { vertices: [0] } });
  assert.deepEqual(Array.from(blended.normals.subarray(9, 12)), [0, 0, 1]);
  for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(blended.normals[axis] - 1 / Math.sqrt(3)) < 1e-6, 'the moved vertex has the tilted normal');
});

test('normals of two vertices that an edit brings together stay apart', () => {
  const geometry = {
    positions: Float32Array.of(0, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0, 0, -1, 0, 0, 0, -1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
    morphTargets: [{ positions: Float32Array.of(0, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }],
    morphTargetNames: ['drop'],
  };
  const { geometry: blended } = blendFromShape(geometry, { shape: 'drop', factor: 1, selection: { vertices: [0] } });
  assert.deepEqual(Array.from(blended.positions.subarray(0, 3)), Array.from(blended.positions.subarray(9, 12)));
  assert.deepEqual(Array.from(blended.normals.subarray(9, 12)), [0, 0, 1]);
});
