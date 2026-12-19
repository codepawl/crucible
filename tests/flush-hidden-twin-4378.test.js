import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { flushOrderOf } from '../src/depth-layer.js';
import { resolveFlush } from '../src/flush-resolve.js';

// Issue #4378: an intact panel and a dented copy of it, placed as two nodes with one transform. The copy is hidden, or a
// STEP translation track parks it 50 m below the floor. The ranking ran on the rest pose, cut the intact panel's faces
// away under the copy's and left the intact panel drawing loose fragments once the copy was gone.
// The dented copy is a bevelled box: its flat faces lie flush inside the intact box's faces, and its vertices differ.

function panelsRecipe(copy) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'intact', type: 'box', bevel: 0 },
      { id: 'dented', type: 'box', bevel: 0.02 },
    ],
    materials: [{ id: 'metal', color: [0.6, 0.6, 0.6] }],
    nodes: [
      { id: 'panel', geometry: 'intact', material: 'metal', translation: [0, 1, 0], scale: [1, 1, 0.1] },
      { id: 'panel-dented', geometry: 'dented', material: 'metal', translation: [0, 1, 0], scale: [1, 1, 0.1], ...copy.node },
    ],
    camera: { eye: [3, 2, 3], target: [0, 1, 0] },
    ...(copy.motion ? { motion: copy.motion } : {}),
  };
}

// The triangles a part draws: its cut geometry when it has one.
function drawnTriangleCount(part) {
  return (flushOrderOf(part)?.geometry ?? part.geometry).indices.length / 3;
}

function assertPanelWhole(scene) {
  const panel = scene.parts.find(part => part.name === 'panel');
  assert.equal(flushOrderOf(panel)?.geometry, undefined, 'the intact panel is not cut');
  assert.equal(drawnTriangleCount(panel), panel.geometry.indices.length / 3, 'the intact panel draws every triangle');
}

const PARKED_BELOW = {
  node: {},
  motion: {
    duration: 2,
    tracks: [{ kind: 'node', id: 'panel-dented', property: 'translation', interpolation: 'STEP', keyframes: [{ time: 0, value: [0, 1, 0] }, { time: 1, value: [0, -50, 0] }] }],
  },
};

test('a dented copy hidden at rest does not cut the intact panel (#4378)', () => {
  assertPanelWhole(createAgentScene(panelsRecipe({ node: { visible: false } })));
});

test('a dented copy a STEP translation track parks below the floor does not cut the intact panel (#4378)', () => {
  const scene = createAgentScene(panelsRecipe(PARKED_BELOW));
  assertPanelWhole(scene);
  scene.sampleMotion(1.5);
  assertPanelWhole(scene);
});

// The renderer's resolveCoplanar ranks the parts it is built with, and those can already be hidden.
test('a hidden part handed to the ranking never cuts the face under it (#4378)', () => {
  const quad = (x, width) => ({ positions: new Float32Array([x, 0, x, x, 0, x + width, x + width, 0, x + width, x + width, 0, x]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  for (const hidden of [{ visible: false }, { visibility: { visible: false } }]) {
    const wall = { name: 'wall', geometry: quad(0, 4), matrix: identity, material: {} };
    const cover = { name: 'cover', geometry: quad(1, 1), matrix: identity, material: {}, ...hidden };
    resolveFlush([wall, cover]);
    assert.equal(flushOrderOf(wall)?.geometry, undefined, 'the wall is not cut under the hidden cover');
    resolveFlush([wall, { ...cover, visible: true, visibility: undefined }]);
    assert.ok(flushOrderOf(wall)?.geometry, 'a shown cover still cuts the wall');
  }
});

test('the same two panels with no track and nothing hidden are still settled by the cut (#4378)', () => {
  const scene = createAgentScene(panelsRecipe({ node: {} }));
  const panel = scene.parts.find(part => part.name === 'panel');
  assert.ok(flushOrderOf(panel)?.geometry, 'the static intact panel is cut under the static copy');
});
