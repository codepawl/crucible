import test from 'node:test';
import assert from 'node:assert/strict';
import { preflightPhysicsMotors } from '../src/physics.js';

const GRAVITY = 9.81;

function ballCollider(body, mass, translation = [0, 0, 0]) {
  return { name: `${body}-collider`, body, shape: 'ball', radius: 0.1, mass, translation };
}

function velocityMotor(maxForce, target = 1) {
  return { mode: 'velocity', target, damping: 5, maxForce };
}

function sliderScene({ axis = [0, 1, 0], maxForce, mass = 2, bodyOptions = {}, ...rest }) {
  return {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'load', ...bodyOptions }],
    colliders: [ballCollider('base', 1), ballCollider('load', mass)],
    joints: [{ name: 'slide', type: 'prismatic', bodyA: 'base', bodyB: 'load', axis, motor: velocityMotor(maxForce) }],
    ...rest,
  };
}

function hingeScene(maxForce) {
  return {
    bodies: [{ name: 'wall', type: 'fixed' }, { name: 'arm' }],
    colliders: [ballCollider('wall', 1), ballCollider('arm', 1, [1, 0, 0])],
    joints: [{ name: 'hinge', type: 'revolute', bodyA: 'wall', bodyB: 'arm', axis: [0, 0, 1], motor: velocityMotor(maxForce) }],
  };
}

async function onlyMotor(definition, options) {
  const report = await preflightPhysicsMotors(definition, options);
  assert.equal(report.motors.length, 1);
  return report.motors[0];
}

test('a slider lifting 2 kg against gravity needs 2 * 9.81 = 19.62 N', async () => {
  const motor = await onlyMotor(sliderScene({ maxForce: 40 }));
  assert.ok(Math.abs(motor.load - 19.62) < 1e-5);
  assert.equal(motor.unit, 'N');
  assert.equal(motor.kind, 'linear');
  assert.ok(Math.abs(motor.ratio - 40 / 19.62) < 1e-5);
  assert.equal(motor.verdict, 'ok');
  assert.deepEqual(motor.movingBodies, ['load']);
});

test('the ratio picks ok, marginal or stalls, and a force equal to the load is marginal', async () => {
  assert.equal((await onlyMotor(sliderScene({ maxForce: 10 }))).verdict, 'stalls');
  assert.equal((await onlyMotor(sliderScene({ maxForce: 25 }))).verdict, 'marginal');
  assert.equal((await onlyMotor(sliderScene({ maxForce: 19.62 }))).verdict, 'marginal');
  assert.equal((await onlyMotor(sliderScene({ maxForce: 30 }))).verdict, 'ok');
});

test('marginalFactor moves the marginal band', async () => {
  const scene = sliderScene({ maxForce: 25 });
  assert.equal((await onlyMotor(scene, { marginalFactor: 1.5 })).verdict, 'marginal');
  assert.equal((await onlyMotor(scene, { marginalFactor: 1.2 })).verdict, 'ok');
  assert.equal((await onlyMotor(scene, { marginalFactor: 2 })).verdict, 'marginal');
});

test('a hinge holding a horizontal 1 m arm with 1 kg at the end needs 9.81 N m', async () => {
  const motor = await onlyMotor(hingeScene(20));
  assert.ok(Math.abs(motor.load - GRAVITY) < 1e-5);
  assert.equal(motor.unit, 'N m');
  assert.equal(motor.kind, 'angular');
  assert.equal(motor.verdict, 'ok');
  assert.equal((await onlyMotor(hingeScene(5))).verdict, 'stalls');
  assert.equal((await onlyMotor(hingeScene(11.772))).verdict, 'marginal');
});

test('a hinge whose arm hangs straight down about its pivot needs no torque', async () => {
  const scene = hingeScene(20);
  scene.colliders[1].translation = [0, -1, 0];
  const motor = await onlyMotor(scene);
  assert.equal(motor.load, 0);
  assert.equal(motor.ratio, null);
  assert.equal(motor.verdict, 'ok');
});

