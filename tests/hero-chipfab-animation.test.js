import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import { loopedClipTime } from '../src/file-scene-clip.js';
import { loopHeroClip, patrolLegTime, patrolTurnAmount, readClipChannels, readGlb, sampleChannel, writeGlb } from '../scripts/hero-clip-loop.mjs';

const LEG_SECONDS = 12;
const CORNER_SECONDS = 0.5;
const CYCLE_SECONDS = 4 / 3;
const FRAME_SECONDS = 1 / 30;
const ENGINEER_COUNT = 2;
const LIMITS = { maxBytes: 16 * 1024 * 1024, maxVertices: 100_000, maxParts: 1000, maxTexturePixels: 16 * 1024 * 1024, maxTextureImagePixels: 16 * 1024 * 1024 };

/** Builds a minimal skinned patrol GLB (one-way 12 s leg + cyclic limb gait) and loops it through loopHeroClip. */
function buildLoopedPatrolGlb() {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let byteLength = 0;

  const pushView = (typedArray) => {
    const bytes = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) chunks.push(Buffer.alloc(pad));
    byteLength += pad;
    const index = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    chunks.push(bytes);
    byteLength += bytes.length;
    return index;
  };
  const pushAccessor = (typedArray, componentType, type, extra = {}) => {
    const bufferView = pushView(typedArray);
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const index = accessors.length;
    accessors.push({ bufferView, componentType, count: typedArray.length / width, type, ...extra });
    return index;
  };

  const positions = new Float32Array([0, 0, 0, 0.2, 0, 0, 0, 0.5, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const joints = new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]);
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const inverseBindMatrices = new Float32Array([...identity, ...identity, ...identity, ...identity]);

  const posAccessor = pushAccessor(positions, 5126, 'VEC3', { min: [0, 0, 0], max: [0.2, 0.5, 0] });
  const normAccessor = pushAccessor(normals, 5126, 'VEC3');
  const jointsAccessor = pushAccessor(joints, 5123, 'VEC4');
  const weightsAccessor = pushAccessor(weights, 5126, 'VEC4');
  const idxAccessor = pushAccessor(indices, 5123, 'SCALAR');
  const ibmAccessor = pushAccessor(inverseBindMatrices, 5126, 'MAT4');

  const nodes = [];
  const skins = [];
  const sceneNodes = [];
  const samplers = [];
  const channels = [];
  const legTimes = new Float32Array([0, LEG_SECONDS]);
  const gaitSamples = 17;
  const gaitTimes = Float32Array.from({ length: gaitSamples }, (_, step) => (step / (gaitSamples - 1)) * CYCLE_SECONDS);

  const legTimeAccessor = pushAccessor(legTimes, 5126, 'SCALAR', { min: [0], max: [LEG_SECONDS] });
  const gaitTimeAccessor = pushAccessor(gaitTimes, 5126, 'SCALAR', { min: [0], max: [CYCLE_SECONDS] });

  const addSamplerChannel = (node, path, input, values, type) => {
    const output = pushAccessor(values, 5126, type);
    const sampler = samplers.length;
    samplers.push({ input, interpolation: 'LINEAR', output });
    channels.push({ sampler, target: { node, path } });
  };

  for (let engineer = 0; engineer < ENGINEER_COUNT; engineer++) {
    const suffix = engineer === 0 ? '' : `_${engineer}`;
    const rootIndex = nodes.length;
    const pelvisIndex = rootIndex + 1;
    const footLeftIndex = rootIndex + 2;
    const footRightIndex = rootIndex + 3;
    const handLeftIndex = rootIndex + 4;
    const meshNodeIndex = rootIndex + 5;
    const laneX = engineer * 3;
    const startZ = engineer === 0 ? 0 : 10;
    const endZ = engineer === 0 ? 10.8 : -0.8;

    nodes.push(
      { name: `engineer_${engineer}`, translation: [laneX, 0, startZ], children: [pelvisIndex, meshNodeIndex] },
      { name: `pelvis${suffix}`, translation: [0, 0.9, 0], children: [footLeftIndex, footRightIndex, handLeftIndex] },
      { name: `foot_l${suffix}`, translation: [-0.15, -0.9, 0] },
      { name: `foot_r${suffix}`, translation: [0.15, -0.9, 0] },
      { name: `hand_l${suffix}`, translation: [-0.3, 0.1, 0] },
      { name: `body_${engineer}`, mesh: 0, skin: engineer },
    );
    skins.push({ joints: [pelvisIndex, footLeftIndex, footRightIndex, handLeftIndex], inverseBindMatrices: ibmAccessor });
    sceneNodes.push(rootIndex);

    addSamplerChannel(rootIndex, 'translation', legTimeAccessor, new Float32Array([laneX, 0, startZ, laneX, 0, endZ]), 'VEC3');

    const handValues = new Float32Array(gaitSamples * 3);
    const footLeftValues = new Float32Array(gaitSamples * 3);
    const footRightValues = new Float32Array(gaitSamples * 3);
    for (let step = 0; step < gaitSamples; step++) {
      const phase = (step / (gaitSamples - 1)) * Math.PI * 2;
      handValues.set([-0.3, 0.1 + Math.cos(phase) * 0.08, Math.sin(phase) * 0.25], step * 3);
      footLeftValues.set([-0.15, -0.9 + Math.max(0, Math.sin(phase)) * 0.14, Math.cos(phase) * 0.2], step * 3);
      footRightValues.set([0.15, -0.9 + Math.max(0, -Math.sin(phase)) * 0.14, -Math.cos(phase) * 0.2], step * 3);
    }
    addSamplerChannel(handLeftIndex, 'translation', gaitTimeAccessor, handValues, 'VEC3');
    addSamplerChannel(footLeftIndex, 'translation', gaitTimeAccessor, footLeftValues, 'VEC3');
    addSamplerChannel(footRightIndex, 'translation', gaitTimeAccessor, footRightValues, 'VEC3');
  }

  const binary = Buffer.concat(chunks);
  const document = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes,
    meshes: [{ primitives: [{ attributes: { POSITION: posAccessor, NORMAL: normAccessor, JOINTS_0: jointsAccessor, WEIGHTS_0: weightsAccessor }, indices: idxAccessor }] }],
    skins,
    animations: [{ name: 'patrol', channels, samplers }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };
  return loopHeroClip(writeGlb(document, binary), { legSeconds: LEG_SECONDS, cornerSeconds: CORNER_SECONDS, cycleSeconds: CYCLE_SECONDS });
}

