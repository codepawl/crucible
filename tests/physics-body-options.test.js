import './support/load-agent-scene-modules.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsScene, createRapierWorld, prepareLivePhysics, requireRapier } from '../src/physics.js';
import { createAgentScene, loadPhysicsEngine } from '../src/agent-scene.js';
import { createPhysicsSystem } from '../src/physics-runtime.js';
import { joltAdapter } from '../src/physics-jolt.js';

await loadPhysicsEngine();

const STEP = 1 / 60;

function poseOf(scene, time, name) {
  const offset = scene.bodyIndex(name) * 7;
  return scene.sample(time).slice(offset, offset + 7);
}

function speedAlong(scene, name, axis, time) {
  const before = poseOf(scene, time - STEP, name)[axis];
  const after = poseOf(scene, time, name)[axis];
  return (after - before) / STEP;
}

function hingeAngle(scene, name, time) {
  const pose = poseOf(scene, time, name);
  return 2 * Math.atan2(pose[5], pose[6]);
}

function freeBody(extra = {}, collider = {}) {
  return {
    gravity: [0, 0, 0],
    bodies: [{ name: 'body', ...extra }],
    colliders: [{ name: 'ball', body: 'body', shape: 'ball', radius: 0.5, mass: 1, ...collider }],
  };
}

async function bake(definition, frameCount = 181) {
  return createPhysicsScene(definition, { frameCount });
}

function digest(scene) {
  const hash = createHash('sha256');
  for (let frame = 0; frame < scene.frameCount; frame++) hash.update(Buffer.from(new Float32Array(scene.sample(frame * scene.timestep)).buffer));
  return hash.digest('hex');
}

function fixedPlusBody(joint, bodyExtra = {}, gravity = [0, 0, 0], bodyTranslation = [1, 0, 0]) {
  return {
    gravity,
    bodies: [{ name: 'anchor', type: 'fixed' }, { name: 'bar', translation: bodyTranslation, ...bodyExtra }],
    colliders: [
      { name: 'anchor', body: 'anchor', shape: 'ball', radius: 0.1 },
      { name: 'bar', body: 'bar', shape: 'ball', radius: 0.25, mass: 1 },
    ],
    joints: [{ name: 'joint', bodyA: 'anchor', bodyB: 'bar', ...joint }],
  };
}

test('linear damping slows a body by 1 / (1 + damping * step) each step, about exp(-damping * t)', async () => {
  const scene = await bake(freeBody({ linearVelocity: [10, 0, 0], linearDamping: 2 }));
  const time = 1;
  const steps = Math.round(time / STEP); // the speed is measured between two samples, half a step early
  const expected = 10 / (1 + 2 * STEP) ** (steps - 0.5);
  const measured = speedAlong(scene, 'body', 0, time);
  assert.ok(Math.abs(measured - expected) < 0.02 * expected, `${measured} vs ${expected}`);
  assert.ok(Math.abs(measured - 10 * Math.exp(-2 * time)) < 0.1 * measured);
  scene.dispose();
});

test('angular damping slows a spin the same way', async () => {
  const scene = await bake(freeBody({ angularVelocity: [0, 0, 4], angularDamping: 1 }));
  const early = hingeAngle(scene, 'body', 0.3) - hingeAngle(scene, 'body', 0.3 - STEP);
  const late = hingeAngle(scene, 'body', 0.9) - hingeAngle(scene, 'body', 0.9 - STEP);
  const expectedRatio = (1 + 1 * STEP) ** -36;
  assert.ok(Math.abs(late / early - expectedRatio) < 0.02 * expectedRatio, `${late / early} vs ${expectedRatio}`);
  scene.dispose();
});

test('a body locked on y does not fall but a push still moves it on x', async () => {
  const definition = freeBody({ lockTranslation: [false, true, false] });
  definition.gravity = [0, -9.81, 0];
  definition.events = [{ tick: 10, body: 'body', impulse: [2, 0, 0] }];
  const scene = await bake(definition);
  assert.ok(Math.abs(poseOf(scene, 3, 'body')[1]) < 1e-6, 'y stays put');
  assert.ok(poseOf(scene, 3, 'body')[0] > 3, 'x moves');
  scene.dispose();
});

test('rotation locks stop the locked axes only', async () => {
  const locked = await bake(freeBody({ angularVelocity: [1, 2, 3], lockRotation: [true, true, true] }), 61);
  const stillPose = poseOf(locked, 1, 'body');
  assert.ok(Math.abs(stillPose[3]) + Math.abs(stillPose[4]) + Math.abs(stillPose[5]) < 1e-6);
  const partial = await bake(freeBody({ angularVelocity: [1, 2, 3], lockRotation: [true, false, true] }), 61);
  const turning = poseOf(partial, 1, 'body');
  assert.ok(Math.abs(turning[3]) < 1e-6 && Math.abs(turning[5]) < 1e-6);
  assert.ok(Math.abs(turning[4]) > 0.3, 'free y axis turns');
  locked.dispose();
  partial.dispose();
});

