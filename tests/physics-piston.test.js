import './support/load-agent-scene-modules.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsScene } from '../src/physics.js';
import { loadPhysicsEngine } from '../src/agent-scene.js';

await loadPhysicsEngine();

const STEP = 1 / 60;
const FRAMES = 181;
const DOWN = [0, -9.81, 0];
// A piston is Y-axis here: the body starts at the anchor and the joint axis is body-local and world Y.
const LATERAL_BOUND = 1e-3;
const TILT_BOUND = 1e-3;

function pistonScene({ type = 'piston', gravity = [0, 0, 0], angularVelocity, events, joint = {} } = {}) {
  return {
    gravity,
    events,
    bodies: [{ name: 'post', type: 'fixed' }, { name: 'slug', angularVelocity }],
    colliders: [
      { name: 'post', body: 'post', shape: 'ball', radius: 0.1 },
      { name: 'slug', body: 'slug', shape: 'ball', radius: 0.25, mass: 1 },
    ],
    joints: [{ name: 'joint', type, bodyA: 'post', bodyB: 'slug', axis: [0, 1, 0], ...joint }],
  };
}

function bake(definition) {
  return createPhysicsScene(definition, { frameCount: FRAMES });
}

function poseAt(scene, frame) {
  const offset = scene.bodyIndex('slug') * 7;
  return scene.sample(frame * STEP).slice(offset, offset + 7);
}

// [x, y, z, qx, qy, qz, qw]: the turn about Y is 2 * atan2(qy, qw), the other two components are qx and qz.
function turnAboutAxis(scene, frame) {
  const pose = poseAt(scene, frame);
  return 2 * Math.atan2(pose[4], pose[6]);
}

function digest(scene) {
  const hash = createHash('sha256');
  for (let frame = 0; frame < scene.frameCount; frame++) hash.update(Buffer.from(new Float32Array(scene.sample(frame * scene.timestep)).buffer));
  return hash.digest('hex');
}

function worstOffAxis(scene) {
  let lateral = 0;
  let tilt = 0;
  for (let frame = 0; frame < FRAMES; frame++) {
    const pose = poseAt(scene, frame);
    lateral = Math.max(lateral, Math.abs(pose[0]), Math.abs(pose[2]));
    tilt = Math.max(tilt, Math.abs(pose[3]), Math.abs(pose[5]));
  }
  return { lateral, tilt };
}

test('a piston under gravity falls along its axis only and stops at the lower limit', async () => {
  const scene = await bake(pistonScene({ gravity: DOWN, joint: { linearLimits: [-1, 0.5] } }));
  assert.ok(Math.abs(poseAt(scene, 15)[1] + 0.5 * 9.81 * (15 * STEP) ** 2) < 0.01, 'frame 15 (0.25 s) matches free fall 0.5 g t squared = 0.31 m');
  assert.ok(Math.abs(poseAt(scene, FRAMES - 1)[1] + 1) < 0.02, `rests on the -1 stop, got ${poseAt(scene, FRAMES - 1)[1]}`);
  const { lateral, tilt } = worstOffAxis(scene);
  assert.ok(lateral < LATERAL_BOUND, `lateral drift ${lateral} stays under ${LATERAL_BOUND} m`);
  assert.ok(tilt < TILT_BOUND, `tilt ${tilt} stays under ${TILT_BOUND}`);
  const unlimited = await bake(pistonScene({ gravity: DOWN }));
  assert.ok(poseAt(unlimited, FRAMES - 1)[1] < -10, 'without linearLimits the same piston keeps falling');
});

test('an initial spin about the axis is kept while the other two rotations stay at zero', async () => {
  const scene = await bake(pistonScene({ angularVelocity: [0, 2, 0] }));
  const turned = turnAboutAxis(scene, 60) - turnAboutAxis(scene, 0);
  assert.ok(Math.abs(turned - 2) < 0.1, `one second at 2 rad/s turns 2 rad, got ${turned}`);
  assert.ok(worstOffAxis(scene).tilt < TILT_BOUND);
  const sideSpin = await bake(pistonScene({ angularVelocity: [3, 2, 0] }));
  assert.ok(worstOffAxis(sideSpin).tilt < 0.01, 'a spin about a locked axis is removed instead of tipping the body');
});

