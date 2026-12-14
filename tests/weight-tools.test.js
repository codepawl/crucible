import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeshData, GROUP_PREFIX, vertexGroupNames, vertexGroupWeights } from '../src/mesh-data.js';
import {
  averageWeights, blurWeights, cleanWeights, deleteWeightGroups, gradientWeights, limitWeights, mirrorWeights, normalizeWeights, renameWeightGroup, sampleWeights, smearWeights, transferWeights,
} from '../src/weight-tools.js';
import { mirrorBoneName } from '../src/mirror-names.js';

// A closed torus of quads: `around` steps about the y axis, `tube` steps round the tube. Symmetric across x = 0 when around is a multiple of 4.
function torus(around = 8, tube = 6, extraGroups = {}) {
  const positions = new Float32Array(around * tube * 3);
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < tube; j++) {
      const theta = (2 * Math.PI * i) / around;
      const phi = (2 * Math.PI * j) / tube;
      const ring = 2 + 0.5 * Math.cos(phi);
      positions.set([ring * Math.cos(theta), 0.5 * Math.sin(phi), ring * Math.sin(theta)], (i * tube + j) * 3);
    }
  }
  const corners = [];
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < tube; j++) {
      const next = (i + 1) % around;
      const nextJ = (j + 1) % tube;
      corners.push(i * tube + j, next * tube + j, next * tube + nextJ, i * tube + nextJ);
    }
  }
  const point = {};
  for (const [name, data] of Object.entries(extraGroups)) point[GROUP_PREFIX + name] = { data: Float32Array.from(data(positions)), size: 1 };
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from({ length: around * tube + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(corners),
    attributes: { point },
  });
}

function sum(values) {
  return Array.from(values).reduce((total, value) => total + value, 0);
}

function spike(positions) {
  const values = new Float32Array(positions.length / 3);
  values[0] = 1;
  return values;
}

test('blur spreads a spike toward the mean and keeps the total of the group', () => {
  const mesh = torus(8, 6, { skin: spike });
  const once = blurWeights(mesh, { group: 'skin', iterations: 1 });
  assert.ok(once.weights.skin[0] < 1);
  assert.ok(Math.abs(sum(once.weights.skin) - 1) < 1e-5);
  const many = blurWeights(mesh, { group: 'skin', iterations: 100 });
  const mean = 1 / mesh.vertexCount;
  const spread = Math.max(...many.weights.skin) - Math.min(...many.weights.skin);
  assert.ok(spread < 0.5 * (Math.max(...once.weights.skin) - Math.min(...once.weights.skin)));
  assert.ok(Math.abs(sum(many.weights.skin) - 1) < 1e-5);
  assert.ok(Math.max(...many.weights.skin) - mean < 0.05, String(Math.max(...many.weights.skin)));
  assert.ok(many.summary.changedVertices > 0 && many.summary.maxChange > 0.5);
});

test('blur changes only selected vertices and never writes the input', () => {
  const mesh = torus(8, 6, { skin: spike });
  const original = Float32Array.from(vertexGroupWeights(mesh, 'skin'));
  const result = blurWeights(mesh, { group: 'skin', selection: [0, 1, 6, 7] });
  const after = vertexGroupWeights(result.mesh, 'skin');
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (![0, 1, 6, 7].includes(vertex)) assert.equal(after[vertex], original[vertex]);
  }
  assert.notEqual(after[0], 1);
  assert.deepEqual(Array.from(vertexGroupWeights(mesh, 'skin')), Array.from(original));
});

test('blur keeps a seam equal: vertices at one position get one value', () => {
  const base = torus(4, 4, { skin: spike });
  // Duplicate vertex 5 as vertex 16 and move one face onto it, like a UV seam.
  const positions = new Float32Array(base.positions.length + 3);
  positions.set(base.positions);
  positions.set(base.positions.subarray(15, 18), base.positions.length);
  const corners = Uint32Array.from(base.cornerVertices);
  corners[corners.indexOf(5)] = 16;
  const skin = new Float32Array(17);
  skin[0] = 1;
  skin[16] = 0;
  const seamed = createMeshData({
    positions, faceOffsets: base.faceOffsets, cornerVertices: corners,
    attributes: { point: { [GROUP_PREFIX + 'skin']: { data: skin, size: 1 } } },
  });
  const result = blurWeights(seamed, { group: 'skin', iterations: 3 });
  const after = vertexGroupWeights(result.mesh, 'skin');
  assert.equal(after[5], after[16]);
});

test('average gives the selection its mean per group', () => {
  const mesh = torus(8, 6, { a: positions => Array.from({ length: positions.length / 3 }, (_, v) => (v % 2 ? 1 : 0)) });
  const selection = [0, 1, 2, 3];
  const result = averageWeights(mesh, { groups: ['a'], selection });
  for (const vertex of selection) assert.equal(result.weights.a[vertex], 0.5);
  assert.equal(result.weights.a[4], 0);
  assert.equal(result.summary.changedVertices, 4);
});

test('gradient hits both ends and the middle for linear and smooth falloff', () => {
  const mesh = torus(8, 6, { spare: spike });
  const from = [0, 0, 0];
  const to = [0, 0, 4];
  const probe = createMeshData({
    positions: Float32Array.of(0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 4, 0, 0, 9),
    faceOffsets: Uint32Array.of(0, 3, 6),
    cornerVertices: Uint32Array.of(0, 1, 2, 3, 4, 5),
  });
  for (const falloff of ['linear', 'smooth']) {
    const result = gradientWeights(probe, { group: 'ramp', from, to, fromValue: 0.2, toValue: 1, falloff });
    const ramp = result.weights.ramp;
    assert.ok(Math.abs(ramp[0] - 0.2) < 1e-7, 'clamped before the start');
    assert.ok(Math.abs(ramp[1] - 0.2) < 1e-7);
    assert.ok(Math.abs(ramp[3] - 0.6) < 1e-6, 'midpoint of both falloffs');
    assert.ok(Math.abs(ramp[4] - 1) < 1e-7);
    assert.ok(Math.abs(ramp[5] - 1) < 1e-7, 'clamped after the end');
    if (falloff === 'linear') assert.ok(Math.abs(ramp[2] - 0.4) < 1e-6);
    else assert.ok(ramp[2] < 0.4 - 0.01);
  }
  assert.equal(vertexGroupNames(gradientWeights(mesh, { group: 'ramp', from, to }).mesh).includes('ramp'), true);
});

