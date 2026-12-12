import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadDualQuaternionSkinning } from '../src/mesh.js';
import { applyPoseAsRest } from '../src/pose-library.js';
import { skinnedWorldPositions } from '../src/skinning-pose.js';
import { skinPositionsDualQuaternion } from '../src/skinning-dual-quaternion.js';

const IDENTITY_MESH = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function matrixAbout(axis, degrees, translation = [0, 0, 0]) {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  const columns = {
    y: [cos, 0, -sin, 0, 0, 1, 0, 0, sin, 0, cos, 0],
    z: [cos, sin, 0, 0, -sin, cos, 0, 0, 0, 0, 1, 0],
  }[axis];
  return [...columns, ...translation, 1];
}

function palette(...matrices) {
  return new Float64Array(matrices.flat());
}

function single(position, weights, indices = [0, 1, 0, 0]) {
  return { positions: position, skinIndices: indices, skinWeights: weights };
}

function closeTo(actual, expected, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length);
  expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) <= tolerance, `index ${index}: ${actual[index]} is not ${value}`));
}

// A closed cylinder along +x of radius 0.5 and length 2 with 16 sides and 8 segments; the weight of joint 1 rises from 0 to 1 along x.
function cylinder() {
  const sides = 16;
  const rings = 9;
  const positions = [];
  const weights = [];
  for (let ring = 0; ring < rings; ring++) {
    const x = (ring * 2) / (rings - 1);
    for (let side = 0; side < sides; side++) {
      const angle = (side * 2 * Math.PI) / sides;
      positions.push(x, 0.5 * Math.cos(angle), 0.5 * Math.sin(angle));
    }
  }
  positions.push(0, 0, 0, 2, 0, 0);
  const vertexCount = positions.length / 3;
  const skinIndices = [];
  const skinWeights = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const blend = positions[vertex * 3] / 2;
    skinIndices.push(0, 1, 0, 0);
    skinWeights.push(1 - blend, blend, 0, 0);
  }
  const indices = [];
  const ringStart = ring => ring * sides;
  for (let ring = 0; ring < rings - 1; ring++) {
    for (let side = 0; side < sides; side++) {
      const next = (side + 1) % sides;
      const nearSide = ringStart(ring) + side;
      const nearNext = ringStart(ring) + next;
      const farNext = ringStart(ring + 1) + next;
      const farSide = ringStart(ring + 1) + side;
      indices.push(nearSide, nearNext, farNext, nearSide, farNext, farSide);
    }
  }
  const startCap = rings * sides;
  const endCap = startCap + 1;
  for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    indices.push(startCap, ringStart(0) + next, ringStart(0) + side);
    indices.push(endCap, ringStart(rings - 1) + side, ringStart(rings - 1) + next);
  }
  return { positions, skinIndices, skinWeights, indices };
}

function closedVolume(positions, indices) {
  let volume = 0;
  for (let corner = 0; corner < indices.length; corner += 3) {
    const [first, second, third] = [0, 1, 2].map(slot => Array.from(positions.slice(indices[corner + slot] * 3, indices[corner + slot] * 3 + 3)));
    volume += (first[0] * (second[1] * third[2] - second[2] * third[1])
      - first[1] * (second[0] * third[2] - second[2] * third[0])
      + first[2] * (second[0] * third[1] - second[1] * third[0])) / 6;
  }
  return volume;
}

test('one joint equals its rigid transform', () => {
  // 90 degrees about z then +(1, 2, 3): (1, 0, 0) -> (0, 1, 0) -> (1, 3, 3).
  const result = skinPositionsDualQuaternion(single([1, 0, 0], [1, 0, 0, 0]), palette(matrixAbout('z', 90, [1, 2, 3]), matrixAbout('z', 0)));
  closeTo(result.positions, [1, 3, 3]);
});