test('a sideways impulse does not move the piston off its axis', async () => {
  const scene = await bake(pistonScene({ events: [{ tick: 10, body: 'slug', impulse: [5, 0, 3] }] }));
  const { lateral } = worstOffAxis(scene);
  assert.ok(lateral < LATERAL_BOUND, `a 5 N s push sideways moved it ${lateral} m, bound ${LATERAL_BOUND}`);
  const axial = await bake(pistonScene({ events: [{ tick: 10, body: 'slug', impulse: [0, 2, 0] }] }));
  const travelled = poseAt(axial, 70)[1];
  assert.ok(Math.abs(travelled - 2 * 1) < 0.1, `a 2 N s push along the axis on a 1 kg body moves 2 m/s for 1 s, got ${travelled}`);
});

test('angular limits stop the spin at the limit angle', async () => {
  const scene = await bake(pistonScene({ angularVelocity: [0, 3, 0], joint: { angularLimits: [-0.5, 1] } }));
  const settled = turnAboutAxis(scene, FRAMES - 1);
  assert.ok(Math.abs(settled - 1) < 0.03, `stops at 1 rad, got ${settled}`);
  const reverse = await bake(pistonScene({ angularVelocity: [0, -3, 0], joint: { angularLimits: [-0.5, 1] } }));
  assert.ok(Math.abs(turnAboutAxis(reverse, FRAMES - 1) + 0.5) < 0.03, 'and stops at -0.5 rad the other way');
  const free = await bake(pistonScene({ angularVelocity: [0, 3, 0] }));
  assert.ok(Math.abs(turnAboutAxis(free, 30) - 1.5) < 0.1, 'without angularLimits it is still turning at 1.5 rad');
});

test('a slider does not spin and a hinge does not slide, so the piston is neither', async () => {
  const options = { gravity: DOWN, angularVelocity: [0, 2, 0] };
  const piston = await bake(pistonScene(options));
  const slider = await bake(pistonScene({ ...options, type: 'prismatic' }));
  const hinge = await bake(pistonScene({ ...options, type: 'revolute' }));
  const fallen = frame => poseAt(piston, frame)[1];
  assert.ok(fallen(60) < -4 && Math.abs(turnAboutAxis(piston, 60) - 2) < 0.1, 'the piston falls and spins');
  assert.ok(poseAt(slider, 60)[1] < -4 && Math.abs(turnAboutAxis(slider, 60)) < 0.01, 'the slider falls but does not spin');
  assert.ok(Math.abs(poseAt(hinge, 60)[1]) < 0.01 && Math.abs(turnAboutAxis(hinge, 60) - 2) < 0.1, 'the hinge spins but does not fall');
});

test('a linear motor reaches its target velocity and an angular motor its target spin', async () => {
  const scene = await bake(pistonScene({ joint: {
    linearMotor: { mode: 'velocity', target: 0.5, damping: 50, maxForce: 100 },
    angularMotor: { mode: 'velocity', target: 2, damping: 50, maxForce: 100 },
  } }));
  const speed = (poseAt(scene, 150)[1] - poseAt(scene, 90)[1]) / (60 * STEP);
  assert.ok(Math.abs(speed - 0.5) < 0.02, `slides at 0.5 m/s, got ${speed}`);
  const spin = (turnAboutAxis(scene, 150) - turnAboutAxis(scene, 90)) / (60 * STEP);
  assert.ok(Math.abs(spin - 2) < 0.1, `turns at 2 rad/s, got ${spin}`);
  const reversed = await bake(pistonScene({ joint: { linearMotor: { mode: 'velocity', target: -0.5, damping: 50, maxForce: 100 } } }));
  assert.ok(poseAt(reversed, 150)[1] < -0.3, 'a negative target slides the other way');
});

