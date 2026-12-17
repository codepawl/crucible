import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTerrainNormalMap,
  buildValleySkyOcclusion,
  SKY_OCCLUSION_HEIGHT,
  SKY_OCCLUSION_WIDTH,
  SUMMIT_TERRAIN_DOMAIN,
} from '../scripts/alpine-lake/summit-occlusion.js';

test('buildValleySkyOcclusion returns full sky visibility on a flat terrain grid', () => {
  const cols = 41;
  const rows = 31;
  const flatGrid = new Float32Array(cols * rows).fill(4);
  const result = buildValleySkyOcclusion(flatGrid, cols, rows, 2);
  assert.equal(result.width, SKY_OCCLUSION_WIDTH);
  assert.equal(result.height, SKY_OCCLUSION_HEIGHT);
  assert.equal(result.data.length, SKY_OCCLUSION_WIDTH * SKY_OCCLUSION_HEIGHT * 4);
  for (let index = 0; index < result.data.length; index += 4) {
    assert.equal(result.data[index], 255);
    assert.equal(result.data[index + 1], 255);
    assert.equal(result.data[index + 3], 255);
  }
});

test('buildValleySkyOcclusion darkens deep valley troughs relative to ridges deterministically', () => {
  const cols = 65;
  const rows = 65;
  const canyon = new Float32Array(cols * rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const distanceFromCenter = Math.hypot(x - 32, z - 32) * 2;
      canyon[z * cols + x] = Math.min(28, distanceFromCenter * 0.85);
    }
  }
  const first = buildValleySkyOcclusion(canyon, cols, rows, 2, { width: 32, height: 32 });
  const second = buildValleySkyOcclusion(canyon, cols, rows, 2, { width: 32, height: 32 });
  assert.deepEqual(first.data, second.data);

  const centerOffset = (16 * 32 + 16) * 4;
  const ridgeOffset = (2 * 32 + 2) * 4;
  assert.ok(first.data[centerOffset] < first.data[ridgeOffset], 'trough sky visibility should be below ridge');
  assert.ok(first.data[centerOffset + 1] < first.data[ridgeOffset + 1], 'trough crevice occlusion should be below ridge');
  assert.ok(SUMMIT_TERRAIN_DOMAIN.heightSpan > 0);
});

test('buildTerrainNormalMap computes deterministic upward normals on flat terrain and tilted normals on slopes', () => {
  const cols = 17;
  const rows = 17;
  const step = 2;
  const flat = new Float32Array(cols * rows).fill(5);
  const flatNormals = buildTerrainNormalMap(flat, cols, rows, step);
  assert.equal(flatNormals.data.length, cols * rows * 4);
  const midOffset = (8 * cols + 8) * 4;
  assert.ok(Math.abs(flatNormals.data[midOffset] - 128) <= 1);
  assert.equal(flatNormals.data[midOffset + 1], 255);
  assert.ok(Math.abs(flatNormals.data[midOffset + 2] - 128) <= 1);

  const ramp = new Float32Array(cols * rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) ramp[z * cols + x] = x * step;
  }
  const firstRamp = buildTerrainNormalMap(ramp, cols, rows, step);
  const secondRamp = buildTerrainNormalMap(ramp, cols, rows, step);
  assert.deepEqual(firstRamp.data, secondRamp.data);
  // 45-degree slope rising in +X has normal ~ (-0.707, 0.707, 0)
  const decodedX = (firstRamp.data[midOffset] / 255) * 2 - 1;
  const decodedY = (firstRamp.data[midOffset + 1] / 255) * 2 - 1;
  assert.ok(decodedX < -0.65 && decodedX > -0.76);
  assert.ok(decodedY > 0.65 && decodedY < 0.76);
});
