import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadSpringSoftBody, createMeshCollider } from '../src/cloth.js';

const { createSpringSoftBody, SPRING_SOFT_BODY_LIMITS } = await loadSpringSoftBody();
const STEP = 1 / 60;
const GRAVITY = 9.81;

// A chain of `links` springs hanging down from the origin, 0.5 m apart, joined by degenerate triangles.
function chain(links) {
  const positions = new Float64Array((links + 1) * 3);
  const triangles = [];
  for (let vertex = 0; vertex <= links; vertex++) positions.set([0, -0.5 * vertex, 0], vertex * 3);
  for (let link = 0; link < links; link++) triangles.push(link, link + 1, link + 1);
  return { positions, triangles: Uint32Array.from(triangles) };
}

// A cube of `side` vertices a side, `size` metres across, with two triangles on each face of every cell.
function cube(side, size = 1) {
  const positions = [];
  for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) positions.push(x * size / (side - 1), y * size / (side - 1), z * size / (side - 1));
  const at = (x, y, z) => x + y * side + z * side * side;
  const triangles = [];
  const quad = (first, second, third, fourth) => triangles.push(first, second, third, first, third, fourth);
  for (let i = 0; i < side - 1; i++) {
    for (let j = 0; j < side - 1; j++) {
      for (let layer = 0; layer < side; layer++) {
        quad(at(i, j, layer), at(i + 1, j, layer), at(i + 1, j + 1, layer), at(i, j + 1, layer));
        quad(at(layer, i, j), at(layer, i + 1, j), at(layer, i + 1, j + 1), at(layer, i, j + 1));
        quad(at(i, layer, j), at(i + 1, layer, j), at(i + 1, layer, j + 1), at(i, layer, j + 1));
      }
    }
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}

function run(body, steps, frame) {
  for (let index = 0; index < steps; index++) body.step(STEP, frame);
}

test('a hanging chain settles at the extension mass times gravity over stiffness gives', () => {
  const { positions, triangles } = chain(4);
  const stiffness = 500;
  const body = createSpringSoftBody(positions, triangles, { stiffness, damping: 20, pinned: [0], mass: 1 });
  run(body, 600, undefined);
  // Link i from the top carries the (links - i + 1) masses below it: 4 + 3 + 2 + 1 = 10 masses in all.
  const expectedExtension = GRAVITY * 10 / stiffness;
  const bottom = body.positions[4 * 3 + 1];
  assert.ok(Math.abs(-2 - bottom - expectedExtension) < 0.02 * expectedExtension, `bottom at ${bottom}, expected ${-2 - expectedExtension}`);
  const firstLink = body.positions[1] - body.positions[4];
  assert.ok(Math.abs(-0.5 - body.positions[4] - GRAVITY * 4 / stiffness) < 0.002, `first link at ${firstLink}`);
});

test('goal 1 holds the shape, goal 0 falls freely, and the goal pulls toward animated targets', () => {
  const { positions, triangles } = cube(3);
  const held = createSpringSoftBody(positions, triangles, { goal: 1, goalStiffness: 20000, gravity: [0, -GRAVITY, 0] });
  run(held, 120, undefined);
  let worst = 0;
  for (let index = 0; index < positions.length; index++) worst = Math.max(worst, Math.abs(held.positions[index] - positions[index]));
  assert.ok(worst < 0.005, `goal 1 sagged ${worst} m`);
  const free = createSpringSoftBody(positions, triangles, { goal: 0 });
  run(free, 60, undefined);
  const fallen = positions[1] - free.positions[1];
  assert.ok(Math.abs(fallen - 0.5 * GRAVITY) < 0.01 * 0.5 * GRAVITY, `fell ${fallen} m in 1 s`);
  const targets = Float32Array.from(positions, (value, index) => (index % 3 === 0 ? value + 2 : value));
  const dragged = createSpringSoftBody(positions, triangles, { goal: 1, goalStiffness: 20000, gravity: [0, 0, 0], damping: 50, goalDamping: 50 });
  run(dragged, 240, { goalTargets: targets });
  assert.ok(Math.abs(dragged.positions[0] - 2) < 0.01, `x at ${dragged.positions[0]}, wanted 2`);
});

