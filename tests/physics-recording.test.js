import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { importPhysicsRecording, physicsEngineLoaded } from '../src/physics.js';

function recording() {
  return {
    bodyNames: ['left', 'right'],
    timestep: 1 / 24,
    poses: new Float32Array([
      1, 2, 3, 0, 0, 0, 2, 4, 5, 6, 0, 0, 0, 1,
      3, 4, 5, 0, 0, 1, 0, 8, 9, 10, 0, 0, 0, -1,
    ]),
  };
}

test('imported poses are owned, normalized and seekable without a solver', () => {
  const input = recording();
  const scene = importPhysicsRecording({ ...input, maxMemoryBytes: input.poses.byteLength });
  assert.equal(scene.memoryPlan.timelineBytes, input.poses.byteLength);
  assert.equal(scene.memoryPlan.solverReserveBytes, 0);
  assert.deepEqual(scene.restFrames, [-1, -1]);
  assert.deepEqual(scene.contactEvents, []);
  input.poses.fill(NaN);
  input.bodyNames.reverse();
  assert.deepEqual(scene.bodyNames, ['left', 'right']);
  const output = new Float32Array(14);
  assert.equal(scene.sample(1, output), output);
  assert.deepEqual([...output], [3, 4, 5, 0, 0, 1, 0, 8, 9, 10, 0, 0, 0, -1]);
  assert.deepEqual([...scene.sample(-1)], [1, 2, 3, 0, 0, 0, 1, 4, 5, 6, 0, 0, 0, 1]);
  const part = { matrix: mat4.fromScaling(mat4.create(), [2, 3, 4]) };
  const player = scene.bindParts([{ body: 'left', part }]);
  player.apply(scene.duration / 2);
  assert.deepEqual([...part.matrix.slice(12, 15)], [2, 3, 4]);
  assert.ok(Math.abs(part.matrix[1] - 2) < 1e-6);
  assert.equal(scene.sample(scene.duration / 2)[13], 1);
  scene.dispose();
  assert.throws(() => player.apply(0), /disposed/);
  assert.equal(physicsEngineLoaded(), false);
});

test('a single frame clamps both ways and accepts a view into a larger buffer', () => {
  const input = recording();
  const scene = importPhysicsRecording({ ...input, poses: input.poses.subarray(14) });
  assert.equal(scene.duration, 0);
  assert.deepEqual(scene.sample(-1), input.poses.subarray(14));
  assert.deepEqual(scene.sample(1), scene.sample(0));
});

test('bad recording layouts, names, budgets and poses fail on import', () => {
  function rejects(options, message) {
    assert.throws(() => importPhysicsRecording({ ...recording(), ...options }), message);
  }
  rejects({ typo: 1 }, /unsupported/);
  rejects({ bodyNames: [] }, /nonempty/);
  rejects({ bodyNames: ['a', 'a'] }, /unique/);
  rejects({ bodyNames: Array(4097) }, /4096/);
  rejects({ timestep: 0 }, /timestep/);
  rejects({ timestep: 2 }, /timestep/);
  rejects({ maxMemoryBytes: 111 }, /maxMemoryBytes/);
  rejects({ poses: [] }, /Float32Array/);
  rejects({ poses: new Float32Array(13) }, /frameCount/);
  rejects({ poses: new Float32Array(0) }, /frameCount/);
  rejects({ poses: new Float32Array(14) }, /quaternions/);
  rejects({ poses: recording().poses.fill(Infinity, 7, 8) }, /translations/);
  rejects({ poses: recording().poses.fill(NaN, 27) }, /quaternions/);
});