test('the hinge torque follows the anchor: moving the pivot to the arm centre halves the lever', async () => {
  const scene = hingeScene(20);
  scene.joints[0].anchorA = [0.5, 0, 0];
  scene.joints[0].anchorB = [0, 0, 0];
  scene.bodies[1].translation = [0.5, 0, 0];
  scene.colliders[1].translation = [0.5, 0, 0];
  const motor = await onlyMotor(scene);
  // The 1 kg sits 0.5 m from a pivot at x = 0.5.
  assert.ok(Math.abs(motor.load - 0.5 * GRAVITY) < 1e-5);
});

test('a chain of two bodies adds the second body to the first slider only', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'first' }, { name: 'second' }],
    colliders: [ballCollider('base', 1), ballCollider('first', 2), ballCollider('second', 3)],
    joints: [
      { name: 'lower', type: 'prismatic', bodyA: 'base', bodyB: 'first', axis: [0, 1, 0], motor: velocityMotor(100) },
      { name: 'upper', type: 'prismatic', bodyA: 'first', bodyB: 'second', axis: [0, 1, 0], motor: velocityMotor(100) },
    ],
  };
  const report = await preflightPhysicsMotors(definition);
  const [lower, upper] = report.motors;
  assert.equal(lower.joint, 'lower');
  assert.ok(Math.abs(lower.load - 5 * GRAVITY) < 1e-5);
  assert.deepEqual(lower.movingBodies, ['first', 'second']);
  assert.ok(Math.abs(upper.load - 3 * GRAVITY) < 1e-5);
  assert.deepEqual(upper.movingBodies, ['second']);
});

test('a kinematic body ends the chain', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'first' }, { name: 'rail', type: 'kinematic' }, { name: 'beyond' }],
    colliders: [ballCollider('base', 1), ballCollider('first', 2), ballCollider('rail', 1), ballCollider('beyond', 50)],
    joints: [
      { name: 'lift', type: 'prismatic', bodyA: 'base', bodyB: 'first', axis: [0, 1, 0], motor: velocityMotor(100) },
      { name: 'to-rail', type: 'fixed', bodyA: 'first', bodyB: 'rail' },
      { name: 'past-rail', type: 'fixed', bodyA: 'rail', bodyB: 'beyond' },
    ],
  };
  const motor = await onlyMotor(definition);
  assert.deepEqual(motor.movingBodies, ['first']);
  assert.ok(Math.abs(motor.load - 2 * GRAVITY) < 1e-5);
});

test('a horizontal slider has no gravity load', async () => {
  const motor = await onlyMotor(sliderScene({ axis: [1, 0, 0], maxForce: 1 }));
  assert.equal(motor.load, 0);
  assert.equal(motor.ratio, null);
  assert.equal(motor.verdict, 'ok');
});

test('a slider tilted 30 degrees carries sin(30) of the weight', async () => {
  const half = 0.5;
  const motor = await onlyMotor(sliderScene({ axis: [Math.sqrt(1 - half * half), half, 0], maxForce: 40 }));
  assert.ok(Math.abs(motor.load - half * 2 * GRAVITY) < 1e-5);
});

test('gravity scale on the body and gravity on the scene both change the load', async () => {
  const halved = await onlyMotor(sliderScene({ maxForce: 40, bodyOptions: { gravityScale: 0.5 } }));
  assert.ok(Math.abs(halved.load - GRAVITY) < 1e-5);
  const moon = await onlyMotor(sliderScene({ maxForce: 40, gravity: [0, -1.5, 0] }));
  assert.ok(Math.abs(moon.load - 3) < 1e-5);
  const weightless = await onlyMotor(sliderScene({ maxForce: 40, gravity: [0, 0, 0] }));
  assert.equal(weightless.load, 0);
  assert.equal(weightless.verdict, 'ok');
  const noWeight = await onlyMotor(sliderScene({ maxForce: 40, bodyOptions: { gravityScale: 0 } }));
  assert.equal(noWeight.load, 0);
});

