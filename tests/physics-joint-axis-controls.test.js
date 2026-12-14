import './support/load-agent-scene-modules.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsScene } from '../src/physics.js';
import { loadPhysicsEngine } from '../src/agent-scene.js';
import { createPhysicsSystem } from '../src/physics-runtime.js';
import { joltAdapter } from '../src/physics-jolt.js';

await loadPhysicsEngine();

const STEP = 1 / 60;
const FRAMES = 241;
const SWING_GRAVITY = [0, 0, 9.81];

function poseOf(scene, time) {
  const offset = scene.bodyIndex('arm') * 7;
  return scene.sample(time).slice(offset, offset + 7);
}

function angleAboutX(scene, time) {
  const pose = poseOf(scene, time);
  return 2 * Math.atan2(pose[3], pose[6]);
}

function genericScene(axisControls, { gravity = [0, 0, 0], free = ['angX'], hang = true } = {}) {
  return {
    gravity,
    bodies: [{ name: 'post', type: 'fixed' }, { name: 'arm', translation: hang ? [0, -1, 0] : [0, 0, 0] }],
    colliders: [
      { name: 'post', body: 'post', shape: 'ball', radius: 0.1 },
      { name: 'arm', body: 'arm', shape: 'ball', radius: 0.25, mass: 1 },
    ],
    joints: [{ name: 'hinge', type: 'generic', bodyA: 'post', bodyB: 'arm', anchorB: hang ? [0, 1, 0] : [0, 0, 0], axis: [1, 0, 0], free, axisControls }],
  };
}

async function bake(definition) {
  return createPhysicsScene(definition, { frameCount: FRAMES });
}

function angles(scene) {
  return Array.from({ length: FRAMES }, (_, frame) => angleAboutX(scene, frame * STEP));
}

// The angle wraps while a motor spins the arm, so add up the wrapped frame to frame turns.
function spinRate(scene, fromFrame, toFrame) {
  const turned = angles(scene);
  let total = 0;
  for (let frame = fromFrame + 1; frame <= toFrame; frame++) {
    const delta = turned[frame] - turned[frame - 1];
    total += Math.atan2(Math.sin(delta), Math.cos(delta));
  }
  return total / ((toFrame - fromFrame) * STEP);
}

function digest(scene) {
  const hash = createHash('sha256');
  for (let frame = 0; frame < scene.frameCount; frame++) hash.update(Buffer.from(new Float32Array(scene.sample(frame * scene.timestep)).buffer));
  return hash.digest('hex');
}

test('an angular limit stops a swinging hinge at the limit while the same hinge swings past it', async () => {
  const free = angles(await bake(genericScene(undefined, { gravity: SWING_GRAVITY })));
  const swungTo = Math.min(...free);
  assert.ok(swungTo < -1, `without limits the arm swings past -1 rad, got ${swungTo}`);
  const lowerStop = angles(await bake(genericScene({ angX: { limits: [-0.3, 1] } }, { gravity: SWING_GRAVITY })));
  assert.ok(Math.abs(Math.min(...lowerStop) + 0.3) < 0.03, `stops at -0.3 rad, got ${Math.min(...lowerStop)}`);
  assert.ok(Math.abs(lowerStop[FRAMES - 1] + 0.3) < 0.03, `rests on the stop, got ${lowerStop[FRAMES - 1]}`);
  const wideStop = angles(await bake(genericScene({ angX: { limits: [-1, 0.3] } }, { gravity: SWING_GRAVITY })));
  assert.ok(Math.abs(Math.min(...wideStop) + 1) < 0.03, `the limit order is [min, max]: stops at -1 rad, got ${Math.min(...wideStop)}`);
});

test('a velocity motor on an angular axis reaches its target angular velocity', async () => {
  const scene = await bake(genericScene({ angX: { motor: { mode: 'velocity', target: 2, damping: 50, maxForce: 100 } } }));
  const velocity = spinRate(scene, 180, 200);
  assert.ok(Math.abs(velocity - 2) < 0.05, `turns at 2 rad/s, got ${velocity}`);
  const reverse = await bake(genericScene({ angX: { motor: { mode: 'velocity', target: -2, damping: 50, maxForce: 100 } } }));
  assert.ok(spinRate(reverse, 180, 200) < -1.9, 'a negative target turns the other way');
});

test('a spring on an axis settles at its rest value and follows a changed rest value', async () => {
  const settled = angles(await bake(genericScene({ angX: { spring: { rest: 0.3, stiffness: 50, damping: 5 } } })));
  assert.ok(Math.abs(settled[FRAMES - 1] - 0.3) < 0.01, `settles at 0.3 rad, got ${settled[FRAMES - 1]}`);
  const other = angles(await bake(genericScene({ angX: { spring: { rest: -0.2, stiffness: 50, damping: 5 } } })));
  assert.ok(Math.abs(other[FRAMES - 1] + 0.2) < 0.01, `settles at -0.2 rad, got ${other[FRAMES - 1]}`);
});