test('goal weights from a vertex group hold only the weighted vertices', () => {
  const { positions, triangles } = chain(2);
  const body = createSpringSoftBody(positions, triangles, { goal: 1, goalStiffness: 20000, goalWeights: [1, 0, 0], stiffness: 100000 });
  run(body, 120, undefined);
  assert.ok(Math.abs(body.positions[1]) < 0.002, `held vertex at ${body.positions[1]}`);
  assert.ok(body.positions[7] < -1, `free vertex at ${body.positions[7]}`);
});

// Two vertices 1 m apart: the first is held, the second is held 1.5 m out for 60 steps and then let go.
function stretchThenRelease(plasticity) {
  const body = createSpringSoftBody(Float64Array.from([0, 0, 0, 1, 0, 0]), [0, 1, 1], {
    plasticity, yield: 0.1, stiffness: 200, damping: 20, gravity: [0, 0, 0], pinned: [0],
  });
  body.pin(1, [1.5, 0, 0]);
  run(body, 60, undefined);
  body.unpin(1);
  run(body, 600, undefined);
  return { length: body.positions[3] - body.positions[0], rest: body.restLengths()[0] };
}

test('plasticity 0 returns to the rest length and plasticity 1 keeps the stretch', () => {
  const elastic = stretchThenRelease(0);
  assert.ok(Math.abs(elastic.length - 1) < 0.001 && elastic.rest === 1, `elastic ended at ${elastic.length}`);
  const plastic = stretchThenRelease(1);
  // The 1.5 m stretch is 0.4 m past the 10 percent yield band of the 1 m spring: it keeps that much of it and no more.
  assert.ok(plastic.length > 1.35 && plastic.length < 1.5, `plastic ended at ${plastic.length}`);
  assert.ok(Math.abs(plastic.rest - plastic.length) < 0.01);
  const partial = stretchThenRelease(0.1);
  assert.ok(partial.length > elastic.length + 0.01 && partial.length < plastic.length - 0.01, `partial ended at ${partial.length}`);
});

test('a compressed spring creeps shorter past the yield band too', () => {
  const body = createSpringSoftBody(Float64Array.from([0, 0, 0, 1, 0, 0]), [0, 1, 1], { plasticity: 1, yield: 0.1, gravity: [0, 0, 0], pinned: [0] });
  body.pin(1, [0.5, 0, 0]);
  run(body, 30, undefined);
  assert.ok(body.restLengths()[0] < 0.6 && body.restLengths()[0] > 0.5);
});

test('a stiff cube at the default step stays finite and its energy never grows', () => {
  const { positions, triangles } = cube(4);
  const start = createSpringSoftBody(positions, triangles, { stiffness: 100000, damping: 0, gravity: [0, 0, 0] });
  start.pin(0, [0.2, 0.2, 0.2]);
  start.unpin(0);
  const initial = start.energy();
  let highest = 0;
  for (let index = 0; index < 600; index++) {
    start.step(STEP);
    highest = Math.max(highest, start.energy());
  }
  assert.ok(start.positions.every(Number.isFinite));
  assert.ok(highest <= initial * 1.001 + 1e-9, `energy rose from ${initial} to ${highest}`);
});

test('a free body falling with no colliders does not gain energy', () => {
  const { positions, triangles } = cube(3);
  const body = createSpringSoftBody(positions, triangles, { stiffness: 3000, bendStiffness: 1000, damping: 2 });
  body.step(STEP);
  const initial = body.energy();
  for (let index = 0; index < 600; index++) {
    body.step(STEP);
    assert.ok(body.energy() <= initial * 1.001 + 0.01, `energy ${body.energy()} above ${initial} at step ${index}`);
  }
});

