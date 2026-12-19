import test from 'node:test';
import assert from 'node:assert/strict';
import { flushOrderOf } from '../src/depth-layer.js';
import { resolveFlushParts } from '../src/coplanar-overlap.js';

// Issue #4378: two GLBs from one script (same mesh, same node transform) placed as two nodes. One is hidden, or parked
// below the floor later by a translation track; the visible one drew as loose fragments, because its faces were cut away
// under the twin's and only its faces too small to cut (under 1 cm2) were left.

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function quadCorners(x, z, width, depth, height) {
  return [x, height, z, x, height, z + depth, x + width, height, z + depth, x + width, height, z];
}

// A panel: one large face and a small bevel face of 5 mm by 5 mm, which a flush pair ranks instead of cuts.
// Each call makes new arrays, as two separately loaded GLBs do.
function panelGeometry() {
  const quads = [quadCorners(0, 0, 1, 1, 0), quadCorners(2, 0, 0.005, 0.005, 0)];
  const indices = [];
  for (let quad = 0; quad < quads.length; quad++) indices.push(quad * 4, quad * 4 + 1, quad * 4 + 2, quad * 4, quad * 4 + 2, quad * 4 + 3);
  return { positions: new Float32Array(quads.flat()), indices: new Uint32Array(indices) };
}

function panelPart(name, extra = {}) {
  return { name, geometry: panelGeometry(), matrix: new Float32Array(IDENTITY), material: {}, ...extra };
}

// The triangles a part draws: its cut geometry when it has one, sorted so the rank order does not matter.
function drawnTriangles(part) {
  const { positions, indices } = flushOrderOf(part)?.geometry ?? part.geometry;
  const triangles = [];
  for (let index = 0; index < indices.length; index += 3) {
    const corners = [0, 1, 2].map(corner => Array.from(positions.subarray(indices[index + corner] * 3, indices[index + corner] * 3 + 3)).join(','));
    triangles.push(corners.join(' '));
  }
  return triangles.sort();
}

function assertWhole(part) {
  assert.deepEqual(drawnTriangles(part), drawnTriangles({ geometry: part.geometry }), `${part.name} must draw every triangle of its geometry`);
}

test('a hidden twin of a visible GLB part does not cut the visible one (#4378)', () => {
  for (const hiddenField of [{ visible: false }, { visibility: { visible: false } }]) {
    for (const hiddenFirst of [false, true]) {
      const shown = panelPart('panel-shown');
      const hidden = panelPart('panel-hidden', hiddenField);
      resolveFlushParts(hiddenFirst ? [hidden, shown] : [shown, hidden]);
      assertWhole(shown);
    }
  }
});

test('a hidden part never cuts the face under it, even when it is not a twin (#4378)', () => {
  const wall = { name: 'wall', geometry: { positions: new Float32Array(quadCorners(0, 0, 4, 4, 0)), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, matrix: new Float32Array(IDENTITY), material: {} };
  const cover = { name: 'cover', geometry: { positions: new Float32Array(quadCorners(1, 1, 1, 1, 0)), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, matrix: new Float32Array(IDENTITY), material: {}, visible: false };
  resolveFlushParts([wall, cover]);
  assertWhole(wall);
});

test('a twin that a translation track moves later does not leave the visible one in fragments (#4378)', () => {
  // The scene ranks its rest parts before the pose is published, so the twin is ranked at the rest pose, where it covers
  // the visible panel exactly, and nothing on the part says it moves.
  const shown = panelPart('panel-shown');
  const parked = panelPart('panel-parked');
  resolveFlushParts([shown, parked]);
  // The track parks the twin 50 m below the floor.
  parked.matrix[13] = -50;
  assertWhole(shown);
  assertWhole(parked);
});

test('a cut still settles two different static visible parts on one plane (#4378)', () => {
  const wall = { name: 'wall', geometry: { positions: new Float32Array(quadCorners(0, 0, 4, 4, 0)), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, matrix: new Float32Array(IDENTITY), material: {} };
  const plaque = { name: 'plaque', geometry: { positions: new Float32Array(quadCorners(1, 1, 1, 1, 0)), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, matrix: new Float32Array(IDENTITY), material: {} };
  resolveFlushParts([wall, plaque]);
  assert.ok(flushOrderOf(wall)?.geometry, 'the wall under the plaque is cut');
  assert.notDeepEqual(drawnTriangles(wall), drawnTriangles({ geometry: wall.geometry }));
});
