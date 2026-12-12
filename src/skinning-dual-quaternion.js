// Volume preserving skinning on the CPU: each vertex blends the rigid transforms of its joints as unit dual quaternions, so a
// twisted limb keeps its cross-section where a linear blend of matrices collapses it. It is for baking a pose into a mesh
// (applyPoseAsRest with `preserveVolume`); the renderer and its shaders keep linear blend skinning. Plain data in, new
// Float32Arrays out, same input gives the same bytes.

const RIGID_TOLERANCE = 1e-4;

function fail(message) {
  return new RangeError(`skinPositionsDualQuaternion: ${message}`);
}

function rotationToQuaternion(matrix, base) {
  const m00 = matrix[base];
  const m10 = matrix[base + 1];
  const m20 = matrix[base + 2];
  const m01 = matrix[base + 4];
  const m11 = matrix[base + 5];
  const m21 = matrix[base + 6];
  const m02 = matrix[base + 8];
  const m12 = matrix[base + 9];
  const m22 = matrix[base + 10];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const scale = Math.sqrt(trace + 1) * 2;
    return [(m21 - m12) / scale, (m02 - m20) / scale, (m10 - m01) / scale, scale / 4];
  }
  if (m00 > m11 && m00 > m22) {
    const scale = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return [scale / 4, (m01 + m10) / scale, (m02 + m20) / scale, (m21 - m12) / scale];
  }
  if (m11 > m22) {
    const scale = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / scale, scale / 4, (m12 + m21) / scale, (m02 - m20) / scale];
  }
  const scale = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / scale, (m12 + m21) / scale, scale / 4, (m10 - m01) / scale];
}

function assertRigid(matrix, base, joint) {
  for (let element = 0; element < 16; element++) {
    if (!Number.isFinite(matrix[base + element])) throw fail(`joint ${joint} has a matrix entry that is not a finite number (entry ${element} is ${matrix[base + element]}); pass finite numbers.`);
  }
  const columns = [0, 4, 8].map(offset => [matrix[base + offset], matrix[base + offset + 1], matrix[base + offset + 2]]);
  const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
  const rigid = columns.every((column, index) => Math.abs(dot(column, column) - 1) <= RIGID_TOLERANCE
    && columns.every((other, otherIndex) => otherIndex <= index || Math.abs(dot(column, other)) <= RIGID_TOLERANCE));
  const cross = [
    columns[0][1] * columns[1][2] - columns[0][2] * columns[1][1],
    columns[0][2] * columns[1][0] - columns[0][0] * columns[1][2],
    columns[0][0] * columns[1][1] - columns[0][1] * columns[1][0],
  ];
  if (!rigid || dot(cross, columns[2]) <= 0) {
    throw fail(`joint ${joint} is not a rigid transform: it has a scale other than 1 (within ${RIGID_TOLERANCE}), a shear or a mirror. Bake the scale into the mesh first, or leave preserveVolume off to use linear blend.`);
  }
}

/** One dual quaternion per joint, 8 numbers each: real part [x, y, z, w], then dual part 0.5 * translation * real. */
function jointDualQuaternions(jointMatrices, jointCount, usedJoints) {
  const output = new Float64Array(jointCount * 8);
  for (const joint of usedJoints) {
    const base = joint * 16;
    assertRigid(jointMatrices, base, joint);
    const [x, y, z, w] = rotationToQuaternion(jointMatrices, base);
    const length = Math.hypot(x, y, z, w);
    const real = [x / length, y / length, z / length, w / length];
    const tx = jointMatrices[base + 12];
    const ty = jointMatrices[base + 13];
    const tz = jointMatrices[base + 14];
    const offset = joint * 8;
    output.set(real, offset);
    output[offset + 4] = 0.5 * (tx * real[3] + ty * real[2] - tz * real[1]);
    output[offset + 5] = 0.5 * (-tx * real[2] + ty * real[3] + tz * real[0]);
    output[offset + 6] = 0.5 * (tx * real[1] - ty * real[0] + tz * real[3]);
    output[offset + 7] = 0.5 * (-tx * real[0] - ty * real[1] - tz * real[2]);
  }
  return output;
}

function readGeometry(geometry, jointMatrices) {
  const { positions, normals, skinIndices, skinWeights } = geometry ?? {};
  if (!positions || !skinIndices || !skinWeights) {
    throw fail('geometry needs positions (3 numbers per vertex), skinIndices and skinWeights (4 per vertex), such as { positions: [0, 0, 0], skinIndices: [0, 0, 0, 0], skinWeights: [1, 0, 0, 0] }.');
  }
  const vertexCount = positions.length / 3;
  if (!Number.isInteger(vertexCount) || skinIndices.length !== vertexCount * 4 || skinWeights.length !== vertexCount * 4) {
    throw fail(`positions must hold 3 numbers and skinIndices and skinWeights 4 numbers per vertex; got ${positions.length}, ${skinIndices.length} and ${skinWeights.length} numbers.`);
  }
  if (normals && normals.length !== positions.length) throw fail(`normals must hold 3 numbers per vertex (${positions.length} in all); got ${normals.length}.`);
  if (!jointMatrices || jointMatrices.length % 16 !== 0 || jointMatrices.length === 0) {
    throw fail('jointMatrices must hold one column-major 4 x 4 matrix (16 numbers) per joint, such as poseJointMatrices returns.');
  }
  const jointCount = jointMatrices.length / 16;
  for (let index = 0; index < positions.length; index++) {
    if (!Number.isFinite(positions[index])) throw fail(`vertex ${Math.floor(index / 3)} has a position that is not a finite number (positions[${index}] is ${positions[index]}); pass finite numbers.`);
  }
  const usedJoints = new Set();
  for (let slot = 0; slot < skinIndices.length; slot++) {
    const weight = skinWeights[slot];
    if (!Number.isFinite(weight) || weight < 0) throw fail(`skinWeights[${slot}] must be a finite number of 0 or more; got ${weight}.`);
    if (weight === 0) continue;
    const joint = skinIndices[slot];
    if (!Number.isInteger(joint) || joint < 0 || joint >= jointCount) throw fail(`skinIndices[${slot}] must be a joint index from 0 to ${jointCount - 1}; got ${joint}.`);
    usedJoints.add(joint);
  }
  return { vertexCount, usedJoints: [...usedJoints].sort((first, second) => first - second), jointCount };
}

