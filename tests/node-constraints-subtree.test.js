import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, quat, vec3 } from 'gl-matrix';
import { createNodeConstraintEvaluator, normalizeConstraints } from '../src/node-constraints.js';

const turn = (axis, degrees) => Array.from(quat.setAxisAngle(new Float64Array(4), vec3.normalize(new Float64Array(3), axis), degrees * Math.PI / 180));

// root > arm > forearm > hand > finger, root > leg > foot, and a loose marker. Every node is turned or scaled so
// that a wrong parent matrix shows in the result.
const hierarchy = [
  { id: 'root', parent: null, translation: [0.5, 0, -1], rotation: turn([0, 1, 0], 20), scale: [1.2, 1.2, 1.2] },
  { id: 'arm', parent: 'root', translation: [1, 2, 0], rotation: turn([0, 0, 1], 35), scale: [1, 0.8, 1] },
  { id: 'forearm', parent: 'arm', translation: [0, 1.5, 0.2], rotation: turn([1, 0, 0], -25), scale: [1, 1, 1.3] },
  { id: 'hand', parent: 'forearm', translation: [0.1, 1.2, 0], rotation: turn([1, 1, 0], 40), scale: [0.9, 0.9, 0.9] },
  { id: 'finger', parent: 'hand', translation: [0, 0.4, 0.1], rotation: turn([0, 1, 1], 15), scale: [1, 1, 1] },
  { id: 'leg', parent: 'root', translation: [-0.6, -1, 0.3], rotation: turn([0, 0, 1], -10), scale: [1, 1.1, 1] },
  { id: 'foot', parent: 'leg', translation: [0, -1.4, 0.4], rotation: turn([1, 0, 0], 30), scale: [1, 1, 1] },
  { id: 'marker', parent: null, translation: [3, 1, -2], rotation: turn([1, 2, 3], 50), scale: [0.5, 2, 1] },
];
const rootMatrix = mat4.fromRotationTranslationScale(new Float64Array(16), turn([0, 1, 0], -15), [0.25, 0, 0.5], [2, 2, 2]);

// Later constraints read nodes that earlier ones moved: forearm sits under arm, and hand and finger under forearm.
const constraintInputs = [
  { type: 'copy_location', node: 'arm', target: 'marker', axes: ['x', 'z'], influence: 0.7 },
  { type: 'track_to', node: 'leg', target: 'hand', trackAxis: '+y', upAxis: 'z' },
  { type: 'copy_rotation', node: 'forearm', target: 'foot', influence: 0.5 },
  { type: 'damped_track', node: 'marker', target: 'forearm', headTail: 0.5 },
  { type: 'child_of', node: 'foot', target: 'finger' },
  { type: 'copy_scale', node: 'hand', target: 'marker', space: 'local' },
  { type: 'limit_distance', node: 'finger', target: 'leg', distance: 0.5, mode: 'outside' },
];
const bases = new Map([
  ['arm', { rotation: turn([0, 0, 1], 50) }],
  ['foot', { translation: [0.2, -1.2, 0.5] }],
]);

function frameOf(node) {
  return { translation: Float64Array.from(node.translation), rotation: Float64Array.from(node.rotation), scale: Float64Array.from(node.scale) };
}

// The old evaluation: one constraint at a time, each on a full recompute of every world matrix. A one-constraint
// evaluator recomputes everything from the pose it is given, so chaining them reproduces that order exactly.
function evaluateWithFullRecompute(constraints, time) {
  const pose = new Map(hierarchy.map(node => [node.id, frameOf(node)]));
  for (const [id, base] of bases) Object.assign(pose.get(id), base);
  const written = new Map();
  for (const constraint of constraints) {
    const { nodes } = createNodeConstraintEvaluator({ hierarchy, rootMatrix, constraints: [constraint] }).evaluate(time, pose);
    for (const [id, frame] of nodes) {
      pose.set(id, frame);
      written.set(id, frame);
    }
  }
  return written;
}

const plain = frame => ({ translation: Array.from(frame.translation), rotation: Array.from(frame.rotation), scale: Array.from(frame.scale) });

test('a constrained sample matches the full world recompute bit for bit on a nested hierarchy', () => {
  const ids = new Set(hierarchy.map(node => node.id));
  const constraints = normalizeConstraints(constraintInputs, ids, ids);
  const evaluator = createNodeConstraintEvaluator({ hierarchy, rootMatrix, constraints });
  const expected = evaluateWithFullRecompute(constraints, 0.5);
  const actual = evaluator.evaluate(0.5, bases).nodes;
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [id, frame] of expected) assert.deepEqual(plain(actual.get(id)), plain(frame), `node ${id}`);
});

test('a second sample of the same evaluator gives the same pose as the first', () => {
  const ids = new Set(hierarchy.map(node => node.id));
  const evaluator = createNodeConstraintEvaluator({ hierarchy, rootMatrix, constraints: normalizeConstraints(constraintInputs, ids, ids) });
  const first = evaluator.evaluate(0.25, bases).nodes;
  evaluator.evaluate(3, new Map());
  const again = evaluator.evaluate(0.25, bases).nodes;
  for (const [id, frame] of first) assert.deepEqual(plain(again.get(id)), plain(frame), `node ${id}`);
});
