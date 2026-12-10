import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';

const QUARTER_TURN = Math.SQRT1_2;

function recipeWith(nodes) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.3, 0.2] }],
    nodes: nodes.map(node => ({ geometry: 'cube', material: 'paint', ...node })),
  };
}

function sceneWith(lockedAxes, extra = {}, more = []) {
  return createAgentScene(recipeWith([
    { id: 'door', translation: [1, 2, 3], scale: [1, 2, 3], properties: { lockedAxes }, ...extra },
    ...more,
  ]));
}

function agentApply(scene, operations) {
  return scene.apply(operations, { expectedRevision: scene.revision, actor: 'agent' });
}

function move(scene, fields) {
  return agentApply(scene, [{ type: 'set-node', id: 'door', ...fields }]);
}

function nodeBytes(scene, id = 'door') {
  return JSON.stringify(scene.exportRecipe().nodes.find(node => node.id === id));
}

function refuses(scene, run, pattern) {
  const bytes = JSON.stringify(scene.exportRecipe());
  const revision = scene.revision;
  assert.throws(run, pattern);
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
  assert.equal(scene.revision, revision);
}

test('a locked translation axis refuses a change and names node, channel and axis', () => {
  const scene = sceneWith({ translation: 'xz' });
  refuses(scene, () => move(scene, { translation: [5, 2, 3] }), /"door" has translation locked on axis xz.*translation x.*Change translation along y instead.*properties\.lockedAxes/s);
  refuses(scene, () => move(scene, { translation: [1, 2, 9] }), /translation z/);
  move(scene, { translation: [1, 7, 3] });
  assert.deepEqual(scene.exportRecipe().nodes[0].translation, [1, 7, 3]);
});

test('a locked scale axis refuses a change and a free scale axis moves', () => {
  const scene = sceneWith({ scale: 'y' });
  refuses(scene, () => move(scene, { scale: [1, 4, 3] }), /scale locked on axis y.*scale y/s);
  move(scene, { scale: [5, 2, 6] });
  assert.deepEqual(scene.exportRecipe().nodes[0].scale, [5, 2, 6]);
});

test('a locked rotation axis refuses its XYZ Euler component and allows a turn about a free axis', () => {
  const scene = sceneWith({ rotation: 'x' });
  refuses(scene, () => move(scene, { rotation: [QUARTER_TURN, 0, 0, QUARTER_TURN] }), /rotation locked on axis x.*rotation XYZ Euler component x/s);
  move(scene, { rotation: [0, QUARTER_TURN, 0, QUARTER_TURN] });
  const turnedAboutY = [0, QUARTER_TURN, 0, QUARTER_TURN];
  scene.exportRecipe().nodes[0].rotation.forEach((value, index) => assert.ok(Math.abs(value - turnedAboutY[index]) < 1e-9));
  const turnedAboutZ = [0, 0, QUARTER_TURN, QUARTER_TURN];
  move(scene, { rotation: turnedAboutZ });
  const stored = scene.exportRecipe().nodes[0].rotation;
  turnedAboutZ.forEach((value, index) => assert.ok(Math.abs(stored[index] - value) < 1e-9));
  refuses(scene, () => move(scene, { rotation: [0.3, 0, QUARTER_TURN, 0.9] }), /rotation locked on axis x/);
});

test('every rotation axis locks on its own', () => {
  for (const letter of ['x', 'y', 'z']) {
    const scene = sceneWith({ rotation: letter });
    const turns = { x: [QUARTER_TURN, 0, 0, QUARTER_TURN], y: [0, QUARTER_TURN, 0, QUARTER_TURN], z: [0, 0, QUARTER_TURN, QUARTER_TURN] };
    refuses(scene, () => move(scene, { rotation: turns[letter] }), new RegExp(`rotation locked on axis ${letter}`));
    for (const other of ['x', 'y', 'z'].filter(candidate => candidate !== letter)) move(scene, { rotation: turns[other] });
  }
});