test('a hinge pushed past its limit stops within a tolerance of it and holds still', async () => {
  const definition = fixedPlusBody({ type: 'revolute', axis: [0, 0, 1], anchorA: [0, 0, 0], anchorB: [-1, 0, 0], limits: [-0.5, 0.5] }, {}, [0, -9.81, 0]);
  const scene = await bake(definition, 301);
  let lowest = Infinity;
  for (let frame = 0; frame < 301; frame++) lowest = Math.min(lowest, hingeAngle(scene, 'bar', frame * STEP));
  assert.ok(lowest > -0.5 - 0.03, `never passes the limit by more than 0.03 rad, got ${lowest}`);
  const settled = hingeAngle(scene, 'bar', 4.5);
  assert.ok(Math.abs(settled + 0.5) < 0.03, `rests at the limit, got ${settled}`);
  for (let frame = 240; frame < 300; frame++) {
    const angularSpeed = Math.abs(hingeAngle(scene, 'bar', (frame + 1) * STEP) - hingeAngle(scene, 'bar', frame * STEP)) / STEP;
    assert.ok(angularSpeed < 0.05, `no jitter after settling, got ${angularSpeed} rad/s`);
  }
  scene.dispose();
});

test('slider limits stop a body pushed along the axis', async () => {
  const definition = fixedPlusBody({ type: 'prismatic', axis: [1, 0, 0], limits: [-0.5, 1] }, {}, [9.81, 0, 0], [0, 0, 0]);
  const scene = await bake(definition, 241);
  const settled = poseOf(scene, 4, 'bar')[0];
  assert.ok(Math.abs(settled - 1) < 0.03, `rests at the upper limit, got ${settled}`);
  assert.ok(Math.abs(speedAlong(scene, 'bar', 0, 4)) < 0.05);
  scene.dispose();
});

test('a velocity motor reaches its target speed, and saturates at maxForce against a load', async () => {
  const free = fixedPlusBody({ type: 'prismatic', axis: [1, 0, 0], motor: { mode: 'velocity', target: 2, damping: 10, maxForce: 100 } }, {}, [0, 0, 0], [0, 0, 0]);
  const driven = await bake(free, 121);
  assert.ok(Math.abs(speedAlong(driven, 'bar', 0, 1.5) - 2) < 0.05, 'reaches the target speed');
  driven.dispose();
  const loaded = fixedPlusBody({ type: 'prismatic', axis: [1, 0, 0], motor: { mode: 'velocity', target: -2, damping: 10, maxForce: 5 } }, {}, [9.81, 0, 0], [0, 0, 0]);
  const weak = await bake(loaded, 61);
  const travelled = poseOf(weak, 0.5, 'bar')[0];
  const expected = 0.5 * (9.81 - 5) * 0.25;
  assert.ok(Math.abs(travelled - expected) < 0.1 * expected, `maxForce 5 loses to a load of 9.81: ${travelled} vs ${expected}`);
  weak.dispose();
});

test('a position motor settles at its target', async () => {
  const definition = fixedPlusBody({ type: 'prismatic', axis: [1, 0, 0], motor: { mode: 'position', target: 0.5, stiffness: 40, damping: 8, maxForce: 100 } }, {}, [0, 0, 0], [0, 0, 0]);
  const scene = await bake(definition, 301);
  assert.ok(Math.abs(poseOf(scene, 4.5, 'bar')[0] - 0.5) < 0.01);
  scene.dispose();
});

test('the same definition bakes the same bytes twice', async () => {
  const definition = () => fixedPlusBody({ type: 'revolute', axis: [0, 0, 1], anchorB: [-1, 0, 0], limits: [-0.5, 0.5] }, { linearDamping: 0.5, lockTranslation: [false, false, true] }, [0, -9.81, 0]);
  const first = await bake(definition(), 121);
  const second = await bake(definition(), 121);
  assert.equal(digest(first), digest(second));
  first.dispose();
  second.dispose();
});