test('a closed loop is cut at body A, flagged, and terminates', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'first' }, { name: 'second' }, { name: 'third' }],
    colliders: [ballCollider('base', 1), ballCollider('first', 2), ballCollider('second', 3), ballCollider('third', 4)],
    joints: [
      { name: 'lift', type: 'prismatic', bodyA: 'base', bodyB: 'first', axis: [0, 1, 0], motor: velocityMotor(500) },
      { name: 'link-a', type: 'fixed', bodyA: 'first', bodyB: 'second' },
      { name: 'link-b', type: 'fixed', bodyA: 'second', bodyB: 'third' },
      { name: 'link-c', type: 'fixed', bodyA: 'third', bodyB: 'first' },
      { name: 'close', type: 'fixed', bodyA: 'third', bodyB: 'base' },
    ],
  };
  const motor = await onlyMotor(definition);
  assert.equal(motor.closedLoop, true);
  assert.deepEqual(motor.movingBodies, ['first', 'second', 'third']);
  assert.ok(Math.abs(motor.load - 9 * GRAVITY) < 1e-5);
});

test('a loop that never returns to body A is not flagged', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'first' }, { name: 'second' }],
    colliders: [ballCollider('base', 1), ballCollider('first', 2), ballCollider('second', 3)],
    joints: [
      { name: 'lift', type: 'prismatic', bodyA: 'base', bodyB: 'first', axis: [0, 1, 0], motor: velocityMotor(500) },
      { name: 'one', type: 'fixed', bodyA: 'first', bodyB: 'second' },
      { name: 'two', type: 'fixed', bodyA: 'second', bodyB: 'first' },
    ],
  };
  assert.equal((await onlyMotor(definition)).closedLoop, false);
});

test('a motor on a fixed body B is immovable, and one between two fixed bodies is refused by the scene checks', async () => {
  const immovable = {
    bodies: [{ name: 'top' }, { name: 'floor', type: 'fixed' }],
    colliders: [ballCollider('top', 1), ballCollider('floor', 1)],
    joints: [{ name: 'slide', type: 'prismatic', bodyA: 'top', bodyB: 'floor', axis: [0, 1, 0], motor: velocityMotor(5) }],
  };
  const motor = await onlyMotor(immovable);
  assert.equal(motor.verdict, 'immovable');
  assert.deepEqual(motor.movingBodies, []);
  assert.equal(motor.load, 0);
  const bothFixed = {
    bodies: [{ name: 'first', type: 'fixed' }, { name: 'second', type: 'fixed' }],
    colliders: [ballCollider('first', 1), ballCollider('second', 1)],
    joints: [{ name: 'slide', type: 'prismatic', bodyA: 'first', bodyB: 'second', axis: [0, 1, 0], motor: velocityMotor(5) }],
  };
  await assert.rejects(() => preflightPhysicsMotors(bothFixed), /at least one directly attached dynamic body/);
});

test('generic per-axis motors report linear and angular loads, springs report no limit, zero velocity targets are flagged', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'slug' }],
    colliders: [ballCollider('base', 1), ballCollider('slug', 2, [1, 0, 0])],
    joints: [{
      name: 'rig', type: 'generic', bodyA: 'base', bodyB: 'slug', axis: [0, 1, 0], free: ['linX', 'linY', 'angZ', 'angX'],
      axisControls: {
        linX: { motor: velocityMotor(30, 0) },
        linY: { spring: { rest: 0, stiffness: 10, damping: 1 } },
        angX: { motor: { mode: 'position', target: 0.2, stiffness: 20, damping: 2, maxForce: 100 } },
      },
    }],
  };
  const [linX, linY, angX] = (await preflightPhysicsMotors(definition)).motors;
  // Joint X is the world Y axis here, so linX carries the full 19.62 N and zero velocity target is flagged.
  assert.equal(linX.axis, 'linX');
  assert.ok(Math.abs(linX.load - 2 * GRAVITY) < 1e-5);
  assert.equal(linX.zeroTarget, true);
  assert.equal(linX.verdict, 'ok');
  // Joint Y is world -X (shortest turn from X to the axis), a horizontal slide with no load.
  assert.equal(linY.axis, 'linY');
  assert.ok(Math.abs(linY.load) < 1e-5);
  assert.equal(linY.drive, 'spring');
  assert.equal(linY.maxForce, null);
  assert.equal(linY.verdict, 'unlimited');
  // About the vertical axis a mass at x = 1 has no gravity torque.
  assert.equal(angX.axis, 'angX');
  assert.ok(Math.abs(angX.load) < 1e-5);
  assert.equal(angX.zeroTarget, false);
});

