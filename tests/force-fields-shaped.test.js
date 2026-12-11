import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { evaluateForceFields, isTimeVarying, normalizeForceFields } from '../src/force-fields.js';
import { valueNoise } from '../src/force-field-math.js';
import { stableSpringLimits } from '../src/force-fields-shaped.js';
import { createPhysicsScene } from '../src/physics.js';
import { createParticleLaunches, particleStateAt } from '../src/particles.js';

// Spring, charge, curve guide and pattern fields (#3881).
const ZERO_FORCES = { gravity: [0, 0, 0], wind: [0, 0, 0], drag: 0 };
const STRAIGHT_LINE = [[-20, 0, 0], [20, 0, 0]];

function particleAt(time, { origin = [0, 0, 0], launchVelocity = [0, 0, 0], fields }) {
  const speed = Math.hypot(...launchVelocity);
  const forces = { ...ZERO_FORCES, fields: normalizeForceFields(fields, 'Force fields', { stepSeconds: 1 / 120 }) };
  const launches = createParticleLaunches({
    count: 1, seed: 3, emitter: { shape: 'point', position: origin }, lifetime: [100, 100], speed: [speed, speed],
    direction: speed ? launchVelocity : [0, 1, 0], spreadRadians: 0, size: [1, 1], forces,
  });
  return particleStateAt(launches, 0, forces, 'constant', time, { position: [0, 0, 0], scale: 0 }).position;
}

function accelerationAt(fieldInput, position, velocity = [0, 0, 0], time = 0) {
  return evaluateForceFields(normalizeForceFields([fieldInput]), position, velocity, time, [0, 0, 0]);
}

const near = (actual, expected, tolerance, message = '') => assert.ok(Math.abs(actual - expected) <= tolerance, `${message} expected ${expected}, got ${actual}`);
const plain = vector => Array.from(vector, value => value + 0);

test('harmonic matches the damped spring closed form, with and without a rest shell', () => {
  assert.deepEqual(plain(accelerationAt({ type: 'harmonic', stiffness: 5, damping: 2 }, [2, 0, 0], [1, 0, 0])), [-12, 0, 0]);
  assert.deepEqual(plain(accelerationAt({ type: 'harmonic', stiffness: 5, position: [1, 1, 1] }, [1, 1, 3])), [0, 0, -10]);
  const shell = { type: 'harmonic', stiffness: 5, restLength: 1 };
  assert.deepEqual(plain(accelerationAt(shell, [2, 0, 0])), [-5, 0, 0], 'stretched past the shell pulls in');
  assert.deepEqual(plain(accelerationAt(shell, [1, 0, 0])), [0, 0, 0], 'on the shell nothing pushes');
  assert.deepEqual(plain(accelerationAt(shell, [0.5, 0, 0])), [2.5, 0, 0], 'inside the shell pushes out');
  assert.deepEqual(plain(accelerationAt(shell, [0, 0, 0])), [0, 0, 0], 'the shell centre has no direction');
});

test('harmonic oscillates with the closed-form period and decays at the damping rate', () => {
  const stiffness = 4 * Math.PI ** 2;
  const free = { type: 'harmonic', stiffness };
  near(particleAt(0.5, { origin: [1, 0, 0], fields: [free] })[0], -1, 0.02, 'half period');
  near(particleAt(1, { origin: [1, 0, 0], fields: [free] })[0], 1, 0.02, 'full period');
  const damping = 2;
  const rate = Math.sqrt(stiffness - (damping / 2) ** 2);
  const expected = time => Math.exp(-time) * (Math.cos(rate * time) + Math.sin(rate * time) / rate);
  for (const time of [0.4, 1, 1.7]) {
    near(particleAt(time, { origin: [1, 0, 0], fields: [{ ...free, damping }] })[0], expected(time), 0.02, `damped at ${time} s`);
  }
});

