import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { measureQuery } from '../src/agent-measure.js';

const QUARTER_TURN_ABOUT_Z = [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)];

function sceneWithBoxes() {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [
      { id: 'left', geometry: 'box', material: 'plain' },
      { id: 'right', geometry: 'box', material: 'plain', translation: [3, 0, 0] },
      { id: 'rig', rotation: QUARTER_TURN_ABOUT_Z, scale: [2, 2, 2], translation: [0, 10, 0] },
      { id: 'plank', parent: 'rig', geometry: 'box', material: 'plain', scale: [1, 2, 3] },
    ],
  });
}

function assertClose(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} is not ${expected}`);
}

test('size reads a rotated, parented box along its own axes', () => {
  const answer = sceneWithBoxes().inspect({ measure: { kind: 'size', node: 'plank' } }).measure;
  assertClose(answer.width, 2);
  assertClose(answer.height, 4);
  assertClose(answer.depth, 6);
  assert.equal(answer.unit, 'm');
  assertClose(answer.axes[0][1], 1);
  assertClose(answer.centre[1], 10);
});

test('distance gives centre distance and surface gap, and converts on request', () => {
  const scene = sceneWithBoxes();
  const answer = scene.inspect({ measure: { kind: 'distance', from: 'left', to: 'right', unit: 'mm' } }).measure;
  assertClose(answer.centreDistance, 3);
  assertClose(answer.surfaceGap, 2);
  assertClose(answer.converted.surfaceGap, 2000);
  const toPoint = scene.inspect({ measure: { kind: 'distance', from: 'left', to: [0, 4, 0] } }).measure;
  assertClose(toPoint.centreDistance, 4);
  assertClose(toPoint.surfaceGap, 3.5);
  assert.equal(toPoint.gapMethod, 'exact');
});

test('angle is read at the middle point in degrees', () => {
  const scene = sceneWithBoxes();
  assertClose(scene.inspect({ measure: { kind: 'angle', points: [[1, 0, 0], [0, 0, 0], [0, 1, 0]] } }).measure.degrees, 90);
  assertClose(scene.inspect({ measure: { kind: 'angle', points: ['right', 'left', [0, 0, 5]] } }).measure.degrees, 90);
});

test('a bad query says what failed and what to pass', () => {
  const scene = sceneWithBoxes();
  const fails = (measure, pattern) => assert.throws(() => scene.inspect({ measure }), pattern);
  fails({ kind: 'volume' }, /measure\.kind: got "volume"; expected one of distance, angle, size/);
  fails({ kind: 'size', node: 'ghost' }, /measure\.node: got "ghost"; expected the ID of a node with a drawn geometry/);
  fails({ kind: 'size', node: 'rig' }, /measure\.node: got "rig"/);
  fails({ kind: 'size', node: 'left', unit: 'yard' }, /measure\.unit: got "yard"; expected one of m, cm, mm, in, ft/);
  fails({ kind: 'size', node: 'left', to: 'right' }, /measure\.to: .*one of kind, unit, node/);
  fails({ kind: 'angle', points: [[0, 0, 0]] }, /measure\.points: got .*three points/);
  fails({ kind: 'angle', points: [[1, 0, 0], [1, 0, 0], [0, 1, 0]] }, /measure\.points: .*middle point that differs/);
  assert.throws(() => measureQuery(null, []), /measure: got \[\]; expected an object such as/);
});
