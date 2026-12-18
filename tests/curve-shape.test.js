import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  closeCurve, fillCurve, joinCurves, offsetCurve, openCurve, resamplePoints, reverseCurve, sampleCurve, setHandleType, splitCurve, subdivideCurve, subdivideSegment, sweepCurve,
} from '../src/curve-shape.js';
import { curveLength } from '../src/curve-operations.js';

const ROUND = { radialSegments: 8, resolution: 4 };
const VERTICES_PER_ROUND_RING = 16;
// Four profile points with one long arm, so a turn of the profile shows up in vertex 0.
const ARM_PROFILE = [[1, 0], [0, 0.3], [-0.3, 0], [0, -0.3]];
const VERTICES_PER_ARM_RING = 8;

function hashOf(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.normals, mesh.uvs, mesh.indices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex');
}

function openEdges({ positions, indices }) {
  const keyOf = vertex => Array.from(positions.subarray(vertex * 3, vertex * 3 + 3), value => value.toFixed(4)).join(',');
  const uses = new Map();
  for (let offset = 0; offset < indices.length; offset += 3) {
    for (let side = 0; side < 3; side++) {
      const from = keyOf(indices[offset + side]);
      const to = keyOf(indices[offset + (side + 1) % 3]);
      if (from === to) continue;
      const edge = from < to ? `${from}|${to}` : `${to}|${from}`;
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  }
  return [...uses.values()].filter(count => count !== 2).length;
}

function vertex(mesh, index) {
  return Array.from(mesh.positions.subarray(index * 3, index * 3 + 3));
}

function minus(first, second) {
  return first.map((value, axis) => value - second[axis]);
}

function dot(first, second) {
  return first.reduce((sum, value, axis) => sum + value * second[axis], 0);
}

function crossOf(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function norm(vector) {
  return Math.hypot(...vector);
}

// The first vertex of a ring, as an offset from the ring centre on the axis through (x, 0, 0).
function ringArm(mesh, ring, verticesPerRing, center) {
  return minus(vertex(mesh, ring * verticesPerRing), center);
}

function straight(options) {
  return sweepCurve([{ position: [0, 0, 0], ...options.first }, { position: [8, 0, 0], ...options.second }], { ...ROUND, ...options.sweep });
}

function triangleArea(mesh) {
  let area = 0;
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const [first, second, third] = [0, 1, 2].map(side => vertex(mesh, mesh.indices[offset + side]));
    area += norm(crossOf(minus(second, first), minus(third, first))) / 2;
  }
  return area;
}

function signedAreaAlong(mesh, normal) {
  let area = 0;
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const [first, second, third] = [0, 1, 2].map(side => vertex(mesh, mesh.indices[offset + side]));
    area += dot(crossOf(minus(second, first), minus(third, first)), normal) / 2;
  }
  return area;
}

const SQUARE = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]];
const HOLE = [[0.5, 0.5, 0], [0.5, 1.5, 0], [1.5, 1.5, 0], [1.5, 0.5, 0]];

test('a straight tube with radius 1 to 0.5 has the ring radii that linear interpolation gives', () => {
  const mesh = straight({ first: { radius: 1 }, second: { radius: 0.5 } });
  for (let ring = 0; ring <= 4; ring++) {
    const expected = 1 - 0.5 * ring / 4;
    for (let side = 0; side < VERTICES_PER_ROUND_RING; side++) {
      const [x, y, z] = vertex(mesh, ring * VERTICES_PER_ROUND_RING + side);
      assert.ok(Math.abs(Math.hypot(y, z) - expected) < 1e-5, `ring ${ring} vertex ${side}: ${Math.hypot(y, z)} vs ${expected}`);
      assert.ok(Math.abs(x - 8 * ring / 4) < 1e-5);
    }
  }
});

test('a point without a radius uses the radius option', () => {
  const mesh = straight({ first: {}, second: { radius: 2 }, sweep: { radius: 1 } });
  const [, firstY, firstZ] = vertex(mesh, 0);
  assert.ok(Math.abs(Math.hypot(firstY, firstZ) - 1) < 1e-5);
  const last = 4 * VERTICES_PER_ROUND_RING;
  const [, lastY, lastZ] = vertex(mesh, last);
  assert.ok(Math.abs(Math.hypot(lastY, lastZ) - 2) < 1e-5);
});

test('a tilt of a quarter turn rolls the profile a quarter turn at that point and half of it halfway', () => {
  const flat = sweepCurve([[0, 0, 0], [8, 0, 0]], { profile: ARM_PROFILE, resolution: 4, radius: 1 });
  const tilted = sweepCurve([{ position: [0, 0, 0] }, { position: [8, 0, 0], tilt: Math.PI / 2 }], { profile: ARM_PROFILE, resolution: 4, radius: 1 });
  const axis = [1, 0, 0];
  const angleAt = ring => {
    const before = ringArm(flat, ring, VERTICES_PER_ARM_RING, [2 * ring, 0, 0]);
    const after = ringArm(tilted, ring, VERTICES_PER_ARM_RING, [2 * ring, 0, 0]);
    return Math.atan2(dot(crossOf(before, after), axis), dot(before, after));
  };
  assert.ok(Math.abs(angleAt(0)) < 1e-5, 'the first point has no tilt');
  assert.ok(Math.abs(angleAt(2) - Math.PI / 4) < 1e-5, `halfway ${angleAt(2)}`);
  assert.ok(Math.abs(angleAt(4) - Math.PI / 2) < 1e-5, `at the point ${angleAt(4)}`);
});