test('harmonic stays bounded at the stiffness limit for its step and refuses more', () => {
  const limits = stableSpringLimits(1 / 120);
  assert.equal(limits.stiffness, 14400);
  assert.equal(limits.damping, 120);
  const [field] = normalizeForceFields([{ type: 'harmonic', stiffness: limits.stiffness, damping: limits.damping }], 'Force fields', { stepSeconds: 1 / 120 });
  assert.equal(field.stiffness, 14400);
  for (const time of [0.3, 1, 2]) {
    const position = particleAt(time, { origin: [1, 0, 0], fields: [{ type: 'harmonic', stiffness: limits.stiffness }] }).map(Math.abs);
    assert.ok(Math.max(...position) <= 1.05, `bounded at ${time} s: ${position}`);
  }
  assert.throws(() => stableSpringLimits(0), /stepSeconds/);
});

// Semi-implicit Euler like the solvers: velocity first, then position. Returns the largest |x| and whether all stayed finite.
function runSpring(fields, stepSeconds, steps = 600, start = [1, 0.5, -0.5]) {
  const position = [...start];
  const velocity = [0, 0, 0];
  const acceleration = [0, 0, 0];
  let largest = 0;
  for (let step = 0; step < steps; step++) {
    evaluateForceFields(fields, position, velocity, step * stepSeconds, acceleration);
    for (let axis = 0; axis < 3; axis++) {
      velocity[axis] += acceleration[axis] * stepSeconds;
      position[axis] += velocity[axis] * stepSeconds;
      largest = Math.max(largest, Math.abs(position[axis]));
    }
  }
  return { largest, finite: position.concat(velocity).every(Number.isFinite) };
}

test('the stability limit applies to strength times stiffness and strength times damping', () => {
  assert.throws(() => normalizeForceFields([{ type: 'harmonic', strength: 10, stiffness: 3600, damping: 60 }]),
    /effective stiffness \(strength 10 \* stiffness 3600 = 36000\) must be at most 3600 for a 0.01667 s step/);
  assert.throws(() => normalizeForceFields([{ type: 'harmonic', strength: 10, stiffness: 100, damping: 7 }]),
    /effective damping \(strength 10 \* damping 7 = 70\) must be at most 60/);
  assert.throws(() => normalizeForceFields([{ type: 'harmonic', strength: -1 }]), /strength must be a number from 0 to 1000 for a harmonic field/);
  assert.doesNotThrow(() => normalizeForceFields([{ type: 'harmonic', strength: 10, stiffness: 360, damping: 6 }]));
});

test('a 600 step run stays finite and bounded at each accepted limit', () => {
  for (const stepSeconds of [1 / 60, 1 / 120, 1 / 240]) {
    const { stiffness, damping } = stableSpringLimits(stepSeconds);
    for (const [strength, share] of [[1, 1], [10, 1], [1000, 1], [0.5, 1], [10, 0.1]]) {
      const input = { type: 'harmonic', strength, stiffness: stiffness * share / strength, damping: damping * share / strength, falloff: 0.5, position: [0.2, 0, 0] };
      const run = runSpring(normalizeForceFields([input], 'Force fields', { stepSeconds }), stepSeconds);
      assert.ok(run.finite && run.largest < 3, `step ${stepSeconds}, strength ${strength}: ${JSON.stringify(run)}`);
    }
  }
  const shell = normalizeForceFields([{ type: 'harmonic', stiffness: 3600, damping: 60, restLength: 100 }]);
  const shellRun = runSpring(shell, 1 / 60, 600, [5, 0, 0]);
  assert.ok(shellRun.finite && shellRun.largest < 500, `a shell at the limit stays bounded, got ${shellRun.largest}`);
});

