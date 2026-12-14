import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertShapeDetail,
  assertShapeDeterministic,
  assertShapeProportionExtremes,
  assertShapeRegionsAndTags,
  assertShapeSizeBounds,
  createShapeCache,
  tagExtent,
  widthAt,
} from './helpers/mesh-base-shapes.js';

const shapeAt = createShapeCache();

for (const detail of [0, 1, 2, 3]) {
  test(`bust at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
    assertShapeDetail('bust', detail, shapeAt);
  });
}

test('bust region groups and tags cover every vertex and face', () => {
  assertShapeRegionsAndTags('bust', shapeAt);
});

test('bust gives the same bytes for the same options', () => {
  assertShapeDeterministic('bust');
});

test('bust keeps its height for the smallest and the largest size', () => {
  assertShapeSizeBounds('bust');
});

test('bust stays solid, symmetric and free of sliver faces at the ends of every proportion range', () => {
  assertShapeProportionExtremes('bust');
});

test('the bust has a neck column about half the head width, with shoulders as wide as the chest and no step', () => {
  const mesh = shapeAt('bust', 1);
  const head = tagExtent(mesh, 'cranium', 1);
  const headWidth = widthAt(mesh, 'cranium', head.low, head.high).width;
  const jawLow = tagExtent(mesh, 'jaw', 1).low;
  const neckWidth = widthAt(mesh, 'neck', jawLow - 0.06, jawLow - 0.02).width;
  assert.ok(neckWidth > 0.4 * headWidth && neckWidth < 0.65 * headWidth, `neck ${neckWidth} against head ${headWidth}`);
  const chest = widthAt(mesh, 'chest', 0.05, 0.2).width;
  const shoulders = widthAt(mesh, 'shoulder.L', 0.1, 0.4).width * 2;
  assert.ok(chest > 0.85 * shoulders, `chest ${chest} against shoulders ${shoulders}`);
});
