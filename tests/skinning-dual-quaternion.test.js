import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadDualQuaternionSkinning } from '../src/mesh.js';
import { applyPoseAsRest } from '../src/pose-library.js';
import { skinnedWorldPositions } from '../src/skinning-pose.js';
import { skinPositionsDualQuaternion } from '../src/skinning-dual-quaternion.js';
import { DUAL_QUATERNION_SKIN_MODE, addDualQuaternionSkinning, createDualQuaternionSkinPose, enableDualQuaternionSkinning } from '../src/skinning-dual-quaternion-shader.js';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { WEBGPU_DEFORM_WGSL } from '../src/glaze-webgpu-deformation.js';
import { createDepthVertexShader, createVertexShader } from '../src/shaders.js';
import { deformationSupport } from '../src/shader-registry.js';
import { createSkinPose } from '../src/skinning.js';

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

function axisAngleMatrix(axis, radians, translation) {
  const length = Math.hypot(...axis);
  const [x, y, z] = axis.map(value => value / length);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const rest = 1 - cos;
  return [
    cos + x * x * rest, y * x * rest + z * sin, z * x * rest - y * sin, 0,
    x * y * rest - z * sin, cos + y * y * rest, z * y * rest + x * sin, 0,
    x * z * rest + y * sin, y * z * rest - x * sin, cos + z * z * rest, 0,
    ...translation, 1,
  ];
}

function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
}

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function bytesOf(result) {
  return createHash('sha256').update(Buffer.from(result.positions.buffer)).digest('hex');
}

test('slot order never changes the result: heaviest influence anchors the sign', () => {
  // Joints 0, 1, 2 turn 0, 180.001 and 90 degrees about y with weights .25, .5, .25. Joint 1 is heaviest, so joint 0 flips to its side:
  // y = .5 + .25 * sin45 = .6768, w = -.25 + .25 * cos45 = -.0732, a turn of 2 * atan2(.6768, -.0732) = 192.35 degrees, so
  // (1, 0, 0) lands on (cos, 0, -sin) = (-0.977, 0, 0.214). Anchored on joint 0 instead it would land on (0.28, 0, 0.96).
  const joints = palette(matrixAbout('y', 0), matrixAbout('y', 180.001), matrixAbout('y', 90));
  const pairs = [[0, 0.25], [1, 0.5], [2, 0.25], [0, 0]];
  const seen = new Set();
  for (const order of permutations(pairs)) {
    const result = skinPositionsDualQuaternion(single([1, 0, 0], order.map(pair => pair[1]), order.map(pair => pair[0])), joints);
    closeTo(result.positions, [-0.977, 0, 0.214], 2e-3);
    seen.add(bytesOf(result));
  }
  assert.equal(seen.size, 1);
});

test('equal weights anchor on the lowest joint index in every slot order', () => {
  const joints = palette(matrixAbout('y', 0), matrixAbout('y', 180.001));
  const first = skinPositionsDualQuaternion(single([1, 0, 0], [0.5, 0.5, 0, 0], [0, 1, 0, 0]), joints);
  const swapped = skinPositionsDualQuaternion(single([1, 0, 0], [0.5, 0.5, 0, 0], [1, 0, 0, 0]), joints);
  assert.equal(bytesOf(first), bytesOf(swapped));
});

test('200 seeded random rigs give identical bytes for every permutation of the slots', () => {
  const random = seededRandom(3752);
  for (let rig = 0; rig < 200; rig++) {
    const influenceCount = rig % 2 === 0 ? 3 : 4;
    const matrices = [];
    for (let joint = 0; joint < 4; joint++) {
      const axis = [random() - 0.5, random() - 0.5, random() - 0.5];
      matrices.push(axisAngleMatrix(axis, random() * 2 * Math.PI, [random(), random(), random()]));
    }
    const pairs = [];
    for (let index = 0; index < 4; index++) pairs.push([index, index < influenceCount ? 0.1 + random() : 0]);
    const position = [random() - 0.5, random() - 0.5, random() - 0.5];
    const digests = new Set();
    for (const order of permutations(pairs)) {
      digests.add(bytesOf(skinPositionsDualQuaternion(single(position, order.map(pair => pair[1]), order.map(pair => pair[0])), palette(...matrices))));
    }
    assert.equal(digests.size, 1, `rig ${rig} depends on slot order`);
  }
});