const LOOPED_PATROL_GLB = buildLoopedPatrolGlb();

async function loadLoopedPatrol() {
  globalThis.createImageBitmap ??= async () => ({ width: 4, height: 4, close() {} });
  return parseGltf(LOOPED_PATROL_GLB.buffer.slice(LOOPED_PATROL_GLB.byteOffset, LOOPED_PATROL_GLB.byteOffset + LOOPED_PATROL_GLB.byteLength), LIMITS);
}

function maximumDifference(first, second) {
  let largest = 0;
  for (let index = 0; index < first.length; index++) largest = Math.max(largest, Math.abs(first[index] - second[index]));
  return largest;
}

function jointPosition(skin, jointName) {
  const index = skin.joints.findIndex(joint => joint.name.replace(/_\d+$/, '') === jointName);
  assert.ok(index >= 0, `the skin has a ${jointName} joint`);
  return Array.from(skin.jointWorldMatrices.slice(index * 16 + 12, index * 16 + 15));
}

test('loopedClipTime plays a clip again from its start instead of stopping on its last pose', () => {
  assert.equal(loopedClipTime(0, 24), 0);
  assert.equal(loopedClipTime(5.5, 24), 5.5);
  assert.ok(Math.abs(loopedClipTime(24 + 3, 24) - 3) < 1e-9);
  assert.ok(Math.abs(loopedClipTime(24 * 7 + 11, 24) - 11) < 1e-9);
  assert.ok(loopedClipTime(1e6, 24) < 24);
  assert.equal(loopedClipTime(10, 0), 0);
  assert.equal(loopedClipTime(Number.NaN, 24), 0);
});

