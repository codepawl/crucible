import test from 'node:test';
import assert from 'node:assert/strict';
import { oceanMesh } from '../src/mesh-ocean-modifier.js';
import { createMeshData } from '../src/mesh-data.js';
import { oceanWakePoint } from '../src/physics-ocean-frame.js';
import { normalizeOcean, seaHeightAt } from '../src/physics-buoyancy.js';

const SEA = { windSpeed: 6, direction: 20, size: 30, seed: 5, time: 1.5, resolution: 5 };
const SAMPLE_POINTS = [[5, 2], [2, 5], [-7, 3], [3, -7], [11, -4], [-9, 8]];

function drawnHeights(choppiness) {
  const positions = new Float32Array(SAMPLE_POINTS.flatMap(([x, z]) => [x, 0, z]));
  const faces = { faceOffsets: new Uint32Array([0, 3]), cornerVertices: new Uint32Array([0, 1, 2]) };
  const mesh = oceanMesh(createMeshData({ positions, ...faces }), { axis: 'y', ...SEA, choppiness });
  return SAMPLE_POINTS.map((_, index) => ({ x: mesh.positions[index * 3], height: mesh.positions[index * 3 + 1], z: mesh.positions[index * 3 + 2] }));
}

test('a body floats on the wave the ocean mesh draws at the same place, not on its mirror', () => {
  const ocean = normalizeOcean({ ...SEA, choppiness: 0 });
  for (const { x, z, height } of drawnHeights(0)) {
    assert.ok(Math.abs(seaHeightAt(ocean, x, z, 0) - height) < 1e-4, `at ${x}, ${z}: physics ${seaHeightAt(ocean, x, z, 0)}, drawn ${height}`);
  }
});

test('with choppy waves the sea under a body is the drawn height at the drawn, pulled position', () => {
  const ocean = normalizeOcean({ ...SEA, choppiness: 0.6 });
  for (const { x, z, height } of drawnHeights(0.6)) {
    assert.ok(Math.abs(seaHeightAt(ocean, x, z, 0) - height) < 0.02, `at ${x}, ${z}: physics ${seaHeightAt(ocean, x, z, 0)}, drawn ${height}`);
  }
});

test('rotated and scaled seas lift a floating point to the drawn crest in world space', () => {
  const faces = { faceOffsets: new Uint32Array([0, 3]), cornerVertices: new Uint32Array([0, 1, 2]) };
  const frame = { axis: 'z', matrix: [2, 0, 0, 0, 0, 0, -3, 0, 0, 1.5, 0, 0, 7, 2, -4, 1] };
  for (const choppiness of [0, 0.6]) {
    const ocean = normalizeOcean({ ...SEA, level: 2, frame, choppiness });
    assert.deepEqual(oceanWakePoint(ocean.frame, [9, -10, 0.6, 0.4]), [1, 2, 0.6, 0.4]);
    const positions = new Float32Array(SAMPLE_POINTS.flatMap(([x, y]) => [x, y, 0]));
    const mesh = oceanMesh(createMeshData({ positions, ...faces }), { axis: 'z', ...SEA, choppiness });
    for (let index = 0; index < positions.length; index += 3) {
      const x = 7 + 2 * mesh.positions[index];
      const z = -4 - 3 * mesh.positions[index + 1];
      const drawn = 2 + 1.5 * mesh.positions[index + 2];
      const height = ocean.level + seaHeightAt(ocean, x, z, 0);
      assert.ok(Math.abs(height - drawn) < (choppiness ? 0.03 : 1e-4), `physics ${height}, drawn ${drawn}`);
    }
  }
});

test('a tilted x-up ocean includes the horizontal shift caused by the wave height', () => {
  const angle = Math.PI / 18;
  const sine = Math.sin(angle);
  const cosine = Math.cos(angle);
  const frame = { axis: 'x', matrix: [sine, cosine, 0, 0, -cosine, sine, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const ocean = normalizeOcean({ ...SEA, choppiness: 0, frame });
  const plain = normalizeOcean({ ...SEA, choppiness: 0 });
  for (const [y, z] of SAMPLE_POINTS) {
    const lift = seaHeightAt(plain, z, y, 0);
    const drawn = cosine * lift + sine * y;
    assert.ok(Math.abs(seaHeightAt(ocean, sine * lift - cosine * y, z, 0) - drawn) < 0.001);
  }
  assert.throws(() => normalizeOcean({ frame: { ...frame, axis: 'q' } }), /axis must be/);
  assert.throws(() => normalizeOcean({ frame: { ...frame, matrix: [] } }), /world matrix/);
});