test('a NaN or Infinity in a joint matrix or a position names the joint or vertex', () => {
  const clean = matrixAbout('z', 0);
  for (const index of [0, 5, 12, 14]) {
    for (const value of [NaN, Infinity]) {
      const bad = [...clean];
      bad[index] = value;
      assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [0, 1, 0, 0]), palette(clean, bad)), /joint 1 has a matrix entry that is not a finite number/);
    }
  }
  assert.throws(() => skinPositionsDualQuaternion({ positions: [0, 0, 0, 1, NaN, 0], skinIndices: [0, 0, 0, 0, 0, 0, 0, 0], skinWeights: [1, 0, 0, 0, 1, 0, 0, 0] }, palette(clean)), /vertex 1 has a position that is not a finite number/);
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
    assert.throws(() => skinPositionsDualQuaternion(single([1, 0, 0], [0, 1, 0, 0]), palette(matrixAbout('z', 0), bad)), /joint 1 is not a rigid transform: it has a scale other than 1.*bake the scale into the mesh first/i);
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
  // Measured 29 to 73 ms locally; CI with coverage is far slower, so the bound is over 40 times that.
  assert.ok(performance.now() - start < 6000, `took ${performance.now() - start} ms`);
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
  assert.throws(() => applyPoseAsRest(ARMATURE, { b: { scale: [2, 1, 1] } }, { meshes: [mid], preserveVolume: true }), /joint 1 is not a rigid transform/);
});

test('addDualQuaternionSkinning splices GPU dual quaternion blending into skinned vertex shaders only (#4159)', () => {
  const skinnedColor = addDualQuaternionSkinning(createVertexShader(['skin']));
  assert.ok(skinnedColor.includes('dualQuaternionSkinTransform(joints, weights)'));
  assert.ok(skinnedColor.includes('if (skinEnabled > 1.5) return dualQuaternionSkinTransform(joints, weights);'));
  assert.equal(addDualQuaternionSkinning(skinnedColor), skinnedColor, 'transform is idempotent');

  const skinnedDepth = addDualQuaternionSkinning(createDepthVertexShader(['skin']));
  assert.ok(skinnedDepth.includes('dualQuaternionSkinTransform(joints, weights)'));

  const rigid = createVertexShader([]);
  assert.equal(addDualQuaternionSkinning(rigid), rigid, 'non-skinned vertex shader stays untouched');

  assert.ok(WEBGPU_DEFORM_WGSL.includes('fn dualQuaternionSkinTransform('));
  assert.ok(WEBGPU_DEFORM_WGSL.includes('if (deform.flags.x == 2u)'));
});

test('createDualQuaternionSkinPose marks mode 2 and allows 180-degree twists through validateSkinPose (#4159)', () => {
  const pose = createDualQuaternionSkinPose(2);
  assert.equal(pose.preserveVolume, true);
  assert.equal(pose.mode, DUAL_QUATERNION_SKIN_MODE);
  assert.throws(() => enableDualQuaternionSkinning(null), /createSkinPose/);

  // 180-degree opposite twist makes LBS singular (det = 0), while dual quaternion skinning stays valid.
  pose.jointMatrices.set(matrixAbout('y', 0), 0);
  pose.jointMatrices.set(matrixAbout('y', 180), 16);
  const geometry = single([1, 0, 0], [0.5, 0.5, 0, 0]);
  assert.doesNotThrow(() => deformationSupport.validateSkinPose(pose, geometry, IDENTITY_MESH));
  assert.doesNotThrow(() => deformationSupport.validateSkinGeometry(geometry, pose));

  const linearPose = createSkinPose(2);
  linearPose.jointMatrices.set(pose.jointMatrices);
  assert.throws(() => deformationSupport.validateSkinPose(linearPose, geometry, IDENTITY_MESH), /singular/);
});

test('recipe node.skin.preserveVolume validates and enables GPU dual quaternion mode (#4159)', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'limb', type: 'cylinder', segments: 16 }],
    materials: [{ id: 'mat', color: [0.6, 0.6, 0.6], roughness: 0.6 }],
    armatures: [{
      id: 'arm',
      bones: [
        { name: 'base', head: [0, 0, 0], tail: [0, 1, 0] },
        { name: 'tip', parent: 'base', head: [0, 1, 0], tail: [0, 2, 0] },
      ],
    }],
    nodes: [{ id: 'mesh', geometry: 'limb', material: 'mat', scale: [0.4, 2, 0.4], translation: [0, 1, 0], skin: { armature: 'arm', preserveVolume: true } }],
    camera: { eye: [0, 1, 4], target: [0, 1, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 50 },
  };
  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  const part = scene.parts.find(candidate => candidate.name === 'mesh');
  assert.equal(part.skin.preserveVolume, true);
  assert.equal(part.skin.mode, DUAL_QUATERNION_SKIN_MODE);

  const badRecipe = structuredClone(recipe);
  badRecipe.nodes[0].skin.preserveVolume = 'yes';
  assert.throws(() => createAgentScene(badRecipe), /preserveVolume/);
});
