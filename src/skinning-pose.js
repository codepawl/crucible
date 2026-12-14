// Pose helpers that only hair on a skinned surface needs. They live apart from skinning.js, which the core scene chunk
// shares, so the lazy particles chunk carries them and the core chunk does not grow.

import { mat4 } from 'gl-matrix';

/** World-space vertex positions of a skinned geometry for a joint palette, with weights normalized per vertex. */
export function skinnedWorldPositions(geometry, meshWorld, jointMatrices) {
  const { positions, skinIndices, skinWeights } = geometry;
  const vertexCount = positions.length / 3;
  const output = new Float32Array(positions.length);
  const blended = new Float32Array(16);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const influenceBase = vertex * 4;
    blended.fill(0);
    let weightTotal = 0;
    for (let slot = 0; slot < 4; slot++) weightTotal += skinWeights[influenceBase + slot];
    if (weightTotal <= 0) throw new RangeError('Skin vertex weights must have a positive total.');
    for (let slot = 0; slot < 4; slot++) {
      const weight = skinWeights[influenceBase + slot] / weightTotal;
      if (weight === 0) continue;
      const jointOffset = skinIndices[influenceBase + slot] * 16;
      for (let element = 0; element < 16; element++) blended[element] += weight * jointMatrices[jointOffset + element];
    }
    const matrix = mat4.multiply(blended, meshWorld, blended);
    const offset = vertex * 3;
    const x = positions[offset];
    const y = positions[offset + 1];
    const z = positions[offset + 2];
    output[offset] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
    output[offset + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
    output[offset + 2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
  }
  return output;
}