test('twist adds its whole angle from start to end and composes with tilt by adding', () => {
  const plain = sweepCurve([[0, 0, 0], [8, 0, 0]], { profile: ARM_PROFILE, resolution: 4, radius: 1 });
  const twisted = sweepCurve([{ position: [0, 0, 0], tilt: 0.1 }, { position: [8, 0, 0], tilt: 0.1 }], { profile: ARM_PROFILE, resolution: 4, radius: 1, twist: 1.2 });
  for (const [ring, extra] of [[0, 0.1], [2, 0.1 + 0.6], [4, 0.1 + 1.2]]) {
    const before = ringArm(plain, ring, VERTICES_PER_ARM_RING, [2 * ring, 0, 0]);
    const after = ringArm(twisted, ring, VERTICES_PER_ARM_RING, [2 * ring, 0, 0]);
    const angle = Math.atan2(dot(crossOf(before, after), [1, 0, 0]), dot(before, after));
    assert.ok(Math.abs(angle - extra) < 1e-5, `ring ${ring}: ${angle} vs ${extra}`);
  }
});

test('taper factors scale the rings along the length and multiply the per-point radius', () => {
  const mesh = sweepCurve([{ position: [0, 0, 0], radius: 2 }, { position: [8, 0, 0], radius: 2 }], { ...ROUND, taper: [1, 0.25] });
  for (let ring = 0; ring <= 4; ring++) {
    const expected = 2 * (1 - 0.75 * ring / 4);
    const [, y, z] = vertex(mesh, ring * VERTICES_PER_ROUND_RING);
    assert.ok(Math.abs(Math.hypot(y, z) - expected) < 1e-5, `ring ${ring}`);
  }
});

test('a swept tube with a taper to a point, a twist and per-point radius is closed and manifold', () => {
  const mesh = sweepCurve([{ position: [0, 0, 0], radius: 0.3 }, { position: [2, 1, 0], radius: 0.2 }, { position: [4, 0, 1], radius: 0.4 }], {
    taper: [1, 0.5, 0.1], twist: 3, resolution: 8, radialSegments: 12,
  });
  assert.equal(openEdges(mesh), 0);
});

test('a helix swept with rotation-minimising frames shows no flip from ring to ring', () => {
  const helix = Array.from({ length: 48 }, (_, index) => {
    const angle = index / 16 * Math.PI * 2;
    return [Math.cos(angle) * 2, index * 0.1, Math.sin(angle) * 2];
  });
  const mesh = sweepCurve(helix, { profile: ARM_PROFILE, resolution: 2, radius: 0.2 });
  const rings = mesh.positions.length / 3 / VERTICES_PER_ARM_RING - 2;
  const samples = (47 * 2) + 1;
  assert.ok(samples <= rings + 2);
  const centers = ring => {
    const sum = [0, 0, 0];
    for (let side = 0; side < VERTICES_PER_ARM_RING; side++) vertex(mesh, ring * VERTICES_PER_ARM_RING + side).forEach((value, axis) => { sum[axis] += value / VERTICES_PER_ARM_RING; });
    return sum;
  };
  let worst = 1;
  for (let ring = 1; ring < samples; ring++) {
    const before = minus(vertex(mesh, (ring - 1) * VERTICES_PER_ARM_RING), centers(ring - 1));
    const after = minus(vertex(mesh, ring * VERTICES_PER_ARM_RING), centers(ring));
    worst = Math.min(worst, dot(before, after) / norm(before) / norm(after));
  }
  assert.ok(worst > 0.95, `least alignment ${worst}`);
});

function closedLoopAlignment(points) {
  const mesh = sweepCurve(points, { profile: ARM_PROFILE, resolution: 6, radius: 0.1, closed: true });
  const rings = mesh.positions.length / 3 / VERTICES_PER_ARM_RING;
  const center = ring => {
    const sum = [0, 0, 0];
    for (let side = 0; side < VERTICES_PER_ARM_RING; side++) vertex(mesh, ring * VERTICES_PER_ARM_RING + side).forEach((value, axis) => { sum[axis] += value / VERTICES_PER_ARM_RING; });
    return sum;
  };
  const arm = ring => minus(vertex(mesh, ring * VERTICES_PER_ARM_RING), center(ring));
  let worst = 1;
  for (let ring = 1; ring < rings; ring++) worst = Math.min(worst, dot(arm(ring - 1), arm(ring)) / norm(arm(ring - 1)) / norm(arm(ring)));
  return { mesh, worst, firstRing: Array.from(mesh.positions.subarray(0, 24)), lastRing: Array.from(mesh.positions.subarray((rings - 1) * 24, rings * 24)), rings };
}

test('a closed circle closes: the last ring is the first and the seam does not jump', () => {
  const circle = Array.from({ length: 12 }, (_, index) => [Math.cos(index / 12 * Math.PI * 2) * 3, Math.sin(index / 12 * Math.PI * 2) * 3, 0]);
  const { mesh, worst, firstRing, lastRing } = closedLoopAlignment(circle);
  assert.ok(worst > 0.95, `least alignment ${worst}`);
  assert.deepEqual(lastRing, firstRing);
  assert.equal(openEdges(mesh), 0);
});