test('a piston slides along its axis to a linear limit while a motor turns it about the same axis', async () => {
  const definition = genericScene({
    linX: { limits: [-0.2, 0.4] },
    angX: { motor: { mode: 'velocity', target: 2, damping: 50, maxForce: 100 } },
  }, { gravity: [9.81, 0, 0], free: ['linX', 'angX'], hang: false });
  const scene = await bake(definition);
  const slid = poseOf(scene, (FRAMES - 1) * STEP)[0];
  assert.ok(Math.abs(slid - 0.4) < 0.02, `rests on the +0.4 stop, got ${slid}`);
  assert.ok(Math.abs(spinRate(scene, 180, 200) - 2) < 0.1, 'and spins at 2 rad/s');
  const unlimited = await bake(genericScene(undefined, { gravity: [9.81, 0, 0], free: ['linX'], hang: false }));
  assert.ok(poseOf(unlimited, (FRAMES - 1) * STEP)[0] > 5, 'the same slider without a limit runs far past the stop');
});

test('a generic joint without axisControls keeps the recorded digest and a repeat bake gives the same bytes', async () => {
  const definition = genericScene(undefined, { gravity: SWING_GRAVITY });
  const first = await bake(definition);
  const second = await bake(definition);
  assert.equal(digest(first), digest(second));
  assert.equal(digest(first), RECORDED_GENERIC_DIGEST);
  const withControls = genericScene({ angX: { limits: [-0.3, 1] } }, { gravity: SWING_GRAVITY });
  assert.equal(digest(await bake(withControls)), digest(await bake(withControls)));
});

test('bad axisControls name the value and what to pass', async () => {
  const refuse = (axisControls, options, pattern) => assert.rejects(bake(genericScene(axisControls, options)), pattern);
  await refuse({ angW: {} }, {}, /axisControls\.angW is unsupported/);
  await refuse({ angY: { limits: [-1, 1] } }, {}, /axisControls\.angY is locked; add "angY" to free/);
  await refuse({ angX: { limits: [1, -1] } }, {}, /limits must have min below max.*\[1,-1\].*pass limits/);
  await refuse({ angX: { limits: [-4, 1] } }, {}, /limits bound must be a number from -3\.14.*got -4/);
  await refuse({ angX: { limits: [0] } }, {}, /limits must be \[min, max\], got \[0\]/);
  await refuse({ angX: { motor: { mode: 'velocity', target: 1, damping: 1, maxForce: 1 }, spring: { stiffness: 1 } } }, {}, /motor or a spring, not both/);
  await refuse({ angX: { motor: { mode: 'speed', target: 1, damping: 1, maxForce: 1 } } }, {}, /mode must be "position" or "velocity", got "speed"/);
  await refuse({ angX: { motor: { mode: 'velocity', target: 1, stiffness: 2, damping: 1, maxForce: 1 } } }, {}, /velocity motor takes no stiffness/);
  await refuse({ angX: { motor: { mode: 'velocity', target: 1e9, damping: 1, maxForce: 1 } } }, {}, /target must be a number from -10000 to 10000, got 1000000000/);
  await refuse({ angX: { motor: { mode: 'velocity', target: 1, damping: 1 } } }, {}, /maxForce must be a number.*got undefined/);
  await refuse({ angX: { spring: { rest: 0, stiffness: 0 } } }, {}, /spring\.stiffness must be a number.*got 0; pass stiffness/);
  await refuse({ angX: { spring: { rest: 9, stiffness: 1 } } }, {}, /spring\.rest must be a number.*got 9/);
  const wrongType = genericScene(undefined);
  wrongType.joints[0] = { ...wrongType.joints[0], type: 'revolute', free: undefined, axisControls: { angX: { limits: [-1, 1] } } };
  await assert.rejects(bake(wrongType), /axisControls requires a generic joint/);
});

test('the Jolt adapter refuses axisControls with a message that says to use Rapier', async () => {
  await assert.rejects(
    createPhysicsSystem(genericScene({ angX: { limits: [-0.3, 1] } }), { adapter: joltAdapter }),
    /Jolt adapter does not build per-axis limits.*use the Rapier adapter/,
  );
});

const RECORDED_GENERIC_DIGEST = 'e9014b6902ee2c9ff447f8718a432a31e8eb0579ec636ade18fadf11a7306faf';
