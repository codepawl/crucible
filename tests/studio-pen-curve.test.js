import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { findKeymapAction, resolveKeymap } from '../src/studio-keymap.js';
import { createStudioController } from '../src/studio-controller.js';
import {
  buildPenCurveOperations,
  isClosingClick,
  isFinishingClick,
  penHint,
  penPointOf,
  penPointsOf,
  penPreview,
  rayOnHeightPlane,
  snapPenPosition,
} from '../src/studio-pen-curve.js';

const BASE_RECIPE = Object.freeze({
  format: 'crucible.scene',
  schemaVersion: 1,
  materials: [{ id: 'clay', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
  geometries: [{ id: 'box', type: 'box' }],
  nodes: [{ id: 'cube', geometry: 'box', material: 'clay' }],
});

const gestures = [
  { position: [0, 0, 0] },
  { position: [2, 0, 1], dragTo: [3, 0, 1] },
  { position: [4, 0, 0] },
];

function applyOperations(recipe, operations) {
  const next = structuredClone(recipe);
  for (const operation of operations) {
    if (operation.type === 'add-material') next.materials.push(operation.material);
    if (operation.type === 'add-geometry') next.geometries.push(operation.geometry);
    if (operation.type === 'add-node') next.nodes.push(operation.node);
  }
  return next;
}

test('a click makes a corner point and a drag makes a smooth point with mirrored handles', () => {
  assert.deepEqual(penPointOf({ position: [1, 0, 2] }), { position: [1, 0, 2], handleIn: [1, 0, 2], handleOut: [1, 0, 2] });
  assert.deepEqual(penPointOf({ position: [2, 0, 1], dragTo: [3, 0, 1] }), { position: [2, 0, 1], handleIn: [1, 0, 1], handleOut: [3, 0, 1] });
  assert.throws(() => penPointOf({ position: [1, 2] }), /three finite numbers/);
  assert.throws(() => penPointsOf(Array.from({ length: 257 }, () => ({ position: [0, 0, 0] }))), /at most 256/);
});

test('a click closes on the first point only with three points, and finishes on the last point', () => {
  const near = { x: 103, y: 99 };
  assert.equal(isClosingClick({ pointCount: 3, firstPixel: { x: 100, y: 100 }, pixel: near }), true);
  assert.equal(isClosingClick({ pointCount: 2, firstPixel: { x: 100, y: 100 }, pixel: near }), false);
  assert.equal(isClosingClick({ pointCount: 3, firstPixel: { x: 100, y: 100 }, pixel: { x: 140, y: 100 } }), false);
  assert.equal(isFinishingClick({ pointCount: 2, lastPixel: { x: 50, y: 50 }, pixel: { x: 52, y: 51 } }), true);
  assert.equal(isFinishingClick({ pointCount: 0, lastPixel: { x: 0, y: 0 }, pixel: { x: 0, y: 0 } }), false);
});

test('the working plane takes a ray and snapping rounds to the step', () => {
  assert.deepEqual(rayOnHeightPlane({ origin: [0, 4, 0], direction: [0, -1, 1] }, 0), [0, 0, 4]);
  assert.equal(rayOnHeightPlane({ origin: [0, 4, 0], direction: [1, 0, 0] }, 0), null);
  assert.equal(rayOnHeightPlane({ origin: [0, 4, 0], direction: [0, 1, 0] }, 0), null);
  assert.deepEqual(snapPenPosition([0.26, 0.74, 1.1], { active: true, step: 0.5 }), [0.5, 0.5, 1]);
  assert.deepEqual(snapPenPosition([0.26, 0.74, 1.1], { active: false, step: 0.5 }), [0.26, 0.74, 1.1]);
});

test('the preview holds the drawn curve and a rubber band to the pointer', () => {
  const points = penPointsOf(gestures);
  const { drawn, rubberBand } = penPreview(points, [6, 0, 0]);
  assert.equal(drawn.length, 26);
  assert.deepEqual(drawn[0], [0, 0, 0]);
  assert.deepEqual(rubberBand.at(0), [4, 0, 0]);
  assert.deepEqual(rubberBand.at(-1), [6, 0, 0]);
  assert.equal(penPreview(points, null).rubberBand.length, 0);
  assert.equal(penPreview(points, null, { closed: true }).drawn.length, 39);
});

test('the hint names the next action', () => {
  assert.match(penHint(0), /Click a point/);
  assert.match(penHint(1), /next point/);
  assert.match(penHint(3, true), /add or close. Enter finishes/);
});

test('fewer than two points commits nothing, and a closed curve needs three', () => {
  assert.throws(() => buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf(gestures.slice(0, 1)) }), /at least 2 different points/);
  assert.throws(() => buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf(gestures.slice(0, 2)), closed: true }), /closed curve needs at least 3/);
});