test('springs on one list add up: the limit holds for the sum of their effective values', () => {
  const spring = (stiffness, damping = 0) => ({ type: 'harmonic', stiffness, damping });
  assert.throws(() => normalizeForceFields([spring(3600), spring(3600)]), /2 harmonic fields add up to an effective stiffness of 7200, over the limit 3600 for a 0.01667 s step/);
  assert.throws(() => normalizeForceFields([spring(1, 30), spring(1, 31)]), /2 harmonic fields add up to an effective damping of 61, over the limit 60/);
  assert.throws(() => normalizeForceFields([spring(900), spring(900), spring(900), spring(900), spring(1)]), /5 harmonic fields add up to an effective stiffness of 3601/);
  assert.throws(() => normalizeForceFields([spring(1)], 'Force fields', { stepSeconds: 0 }), /stepSeconds/);
  assert.throws(() => normalizeForceFields([{ type: 'harmonic', restLength: 101 }]), /restLength \(metres\) must be a number from 0 to 100/);
  for (const stepSeconds of [1 / 60, 1 / 120, 1 / 240]) {
    const limits = stableSpringLimits(stepSeconds);
    const half = normalizeForceFields([spring(limits.stiffness / 2, limits.damping / 2), spring(limits.stiffness / 2, limits.damping / 2)], 'Force fields', { stepSeconds });
    const quarters = normalizeForceFields(Array.from({ length: 4 }, () => spring(limits.stiffness / 4)), 'Force fields', { stepSeconds });
    for (const fields of [half, quarters]) {
      const run = runSpring(fields, stepSeconds, 600, [100, 0, 0]);
      assert.ok(run.finite && run.largest <= 100.5, `step ${stepSeconds}: ${JSON.stringify(run)}`);
    }
  }
});

test('the cloth bake that reached 2.7e30 is refused, and so is a physics scene whose springs add past its step', async () => {
  const strong = [{ type: 'harmonic', strength: 10, stiffness: 3600, damping: 60 }];
  assert.throws(() => createAgentScene(sceneWithFields([], strong)), /effective damping \(strength 10 \* damping 60 = 600\) must be at most 240 for a 0.004167 s step/);
  const definition = fields => ({
    bodies: [{ name: 'box', translation: [1, 0, 0] }],
    colliders: [{ name: 'box', body: 'box', shape: 'cuboid', halfExtents: [0.1, 0.1, 0.1], mass: 1 }],
    gravity: [0, 0, 0],
    fields,
  });
  const halves = [{ type: 'harmonic', stiffness: 1800 }, { type: 'harmonic', stiffness: 1800 }];
  const scene = await createPhysicsScene(definition(halves), { frameCount: 601 });
  assert.ok(Array.from(scene.sample(scene.duration)).every(Number.isFinite));
  await assert.rejects(createPhysicsScene(definition([...halves, { type: 'harmonic', stiffness: 1 }]), { frameCount: 61 }), /3 harmonic fields add up to an effective stiffness of 3601/);
  await assert.rejects(createPhysicsScene(definition([{ type: 'harmonic', stiffness: 500 }, { type: 'harmonic', stiffness: 500 }]), { frameCount: 61, timestep: 1 / 30 }), /2 harmonic fields add up to an effective stiffness of 1000, over the limit 900 for a 0.03333 s step/);
});

function recipeWith(particleFields, clothFields) {
  return () => createAgentScene(sceneWithFields(particleFields, clothFields));
}

test('every solver checks the spring against its own step', () => {
  const spring = stiffness => [{ type: 'harmonic', stiffness }];
  assert.doesNotThrow(recipeWith(spring(14400), []), 'particles step at 1/120 s');
  assert.throws(recipeWith(spring(14401), []), /effective stiffness .* must be at most 14400 for a 0.008333 s step/);
  assert.doesNotThrow(recipeWith([], spring(57600)), 'cloth substeps at 1/240 s');
  assert.throws(recipeWith([], spring(57601)), /must be at most 57600 for a 0.004167 s step/);
  const hair = stiffness => () => createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [{ id: 'head', geometry: 'head', material: 'fur' }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    particles: { fields: spring(stiffness), systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: 4, length: 0.2, segments: 4 }] },
  });
  assert.doesNotThrow(hair(14400), 'hair reads the particle list');
  assert.throws(hair(14401), /must be at most 14400/);
});

