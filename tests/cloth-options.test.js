import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bakeCloth, createCloth } from '../src/cloth.js';
import { createMeshCollider, MESH_COLLIDER_LIMITS } from '../src/cloth-options.js';
import { closestPointOnTriangle } from '../src/triangle-math.js';
import { signedVolume } from '../src/soft-body.js';

function flatSheet(side, spacing, height, centerX = 0, centerZ = 0) {
  const positions = new Float64Array(side * side * 3);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      positions.set([centerX + (column - (side - 1) / 2) * spacing, height, centerZ + (row - (side - 1) / 2) * spacing], (row * side + column) * 3);
    }
  }
  const triangles = [];
  for (let row = 0; row < side - 1; row++) {
    for (let column = 0; column < side - 1; column++) {
      const corner = row * side + column;
      triangles.push(corner, corner + side, corner + 1, corner + 1, corner + side, corner + side + 1);
    }
  }
  return { positions, triangles: Uint32Array.from(triangles) };
}

// A UV sphere, counterclockwise seen from outside.
function sphereMesh(radius, segments, rings) {
  const positions = [0, radius, 0];
  for (let ring = 1; ring < rings; ring++) {
    const polar = Math.PI * ring / rings;
    for (let segment = 0; segment < segments; segment++) {
      const azimuth = 2 * Math.PI * segment / segments;
      positions.push(radius * Math.sin(polar) * Math.cos(azimuth), radius * Math.cos(polar), radius * Math.sin(polar) * Math.sin(azimuth));
    }
  }
  positions.push(0, -radius, 0);
  const bottom = positions.length / 3 - 1;
  const triangles = [];
  const at = (ring, segment) => 1 + (ring - 1) * segments + (segment % segments);
  for (let segment = 0; segment < segments; segment++) {
    triangles.push(0, at(1, segment + 1), at(1, segment));
    triangles.push(bottom, at(rings - 1, segment), at(rings - 1, segment + 1));
  }
  for (let ring = 1; ring < rings - 1; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      triangles.push(at(ring, segment), at(ring, segment + 1), at(ring + 1, segment));
      triangles.push(at(ring, segment + 1), at(ring + 1, segment + 1), at(ring + 1, segment));
    }
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}

// A closed cube of `cells` by `cells` squares a side, with shared vertices and outward faces.
function cubeCloth(size, cells) {
  const index = new Map();
  const positions = [];
  const vertex = (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (!index.has(key)) {
      index.set(key, positions.length / 3);
      positions.push((x / cells - 0.5) * size, (y / cells - 0.5) * size + 1, (z / cells - 0.5) * size);
    }
    return index.get(key);
  };
  const triangles = [];
  const faces = [
    (u, v) => [cells, u, v], (u, v) => [0, v, u],
    (u, v) => [v, cells, u], (u, v) => [u, 0, v],
    (u, v) => [u, v, cells], (u, v) => [v, u, 0],
  ];
  for (const face of faces) {
    for (let u = 0; u < cells; u++) {
      for (let v = 0; v < cells; v++) {
        const [first, second, third, fourth] = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]].map(([x, y]) => vertex(...face(x, y)));
        triangles.push(first, second, third, first, third, fourth);
      }
    }
  }
  const outward = Uint32Array.from(triangles);
  if (signedVolume(Float64Array.from(positions), outward) < 0) {
    for (let triangle = 0; triangle < outward.length; triangle += 3) {
      [outward[triangle + 1], outward[triangle + 2]] = [outward[triangle + 2], outward[triangle + 1]];
    }
  }
  return { positions: Float64Array.from(positions), triangles: outward };
}

function stepMany(cloth, steps) {
  for (let step = 0; step < steps; step++) cloth.step(1 / 60);
}

function distanceToMesh(point, collider) {
  const nearest = [0, 0, 0];
  let best = Infinity;
  for (const view of collider.views) {
    closestPointOnTriangle(point, view, nearest);
    best = Math.min(best, Math.hypot(point[0] - nearest[0], point[1] - nearest[1], point[2] - nearest[2]));
  }
  return best;
}