test('bodies without the new fields bake the bytes origin/main baked', async () => {
  const definition = {
    bodies: [{ name: 'floor', type: 'fixed', translation: [0, -0.5, 0] }, { name: 'box', translation: [0, 3, 0], angularVelocity: [0, 1, 0.5], linearDamping: 0.1 }],
    colliders: [
      { name: 'ground', body: 'floor', shape: 'cuboid', halfExtents: [5, 0.5, 5] },
      { name: 'box', body: 'box', shape: 'cuboid', halfExtents: [0.5, 0.5, 0.5], mass: 1 },
    ],
  };
  const scene = await bake(definition, 121);
  assert.equal(digest(scene), '73661f72ac98c8ce33eec50133e1099bdaca5904ac52bd06d9a1e933976084c6');
  scene.dispose();
});

test('every refusal says what to pass', async () => {
  const refusals = [
    [freeBody({ lockTranslation: [true, false] }), /lockTranslation must be three booleans.*world frame/],
    [freeBody({ lockRotation: [0, 1, 0] }), /lockRotation must be three booleans/],
    [{ ...freeBody(), bodies: [{ name: 'body', type: 'fixed', lockTranslation: [true, true, true] }], colliders: [] }, /only supports velocity, damping, axis locks/],
    [freeBody({ linearDamping: 5000 }), /linearDamping must be a number from 0 to 1000 \(1000 is the maximum\)/],
    [freeBody({ angularDamping: -1 }), /angularDamping/],
    [fixedPlusBody({ type: 'spherical', coneAngle: 0.5 }), /needs the body A axis/],
    [fixedPlusBody({ type: 'revolute', axis: [0, 0, 1], coneAngle: 0.5 }), /require a spherical/],
    [fixedPlusBody({ type: 'spherical', axis: [0, 0, 1], coneAngle: 0.5, twistMin: 1, twistMax: 1 }), /twistMin 1 must stay below twistMax 1/],
    [fixedPlusBody({ type: 'spherical', axis: [0, 0, 1], coneAngle: 4 }), /coneAngle/],
    [fixedPlusBody({ type: 'spherical', axis: [0, 0, 1], coneAngle: 0.5, motor: { mode: 'velocity', target: 1, damping: 1, maxForce: 1 } }), /limits or a motor, not both/],
    [fixedPlusBody({ type: 'revolute', axis: [0, 0, 1], limits: [1, -1] }), /strictly increasing/],
    [fixedPlusBody({ type: 'spherical', axis: [0, 0, 1], coneAngle: 0.5 }), /Rapier solver cannot limit a ball joint/],
  ];
  for (const [definition, message] of refusals) {
    await assert.rejects(createPhysicsScene(definition, { frameCount: 5 }), message);
  }
});

test('the Jolt adapter refuses axis locks and limits a ball joint', async () => {
  await assert.rejects(createPhysicsSystem(freeBody({ lockTranslation: [false, true, false] }), { adapter: joltAdapter }), /Jolt adapter does not lock/);
  const ball = fixedPlusBody({ type: 'spherical', axis: [0, 0, 1], coneAngle: 0.4, twistMin: -0.2, twistMax: 0.2 }, {}, [0, -9.81, 0]);
  const system = await createPhysicsSystem(ball, { adapter: joltAdapter });
  for (let step = 0; step < 180; step++) system.fixedUpdate(STEP, { mode: 'fixed' });
  const pose = system.getPose('bar');
  const swing = Math.atan2(Math.hypot(pose.translation[1], pose.translation[2]), pose.translation[0]);
  assert.ok(swing < 0.4 + 0.1, `the bar hangs inside the cone, got ${swing}`);
  system.dispose();
});

function recipeWith(physics) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'sphere' }],
    materials: [{ id: 'paint', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'ball', geometry: 'ball', material: 'paint', translation: [0, 2, 0], scale: [0.5, 0.5, 0.5] }],
    physics,
  };
}

test('a recipe physics block passes damping and locks through and refuses bad ones', () => {
  const scene = createAgentScene(recipeWith({ duration: 2, bodies: [{ node: 'ball', shape: 'ball', lockTranslation: [false, true, false], linearDamping: 1 }] }));
  scene.sampleMotion(2);
  assert.equal(scene.parts[0].matrix[13], 2, 'a body locked on y stays at its height');
  assert.throws(() => createAgentScene(recipeWith({ duration: 2, bodies: [{ node: 'ball', shape: 'ball', lockRotation: [1, 0, 0] }] })), /three booleans for x, y and z in the world frame/);
  assert.throws(() => createAgentScene(recipeWith({ duration: 2, bodies: [{ node: 'ball', shape: 'ball', linearDamping: 5000 }] })), /linearDamping/);
});

