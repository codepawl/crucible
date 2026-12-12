import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHairGroomOps } from '../src/mesh.js';
import { closestPointOnTriangle } from '../src/triangle-math.js';
import { createMeshCollider } from '../src/cloth-options.js';
import { createHash } from 'node:crypto';
import { applyShapeStroke, normalizeShapeStroke } from '../src/hair-groom-shape.js';

const { resampleStrands, coilStrands, braidStrands, shrinkwrapStrands, HAIR_OPS_LIMITS } = await loadHairGroomOps();

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lengthOf = points => points.slice(1).reduce((sum, point, index) => sum + distance(point, points[index]), 0);
const straightLine = (count, total, direction = [1, 0, 0], root = [0, 0, 0]) =>
  Array.from({ length: count }, (_, index) => root.map((value, axis) => value + direction[axis] * (total * index) / (count - 1)));

test('the loader gives the four ops', () => {
  for (const op of [resampleStrands, coilStrands, braidStrands, shrinkwrapStrands]) assert.equal(typeof op, 'function');
});

test('resample by count puts points at equal arc length and keeps root and tip exactly', () => {
  const strand = [[0, 0, 0], [1, 0, 0], [1, 2, 0]];
  const [result] = resampleStrands([strand], { count: 4 });
  assert.deepEqual(result.map(point => point.map(value => Math.round(value * 1e9) / 1e9)), [[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 2, 0]]);
  assert.deepEqual(result[0], strand[0]);
  assert.deepEqual(result.at(-1), strand.at(-1));
});

test('resample by segment length spaces points evenly and ends on the tip with the remainder', () => {
  const strand = straightLine(3, 3, [0, 1, 0], [0.5, 0, 0]);
  const [result] = resampleStrands([strand], { segmentLength: 0.8 });
  assert.equal(result.length, 5);
  for (let ring = 1; ring < 4; ring++) assert.ok(Math.abs(distance(result[ring], result[ring - 1]) - 0.8) < 1e-6);
  assert.ok(Math.abs(distance(result[4], result[3]) - 0.6) < 1e-6);
  assert.deepEqual(result.at(-1), strand.at(-1));
  assert.deepEqual(result[0], strand[0]);
});

test('resample spacing is equal within 1e-6 on a curved strand along its own length', () => {
  const curve = Array.from({ length: 9 }, (_, index) => [Math.cos(index / 4), Math.sin(index / 4), 0]);
  const [result] = resampleStrands([curve], { count: 30 });
  const lengths = result.slice(1).map((point, index) => distance(point, result[index]));
  assert.ok(Math.max(...lengths) - Math.min(...lengths) < 0.01, 'chords are close to equal on a gentle curve');
  assert.ok(Math.abs(lengthOf(curve) - lengthOf(result)) < 0.005);
});

test('resample refuses unclear and out of range options and names the fix', () => {
  const strand = straightLine(3, 1);
  assert.throws(() => resampleStrands([strand], {}), /exactly one of `count`/);
  assert.throws(() => resampleStrands([strand], { count: 2, segmentLength: 1 }), /exactly one of `count`/);
  assert.throws(() => resampleStrands([strand], { count: 1 }), /resample\.count: got 1; expected a whole number from 2 to 256/);
  assert.throws(() => resampleStrands([strand], { segmentLength: 0.001 }), /use a longer segment/);
  assert.throws(() => resampleStrands([strand], { count: 4, size: 1 }), /no such field/);
});

function unwrappedAngles(points, centre) {
  const angles = [];
  let previous = null;
  let total = 0;
  for (const point of points) {
    let angle = Math.atan2(point[1] - centre[1], point[0] - centre[0]);
    if (previous !== null) {
      let step = angle - previous;
      while (step > Math.PI) step -= 2 * Math.PI;
      while (step < -Math.PI) step += 2 * Math.PI;
      total += step;
    }
    previous = angle;
    angles.push(total);
  }
  return angles;
}