function canonicalInfluences(geometry, vertex, influences) {
  const base = vertex * 4;
  influences.length = 0;
  for (let slot = 0; slot < 4; slot++) {
    const weight = geometry.skinWeights[base + slot];
    if (weight !== 0) influences.push({ joint: geometry.skinIndices[base + slot], weight });
  }
  return influences.sort((first, second) => first.joint - second.joint || first.weight - second.weight);
}

function blendVertex(dual, geometry, vertex, blended, influences) {
  canonicalInfluences(geometry, vertex, influences);
  let weightTotal = 0;
  for (const { weight } of influences) weightTotal += weight;
  if (!(weightTotal > 0)) throw fail(`vertex ${vertex} has weights that total ${weightTotal}; give every vertex a positive total.`);
  blended.fill(0);
  // The heaviest influence, lowest joint index on a tie, picks the side every other joint flips to, so slot order never matters.
  let anchor = influences[0];
  for (const influence of influences) if (influence.weight > anchor.weight) anchor = influence;
  const anchorOffset = anchor.joint * 8;
  for (const { joint, weight: rawWeight } of influences) {
    const weight = rawWeight / weightTotal;
    const offset = joint * 8;
    const anchorDot = dual[anchorOffset] * dual[offset] + dual[anchorOffset + 1] * dual[offset + 1]
      + dual[anchorOffset + 2] * dual[offset + 2] + dual[anchorOffset + 3] * dual[offset + 3];
    const signed = anchorDot < 0 ? -weight : weight;
    for (let element = 0; element < 8; element++) blended[element] += signed * dual[offset + element];
  }
  const length = Math.hypot(blended[0], blended[1], blended[2], blended[3]);
  if (length === 0) throw fail(`vertex ${vertex} blends joints whose rotations cancel out; change its weights.`);
  for (let element = 0; element < 8; element++) blended[element] /= length;
}

function rotate(quaternion, x, y, z, output) {
  const [qx, qy, qz, qw] = quaternion;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  output[0] = x + qw * tx + qy * tz - qz * ty;
  output[1] = y + qw * ty + qz * tx - qx * tz;
  output[2] = z + qw * tz + qx * ty - qy * tx;
}

/**
 * Skins a mesh with dual quaternion blending and returns `{ positions, normals }` as Float32Arrays (`normals` only when the
 * geometry has them). `geometry` is `{ positions, normals?, skinIndices, skinWeights }` with 4 influences per vertex, and
 * `jointMatrices` is the column-major palette `poseJointMatrices` returns. Weights are normalized per vertex like the linear
 * blend does; every joint a vertex uses must be a rigid transform. A joint with scale, shear or a mirror throws a RangeError
 * that names it (no silent fallback to linear blend). The sign of each joint is flipped to the side of the vertex's heaviest
 * influence (lowest joint index on a tie), so blends take the short way round and slot order never changes the bytes.
 */
export function skinPositionsDualQuaternion(geometry, jointMatrices) {
  const { vertexCount, usedJoints, jointCount } = readGeometry(geometry, jointMatrices);
  const dual = jointDualQuaternions(jointMatrices, jointCount, usedJoints);
  const { positions, normals } = geometry;
  const skinnedPositions = new Float32Array(positions.length);
  const skinnedNormals = normals ? new Float32Array(normals.length) : undefined;
  const blended = new Float64Array(8);
  const influences = [];
  const rotated = [0, 0, 0];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    blendVertex(dual, geometry, vertex, blended, influences);
    const offset = vertex * 3;
    const real = [blended[0], blended[1], blended[2], blended[3]];
    rotate(real, positions[offset], positions[offset + 1], positions[offset + 2], rotated);
    const [rx, ry, rz, rw] = real;
    const [dx, dy, dz, dw] = [blended[4], blended[5], blended[6], blended[7]];
    skinnedPositions[offset] = rotated[0] + 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
    skinnedPositions[offset + 1] = rotated[1] + 2 * (-dw * ry + dy * rw - dz * rx + dx * rz);
    skinnedPositions[offset + 2] = rotated[2] + 2 * (-dw * rz + dz * rw - dx * ry + dy * rx);
    if (skinnedNormals) {
      rotate(real, normals[offset], normals[offset + 1], normals[offset + 2], rotated);
      skinnedNormals.set(rotated, offset);
    }
  }
  return skinnedNormals ? { positions: skinnedPositions, normals: skinnedNormals } : { positions: skinnedPositions };
}