test('a rotation of the free axes keeps the locked one byte for byte', () => {
  const scene = sceneWith({ rotation: 'xyz' });
  const bytes = nodeBytes(scene);
  move(scene, { label: 'renamed' });
  assert.notEqual(nodeBytes(scene), bytes);
  refuses(scene, () => move(scene, { rotation: [0, 0, QUARTER_TURN, QUARTER_TURN] }), /axis xyz.*XYZ Euler component z/s);
});

function nudged(scene, channel, index, amount) {
  const value = [...scene.exportRecipe().nodes[0][channel]];
  value[index] += amount;
  return value;
}

test('rounding below the tolerance is written back and never adds up, while a free axis moves', () => {
  const scene = sceneWith({ translation: 'x', scale: 'z' });
  for (let step = 1; step <= 2000; step++) {
    const translation = nudged(scene, 'translation', 0, 5e-7);
    translation[1] += 1;
    move(scene, { translation, scale: nudged(scene, 'scale', 2, 5e-7) });
  }
  const end = scene.exportRecipe().nodes[0];
  assert.equal(end.translation[0], 1);
  assert.equal(end.scale[2], 3);
  assert.equal(end.translation[1], 2002);
});

test('drift on every locked axis alone ends byte-identical after 2000 steps', () => {
  const scene = sceneWith({ translation: 'xyz', scale: 'xyz' });
  const bytes = nodeBytes(scene);
  for (let step = 1; step <= 2000; step++) {
    const translation = nudged(scene, 'translation', 0, 5e-7);
    translation[2] -= 5e-7;
    move(scene, { translation, scale: nudged(scene, 'scale', 1, 5e-7) });
  }
  assert.equal(nodeBytes(scene), bytes);
});

test('rotation drift below the tolerance is written back on a locked axis', () => {
  const scene = sceneWith({ rotation: 'xyz' });
  const bytes = nodeBytes(scene);
  const half = 4e-7 / 2;
  for (let step = 1; step <= 2000; step++) move(scene, { rotation: [Math.sin(half), 0, 0, Math.cos(half)] });
  assert.equal(nodeBytes(scene), bytes);
});

