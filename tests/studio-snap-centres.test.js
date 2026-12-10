import assert from 'node:assert/strict';
import test from 'node:test';
import { SNAP_TARGET_IDS, resolvePointerSnapDelta, usesOwnPoints } from '../src/studio-snapping.js';

function cubePart() {
  const positions = [];
  for (const z of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const x of [-1, 1]) {
        positions.push(x, y, z);
      }
    }
  }
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const indices = quads.flatMap(([first, second, third, fourth]) => [first, second, third, first, third, fourth]);
  return { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], geometry: { positions, indices } };
}

const sharedParts = [cubePart()];

// A flat view down the z axis: world x and y are pixels times a hundred.
const projectPoint = point => ({ x: point[0] * 100, y: point[1] * 100, depth: -point[2], visible: true });

function resolve(target, pointer, queryCache = {}) {
  return resolvePointerSnapDelta({
    target,
    pointer,
    ray: null,
    freeWorldDelta: [0, 0, 0],
    basePivot: [5, 5, 5],
    ownPoints: [[5, 5, 5]],
    candidateParts: sharedParts,
    projectPoint,
    queryCache,
    cacheKey: null,
  });
}

test('the two centre targets are in the picker order and move the object own vertices', () => {
  assert.deepEqual(SNAP_TARGET_IDS, ['increment', 'vertex', 'edge', 'edge-center', 'face', 'face-center']);
  assert.equal(usesOwnPoints('edge-center'), true);
  assert.equal(usesOwnPoints('face-center'), true);
  assert.equal(usesOwnPoints('increment'), false);
});

test('edge-center lands an own vertex on the middle of an edge and marks it', () => {
  const resolved = resolve('edge-center', { x: 0.5, y: 100.5 });
  assert.deepEqual(resolved.marker, [0, 1, 1]);
  assert.deepEqual(resolved.delta, [-5, -4, -4]);
});

test('face-center lands on the middle of the whole face and ignores the diagonal', () => {
  const resolved = resolve('face-center', { x: 0.5, y: -0.5 });
  assert.deepEqual(resolved.marker, [0, 0, 1]);
  assert.equal(resolve('edge-center', { x: 0.5, y: -0.5 }).delta, null);
});

test('nothing in reach leaves the move free, and the index is reused between moves', () => {
  const cache = {};
  assert.equal(resolve('face-center', { x: 400, y: 400 }, cache).delta, null);
  const firstIndex = cache.centreIndex;
  resolve('face-center', { x: 0, y: 0 }, cache);
  assert.equal(cache.centreIndex, firstIndex);
});

// Local x scaled by 2 then turned a quarter about z, y kept, z halved, moved to (3, 2, 1): a point (x, y, z) lands on (3 - y, 2 + 2x, 1 + z / 2).
const movedPart = () => ({ ...cubePart(), matrix: [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 0.5, 0, 3, 2, 1, 1] });

function resolveOnMovedPart(target, pointer) {
  return resolvePointerSnapDelta({
    target,
    pointer,
    ray: null,
    freeWorldDelta: [0, 0, 0],
    basePivot: [0, 0, 0],
    ownPoints: [[0, 0, 0]],
    candidateParts: [movedPart()],
    projectPoint,
    queryCache: {},
    cacheKey: null,
  });
}

test('edge-center of a turned, stretched and moved part is the world midpoint of the edge', () => {
  const resolved = resolveOnMovedPart('edge-center', { x: 300, y: 400 });
  assert.deepEqual(resolved.marker, [3, 4, 1.5]);
  assert.deepEqual(resolved.delta, [3, 4, 1.5]);
});

test('face-center of a turned, stretched and moved part is the world middle of the face', () => {
  const side = resolveOnMovedPart('face-center', { x: 300, y: 400 });
  assert.deepEqual(side.marker, [3, 4, 1]);
  const front = resolveOnMovedPart('face-center', { x: 300, y: 200 });
  assert.deepEqual(front.marker, [3, 2, 1.5]);
});
