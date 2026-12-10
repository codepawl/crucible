import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, describeApplication, REVISION_HISTORY_LIMIT } from '../src/agent-scene.js';
import { OPERATOR_CAPABILITIES } from '../src/agent-operators.js';
import { setPartsLocked } from '../src/agent-locks.js';

function baseRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.3, 0.2] }],
    nodes: ['a', 'b', 'c'].map((id, position) => ({ id, geometry: 'cube', material: 'paint', translation: [position * 3, 0, 0] })),
  };
}

const move = (id, x) => ({ type: 'set-node', id, translation: [x, 1, 0] });
const revert = fields => ({ type: 'operator', name: 'revert-operation', ...fields });

function apply(scene, operations, actor) {
  const before = scene.exportRecipe();
  scene.apply(operations, { expectedRevision: scene.revision, ...(actor && { actor }) });
  return describeApplication(before, scene.exportRecipe(), operations);
}

function sceneAfter(batches) {
  const scene = createAgentScene(baseRecipe());
  for (const batch of batches) apply(scene, batch);
  return scene;
}

const bytes = scene => JSON.stringify(scene.exportRecipe());

test('reverting the middle of three independent operations keeps the others, byte for byte as if it never ran', () => {
  const scene = sceneAfter([[move('a', 10), move('b', 20), move('c', 30)]]);
  const report = apply(scene, [revert({ index: 1 })]);
  assert.equal(bytes(scene), bytes(sceneAfter([[move('a', 10), move('c', 30)]])));
  assert.match(JSON.stringify(report), /reverted operation 1 \(set-node\) of revision 1; replayed 0 later operations/);
  assert.equal(scene.revision, 2);
});

test('later batches are replayed on top and counted in the answer', () => {
  const scene = sceneAfter([[move('a', 10), move('b', 20)], [move('c', 30)], [move('a', 11)]]);
  const report = apply(scene, [revert({ revision: 1, index: 1 })]);
  assert.equal(bytes(scene), bytes(sceneAfter([[move('a', 10)], [move('c', 30)], [move('a', 11)]])));
  assert.match(JSON.stringify(report), /replayed 2 later operations/);
});

test('the revision defaults to the latest batch', () => {
  const scene = sceneAfter([[move('a', 10)], [move('b', 20), move('c', 30)]]);
  apply(scene, [revert({ index: 0 })]);
  assert.equal(bytes(scene), bytes(sceneAfter([[move('a', 10)], [move('c', 30)]])));
});

test('a later operation that needed the reverted one refuses the call and names both', () => {
  const addition = { type: 'add-node', node: { id: 'extra', geometry: 'cube', material: 'paint' } };
  const scene = sceneAfter([[addition], [move('a', 5), { type: 'set-node', id: 'extra', translation: [0, 4, 0] }]]);
  const before = bytes(scene);
  assert.throws(() => apply(scene, [revert({ revision: 1, index: 0 })]), error => {
    assert.match(error.message, /Cannot revert operation 0 of revision 1/);
    assert.match(error.message, /operation 1 \(set-node\) of revision 2/);
    assert.match(error.message, /depended on it/);
    assert.match(error.message, /Revert or undo revision 2 first/);
    return true;
  });
  assert.equal(bytes(scene), before);
  assert.equal(scene.revision, 2);
});

test('an index out of range, an unkept revision and a restore are refused with what to pass', () => {
  const scene = sceneAfter([[move('a', 10), move('b', 20)]]);
  assert.throws(() => apply(scene, [revert({ index: 2 })]), /index.*0 to 1/);
  assert.throws(() => apply(scene, [revert({ index: -1 })]), /index/);
  assert.throws(() => apply(scene, [revert({})]), /index/);
  assert.throws(() => apply(scene, [revert({ revision: 7, index: 0 })]), /one of the kept revisions: 1/);
  assert.throws(() => apply(scene, [revert({ index: 0, speed: 1 })]), /one of the fields revision, index of operator revert-operation/);
  scene.restoreRevision(0, { expectedRevision: scene.revision });
  assert.throws(() => apply(scene, [revert({ revision: 2, index: 0 })]), /came from a restore/);
});

test('nothing is kept before the first edit, and a batch of several operations is refused', () => {
  const scene = createAgentScene(baseRecipe());
  assert.throws(() => apply(scene, [revert({ index: 0 })]), /nothing has been edited/);
  apply(scene, [move('a', 1)]);
  assert.throws(() => apply(scene, [move('b', 2), revert({ index: 0 })]), /alone in its batch/);
});