test('an agent cannot set, change or clear lockedAxes, and a person can', () => {
  const scene = sceneWith({ translation: 'x' }, {}, [{ id: 'plain' }]);
  const sentence = /only a person sets or clears.*properties\.lockedAxes/s;
  refuses(scene, () => move(scene, { properties: {} }), sentence);
  refuses(scene, () => move(scene, { properties: { lockedAxes: { translation: '' } } }), sentence);
  refuses(scene, () => agentApply(scene, [{ type: 'set-node', id: 'plain', properties: { lockedAxes: { scale: 'x' } } }]), /"plain" has an axis lock setting/);
  refuses(scene, () => agentApply(scene, [{ type: 'add-node', node: { id: 'fresh', properties: { lockedAxes: { scale: 'x' } } } }]), /"fresh" has an axis lock setting/);
  scene.apply([{ type: 'set-node', id: 'door', properties: { lockedAxes: { translation: 'xyz' } } }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes[0].properties, { lockedAxes: { translation: 'xyz' } });
  scene.apply([{ type: 'set-node', id: 'door', translation: [9, 9, 9] }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes[0].translation, [9, 9, 9]);
  scene.apply([{ type: 'set-node', id: 'door', properties: {} }], { expectedRevision: scene.revision });
  move(scene, { translation: [0, 0, 0] });
});

test('bad lockedAxes values are refused and say what to pass', () => {
  const bad = [
    [{ translation: 'zx' }, /properties\.lockedAxes\.translation must be a string of the letters x, y, z in that order with no repeats/],
    [{ rotation: 'xx' }, /rotation must be/],
    [{ scale: 'w' }, /scale must be/],
    [{ scale: ['x'] }, /scale must be/],
    [{ position: 'x' }, /unknown key "position".*translation, rotation and scale/],
    ['xyz', /must be an object such as/],
    [['x'], /must be an object such as/],
  ];
  for (const [value, pattern] of bad) {
    assert.throws(() => sceneWith(value), pattern);
    const scene = createAgentScene(recipeWith([{ id: 'door' }]));
    assert.throws(() => scene.apply([{ type: 'set-node', id: 'door', properties: { lockedAxes: value } }], { expectedRevision: scene.revision }), pattern);
  }
  const scene = sceneWith({ translation: '' });
  assert.deepEqual(scene.exportRecipe().nodes[0].properties, { lockedAxes: {} });
  move(scene, { translation: [7, 7, 7] });
});

test('a person call is not limited by lockedAxes', () => {
  const scene = sceneWith({ translation: 'xyz', scale: 'xyz', rotation: 'xyz' });
  scene.apply([{ type: 'set-node', id: 'door', translation: [4, 4, 4], scale: [2, 2, 2], rotation: [0, 0, QUARTER_TURN, QUARTER_TURN] }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes[0].translation, [4, 4, 4]);
});

test('align refuses a move along a locked axis and allows one along a free axis', () => {
  const scene = createAgentScene(recipeWith([
    { id: 'a', translation: [0, 0, 0] },
    { id: 'b', translation: [3, 1.5, 0.5], properties: { lockedAxes: { translation: 'x' } } },
  ]));
  const align = axis => agentApply(scene, [{ type: 'operator', name: 'align', nodes: ['a', 'b'], axis, mode: 'min' }]);
  refuses(scene, () => align('x'), /"b" has translation locked on axis x.*translation x/s);
  align('y');
  const [a, b] = scene.exportRecipe().nodes;
  assert.equal(b.translation[0], 3);
  assert.ok(Math.abs(b.translation[1] - a.translation[1]) < 1e-6);
  scene.apply([{ type: 'operator', name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'min' }], { expectedRevision: scene.revision });
  assert.ok(Math.abs(scene.exportRecipe().nodes[1].translation[0]) < 1e-6);
});

function trackOn(property, value) {
  const rest = property === 'rotation' ? [0, 0, 0, 1] : [1, 2, 3];
  return { kind: 'node', id: 'door', property, keyframes: [{ time: 0, value: rest }, { time: 1, value }] };
}

const motionOf = motion => [{ type: 'set-motion', motion: { duration: 1, ...motion } }];

test('animation that writes a locked channel is refused, and a free channel of the same node can be animated', () => {
  const scene = sceneWith({ translation: 'x', rotation: 'y', scale: 'z' }, {}, [{ id: 'other' }]);
  const refusal = /would add, change or remove a motion track, driver or constraint that writes its/;
  refuses(scene, () => agentApply(scene, motionOf({ tracks: [trackOn('translation', [4, 2, 3])] })), refusal);
  refuses(scene, () => agentApply(scene, motionOf({ tracks: [trackOn('rotation', [0, QUARTER_TURN, 0, QUARTER_TURN])] })), refusal);
  refuses(scene, () => agentApply(scene, motionOf({ tracks: [trackOn('scale', [1, 2, 9])] })), refusal);
  refuses(scene, () => agentApply(scene, motionOf({ drivers: [{ target: { kind: 'node', id: 'door', property: 'translation', component: 'x' }, expression: 1 }] })), refusal);
  refuses(scene, () => agentApply(scene, motionOf({ constraints: [{ type: 'copy_location', node: 'door', target: 'other' }] })), refusal);
  refuses(scene, () => agentApply(scene, motionOf({ constraints: [{ type: 'child_of', node: 'door', target: 'other' }] })), refusal);
  const free = sceneWith({ translation: 'x' });
  agentApply(free, motionOf({ tracks: [trackOn('rotation', [0, QUARTER_TURN, 0, QUARTER_TURN])] }));
  assert.equal(free.exportRecipe().motion.tracks.length, 1);
});

test('a track a person made stays, an agent cannot edit or delete it, and a person can add one', () => {
  const scene = sceneWith({ translation: 'x' });
  scene.apply(motionOf({ tracks: [trackOn('translation', [4, 2, 3])] }), { expectedRevision: scene.revision });
  assert.equal(scene.exportRecipe().motion.tracks.length, 1);
  agentApply(scene, [{ type: 'set-node', id: 'door', label: 'kept' }]);
  refuses(scene, () => agentApply(scene, motionOf({ tracks: [trackOn('translation', [8, 2, 3])] })), /motion track, driver or constraint/);
  refuses(scene, () => agentApply(scene, [{ type: 'set-motion', motion: null }]), /motion track, driver or constraint/);
});

test('an agent cannot remove a node that has a locked axis', () => {
  const scene = sceneWith({ scale: 'x' }, {}, [{ id: 'other' }]);
  refuses(scene, () => agentApply(scene, [{ type: 'remove-node', id: 'door' }]), /"door" has scale locked by a person.*would remove it/s);
  agentApply(scene, [{ type: 'remove-node', id: 'other' }]);
  const unlocked = sceneWith({});
  agentApply(unlocked, [{ type: 'remove-node', id: 'door' }]);
});

test('distribute refuses a move along a locked axis and allows one along a free axis', () => {
  const scene = createAgentScene(recipeWith([
    { id: 'p1', translation: [0, 0, 0] },
    { id: 'p2', translation: [1, 0, 0], properties: { lockedAxes: { translation: 'x' } } },
    { id: 'p3', translation: [10, 0, 0] },
  ]));
  const distribute = axis => agentApply(scene, [{ type: 'operator', name: 'distribute', nodes: ['p1', 'p2', 'p3'], axis, mode: 'centers' }]);
  refuses(scene, () => distribute('x'), /"p2" has translation locked on axis x/);
  distribute('y');
  assert.equal(scene.exportRecipe().nodes[1].translation[0], 1);
});

test('apply-transform-visual leaves a locked component alone', () => {
  const scene = createAgentScene(recipeWith([
    { id: 'base', translation: [2, 0, 1], scale: [2, 1, 3] },
    { id: 'plate', translation: [9, 5, 9], relations: [{ kind: 'attach', to: 'base', side: '+y' }] },
  ]));
  const stored = scene.exportRecipe().nodes[1].translation;
  scene.apply([{ type: 'set-node', id: 'plate', properties: { lockedAxes: { translation: 'xyz' } } }], { expectedRevision: scene.revision });
  agentApply(scene, [{ type: 'operator', name: 'apply-transform-visual', nodes: ['plate'] }]);
  assert.deepEqual(scene.exportRecipe().nodes[1].translation, stored);
  assert.equal(scene.exportRecipe().nodes[1].relations, undefined);
});

test('a walk of 2000 sub-tolerance rotation requests against the current value ends byte-identical', () => {
  const scene = sceneWith({ rotation: 'xyz' });
  const bytes = nodeBytes(scene);
  for (let step = 0; step < 2000; step++) {
    const [x, y, z, w] = scene.exportRecipe().nodes[0].rotation;
    const length = Math.hypot(x + 5e-7, y, z, w);
    move(scene, { rotation: [(x + 5e-7) / length, y / length, z / length, w / length] });
  }
  assert.equal(nodeBytes(scene), bytes);
});

test('the whole lock wins over an axis lock', () => {
  const scene = sceneWith({ translation: 'x' }, { properties: { lockedAxes: { translation: 'x' }, locked: true } });
  refuses(scene, () => move(scene, { translation: [1, 9, 3] }), /"door" is locked by a person/);
  refuses(scene, () => move(scene, { translation: [5, 2, 3] }), /"door" is locked by a person/);
});