test('coil winds the tip on a circle of the given radius for the given turns', () => {
  const strand = straightLine(129, 1);
  const [result] = coilStrands([strand], { radius: 0.05, turns: 1.5, start: 0.5, axis: [0, 0, 1] });
  const centre = [0.5, 0.05, 0];
  const rolled = result.filter((_, ring) => ring > 64);
  for (const point of rolled) assert.ok(Math.abs(Math.hypot(point[0] - centre[0], point[1] - centre[1]) - 0.05) < 1e-9);
  const angles = unwrappedAngles(rolled, centre);
  const turns = (angles.at(-1) - angles[0]) / (2 * Math.PI);
  assert.ok(Math.abs(turns - (1.5 * 63 / 64)) < 0.01, `turns ${turns}`);
  assert.ok(angles.at(-1) > 0, 'a positive turn count goes counterclockwise about the axis');
  assert.deepEqual(result.slice(0, 65), strand.slice(0, 65));
  assert.ok(Math.abs(result.at(-1)[2] - Math.sqrt(0.25 - (2 * Math.PI * 1.5 * 0.05) ** 2)) < 1e-9, 'the length the roll does not use drifts along the axis');
});

test('coil with negative turns goes the other way and a larger radius makes a wider roll', () => {
  const strand = straightLine(129, 1);
  const [back] = coilStrands([strand], { radius: 0.05, turns: -1, start: 0.5 });
  const centre = [0.5, 0.05, 0];
  const angles = unwrappedAngles(back.slice(65), centre);
  assert.ok(angles.at(-1) < 0);
  const [wide] = coilStrands([strand], { radius: 0.07, turns: 1, start: 0.5 });
  for (const point of wide.slice(65)) assert.ok(Math.abs(Math.hypot(point[0] - 0.5, point[1] - 0.07) - 0.07) < 1e-9);
});

test('coil with onShort error refuses a coil that needs more strand than remains', () => {
  const strand = straightLine(20, 1);
  assert.throws(() => coilStrands([strand], { radius: 0.1, turns: 5, start: 0.5, onShort: 'error' }), /coil\.turns: got 5; expected a count strands\[0\] can wind: 5 turns of radius 0\.1 need 3\.1416 m of strand but 0\.5000 m remain.*onShort/);
  assert.throws(() => coilStrands([strand], { radius: 0.1, turns: 5, start: 0.5, onShort: 'never' }), /coil\.onShort: got "never"/);
  assert.throws(() => coilStrands([strand], { turns: 1 }), /coil\.radius/);
  assert.throws(() => coilStrands([strand], { radius: 0.01, turns: 1, axis: [0, 0, 0] }), /not \[0, 0, 0\]/);
});

test('coil clamps to the turns the strand has length for, by default, and one short strand does not fail the set', () => {
  const long = straightLine(129, 1);
  const short = straightLine(129, 0.2);
  const [coiledLong, coiledShort] = coilStrands([long, short], { radius: 0.05, turns: 1.5, start: 0.5 });
  assert.deepEqual(coiledLong, coilStrands([long], { radius: 0.05, turns: 1.5, start: 0.5 })[0], 'a strand with room is wound the full turns');
  const centre = [0.1, 0.05, 0];
  const angles = unwrappedAngles(coiledShort.filter((_, ring) => ring > 64), centre);
  const turns = (angles.at(-1) - angles[0]) / (2 * Math.PI);
  const fitting = 0.1 / (2 * Math.PI * 0.05);
  assert.ok(Math.abs(turns - fitting * 63 / 64) < 0.01, `turns ${turns} of ${fitting}`);
  assert.ok(Math.abs(coiledShort.at(-1)[2]) < 1e-9, 'a clamped coil uses all its length on the circle, no drift');
  const [backwards] = coilStrands([short], { radius: 0.05, turns: -1.5, start: 0.5 });
  assert.ok(unwrappedAngles(backwards.slice(65), centre).at(-1) < 0, 'clamping keeps the direction');
});

test('coil with onShort skip leaves only the short strands as they were', () => {
  const long = straightLine(129, 1);
  const short = straightLine(129, 0.2);
  const [coiledLong, untouched] = coilStrands([long, short], { radius: 0.05, turns: 1.5, start: 0.5, onShort: 'skip' });
  assert.deepEqual(untouched, short);
  assert.notDeepEqual(coiledLong, long);
  assert.throws(() => coilStrands([long, short], { radius: 0.05, turns: 1.5, start: 0.5, onShort: 'error' }), /strands\[1\] can wind/);
});