test('history keeps at most 4 batches and older revisions are refused with the kept list', () => {
  assert.equal(REVISION_HISTORY_LIMIT, 4);
  const scene = sceneAfter([1, 2, 3, 4, 5, 6].map(step => [move('a', step)]));
  assert.throws(() => apply(scene, [revert({ revision: 2, index: 0 })]), /one of the kept revisions: 3, 4, 5, 6 \(only the most recent/);
  apply(scene, [revert({ revision: 3, index: 0 })]);
  assert.equal(bytes(scene), bytes(sceneAfter([1, 2, 4, 5, 6].map(step => [step === 4 ? move('a', 4) : move('a', step)]))));
});

test('operations are stored as a copy: changing the caller array later changes nothing', () => {
  const scene = createAgentScene(baseRecipe());
  const operations = [move('a', 10), move('b', 20)];
  scene.apply(operations, { expectedRevision: 0 });
  operations[1].translation[0] = 99;
  operations[0].id = 'c';
  operations.pop();
  apply(scene, [revert({ index: 0 })]);
  assert.equal(bytes(scene), bytes(sceneAfter([[move('b', 20)]])));
});

test('the result is one undoable revision and reverting then restoring the earlier revision returns identical bytes', () => {
  const scene = sceneAfter([[move('a', 10), move('b', 20), move('c', 30)]]);
  const beforeRevert = bytes(scene);
  const revisionBefore = scene.revision;
  apply(scene, [revert({ index: 0 })]);
  assert.equal(scene.revision, revisionBefore + 1);
  assert.notEqual(bytes(scene), beforeRevert);
  scene.restoreRevision(revisionBefore, { expectedRevision: scene.revision });
  assert.equal(bytes(scene), beforeRevert);
});

test('the same history reverts to the same bytes on two scenes', () => {
  const batches = [[move('a', 10), move('b', 20)], [move('c', 30)]];
  const first = sceneAfter(batches);
  const second = sceneAfter(batches);
  apply(first, [revert({ revision: 1, index: 0 })]);
  apply(second, [revert({ revision: 1, index: 0 })]);
  assert.equal(bytes(first), bytes(second));
});

test('the operator is listed in the operators capabilities topic', () => {
  assert.match(OPERATOR_CAPABILITIES['revert-operation'], /^\{ revision, index \}: takes back one operation/);
});

function lockedHistory() {
  const scene = sceneAfter([[move('a', 10), move('b', 20)]]);
  setPartsLocked(scene, ['a']);
  return scene;
}

test('an agent cannot revert an operation that would change a locked part', () => {
  const scene = lockedHistory();
  const before = bytes(scene);
  assert.throws(() => apply(scene, [revert({ revision: 1, index: 0 })], 'agent'), /"a"/);
  assert.equal(bytes(scene), before);
});

test('an agent may revert an operation on a part that is not locked, and a person may revert on a locked one', () => {
  const agentScene = lockedHistory();
  apply(agentScene, [revert({ revision: 1, index: 1 })], 'agent');
  assert.deepEqual(agentScene.exportRecipe().nodes.find(node => node.id === 'b').translation, [3, 0, 0]);
  const personScene = lockedHistory();
  apply(personScene, [revert({ revision: 1, index: 0 })]);
  assert.deepEqual(personScene.exportRecipe().nodes.find(node => node.id === 'a').translation, [0, 0, 0]);
});

const lockAxes = (id, translation) => ({ type: 'set-node', id, properties: { lockedAxes: { translation } } });

test('an agent cannot revert the operation that set an axis lock, and a person can', () => {
  const batches = [[lockAxes('a', 'y'), move('b', 20)]];
  assert.throws(() => apply(sceneAfter(batches), [revert({ index: 0 })], 'agent'), /lockedAxes|axis/i);
  const person = sceneAfter(batches);
  apply(person, [revert({ index: 0 })]);
  assert.equal(person.exportRecipe().nodes.find(node => node.id === 'a').properties?.lockedAxes, undefined);
});

test('an agent cannot revert an operation whose removal moves a node along a locked axis, and a person can', () => {
  const batches = [[move('a', 5)], [lockAxes('a', 'y')]];
  const agentScene = sceneAfter(batches);
  const before = bytes(agentScene);
  assert.throws(() => apply(agentScene, [revert({ revision: 1, index: 0 })], 'agent'), /"a"/);
  assert.equal(bytes(agentScene), before);
  const person = sceneAfter(batches);
  apply(person, [revert({ revision: 1, index: 0 })]);
  assert.deepEqual(person.exportRecipe().nodes.find(node => node.id === 'a').translation, [0, 0, 0]);
});

test('the answer lists the replayed operations and the nodes a replayed step now lands differently, under alsoChanged', () => {
  const align = { type: 'operator', name: 'align', nodes: ['a', 'b', 'c'], axis: 'y', mode: 'max' };
  const scene = sceneAfter([[move('c', 5)], [align]]);
  const report = JSON.stringify(apply(scene, [revert({ revision: 1, index: 0 })]));
  assert.match(report, /replayed 1 later operation \(r2#0 align\)/);
  assert.match(report, /alsoChanged: a, b/);
  assert.doesNotMatch(report, /alsoChanged: [^"]*c/);
});

test('a revert whose replay holds an earlier revert-operation is refused up front with what to do instead', () => {
  const scene = sceneAfter([[move('a', 1), move('b', 2)], [move('c', 3)]]);
  apply(scene, [revert({ revision: 1, index: 0 })]);
  assert.throws(() => apply(scene, [revert({ revision: 2, index: 0 })]), error => {
    assert.match(error.message, /revision 3 holds a revert-operation/);
    assert.match(error.message, /Restore the revision before it .* or revert the newer batch first/);
    return true;
  });
});