test('cloth dropped on a sphere mesh ends with every particle outside the mesh', () => {
  const ball = sphereMesh(0.5, 16, 10);
  const collider = createMeshCollider(ball.positions, ball.triangles);
  const sheet = flatSheet(9, 0.2, 0.9);
  const cloth = createCloth(sheet.positions, sheet.triangles, { colliders: [collider], thickness: 0.02, damping: 1 });
  stepMany(cloth, 90);
  let resting = 0;
  for (let particle = 0; particle < cloth.particleCount; particle++) {
    const point = [...cloth.positions.subarray(particle * 3, particle * 3 + 3)];
    assert.ok(point.every(Number.isFinite));
    assert.ok(Math.hypot(...point.map((value, axis) => value - [0, 0, 0][axis])) > 0.5 * Math.cos(Math.PI / 16) - 1e-3, `particle ${particle} is inside the mesh`);
    const distance = distanceToMesh(point, collider);
    assert.ok(distance >= 0.02 - 1e-4, `particle ${particle} is ${distance} from the mesh; the thickness is 0.02`);
    if (distance < 0.03) resting++;
  }
  assert.ok(resting >= 5, `${resting} particles rest on the mesh; the cloth should drape over it`);
});

test('a mesh collider margin keeps the cloth further out', () => {
  const ball = sphereMesh(0.5, 16, 10);
  const sheet = flatSheet(7, 0.2, 0.7);
  const lowest = margin => {
    const collider = createMeshCollider(ball.positions, ball.triangles, { margin });
    const cloth = createCloth(sheet.positions, sheet.triangles, { colliders: [collider], thickness: 0.01 });
    stepMany(cloth, 60);
    return Math.min(...Array.from({ length: cloth.particleCount }, (_, particle) => distanceToMesh([...cloth.positions.subarray(particle * 3, particle * 3 + 3)], collider)));
  };
  assert.ok(lowest(0.05) >= 0.06 - 1e-4);
  assert.ok(lowest(0) < 0.05);
});

test('sewn pairs end closer than a small tolerance', () => {
  const left = flatSheet(4, 0.1, 1, -0.3, 0);
  const right = flatSheet(4, 0.1, 1, 0.3, 0);
  const positions = new Float64Array([...left.positions, ...right.positions]);
  const triangles = Uint32Array.from([...left.triangles, ...Array.from(right.triangles, index => index + 16)]);
  const pairs = [];
  for (let row = 0; row < 4; row++) pairs.push([row * 4 + 3, 16 + row * 4]);
  const gapBefore = Math.hypot(positions[pairs[0][0] * 3] - positions[pairs[0][1] * 3]);
  const cloth = createCloth(positions, triangles, { gravity: [0, 0, 0], sewing: { pairs, steps: 30, stiffness: 1 } });
  stepMany(cloth, 120);
  for (const [first, second] of pairs) {
    const gap = Math.hypot(...[0, 1, 2].map(axis => cloth.positions[first * 3 + axis] - cloth.positions[second * 3 + axis]));
    assert.ok(gap < 0.01, `pair ${first}, ${second} is ${gap} apart`);
  }
  assert.ok(gapBefore > 0.25);
});

test('a seam stays at its starting length until the steps run out, then closes', () => {
  const sheet = flatSheet(2, 1, 1);
  const cloth = createCloth(sheet.positions, sheet.triangles, { gravity: [0, 0, 0], stiffness: 0, bend: 0, sewing: { pairs: [[0, 1]], steps: 60, stiffness: 1 } });
  const gap = () => Math.hypot(...[0, 1, 2].map(axis => cloth.positions[axis] - cloth.positions[3 + axis]));
  stepMany(cloth, 30);
  assert.ok(gap() > 0.4 && gap() < 0.6, `halfway the seam is ${gap()}`);
  stepMany(cloth, 40);
  assert.ok(gap() < 0.01);
});

