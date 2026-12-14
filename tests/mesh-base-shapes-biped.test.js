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
  tagExtent,
  widthAt,
} from './helpers/mesh-base-shapes.js';

const shapeAt = createShapeCache();

for (const detail of [0, 1, 2, 3]) {
  test(`biped at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
    assertShapeDetail('biped', detail, shapeAt);
  });
}

test('biped region groups and tags cover every vertex and face', () => {
  assertShapeRegionsAndTags('biped', shapeAt);
});

test('biped gives the same bytes for the same options', () => {
  assertShapeDeterministic('biped');
});

test('biped keeps its height for the smallest and the largest size', () => {
  assertShapeSizeBounds('biped');
});

test('biped stays solid, symmetric and free of sliver faces at the ends of every proportion range', () => {
  assertShapeProportionExtremes('biped');
});

test('the biped is 7 to 7.5 heads tall with a neck, a waist, a gap between the legs and feet about one head long', () => {
  const mesh = shapeAt('biped', 1);
  const head = tagExtent(mesh, 'head', 1);
  const headsTall = 1 / head.length;
  assert.ok(headsTall >= 7 && headsTall <= 7.5, `${headsTall} heads tall`);
  const neck = tagExtent(mesh, 'neck', 1);
  assert.ok(neck.length > 0.05, 'a neck column shows below the chin');
  const chest = widthAt(mesh, 'torso', 0.72, 0.78).width;
  const waist = widthAt(mesh, 'torso', 0.6, 0.62).width;
  const pelvis = widthAt(mesh, 'torso', 0.5, 0.52).width;
  assert.ok(chest > pelvis, `shoulders ${chest} wider than pelvis ${pelvis}`);
  assert.ok(waist < 0.85 * Math.min(chest, pelvis), `waist ${waist} narrower than chest ${chest} and pelvis ${pelvis}`);
  for (const height of [0.3, 0.4, 0.45]) assert.ok(2 * widthAt(mesh, 'leg.L', height, height + 0.01).gap > 0.03, `legs are apart at ${height}`);
  const footLength = tagExtent(mesh, 'leg.L', 2).length;
  assert.ok(footLength > 0.8 * head.length && footLength < 1.3 * head.length, `foot ${footLength} against head ${head.length}`);
});

test('a detail level that would pass the vertex cap is refused with the counts', () => {
  assert.throws(() => createBaseShape('biped', { detail: 3, maxVertices: 20000 }), /createBaseShape\(biped\): detail 3 would build about \d{5,} vertices, over maxVertices 20000; pass a smaller detail \(the cage is about \d+ vertices at detail 0\)/);
  const cageVertices = shapeAt('biped', 0).vertexCount;
  assert.doesNotThrow(() => createBaseShape('biped', { detail: 1, maxVertices: cageVertices * 4 + 100 }));
  assert.throws(() => createBaseShape('biped', { detail: 1, maxVertices: cageVertices * 2 }), /over maxVertices/);
});
