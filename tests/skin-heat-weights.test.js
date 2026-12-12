import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mat4 } from 'gl-matrix';
import { loadHeatSkinWeights } from '../src/mesh.js';
import { computeSkinWeights } from '../src/rig.js';

const { computeHeatSkinWeights } = await loadHeatSkinWeights();
const SIDES = 8;

// An open prism along x: its side faces are exact rectangles, so the cotangent weights do not depend on which diagonal splits a quad.
function buildTube({ ringXs, radius = 0.1, centerY = 0, sides = SIDES }) {
  const positions = [];
  ringXs.forEach(x => {
    for (let side = 0; side < sides; side++) {
      const angle = (side / sides) * Math.PI * 2;
      positions.push(x, centerY + radius * Math.cos(angle), radius * Math.sin(angle));
    }
  });
  const indices = [];
  for (let ring = 0; ring + 1 < ringXs.length; ring++) {
    for (let side = 0; side < sides; side++) {
      const next = (side + 1) % sides;
      const rowSide = ring * sides + side;
      const rowNext = ring * sides + next;
      const nextRowSide = (ring + 1) * sides + side;
      const nextRowNext = (ring + 1) * sides + next;
      indices.push(rowSide, rowNext, nextRowSide, rowNext, nextRowNext, nextRowSide);
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function weightOf(result, vertex, bone) {
  let total = 0;
  for (let slot = 0; slot < 4; slot++) {
    if (result.indices[vertex * 4 + slot] === bone) total += result.weights[vertex * 4 + slot];
  }
  return total;
}

function mergeMeshes(first, second) {
  const offset = first.positions.length / 3;
  return {
    positions: Float64Array.from([...first.positions, ...second.positions]),
    indices: Uint32Array.from([...first.indices, ...Array.from(second.indices, index => index + offset)]),
  };
}

function buildBox(half) {
  const positions = [];
  for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [-half, half]) positions.push(x, y, z);
  // vertex = x * 4 + y * 2 + z with each bit 0 for -half and 1 for +half
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const indices = quads.flatMap(([first, second, third, fourth]) => [first, second, third, first, third, fourth]);
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

const RING_XS = [0.125, 0.375, 0.625, 0.875, 1.125, 1.375, 1.625, 1.875];
const TWO_BONES = [
  { head: [0, 0, 0], tail: [1, 0, 0] },
  { head: [1, 0, 0], tail: [2, 0, 0] },
];

test('a tube with two bones end to end weights from one bone to the other, summing to 1 and mirror symmetric', () => {
  const tube = buildTube({ ringXs: RING_XS });
  // minWeight 0 keeps the small tail weights, so the fall along the axis is visible on every ring.
  const result = computeHeatSkinWeights(tube, TWO_BONES, { minWeight: 0 });
  const first = RING_XS.map((_, ring) => weightOf(result, ring * SIDES, 0));
  for (let ring = 0; ring + 1 < RING_XS.length; ring++) {
    assert.ok(first[ring] > first[ring + 1], `bone 0 weight must fall along the axis: ring ${ring} ${first[ring]} then ${first[ring + 1]}`);
  }
  assert.ok(first[0] > 0.9 && first[7] < 0.1, `ends belong to their own bone: ${first[0]}, ${first[7]}`);
  for (let vertex = 0; vertex < tube.positions.length / 3; vertex++) {
    const total = weightOf(result, vertex, 0) + weightOf(result, vertex, 1);
    assert.ok(Math.abs(total - 1) < 1e-5, `vertex ${vertex} sums to ${total}`);
  }
  RING_XS.forEach((_, ring) => {
    const mirror = RING_XS.length - 1 - ring;
    assert.ok(Math.abs(first[ring] - weightOf(result, mirror * SIDES, 1)) < 1e-4, `ring ${ring} mirrors ring ${mirror}`);
  });
  assert.equal(result.report.fallbackVertices.length, 0);
  assert.equal(result.report.solves.length, 2);
  assert.ok(result.report.solves.every(solve => solve.iterations > 0 && solve.residual <= 1e-7));
});

test('a vertex in no triangle falls back alone and leaves the solve of the rest unchanged', () => {
  const tube = buildTube({ ringXs: RING_XS });
  const alone = computeHeatSkinWeights(tube, TWO_BONES, { minWeight: 0 });
  const orphanIndex = tube.positions.length / 3;
  const withOrphan = { positions: Float64Array.from([...tube.positions, 0.5, 0.4, 0.4]), indices: tube.indices };
  const result = computeHeatSkinWeights(withOrphan, TWO_BONES, { minWeight: 0 });
  for (let vertex = 0; vertex < orphanIndex; vertex++) {
    for (let bone = 0; bone < 2; bone++) {
      assert.ok(Math.abs(weightOf(result, vertex, bone) - weightOf(alone, vertex, bone)) < 1e-6, `vertex ${vertex} bone ${bone}`);
    }
  }
  assert.deepEqual(result.report.fallbackVertices, []);
  assert.deepEqual(result.report.unreferencedVertices, [orphanIndex]);
  assert.ok(result.report.solves.every(solve => solve.iterations > 0));
  assert.ok(weightOf(result, orphanIndex, 0) + weightOf(result, orphanIndex, 1) > 0.99);
});

test('a ring equally far from two bones splits 0.5 and 0.5, so a mirrored rig stays mirrored', () => {
  const ringXs = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const result = computeHeatSkinWeights(buildTube({ ringXs }), TWO_BONES, { minWeight: 0 });
  const jointRing = 4;
  for (let side = 0; side < SIDES; side++) {
    assert.ok(Math.abs(weightOf(result, jointRing * SIDES + side, 0) - 0.5) < 1e-4, `side ${side} bone 0`);
    assert.ok(Math.abs(weightOf(result, jointRing * SIDES + side, 1) - 0.5) < 1e-4, `side ${side} bone 1`);
  }
  ringXs.forEach((_, ring) => {
    const mirror = ringXs.length - 1 - ring;
    assert.ok(Math.abs(weightOf(result, ring * SIDES, 0) - weightOf(result, mirror * SIDES, 1)) < 1e-4, `ring ${ring} mirrors ring ${mirror}`);
  });
});

test('two close parallel tubes each belong fully to their own bone, where bone distance weights cross over', () => {
  const near = buildTube({ ringXs: [0, 0.2, 0.4, 0.6, 0.8, 1], centerY: 0 });
  const far = buildTube({ ringXs: [0, 0.2, 0.4, 0.6, 0.8, 1], centerY: 0.3 });
  const mesh = mergeMeshes(near, far);
  const bones = [
    { head: [0, 0, 0], tail: [1, 0, 0] },
    { head: [0, 0.3, 0], tail: [1, 0.3, 0] },
  ];
  const vertexCount = mesh.positions.length / 3;
  const heat = computeHeatSkinWeights(mesh, bones);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const own = vertex < vertexCount / 2 ? 0 : 1;
    assert.ok(Math.abs(weightOf(heat, vertex, own) - 1) < 1e-5, `vertex ${vertex} must be 1 on bone ${own}, got ${weightOf(heat, vertex, own)}`);
    assert.equal(weightOf(heat, vertex, 1 - own), 0);
  }
  const distance = computeSkinWeights({ positions: mesh.positions, meshMatrix: mat4.create(), segments: bones, maxDistance: Infinity, softness: 0.02 * Math.hypot(1, 0.3) });
  let largestCross = 0;
  for (let vertex = 0; vertex < vertexCount / 2; vertex++) {
    for (let slot = 0; slot < 4; slot++) if (distance.indices[vertex * 4 + slot] === 1) largestCross = Math.max(largestCross, distance.weights[vertex * 4 + slot]);
  }
  assert.ok(largestCross > 0.05, `distance weights give the near tube a cross weight, got ${largestCross}`);
});

test('an island no bone can see falls back to distance weights and is reported', () => {
  const outer = buildBox(1);
  const inner = buildBox(0.2);
  const mesh = mergeMeshes(outer, inner);
  const bones = [
    { head: [3, 0, 0], tail: [4, 0, 0] },
    { head: [0, 3, 0], tail: [0, 4, 0] },
  ];
  const result = computeHeatSkinWeights(mesh, bones);
  assert.deepEqual(result.report.fallbackVertices, [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.ok(result.report.hiddenBoneTests > 0);
  const span = Math.hypot(4, 4, 0);
  const expected = computeSkinWeights({ positions: mesh.positions, meshMatrix: mat4.create(), segments: bones, maxDistance: Infinity, softness: span * 0.02 });
  for (let vertex = 8; vertex < 16; vertex++) {
    for (let slot = 0; slot < 4; slot++) {
      assert.equal(result.indices[vertex * 4 + slot], expected.indices[vertex * 4 + slot]);
      assert.equal(result.weights[vertex * 4 + slot], expected.weights[vertex * 4 + slot]);
    }
    assert.ok(weightOf(result, vertex, 0) > 0 && weightOf(result, vertex, 1) > 0, 'both bones weight the hidden cube');
  }
  for (let vertex = 0; vertex < 8; vertex++) {
    assert.ok(Math.abs(weightOf(result, vertex, 0) + weightOf(result, vertex, 1) - 1) < 1e-5);
  }
});

test('the same input gives the same bytes and the inputs are not changed', () => {
  const tube = buildTube({ ringXs: RING_XS });
  const positionsBefore = Float64Array.from(tube.positions);
  const indicesBefore = Uint32Array.from(tube.indices);
  const bones = JSON.parse(JSON.stringify(TWO_BONES));
  const first = computeHeatSkinWeights(tube, bones);
  const second = computeHeatSkinWeights(tube, bones);
  assert.deepEqual(Buffer.from(first.weights.buffer), Buffer.from(second.weights.buffer));
  assert.deepEqual(Buffer.from(first.indices.buffer), Buffer.from(second.indices.buffer));
  assert.deepEqual(first.report, second.report);
  assert.deepEqual(tube.positions, positionsBefore);
  assert.deepEqual(tube.indices, indicesBefore);
  assert.deepEqual(bones, TWO_BONES);
});

test('maxInfluences, minWeight and heat change the result', () => {
  const tube = buildTube({ ringXs: RING_XS });
  const single = computeHeatSkinWeights(tube, TWO_BONES, { maxInfluences: 1 });
  for (let vertex = 0; vertex < tube.positions.length / 3; vertex++) {
    assert.equal(single.weights[vertex * 4], 1);
    assert.equal(single.weights[vertex * 4 + 1], 0);
  }
  const cold = computeHeatSkinWeights(tube, TWO_BONES, { heat: 0.01 });
  const hot = computeHeatSkinWeights(tube, TWO_BONES, { heat: 100 });
  assert.ok(weightOf(hot, 3 * SIDES, 0) > weightOf(cold, 3 * SIDES, 0) + 0.1, 'a hotter bone pins its own side harder');
  const pruned = computeHeatSkinWeights(tube, TWO_BONES, { minWeight: 0.3 });
  const kept = computeHeatSkinWeights(tube, TWO_BONES, { minWeight: 0 });
  assert.equal(weightOf(pruned, 0, 1), 0, 'a weight under minWeight is dropped and the rest renormalised');
  assert.equal(weightOf(pruned, 0, 0), 1);
  assert.ok(weightOf(kept, 0, 1) > 0);
});

test('a call over the work cap is refused before any work, with what to lower', () => {
  const tube = buildTube({ ringXs: RING_XS });
  assert.throws(() => computeHeatSkinWeights(tube, TWO_BONES, { maxWork: 10 }), /estimated solver work 38400 .* Lower the vertex count, the bone count or maxIterations/);
  const manyBones = Array.from({ length: 128 }, (_, bone) => ({ head: [bone / 64, 0, 0], tail: [bone / 64 + 0.1, 0, 0] }));
  const wide = buildTube({ ringXs: Array.from({ length: 60 }, (_, ring) => ring / 30), sides: 8 });
  assert.throws(() => computeHeatSkinWeights(wide, manyBones, { maxIterations: 5000 }), /over the limit of 100000000\. Lower/);
});

test('inputs are validated with errors that name the fix', () => {
  const tube = buildTube({ ringXs: RING_XS });
  assert.throws(() => computeHeatSkinWeights(null, TWO_BONES), /mesh must be \{ positions, indices \}/);
  assert.throws(() => computeHeatSkinWeights({ positions: [0, 0], indices: [0, 0, 0] }, TWO_BONES), /three finite numbers per vertex/);
  assert.throws(() => computeHeatSkinWeights({ positions: tube.positions, indices: [0, 1, 999] }, TWO_BONES), /indices\[2\] is 999/);
  assert.throws(() => computeHeatSkinWeights(tube, []), /non-empty array/);
  assert.throws(() => computeHeatSkinWeights(tube, [{ head: [0, 0, 0], tail: [1, NaN, 0] }]), /bones\[0\]\.tail/);
  assert.throws(() => computeHeatSkinWeights(tube, TWO_BONES, { maxInfluences: 5 }), /maxInfluences must be a whole number from 1 to 4/);
  assert.throws(() => computeHeatSkinWeights(tube, TWO_BONES, { heet: 1 }), /unknown option "heet"/);
});

const UNIT_TRIANGLE = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };

test('a mesh and rig scaled down by 1e-7 still hide an enclosed island from the bones', () => {
  const scale = 1e-7;
  const mesh = mergeMeshes(buildBox(1), buildBox(0.2));
  const scaledMesh = { positions: mesh.positions.map(value => value * scale), indices: mesh.indices };
  const bones = [{ head: [3 * scale, 0, 0], tail: [4 * scale, 0, 0] }];
  const result = computeHeatSkinWeights(scaledMesh, bones);
  assert.deepEqual(result.report.fallbackVertices, [8, 9, 10, 11, 12, 13, 14, 15]);
});

test('coordinates past 1e30 are refused instead of overflowing to NaN or a hidden hit test', () => {
  const bones = [{ head: [0, 0, 0], tail: [0, 0, 0] }];
  const hugeTriangle = { positions: UNIT_TRIANGLE.positions.map(value => value * 1e100), indices: UNIT_TRIANGLE.indices };
  assert.throws(() => computeHeatSkinWeights(hugeTriangle, bones), /mesh\.positions\[3\] is 1e\+100.*smaller units/);
  const farVertex = { positions: [...UNIT_TRIANGLE.positions, 1e200, 0, 0], indices: UNIT_TRIANGLE.indices };
  assert.throws(() => computeHeatSkinWeights(farVertex, bones), /mesh\.positions\[9\] is 1e\+200/);
  const farBone = [{ head: [0, 0, 0], tail: [2 ** 60 * 1e20, 0, 0] }];
  assert.throws(() => computeHeatSkinWeights(UNIT_TRIANGLE, farBone), /bones\[0\]\.tail has a coordinate past the limit/);
});

test('a mesh and rig scaled up by 1e25 still hide an enclosed island from the bones', () => {
  const scale = 1e25;
  const mesh = mergeMeshes(buildBox(1), buildBox(0.2));
  const scaledMesh = { positions: mesh.positions.map(value => value * scale), indices: mesh.indices };
  const bones = [{ head: [3 * scale, 0, 0], tail: [4 * scale, 0, 0] }];
  const result = computeHeatSkinWeights(scaledMesh, bones);
  assert.deepEqual(result.report.fallbackVertices, [8, 9, 10, 11, 12, 13, 14, 15]);
});

test('vertices in no triangle cost no visibility queries and keep the distance weights', () => {
  const orphans = { positions: [...UNIT_TRIANGLE.positions, 5, 5, 5, -4, 2, 1], indices: UNIT_TRIANGLE.indices };
  const bones = [{ head: [0, 0, 2], tail: [1, 0, 2] }];
  const plain = computeHeatSkinWeights(UNIT_TRIANGLE, bones);
  const result = computeHeatSkinWeights(orphans, bones);
  assert.ok(plain.report.triangleVisits > 0);
  assert.equal(result.report.triangleVisits, plain.report.triangleVisits);
  assert.deepEqual(result.report.unreferencedVertices, [3, 4]);
  assert.equal(weightOf(result, 3, 0), 1);
});

test('a solve that stops early above the tolerance counts as unconverged', () => {
  const bones = [{ head: [2 ** 60, 0, 0], tail: [2 ** 60, 1, 0] }];
  const result = computeHeatSkinWeights(UNIT_TRIANGLE, bones, { heat: 6 });
  assert.ok(result.report.solves[0].iterations < 300);
  assert.ok(result.report.solves[0].residual > 1e-7);
  assert.equal(result.report.unconverged, 1);
  assert.equal(computeHeatSkinWeights(buildTube({ ringXs: RING_XS }), TWO_BONES).report.unconverged, 0);
});

test('a vertex in no triangle beside a zero-length bone gets weight 1, not NaN', () => {
  const mesh = { positions: [...UNIT_TRIANGLE.positions, 0, 0, 0], indices: UNIT_TRIANGLE.indices };
  const result = computeHeatSkinWeights(mesh, [{ head: [0, 0, 0], tail: [0, 0, 0] }]);
  assert.equal(weightOf(result, 3, 0), 1);
  assert.ok(Array.from(result.weights).every(Number.isFinite));
});

test('minWeight prunes the fallback influences too and the totals follow', () => {
  const mesh = { positions: [...UNIT_TRIANGLE.positions, 0.5, 0, 0], indices: UNIT_TRIANGLE.indices };
  const bones = [{ head: [0, 0, 0], tail: [1, 0, 0] }, { head: [1, 0, 0], tail: [2, 0, 0] }];
  const pruned = computeHeatSkinWeights(mesh, bones, { minWeight: 0.3 });
  assert.equal(weightOf(pruned, 3, 0), 1);
  assert.equal(weightOf(pruned, 3, 1), 0);
  const kept = computeHeatSkinWeights(mesh, bones, { minWeight: 0 });
  assert.ok(weightOf(kept, 3, 1) > 0);
  const total = Array.from(pruned.boneTotals).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 4) < 1e-5, `bone totals add up to the vertex count, got ${total}`);
});

test('many triangles piled on one spot stop at the triangle visit cap with what to remove', () => {
  const positions = [];
  const indices = [];
  for (let copy = 0; copy < 300; copy++) {
    positions.push(0, 0, 0, 1, 0, 0, 0, 1, 0);
    indices.push(copy * 3, copy * 3 + 1, copy * 3 + 2);
  }
  const bones = [{ head: [0, 0, 1], tail: [0, 0, 2] }];
  assert.throws(() => computeHeatSkinWeights({ positions, indices }, bones, { maxTriangleVisits: 1000 }), /visited over 1000 triangles\. .*remove duplicate triangles/);
  assert.ok(computeHeatSkinWeights({ positions, indices }, bones).report.triangleVisits >= 900 * 300);
  assert.throws(() => computeHeatSkinWeights(UNIT_TRIANGLE, bones, { maxTriangleVisits: 0 }), /maxTriangleVisits must be a whole number/);
});