test('a closed cube cloth under pressure gains volume and stays finite', () => {
  const cube = cubeCloth(0.5, 4);
  const run = softBody => {
    const cloth = createCloth(cube.positions, cube.triangles, { gravity: [0, 0, 0], softBody, stiffness: 0.5, bend: 0 });
    stepMany(cloth, 60);
    assert.ok(cloth.positions.every(Number.isFinite));
    return signedVolume(Float64Array.from(cloth.positions), cube.triangles);
  };
  const flat = run(undefined);
  const inflated = run({ shape: 0, pressure: 1.5 });
  assert.ok(inflated > flat * 1.2, `pressure volume ${inflated}, without ${flat}`);
});

test('a pin of weight 0.5 sits between a free particle and a hard pin', () => {
  const sheet = flatSheet(2, 0.2, 1);
  const hangAfter = weight => {
    const options = { pinned: [0], pinWeights: weight === null ? undefined : [weight, 1, 1, 1] };
    const cloth = createCloth(sheet.positions, sheet.triangles, options);
    stepMany(cloth, 30);
    return cloth.positions[1];
  };
  const hard = hangAfter(null);
  const full = hangAfter(1);
  const half = hangAfter(0.5);
  const free = hangAfter(0);
  assert.equal(full, hard, 'weight 1 is the hard pin');
  assert.ok(half < hard && half > free, `hard ${hard}, half ${half}, free ${free}`);
});

test('without the new options the baked frames match main byte for byte', () => {
  const sheet = flatSheet(6, 0.2, 1);
  const bake = bakeCloth(sheet.positions, sheet.triangles, { pinned: [0, 5], frameCount: 30, framesPerSecond: 60, colliders: [{ kind: 'ball', center: [0, 0.4, 0], radius: 0.3 }] });
  assert.equal(createHash('sha256').update(Buffer.from(bake.frames.buffer)).digest('hex'), 'a93a307ef3e2e298923a6b3fc311cb66d8a9e87c2a01dc3a62ebfc8d11014505');
});

test('the same input bakes the same bytes with every new option', () => {
  const ball = sphereMesh(0.3, 12, 8);
  const sheet = flatSheet(6, 0.2, 0.6);
  const options = () => ({ pinned: [0], pinWeights: new Array(36).fill(0.5), sewing: { pairs: [[5, 30]], steps: 20 }, colliders: [createMeshCollider(ball.positions, ball.triangles)], frameCount: 20 });
  const bakeOnce = () => Buffer.from(bakeCloth(sheet.positions, sheet.triangles, options()).frames.buffer);
  assert.deepEqual(bakeOnce(), bakeOnce());
});

test('bad input names what to pass', () => {
  const sheet = flatSheet(3, 0.2, 1);
  const make = options => () => createCloth(sheet.positions, sheet.triangles, options);
  assert.throws(make({ pinWeights: [1, 1] }), /pinWeights has 2 numbers; pass one 0 to 1 weight per particle \(9\)/);
  assert.throws(make({ pinWeights: new Array(9).fill(1.5) }), /pinWeights must all be between 0 and 1; particle 0 has 1.5/);
  assert.throws(make({ sewing: { pairs: [], steps: 5 } }), /sewing.pairs must be a list of 1 to 5000/);
  assert.throws(make({ sewing: { pairs: [[0, 99]], steps: 5 } }), /sewing pair 0 uses particle 99; the sheet has 9/);
  assert.throws(make({ sewing: { pairs: [[2, 2]], steps: 5 } }), /joins particle 2 to itself/);
  assert.throws(make({ sewing: { pairs: [[0, 1]], steps: 0 } }), /sewing.steps must be a whole number of steps/);
  assert.throws(make({ sewing: { pairs: [[0, 1]], steps: 5, stiffness: 2 } }), /sewing.stiffness must be above 0/);
  assert.throws(() => createCloth(sheet.positions, sheet.triangles, { colliders: [{ kind: 'mesh' }] }).step(1 / 60), /must come from createMeshCollider/);
});

