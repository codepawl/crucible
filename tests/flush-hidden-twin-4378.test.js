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

function assertRankedTwin(scene) {
  assertPanelWhole(scene);
  const twin = scene.parts.find(part => part.name === 'panel-dented');
  assert.ok(flushOrderOf(twin)?.ranges.some(range => range.rank > 0));
  assert.ok(scene.inspect().flush.ranked > 0);
}

test('a moving twin is ranked only while flush, also on a reverse seek', () => {
  const scene = createAgentScene(panelsRecipe(PARKED_BELOW));
  assertRankedTwin(scene);
  const parts = scene.parts;
  const topology = scene.topologyRevision;
  scene.sampleMotion(0.5);
  assert.equal(scene.parts, parts);
  assert.equal(scene.topologyRevision, topology);
  scene.sampleMotion(1);
  assertPanelWhole(scene);
  assert.equal(flushOrderOf(scene.parts[1]), null);
  assert.equal(scene.inspect().flush, undefined);
  assert.ok(scene.topologyRevision > topology);
  scene.sampleMotion(0);
  assertRankedTwin(scene);
});

function visibilityTrack(id, initial) {
  return { kind: 'node', id, property: 'visible', keyframes: [{ time: 0, value: initial }, { time: 1, value: 1 - initial }] };
}

test('two exclusive visibility tracks never cut a hole in the next panel', () => {
  const scene = createAgentScene(panelsRecipe({ node: {}, motion: { duration: 2, tracks: [visibilityTrack('panel', 0), visibilityTrack('panel-dented', 1)] } }));
  for (const time of [0, 0.999, 1, 1.5, 0.5]) {
    scene.sampleMotion(time);
    assertPanelWhole(scene);
    assert.equal(scene.parts[0].visibility.visible, time >= 1);
    assert.equal(scene.parts[1].visibility.visible, time < 1);
    assert.deepEqual(scene.parts.map(flushOrderOf), [null, null]);
  }
  scene.sampleMotion(null);
  assertRankedTwin(scene);
});

test('a parent visibility track can reveal a flush child hidden at rest', () => {
  const recipe = panelsRecipe({ node: { parent: 'group' }, motion: { duration: 2, tracks: [visibilityTrack('group', 1)] } });
  recipe.nodes.unshift({ id: 'group', visible: false });
  const scene = createAgentScene(recipe);
  assertRankedTwin(scene);
  scene.sampleMotion(1);
  assertPanelWhole(scene);
  assert.equal(flushOrderOf(scene.parts[1]), null);
});

test('adding motion removes the previous static cut and removing motion restores it', () => {
  const scene = createAgentScene(panelsRecipe({ node: {} }));
  assert.ok(flushOrderOf(scene.parts[0])?.geometry);
  scene.apply([{ type: 'set-motion', motion: PARKED_BELOW.motion }], { expectedRevision: 0 });
  assertRankedTwin(scene);
  scene.sampleMotion(1.5);
  assertPanelWhole(scene);
  scene.apply([{ type: 'set-motion', motion: null }], { expectedRevision: 1 });
  assert.ok(flushOrderOf(scene.parts[0])?.geometry);
});

test('a shot that hides the moving panel restores an uncut wall', () => {
  const recipe = panelsRecipe({ node: {} });
  recipe.timeline = { shots: [{ name: 'shown', duration: 1 }, { name: 'hidden', duration: 1, stageOverride: { hiddenNodes: ['panel-dented'] } }] };
  const scene = createAgentScene(recipe);
  assertRankedTwin(scene);
  scene.setStageHiddenNodes(['panel-dented']);
  assertPanelWhole(scene);
  assert.equal(flushOrderOf(scene.parts[1]), null);
  scene.setStageHiddenNodes([]);
  assertRankedTwin(scene);
});

test('a deferred search ranks the pose at completion and honours explicit layers and opt-out', () => {
  const scene = createAgentScene(panelsRecipe(PARKED_BELOW), {}, { deferInitialFlush: true, deferFlushTriangles: 1 });
  assert.equal(scene.flushPending, true);
  scene.sampleMotion(1.5);
  scene.settleFlush();
  assert.deepEqual(scene.parts.map(flushOrderOf), [null, null]);
  scene.sampleMotion(0);
  assertRankedTwin(scene);
  scene.apply([{ type: 'set-environment', environment: { resolveCoplanar: false } }], { expectedRevision: 0 });
  assert.deepEqual(scene.parts.map(flushOrderOf), [null, null]);
  const layered = createAgentScene(panelsRecipe({ ...PARKED_BELOW, node: { decal: true } }));
  assert.deepEqual(layered.parts.map(flushOrderOf), [null, null]);
});

test('a moving wall lifts the ranks of a static stack and keeps its cut geometry', () => {
  const recipe = panelsRecipe(PARKED_BELOW);
  const names = ['panel-dented', 'middle', 'front'];
  recipe.nodes = names.map((id, index) => ({ ...recipe.nodes[0], id, translation: [0, 1, index * 0.0015] }));
  const scene = createAgentScene(recipe);
  const topRank = () => Math.max(...flushOrderOf(scene.parts[2]).triangleRanks);
  const middleGeometry = () => flushOrderOf(scene.parts[1]).geometry;
  const positions = middleGeometry().positions;
  assert.equal(topRank(), 2);
  scene.sampleMotion(1);
  assert.equal(topRank(), 1);
  assert.equal(middleGeometry().positions, positions);
  scene.sampleMotion(0);
  assert.equal(topRank(), 2);
  assert.equal(middleGeometry().positions, positions);
});

test('an isolated sliding panel gets a fresh order on contact and releases it when it moves away', () => {
  const recipe = panelsRecipe(PARKED_BELOW);
  recipe.motion = { duration: 4, tracks: [{
    kind: 'node', id: 'panel-dented', property: 'translation',
    keyframes: [{ time: 0, value: [-3, 1, 0] }, { time: 3, value: [3, 1, 0] }],
  }] };
  const scene = createAgentScene(recipe);
  const isolated = scene.parts;
  scene.sampleMotion(0.25);
  assert.equal(scene.parts, isolated);
  scene.sampleMotion(1.5);
  assertRankedTwin(scene);
  scene.sampleMotion(3);
  assert.equal(scene.parts, isolated);
  assert.deepEqual(scene.parts.map(flushOrderOf), [null, null]);
});