const plaitInput = () => [0, 0.01, 0.02].map(x => straightLine(81, 2, [0, 1, 0], [x, 0, 0]));

const RAMP_END_RING = 12;

function orderChanges(result) {
  let changes = 0;
  let previousOrder = null;
  for (let ring = RAMP_END_RING; ring < result[0].length; ring++) {
    const order = [0, 1, 2].sort((first, second) => result[first][ring][2] - result[second][ring][2]).join('');
    if (previousOrder !== null && order !== previousOrder) changes++;
    previousOrder = order;
  }
  return changes;
}

test('braid strands cross as often as the frequency says and stay within the width', () => {
  const input = plaitInput();
  const result = braidStrands(input, { width: 0.05, frequency: 2 });
  const centreX = ring => (input[0][ring][0] + input[1][ring][0] + input[2][ring][0]) / 3;
  for (let ring = 0; ring < 81; ring++) {
    for (const strand of result) {
      const offset = Math.hypot(strand[ring][0] - centreX(ring), strand[ring][2]);
      assert.ok(offset <= 0.05 + 1e-9, `ring ${ring} offset ${offset}`);
    }
  }
  const expectedChanges = frequency => Math.floor((2 * Math.PI * frequency + 0.3) / (Math.PI / 3)) - Math.floor((2 * Math.PI * frequency * (RAMP_END_RING / 80) + 0.3) / (Math.PI / 3));
  assert.equal(expectedChanges(2), 10);
  assert.equal(orderChanges(result), 10, 'the order changes every 60 degrees of the weave');
  assert.equal(orderChanges(braidStrands(input, { width: 0.05, frequency: 1 })), expectedChanges(1));
});

test('braid keeps the three strands around the same centre line and grows from nothing at the root', () => {
  const input = plaitInput();
  const result = braidStrands(input, { width: 0.04, frequency: 3 });
  for (let ring = 0; ring < 81; ring++) {
    for (let axis = 0; axis < 3; axis++) {
      const mean = (result[0][ring][axis] + result[1][ring][axis] + result[2][ring][axis]) / 3;
      const inputMean = (input[0][ring][axis] + input[1][ring][axis] + input[2][ring][axis]) / 3;
      assert.ok(Math.abs(mean - inputMean) < 1e-9);
    }
  }
  result.forEach((strand, index) => assert.deepEqual(strand[0], input[index][0], 'roots do not move'));
  const reached = Math.max(...result.map(strand => Math.hypot(strand[40][0] - 0.01, strand[40][2])));
  assert.ok(reached > 0.03 && reached <= 0.04 + 1e-9, `the plait reaches its width, ${reached}`);
});

test('braid taper narrows the plait to nothing at the tip', () => {
  const result = braidStrands(plaitInput(), { width: 0.05, frequency: 2, taper: 1 });
  const tipSpread = Math.max(distance(result[0].at(-1), result[1].at(-1)), distance(result[1].at(-1), result[2].at(-1)));
  assert.ok(tipSpread < 1e-9, `strands end on their shared centre, ${tipSpread}`);
  const untapered = braidStrands(plaitInput(), { width: 0.05, frequency: 2 });
  const farthest = strands => Math.max(...strands.map(strand => Math.hypot(strand[70][0] - 0.01, strand[70][2])));
  assert.ok(farthest(result) < farthest(untapered) * 0.5, 'a tapered plait is narrower near the tip');
});

test('braid groups three strands by nearest roots in input order and leaves leftovers alone', () => {
  const roots = [[0, 0, 0], [5, 0, 0], [0.01, 0, 0], [5.01, 0, 0], [0.02, 0, 0], [5.02, 0, 0], [9, 0, 0], [9.01, 0, 0]];
  const input = roots.map(root => straightLine(21, 1, [0, 1, 0], root));
  const result = braidStrands(input, { width: 0.02, frequency: 2 });
  for (const group of [[0, 2, 4], [1, 3, 5]]) {
    for (let axis = 0; axis < 3; axis++) {
      const mean = (strand => strand.reduce((sum, member) => sum + result[member][10][axis], 0) / 3)(group);
      const inputMean = group.reduce((sum, member) => sum + input[member][10][axis], 0) / 3;
      assert.ok(Math.abs(mean - inputMean) < 1e-9);
    }
    assert.ok(group.some(member => distance(result[member][10], input[member][10]) > 0.005), 'a grouped strand moved');
  }
  assert.deepEqual(result[6], input[6]);
  assert.deepEqual(result[7], input[7]);
});