test('a floor collider stops the fall and keeps the body above it', () => {
  const { positions, triangles } = cube(3, 0.5);
  const lifted = Float64Array.from(positions, (value, index) => (index % 3 === 1 ? value + 1 : value));
  const floor = { kind: 'box', center: [0, -0.5, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], halfExtents: [20, 0.5, 20] };
  const body = createSpringSoftBody(lifted, triangles, { stiffness: 3000, damping: 20, colliders: [floor], thickness: 0.01 });
  run(body, 300, undefined);
  let lowest = Infinity;
  let highest = -Infinity;
  for (let vertex = 0; vertex < body.vertexCount; vertex++) {
    lowest = Math.min(lowest, body.positions[vertex * 3 + 1]);
    highest = Math.max(highest, body.positions[vertex * 3 + 1]);
  }
  assert.ok(lowest > -0.001, `lowest vertex at ${lowest}`);
  assert.ok(lowest < 0.03 && highest < 0.6, `resting between ${lowest} and ${highest}`);
  const mesh = createMeshCollider(Float64Array.from([-5, 0, -5, 5, 0, -5, 0, 0, 5]), Uint32Array.from([0, 2, 1]));
  const onMesh = createSpringSoftBody(lifted, triangles, { stiffness: 3000, damping: 20, colliders: [mesh] });
  run(onMesh, 300, undefined);
  assert.ok(onMesh.positions[1] > -0.01);
});

test('the same input gives the same bytes and inputs are not changed', () => {
  const { positions, triangles } = cube(3);
  const snapshot = Float64Array.from(positions);
  const trianglesSnapshot = Uint32Array.from(triangles);
  const floor = { kind: 'box', center: [0, -0.5, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], halfExtents: [20, 0.5, 20] };
  const digest = () => {
    const body = createSpringSoftBody(positions, triangles, {
      stiffness: 2000, bendStiffness: 500, goal: 0.3, plasticity: 0.5, yield: 0.02, colliders: [floor], pinned: [26],
    });
    run(body, 120, undefined);
    return createHash('sha256').update(Buffer.from(body.positions.buffer)).update(Buffer.from(body.restLengths().buffer)).digest('hex');
  };
  assert.equal(digest(), digest());
  assert.deepEqual(positions, snapshot);
  assert.deepEqual(triangles, trianglesSnapshot);
});

test('edge and bending springs are built from the mesh', () => {
  const { positions, triangles } = cube(3);
  const plain = createSpringSoftBody(positions, triangles, {});
  const bending = createSpringSoftBody(positions, triangles, { bendStiffness: 10 });
  assert.equal(plain.springCount, 90);
  assert.equal(plain.bendSpringCount, 0);
  assert.ok(bending.bendSpringCount > 0);
  assert.equal(bending.springCount, plain.springCount + bending.bendSpringCount);
  const quad = createSpringSoftBody(Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), [0, 1, 2, 0, 2, 3], { bendStiffness: 10 });
  assert.equal(quad.springCount, 5 + 1);
  assert.ok(Math.abs(quad.restLengths()[5] - Math.SQRT2) < 1e-6);
});

test('per-vertex mass changes the sag of a hanging chain', () => {
  const { positions, triangles } = chain(2);
  const light = createSpringSoftBody(positions, triangles, { stiffness: 500, damping: 20, pinned: [0] });
  const heavy = createSpringSoftBody(positions, triangles, { stiffness: 500, damping: 20, pinned: [0], masses: [1, 1, 4] });
  run(light, 600, undefined);
  run(heavy, 600, undefined);
  assert.ok(Math.abs(light.positions[7] - (-1 - GRAVITY * 3 / 500)) < 0.005);
  // Top link carries 1 + 4 masses, bottom link carries 4: 9.81 * (5 + 4) / 500 below the 1 m rest.
  assert.ok(Math.abs(heavy.positions[7] - (-1 - GRAVITY * 9 / 500)) < 0.005, `heavy bottom at ${heavy.positions[7]}`);
  assert.ok(heavy.positions[7] < light.positions[7] - 0.05);
});

