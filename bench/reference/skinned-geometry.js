// CPU skinning for describeScene: Blender's glTF importer cannot reproduce some rigs' pose, so Blender gets the skinned
// result as plain geometry. Moved here from src/path-tracer-scene.js when the path tracer left the core (#4278).

function addWeightedTransform(output, offset, palette, joint, weight, x, y, z, translationWeight) {
  const base = joint * 16;
  output[offset] += weight * (palette[base] * x + palette[base + 4] * y + palette[base + 8] * z + palette[base + 12] * translationWeight);
  output[offset + 1] += weight * (palette[base + 1] * x + palette[base + 5] * y + palette[base + 9] * z + palette[base + 13] * translationWeight);
  output[offset + 2] += weight * (palette[base + 2] * x + palette[base + 6] * y + palette[base + 10] * z + palette[base + 14] * translationWeight);
}

// Adds the weighted upper 3x3 of one joint matrix to the blended deformation matrix (row major, as normalMatrix reads it).
function addWeightedLinearPart(blended, palette, joint, weight) {
  const base = joint * 16;
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      blended[row * 3 + column] += weight * palette[base + column * 4 + row];
    }
  }
}

/** The geometry of a skinned part at its current pose, as plain positions and normals. */
export function skinnedGeometry(part) {
  const { geometry, skin } = part;
  const vertexCount = geometry.positions.length / 3;
  const positions = new Float32Array(geometry.positions.length);
  const normals = new Float32Array(geometry.normals.length);
  const blendedLinearPart = new Float64Array(9);
  const influenceCount = geometry.skinWeights.length / vertexCount;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * 3;
    blendedLinearPart.fill(0);
    for (let influence = 0; influence < influenceCount; influence++) {
      const weight = geometry.skinWeights[vertex * influenceCount + influence];
      if (weight === 0) continue;
      const joint = geometry.skinIndices[vertex * influenceCount + influence];
      addWeightedTransform(positions, offset, skin.jointMatrices, joint, weight, geometry.positions[offset], geometry.positions[offset + 1], geometry.positions[offset + 2], 1);
      addWeightedLinearPart(blendedLinearPart, skin.jointMatrices, joint, weight);
    }
    // Like the rasterizer (shaders.js), the normal takes the inverse transpose of the blended deformation, which differs from
    // the deformation itself once a joint scales unevenly.
    const normalTransform = normalMatrix([...blendedLinearPart.slice(0, 3), 0, ...blendedLinearPart.slice(3, 6), 0, ...blendedLinearPart.slice(6, 9), 0, 0, 0, 0, 1]);
    const normalX = geometry.normals[offset];
    const normalY = geometry.normals[offset + 1];
    const normalZ = geometry.normals[offset + 2];
    for (let axis = 0; axis < 3; axis++) {
      normals[offset + axis] = normalTransform[axis * 3] * normalX + normalTransform[axis * 3 + 1] * normalY + normalTransform[axis * 3 + 2] * normalZ;
    }
    const length = Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]) || 1;
    for (let axis = 0; axis < 3; axis++) normals[offset + axis] /= length;
  }
  return { ...geometry, positions, normals };
}

/** Normal matrix (cofactors of the upper 3x3, signed so that mirrored parts keep outward normals), row major. */
function normalMatrix(matrix) {
  const [r0c0, r1c0, r2c0, , r0c1, r1c1, r2c1, , r0c2, r1c2, r2c2] = matrix;
  const cofactors = [
    r1c1 * r2c2 - r2c1 * r1c2, r2c1 * r0c2 - r0c1 * r2c2, r0c1 * r1c2 - r1c1 * r0c2,
    r2c0 * r1c2 - r1c0 * r2c2, r0c0 * r2c2 - r2c0 * r0c2, r1c0 * r0c2 - r0c0 * r1c2,
    r1c0 * r2c1 - r2c0 * r1c1, r2c0 * r0c1 - r0c0 * r2c1, r0c0 * r1c1 - r1c0 * r0c1,
  ];
  const sign = r0c0 * cofactors[0] + r1c0 * cofactors[1] + r2c0 * cofactors[2] < 0 ? -1 : 1;
  return cofactors.map(value => value * sign);
}