test('a generic joint tilted with axis along X reads angular and linear loads from the right directions', async () => {
  const definition = {
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'slug' }],
    colliders: [ballCollider('base', 1), ballCollider('slug', 1, [0, 0, 2])],
    joints: [{
      name: 'rig', type: 'generic', bodyA: 'base', bodyB: 'slug', axis: [1, 0, 0], free: ['linY', 'angX'],
      axisControls: { linY: { motor: velocityMotor(50) }, angX: { motor: velocityMotor(50) } },
    }],
  };
  const [linY, angX] = (await preflightPhysicsMotors(definition)).motors;
  // With axis [1, 0, 0] the joint frame is the world frame, so linY lifts the 1 kg: 9.81 N.
  assert.ok(Math.abs(linY.load - GRAVITY) < 1e-5);
  // About world X: r = (0, 0, 2), F = (0, -9.81, 0), (r x F).x = 0 * 0 - 2 * -9.81 = 19.62.
  assert.ok(Math.abs(angX.load - 2 * GRAVITY) < 1e-5);
});

test('a piston reports its linear and angular motors through the generic joint it expands to', async () => {
  const definition = {
    bodies: [{ name: 'cylinder', type: 'fixed' }, { name: 'rod' }],
    colliders: [ballCollider('cylinder', 1), ballCollider('rod', 4)],
    joints: [{ name: 'piston', type: 'piston', bodyA: 'cylinder', bodyB: 'rod', axis: [0, 1, 0], linearMotor: velocityMotor(30) }],
  };
  const motor = await onlyMotor(definition);
  assert.equal(motor.axis, 'linX');
  assert.ok(Math.abs(motor.load - 4 * GRAVITY) < 1e-5);
  assert.equal(motor.verdict, 'stalls');
});

test('a spherical motor reports torque about its axis', async () => {
  const definition = {
    bodies: [{ name: 'wall', type: 'fixed' }, { name: 'arm' }],
    colliders: [ballCollider('wall', 1), ballCollider('arm', 1, [1, 0, 0])],
    joints: [{ name: 'ball', type: 'spherical', bodyA: 'wall', bodyB: 'arm', axis: [0, 0, 1], motor: velocityMotor(5) }],
  };
  const motor = await onlyMotor(definition);
  assert.ok(Math.abs(motor.load - GRAVITY) < 1e-5);
  assert.equal(motor.verdict, 'stalls');
});

test('joints without a motor are skipped and a scene without joints gives an empty report', async () => {
  const noJoints = { bodies: [{ name: 'lonely' }], colliders: [ballCollider('lonely', 1)] };
  assert.deepEqual((await preflightPhysicsMotors(noJoints)).motors, []);
  const unmotored = sliderScene({ maxForce: 1 });
  delete unmotored.joints[0].motor;
  assert.deepEqual((await preflightPhysicsMotors(unmotored)).motors, []);
});

test('it is deterministic and leaves the definition alone', async () => {
  const definition = sliderScene({ maxForce: 25 });
  const snapshot = structuredClone(definition);
  const first = await preflightPhysicsMotors(definition);
  const second = await preflightPhysicsMotors(definition);
  assert.deepEqual(first, second);
  assert.deepEqual(definition, snapshot);
});

test('bad options and definitions are refused with what to pass', async () => {
  const scene = sliderScene({ maxForce: 25 });
  await assert.rejects(() => preflightPhysicsMotors(scene, { marginalFactor: 1 }), /marginalFactor must be a number above 1.*pass marginalFactor: 1.5/);
  await assert.rejects(() => preflightPhysicsMotors(scene, { marginalFactor: '1.5' }), /marginalFactor/);
  await assert.rejects(() => preflightPhysicsMotors(scene, { marginalFactor: Infinity }), /marginalFactor/);
  await assert.rejects(() => preflightPhysicsMotors(scene, null), /options must be an object/);
  await assert.rejects(() => preflightPhysicsMotors(scene, { nonsense: 1 }), /nonsense/);
  await assert.rejects(() => preflightPhysicsMotors({ bodies: [] }), /bodies must not be empty/);
});