test('a patrol goes out and back at walking pace, slows to a stop at each end and repeats without a jump', () => {
  const period = 2 * LEG_SECONDS;
  let previous = patrolLegTime(0, LEG_SECONDS, CORNER_SECONDS);
  for (let step = 1; step <= period * 60 * 3; step++) {
    const phase = step / 60;
    const position = patrolLegTime(phase, LEG_SECONDS, CORNER_SECONDS);
    assert.ok(position >= 0 && position <= LEG_SECONDS, `position ${position} stays on the leg`);
    assert.ok(Math.abs(position - previous) <= 1 / 60 + 1e-9, `position never moves faster than the one-way clip at ${phase}`);
    previous = position;
  }
  assert.ok(Math.abs(patrolLegTime(3.3, LEG_SECONDS, CORNER_SECONDS) - patrolLegTime(3.3 + period, LEG_SECONDS, CORNER_SECONDS)) < 1e-9);
  assert.ok(Math.abs(patrolLegTime(LEG_SECONDS + 0.0001, LEG_SECONDS, CORNER_SECONDS) - patrolLegTime(LEG_SECONDS - 0.0001, LEG_SECONDS, CORNER_SECONDS)) < 1e-6, 'it stops at the far end');
  assert.ok(patrolLegTime(LEG_SECONDS / 2, LEG_SECONDS, CORNER_SECONDS) < patrolLegTime(LEG_SECONDS / 2 + 1, LEG_SECONDS, CORNER_SECONDS), 'outbound goes forward');
  assert.ok(patrolLegTime(LEG_SECONDS + 3, LEG_SECONDS, CORNER_SECONDS) > patrolLegTime(LEG_SECONDS + 4, LEG_SECONDS, CORNER_SECONDS), 'the way back goes backward');
});

test('a patrol turns an engineer around while it is slow, and not on the legs', () => {
  assert.equal(patrolTurnAmount(5, LEG_SECONDS, CORNER_SECONDS), 0);
  assert.equal(patrolTurnAmount(LEG_SECONDS + 5, LEG_SECONDS, CORNER_SECONDS), 1);
  assert.ok(Math.abs(patrolTurnAmount(LEG_SECONDS, LEG_SECONDS, CORNER_SECONDS) - 0.5) < 1e-9);
  assert.ok(Math.abs(patrolTurnAmount(0, LEG_SECONDS, CORNER_SECONDS) - 0.5) < 1e-9);
  let previous = patrolTurnAmount(0, LEG_SECONDS, CORNER_SECONDS);
  for (let step = 1; step <= 2 * LEG_SECONDS * 60 * 2; step++) {
    const amount = patrolTurnAmount(step / 60, LEG_SECONDS, CORNER_SECONDS);
    assert.ok(Math.abs(amount - previous) < 0.05, `the turn is smooth at ${step / 60}`);
    previous = amount;
  }
});

test('the looped patrol clip lasts two legs and its last pose matches its first', async () => {
  const asset = await loadLoopedPatrol();
  assert.equal(asset.animations.length, 1, 'one merged clip moves the whole scene');
  const duration = asset.animations[0].duration;
  assert.ok(duration >= 2 * LEG_SECONDS - 1e-6, `the clip lasts ${duration} s, two legs of ${LEG_SECONDS} s`);
  asset.applyAnimation(0, 0);
  const firstPose = asset.parts.map(part => Float32Array.from(part.matrix));
  const firstPalettes = asset.skins.map(skin => Float32Array.from(skin.jointMatrices));
  asset.applyAnimation(duration, 0);
  asset.parts.forEach((part, index) => assert.ok(maximumDifference(part.matrix, firstPose[index]) < 1e-3, `${part.name} is back where it started`));
  asset.skins.forEach((skin, index) => assert.ok(maximumDifference(skin.jointMatrices, firstPalettes[index]) < 1e-3, 'every skeleton is back in its first pose'));
});

