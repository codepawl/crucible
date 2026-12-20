import assert from 'node:assert/strict';
import test from 'node:test';
import { createNodeConstraintEvaluator, normalizeConstraints } from '../src/node-constraints.js';

// The evaluator keeps the world matrices between constraints and updates only the subtree a constraint moved (#4426).
// These cases fail if a later constraint reads a descendant, or a node that the moved subtree does not hold, from a stale matrix.

const hierarchy = [
  { id: 'arm', parent: null, translation: [0, 0, 0] },
  { id: 'forearm', parent: 'arm', translation: [1, 0, 0] },
  { id: 'hand', parent: 'forearm', translation: [0, 2, 0] },
  { id: 'anchor', parent: null, translation: [10, 0, 0] },
  { id: 'follower', parent: null, translation: [0, 0, 5] },
  { id: 'watcher', parent: null, translation: [0, -3, 0] },
];
const ids = new Set(hierarchy.map(node => node.id));

function evaluate(constraints, time = 0) {
  const normalized = normalizeConstraints(constraints, ids, ids);
  return createNodeConstraintEvaluator({ hierarchy, constraints: normalized }).evaluate(time).nodes;
}

function translationOf(nodes, id) {
  return Array.from(nodes.get(id).translation);
}

test('a later constraint reads a grandchild of a node an earlier constraint moved', () => {
  const nodes = evaluate([
    { type: 'copy_location', node: 'arm', target: 'anchor' },
    { type: 'copy_location', node: 'follower', target: 'hand' },
  ]);
  assert.deepEqual(translationOf(nodes, 'arm'), [10, 0, 0]);
  assert.deepEqual(translationOf(nodes, 'follower'), [11, 2, 0]);
});

test('a constraint on a child sees its parent where an earlier constraint put it', () => {
  const nodes = evaluate([
    { type: 'copy_location', node: 'arm', target: 'anchor' },
    { type: 'copy_location', node: 'forearm', target: 'watcher' },
    { type: 'copy_location', node: 'follower', target: 'hand' },
  ]);
  assert.deepEqual(translationOf(nodes, 'forearm'), [-10, -3, 0], 'the local offset that puts the forearm on the watcher');
  assert.deepEqual(translationOf(nodes, 'follower'), [0, -1, 0], 'the hand follows the forearm');
});

test('a node outside the moved subtree keeps the matrix it had', () => {
  const nodes = evaluate([
    { type: 'copy_location', node: 'arm', target: 'anchor' },
    { type: 'copy_location', node: 'follower', target: 'watcher' },
  ]);
  assert.deepEqual(translationOf(nodes, 'follower'), [0, -3, 0]);
});

test('constraints on the same owner twice read the pose the first one left', () => {
  const nodes = evaluate([
    { type: 'copy_location', node: 'arm', target: 'anchor' },
    { type: 'copy_location', node: 'arm', target: 'hand' },
  ]);
  assert.deepEqual(translationOf(nodes, 'arm'), [11, 2, 0]);
});

test('sampling twice gives the same pose, so no state leaks between samples', () => {
  const constraints = normalizeConstraints([
    { type: 'copy_location', node: 'arm', target: 'anchor', influence: 0.5 },
    { type: 'copy_location', node: 'follower', target: 'hand' },
  ], ids, ids);
  const evaluator = createNodeConstraintEvaluator({ hierarchy, constraints });
  const first = translationOf(evaluator.evaluate(0).nodes, 'follower');
  evaluator.evaluate(0.5);
  const second = translationOf(evaluator.evaluate(0).nodes, 'follower');
  assert.deepEqual(first, [6, 2, 0]);
  assert.deepEqual(second, first);
});