test('a mesh collider checks its triangles, indices and margin', () => {
  const ball = sphereMesh(0.5, 8, 6);
  const tooMany = new Uint32Array((MESH_COLLIDER_LIMITS.maxTriangles + 1) * 3);
  assert.throws(() => createMeshCollider(ball.positions, tooMany), /has 20001 triangles; the limit is 20000\. Pass a coarser mesh/);
  assert.throws(() => createMeshCollider(ball.positions, Uint32Array.from([0, 1, 999])), /triangle 0 uses vertex 999; the mesh has 42\. Pass whole vertex numbers/);
  assert.throws(() => createMeshCollider(ball.positions, Uint32Array.from([0, 1])), /at least one triangle and 3 indices/);
  assert.throws(() => createMeshCollider(ball.positions, ball.triangles, { margin: -1 }), /margin must be a number from 0 to 1 metre/);
});

// Counterclockwise box seen from outside.
function boxMesh(minimum, maximum) {
  const [x0, y0, z0] = minimum;
  const [x1, y1, z1] = maximum;
  return {
    positions: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
    triangles: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
  };
}

function mergeMeshes(...meshes) {
  const positions = [];
  const triangles = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    positions.push(...mesh.positions);
    triangles.push(...mesh.triangles.map(index => index + base));
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}

function squareSheet(side, size, height, zShift = 0) {
  const sheet = flatSheet(side, size / (side - 1), height);
  for (let particle = 0; particle < side * side; particle++) sheet.positions[particle * 3 + 2] += zShift;
  return sheet;
}

test('a fast drop onto a 2 cm slab stays on top, from 3, 5 and 8 metres', () => {
  const slab = boxMesh([-1, -0.02, -1], [1, 0, 1]);
  const collider = createMeshCollider(Float64Array.from(slab.positions), Uint32Array.from(slab.triangles));
  for (const height of [3, 5, 8]) {
    const sheet = squareSheet(7, 1, height);
    const cloth = createCloth(sheet.positions, sheet.triangles, { colliders: [collider], thickness: 0.01 });
    stepMany(cloth, 160);
    const lowest = Math.min(...Array.from({ length: cloth.particleCount }, (_, particle) => cloth.positions[particle * 3 + 1]));
    assert.ok(lowest >= -1e-3, `dropped from ${height} m the lowest particle is at ${lowest}, under the slab top`);
  }
});

test('a sheet resting across the seam of two touching boxes does not move', () => {
  const corner = mergeMeshes(boxMesh([-1, -1, -1], [0, 0, 1]), boxMesh([0, -1, -1], [1, 0, 0]));
  const collider = createMeshCollider(corner.positions, corner.triangles);
  const sheet = squareSheet(10, 0.8, 0.3, -0.45);
  const cloth = createCloth(sheet.positions, sheet.triangles, { colliders: [collider] });
  stepMany(cloth, 240);
  const before = Float32Array.from(cloth.positions);
  stepMany(cloth, 10);
  let largest = 0;
  for (let index = 0; index < before.length; index++) largest = Math.max(largest, Math.abs(cloth.positions[index] - before[index]));
  assert.ok(largest < 1e-4, `the sheet moved ${largest} m in 10 steps at rest`);
});

test('a mesh of 1500 triangles with a 30 by 30 sheet runs fast and bakes the same twice', () => {
  const ball = sphereMesh(0.5, 38, 40);
  assert.ok(ball.triangles.length / 3 >= 1500);
  const sheet = squareSheet(30, 1.6, 0.9);
  const run = () => {
    const cloth = createCloth(sheet.positions, sheet.triangles, { colliders: [createMeshCollider(ball.positions, ball.triangles)], thickness: 0.01 });
    stepMany(cloth, 30);
    return Buffer.from(cloth.positions.buffer.slice(0));
  };
  const started = performance.now();
  const first = run();
  const seconds = (performance.now() - started) / 1000;
  assert.ok(seconds < 4, `30 steps took ${seconds} s`);
  assert.deepEqual(run(), first);
});

test('a sewing pair listed twice, in either order, is refused', () => {
  const sheet = flatSheet(3, 0.2, 1);
  const make = pairs => () => createCloth(sheet.positions, sheet.triangles, { sewing: { pairs, steps: 5 } });
  assert.throws(make([[0, 8], [0, 8]]), /pair 1 repeats particles 0 and 8, in either order; list each pair once/);
  assert.throws(make([[0, 8], [8, 0]]), /pair 1 repeats particles 8 and 0/);
});