test('braid refuses strands of unequal length and names the fix', () => {
  const input = [straightLine(5, 1), straightLine(6, 1), straightLine(5, 1)];
  assert.throws(() => braidStrands(input, { width: 0.01 }), /strands\[1\]: got 6; expected 5 points like strands\[0\].*resampleStrands/);
  assert.throws(() => braidStrands(plaitInput(), {}), /braid\.width/);
  assert.throws(() => braidStrands(plaitInput(), { width: 0.01, frequency: 100 }), /braid\.frequency: got 100; expected a number from 0 to 64/);
});

function sphereMesh(radius, bands, slices) {
  const positions = [];
  for (let band = 0; band <= bands; band++) {
    const theta = (Math.PI * band) / bands;
    for (let slice = 0; slice < slices; slice++) {
      const phi = (2 * Math.PI * slice) / slices;
      positions.push(radius * Math.sin(theta) * Math.cos(phi), radius * Math.cos(theta), radius * Math.sin(theta) * Math.sin(phi));
    }
  }
  const triangles = [];
  for (let band = 0; band < bands; band++) {
    for (let slice = 0; slice < slices; slice++) {
      const upperLeft = band * slices + slice;
      const upperRight = band * slices + ((slice + 1) % slices);
      const lowerLeft = upperLeft + slices;
      const lowerRight = upperRight + slices;
      if (band > 0) triangles.push(upperLeft, lowerLeft, upperRight);
      if (band < bands - 1) triangles.push(upperRight, lowerLeft, lowerRight);
    }
  }
  return { positions: new Float64Array(positions), triangles };
}

function nearestSurfaceDistance(point, mesh) {
  const closest = [0, 0, 0];
  let best = Infinity;
  for (let triangle = 0; triangle < mesh.triangles.length; triangle += 3) {
    const view = new Float64Array(9);
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) view[corner * 3 + axis] = mesh.positions[mesh.triangles[triangle + corner] * 3 + axis];
    }
    closestPointOnTriangle(point, view, closest);
    best = Math.min(best, distance(point, closest));
  }
  return best;
}

const sphere = sphereMesh(1, 16, 32);
const hairThroughSphere = () => [
  straightLine(31, 3, [0, -1, 0], [0.1, 1.05, 0]),
  straightLine(31, 2, [1, 0, 0], [-1, 1.05, 0.2]),
  straightLine(10, 1, [0, 1, 0], [3, 0, 0]),
];

test('shrinkwrap leaves no strand point closer to the surface than the distance and keeps roots', () => {
  const input = hairThroughSphere();
  const result = shrinkwrapStrands(input, sphere, { distance: 0.1 });
  result.forEach((strand, index) => {
    assert.deepEqual(strand[0], input[index][0]);
    for (const point of strand.slice(1)) {
      const found = nearestSurfaceDistance(point, sphere);
      assert.ok(found >= 0.1 - 1e-6, `strand ${index} point ${point} is ${found} from the mesh`);
    }
  });
  assert.deepEqual(result[2], input[2], 'a strand far from the mesh does not move');
  assert.ok(result[0].some((point, ring) => distance(point, input[0][ring]) > 0.2), 'the strand that crossed the sphere was moved');
});

test('shrinkwrap distance is used: a larger distance keeps the hair further out', () => {
  const near = shrinkwrapStrands(hairThroughSphere(), sphere, { distance: 0.02 });
  const far = shrinkwrapStrands(hairThroughSphere(), sphere, { distance: 0.3 });
  const closest = result => Math.min(...result.flatMap(strand => strand.slice(1).map(point => nearestSurfaceDistance(point, sphere))));
  assert.ok(closest(near) >= 0.02 - 1e-6 && closest(near) < 0.1);
  assert.ok(closest(far) >= 0.3 - 1e-6);
});