test('a closed twisted loop spreads its leftover twist so the seam does not jump', () => {
  const loop = Array.from({ length: 16 }, (_, index) => {
    const angle = index / 16 * Math.PI * 2;
    return [Math.cos(angle) * 3, Math.sin(angle) * 3, Math.sin(angle * 3) * 1.5];
  });
  const { mesh, worst } = closedLoopAlignment(loop);
  assert.ok(worst > 0.9, `least alignment ${worst}`);
  assert.equal(openEdges(mesh), 0);
});

test('a closed curve takes a twist of whole turns only, and a taper that ends where it starts', () => {
  const loop = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]];
  assert.ok(sweepCurve(loop, { closed: true, twist: Math.PI * 4 }).positions.length > 0);
  assert.throws(() => sweepCurve(loop, { closed: true, twist: 1 }), /twist was 1 on a closed curve.*whole number of turns/);
  assert.throws(() => sweepCurve(loop, { closed: true, taper: [1, 0.5] }), /taper starts at 1 and ends at 0.5 on a closed curve/);
  assert.ok(sweepCurve(loop, { closed: true, taper: [1, 0.5, 1] }).positions.length > 0);
});

test('a poly curve takes its values at the points', () => {
  const mesh = sweepCurve([{ position: [0, 0, 0], radius: 1 }, { position: [4, 0, 0], radius: 0.5 }, { position: [8, 0, 0], radius: 0.25 }], { kind: 'poly', radialSegments: 8 });
  for (const [ring, expected] of [[0, 1], [1, 0.5], [2, 0.25]]) {
    const [, y, z] = vertex(mesh, ring * VERTICES_PER_ROUND_RING);
    assert.ok(Math.abs(Math.hypot(y, z) - expected) < 1e-5);
  }
});

test('fill of a square gives its area and a front normal along the winding', () => {
  const mesh = fillCurve(SQUARE);
  assert.ok(Math.abs(triangleArea(mesh) - 4) < 1e-5);
  assert.ok(Math.abs(signedAreaAlong(mesh, [0, 0, 1]) - 4) < 1e-5, 'the triangles wind counter-clockwise seen from +z');
  for (let index = 0; index < mesh.normals.length; index += 3) assert.deepEqual(Array.from(mesh.normals.subarray(index, index + 3)), [0, 0, 1]);
  assert.equal(mesh.indices.length, 6);
});

test('fill takes the front, the back or both, and a clockwise outline faces the other way', () => {
  const back = fillCurve(SQUARE, { sides: 'back' });
  assert.ok(Math.abs(signedAreaAlong(back, [0, 0, 1]) + 4) < 1e-5);
  assert.deepEqual(Array.from(back.normals.subarray(0, 3)), [0, 0, -1]);
  const both = fillCurve(SQUARE, { sides: 'both' });
  assert.equal(both.indices.length, 12);
  assert.equal(both.positions.length / 3, 8);
  assert.ok(Math.abs(signedAreaAlong(both, [0, 0, 1])) < 1e-5);
  const clockwise = fillCurve([...SQUARE].reverse());
  assert.deepEqual(Array.from(clockwise.normals.subarray(0, 3)), [0, 0, -1]);
  assert.ok(Math.abs(signedAreaAlong(clockwise, [0, 0, -1]) - 4) < 1e-5);
});

test('fill with a hole removes the hole area, in any tilted plane', () => {
  const mesh = fillCurve(SQUARE, { holes: [HOLE] });
  assert.ok(Math.abs(triangleArea(mesh) - 3) < 1e-5, `${triangleArea(mesh)}`);
  const stood = fillCurve(SQUARE.map(([x, y]) => [x, 0, y]), { holes: [HOLE.map(([x, y]) => [x, 0, y])] });
  assert.ok(Math.abs(triangleArea(stood) - 3) < 1e-5);
  assert.deepEqual(Array.from(stood.normals.subarray(0, 3)).map(value => Math.round(value)), [0, -1, 0].map(value => value + 0));
  const repeated = fillCurve([...SQUARE, SQUARE[0]]);
  assert.equal(repeated.positions.length / 3, 4);
});

test('fill refuses curves that are not flat, with the measured deviation and the tolerance', () => {
  const lifted = [[0, 0, 0], [2, 0, 0], [2, 2, 0.5], [0, 2, 0]];
  assert.throws(() => fillCurve(lifted), error => /not flat\. The farthest point is 0\.1\d* from the best-fit plane and the tolerance is 0\.000\d+\. Flatten the points or pass a larger tolerance\./.test(error.message));
  assert.ok(fillCurve(lifted, { tolerance: 0.2 }).positions.length > 0);
});