test('rigid bodies check the spring against the timestep of the scene', async () => {
  const definition = stiffness => ({
    bodies: [{ name: 'box', translation: [1, 0, 0] }],
    colliders: [{ name: 'box', body: 'box', shape: 'cuboid', halfExtents: [0.1, 0.1, 0.1], mass: 1 }],
    gravity: [0, 0, 0],
    fields: [{ type: 'harmonic', stiffness }],
  });
  const scene = await createPhysicsScene(definition(3600), { frameCount: 601 });
  const finalPose = Array.from(scene.sample(scene.duration));
  assert.ok(finalPose.every(Number.isFinite) && Math.abs(finalPose[0]) < 1.5, 'bounded over 600 steps at 1/60 s');
  await assert.rejects(createPhysicsScene(definition(3600), { frameCount: 61, timestep: 1 / 30 }), /effective stiffness .* must be at most 900 for a 0.03333 s step/);
  await assert.doesNotReject(createPhysicsScene(definition(900), { frameCount: 61, timestep: 1 / 30 }));
});

test('charge follows a softened inverse square, flips with the sign and never blows up at the source', () => {
  const tight = { type: 'charge', strength: 4, softening: 0.001 };
  const atOne = accelerationAt(tight, [1, 0, 0])[0];
  const atTwo = accelerationAt(tight, [2, 0, 0])[0];
  near(atOne, -4, 1e-4);
  near(atOne / atTwo, 4, 1e-3, 'inverse square ratio');
  const soft = { type: 'charge', strength: 2, softening: 0.1 };
  const closedForm = 2 * 0.3 / (0.09 + 0.01) ** 1.5;
  near(accelerationAt(soft, [0.3, 0, 0])[0], -closedForm, 1e-9);
  near(accelerationAt({ ...soft, strength: -2 }, [0.3, 0, 0])[0], closedForm, 1e-9, 'repels with a negative strength');
  assert.deepEqual(plain(accelerationAt(soft, [0, 0, 0])), [0, 0, 0], 'zero distance gives nothing, not NaN');
  for (const distance of [1e-12, 1e-6, 0.01]) {
    const value = accelerationAt(soft, [0, distance, 0]);
    assert.ok(value.every(Number.isFinite) && Math.hypot(...value) < 2 / 0.1 ** 2, `finite at ${distance}`);
  }
  const fall = particleAt(0.4, { origin: [2, 0, 0], fields: [{ type: 'charge', strength: 4, softening: 0.05 }] });
  assert.ok(fall[0] < 2 && fall.every(Number.isFinite), 'attracts toward the source');
});

test('guide pulls toward the curve, carries along the tangent and swirls around it', () => {
  const guide = { type: 'guide', curve: STRAIGHT_LINE, strength: 6, softening: 0.05 };
  const core = 2 / (2 + 0.05);
  const pulled = accelerationAt(guide, [1, 2, 0]);
  near(pulled[1], -6 * core, 1e-9);
  near(pulled[0], 0, 1e-9);
  near(accelerationAt({ ...guide, along: 3 }, [1, 2, 0])[0], 3, 1e-9);
  near(accelerationAt({ ...guide, strength: 0, swirl: 5 }, [1, 2, 0])[2], 5 * core, 1e-9, 'tangent cross outward');
  assert.deepEqual(plain(accelerationAt({ ...guide, along: 3, swirl: 5 }, [1, 0, 0])), [3, 0, 0], 'on the curve only the carry remains');
  assert.deepEqual(plain(accelerationAt({ ...guide, radius: 1, along: 3 }, [1, 2, 0])), [0, 0, 0], 'outside the radius nothing');
  near(accelerationAt({ ...guide, falloff: 1 }, [1, 2, 0])[1], -6 * core / 3, 1e-9, 'falloff counts distance to the curve');
  for (const place of [[1e5, 1e5, 1e5], [20, 0, 0], [-20, 0, 0], [0, 0, 0]]) {
    assert.ok(accelerationAt({ ...guide, along: 1, swirl: 1 }, place).every(Number.isFinite), `finite at ${place}`);
  }
});

