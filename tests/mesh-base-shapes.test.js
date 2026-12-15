import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaseShape, BASE_SHAPES, BASE_SHAPE_NAMES } from '../src/mesh-base-shapes.js';
import { loadBaseShapes, lintMesh } from '../src/mesh.js';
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
  test(`head at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
    assertShapeDetail('head', detail, shapeAt);
  });
}

test('head region groups and tags cover every vertex and face', () => {
  assertShapeRegionsAndTags('head', shapeAt);
});

test('head gives the same bytes for the same options', () => {
  assertShapeDeterministic('head');
});

test('head keeps its height for the smallest and the largest size', () => {
  assertShapeSizeBounds('head');
});

test('head stays solid, symmetric and free of sliver faces at the ends of every proportion range', () => {
  assertShapeProportionExtremes('head');
});

test('the proportion parameters change the shape', () => {
  const widthOf = mesh => {
    let widest = 0;
    for (let offset = 0; offset < mesh.positions.length; offset += 3) widest = Math.max(widest, Math.abs(mesh.positions[offset]));
    return widest;
  };
  assert.ok(widthOf(createBaseShape('biped', { detail: 0, limbThickness: 1.4 })) !== widthOf(createBaseShape('biped', { detail: 0, limbThickness: 0.8 })));
  assert.ok(widthOf(createBaseShape('bust', { detail: 0, shoulderWidth: 1.3 })) > widthOf(createBaseShape('bust', { detail: 0, shoulderWidth: 0.8 })));
  const fingerTop = createBaseShape('hand', { detail: 0, fingerLength: 1.2 });
  const shortFingers = createBaseShape('hand', { detail: 0, fingerLength: 0.8 });
  const palmShare = mesh => mesh.attributes.face['tag:palm'].data.reduce((total, flag) => total + flag, 0) / mesh.faceCount;
  assert.ok(palmShare(fingerTop) < palmShare(shortFingers), 'longer fingers leave the palm a smaller share of the surface');
});

test('the head sockets are mirror symmetric: every vertex has a mirror vertex within 1e-6', () => {
  for (const name of ['head', 'bust']) {
    const mesh = shapeAt(name, 1);
    const positions = mesh.positions;
    const cells = new Map();
    const cellOf = (x, y, z) => `${Math.round(x * 1e4)}|${Math.round(y * 1e4)}|${Math.round(z * 1e4)}`;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const key = cellOf(positions[offset], positions[offset + 1], positions[offset + 2]);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(offset);
    }
    let unmatched = 0;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const x = -positions[offset];
      const y = positions[offset + 1];
      const z = positions[offset + 2];
      let found = false;
      for (const dx of [-1, 0, 1]) {
        for (const dy of [-1, 0, 1]) {
          for (const dz of [-1, 0, 1]) {
            const candidates = cells.get(cellOf(x + dx * 1e-4, y + dy * 1e-4, z + dz * 1e-4)) ?? [];
            if (candidates.some(other => Math.hypot(positions[other] - x, positions[other + 1] - y, positions[other + 2] - z) < 1e-6)) found = true;
          }
        }
      }
      if (!found) unmatched++;
    }
    assert.equal(unmatched, 0, `${name}: ${unmatched} vertices have no mirror vertex within 1e-6`);
  }
});

test('the mesh entry loads the base shapes on demand and the result passes the mesh lint', async () => {
  const loaded = await loadBaseShapes();
  assert.equal(loaded.createBaseShape, createBaseShape);
  assert.equal(loaded.BASE_SHAPES, BASE_SHAPES);
  assert.deepEqual(loaded.BASE_SHAPE_NAMES, BASE_SHAPE_NAMES);
  assert.equal(await loadBaseShapes(), loaded, 'repeated calls share one module');
  for (const name of BASE_SHAPE_NAMES) assert.equal(lintMesh(shapeAt(name, 0)).ok, true, name);
});

test('bad options name the option, what was passed and what to pass', () => {
  const refusals = [
    ['biped', { size: 0 }, /size was 0; pass a number from 0\.01 to 4/],
    ['biped', { size: 'tall' }, /size was "tall"; pass a number from 0\.01 to 4/],
    ['biped', { size: Number.NaN }, /size was NaN; pass a number/],
    ['biped', { detail: 4 }, /detail was 4; pass a whole number from 0 to 3/],
    ['biped', { detail: 1.5 }, /detail was 1\.5; pass a whole number from 0 to 3/],
    ['biped', { headScale: 3 }, /headScale was 3; pass a number from 0\.7 to 1\.5/],
    ['quadruped', { tailLength: 0 }, /tailLength was 0; pass a number from 0\.5 to 1\.5/],
    ['hand', { fingerLength: 5 }, /fingerLength was 5; pass a number from 0\.8 to 1\.2/],
    ['hand', { side: 'up' }, /side was "up"; pass left or right/],
    ['head', { side: 'left' }, /unknown option side; pass any of size, detail, maxVertices, jawWidth, noseSize/],
    ['head', { fingerLength: 1 }, /unknown option fingerLength/],
    ['head', { maxVertices: 5 }, /maxVertices was 5; pass a whole number from 100 to 1000000/],
    ['head', [], /options must be an object/],
    ['tail', {}, /unknown shape "tail"; pass one of head, bust, hand, biped, quadruped/],
  ];
  for (const [name, options, message] of refusals) assert.throws(() => createBaseShape(name, options), message, `${name} ${JSON.stringify(options)}`);
});