test('fill refuses an outline that crosses itself, holes outside it, nested holes and bad input', () => {
  assert.throws(() => fillCurve([[0, 0, 0], [2, 2, 0], [2, 0, 0], [0, 2, 0]]), /the outline crosses itself between its segments 0 and 2\. Pass curves that do not cross or touch/);
  assert.throws(() => fillCurve(SQUARE, { holes: [[[3, 3, 0], [4, 3, 0], [4, 4, 0]]] }), /hole 0 lies outside the outline/);
  assert.throws(() => fillCurve(SQUARE, { holes: [[[1, 1, 0], [3, 1, 0], [3, 3, 0]]] }), /meets|crosses/);
  const inner = [[0.7, 0.7, 0], [0.9, 0.7, 0], [0.9, 0.9, 0]];
  assert.throws(() => fillCurve(SQUARE, { holes: [HOLE, inner] }), /hole 1 lies inside hole 0\. Holes cannot nest/);
  assert.throws(() => fillCurve(SQUARE, { sides: 'top' }), /sides was "top"; pass one of front, back, both/);
  assert.throws(() => fillCurve([[0, 0, 0], [1, 0, 0]]), /outline needs 3 to 1024 points of three finite numbers/);
  assert.throws(() => fillCurve([[0, 0, 0], [1, 0, 0], [2, 0, 0]]), /lie on one line and enclose no area/);
  assert.throws(() => fillCurve(SQUARE, { tolerance: -1 }), /tolerance was -1; pass a number from 0 to 1000000/);
});

test('fill bounds the point and hole counts', () => {
  const ring = count => Array.from({ length: count }, (_, index) => [Math.cos(index / count * Math.PI * 2), Math.sin(index / count * Math.PI * 2), 0]);
  assert.throws(() => fillCurve(ring(1025)), /outline needs 3 to 1024 points/);
  assert.throws(() => fillCurve(ring(600), { holes: [ring(500).map(([x, y]) => [x * 0.1, y * 0.1, 0])] }), /hold 1100 points in all; at most 1024/);
  assert.throws(() => fillCurve(SQUARE, { holes: Array.from({ length: 17 }, () => HOLE) }), /at most 16 closed curves/);
  assert.ok(Math.abs(triangleArea(fillCurve(ring(1024))) - Math.PI) < 0.01);
});

test('reverse twice is the identity and leaves the input alone', () => {
  const points = Object.freeze([[0, 0, 0], [1, 2, 3], [4, 5, 6]].map(point => Object.freeze(point)));
  assert.deepEqual(reverseCurve(points)[0], [4, 5, 6]);
  assert.deepEqual(reverseCurve(reverseCurve(points)), points);
});

test('subdivide puts even points into one segment', () => {
  assert.deepEqual(subdivideSegment([[0, 0, 0], [4, 0, 0], [4, 4, 0]], 0, { parts: 4 }), [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0], [4, 4, 0]]);
  assert.deepEqual(subdivideSegment([[0, 0, 0], [4, 0, 0], [4, 4, 0]], 2, { closed: true }).at(-1), [2, 2, 0]);
  assert.throws(() => subdivideSegment([[0, 0, 0], [4, 0, 0]], 1), /segment was 1; pass a whole number from 0 to 0/);
  assert.throws(() => subdivideSegment([[0, 0, 0], [4, 0, 0]], 0, { parts: 1 }), /parts was 1; pass a whole number from 2 to 64/);
});

function distanceToPolyline(point, polyline) {
  let best = Infinity;
  for (let index = 0; index + 1 < polyline.length; index++) {
    const from = polyline[index];
    const edge = minus(polyline[index + 1], from);
    const weight = Math.min(1, Math.max(0, dot(minus(point, from), edge) / (dot(edge, edge) || 1)));
    best = Math.min(best, norm(minus(point, from.map((value, axis) => value + edge[axis] * weight))));
  }
  return best;
}

test('split then join is the original within tolerance', () => {
  const original = [[0, 0, 0], [3, 0, 0], [3, 4, 0], [0, 4, 2]];
  for (const fraction of [0.1, 0.4, 0.5, 0.9]) {
    const { first, second } = splitCurve(original, fraction);
    assert.ok(Math.abs(curveLength(first) / curveLength(original) - fraction) < 1e-9);
    const joined = joinCurves(first, second);
    assert.ok(Math.abs(curveLength(joined) - curveLength(original)) < 1e-9);
    assert.equal(joined.length, original.length, 'the cut point is dropped again');
    for (const point of original) assert.ok(distanceToPolyline(point, joined) < 1e-9);
    for (const point of joined) assert.ok(distanceToPolyline(point, original) < 1e-9);
  }
});

test('split on a corner does not repeat the point, and a closed curve splits into one open curve', () => {
  const { first, second } = splitCurve([[0, 0, 0], [2, 0, 0], [2, 2, 0]], 0.5);
  assert.deepEqual(first, [[0, 0, 0], [2, 0, 0]]);
  assert.deepEqual(second, [[2, 0, 0], [2, 2, 0]]);
  const loop = splitCurve(SQUARE, 0.25, { closed: true });
  assert.equal(loop.second, null);
  assert.deepEqual(loop.first[0], loop.first.at(-1));
  assert.equal(curveLength(loop.first), 8);
  assert.throws(() => splitCurve([[0, 0, 0], [1, 0, 0]], 0), /fraction was 0; pass a number from 1e-9 to/);
});

test('join refuses ends that are apart and says by how much', () => {
  assert.throws(() => joinCurves([[0, 0, 0], [1, 0, 0]], [[1, 0.5, 0], [2, 0, 0]]), /the end of the first curve is 0\.5 from the start of the second and the tolerance is 0\.000001\. Move the ends together, pass a larger tolerance, or turn one curve around with reverseCurve/);
  assert.equal(joinCurves([[0, 0, 0], [1, 0, 0]], [[1, 0.5, 0], [2, 0, 0]], { tolerance: 1 }).length, 2, "the join point is on the line, so it is dropped");
  assert.deepEqual(joinCurves([[0, 0, 0], [1, 0, 0]], reverseCurve([[2, 0, 0], [1, 0, 0]])), [[0, 0, 0], [2, 0, 0]]);
  assert.equal(joinCurves([[0, 0, 0], [1, 0, 0]], [[1, 0, 0], [1, 1, 0]]).length, 3, "a corner stays");
});