test('mirror makes an exactly symmetric result and swaps paired names', () => {
  const mesh = torus(8, 6, {
    'arm.L': positions => Array.from({ length: positions.length / 3 }, (_, v) => (positions[v * 3] > 0.5 ? 0.7 + 0.01 * (v % 5) : 0)),
    spine: () => new Float32Array(48).fill(0.25),
  });
  const result = mirrorWeights(mesh, { axis: 'x', direction: '+to-' });
  const { mesh: out } = result;
  assert.ok(vertexGroupNames(out).includes('arm.R'));
  const left = vertexGroupWeights(out, 'arm.L');
  const right = vertexGroupWeights(out, 'arm.R');
  const original = vertexGroupWeights(mesh, 'arm.L');
  let mirrored = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const x = mesh.positions[vertex * 3];
    if (x > 1e-3) {
      assert.equal(left[vertex], original[vertex]);
      assert.equal(right[vertex], 0);
    }
    if (x < -1e-3) {
      assert.equal(left[vertex], 0);
      mirrored++;
    }
  }
  assert.ok(mirrored > 0);
  // Every positive-side left weight appears at its mirror vertex as a right weight.
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (mesh.positions[vertex * 3] <= 1e-3) continue;
    const i = Math.floor(vertex / 6);
    const j = vertex % 6;
    const partner = ((4 - i + 8) % 8) * 6 + j;
    assert.equal(right[partner], original[vertex]);
  }
  assert.equal(result.summary.unpaired.count, 0);
  assert.equal(mirrorWeights(out, { direction: '+to-' }).summary.maxChange, 0);
});

test('mirror averages paired groups on the plane and reports vertices with no partner', () => {
  const mesh = torus(8, 6, {
    'arm.L': () => new Float32Array(48).fill(0.8),
    'arm.R': () => new Float32Array(48).fill(0.2),
  });
  const result = mirrorWeights(mesh, { direction: '+to-' });
  const left = vertexGroupWeights(result.mesh, 'arm.L');
  const right = vertexGroupWeights(result.mesh, 'arm.R');
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (Math.abs(mesh.positions[vertex * 3]) <= 1e-4) {
      assert.ok(Math.abs(left[vertex] - 0.5) < 1e-7);
      assert.ok(Math.abs(right[vertex] - 0.5) < 1e-7);
    }
  }
  const bent = new Float32Array(mesh.positions);
  bent[3 * 30] += 0.3;
  const lopsided = createMeshData({
    positions: bent, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    attributes: mesh.attributes,
  });
  const report = mirrorWeights(lopsided, { direction: '+to-' }).summary.unpaired;
  assert.ok(report.count >= 1);
  assert.ok(report.vertices.includes(30));
});

test('mirror names follow the rig convention', () => {
  assert.equal(mirrorBoneName('hand.L'), 'hand.R');
  assert.equal(mirrorBoneName('LeftFoot'), 'RightFoot');
  assert.equal(mirrorBoneName('spine'), null);
});

function skinMesh() {
  return torus(4, 3, {
    a: () => [0.5, 0.2, 0, 0, 0.1, 0.4, 0.3, 0, 0, 0, 0, 0],
    b: () => [0.5, 0.2, 0, 0, 0.1, 0.4, 0.3, 0, 0, 0, 0, 0],
    c: () => [0.5, 0.2, 0, 0, 0.1, 0.4, 0.3, 0, 0, 0, 0, 0],
  });
}

test('normalize makes every nonzero vertex sum to 1 and reports the zero ones', () => {
  const mesh = skinMesh();
  const result = normalizeWeights(mesh, { groups: ['a', 'b', 'c'] });
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const total = ['a', 'b', 'c'].reduce((acc, name) => acc + result.weights[name][vertex], 0);
    if (vertex === 2 || vertex === 3 || vertex >= 7) assert.equal(total, 0);
    else assert.ok(Math.abs(total - 1) < 1e-6, `vertex ${vertex} sums to ${total}`);
  }
  assert.equal(result.summary.problems.zero.count, 7);
  assert.deepEqual(result.summary.problems.zero.vertices.slice(0, 3), [2, 3, 7]);
});