test('the scene body and joint caps apply', async () => {
  const bodies = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  const colliders = bodies.map(body => ballCollider(body.name, 1));
  await assert.rejects(() => preflightPhysicsMotors({ bodies, colliders }, { maxBodies: 2 }), /maxBodies|bodies/);
});

function armOfShape(shape, hinge = [0, 0, 1], gravity) {
  return {
    ...(gravity ? { gravity } : {}),
    bodies: [{ name: 'wall', type: 'fixed' }, { name: 'arm' }],
    colliders: [ballCollider('wall', 1), { name: 'arm-collider', body: 'arm', mass: 1, ...shape }],
    joints: [{ name: 'hinge', type: 'revolute', bodyA: 'wall', bodyB: 'arm', axis: hinge, motor: velocityMotor(100) }],
  };
}

test('a cone weighs from a quarter of its height above the base, not from its middle', async () => {
  // Half height 0.5: the apex is at +y, so the mass centre is at y = -0.25 (measured on the solver body). Sideways gravity -z about X:
  // r = (0, -0.25, 0), F = (0, 0, -9.81), (r x F).x = ry * Fz - rz * Fy = -0.25 * -9.81 = 2.4525.
  const cone = { shape: 'cone', radius: 0.2, halfHeight: 0.5 };
  const motor = await onlyMotor(armOfShape(cone, [1, 0, 0], [0, 0, -GRAVITY]));
  assert.ok(Math.abs(motor.load - 0.25 * GRAVITY) < 1e-5);
  // Turned a quarter about X the apex points along +z and the centre moves to z = -0.25: with gravity -y, (r x F).x = -rz * Fy = -(-0.25)(-9.81) -> 2.4525.
  const turned = { ...cone, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] };
  const turnedMotor = await onlyMotor(armOfShape(turned, [1, 0, 0]));
  assert.ok(Math.abs(turnedMotor.load - 0.25 * GRAVITY) < 1e-5);
});

test('a hull off the origin hangs from its own centre and is flagged approximate', async () => {
  // Eight corners with x in 0.5 to 1.5: the centre is at x = 1, so a Z hinge at the origin carries 1 * 9.81 N m.
  const corners = [];
  for (const x of [0.5, 1.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) corners.push(x, y, z);
  const motor = await onlyMotor(armOfShape({ shape: 'convexHull', points: corners }));
  assert.ok(Math.abs(motor.load - GRAVITY) < 1e-5);
  assert.equal(motor.approximateMass, true);
});

function negativeXScene(offset) {
  return {
    gravity: [-GRAVITY, 0, 0],
    bodies: [{ name: 'base', type: 'fixed' }, { name: 'slug' }],
    colliders: [ballCollider('base', 1), ballCollider('slug', 1)],
    joints: [{
      name: 'rig', type: 'generic', bodyA: 'base', bodyB: 'slug', axis: [-Math.sqrt(1 - offset ** 2), offset, 0], free: ['linY'],
      axisControls: { linY: { spring: { rest: 0, stiffness: 10, damping: 1 } } },
    }],
  };
}

test('an axis a hair off -X gets the solver half turn frame, and further off it follows the shortest turn', async () => {
  // The solver measured: offset 0.0003 gives a joint Y of exactly world Y (no sideways load), 0.001 gives a tilted Y.
  assert.equal((await onlyMotor(negativeXScene(0.0003))).load, 0);
  // Float32 rounds the axis x, so the tilt lands a few percent under 0.001: between 0.0009 and 0.001 of the weight.
  const tilted = (await onlyMotor(negativeXScene(0.001))).load;
  assert.ok(tilted > 0.0009 * GRAVITY && tilted < 0.001 * GRAVITY);
  assert.equal((await onlyMotor(negativeXScene(0))).load, 0);
});