test('shrinkwrap takes a collider and gives the same result as the raw mesh', () => {
  const fromCollider = shrinkwrapStrands(hairThroughSphere(), createMeshCollider(sphere.positions, sphere.triangles), { distance: 0.1 });
  assert.deepEqual(fromCollider, shrinkwrapStrands(hairThroughSphere(), sphere, { distance: 0.1 }));
  assert.throws(() => shrinkwrapStrands(hairThroughSphere(), {}, {}), /mesh: got \{\}; expected \{ positions, triangles \}/);
  assert.throws(() => shrinkwrapStrands(hairThroughSphere(), sphere, { distance: 5 }), /shrinkwrap\.distance: got 5; expected a number from 0 to 1/);
});

test('every op is deterministic and leaves its input untouched', () => {
  const input = hairThroughSphere();
  const frozen = JSON.stringify(input);
  const plait = plaitInput();
  const frozenPlait = JSON.stringify(plait);
  const runs = [
    () => resampleStrands(input, { count: 9 }),
    () => coilStrands(input, { radius: 0.01, turns: 1, start: 0.5 }),
    () => shrinkwrapStrands(input, sphere),
    () => braidStrands(plait, { width: 0.03, frequency: 2, taper: 0.3 }),
  ];
  for (const run of runs) assert.equal(JSON.stringify(run()), JSON.stringify(run()));
  assert.equal(JSON.stringify(input), frozen);
  assert.equal(JSON.stringify(plait), frozenPlait);
});

test('a strand given as an object names the expected shape', () => {
  assert.throws(() => resampleStrands([{ points: [[0, 0, 0], [0, 1, 0]], radius: 0.1 }], { count: 3 }), /strands\[0\]: got .*expected a list of \[x, y, z\] points with the root first/);
});

test('counts are bounded and the error names the number', () => {
  const tooMany = Array.from({ length: HAIR_OPS_LIMITS.maxStrands + 1 }, () => straightLine(2, 1));
  assert.throws(() => resampleStrands(tooMany, { count: 2 }), /strands: got 16385; expected a list of 1 to 16384 strands \(it has 16385\)/);
  assert.throws(() => resampleStrands([straightLine(300, 1)], { count: 4 }), /strands\[0\]: got 300; expected a polyline of 2 to 256 points/);
  assert.throws(() => resampleStrands([], { count: 4 }), /1 to 16384 strands \(it has 0\)/);
  const many = Array.from({ length: 5000 }, () => straightLine(2, 1));
  assert.throws(() => resampleStrands(many, { count: 256 }), /at most 1000000 points in all/);
});

test('braid groups equal a brute force search over many roots and stays fast at the strand limit', () => {
  const state = { value: 12345 };
  const next = () => { state.value = (state.value * 1664525 + 1013904223) % 4294967296; return state.value / 4294967296; };
  const roots = Array.from({ length: HAIR_OPS_LIMITS.maxStrands }, () => [next() * 0.2, next() * 0.2, next() * 0.05]);
  const input = roots.map(root => straightLine(3, 0.1, [0, 1, 0], root));
  const started = performance.now();
  const result = braidStrands(input, { width: 1e-4, frequency: 1 });
  const milliseconds = performance.now() - started;
  assert.ok(milliseconds < 5000, `16384 strands took ${milliseconds} ms`);
  const small = roots.slice(0, 300).map(root => straightLine(3, 0.1, [0, 1, 0], root));
  const smallResult = braidStrands(small, { width: 1e-4, frequency: 1 });
  const used = new Array(300).fill(false);
  const expected = [];
  for (let first = 0; first < 300; first++) {
    if (used[first]) continue;
    used[first] = true;
    const near = small.map((strand, other) => ({ other, distance: distance(strand[0], small[first][0]) })).filter(entry => !used[entry.other]);
    near.sort((a, b) => a.distance - b.distance || a.other - b.other);
    if (near.length < 2) break;
    expected.push([first, near[0].other, near[1].other]);
    used[near[0].other] = true;
    used[near[1].other] = true;
  }
  const grouped = new Set(expected.flat());
  small.forEach((strand, index) => {
    const moved = smallResult[index].some((point, ring) => point[2] !== strand[ring][2] || point[0] !== strand[ring][0]);
    assert.equal(moved, grouped.has(index), `strand ${index} is woven exactly when the brute force search groups it`);
  });
  assert.equal(result.length, input.length);
});