test('a stiff, damped position motor is accepted and settles at its target', async () => {
  const definition = fixedPlusBody({ type: 'prismatic', axis: [1, 0, 0], motor: { mode: 'position', target: 0.5, stiffness: 1e5, damping: 100, maxForce: 1e6 } }, {}, [0, 0, 0], [0, 0, 0]);
  const scene = await bake(definition, 181);
  const settled = poseOf(scene, 3, 'bar')[0];
  assert.ok(Number.isFinite(settled) && Math.abs(settled - 0.5) < 0.02, `settles near the target, got ${settled}`);
  scene.dispose();
});

// Recorded on origin/main before gravityScale, canSleep, margin and substeps existed.
const RECORDED_STACK_DIGEST = 'edf484914195d4c1fbbf6598faad4df420b4f4c0b7c84f595217538437e8cb5f';

function largestGap(first, second) {
  return Math.max(...Array.from(first, (value, index) => Math.abs(value - second[index])));
}

function fallingBody(extra = {}) {
  return { gravity: [0, -9.81, 0], bodies: [{ name: 'body', translation: [0, 100, 0], ...extra }], colliders: [{ name: 'ball', body: 'body', shape: 'ball', radius: 0.5, mass: 1 }] };
}

async function fallDistance(extra, frameCount = 61) {
  const scene = await bake(fallingBody(extra), frameCount);
  const distance = 100 - poseOf(scene, (frameCount - 1) * STEP, 'body')[1];
  scene.dispose();
  return distance;
}

const stackDefinition = {
  gravity: [0, -9.81, 0],
  bodies: [
    { name: 'floor', type: 'fixed', translation: [0, -0.5, 0] },
    { name: 'a', translation: [0, 0.5, 0] },
    { name: 'b', translation: [0, 1.55, 0] },
    { name: 'c', translation: [0.05, 2.6, 0] },
  ],
  colliders: [
    { name: 'floor', body: 'floor', shape: 'cuboid', halfExtents: [5, 0.5, 5] },
    { name: 'a', body: 'a', shape: 'cuboid', halfExtents: [0.5, 0.5, 0.5], mass: 1 },
    { name: 'b', body: 'b', shape: 'cuboid', halfExtents: [0.5, 0.5, 0.5], mass: 50 },
    { name: 'c', body: 'c', shape: 'cuboid', halfExtents: [0.5, 0.5, 0.5], mass: 1 },
  ],
};

test('without the new fields a stack bakes the bytes origin/main baked, and explicit defaults match', async () => {
  const plain = await bake(stackDefinition, 121);
  const explicit = await bake({
    ...stackDefinition,
    substeps: 1,
    bodies: stackDefinition.bodies.map(body => (body.type === 'fixed' ? body : { ...body, gravityScale: 1, canSleep: true })),
    colliders: stackDefinition.colliders.map(collider => ({ ...collider, margin: 0 })),
  }, 121);
  assert.equal(digest(plain), RECORDED_STACK_DIGEST);
  assert.equal(digest(explicit), RECORDED_STACK_DIGEST);
  plain.dispose();
  explicit.dispose();
});

test('gravityScale 0 floats, 2 falls twice as far as 1, and a negative scale rises', async () => {
  assert.equal(await fallDistance({ gravityScale: 0 }), 0);
  const normal = await fallDistance({});
  const double = await fallDistance({ gravityScale: 2 });
  assert.ok(normal > 4.5 && normal < 5.5, `a body in free fall for one second drops about 4.9 m, got ${normal}`);
  assert.ok(Math.abs(double / normal - 2) < 1e-4, `twice the pull drops twice as far, got ${double} against ${normal}`);
  assert.ok(Math.abs(await fallDistance({ gravityScale: -1 }) + normal) < 1e-4, 'a negative scale pulls up by the same amount');
});

test('gravityScale, canSleep, substeps and margin refuse bad input and non-dynamic bodies', async () => {
  const refusals = [
    [fallingBody({ gravityScale: 50 }), /gravityScale must be a number from -10 to 10, got 50; pass gravityScale: 0/],
    [fallingBody({ gravityScale: 'light' }), /gravityScale must be a number/],
    [fallingBody({ canSleep: 'no' }), /canSleep must be boolean, got no; pass canSleep: false/],
    [{ ...fallingBody(), bodies: [{ name: 'body', type: 'fixed', gravityScale: 0 }] }, /only supports velocity, damping, axis locks, CCD, gravityScale and canSleep/],
    [{ ...fallingBody(), substeps: 0 }, /substeps must be an integer in \[1, 16\]/],
    [{ ...fallingBody(), substeps: 2.5 }, /substeps must be an integer/],
    [{ ...fallingBody(), substeps: 17 }, /substeps must be an integer in \[1, 16\]/],
    [{ ...fallingBody(), colliders: [{ name: 'ball', body: 'body', shape: 'ball', radius: 0.5, margin: -0.1 }] }, /margin must be a number of meters from 0 to 1, got -0.1; pass margin: 0.01/],
  ];
  for (const [definition, message] of refusals) {
    await assert.rejects(createPhysicsScene(definition, { frameCount: 5 }), message);
  }
});