test('guide brings a particle onto the curve and moves it along', () => {
  const fields = [{ type: 'guide', curve: STRAIGHT_LINE, strength: 20, along: 2 }, { type: 'drag', strength: 3 }];
  const settled = particleAt(3, { origin: [0, 0.5, 0], fields });
  assert.ok(Math.abs(settled[1]) < 0.05 && Math.abs(settled[2]) < 1e-9, `on the curve, got ${settled}`);
  assert.ok(settled[0] > 1, `carried along +x, got ${settled[0]}`);
  const outside = { type: 'guide', curve: STRAIGHT_LINE, strength: 20, along: 2, radius: 1 };
  assert.deepEqual(plain(particleAt(1, { origin: [0, 3, 0], fields: [outside] })), [0, 3, 0]);
});

test('guide follows a bent curve and a closed loop', () => {
  const corner = { type: 'guide', curve: [[0, 0, 0], [4, 0, 0], [4, 4, 0]], along: 1, strength: 0 };
  const onLeg = accelerationAt(corner, [2, 0, 0]);
  const onSecondLeg = accelerationAt(corner, [4, 3, 0]);
  assert.ok(onLeg[0] > 0.9, `first leg carries along x: ${onLeg}`);
  assert.ok(onSecondLeg[1] > 0.9, `second leg carries along y: ${onSecondLeg}`);
  const loop = { type: 'guide', curve: [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]], closed: true, along: 1, strength: 0 };
  assert.ok(accelerationAt(loop, [0, 0, -1]).every(Number.isFinite));
  assert.notDeepEqual(accelerationAt({ ...loop, closed: false }, [0.7, 0, -0.7]), accelerationAt(loop, [0.7, 0, -0.7]), 'closing adds the last segment');
});

test('texture gradient flows downhill of the seeded noise and curl has no divergence', () => {
  const scale = 0.5;
  const point = [1.3, 0.7, 2.1];
  const lattice = point.map(value => value * scale);
  const step = 1e-4;
  const slope = axis => {
    const ahead = [...lattice];
    const behind = [...lattice];
    ahead[axis] += step;
    behind[axis] -= step;
    return (valueNoise(9, ...ahead, 0) - valueNoise(9, ...behind, 0)) / (2 * step);
  };
  const flow = accelerationAt({ type: 'texture', mode: 'gradient', strength: 2, scale, seed: 9 }, point);
  for (let axis = 0; axis < 3; axis++) near(flow[axis], -2 * slope(axis), 5e-3, `axis ${axis}`);

  const curl = { type: 'texture', mode: 'curl', strength: 1, scale: 0.5, seed: 4 };
  const probe = 1e-3;
  let largest = 0;
  let largestDivergence = 0;
  for (const place of [[0.3, 0.2, 0.1], [1.1, 0.4, 0.8], [0.7, 1.3, 0.5]]) {
    let divergence = 0;
    for (let axis = 0; axis < 3; axis++) {
      const ahead = [...place];
      const behind = [...place];
      ahead[axis] += probe;
      behind[axis] -= probe;
      divergence += (accelerationAt(curl, ahead)[axis] - accelerationAt(curl, behind)[axis]) / (2 * probe);
    }
    largestDivergence = Math.max(largestDivergence, Math.abs(divergence));
    largest = Math.max(largest, Math.hypot(...accelerationAt(curl, place)));
  }
  assert.ok(largest > 0.1, 'the curl field is not flat');
  assert.ok(largestDivergence < 1e-3, `divergence ${largestDivergence} stays near zero beside field size ${largest}`);
});