test('normalize keeps locked groups and scales the rest; overflow is reported', () => {
  const mesh = torus(4, 3, {
    root: () => [0.4, 0.4, 0.8, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    a: () => [0.3, 0.1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    b: () => [0.1, 0.1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    pin: () => [0, 0, 0.6, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  const result = normalizeWeights(mesh, { groups: ['root', 'a', 'b', 'pin'], lockedGroups: ['root', 'pin'] });
  assert.ok(Math.abs(result.weights.root[0] - 0.4) < 1e-7);
  assert.ok(Math.abs(result.weights.root[0] + result.weights.a[0] + result.weights.b[0] - 1) < 1e-6);
  assert.ok(Math.abs(result.weights.a[0] / result.weights.b[0] - 3) < 1e-4);
  assert.deepEqual(result.summary.problems.lockedOverflow.vertices, [2]);
  assert.equal(result.weights.a[2], 0.5);
  assert.equal(result.summary.problems.lockedShort.count, 0);
});

test('normalize limits influences and drops tiny values', () => {
  const mesh = torus(4, 3, {
    a: () => [0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    b: () => [0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    c: () => [0.15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    d: () => [0.05, 1e-9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  const limited = normalizeWeights(mesh, { groups: ['a', 'b', 'c', 'd'], maxInfluences: 2 });
  assert.equal(limited.weights.c[0], 0);
  assert.equal(limited.weights.d[0], 0);
  assert.ok(Math.abs(limited.weights.a[0] - 0.625) < 1e-6);
  const loose = normalizeWeights(mesh, { groups: ['a', 'b', 'c', 'd'], epsilon: 0.1 });
  assert.equal(loose.weights.d[0], 0);
  assert.equal(loose.summary.problems.zero.vertices.includes(1), true);
});

test('autoNormalize runs after an edit and locks the gradient group', () => {
  const mesh = torus(4, 3, {
    a: () => new Float32Array(12).fill(0.5),
    b: () => new Float32Array(12).fill(0.5),
  });
  const result = gradientWeights(mesh, { group: 'a', from: [-3, 0, 0], to: [3, 0, 0], fromValue: 0, toValue: 1, autoNormalize: { groups: ['a', 'b'] } });
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    assert.ok(Math.abs(result.weights.a[vertex] + result.weights.b[vertex] - 1) < 1e-6);
  }
  const blurred = blurWeights(mesh, { groups: ['a'], autoNormalize: { groups: ['a', 'b'], maxInfluences: 1 } });
  assert.ok(blurred.summary.normalize);
});

test('every tool is deterministic and leaves its input alone', () => {
  const mesh = torus(8, 6, { 'a.L': spike, 'a.R': spike });
  const snapshot = JSON.stringify(Array.from(vertexGroupWeights(mesh, 'a.L')));
  const runs = [
    () => blurWeights(mesh, { group: 'a.L', iterations: 5, strength: 0.6 }),
    () => averageWeights(mesh, { group: 'a.L', selection: [0, 1, 2] }),
    () => gradientWeights(mesh, { group: 'a.L', from: [0, 0, 0], to: [3, 0, 0], falloff: 'smooth' }),
    () => mirrorWeights(mesh),
    () => normalizeWeights(mesh, { groups: ['a.L', 'a.R'], maxInfluences: 1 }),
  ];
  for (const run of runs) {
    const first = run();
    const second = run();
    for (const name of Object.keys(first.weights)) {
      assert.deepEqual(Buffer.from(first.weights[name].buffer), Buffer.from(second.weights[name].buffer));
    }
  }
  assert.equal(JSON.stringify(Array.from(vertexGroupWeights(mesh, 'a.L'))), snapshot);
});

test('errors say what to pass', () => {
  const mesh = torus(4, 3, { a: spike });
  assert.throws(() => blurWeights({}, {}), /pass a mesh made by createMeshData/);
  assert.throws(() => blurWeights(mesh, {}), /pass group \(one name\) or groups/);
  assert.throws(() => blurWeights(mesh, { group: 'nope' }), /unknown vertex group nope. Known groups: a/);
  assert.throws(() => blurWeights(mesh, { group: 'a', groups: ['a'] }), /not both/);
  assert.throws(() => blurWeights(mesh, { group: 'a', iterations: 0 }), /iterations must be a whole number from 1 to 100/);
  assert.throws(() => blurWeights(mesh, { group: 'a', iterations: 101 }), /iterations must be/);
  assert.throws(() => blurWeights(mesh, { group: 'a', strength: 2 }), /strength must be a number from 0 to 1/);
  assert.throws(() => blurWeights(mesh, { group: 'a', bogus: 1 }), /unknown option bogus/);
  assert.throws(() => blurWeights(mesh, { group: 'a', selection: [99] }), /vertices 0 to 11/);
  assert.throws(() => blurWeights(mesh, { group: 'a', selection: [] }), /selection holds no vertices/);
  assert.throws(() => averageWeights(mesh, { groups: ['a', 'a'] }), /twice/);
  assert.throws(() => gradientWeights(mesh, { group: 'a', from: [0, 0, 0], to: [0, 0, 0] }), /same point/);
  assert.throws(() => gradientWeights(mesh, { group: 'a', from: [0, 0], to: [1, 0, 0] }), /from must be a point/);
  assert.throws(() => gradientWeights(mesh, { group: 'a', from: [0, 0, 0], to: [1, 0, 0], falloff: 'cubic' }), /falloff must be one of linear, smooth/);
  assert.throws(() => mirrorWeights(mesh, { axis: 'w' }), /axis must be one of x, y, z/);
  assert.throws(() => mirrorWeights(mesh, { direction: 'left' }), /direction must be/);
  assert.throws(() => mirrorWeights(mesh, { tolerance: 5 }), /tolerance must be a number from 0.000001 to 1/);
  assert.throws(() => normalizeWeights(mesh, { groups: ['a'], lockedGroups: ['zzz'] }), /unknown locked group zzz/);
  assert.throws(() => normalizeWeights(mesh, { groups: ['a'], maxInfluences: 0 }), /maxInfluences must be/);
});

test('counts are bounded', () => {
  const manyGroups = count => Object.fromEntries(Array.from({ length: count }, (_, index) => [`g${index}`, positions => new Float32Array(positions.length / 3)]));
  const names = count => Array.from({ length: count }, (_, index) => `g${index}`);
  const mesh = torus(4, 3, manyGroups(33));
  assert.throws(() => blurWeights(mesh, { groups: names(33) }), /at most 32 groups/);
  const big = torus(100, 100, manyGroups(32));
  assert.throws(() => blurWeights(big, { groups: names(32), iterations: 100 }), /too much work/);
  assert.throws(() => gradientWeights(mesh, { group: 'fresh', from: [0, 0, 0], to: [1, 0, 0] }), /at most 32/);
});

function withOthers() {
  return torus(8, 6, {
    'arm.L': positions => Array.from({ length: positions.length / 3 }, (_, v) => (v % 3) / 4),
    'arm.R': positions => Array.from({ length: positions.length / 3 }, (_, v) => ((v + 1) % 3) / 4),
    mask: positions => new Float32Array(positions.length / 3).fill(0.9),
    density: positions => new Float32Array(positions.length / 3).fill(0.5),
  });
}

function sameBytes(left, right) {
  return Buffer.compare(Buffer.from(left.buffer, left.byteOffset, left.byteLength), Buffer.from(right.buffer, right.byteOffset, right.byteLength)) === 0;
}

test('autoNormalize and normalizeWeights never touch groups outside the skin list', () => {
  const mesh = withOthers();
  const auto = { groups: ['arm.L', 'arm.R'] };
  const results = [
    blurWeights(mesh, { group: 'arm.L', iterations: 2, autoNormalize: auto }),
    averageWeights(mesh, { group: 'arm.L', selection: [0, 1, 2, 3], autoNormalize: auto }),
    gradientWeights(mesh, { group: 'arm.L', from: [-2, 0, 0], to: [2, 0, 0], autoNormalize: auto }),
    mirrorWeights(mesh, { groups: ['arm.L', 'arm.R'], autoNormalize: auto }),
    normalizeWeights(mesh, { groups: ['arm.L', 'arm.R'] }),
    blurWeights(mesh, { group: 'arm.L', autoNormalize: { bones: ['arm.L', 'arm.R', 'unknown'] } }),
  ];
  for (const result of results) {
    for (const name of ['mask', 'density']) {
      assert.ok(sameBytes(vertexGroupWeights(result.mesh, name), vertexGroupWeights(mesh, name)), `${name} changed`);
      assert.equal(result.weights[name], undefined);
    }
  }
  const blurred = results[0].mesh;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const total = vertexGroupWeights(blurred, 'arm.L')[vertex] + vertexGroupWeights(blurred, 'arm.R')[vertex];
    if (total > 0) assert.ok(Math.abs(total - 1) < 1e-6);
  }
});

test('normalising without naming the skin groups is refused', () => {
  const mesh = withOthers();
  assert.throws(() => normalizeWeights(mesh), /pass groups \(the names of the skin weight groups.*or bones/);
  assert.throws(() => blurWeights(mesh, { group: 'arm.L', autoNormalize: true }), /autoNormalize: true cannot tell skin groups from masks. Pass autoNormalize: \{ groups/);
  assert.throws(() => blurWeights(mesh, { group: 'arm.L', autoNormalize: {} }), /autoNormalize: pass groups/);
  assert.throws(() => blurWeights(mesh, { group: 'arm.L', autoNormalize: { groups: ['arm.R'] } }), /must include every group the edit changes; arm.L is missing/);
  assert.throws(() => normalizeWeights(mesh, { bones: ['spine'] }), /none of the bones \["spine"\] has a vertex group/);
});

test('non-finite numbers are named in errors', () => {
  const mesh = torus(4, 3, { a: spike });
  assert.throws(() => blurWeights(mesh, { group: 'a', strength: NaN }), /got NaN/);
  assert.throws(() => blurWeights(mesh, { group: 'a', iterations: Infinity }), /got Infinity/);
});

test('a locked weight outside 0 to 1 is an input error naming group and vertex', () => {
  const mesh = torus(4, 3, {
    root: () => [0, 0, -0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    a: () => new Float32Array(12).fill(0.5),
  });
  assert.throws(() => normalizeWeights(mesh, { groups: ['root', 'a'], lockedGroups: ['root'] }), /locked group root holds weight -0.3\d* at vertex 2/);
  assert.doesNotThrow(() => normalizeWeights(mesh, { groups: ['root', 'a'], lockedGroups: ['root'], selection: [0, 1] }));
});

test('mirror refuses a tolerance past 10 percent of the mesh size', () => {
  const mesh = torus(8, 6, { 'arm.L': spike });
  assert.throws(() => mirrorWeights(mesh, { tolerance: 0.9 }), /more than 10 percent of the mesh size.*Pass at most 0\.\d+/);
});

test('mirror gives a centre vertex the mean of different left and right weights', () => {
  const mesh = torus(8, 6, {
    'arm.L': positions => Array.from({ length: positions.length / 3 }, (_, v) => 0.1 + 0.01 * (v % 7)),
    'arm.R': positions => Array.from({ length: positions.length / 3 }, (_, v) => 0.6 - 0.02 * (v % 5)),
  });
  const result = mirrorWeights(mesh);
  const leftBefore = vertexGroupWeights(mesh, 'arm.L');
  const rightBefore = vertexGroupWeights(mesh, 'arm.R');
  let centre = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (Math.abs(mesh.positions[vertex * 3]) > 1e-4) continue;
    centre++;
    const mean = (leftBefore[vertex] + rightBefore[vertex]) / 2;
    assert.ok(Math.abs(result.weights['arm.L'][vertex] - mean) < 1e-6);
    assert.ok(Math.abs(result.weights['arm.R'][vertex] - mean) < 1e-6);
    assert.notEqual(leftBefore[vertex], rightBefore[vertex]);
  }
  assert.ok(centre > 0);
});

// A strip of `columns` quads along x, one unit apart, two vertices (y = 0 and y = 1) per column: vertex = column * 2 + row.
function strip(columns, groups = {}) {
  const positions = new Float32Array((columns + 1) * 2 * 3);
  for (let column = 0; column <= columns; column++) {
    positions.set([column, 0, 0], column * 2 * 3);
    positions.set([column, 1, 0], (column * 2 + 1) * 3);
  }
  const corners = [];
  for (let column = 0; column < columns; column++) corners.push(column * 2, (column + 1) * 2, (column + 1) * 2 + 1, column * 2 + 1);
  const point = {};
  for (const [name, values] of Object.entries(groups)) point[GROUP_PREFIX + name] = { data: Float32Array.from(values), size: 1 };
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from({ length: columns + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(corners),
    attributes: { point },
  });
}

test('clean zeroes only the weights under the threshold and keeps one equal to it', () => {
  const mesh = strip(2, { a: [0.05, 0.5, 0.1, 0.02, 0.9, 0.099], b: [0.04, 0.2, 0.3, 0.01, 0.1, 0.5] });
  const one = cleanWeights(mesh, { group: 'a', threshold: Math.fround(0.1) });
  assert.deepEqual(Array.from(one.weights.a), [0, Math.fround(0.5), Math.fround(0.1), 0, Math.fround(0.9), 0]);
  assert.equal(one.weights.b, undefined);
  assert.equal(one.summary.changedVertices, 3);
  assert.equal(one.summary.emptied, 3);
  const all = cleanWeights(mesh, { allGroups: true, threshold: 0.15 });
  assert.deepEqual(Array.from(all.weights.b), [0, Math.fround(0.2), Math.fround(0.3), 0, 0, Math.fround(0.5)]);
  assert.deepEqual(Array.from(vertexGroupWeights(mesh, 'a')), [0.05, 0.5, 0.1, 0.02, 0.9, 0.099].map(Math.fround));
});

test('clean counts the vertices it left with no weight at all', () => {
  const mesh = strip(2, { a: [0.05, 0.5, 0.05, 0.05, 0.9, 0.02], b: [0.04, 0.5, 0.3, 0.2, 0, 0] });
  const result = cleanWeights(mesh, { groups: ['a', 'b'], threshold: 0.1 });
  assert.equal(result.summary.emptied, 2, 'vertices 0 and 5 end with every group at 0; vertex 4 keeps a');
  assert.equal(cleanWeights(mesh, { groups: ['a', 'b'], threshold: 0.1, selection: [0] }).summary.emptied, 1);
  assert.equal(cleanWeights(mesh, { groups: ['a', 'b'], threshold: 0 }).summary.emptied, 0);
});

test('clean honours the selection and rejects bad input', () => {
  const mesh = strip(2, { a: [0.05, 0.5, 0.05, 0.02, 0.9, 0.01] });
  const held = cleanWeights(mesh, { group: 'a', threshold: 0.1, selection: [0] });
  assert.equal(held.weights.a[0], 0);
  assert.equal(held.weights.a[2], Math.fround(0.05));
  assert.throws(() => cleanWeights(mesh, { group: 'a', threshold: 2 }), /threshold must be a number from 0 to 1/);
  assert.throws(() => cleanWeights(mesh, { group: 'nope' }), /unknown vertex group nope/);
  assert.throws(() => cleanWeights(mesh, { allGroups: true, group: 'a' }), /not both/);
  assert.throws(() => cleanWeights(mesh, {}), /pass group/);
});

test('limit keeps the N largest skin weights and the vertex sums to 1', () => {
  const names = ['a', 'b', 'c', 'd'];
  const mesh = strip(1, {
    a: [0.4, 0.1, 0.25, 0],
    b: [0.3, 0.2, 0.25, 0],
    c: [0.2, 0.3, 0.25, 1],
    d: [0.1, 0.4, 0.25, 0],
  });
  const result = limitWeights(mesh, { groups: names, maxInfluences: 2 });
  const vertex0 = names.map(name => result.weights[name][0]);
  assert.ok(Math.abs(vertex0[0] - 0.4 / 0.7) < 1e-6);
  assert.ok(Math.abs(vertex0[1] - 0.3 / 0.7) < 1e-6);
  assert.deepEqual(vertex0.slice(2), [0, 0]);
  const vertex1 = names.map(name => result.weights[name][1]);
  assert.deepEqual(vertex1.map(value => value > 0), [false, false, true, true]);
  for (let vertex = 0; vertex < 4; vertex++) {
    assert.ok(Math.abs(sum(names.map(name => result.weights[name][vertex])) - 1) < 1e-6);
  }
  const one = limitWeights(mesh, { groups: names, maxInfluences: 1 });
  assert.deepEqual(names.map(name => one.weights[name][0]), [1, 0, 0, 0]);
});

test('limit breaks a tie by keeping the group listed first', () => {
  const mesh = strip(1, { a: [0.5, 0.5, 0.5, 0.5], b: [0.5, 0.5, 0.5, 0.5], c: [0.5, 0.5, 0.5, 0.5] });
  const forward = limitWeights(mesh, { groups: ['a', 'b', 'c'], maxInfluences: 1 });
  assert.deepEqual(['a', 'b', 'c'].map(name => forward.weights[name][0]), [1, 0, 0]);
  const reordered = limitWeights(mesh, { groups: ['c', 'b', 'a'], maxInfluences: 1 });
  assert.deepEqual(['a', 'b', 'c'].map(name => reordered.weights[name][0]), [0, 0, 1]);
});

test('limit needs maxInfluences from 1 to 8', () => {
  const mesh = strip(1, { a: [1, 1, 1, 1] });
  assert.throws(() => limitWeights(mesh, { groups: ['a'] }), /maxInfluences must be a whole number from 1 to 8; got nothing/);
  assert.throws(() => limitWeights(mesh, { groups: ['a'], maxInfluences: 9 }), /from 1 to 8; got 9/);
  assert.throws(() => limitWeights(mesh, { groups: ['a'], maxInfluences: 1.5 }), /whole number/);
});

test('transfer copies a group at coincident vertices and takes the nearest elsewhere', () => {
  const source = strip(2, { arm: [0, 0.25, 0.5, 0.75, 1, 0.5] });
  const target = createMeshData({
    positions: Float32Array.from([2, 0, 0, 0, 1, 0, 0.9, 0.1, 0, 1.6, 1, 0.2]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
  });
  const result = transferWeights(target, { source, group: 'arm' });
  assert.deepEqual(Array.from(result.weights.arm), [1, 0.25, 0.5, 0.5]);
  assert.deepEqual(vertexGroupNames(result.mesh), ['arm']);
  assert.deepEqual(vertexGroupNames(target), []);
  const limited = transferWeights(target, { source, group: 'arm', maxDistance: 0.3 });
  assert.deepEqual(Array.from(limited.weights.arm), [1, 0.25, 0.5, 0]);
  assert.equal(limited.summary.skipped, 1);
});

test('transfer takes the lowest source vertex index when two are equally near', () => {
  const target = createMeshData({
    positions: Float32Array.from([1, 0, 0, 1, 5, 0, 2, 5, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
  });
  const sourceOf = positions => createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
    attributes: { point: { [GROUP_PREFIX + 'arm']: { data: Float32Array.from([0.25, 0.75, 0]), size: 1 } } },
  });
  const first = transferWeights(target, { source: sourceOf([0, 0, 0, 2, 0, 0, 9, 9, 9]), group: 'arm', selection: [0] });
  assert.equal(first.weights.arm[0], 0.25);
  const swapped = transferWeights(target, { source: sourceOf([2, 0, 0, 0, 0, 0, 9, 9, 9]), group: 'arm', selection: [0] });
  assert.equal(swapped.weights.arm[0], 0.25);
});

test('transfer reports the vertex cap and bad input', () => {
  const mesh = strip(1, { a: [1, 1, 1, 1] });
  assert.throws(() => transferWeights(mesh, { group: 'a' }), /pass a mesh made by createMeshData/);
  assert.throws(() => transferWeights(mesh, { source: mesh, group: 'missing' }), /unknown vertex group missing/);
  const huge = { ...mesh, vertexCount: 300000 };
  assert.throws(() => transferWeights(mesh, { source: huge, group: 'a' }), /the cap is 200000 each and 50000000 for the two multiplied/);
});

test('sample reads the weights at a vertex or at the nearest vertex to a point', () => {
  const mesh = strip(2, { a: [0, 0.25, 0.5, 0.75, 1, 0.5], b: [1, 0, 0, 0, 0, 0] });
  assert.deepEqual(sampleWeights(mesh, { vertex: 3 }), { vertex: 3, distance: 0, weights: { a: 0.75, b: 0 } });
  const spot = sampleWeights(mesh, { point: [1.9, 0.1, 0], group: 'a' });
  assert.equal(spot.vertex, 4);
  assert.ok(Math.abs(spot.distance - Math.hypot(0.1, 0.1)) < 1e-6);
  assert.deepEqual(spot.weights, { a: 1 });
  assert.throws(() => sampleWeights(mesh, {}), /vertex \(an index\) or point/);
  assert.throws(() => sampleWeights(mesh, { vertex: 1, point: [0, 0, 0] }), /one of the two/);
  assert.throws(() => sampleWeights(mesh, { vertex: 6 }), /vertex must be a whole number from 0 to 5; got 6/);
  assert.throws(() => sampleWeights(mesh, { point: [0, 0] }), /three finite numbers/);
});

// One row of columns 0 to 6 (two vertices each); the seed is 1 on one column. Every value below was computed once and pinned.
function smearRow(seedColumn, stroke) {
  const seed = Array.from({ length: 14 }, (_, vertex) => (Math.floor(vertex / 2) === seedColumn ? 1 : 0));
  const result = smearWeights(strip(6, { skin: seed }), { group: 'skin', stroke, radius: 1.5 });
  return Array.from({ length: 7 }, (_, column) => result.weights.skin[column * 2]);
}

function assertClose(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-6, `column ${index}: ${value} is not ${expected[index]}`));
}

test('smear drags weight along the stroke by pinned amounts, inside the radius only', () => {
  const short = smearRow(0, [[0, 0.5, 0], [1, 0.5, 0]]);
  assertClose(short, [1, 0.398012, 0.021256, 0, 0, 0, 0]);
  assert.equal(short[3], 0, 'column 3 is 2 from the stroke end, outside the radius of 1.5');
  assert.ok(short[2] > 0, 'column 2 is 1 from the stroke end, inside the radius');
});

test('smear carries further on a longer stroke', () => {
  const long = smearRow(0, [[0, 0.5, 0], [3, 0.5, 0]]);
  assertClose(long, [1, 0.538525, 0.270593, 0.084336, 0.003389, 0, 0]);
  const short = smearRow(0, [[0, 0.5, 0], [1, 0.5, 0]]);
  assert.ok(long[2] > short[2] && long[3] > short[3]);
});

test('smear in the opposite direction gives the mirrored result and never pushes weight backwards', () => {
  const forward = smearRow(0, [[0, 0.5, 0], [3, 0.5, 0]]);
  const backward = smearRow(6, [[6, 0.5, 0], [3, 0.5, 0]]);
  assertClose(backward, [...forward].reverse());
  const against = smearRow(0, [[3, 0.5, 0], [0, 0.5, 0]]);
  assertClose(against.slice(1), [0, 0, 0, 0, 0, 0]);
});

test('smear copies the value behind a point, so a group total can grow', () => {
  const seed = Array.from({ length: 14 }, (_, vertex) => (vertex < 2 ? 1 : 0));
  const result = smearWeights(strip(6, { skin: seed }), { group: 'skin', stroke: [[0, 0.5, 0], [3, 0.5, 0]], radius: 1.5 });
  assert.ok(sum(result.weights.skin) > sum(seed));
});

test('smear moves less with lower strength, stays inside the selection and is deterministic', () => {
  const seed = Array.from({ length: 18 }, (_, vertex) => (vertex < 2 ? 1 : 0));
  const mesh = strip(8, { skin: seed });
  const stroke = [[0, 0.5, 0], [4, 0.5, 0]];
  const full = smearWeights(mesh, { group: 'skin', stroke, radius: 1.5 });
  const soft = smearWeights(mesh, { group: 'skin', stroke, radius: 1.5, strength: 0.4 });
  assert.ok(soft.weights.skin[2] < full.weights.skin[2]);
  const none = smearWeights(mesh, { group: 'skin', stroke, radius: 1.5, strength: 0 });
  assert.deepEqual(Array.from(none.weights.skin), seed);
  const held = smearWeights(mesh, { group: 'skin', stroke, radius: 1.5, selection: [0, 1, 2, 3] });
  for (let vertex = 4; vertex < 18; vertex++) assert.equal(held.weights.skin[vertex], 0);
  assert.deepEqual(Array.from(smearWeights(mesh, { group: 'skin', stroke, radius: 1.5 }).weights.skin), Array.from(full.weights.skin));
});

test('smear rejects a bad stroke, radius or size', () => {
  const mesh = strip(2, { skin: [1, 1, 0, 0, 0, 0] });
  assert.throws(() => smearWeights(mesh, { group: 'skin', radius: 1 }), /stroke must be a list of 2 to 64 points/);
  assert.throws(() => smearWeights(mesh, { group: 'skin', stroke: [[0, 0, 0], [1, 0]], radius: 1 }), /stroke\[1\] must be a point/);
  assert.throws(() => smearWeights(mesh, { group: 'skin', stroke: [[0, 0, 0], [1, 0, 0]] }), /radius must be a number above 0/);
  assert.throws(() => smearWeights(mesh, { group: 'skin', stroke: [[0, 0, 0], [0, 0, 0]], radius: 1 }), /no length/);
  assert.throws(() => smearWeights(mesh, { group: 'skin', stroke: [[0, 0, 0], [500, 0, 0]], radius: 1 }), /at most 256/);
  assert.throws(() => smearWeights(mesh, { group: 'skin', stroke: [[0, 0, 0], [1, 0, 0]], radius: 1, strength: 2 }), /strength must be a number from 0 to 1/);
});

// Group management (#3752): rename, delete and lock.
const ROOT = [0.4, 0.4, 0.8, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const ARM = [0.3, 0.1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const LEG = [0.1, 0.1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const PIN = [0, 0, 0.6, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function managedMesh() {
  return torus(4, 3, { root: () => ROOT, arm: () => ARM, leg: () => LEG, pin: () => PIN });
}

function column(mesh, name) {
  return Array.from(vertexGroupWeights(mesh, name));
}

test('rename keeps the values and the place of the group and leaves the input alone', () => {
  const mesh = managedMesh();
  const result = renameWeightGroup(mesh, { from: 'arm', to: 'shoulder' });
  assert.deepEqual(vertexGroupNames(result.mesh), ['root', 'shoulder', 'leg', 'pin']);
  assert.deepEqual(column(result.mesh, 'shoulder'), column(mesh, 'arm'));
  assert.deepEqual(Array.from(result.weights.shoulder), Array.from(Float32Array.from(ARM)));
  assert.deepEqual(vertexGroupNames(mesh), ['root', 'arm', 'leg', 'pin']);
  assert.notEqual(vertexGroupWeights(result.mesh, 'shoulder'), vertexGroupWeights(mesh, 'arm'));
  assert.deepEqual(result.summary, { changedVertices: 0, maxChange: 0, renamed: { from: 'arm', to: 'shoulder' } });
  assert.deepEqual(column(result.mesh, 'leg'), column(mesh, 'leg'));
});

test('rename refuses an unknown source, a taken or equal target and bad input', () => {
  const mesh = managedMesh();
  assert.throws(() => renameWeightGroup(mesh, { from: 'nope', to: 'x' }), /unknown vertex group nope. Known groups: root, arm, leg, pin/);
  assert.throws(() => renameWeightGroup(mesh, { from: 'arm', to: 'leg' }), /a vertex group named leg already exists/);
  assert.throws(() => renameWeightGroup(mesh, { from: 'arm', to: 'arm' }), /same name as from/);
  assert.throws(() => renameWeightGroup(mesh, { from: 'arm' }), /to must be a group name/);
  assert.throws(() => renameWeightGroup(mesh, { from: '', to: 'x' }), /from must be a group name/);
  assert.throws(() => renameWeightGroup(mesh, { from: 'arm', to: 'x', extra: 1 }), /unknown option extra/);
  assert.throws(() => renameWeightGroup({}, { from: 'arm', to: 'x' }), /pass a mesh made by createMeshData/);
});

test('delete removes the groups and keeps every other value and the order', () => {
  const mesh = managedMesh();
  const result = deleteWeightGroups(mesh, { groups: ['leg', 'arm'] });
  assert.deepEqual(vertexGroupNames(result.mesh), ['root', 'pin']);
  assert.deepEqual(column(result.mesh, 'root'), column(mesh, 'root'));
  assert.deepEqual(column(result.mesh, 'pin'), column(mesh, 'pin'));
  assert.deepEqual(result.weights, {});
  assert.deepEqual(result.summary, { changedVertices: 0, maxChange: 0, deleted: ['leg', 'arm'] });
  assert.deepEqual(vertexGroupNames(mesh), ['root', 'arm', 'leg', 'pin']);
});

test('delete with renormalize rescales what stays, around locked groups', () => {
  const mesh = managedMesh();
  const plain = deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { groups: ['root', 'leg'] } });
  assert.ok(Math.abs(plain.weights.root[0] - 0.8) < 1e-6);
  assert.ok(Math.abs(plain.weights.leg[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(plain.weights.root[2] - 0.8 / 1.3) < 1e-6);
  assert.equal(plain.summary.changedVertices, 3);
  assert.deepEqual(plain.summary.deleted, ['arm']);
  const locked = deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { groups: ['root', 'leg'], lockedGroups: ['root'] } });
  assert.equal(locked.weights.root[0], Math.fround(0.4));
  assert.ok(Math.abs(locked.weights.leg[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(locked.weights.leg[2] - 0.2) < 1e-6);
  assert.deepEqual(column(locked.mesh, 'root'), column(mesh, 'root'));
});

test('delete with locked groups that already sum past 1 leaves that vertex as it was and reports it', () => {
  const mesh = managedMesh();
  const result = deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { groups: ['root', 'leg', 'pin'], lockedGroups: ['root', 'pin'] } });
  assert.deepEqual(result.summary.problems.lockedOverflow.vertices, [2]);
  assert.equal(result.weights.leg[2], Math.fround(0.5));
  assert.ok(Math.abs(result.weights.leg[0] - 0.6) < 1e-6);
});

test('delete refuses unknown groups, a delete-and-keep clash, renormalize: true and bad input', () => {
  const mesh = managedMesh();
  assert.throws(() => deleteWeightGroups(mesh, {}), /pass group \(one name\) or groups/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['nope'] }), /unknown vertex group nope/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm', 'arm'] }), /twice/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm'], renormalize: true }), /renormalize: true cannot tell skin groups/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { groups: ['arm', 'leg'] } }), /lists arm, which this call deletes/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { groups: ['leg'], bogus: 1 } }), /unknown option bogus/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm'], renormalize: { lockedGroups: ['root'] } }), /pass groups/);
  assert.throws(() => deleteWeightGroups(mesh, { groups: ['arm'], extra: 1 }), /unknown option extra/);
});

test('every edit tool leaves a locked group byte for byte and changes it when unlocked', () => {
  const mesh = torus(4, 3, {
    root: () => [0.5, 0.2, 0.1, 0.4, 0, 0.3, 0.5, 0.2, 0.1, 0.4, 0, 0.3],
    a: () => [1, 0, 0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0],
  });
  const stroke = [[2, 0, 0], [0, 0, 2]];
  const source = torus(4, 3, { root: () => new Array(12).fill(0.7), a: () => new Array(12).fill(0.2) });
  const runs = {
    blurWeights: options => blurWeights(mesh, { groups: ['root', 'a'], iterations: 2, ...options }),
    averageWeights: options => averageWeights(mesh, { groups: ['root', 'a'], ...options }),
    cleanWeights: options => cleanWeights(mesh, { groups: ['root', 'a'], threshold: 0.35, ...options }),
    smearWeights: options => smearWeights(mesh, { groups: ['root', 'a'], stroke, radius: 1.5, ...options }),
    transferWeights: options => transferWeights(mesh, { source, groups: ['root', 'a'], ...options }),
  };
  for (const [name, run] of Object.entries(runs)) {
    const open = run({});
    assert.notDeepEqual(column(open.mesh, 'root'), column(mesh, 'root'), `${name} should change root when it is not locked`);
    const held = run({ lockedGroups: ['root'] });
    assert.deepEqual(column(held.mesh, 'root'), column(mesh, 'root'), `${name} changed a locked group`);
    assert.equal(held.weights.root, undefined, `${name} reported a locked group as written`);
    assert.deepEqual(Array.from(held.weights.a), Array.from(open.weights.a), `${name} must still edit the unlocked group the same way`);
    assert.throws(() => run({ lockedGroups: ['root', 'a'] }), /every group named is in lockedGroups/);
  }
});

test('gradient refuses to write a locked group and mirror skips one', () => {
  const mesh = torus(8, 6, {
    'arm.L': positions => Array.from({ length: 48 }, (_, vertex) => (positions[vertex * 3] > 0.01 ? 1 : 0)),
    'arm.R': () => new Array(48).fill(0),
  });
  assert.throws(() => gradientWeights(mesh, { group: 'arm.L', from: [0, 0, 0], to: [1, 0, 0], lockedGroups: ['arm.L'] }), /group arm.L is in lockedGroups/);
  const open = mirrorWeights(mesh, { direction: '+to-' });
  assert.ok(column(open.mesh, 'arm.R').some(value => value > 0));
  const held = mirrorWeights(mesh, { direction: '+to-', lockedGroups: ['arm.R'] });
  assert.deepEqual(column(held.mesh, 'arm.R'), column(mesh, 'arm.R'));
  assert.deepEqual(column(held.mesh, 'arm.L'), column(open.mesh, 'arm.L'));
  assert.throws(() => mirrorWeights(mesh, { lockedGroups: ['zzz'] }), /unknown locked group zzz/);
});

test('autoNormalize after an edit scales the others around a locked group', () => {
  const mesh = torus(4, 3, {
    root: () => new Array(12).fill(0.4),
    a: () => [0.6, 0, 0.6, 0, 0.6, 0, 0.6, 0, 0.6, 0, 0.6, 0],
    b: () => [0, 0.6, 0, 0.6, 0, 0.6, 0, 0.6, 0, 0.6, 0, 0.6],
  });
  const skin = { groups: ['root', 'a', 'b'] };
  const held = blurWeights(mesh, { group: 'a', lockedGroups: ['root'], autoNormalize: skin });
  assert.deepEqual(column(held.mesh, 'root'), column(mesh, 'root'));
  // The blur empties a and b at vertices 4 and 10; with root locked at 0.4 nothing can fill the rest, so they are reported.
  assert.deepEqual(held.summary.normalize.lockedShort.vertices, [4, 10]);
  for (let vertex = 0; vertex < 12; vertex++) {
    const total = held.weights.root[vertex] + held.weights.a[vertex] + held.weights.b[vertex];
    const expected = vertex === 4 || vertex === 10 ? 0.4 : 1;
    assert.ok(Math.abs(total - expected) < 1e-6, `vertex ${vertex} sums to ${total}`);
  }
  assert.ok(held.weights.b[3] > 0 && held.weights.b[3] < 0.6, `b at vertex 3 was scaled down to make room, got ${held.weights.b[3]}`);
  const free = blurWeights(mesh, { group: 'a', autoNormalize: skin });
  assert.notDeepEqual(column(free.mesh, 'root'), column(mesh, 'root'));
});