test('a piston bakes the same bytes as the generic joint it stands for, every run', async () => {
  const piston = pistonScene({ gravity: DOWN, angularVelocity: [0, 2, 0], joint: { linearLimits: [-1, 0.5], angularLimits: [-0.5, 1] } });
  const generic = pistonScene({ gravity: DOWN, angularVelocity: [0, 2, 0], type: 'generic', joint: {
    free: ['linX', 'angX'],
    axisControls: { linX: { limits: [-1, 0.5] }, angX: { limits: [-0.5, 1] } },
  } });
  const first = digest(await bake(piston));
  assert.equal(digest(await bake(piston)), first);
  assert.equal(digest(await bake(generic)), first);
});

test('scenes without a piston keep the bytes they had before the piston existed', async () => {
  const hinge = digest(await bake(pistonScene({ gravity: [0, 0, 9.81], angularVelocity: [0, 1, 0], type: 'revolute' })));
  const slider = digest(await bake(pistonScene({ gravity: DOWN, type: 'prismatic', joint: { limits: [-0.5, 0.5] } })));
  assert.equal(hinge, RECORDED_HINGE_DIGEST);
  assert.equal(slider, RECORDED_SLIDER_DIGEST);
});

test('bad piston input names the value and what to pass', async () => {
  const refuse = (joint, pattern) => assert.rejects(bake(pistonScene({ joint })), pattern);
  await refuse({ axis: [0, 0, 0] }, /piston axis must be a unit vector, got \[0,0,0\]; pass axis: \[0, 1, 0\]/);
  await refuse({ linearLimits: [1, -1] }, /linearLimits lower must be below upper, got \[1,-1\]; pass linearLimits: \[-0.5, 0.5\]/);
  await refuse({ angularLimits: [0.5, 0.5] }, /angularLimits lower must be below upper/);
  await refuse({ linearLimits: 1 }, /linearLimits must be \[lower, upper\], got 1/);
  await refuse({ stroke: 1 }, /joint\.stroke is unsupported on a piston; use bodyA, bodyB/);
  await refuse({ linearLimits: new Array(2) }, /linearLimits must be \[lower, upper\]/);
  await refuse({ angularLimits: [0, undefined] }, /angularLimits must be \[lower, upper\]/);
  await refuse({ breakForce: 5 }, /joint\.breakForce is unsupported on a piston: only fixed joints can break/);
  await refuse({ breakImpulse: 5 }, /joint\.breakImpulse is unsupported on a piston: only fixed joints can break/);
  await refuse({ linearMotor: { mode: 'velocity', target: 1, damping: 5 } }, /maxForce must be a number/);
  await refuse({ linearMotor: { mode: 'velocity', target: 1, damping: 5, maxForce: 5, gain: 2 } }, /gain is unsupported/);
});

test('a piston motor between two fixed bodies is refused like any other motor', async () => {
  const scene = pistonScene({ joint: { linearMotor: { mode: 'velocity', target: 1, damping: 5, maxForce: 10 } } });
  scene.bodies[1] = { name: 'slug', type: 'fixed' };
  await assert.rejects(bake(scene), /active motors need at least one directly attached dynamic body/);
  const generic = pistonScene({ type: 'generic', joint: { free: ['linX'], axisControls: { linX: { motor: { mode: 'velocity', target: 1, damping: 5, maxForce: 10 } } } } });
  generic.bodies[1] = { name: 'slug', type: 'fixed' };
  await assert.rejects(bake(generic), /active motors need at least one directly attached dynamic body/);
});

const RECORDED_HINGE_DIGEST = '8ff30c6f1462fe28403ca7bb5855ffc1611a3a989c19cce03e63a8530b725f03';
const RECORDED_SLIDER_DIGEST = '29db85ad6e9af551a95a182e24fe3cf32f1f869231ea58b044c8c56d3df4b3b2';