test('texture is deterministic, depends on seed and scroll, and stays finite', () => {
  const base = { type: 'texture', mode: 'curl', strength: 3, scale: 0.8, seed: 5 };
  const here = accelerationAt(base, [0.3, 0.4, 0.5]);
  assert.deepEqual(accelerationAt(base, [0.3, 0.4, 0.5]), here);
  assert.notDeepEqual(accelerationAt({ ...base, seed: 6 }, [0.3, 0.4, 0.5]), here);
  assert.deepEqual(accelerationAt(base, [0.3, 0.4, 0.5], [0, 0, 0], 2), here, 'no scroll without a rate');
  assert.notDeepEqual(accelerationAt({ ...base, rate: 1 }, [0.3, 0.4, 0.5], [0, 0, 0], 2), here);
  for (const place of [[0, 0, 0], [1e6, -1e6, 1e6], [-3.5, 2, 9]]) {
    for (const mode of ['gradient', 'curl']) assert.ok(accelerationAt({ ...base, mode }, place).every(Number.isFinite));
  }
});

test('falloff and radius shape the new fields like the older ones', () => {
  const spring = { type: 'harmonic', stiffness: 1, falloff: 1, radius: 5 };
  near(accelerationAt(spring, [2, 0, 0])[0], -2 / 3, 1e-12);
  assert.deepEqual(plain(accelerationAt(spring, [6, 0, 0])), [0, 0, 0]);
  const charge = { type: 'charge', strength: 1, softening: 0.001, falloff: 1, radius: 3 };
  near(accelerationAt(charge, [2, 0, 0])[0], -1 / 4 / 3, 1e-4);
  assert.deepEqual(plain(accelerationAt(charge, [4, 0, 0])), [0, 0, 0]);
  assert.deepEqual(plain(accelerationAt({ type: 'texture', mode: 'gradient', scale: 0.5, radius: 1 }, [3, 0, 0])), [0, 0, 0]);
});

// Radial push of the 12-6 potential, 2 x^13 - x^7 with x = size / distance, distance held at 0.8 * size (#3752).
const LENNARD_JONES_AT_CLAMP = 31.61141648888588;

test('lennardJones is zero at its equilibrium, repels inside it and attracts outside it', () => {
  const field = { type: 'lennardJones', size: 1 };
  near(accelerationAt(field, [2 ** (1 / 6), 0, 0])[0], 0, 1e-12, 'equilibrium at size * 2^(1/6)');
  assert.deepEqual(plain(accelerationAt(field, [1, 0, 0])), [1, 0, 0], 'at distance size the push is strength, outward');
  near(accelerationAt(field, [1.5, 0, 0])[0], -0.0482512012935898, 1e-12, 'attracts toward the origin');
  near(accelerationAt(field, [0, -3, 0])[1], 0.0004559929198788449, 1e-12, 'pulls up toward the origin from below');
  const diagonal = accelerationAt(field, [0.6, 0.8, 0]);
  near(diagonal[0] / diagonal[1], 0.75, 1e-12, 'acts along the line to the origin');
});

test('lennardJones stays finite and bounded at and near distance zero', () => {
  const field = { type: 'lennardJones', size: 1, strength: 1000 };
  assert.deepEqual(plain(accelerationAt(field, [0, 0, 0])), [0, 0, 0]);
  assert.deepEqual(plain(accelerationAt(field, [1e-15, 0, 0])), [0, 0, 0], 'no direction below a trillionth of a metre');
  for (const distance of [1e-9, 1e-3, 0.1, 0.8]) {
    near(accelerationAt(field, [distance, 0, 0])[0], 1000 * LENNARD_JONES_AT_CLAMP, 1e-6, `distance ${distance}`);
  }
  assert.ok(accelerationAt(field, [1e-200, 1e-200, 0]).every(Number.isFinite));
});