test('close drops a repeated end point and open cuts a loop at a point', () => {
  assert.deepEqual(closeCurve([...SQUARE, SQUARE[0]]), SQUARE);
  assert.deepEqual(closeCurve(SQUARE), SQUARE);
  assert.throws(() => closeCurve([[0, 0, 0], [1, 0, 0], [0, 0, 0]]), /closed curve needs at least 3 different points/);
  const opened = openCurve(SQUARE, { index: 2 });
  assert.deepEqual(opened, [SQUARE[2], SQUARE[3], SQUARE[0], SQUARE[1], SQUARE[2]]);
  assert.equal(curveLength(opened), curveLength(SQUARE, true));
  assert.throws(() => openCurve(SQUARE, { index: 4 }), /index was 4; pass a whole number from 0 to 3/);
});

test('resample spaces points evenly by arc length, by count or by step', () => {
  const circle = Array.from({ length: 240 }, (_, index) => [Math.cos(index / 240 * Math.PI * 2), Math.sin(index / 240 * Math.PI * 2), 0]);
  const evenly = resamplePoints(circle, { count: 24, closed: true });
  const gaps = evenly.map((point, index) => norm(minus(evenly[(index + 1) % evenly.length], point)));
  assert.ok((Math.max(...gaps) - Math.min(...gaps)) / Math.max(...gaps) < 1e-3);
  const line = resamplePoints([[0, 0, 0], [10, 0, 0]], { step: 0.5 });
  assert.equal(line.length, 21);
  assert.ok(Math.abs(line[3][0] - 1.5) < 1e-9);
  const uneven = resamplePoints([[0, 0, 0], [10, 0, 0]], { step: 0.3 });
  assert.equal(uneven.length, 34);
  assert.ok(Math.abs(uneven[1][0] - 10 / 33) < 1e-9);
  assert.throws(() => resamplePoints(circle, {}), /pass exactly one of count .* or step/);
  assert.throws(() => resamplePoints(circle, { count: 8, step: 1 }), /pass exactly one of count/);
  assert.throws(() => resamplePoints(circle, { count: 1 }), /count was 1; pass a whole number from 2 to 65536/);
  assert.throws(() => resamplePoints([[0, 0, 0], [10, 0, 0]], { step: 1e-6 }), /step 0\.000001 on a curve of length 10 needs 10000001 points; at most 65536\. Pass a larger step/);
});

test('subdivideCurve keeps the shape and gives exact points', () => {
  const bent = [[0, 0, 0], [4, 0, 0], [4, 4, 0]];
  assert.deepEqual(subdivideCurve(bent, { parts: 2 }), [[0, 0, 0], [2, 0, 0], [4, 0, 0], [4, 2, 0], [4, 4, 0]]);
  const closed = subdivideCurve(SQUARE, { parts: 3, closed: true });
  assert.equal(closed.length, SQUARE.length * 3);
  const original = [[0, 0, 0], [3, 1, 2], [5, 5, 1], [0, 6, 0]];
  const refined = subdivideCurve(original, { parts: 5 });
  assert.equal(refined.length, 16);
  assert.ok(Math.abs(curveLength(refined) - curveLength(original)) < 1e-9);
  for (const fraction of [0, 0.13, 0.5, 0.77, 1]) {
    const before = sampleCurve(original, fraction).point;
    const after = sampleCurve(refined, fraction).point;
    assert.ok(norm(minus(before, after)) < 1e-6, `fraction ${fraction}`);
  }
  assert.throws(() => subdivideCurve(bent, { parts: 1 }), /parts was 1; pass a whole number from 2 to 64/);
  assert.throws(() => subdivideCurve([...SQUARE, [0, 0, 9], [1, 1, 9]], { parts: 64 }), /the result would hold 321 points; at most 256\. Use fewer parts/);
  assert.throws(() => subdivideCurve([[0, 0, 0]], {}), /points/);
});

test('sampleCurve gives the point and unit tangent at a fraction of the length', () => {
  const bent = [[0, 0, 0], [4, 0, 0], [4, 4, 0]];
  assert.deepEqual(sampleCurve(bent, 0), { point: [0, 0, 0], tangent: [1, 0, 0] });
  assert.deepEqual(sampleCurve(bent, 0.25), { point: [2, 0, 0], tangent: [1, 0, 0] });
  assert.deepEqual(sampleCurve(bent, 0.75), { point: [4, 2, 0], tangent: [0, 1, 0] });
  assert.deepEqual(sampleCurve(bent, 1), { point: [4, 4, 0], tangent: [0, 1, 0] });
  assert.deepEqual(sampleCurve(SQUARE, 0.5, { closed: true }).point, SQUARE[2]);
  const repeated = sampleCurve([[0, 0, 0], [0, 0, 0], [0, 2, 0]], 0);
  assert.deepEqual(repeated.tangent, [0, 1, 0]);
  assert.throws(() => sampleCurve(bent, 1.5), /fraction was 1\.5; pass a number from 0 to 1/);
  assert.throws(() => sampleCurve([[1, 1, 1], [1, 1, 1]], 0.5), /the curve has no length\. Move its points apart/);
});

