import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaseShape } from '../src/mesh-base-shapes.js';
import {
  assertMirrorImages,
  assertShapeDetail,
  assertShapeDeterministic,
  assertShapeProportionExtremes,
  assertShapeRegionsAndTags,
  assertShapeSizeBounds,
  createShapeCache,
  inspect,
} from './helpers/mesh-base-shapes.js';

const shapeAt = createShapeCache();

for (const detail of [0, 1, 2, 3]) {
  test(`hand at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
    assertShapeDetail('hand', detail, shapeAt);
  });
}

test('hand region groups and tags cover every vertex and face', () => {
  assertShapeRegionsAndTags('hand', shapeAt);
});

test('hand gives the same bytes for the same options', () => {
  assertShapeDeterministic('hand');
});

test('hand keeps its height for the smallest and the largest size', () => {
  assertShapeSizeBounds('hand');
});

test('hand stays solid, symmetric and free of sliver faces at the ends of every proportion range', () => {
  assertShapeProportionExtremes('hand');
});

test('a right hand is the exact mirror image of the left hand with the same faces', () => {
  const left = shapeAt('hand', 1);
  const right = createBaseShape('hand', { detail: 1, side: 'right' });
  assertMirrorImages(right, left);
  assert.ok(inspect(right).volume > 0, 'winding stays outward after mirroring');
  assert.equal(right.faceCount, left.faceCount);
  assert.notDeepEqual(Buffer.from(right.positions.buffer), Buffer.from(left.positions.buffer));
});