test('bounds name the limit and what to pass', () => {
  const { positions, triangles } = chain(2);
  assert.throws(() => createSpringSoftBody(new Float64Array(3 * (SPRING_SOFT_BODY_LIMITS.maxVertices + 1)), []), /limit is 5000.*coarser mesh/);
  assert.throws(() => createSpringSoftBody(positions, [0, 1, 9]), /vertex 9.*3 vertices/);
  assert.throws(() => createSpringSoftBody(positions, triangles, { stiffness: -1 }), /stiffness must be a number from 0 to/);
  assert.throws(() => createSpringSoftBody(positions, triangles, { goal: 2 }), /goal must be a number from 0 to 1/);
  assert.throws(() => createSpringSoftBody(positions, triangles, { goalWeights: [1] }), /goalWeights needs one number per vertex \(3\)/);
  assert.throws(() => createSpringSoftBody(positions, triangles, { colliders: [{ kind: 'cone' }] }), /collider kind must be one of ball, capsule, box, mesh/);
  assert.throws(() => createSpringSoftBody(positions, triangles, { pinned: [7] }), /pinned vertex 7/);
  const body = createSpringSoftBody(positions, triangles, {});
  assert.throws(() => body.step(2), /deltaSeconds must be a number from 0 to 1/);
  assert.throws(() => body.step(STEP, { goalTargets: [0] }), /goalTargets needs 9 finite numbers/);
  const crowded = [];
  for (let vertex = 0; vertex < 3000; vertex++) for (let reach = 2; reach < 26; reach++) crowded.push(vertex, (vertex + 1) % 3000, (vertex + reach) % 3000);
  assert.throws(() => createSpringSoftBody(new Float64Array(9000), crowded, {}), /springs; the limit is 60000.*coarser mesh/);
});

test('2000 vertices for 120 steps finish within the time bound', () => {
  const side = 45;
  const positions = new Float64Array(side * side * 3);
  const triangles = [];
  for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) positions.set([column * 0.05, 1, row * 0.05], (row * side + column) * 3);
  for (let row = 0; row < side - 1; row++) {
    for (let column = 0; column < side - 1; column++) {
      const corner = row * side + column;
      triangles.push(corner, corner + side, corner + 1, corner + 1, corner + side, corner + side + 1);
    }
  }
  const body = createSpringSoftBody(positions, triangles, { bendStiffness: 100, colliders: [{ kind: 'box', center: [0, -0.5, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], halfExtents: [20, 0.5, 20] }] });
  const started = performance.now();
  run(body, 120, undefined);
  const milliseconds = performance.now() - started;
  assert.ok(body.vertexCount >= 2000);
  assert.ok(milliseconds < TIME_BOUND_MS, `${milliseconds} ms`);
});

// Measured about 1.3 s on a quiet laptop; CI runs 15 to 40 times slower.
const TIME_BOUND_MS = 60000;

test('energy counts the spring stretch and the goal distance in joules', () => {
  const { positions, triangles } = chain(1);
  const stretched = createSpringSoftBody(positions, triangles, { stiffness: 100, gravity: [0, 0, 0], pinned: [0] });
  stretched.pin(1, [0, -0.5 - 0.2, 0]);
  stretched.step(1e-6);
  assert.ok(Math.abs(stretched.energy() - 0.5 * 100 * 0.2 ** 2) < 1e-6);
  const pulled = createSpringSoftBody(positions, triangles, { goal: 1, goalStiffness: 100, gravity: [0, 0, 0] });
  pulled.step(1e-6, { goalTargets: Float32Array.from(positions, (value, index) => (index % 3 === 0 ? value + 3 : value)) });
  assert.ok(Math.abs(pulled.energy() - 2 * 0.5 * 100 * 9) < 1);
});