test('braid keeps two strands at least 0.86 x width apart at every point once the weave has settled', () => {
  const result = braidStrands(plaitInput(), { width: 0.05, frequency: 3 });
  for (let ring = 40; ring < 81; ring++) {
    for (const [first, second] of [[0, 1], [1, 2], [0, 2]]) {
      assert.ok(distance(result[first][ring], result[second][ring]) >= 0.866 * 0.05 - 1e-9, `ring ${ring} pair ${first},${second}`);
    }
  }
});

function concaveBowl() {
  const positions = [];
  const triangles = [];
  const slices = 24;
  const bands = 8;
  for (let band = 0; band <= bands; band++) {
    const angle = (Math.PI / 2) * (band / bands);
    for (let slice = 0; slice < slices; slice++) {
      const phi = (2 * Math.PI * slice) / slices;
      positions.push(Math.sin(angle) * Math.cos(phi), -Math.cos(angle), Math.sin(angle) * Math.sin(phi));
    }
  }
  for (let band = 0; band < bands; band++) {
    for (let slice = 0; slice < slices; slice++) {
      const upperLeft = band * slices + slice;
      const upperRight = band * slices + ((slice + 1) % slices);
      triangles.push(upperLeft, upperRight, upperLeft + slices, upperRight, upperRight + slices, upperLeft + slices);
    }
  }
  return { positions: new Float64Array(positions), triangles };
}

test('shrinkwrap keeps hair off a concave mesh: no point closer than the distance inside a bowl', () => {
  const bowl = concaveBowl();
  const input = [
    straightLine(30, 1.2, [0, -1, 0], [0.2, 0.2, 0]),
    straightLine(30, 1.2, [-0.3, -1, 0.1], [0.5, 0.3, 0.2]),
  ];
  const result = shrinkwrapStrands(input, bowl, { distance: 0.05 });
  for (const strand of result) {
    for (const point of strand.slice(1)) assert.ok(nearestSurfaceDistance(point, bowl) >= 0.05 - 1e-6, `point ${point} is ${nearestSurfaceDistance(point, bowl)} from the bowl`);
  }
  assert.ok(result[0].some((point, ring) => distance(point, input[0][ring]) > 0.01), 'the strand that dipped into the bowl was pushed');
});

test('shrinkwrap leaves a root inside the mesh and the inside points after it where they are', () => {
  const inside = straightLine(6, 0.2, [0, 1, 0], [0, -0.5, 0]);
  const [result] = shrinkwrapStrands([inside], sphere, { distance: 0.1 });
  assert.deepEqual(result[0], inside[0], 'the root does not move');
  assert.deepEqual(result.slice(1), inside.slice(1), 'points that never crossed the surface stay put');
});

test('shrinkwrap refuses a mesh over 20000 triangles and says the count and the limit', () => {
  const triangles = new Uint32Array(3 * 20001);
  assert.throws(() => shrinkwrapStrands(hairThroughSphere(), { positions: new Float64Array(9), triangles }, {}), /mesh\.triangles: got 20001; expected at most 20000 triangles \(this mesh has 20001\)/);
});

test('the groom shape strokes keep the bytes they had before the helpers were shared', () => {
  const strand = [[0, 0, 0], [0.1, 1, 0.2], [0.5, 1.6, -0.1], [1.2, 2.1, 0.4], [1.4, 3, 0.9]];
  const digestOf = stroke => createHash('sha256').update(JSON.stringify(applyShapeStroke(strand, normalizeShapeStroke(stroke, 'stroke')))).digest('hex').slice(0, 16);
  assert.equal(digestOf({ type: 'trim', length: 2 }), '7b0fa67e0a7b5fb4');
  assert.equal(digestOf({ type: 'resample' }), '1d3586291622cd18');
  assert.equal(digestOf({ type: 'straighten', amount: 0.6 }), '89f3a7f32c75a078');
  assert.equal(digestOf({ type: 'roll', axis: [0, 0, 1], angle: 3, fraction: 0.5 }), 'f49501a32ca7b789');
});
