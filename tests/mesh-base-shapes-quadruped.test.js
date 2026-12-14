import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaseShape } from '../src/mesh-base-shapes.js';
import {
  assertShapeDetail,
  assertShapeDeterministic,
  assertShapeProportionExtremes,
  assertShapeRegionsAndTags,
  assertShapeSizeBounds,
  createShapeCache,
} from './helpers/mesh-base-shapes.js';

const shapeAt = createShapeCache();

for (const detail of [0, 1, 2, 3]) {
  test(`quadruped at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
    assertShapeDetail('quadruped', detail, shapeAt);
  });
}

test('quadruped region groups and tags cover every vertex and face', () => {
  assertShapeRegionsAndTags('quadruped', shapeAt);
});

test('quadruped gives the same bytes for the same options', () => {
  assertShapeDeterministic('quadruped');
});

test('quadruped keeps its height for the smallest and the largest size', () => {
  assertShapeSizeBounds('quadruped');
});

test('quadruped stays solid, symmetric and free of sliver faces at the ends of every proportion range', () => {
  assertShapeProportionExtremes('quadruped');
});

test('a call far over the cap is refused from an estimate, before the cage is built', () => {
  const cageVertices = shapeAt('quadruped', 0).vertexCount;
  const refusedAt = performance.now();
  assert.throws(() => createBaseShape('quadruped', { detail: 3, maxVertices: 1000 }), /would build about (\d+) vertices/);
  const refusalMilliseconds = performance.now() - refusedAt;
  const message = (() => { try { createBaseShape('quadruped', { detail: 3, maxVertices: 1000 }); } catch (error) { return error.message; } return ''; })();
  const cageEstimate = Number(/the cage is about (\d+) vertices/.exec(message)?.[1]);
  assert.ok(Math.abs(cageEstimate - cageVertices) / cageVertices < 0.15, `estimated cage ${cageEstimate} against built ${cageVertices}`);
  assert.ok(refusalMilliseconds < 500, `refusal took ${refusalMilliseconds} ms; building the cage takes about a second`);
});