test('a half twist about the bone axis keeps the cross-section radius where linear blend collapses it', () => {
  // Joint 1 twists 180 degrees about y. The vertex (1, 0, 0) half way: linear blend gives (1 + -1) / 2 = 0 on x, so radius 0.
  // Dual quaternions blend (0,0,0,1) and (0,1,0,0) into 90 degrees about y, which sends (1, 0, 0) to (0, 0, -1): radius 1.
  const joints = palette(matrixAbout('y', 0), matrixAbout('y', 180));
  const geometry = single([1, 0, 0], [0.5, 0.5, 0, 0]);
  const linear = skinnedWorldPositions(geometry, IDENTITY_MESH, joints);
  assert.ok(Math.hypot(linear[0], linear[2]) < 1e-6);
  const dual = skinPositionsDualQuaternion(geometry, joints).positions;
  closeTo(dual, [0, 0, -1]);
  assert.ok(Math.abs(Math.hypot(dual[0], dual[2]) - 1) < 1e-6);
});

test('a 90 degree bend keeps more volume than linear blend', () => {
  const { positions, skinIndices, skinWeights, indices } = cylinder();
  const joints = palette(matrixAbout('z', 0), matrixAbout('z', 90));
  const geometry = { positions, skinIndices, skinWeights };
  const rest = closedVolume(positions, indices);
  const linear = closedVolume(skinnedWorldPositions(geometry, IDENTITY_MESH, joints), indices);
  const dual = closedVolume(skinPositionsDualQuaternion(geometry, joints).positions, indices);
  // Rest volume of a 16-sided prism: 16 * 0.5 * 0.5^2 * sin(22.5 degrees) * 2 = 1.5307337.
  assert.ok(Math.abs(rest - 1.5307337) < 1e-6, `rest ${rest}`);
  assert.ok(dual > linear, `dual ${dual} linear ${linear}`);
  assert.ok(Math.abs(dual - 1.5160) < 1e-3, `dual ${dual}`);
  assert.ok(Math.abs(linear - 1.2676) < 1e-3, `linear ${linear}`);
});

test('antipodal rotations blend the short way', () => {
  // Joint 0 turns 170 degrees about z, joint 1 turns 190 degrees (-170). Their quaternions have a negative dot product.
  // The short way between them is 180 degrees, so (1, 0, 0) lands on (-1, 0, 0). Without the sign flip it stays at (1, 0, 0).
  const joints = palette(matrixAbout('z', 170), matrixAbout('z', 190));
  const result = skinPositionsDualQuaternion(single([1, 0, 0], [0.5, 0.5, 0, 0]), joints).positions;
  closeTo(result, [-1, 0, 0]);
  const reversed = skinPositionsDualQuaternion(single([1, 0, 0], [0.5, 0.5, 0, 0], [1, 0, 0, 0]), joints).positions;
  closeTo(reversed, [-1, 0, 0]);
});

test('weights that do not sum to one are normalized like linear blend', () => {
  const joints = palette(matrixAbout('z', 0), matrixAbout('z', 90, [2, 0, 0]));
  const half = skinPositionsDualQuaternion(single([1, 0, 0], [0.5, 0.5, 0, 0]), joints).positions;
  const quarter = skinPositionsDualQuaternion(single([1, 0, 0], [0.25, 0.25, 0, 0]), joints).positions;
  closeTo(quarter, Array.from(half));
  assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [0, 0, 0, 0]), joints), /total 0/);
});

test('normals rotate with the blended rotation and stay unit length', () => {
  const joints = palette(matrixAbout('z', 0), matrixAbout('z', 90, [5, 5, 5]));
  const geometry = { ...single([1, 0, 0], [0, 1, 0, 0]), normals: [1, 0, 0] };
  closeTo(skinPositionsDualQuaternion(geometry, joints).normals, [0, 1, 0]);
});

test('a joint with scale, shear or a mirror is refused by name', () => {
  const scaled = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const sheared = [1, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const mirrored = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const bad of [scaled, sheared, mirrored]) {
    assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [0, 1, 0, 0]), palette(matrixAbout('z', 0), bad)), /joint 1 has non-uniform scale, shear or a mirror/);
  }
  // A joint no vertex uses is not checked.
  skinPositionsDualQuaternion(single([1, 0, 0], [1, 0, 0, 0]), palette(matrixAbout('z', 0), scaled));
});

