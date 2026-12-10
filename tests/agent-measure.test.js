import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { measureQuery, meshGap } from '../src/agent-measure.js';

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
  assert.equal(toPoint.gapExact, true);
});

test('angle is read at the middle point in degrees', () => {
  const scene = sceneWithBoxes();
  assertClose(scene.inspect({ measure: { kind: 'angle', points: [[1, 0, 0], [0, 0, 0], [0, 1, 0]] } }).measure.degrees, 90);
  assertClose(scene.inspect({ measure: { kind: 'angle', points: ['right', 'left', [0, 0, 5]] } }).measure.degrees, 90);
});

test('a bad query says what failed and what to pass', () => {
  const scene = sceneWithBoxes();
  const fails = (measure, pattern) => assert.throws(() => scene.inspect({ measure }), pattern);
  fails({ kind: 'mass' }, /measure\.kind: got "mass"; expected one of distance, angle, size, edge, area, volume/);
  fails({ kind: 'size', node: 'ghost' }, /measure\.node: got "ghost"; expected the ID of a node with a drawn geometry/);
  fails({ kind: 'size', node: 'rig' }, /measure\.node: got "rig"/);
  fails({ kind: 'size', node: 'left', unit: 'yard' }, /measure\.unit: got "yard"; expected one of m, cm, mm, in, ft/);
  fails({ kind: 'size', node: 'left', to: 'right' }, /measure\.to: .*one of kind, unit, node/);
  fails({ kind: 'angle', points: [[0, 0, 0]] }, /measure\.points: got .*three points/);
  fails({ kind: 'angle', points: [[1, 0, 0], [1, 0, 0], [0, 1, 0]] }, /measure\.points: .*middle point that differs/);
  assert.throws(() => measureQuery(null, []), /measure: got \[\]; expected an object such as/);
});

function sceneWithCrossedBeams(upperHeight) {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [
      { id: 'lower', geometry: 'box', material: 'plain', scale: [4, 0.2, 0.2] },
      { id: 'upper', geometry: 'box', material: 'plain', scale: [0.2, 0.2, 4], translation: [0, upperHeight, 0], rotation: QUARTER_TURN_ABOUT_Z },
    ],
  });
}

test('the gap between crossed beams is the edge to edge gap, and 0 when they cross', () => {
  const apart = sceneWithCrossedBeams(0.5).inspect({ measure: { kind: 'distance', from: 'lower', to: 'upper' } }).measure;
  assertClose(apart.surfaceGap, 0.3);
  assert.equal(apart.gapExact, true);
  assertClose(apart.centreDistance, 0.5);
  const crossing = sceneWithCrossedBeams(0.1).inspect({ measure: { kind: 'distance', from: 'lower', to: 'upper' } }).measure;
  assert.equal(crossing.surfaceGap, 0);
});

test('distance between two points and an angle with a unit are checked', () => {
  const scene = sceneWithBoxes();
  const answer = scene.inspect({ measure: { kind: 'distance', from: [0, 0, 0], to: [3, 4, 0], unit: 'cm' } }).measure;
  assertClose(answer.centreDistance, 5);
  assertClose(answer.surfaceGap, 5);
  assertClose(answer.converted.centreDistance, 500);
  assert.throws(() => scene.inspect({ measure: { kind: 'angle', unit: 'mm', points: [[1, 0, 0], [0, 0, 0], [0, 1, 0]] } }), /measure\.unit: .*one of kind, points/);
});

function sceneWithBeams(geometry, upperHeight) {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [geometry],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [
      { id: 'lower', geometry: 'shape', material: 'plain', scale: [10, 0.2, 0.2] },
      { id: 'upper', geometry: 'shape', material: 'plain', scale: [0.2, 0.2, 10], translation: [0, upperHeight, 0] },
    ],
  });
}

test('bevelled crossed beams and default boxes get an exact gap', () => {
  const beams = sceneWithBeams({ id: 'shape', type: 'box' }, 1).inspect({ measure: { kind: 'distance', from: 'lower', to: 'upper' } }).measure;
  assert.ok(Math.abs(beams.surfaceGap - 0.8) < 1e-6, `${beams.surfaceGap}`);
  assert.equal(beams.gapExact, true);
  const boxes = sceneWithBoxes().inspect({ measure: { kind: 'distance', from: 'left', to: 'right' } }).measure;
  assert.equal(boxes.gapExact, true);
});

// No wall-clock limit here: under coverage on a shared runner the same work took 13 s. The triangle pair budget bounds the work.
test('two dense spheres are measured exactly within the triangle pair budget', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'sphere', segments: 300, rings: 300 }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'near', geometry: 'ball', material: 'plain' }, { id: 'far', geometry: 'ball', material: 'plain', translation: [3.5, 0, 0] }],
  });
  const answer = scene.inspect({ measure: { kind: 'distance', from: 'near', to: 'far' } }).measure;
  assert.equal(answer.gapExact, true);
  assert.ok(Math.abs(answer.surfaceGap - 1.5) < 1e-3, `${answer.surfaceGap}`);
});

test('the bounding box hierarchy tests few triangle pairs for two dense spheres', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'sphere', segments: 300, rings: 300 }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'near', geometry: 'ball', material: 'plain' }],
  });
  const { positions, indices } = scene.parts[0].geometry;
  const shifted = positions.map((value, index) => (index % 3 === 0 ? value + 3.5 : value));
  const result = meshGap({ positions: Float64Array.from(positions), indices }, { positions: Float64Array.from(shifted), indices });
  assert.equal(result.exact, true);
  assert.ok(result.pairsTested < 10_000, `${result.pairsTested} pairs tested of 180000 x 180000`);
});

test('size says a group has no size and does not offer a point', () => {
  assert.throws(() => sceneWithBoxes().inspect({ measure: { kind: 'size', node: 'rig' } }), /measure\.node: got "rig"; expected the ID of a node with a drawn geometry \(a group has no size\); scene_inspect/);
});