test('reverse flips the sample, and split at a sample point matches it', () => {
  const original = [[0, 0, 0], [3, 0, 0], [3, 4, 0]];
  const forward = sampleCurve(original, 0.3).point;
  const backward = sampleCurve(reverseCurve(original), 0.7).point;
  assert.ok(norm(minus(forward, backward)) < 1e-9);
  assert.ok(norm(minus(splitCurve(original, 0.3).first.at(-1), forward)) < 1e-9);
});

function boundsOf(points) {
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

test('offset of a square by d has the size a mitered offset gives, inward for positive and outward for negative', () => {
  const inward = offsetCurve(SQUARE, 0.25, { closed: true });
  assert.deepEqual(boundsOf(inward), { width: 1.5, height: 1.5 });
  const outward = offsetCurve(SQUARE, -0.25, { closed: true });
  assert.deepEqual(boundsOf(outward), { width: 2.5, height: 2.5 });
  assert.equal(outward.length, 4);
});

test('a round offset rounds the outer corners with the arc segments asked for', () => {
  const rounded = offsetCurve(SQUARE, -0.25, { closed: true, join: 'round', arcSegments: 4 });
  assert.equal(rounded.length, 20);
  const bounds = boundsOf(rounded);
  assert.ok(Math.abs(bounds.width - 2.5) < 1e-9);
  rounded.forEach(point => {
    const corner = SQUARE.reduce((best, candidate) => (norm(minus(point, candidate)) < norm(minus(point, best)) ? candidate : best));
    const inside = point[0] > 0 && point[0] < 2 && point[1] > 0 && point[1] < 2;
    assert.ok(inside || Math.abs(norm(minus(point, corner)) - 0.25) < 1e-9 || Math.abs(Math.min(Math.abs(point[0] - corner[0]), Math.abs(point[1] - corner[1]))) < 1e-9);
  });
});

test('a very sharp corner is cut flat instead of making a spike', () => {
  const spike = offsetCurve([[0, 0, 0], [10, 0, 0], [0, 0.5, 0]], -0.1, { closed: true });
  assert.ok(spike.length > 3);
  assert.ok(Math.max(...spike.map(point => point[0])) < 10.5);
});

test('offset works on an open curve in any plane and keeps the points in that plane', () => {
  const standing = [[0, 0, 0], [2, 0, 0], [2, 0, 2]].map(([x, y, z]) => [x, z, y]);
  const moved = offsetCurve(standing, 0.5);
  assert.equal(moved.length, 3);
  moved.forEach(point => assert.ok(Math.abs(point[2]) < 1e-9));
  assert.ok(Math.abs(moved[0][1] - 0.5) < 1e-9);
});

test('offset refuses a distance that turns the curve inside out or makes it cross itself', () => {
  assert.throws(() => offsetCurve(SQUARE, 1.5, { closed: true }), /an offset of 1\.5 is more than the curve allows; segment \d would turn inside out\. Use a smaller distance/);
  const hook = [[0, 0, 0], [10, 0, 0], [10, 5, 0], [1, 5, 0], [1, 1, 0]];
  assert.throws(() => offsetCurve(hook, 1.5), /an offset of 1\.5 makes the curve cross itself \(its segments \d and \d meet\)/);
  assert.ok(offsetCurve(hook, 0.25).length >= 5);
  assert.throws(() => offsetCurve([[0, 0, 0], [1, 0, 0], [0, 0, 0.0001]].concat([[0, 1, 0]]), 0.1), /not flat/);
  assert.throws(() => offsetCurve([[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 0]], 0.1), /points 1 and 2 are the same point/);
  assert.throws(() => offsetCurve([[0, 0, 0], [2, 0, 0], [1, 0, 0], [1, 1, 0]], 0.1), /turns back on itself at point 1/);
  assert.throws(() => offsetCurve(SQUARE, NaN), /distance was NaN; pass a number from -1000000 to 1000000/);
  assert.throws(() => offsetCurve(SQUARE, 0.1, { join: 'bevel' }), /join was "bevel"; pass one of miter, round/);
  assert.throws(() => offsetCurve(SQUARE, 0.1, { arcSegments: 17 }), /arcSegments was 17; pass a whole number from 1 to 16/);
});

test('handle types set the handles of the knots asked for', () => {
  const knots = [{ position: [0, 0, 0], handleOut: [1, 0, 0] }, { position: [3, 0, 0], handleIn: [2, 1, 0], handleOut: [4, 0, 0] }, { position: [6, 0, 0] }];
  const frozen = JSON.stringify(knots);
  assert.deepEqual(setHandleType(knots, [1], 'auto')[1], { position: [3, 0, 0] });
  assert.deepEqual(setHandleType(knots, [1], 'vector')[1], { position: [3, 0, 0], handleIn: [2, 0, 0], handleOut: [4, 0, 0] });
  const aligned = setHandleType(knots, [1], 'aligned')[1];
  assert.deepEqual(aligned.handleOut, [4, 0, 0]);
  assert.ok(Math.abs(aligned.handleIn[0] - (3 - Math.sqrt(2))) < 1e-9 || Math.abs(aligned.handleIn[0] - (3 - Math.SQRT2)) < 1e-9);
  assert.equal(aligned.handleIn[1], 0);
  const free = setHandleType(knots, 'all', 'free');
  assert.ok(free.every(knot => knot.handleIn && knot.handleOut));
  assert.deepEqual(setHandleType(knots, [0], 'auto')[1], knots[1]);
  assert.equal(JSON.stringify(knots), frozen, 'the input is not changed');
  assert.throws(() => setHandleType(knots, [1], 'smooth'), /type was "smooth"; pass one of auto, vector, aligned, free/);
  assert.throws(() => setHandleType(knots, [3], 'auto'), /indices needs whole numbers from 0 to 2, or 'all'/);
  assert.throws(() => setHandleType([[0, 0, 0], [1, 0, 0]], 'all', 'auto'), /knots needs 2 to 256 objects like \{ position/);
});

test('every sweep error says what to pass', () => {
  const line = [[0, 0, 0], [1, 0, 0]];
  assert.throws(() => sweepCurve([[0, 0, 0]]), /points needs 2 to 256 entries, each \[x, y, z\] or \{ position, radius, tilt \}/);
  assert.throws(() => sweepCurve(line, { closed: true }), /points needs 3 to 256 entries/);
  assert.throws(() => sweepCurve([[0, 0, 0], [1, 'x', 0]]), /points\[1\] needs three finite numbers/);
  assert.throws(() => sweepCurve([{ position: [0, 0, 0], radius: -1 }, [1, 0, 0]]), /points\[0\]\.radius was -1; pass a number from 0 to 1000000/);
  assert.throws(() => sweepCurve([{ position: [0, 0, 0], tilt: NaN }, [1, 0, 0]]), /points\[0\]\.tilt was NaN; pass a number from -1000 to 1000/);
  assert.throws(() => sweepCurve([{ position: [0, 0, 0], radius: 0 }, { position: [1, 0, 0], radius: 0 }]), /every radius is 0/);
  assert.throws(() => sweepCurve(line, { taper: [1] }), /taper needs 2 to 64 size factors that are not negative, such as \[1, 0\.2\]/);
  assert.throws(() => sweepCurve(line, { taper: [1, -1] }), /taper needs 2 to 64 size factors/);
  assert.throws(() => sweepCurve(line, { twist: Infinity }), /twist was Infinity; pass a number from -10000 to 10000/);
  assert.throws(() => sweepCurve(line, { profile: [[0, 0]] }), /profile needs 3 to 256 points of two numbers/);
  assert.throws(() => sweepCurve(line, { kind: 'nurbs' }), /kind was "nurbs"; pass one of bezier, poly/);
  assert.throws(() => sweepCurve(line, { closed: 'yes' }), /closed must be true or false/);
  assert.throws(() => sweepCurve(line, { resolution: 257 }), /resolution was 257; pass a whole number from 1 to 256/);
  assert.throws(() => sweepCurve(line, { radialSegments: 2 }), /radialSegments was 2; pass a whole number from 3 to 128/);
});

test('sweep bounds the point count and the vertex count', () => {
  const many = Array.from({ length: 257 }, (_, index) => [index, 0, 0]);
  assert.throws(() => sweepCurve(many), /points needs 2 to 256 entries/);
  assert.throws(() => sweepCurve(many.slice(0, 256), { resolution: 64, radialSegments: 128 }), /needs \d+ vertices, over maxVertices 250000\. Lower resolution or radialSegments/);
  assert.throws(() => sweepCurve(many.slice(0, 8), { maxVertices: 100 }), /over maxVertices 100/);
  assert.equal(sweepCurve(many.slice(0, 256), { kind: 'poly', radialSegments: 3 }).positions.length / 3, 256 * 6 + 8);
});

test('the same input gives the same bytes and no input is changed', () => {
  const points = [{ position: [0, 0, 0], radius: 0.3, tilt: 0.2 }, { position: [2, 1, 0], radius: 0.1 }, { position: [4, 0, 1], radius: 0.2, tilt: 1 }];
  const before = JSON.stringify(points);
  const options = { taper: [1, 0.4], twist: 2, resolution: 6 };
  assert.equal(hashOf(sweepCurve(points, options)), hashOf(sweepCurve(points, options)));
  assert.equal(JSON.stringify(points), before);
  assert.equal(hashOf(fillCurve(SQUARE, { holes: [HOLE], sides: 'both' })), hashOf(fillCurve(SQUARE, { holes: [HOLE], sides: 'both' })));
  assert.deepEqual(offsetCurve(SQUARE, 0.2, { closed: true }), offsetCurve(SQUARE, 0.2, { closed: true }));
  const frozen = Object.freeze(SQUARE.map(point => Object.freeze([...point])));
  fillCurve(frozen, { holes: [Object.freeze(HOLE.map(point => Object.freeze([...point])))] });
  offsetCurve(frozen, 0.1, { closed: true });
  resamplePoints(frozen, { count: 9 }); splitCurve(frozen, 0.3); closeCurve(frozen); openCurve(frozen);
});

test('a filled shape with a hole and a tapered twisted sweep are manifold meshes', () => {
  const sign = fillCurve(SQUARE, { holes: [HOLE], sides: 'both' });
  assert.equal(openEdges({ positions: sign.positions, indices: sign.indices.slice(0, sign.indices.length / 2) }), 8);
  const horn = sweepCurve([{ position: [0, 0, 0], radius: 0.5 }, { position: [1, 2, 0], radius: 0.3 }, { position: [3, 3, 1], radius: 0.1 }], { taper: [1, 0.05], twist: 2.5, resolution: 10, radialSegments: 16 });
  assert.equal(openEdges(horn), 0);
});


function rings(mesh) { return mesh.positions.length / 3; }

function degenerateFaces({ positions, indices }) {
  let flat = 0;
  for (let offset = 0; offset < indices.length; offset += 3) {
    const [first, second, third] = [0, 1, 2].map(side => vertex({ positions }, indices[offset + side]));
    if (norm(crossOf(minus(second, first), minus(third, first))) < 1e-12) flat++;
  }
  return flat;
}

test('a radius of 0 at an end is a single apex with a fan: no zero-area faces, no cap, manifold', () => {
  const both = sweepCurve([{ position: [0, 0, 0], radius: 0 }, { position: [4, 1, 0], radius: 0.5 }, { position: [8, 0, 0], radius: 0 }], ROUND);
  assert.equal(degenerateFaces(both), 0);
  assert.equal(openEdges(both), 0);
  const apexes = Array.from({ length: rings(both) }, (_, index) => vertex(both, index)).filter(point => norm(minus(point, [0, 0, 0])) < 1e-9 || norm(minus(point, [8, 0, 0])) < 1e-9);
  assert.equal(apexes.length, 2, 'one vertex at each tip');
  const one = sweepCurve([{ position: [0, 0, 0], radius: 0.5 }, { position: [8, 0, 0], radius: 0 }], ROUND);
  assert.equal(degenerateFaces(one), 0);
  assert.equal(openEdges(one), 0);
  const tapered = sweepCurve([[0, 0, 0], [4, 1, 0], [8, 0, 0]], { ...ROUND, radius: 0.5, taper: [1, 0.5, 0] });
  assert.equal(degenerateFaces(tapered), 0);
  assert.equal(openEdges(tapered), 0);
  for (let index = 0; index < both.normals.length; index += 3) assert.ok(Math.abs(norm(Array.from(both.normals.subarray(index, index + 3))) - 1) < 1e-4);
});

test('a radius of 0 in the middle is refused with what to pass', () => {
  const middle = [{ position: [0, 0, 0] }, { position: [4, 0, 0], radius: 0 }, { position: [8, 0, 0] }];
  assert.throws(() => sweepCurve(middle), /points\[1\]\.radius is 0 in the middle of the curve.*Only the first or last point of an open curve may be 0.*at least 0\.000001/);
  assert.throws(() => sweepCurve([[0, 0, 0], [4, 0, 0], [8, 0, 0]], { taper: [1, 0, 1] }), /taper\[1\] is 0 in the middle of the curve/);
  assert.throws(() => sweepCurve([{ position: [0, 0, 0], radius: 0 }, [3, 0, 0], [3, 3, 0]], { closed: true }), /points\[0\]\.radius is 0 in the middle of the curve/);
});

test('a bend tighter than the tube radius gives a warning that names the point, not an error', () => {
  const sharp = sweepCurve([[0, 0, 0], [4, 0, 0], [4, 0.2, 0], [8, 0.2, 0]], { kind: 'poly', radius: 0.3 });
  assert.equal(sharp.warnings.length, 1);
  assert.equal(sharp.warnings[0].code, 'bend-tighter-than-radius');
  assert.equal(sharp.warnings[0].point, 1);
  assert.match(sharp.warnings[0].message, /near points\[1\] the bend radius [\d.]+ is smaller than the tube radius 0\.3, so the inside of the bend folds over itself/);
  const gentle = sweepCurve([[0, 0, 0], [4, 1, 0], [8, 0, 0]], { radius: 0.1 });
  assert.deepEqual(gentle.warnings, []);
  const tight = sweepCurve([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], { radius: 0.4, resolution: 8 });
  assert.equal(tight.warnings[0]?.code, 'bend-tighter-than-radius');
});

test('subdivideCurve and sampleCurve wrap a closed curve through its closing segment', () => {
  const unitSquare = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  assert.deepEqual(subdivideCurve(unitSquare, { parts: 2, closed: true }), [
    [0, 0, 0], [0.5, 0, 0], [1, 0, 0], [1, 0.5, 0], [1, 1, 0], [0.5, 1, 0], [0, 1, 0], [0, 0.5, 0],
  ]);
  assert.deepEqual(sampleCurve(unitSquare, 0.25, { closed: true }), { point: [1, 0, 0], tangent: [1, 0, 0] });
  assert.deepEqual(sampleCurve(unitSquare, 0.5, { closed: true }), { point: [1, 1, 0], tangent: [0, 1, 0] });
  assert.deepEqual(sampleCurve(unitSquare, 1, { closed: true }), { point: [0, 0, 0], tangent: [0, -1, 0] });
});

test('sampleCurve takes the tangent of the segment that ends at a corner or at a repeated end point', () => {
  assert.deepEqual(sampleCurve([[0, 0, 0], [1, 0, 0], [1, 1, 0]], 0.5), { point: [1, 0, 0], tangent: [1, 0, 0] });
  assert.deepEqual(sampleCurve([[0, 0, 0], [1, 0, 0], [1, 0, 0]], 1), { point: [1, 0, 0], tangent: [1, 0, 0] });
});
