import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createSkinPose, skinnedWorldBounds } from '../src/skinning.js';

function triangleGeometry(skinIndices, skinWeights) {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    skinIndices: Uint16Array.from(skinIndices),
    skinWeights: Float32Array.from(skinWeights),
  };
}

test('skinned bounds blend by normalized weights, as the renderer does, when the weights do not sum to one', () => {
  const pose = createSkinPose(1);
  pose.jointMatrices.set(mat4.fromTranslation(mat4.create(), [10, 0, 0]));
  const geometry = triangleGeometry(Array(12).fill(0), [0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 0, 0, 0]);
  const bounds = skinnedWorldBounds(geometry, pose, mat4.create());
  assert.deepEqual(bounds.minimum, [10, 0, 0]);
  assert.deepEqual(bounds.maximum, [11, 1, 0]);
});
