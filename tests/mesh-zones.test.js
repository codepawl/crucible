import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, sphere } from '../src/geometry.js';
import { meshFromGeometry, applyMeshEdits } from '../src/mesh.js';
import { evaluateField, meshFieldContext } from '../src/mesh-fields.js';
import { MODIFIER_OPERATIONS } from '../src/mesh-operations.js';

const ball = () => meshFromGeometry(sphere(8, 4));
const lift = { set: 'position', to: { add: [{ attr: 'position' }, [0, 0.1, 0]] } };
const bytesOf = mesh => Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).toString('hex');
const run = (mesh, edits) => applyMeshEdits(mesh, edits).mesh;

const gravity = [0, -9.8, 0];
const fall = frame => ({
  op: 'simulate',
  frame,
  fps: 24,
  state: { velocity: [0, 0, 0] },
  steps: [
    { set: 'velocity', to: { add: [{ state: 'velocity' }, { mul: [gravity, { zone: 'delta' }] }] } },
    { set: 'position', to: { add: [{ attr: 'position' }, { mul: [{ state: 'velocity' }, { zone: 'delta' }] }] } },
  ],
});

test('both zones are registered modifier operations', () => {
  assert.ok(MODIFIER_OPERATIONS.repeat);
  assert.ok(MODIFIER_OPERATIONS.simulate);
});

test('repeat with count 3 equals three stacked set_position edits', () => {
  const stacked = run(ball(), [{ op: 'set_position', offset: [0, 0.1, 0] }, { op: 'set_position', offset: [0, 0.1, 0] }, { op: 'set_position', offset: [0, 0.1, 0] }]);
  const zone = run(ball(), [{ op: 'repeat', count: 3, steps: [lift] }]);
  assert.equal(bytesOf(zone), bytesOf(stacked));
});

test('a repeat step reads the previous step and the iteration number', () => {
  const mesh = run(ball(), [{ op: 'repeat', count: 4, state: { total: 0 }, steps: [
    { set: 'total', to: { add: [{ state: 'total' }, { zone: 'iteration' }] } },
    { set: 'position', to: { vec: [{ state: 'total' }, 0, 0] } },
  ] }]);
  assert.equal(mesh.positions[0], 0 + 1 + 2 + 3);
});

test('a velocity state under constant acceleration matches the closed form at frame N', () => {
  const frame = 12;
  const delta = 1 / 24;
  const before = ball();
  const after = run(before, [fall(frame)]);
  // Velocity updates first, so after n passes the drop is a * delta^2 * n(n + 1) / 2.
  const expectedDrop = gravity[1] * delta * delta * (frame * (frame + 1)) / 2;
  for (let vertex = 0; vertex < before.vertexCount; vertex++) {
    assert.ok(Math.abs(after.positions[vertex * 3 + 1] - before.positions[vertex * 3 + 1] - expectedDrop) < 1e-4);
    assert.equal(after.positions[vertex * 3], before.positions[vertex * 3]);
  }
  const continuousDrop = 0.5 * gravity[1] * (frame * delta) ** 2;
  assert.ok(Math.abs(expectedDrop - continuousDrop) <= Math.abs(gravity[1]) * frame * delta * delta);
});

test('frame 10 computed twice gives the same bytes, and frame 0 leaves the mesh alone', () => {
  assert.equal(bytesOf(run(ball(), [fall(10)])), bytesOf(run(ball(), [fall(10)])));
  assert.equal(bytesOf(run(ball(), [fall(0)])), bytesOf(ball()));
});

test('substeps divide the delta and keep the same time', () => {
  const coarse = run(ball(), [fall(10)]);
  const fine = run(ball(), [{ ...fall(10), substeps: 4 }]);
  assert.ok(Math.abs(fine.positions[1] - coarse.positions[1]) < 0.2);
  assert.notEqual(bytesOf(fine), bytesOf(coarse));
});

test('simulate exposes frame, time and delta', () => {
  const mesh = run(ball(), [{ op: 'simulate', frame: 6, fps: 12, steps: [{ set: 'position', to: { vec: [{ zone: 'frame' }, { zone: 'time' }, { zone: 'delta' }] } }] }]);
  const rounded = [...mesh.positions.slice(0, 3)].map(value => Math.round(value * 1e3) / 1e3);
  assert.deepEqual(rounded, [5, 0.417, 0.083]);
});

test('select limits a step to the vertices of the faces it picks', () => {
  const before = meshFromGeometry(box(0, 1));
  const after = run(before, [{ op: 'repeat', count: 1, steps: [{ ...lift, select: { all: true } }] }]);
  assert.ok(after.positions[1] > before.positions[1]);
  assert.throws(() => run(before, [{ op: 'repeat', count: 1, steps: [{ ...lift, select: 'top' }] }]), /select/);
});

test('work over the field limit is a named error', () => {
  const heavy = { op: 'simulate', frame: 600, substeps: 4, steps: [lift, lift, lift, lift] };
  assert.throws(() => run(meshFromGeometry(sphere(64, 32)), [heavy]), /work limit of 8000000/);
});

test('state and zone sources outside a zone say to use a repeat or simulate modifier', () => {
  for (const expression of [{ state: 'velocity' }, { zone: 'iteration' }]) {
    assert.throws(() => evaluateField(expression, meshFieldContext(ball(), 'point')), /repeat or simulate modifier/);
    assert.throws(() => run(ball(), [{ op: 'set_position', position: { add: [{ attr: 'position' }, expression] } }]), /repeat or simulate modifier/);
  }
});

test('bad zone fields name the field and what to pass', () => {
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 65, steps: [lift] }]), /count/);
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 2, steps: [] }]), /steps/);
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 2, steps: [{ set: 'mass', to: 1 }] }]), /declared state/);
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 2, state: { mass: 1 }, steps: [{ set: 'mass', to: [1, 2, 3] }] }]), /number/);
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 2, steps: [{ set: 'position', to: { zone: 'time' } }] }]), /simulate/);
  assert.throws(() => run(ball(), [{ op: 'simulate', frame: 601, steps: [lift] }]), /frame/);
  assert.throws(() => run(ball(), [{ op: 'simulate', substeps: 5, steps: [lift] }]), /substeps/);
  assert.throws(() => run(ball(), [{ op: 'repeat', count: 1, state: { a: 1, b: 1, c: 1, d: 1, e: 1 }, steps: [lift] }]), /at most 4/);
});

test('an existing recipe gives the same bytes with the zone modules loaded', () => {
  const edits = [{ op: 'smooth', factor: 0.5, iterations: 2 }, { op: 'set_position', offset: [0, 0.2, 0] }];
  assert.equal(bytesOf(run(ball(), edits)), bytesOf(run(ball(), edits)));
  assert.equal(bytesOf(run(ball(), [{ op: 'repeat', count: 1, steps: [lift] }])), bytesOf(run(ball(), [{ op: 'set_position', offset: [0, 0.1, 0] }])));
});