test('bad input names what to pass', () => {
  const joints = palette(matrixAbout('z', 0));
  assert.throws(() => skinPositionsDualQuaternion({ positions: [0, 0, 0] }, joints), /needs positions/);
  assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [1, 0, 0, 0], [3, 0, 0, 0]), joints), /joint index from 0 to 0; got 3/);
  assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [-1, 0, 0, 0]), joints), /0 or more/);
  assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [1, 0, 0, 0]), new Float64Array(15)), /16 numbers/);
});

test('it skins 20000 vertices well inside the time bound', () => {
  const count = 20000;
  const positions = new Float32Array(count * 3).map((_, index) => (index % 7) * 0.1);
  const skinIndices = new Uint16Array(count * 4).map((_, index) => index % 2);
  const skinWeights = new Float32Array(count * 4).map((_, index) => (index % 4 < 2 ? 0.5 : 0));
  const start = performance.now();
  skinPositionsDualQuaternion({ positions, skinIndices, skinWeights }, palette(matrixAbout('z', 0), matrixAbout('z', 90)));
  // Measured about 13 ms locally; the bound is over 40 times that.
  assert.ok(performance.now() - start < 600, `took ${performance.now() - start} ms`);
});

test('the module loads on demand', async () => {
  assert.equal((await loadDualQuaternionSkinning()).skinPositionsDualQuaternion, skinPositionsDualQuaternion);
});

const ARMATURE = {
  id: 'rig',
  bones: [
    { name: 'a', parent: null, head: [0, 0, 0], tail: [1, 0, 0] },
    { name: 'b', parent: 'a', head: [1, 0, 0], tail: [2, 0, 0] },
  ],
};
const STRIP = {
  positions: [0, 0, 0, 1, 0, 0, 1.5, 0, 0, 2, 0, 0],
  skinIndices: [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0],
  skinWeights: [1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0],
};

test('applyPoseAsRest keeps its bytes with preserveVolume off', () => {
  const pose = { a: { translation: [1, 2, 3] }, b: { translation: [0, 2, 0] } };
  const { meshes } = applyPoseAsRest(ARMATURE, pose, { meshes: [STRIP] });
  assert.deepEqual(Array.from(meshes[0].positions), [1, 2, 3, 2, 4, 3, 2.5, 3, 3, 3, 4, 3]);
  // Digest recorded from the code before this change.
  assert.equal(createHash('sha256').update(Buffer.from(meshes[0].positions.buffer)).digest('hex').slice(0, 16), '06c9da69ad7c4309');
  const explicitOff = applyPoseAsRest(ARMATURE, pose, { meshes: [STRIP], preserveVolume: false });
  assert.deepEqual(explicitOff.meshes[0].positions, meshes[0].positions);
});

test('applyPoseAsRest with preserveVolume routes to dual quaternion blending', () => {
  const pose = { b: { rotation: [0, 1, 0, 0] } };
  const mid = { positions: [1.5, 0, 1], skinIndices: [0, 1, 0, 0], skinWeights: [0.5, 0.5, 0, 0] };
  // Bone b twists 180 degrees about y around its head (1, 0, 0), which sends (1.5, 0, 1) to (0.5, 0, -1) and moves it by (-1, 0, -2).
  // Linear blend averages (1.5, 0, 1) and (0.5, 0, -1) into (1, 0, 0). The blended dual quaternion turns 90 degrees about y
  // and moves by (1, 0, 1), so (1.5, 0, 1) goes to (1, 0, -1.5) + (1, 0, 1) = (2, 0, -0.5).
  const linear = applyPoseAsRest(ARMATURE, pose, { meshes: [mid] }).meshes[0].positions;
  closeTo(linear, [1, 0, 0]);
  const dual = applyPoseAsRest(ARMATURE, pose, { meshes: [mid], preserveVolume: true }).meshes[0].positions;
  closeTo(dual, [2, 0, -0.5]);
  assert.throws(() => applyPoseAsRest(ARMATURE, pose, { meshes: [mid], preserveVolume: 'yes' }), /preserveVolume must be true or false/);
  assert.throws(() => applyPoseAsRest(ARMATURE, { b: { scale: [2, 1, 1] } }, { meshes: [mid], preserveVolume: true }), /joint 1 has non-uniform scale/);
});