test('nothing in the looped patrol jumps from one frame to the next, including across the loop seam', async () => {
  const asset = await loadLoopedPatrol();
  const duration = asset.animations[0].duration;
  const framesPerSecond = 30;
  let previous = null;
  let largestStep = 0;
  for (let frame = 0; frame <= duration * framesPerSecond * 2; frame++) {
    asset.applyAnimation(loopedClipTime(frame / framesPerSecond, duration), 0);
    const positions = asset.parts.map(part => [part.matrix[12], part.matrix[13], part.matrix[14]]);
    if (previous) positions.forEach((position, index) => { largestStep = Math.max(largestStep, Math.hypot(position[0] - previous[index][0], position[1] - previous[index][1], position[2] - previous[index][2])); });
    previous = positions;
  }
  assert.ok(largestStep < 0.25, `the fastest part moves ${largestStep.toFixed(3)} m in one frame`);
});

test('every engineer keeps walking through the first, second and third pass of the clip', async () => {
  const asset = await loadLoopedPatrol();
  const duration = asset.animations[0].duration;
  let slowestChange = Infinity;
  for (let time = 0; time < duration * 3; time += 0.37) {
    asset.applyAnimation(loopedClipTime(time, duration), 0);
    const before = asset.skins.map(skin => Float32Array.from(skin.jointMatrices));
    asset.applyAnimation(loopedClipTime(time + 0.1, duration), 0);
    asset.skins.forEach((skin, index) => { slowestChange = Math.min(slowestChange, maximumDifference(skin.jointMatrices, before[index])); });
  }
  assert.ok(slowestChange > 0.005, `an engineer's joints moved only ${slowestChange} in 0.1 s at some time`);
});

test('an engineer faces the way it walks, on the way out and on the way back', async () => {
  const { json, binary } = readGlb(LOOPED_PATROL_GLB);
  const channels = readClipChannels(json, binary, json.animations[0]);
  const duration = Math.max(...channels.map(channel => channel.times.at(-1)));
  for (let engineer = 0; engineer < ENGINEER_COUNT; engineer++) {
    const name = `engineer_${engineer}`;
    const translation = channels.find(channel => channel.nodeName === name && channel.path === 'translation');
    const rotation = channels.find(channel => channel.nodeName === name && channel.path === 'rotation');
    assert.ok(rotation, `${name} has a rotation, so it does not walk sideways`);
    let checked = 0;
    for (let time = 0; time < duration; time += 0.25) {
      const from = sampleChannel(translation, time);
      const to = sampleChannel(translation, time + 0.1);
      const speed = Math.hypot(to[0] - from[0], to[2] - from[2]) / 0.1;
      if (speed < 0.5) continue;
      const [x, y, z, w] = sampleChannel(rotation, time);
      // The model faces +Z; this is +Z turned by the rotation.
      const forward = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
      const alignment = (forward[0] * (to[0] - from[0]) + forward[2] * (to[2] - from[2])) / (speed * 0.1);
      assert.ok(alignment > 0.98, `${name} faces away from its path at ${time} s (alignment ${alignment.toFixed(2)})`);
      checked++;
    }
    assert.ok(checked > 40, `${name} was checked on both legs`);
  }
});

test('an engineer swings its arms while it walks', async () => {
  const asset = await loadLoopedPatrol();
  const skin = asset.skins[0];
  const wristDistances = [];
  for (let time = 1; time <= 2.4; time += FRAME_SECONDS) {
    asset.applyAnimation(time, 0);
    const wrist = jointPosition(skin, 'hand_l');
    const pelvis = jointPosition(skin, 'pelvis');
    wristDistances.push(Math.hypot(wrist[0] - pelvis[0], wrist[2] - pelvis[2]));
  }
  assert.ok(Math.max(...wristDistances) - Math.min(...wristDistances) > 0.05, 'the hand moves back and forth beside the body');
});