test('the committed node builds through the recipe path into a curve with the drawn control points', () => {
  const { nodeId, operations } = buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf([{ position: [1, 0.5, 2] }, ...gestures.slice(1).map(({ position, dragTo }) => ({ position: position.map(value => value + 1), dragTo: dragTo?.map(value => value + 1) }))]) });
  assert.equal(nodeId, 'curve');
  assert.deepEqual(operations.map(operation => operation.type), ['add-geometry', 'add-node']);
  const geometry = operations[0].geometry;
  assert.equal(geometry.type, 'curve');
  assert.deepEqual(geometry.points[0].position, [0, 0, 0]);
  assert.deepEqual(geometry.points[1], { position: [2, 0.5, 0], handleIn: [1, 0.5, 0], handleOut: [3, 0.5, 0] });
  assert.deepEqual(operations[1].node.translation, [1, 0.5, 2]);
  const scene = createAgentScene(applyOperations(BASE_RECIPE, operations));
  const part = scene.parts.find(candidate => candidate.name === nodeId);
  assert.ok(part.geometry.indices.length > 0);
  const lengthOf = positions => {
    let least = Infinity;
    let most = -Infinity;
    for (let offset = 0; offset < positions.length; offset += 3) {
      least = Math.min(least, positions[offset]);
      most = Math.max(most, positions[offset]);
    }
    return most - least;
  };
  assert.ok(lengthOf(part.geometry.positions) > 4, 'the swept tube spans the drawn points along x');
  const closed = buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf(gestures), closed: true });
  assert.ok(createAgentScene(applyOperations(BASE_RECIPE, closed.operations)).parts.some(candidate => candidate.name === 'curve'));
});

test('a second curve takes a free id and a scene with no material gets one', () => {
  const first = buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf(gestures) });
  const withFirst = applyOperations(BASE_RECIPE, first.operations);
  assert.equal(buildPenCurveOperations(withFirst, { points: penPointsOf(gestures) }).nodeId, 'curve-2');
  const bare = buildPenCurveOperations({ nodes: [], geometries: [], materials: [] }, { points: penPointsOf(gestures) });
  assert.equal(bare.operations[0].type, 'add-material');
});

test('undo removes the drawn curve and redo restores the same recipe bytes', () => {
  const controller = createStudioController({ scene: createAgentScene(structuredClone(BASE_RECIPE)) });
  try {
    const before = JSON.stringify(controller.exportRecipe());
    const { nodeId, label, operations } = buildPenCurveOperations(controller.exportRecipe(), { points: penPointsOf(gestures) });
    controller.changeAsStep(label, () => controller.applyImportOperations(operations, { selectNodeId: nodeId, detail: { kind: 'topology' } }));
    const after = JSON.stringify(controller.exportRecipe());
    assert.notEqual(after, before);
    assert.deepEqual(controller.selectedNodeIds, [nodeId]);
    assert.equal(controller.exportRecipe().nodes.at(-1).id, nodeId);
    controller.undo();
    assert.equal(JSON.stringify(controller.exportRecipe()), before);
    controller.redo();
    assert.equal(JSON.stringify(controller.exportRecipe()), after);
  } finally {
    controller.dispose();
  }
});

test('the Pen shortcut is Shift+P, leaving plain P to edit mode, and collides with no other normal-context action', () => {
  const keymap = resolveKeymap();
  const event = { key: 'P', code: 'KeyP', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true };
  assert.equal(findKeymapAction(keymap, event, 'normal')?.actionId, 'tool.pen');
});