test('lennardJones reads size, strength sign, position, falloff and radius', () => {
  near(accelerationAt({ type: 'lennardJones', size: 2 }, [2, 0, 0])[0], 1, 1e-12, 'size scales the distances');
  near(accelerationAt({ type: 'lennardJones', size: 1, strength: -2 }, [1, 0, 0])[0], -2, 1e-12, 'a negative strength flips it');
  near(accelerationAt({ type: 'lennardJones', size: 1, position: [1, 1, 1] }, [2, 1, 1])[0], 1, 1e-12, 'position moves the centre');
  near(accelerationAt({ type: 'lennardJones', size: 1, falloff: 1 }, [1, 0, 0])[0], 0.5, 1e-12, 'falloff 1 halves it at one metre');
  const cut = { type: 'lennardJones', size: 1, radius: 2 };
  near(accelerationAt(cut, [2, 0, 0])[0], 2 * (1 / 2) ** 13 - (1 / 2) ** 7, 1e-12);
  assert.deepEqual(plain(accelerationAt(cut, [2.5, 0, 0])), [0, 0, 0], 'nothing beyond the radius');
  assert.deepEqual(plain(accelerationAt({ type: 'lennardJones', size: 1 }, [0.5, 0, 0]).map(Math.sign)), [1, 0, 0]);
});

test('lennardJones with some drag settles a particle on its equilibrium shell', () => {
  const limit = 2 ** (1 / 6);
  const fields = normalizeForceFields([{ type: 'lennardJones', size: 1, strength: 4 }, { type: 'drag', strength: 3 }], 'Force fields', { stepSeconds: 1 / 120 });
  const position = [1.05, 0, 0];
  const velocity = [0, 0, 0];
  const acceleration = [0, 0, 0];
  let closest = Infinity;
  for (let step = 0; step < 4800; step++) {
    evaluateForceFields(fields, position, velocity, 0, acceleration);
    velocity[0] += acceleration[0] / 120;
    position[0] += velocity[0] / 120;
    closest = Math.min(closest, position[0]);
  }
  assert.ok(closest > 0.8, `never crosses the clamp: ${closest}`);
  near(position[0], limit, 1e-3, 'settles on the equilibrium shell');
});

test('every new error says what to pass', () => {
  const bad = (field, pattern) => assert.throws(() => normalizeForceFields([field]), pattern);
  bad({ type: 'harmonic', restLength: -1 }, /restLength \(metres\) must be a number from 0 to 100/);
  bad({ type: 'harmonic', stiffness: 'stiff' }, /stiffness .*must be a number/);
  bad({ type: 'charge', softening: 0 }, /softening must be a number from 0.001 to 100/);
  bad({ type: 'guide' }, /curve must be a list of 2 to 128 points, each \[x, y, z\]/);
  bad({ type: 'guide', curve: [[0, 0, 0]] }, /curve must be a list of 2 to 128 points/);
  bad({ type: 'guide', curve: [[0, 0, 0], [1, 0]] }, /curve point 2 must be \[x, y, z\]/);
  bad({ type: 'guide', curve: [[0, 0, 0], [1, 0, NaN]] }, /curve point 2 must be a number/);
  bad({ type: 'guide', curve: Array.from({ length: 129 }, () => [0, 0, 0]) }, /2 to 128 points/);
  bad({ type: 'guide', curve: STRAIGHT_LINE, closed: 'yes' }, /closed must be true or false/);
  bad({ type: 'guide', curve: STRAIGHT_LINE, along: 2000 }, /along must be a number from -1000 to 1000/);
  bad({ type: 'guide', curve: STRAIGHT_LINE, swirl: Infinity }, /swirl must be a number/);
  bad({ type: 'texture', mode: 'noise' }, /mode must be one of gradient, curl/);
  bad({ type: 'texture', scale: 0 }, /scale must be a number from 0.001 to 1000/);
  bad({ type: 'texture', rate: 101 }, /rate must be a number from 0 to 100/);
  bad({ type: 'lennardJones', size: 0 }, /size \(metres\) must be a number from 0.001 to 100/);
  bad({ type: 'lennardJones', size: 101 }, /size \(metres\) must be a number from 0.001 to 100/);
  bad({ type: 'lennardJones', strength: 1001 }, /strength must be a number from -1000 to 1000/);
  bad({ type: 'gravity' }, /type must be one of wind, turbulence, vortex, drag, magnet, harmonic, charge, lennardJones, guide, texture/);
  assert.equal(isTimeVarying(normalizeForceFields([{ type: 'texture', rate: 0 }])[0]), false);
  assert.equal(isTimeVarying(normalizeForceFields([{ type: 'texture', rate: 1 }])[0]), true);
});

