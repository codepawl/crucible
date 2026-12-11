import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, sphere } from '../src/geometry.js';
import { applyMeshEdits, meshFromGeometry, signedVolume, surfaceDeviation } from '../src/mesh.js';
import { remeshMesh } from '../src/mesh-remesh.js';
import { remeshWithFinish, ADAPTIVITY_MAX_ANGLE_DEGREES } from '../src/mesh-remesh-finish.js';

const bumpySphere = () => meshFromGeometry(sphere(24, 14));
const cube = () => meshFromGeometry(box(0, 1));

test('with no finishing option the result is the plain remesh', () => {
  const source = bumpySphere();
  const plain = remeshMesh(source, { mode: 'smooth', resolution: 16 });
  const finished = remeshWithFinish(source, { mode: 'smooth', resolution: 16 });
  assert.deepEqual(Array.from(finished.mesh.positions), Array.from(plain.mesh.positions));
  assert.equal(finished.mesh.faceCount, plain.mesh.faceCount);
});

test('adaptivity merges flat faces and keeps the surface within a tenth of the box size', () => {
  const source = cube();
  const plain = remeshMesh(source, { mode: 'sharp', resolution: 16 });
  const merged = remeshWithFinish(source, { mode: 'sharp', resolution: 16, adaptivity: 1 });
  assert.ok(merged.mesh.faceCount < plain.mesh.faceCount / 4, `${merged.mesh.faceCount} faces against ${plain.mesh.faceCount}`);
  const gap = surfaceDeviation(merged.mesh, plain.mesh).hausdorff;
  assert.ok(gap < 0.1, `deviation ${gap}`);
});

test('adaptivity grows monotonically with its value and is deterministic', () => {
  const source = cube();
  const counts = [0, 0.5, 1].map(adaptivity => remeshWithFinish(source, { mode: 'sharp', resolution: 16, adaptivity }).mesh.faceCount);
  assert.ok(counts[1] <= counts[0] && counts[2] <= counts[1], counts.join(', '));
  assert.ok(counts[1] < counts[0] && counts[2] < counts[0], `adaptivity does nothing on a box: ${counts.join(', ')}`);
  const sphereCounts = [0, 0.5, 1].map(adaptivity => remeshWithFinish(bumpySphere(), { resolution: 16, adaptivity }).mesh.faceCount);
  assert.ok(sphereCounts[1] <= sphereCounts[0] && sphereCounts[2] <= sphereCounts[1], sphereCounts.join(', '));
  const again = remeshWithFinish(source, { mode: 'sharp', resolution: 16, adaptivity: 1 });
  const first = remeshWithFinish(source, { mode: 'sharp', resolution: 16, adaptivity: 1 });
  assert.deepEqual(Array.from(again.mesh.positions), Array.from(first.mesh.positions));
  assert.ok(ADAPTIVITY_MAX_ANGLE_DEGREES > 0);
});

test('preserveVolume brings the volume within 1 percent of the input', () => {
  const source = bumpySphere();
  const target = signedVolume(source);
  const plain = remeshMesh(source, { mode: 'voxel', resolution: 12 });
  const kept = remeshWithFinish(source, { mode: 'voxel', resolution: 12, preserveVolume: true });
  const plainError = Math.abs(signedVolume(plain.mesh) - target) / target;
  const keptError = Math.abs(signedVolume(kept.mesh) - target) / target;
  assert.ok(plainError > keptError, `plain ${plainError}, kept ${keptError}`);
  assert.ok(keptError < 0.01, `kept ${keptError}`);
  assert.equal(kept.mesh.faceCount, plain.mesh.faceCount);
});

test('preserveVolume together with adaptivity still lands within 1 percent', () => {
  const source = bumpySphere();
  const target = signedVolume(source);
  const kept = remeshWithFinish(source, { resolution: 20, adaptivity: 1, preserveVolume: true });
  assert.ok(Math.abs(signedVolume(kept.mesh) - target) / target < 0.01);
});

test('relax passes keep the surface on the source and are deterministic', () => {
  const source = bumpySphere();
  const plain = remeshMesh(source, { mode: 'voxel', resolution: 14 });
  const relaxed = remeshWithFinish(source, { mode: 'voxel', resolution: 14, relaxIterations: 4 });
  assert.equal(relaxed.mesh.faceCount, plain.mesh.faceCount);
  assert.notDeepEqual(Array.from(relaxed.mesh.positions), Array.from(plain.mesh.positions));
  assert.ok(surfaceDeviation(relaxed.mesh, source).toReference < 1e-4);
  const again = remeshWithFinish(source, { mode: 'voxel', resolution: 14, relaxIterations: 4 });
  assert.deepEqual(Array.from(again.mesh.positions), Array.from(relaxed.mesh.positions));
});

test('bad values name the field and what to pass', () => {
  const source = cube();
  assert.throws(() => remeshWithFinish(source, { resolution: 8, relaxIterations: 9 }), /relaxIterations/);
  assert.throws(() => remeshWithFinish(source, { resolution: 8, adaptivity: 2 }), /adaptivity/);
  assert.throws(() => remeshWithFinish(source, { resolution: 8, preserveVolume: 'yes' }), /preserveVolume must be true or false/);
  assert.throws(() => remeshWithFinish(source, { mode: 'soup', resolution: 8, preserveVolume: true }), /soup mode takes open ones/);
});

test('the remesh edit takes the options and rejects bad ones with the edit index', () => {
  const source = cube();
  const { mesh, results } = applyMeshEdits(source, [{ op: 'remesh', mode: 'sharp', resolution: 12, adaptivity: 1, preserveVolume: true }]);
  assert.ok(mesh.faceCount > 0);
  assert.ok(Math.abs(signedVolume(mesh) - signedVolume(source)) / signedVolume(source) < 0.01);
  assert.ok(results);
  assert.throws(() => applyMeshEdits(source, [{ op: 'remesh', resolution: 12, adaptivity: 3 }]), /adaptivity/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'remesh', resolution: 12, relaxIterations: 1.5 }]), /relaxIterations/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'remesh', resolution: 12, preserveVolume: 1 }]), /preserveVolume/);
});
