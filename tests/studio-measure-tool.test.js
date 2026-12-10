import assert from 'node:assert/strict';
import test from 'node:test';
import { measureQuery } from '../src/agent-measure.js';
import { STUDIO_MEASURE_KINDS, measureResult, snappedPoint, wallThickness, workingUnit } from '../src/studio-measure-tool.js';

// A unit cube from (0,0,0) to (1,1,1), 12 triangles.
const CUBE = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]),
};
const PLANE = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
const moveBy = (x, y, z) => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const unitOutput = units => ({ width: 1920, height: 1080, fps: 24, units });
const recipeOf = units => ({ ...(units ? { output: unitOutput(units) } : {}), nodes: [{ id: 'near' }, { id: 'far' }] });
const partsOf = (farShift = 3) => [
  { name: 'near', geometry: CUBE, matrix: moveBy(0, 0, 0) },
  { name: 'far', geometry: CUBE, matrix: moveBy(farShift, 0, 0) },
];

test('two clicked points measure their straight distance in the working unit', () => {
  const picks = [{ point: [0, 0, 0] }, { point: [3, 4, 0] }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks });
  assert.deepEqual(result.lines, ['5.00 m']);
  assert.equal(result.values.centreDistance, 5);
  assert.deepEqual(result.labelAt, [1.5, 2, 0]);
  const inMillimetres = measureResult({ measureQuery, recipe: recipeOf('mm'), parts: partsOf(), kind: 'distance', picks });
  assert.deepEqual(inMillimetres.lines, ['5000 mm']);
});

test('two clicked objects give the centre distance and the exact surface gap', () => {
  const picks = [{ point: [0.5, 0.5, 1], nodeId: 'near', object: true }, { point: [3.5, 0.5, 1], nodeId: 'far', object: true }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(3), kind: 'distance', picks });
  assert.deepEqual(result.lines, ['Gap 2.00 m', 'Centres 3.00 m']);
  assert.equal(result.values.surfaceGap, 2);
  assert.deepEqual(result.anchors, [[0.5, 0.5, 0.5], [3.5, 0.5, 0.5]]);
});

test('a point against an object reads the gap to its surface', () => {
  const picks = [{ point: [5, 0.5, 0.5] }, { point: [0.5, 0.5, 1], nodeId: 'near', object: true }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks });
  assert.equal(result.values.surfaceGap, 4);
});

test('three clicks measure the angle at the corner in degrees', () => {
  const picks = [{ point: [1, 0, 0] }, { point: [0, 0, 0] }, { point: [0, 1, 0] }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'angle', picks });
  assert.deepEqual(result.lines, ['90.0°']);
  assert.deepEqual(result.labelAt, [0, 0, 0]);
  assert.equal(result.anchors.length, 3);
});

test('a distance on a node that no part draws names the problem', () => {
  const picks = [{ point: [0, 0, 0], nodeId: 'ghost', object: true }, { point: [1, 0, 0] }];
  assert.throws(() => measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks }), /measure/);
});

test('thickness casts inward against the normal to the opposite wall', () => {
  const wall = wallThickness(partsOf()[0], [0.5, 0.5, 1], [0, 0, 1]);
  assert.ok(Math.abs(wall.distance - 1) < 1e-4);
  assert.ok(Math.abs(wall.farPoint[2]) < 1e-4);
  const moved = wallThickness({ geometry: CUBE, matrix: moveBy(2, 0, 0) }, [2.5, 1, 0.5], [0, 1, 0]);
  assert.ok(Math.abs(moved.distance - 1) < 1e-4);
});

test('thickness reports no wall where the surface has nothing behind it', () => {
  assert.equal(wallThickness({ geometry: PLANE, matrix: moveBy(0, 0, 0) }, [0.5, 0, 0.5], [0, 1, 0]), null);
  const picks = [{ point: [0.5, 0, 0.5], partId: 'sheet', normal: [0, 1, 0] }];
  const parts = [{ name: 'sheet', geometry: PLANE, matrix: moveBy(0, 0, 0) }];
  const result = measureResult({ measureQuery, recipe: { nodes: [] }, parts, kind: 'thickness', picks });
  assert.deepEqual(result.lines, ['No opposite wall']);
});

test('thickness prints in the working unit', () => {
  const picks = [{ point: [0.5, 0.5, 1], partId: 'near', normal: [0, 0, 1] }];
  const result = measureResult({ measureQuery, recipe: recipeOf('cm'), parts: partsOf(), kind: 'thickness', picks });
  assert.deepEqual(result.lines, ['100 cm']);
});

test('a click near a vertex snaps to it, and elsewhere keeps the surface point', () => {
  const project = ([x, y]) => ({ x: x * 100, y: y * 100, depth: 0 });
  const parts = partsOf();
  assert.deepEqual(snappedPoint({ parts, project, pointer: { x: 103, y: 2 }, hitPoint: [1.03, 0.02, 0] }), [1, 0, 0]);
  assert.deepEqual(snappedPoint({ parts, project, pointer: { x: 50, y: 50 }, hitPoint: [0.5, 0.5, 0] }), [0.5, 0.5, 0]);
});

test('the working unit is the scene output unit, metres by default', () => {
  assert.equal(workingUnit({}), 'm');
  assert.equal(workingUnit({ output: unitOutput('ft') }), 'ft');
  assert.deepEqual(STUDIO_MEASURE_KINDS.map(kind => kind.id), ['distance', 'angle', 'thickness']);
});