test('canSleep false keeps a resting body awake where the default lets it sleep', async () => {
  function sleepingAfterRest(extra) {
    const definition = {
      gravity: [0, -9.81, 0],
      bodies: [{ name: 'floor', type: 'fixed', translation: [0, -0.5, 0] }, { name: 'ball', translation: [0, 0.5, 0], ...extra }],
      colliders: [{ name: 'floor', body: 'floor', shape: 'cuboid', halfExtents: [5, 0.5, 5] }, { name: 'ball', body: 'ball', shape: 'ball', radius: 0.5, mass: 1 }],
    };
    const { world, bodies } = createRapierWorld(requireRapier(), prepareLivePhysics(definition));
    for (let step = 0; step < 300; step++) world.step();
    const sleeping = bodies[1].isSleeping();
    world.free();
    return sleeping;
  }
  assert.equal(sleepingAfterRest({}), true);
  assert.equal(sleepingAfterRest({ canSleep: true }), true);
  assert.equal(sleepingAfterRest({ canSleep: false }), false);
});

test('substeps 2 steps the world twice per frame at half the time, as a bake at twice the frame rate does', async () => {
  const substepped = await createPhysicsScene({ ...stackDefinition, substeps: 2 }, { frameCount: 61 });
  const finer = await createPhysicsScene(stackDefinition, { frameCount: 121, timestep: STEP / 2 });
  for (const frame of [10, 30, 60]) {
    const gap = largestGap(substepped.sample(frame * STEP), finer.sample(frame * STEP));
    assert.ok(gap < 1e-5, `frame ${frame} matches a bake at twice the frame rate, largest gap ${gap}`);
  }
  const single = await createPhysicsScene(stackDefinition, { frameCount: 61 });
  const difference = largestGap(single.sample(60 * STEP), substepped.sample(60 * STEP));
  assert.ok(difference > 1e-4, `one substep gives another result than two, largest gap ${difference}`);
  for (const scene of [substepped, finer, single]) scene.dispose();
});

test('a collider margin holds a resting body that far above the floor', async () => {
  async function restHeight(margin) {
    const definition = {
      gravity: [0, -9.81, 0],
      bodies: [{ name: 'floor', type: 'fixed', translation: [0, -0.5, 0] }, { name: 'ball', translation: [0, 0.6, 0] }],
      colliders: [{ name: 'floor', body: 'floor', shape: 'cuboid', halfExtents: [5, 0.5, 5], margin }, { name: 'ball', body: 'ball', shape: 'ball', radius: 0.5, mass: 1 }],
    };
    const scene = await bake(definition, 121);
    const height = poseOf(scene, 2, 'ball')[1];
    scene.dispose();
    return height;
  }
  const bare = await restHeight(0);
  const skinned = await restHeight(0.05);
  assert.ok(Math.abs(skinned - bare - 0.05) < 0.005, `a 0.05 margin lifts the rest height by about 0.05, got ${skinned - bare}`);
});

test('the Jolt adapter takes gravityScale and canSleep but refuses substeps and margin', async () => {
  await assert.rejects(createPhysicsSystem({ ...freeBody(), substeps: 2 }, { adapter: joltAdapter }), /Jolt adapter steps once per tick/);
  await assert.rejects(createPhysicsSystem(freeBody({}, { margin: 0.1 }), { adapter: joltAdapter }), /Jolt adapter has no contact skin/);
  async function heightAfterOneSecond(extra) {
    const system = await createPhysicsSystem(fallingBody(extra), { adapter: joltAdapter });
    for (let step = 0; step < 60; step++) system.fixedUpdate(STEP, { mode: 'fixed' });
    const height = system.getPose('body').translation[1];
    system.dispose();
    return height;
  }
  assert.equal(await heightAfterOneSecond({ gravityScale: 0 }), 100);
  const drop = 100 - await heightAfterOneSecond({});
  const doubleDrop = 100 - await heightAfterOneSecond({ gravityScale: 2 });
  assert.ok(Math.abs(doubleDrop / drop - 2) < 1e-3, `Jolt drops twice as far with scale 2, got ${doubleDrop} against ${drop}`);
  assert.ok(Number.isFinite(await heightAfterOneSecond({ canSleep: false })));
});