test('a particle run with every new field gives the same bytes twice', () => {
  const fields = [
    { type: 'harmonic', stiffness: 3, damping: 0.5, position: [0, 1, 0] },
    { type: 'charge', strength: 2, position: [1, 0, 0] },
    { type: 'guide', curve: [[-2, 0, 0], [0, 1, 1], [2, 0, 0]], strength: 4, along: 1, swirl: 1 },
    { type: 'texture', mode: 'curl', strength: 2, rate: 0.5, seed: 8 },
  ];
  const run = list => Float64Array.from([0.3, 1, 2.2].flatMap(time => Array.from(particleAt(time, { origin: [0.5, 0.5, 0], launchVelocity: [1, 2, 0], fields: list }))));
  const first = run(fields);
  assert.ok(first.every(Number.isFinite));
  assert.ok(Buffer.from(first.buffer).equals(Buffer.from(run(fields).buffer)));
  assert.ok(!Buffer.from(first.buffer).equals(Buffer.from(run([]).buffer)), 'the fields change the path');
});

function sceneWithFields(particleFields, clothFields) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'speck', type: 'box', bevel: 0 }, { id: 'sheet', type: 'grid', segments: 6 }],
    materials: [{ id: 'paint', color: [1, 1, 1], doubleSided: true }],
    nodes: [
      { id: 'sparks', geometry: 'speck', material: 'paint' },
      { id: 'flag', geometry: 'sheet', material: 'paint', translation: [0, 2, 0] },
    ],
    particles: { gravity: [0, 0, 0], fields: particleFields, systems: [{ node: 'sparks', seed: 2, count: 20, lifetime: 3, speed: 1, size: 0.05 }] },
    cloth: { duration: 1, fields: clothFields, sheets: [{ node: 'flag', pin: ['top'] }] },
  };
}

function positionsOf(scene, name) {
  return Array.from(scene.parts.find(part => part.name === name).geometry.positions);
}

test('a recipe takes the new types for particles and cloth and repeats frame for frame', () => {
  const fields = [
    { type: 'harmonic', stiffness: 4, position: [0, 2, 0] },
    { type: 'guide', curve: [[-1, 0, 0], [1, 2, 0]], strength: 2, along: 1 },
    { type: 'texture', mode: 'curl', strength: 3, rate: 1 },
  ];
  const first = createAgentScene(sceneWithFields(fields, fields));
  const second = createAgentScene(sceneWithFields(fields, fields));
  const still = createAgentScene(sceneWithFields([], []));
  for (const scene of [first, second, still]) scene.sampleMotion(0.9);
  for (const name of ['sparks', 'flag']) {
    assert.notDeepEqual(positionsOf(first, name), positionsOf(still, name), `${name} is moved`);
    assert.deepEqual(positionsOf(second, name), positionsOf(first, name), `${name} repeats`);
    assert.ok(positionsOf(first, name).every(Number.isFinite));
  }
  assert.throws(() => createAgentScene(sceneWithFields([{ type: 'guide' }], [])), /curve must be a list/);
});

test('hair leans under a spring and moves over time under a scrolling pattern', () => {
  const recipe = fields => ({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [{ id: 'head', geometry: 'head', material: 'fur' }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    particles: { fields, systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: 30, length: 0.2, segments: 4 }] },
  });
  const calm = createAgentScene(recipe([]));
  const pulled = createAgentScene(recipe([{ type: 'harmonic', stiffness: 20, position: [3, 0, 0] }]));
  const moving = createAgentScene(recipe([{ type: 'texture', mode: 'curl', strength: 40, rate: 1 }]));
  assert.notDeepEqual(positionsOf(pulled, 'fur'), positionsOf(calm, 'fur'));
  moving.sampleMotion(0);
  const early = positionsOf(moving, 'fur');
  moving.sampleMotion(1.3);
  assert.notDeepEqual(positionsOf(moving, 'fur'), early, 'a scrolling pattern moves the strands over time');
});
