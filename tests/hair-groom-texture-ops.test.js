import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadHairTextureOps } from '../src/mesh.js';

const { frizzStrands, noiseStrands, trimStrandsToPlane } = await loadHairTextureOps();

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lengthOf = points => points.slice(1).reduce((sum, point, index) => sum + distance(point, points[index]), 0);
const digest = strands => createHash('sha256').update(JSON.stringify(strands)).digest('hex');
const upward = (x, z, count = 6, top = 1) => Array.from({ length: count }, (_, index) => [x, (top * index) / (count - 1), z]);
const fan = () => [upward(0, 0), upward(0.1, 0), upward(0, 0.1), upward(0.1, 0.1)];

test('the loader gives the three ops', () => {
  for (const op of [frizzStrands, noiseStrands, trimStrandsToPlane]) assert.equal(typeof op, 'function');
});

test('trim to a plane: straight strands end exactly on y = 0.5 with the right length', () => {
  const input = fan();
  const { strands, report } = trimStrandsToPlane(input, { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.equal(strands.length, 4);
  for (const points of strands) {
    assert.ok(Math.abs(points.at(-1)[1] - 0.5) < 1e-12);
    assert.ok(Math.abs(lengthOf(points) - 0.5) < 1e-12);
    assert.deepEqual(points[0], [points[0][0], 0, points[0][2]]);
  }
  assert.equal(strands[0].length, 4);
  assert.deepEqual(report, { strandCount: 4, cut: 4, untouched: 0, rootBeyond: 0, removed: 0, keptIndexes: [0, 1, 2, 3] });
});

test('trim: the direction of the normal decides which side is cut, and its length does not matter', () => {
  const { strands } = trimStrandsToPlane([upward(0, 0)], { point: [0, 0.5, 0], normal: [0, 7, 0] });
  assert.ok(Math.abs(strands[0].at(-1)[1] - 0.5) < 1e-12);
  const flipped = trimStrandsToPlane([upward(0, 0)], { point: [0, 0.5, 0], normal: [0, -1, 0], rootBeyond: 'keep' });
  assert.deepEqual(flipped.strands[0], upward(0, 0));
  assert.equal(flipped.report.rootBeyond, 1);
});

test('trim: a point exactly on the plane stays the end and gets no twin', () => {
  const { strands } = trimStrandsToPlane([upward(0, 0, 5)], { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.deepEqual(strands[0], [[0, 0, 0], [0, 0.25, 0], [0, 0.5, 0]]);
});

test('trim: a strand that crosses twice is cut at the first crossing', () => {
  const weaving = [[0, 0, 0], [0, 0.4, 0], [0, 0.6, 0], [0, 0.4, 0], [0, 0.8, 0]];
  const { strands } = trimStrandsToPlane([weaving], { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.equal(strands[0].length, 3);
  assert.ok(Math.abs(strands[0][2][1] - 0.5) < 1e-12);
  assert.deepEqual(strands[0].slice(0, 2), weaving.slice(0, 2));
});

test('trim: a root beyond the plane is removed and counted, or kept untouched', () => {
  const input = [upward(0, 0), upward(0.1, 0, 6, 1).map(point => [point[0], point[1] + 0.6, point[2]])];
  const removed = trimStrandsToPlane(input, { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.equal(removed.strands.length, 1);
  assert.deepEqual(removed.report, { strandCount: 2, cut: 1, untouched: 0, rootBeyond: 1, removed: 1, keptIndexes: [0] });
  const kept = trimStrandsToPlane(input, { point: [0, 0.5, 0], normal: [0, 1, 0], rootBeyond: 'keep' });
  assert.equal(kept.strands.length, 2);
  assert.deepEqual(kept.strands[1], input[1]);
  assert.deepEqual(kept.report.keptIndexes, [0, 1]);
  assert.equal(kept.report.removed, 0);
});

test('trim: a beyond-root strand that comes back below the plane is not cut', () => {
  const dips = [[0, 0.8, 0], [0, 0.2, 0], [0, 0.9, 0]];
  const { strands, report } = trimStrandsToPlane([dips], { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.equal(strands.length, 0);
  assert.equal(report.rootBeyond, 1);
});

test('trim: a root on the plane with the strand leaving it counts as nothing left', () => {
  const { strands, report } = trimStrandsToPlane([upward(0, 0)], { point: [0, 0, 0], normal: [0, 1, 0] });
  assert.equal(strands.length, 0);
  assert.equal(report.rootBeyond, 1);
});

test('trim: strands that never cross are copies, not the same arrays', () => {
  const input = [upward(0, 0, 4, 0.3)];
  const { strands, report } = trimStrandsToPlane(input, { point: [0, 0.5, 0], normal: [0, 1, 0] });
  assert.deepEqual(strands, input);
  assert.notEqual(strands[0], input[0]);
  assert.notEqual(strands[0][1], input[0][1]);
  assert.equal(report.untouched, 1);
  assert.equal(report.cut, 0);
});

test('trim works on a tilted plane: the cut point lies on it', () => {
  const normal = [1, 1, 0];
  const { strands } = trimStrandsToPlane([[[0, 0, 0], [2, 2, 0]]], { point: [1, 0, 0], normal });
  assert.ok(Math.abs(strands[0].at(-1)[0] - 0.5) < 1e-12);
  assert.ok(Math.abs(strands[0].at(-1)[1] - 0.5) < 1e-12);
});

test('trim with resample keeps every strand on its original point count, root and cut exact', () => {
  const { strands } = trimStrandsToPlane(fan(), { point: [0, 0.5, 0], normal: [0, 1, 0], resample: true });
  for (const points of strands) {
    assert.equal(points.length, 6);
    assert.ok(Math.abs(points.at(-1)[1] - 0.5) < 1e-12);
    assert.ok(Math.abs(points[1][1] - 0.1) < 1e-12);
    assert.equal(points[0][1], 0);
  }
});

test('frizz with amplitude 0 is byte-identical and a copy', () => {
  const input = fan();
  const { strands, report } = frizzStrands(input, { amplitude: 0 });
  assert.equal(digest(strands), digest(input));
  assert.notEqual(strands[0], input[0]);
  assert.equal(report.moved, 0);
  assert.equal(report.maxDisplacement, 0);
});

test('frizz keeps the root, stays within the amplitude and is sideways to a straight strand', () => {
  const input = fan();
  const amplitude = 0.05;
  const { strands, report } = frizzStrands(input, { amplitude, seed: 3 });
  strands.forEach((points, index) => {
    assert.deepEqual(points[0], input[index][0]);
    points.forEach((point, ring) => {
      const share = ring / 5;
      const offset = point.map((value, axis) => value - input[index][ring][axis]);
      assert.ok(Math.hypot(...offset) <= amplitude * share + 1e-12);
      assert.ok(Math.abs(offset[1]) < 1e-6);
    });
    const tipOffset = points[5].map((value, axis) => value - input[index][5][axis]);
    assert.ok(Math.hypot(...tipOffset) > 0.0005);
  });
  assert.ok(report.maxDisplacement <= amplitude + 1e-12);
  assert.equal(report.moved, 4);
});

test('frizz length change stays under 2 x amplitude per segment', () => {
  const amplitude = 0.04;
  const input = fan();
  const { strands, report } = frizzStrands(input, { amplitude, frequency: 20, seed: 9 });
  strands.forEach((points, index) => {
    assert.ok(Math.abs(lengthOf(points) - 1) <= 2 * amplitude * 5 + 1e-12);
    points.slice(1).forEach((point, ring) => {
      const change = Math.abs(distance(point, points[ring]) - distance(input[index][ring + 1], input[index][ring]));
      assert.ok(change <= 2 * amplitude + 1e-12);
    });
  });
  assert.ok(report.maxLengthChange > 0);
});

test('frizz with preserveLength keeps the total length within 1e-6 and the root fixed', () => {
  const curved = Array.from({ length: 9 }, (_, index) => [Math.sin(index / 4) * 0.3, index * 0.12, 0]);
  const { strands } = frizzStrands([curved], { amplitude: 0.05, seed: 2, preserveLength: true });
  assert.ok(Math.abs(lengthOf(strands[0]) - lengthOf(curved)) < 1e-6);
  assert.deepEqual(strands[0][0], curved[0]);
  strands[0].slice(1).forEach((point, ring) => {
    assert.ok(Math.abs(distance(point, strands[0][ring]) - distance(curved[ring + 1], curved[ring])) < 1e-9);
  });
  assert.notDeepEqual(strands[0], curved);
});

test('frizz: the same seed gives the same bytes, another seed differs, inputs are not mutated', () => {
  const input = fan();
  const before = digest(input);
  const first = frizzStrands(input, { amplitude: 0.05, seed: 4 }).strands;
  assert.equal(digest(input), before);
  assert.equal(digest(frizzStrands(input, { amplitude: 0.05, seed: 4 }).strands), digest(first));
  assert.notEqual(digest(frizzStrands(input, { amplitude: 0.05, seed: 5 }).strands), digest(first));
});

test('frizz: each strand has its own stream and a factor scales or switches one off', () => {
  const input = [upward(0, 0), upward(0, 0)];
  const same = frizzStrands(input, { amplitude: 0.05 }).strands;
  assert.notDeepEqual(same[0], same[1]);
  const { strands } = frizzStrands(input, { amplitude: 0.05, factor: [0, 0.5] });
  assert.deepEqual(strands[0], input[0]);
  const full = same[1][5];
  assert.ok(Math.abs(strands[1][5][0] - full[0] * 0.5) < 1e-12);
  assert.ok(Math.abs(strands[1][5][2] - full[2] * 0.5) < 1e-12);
});

test('frizz profile above 1 keeps the middle calmer than profile 1', () => {
  const input = [upward(0, 0, 11)];
  const flat = frizzStrands(input, { amplitude: 0.1, seed: 6, profile: 1 }).strands[0];
  const steep = frizzStrands(input, { amplitude: 0.1, seed: 6, profile: 4 }).strands[0];
  const sideways = (points, ring) => Math.hypot(points[ring][0], points[ring][2]);
  assert.ok(sideways(steep, 5) < sideways(flat, 5) * 0.2);
  assert.ok(Math.abs(sideways(steep, 10) - sideways(flat, 10)) < 1e-12);
});

test('noise keeps the root, is within the amplitude and is the same for the same seed', () => {
  const input = fan();
  const first = noiseStrands(input, { amplitude: 0.05, scale: 0.3, seed: 8 });
  first.strands.forEach((points, index) => {
    assert.deepEqual(points[0], input[index][0]);
    points.forEach((point, ring) => assert.ok(distance(point, input[index][ring]) <= 0.05 * (ring / 5) + 1e-12));
  });
  assert.ok(first.report.maxDisplacement > 0.005);
  assert.equal(digest(noiseStrands(input, { amplitude: 0.05, scale: 0.3, seed: 8 }).strands), digest(first.strands));
  assert.notEqual(digest(noiseStrands(input, { amplitude: 0.05, scale: 0.3, seed: 9 }).strands), digest(first.strands));
});

test('noise amplitude 0 is byte-identical and does not change the input', () => {
  const input = fan();
  const before = digest(input);
  assert.equal(digest(noiseStrands(input, { amplitude: 0 }).strands), before);
  noiseStrands(input, { amplitude: 0.1 });
  assert.equal(digest(input), before);
});

test('noise: strands 1e-4 apart move almost the same, strands far apart do not', () => {
  const amplitude = 0.05;
  const input = [upward(0.3, 0.2), upward(0.3001, 0.2), upward(2.7, 1.9)];
  const { strands } = noiseStrands(input, { amplitude, scale: 0.4, seed: 5 });
  const move = (strand, ring) => strands[strand][ring].map((value, axis) => value - input[strand][ring][axis]);
  const gap = (a, b, ring) => distance(move(a, ring), move(b, ring));
  assert.ok(gap(0, 1, 5) < amplitude * 1e-3);
  assert.ok(gap(0, 2, 5) > amplitude * 0.1);
});

test('noise mask scales or switches off a strand and the profile shapes the growth', () => {
  const input = [upward(0.3, 0.2), upward(0.3, 0.2)];
  const full = noiseStrands(input, { amplitude: 0.1, scale: 0.3 }).strands;
  const masked = noiseStrands(input, { amplitude: 0.1, scale: 0.3, mask: [0, 0.5] }).strands;
  assert.deepEqual(masked[0], input[0]);
  assert.ok(Math.abs(masked[1][5][0] - input[1][5][0] - (full[1][5][0] - input[1][5][0]) * 0.5) < 1e-12);
  const steep = noiseStrands(input, { amplitude: 0.1, scale: 0.3, profile: 4 }).strands;
  const small = distance(steep[0][2], input[0][2]);
  assert.ok(small < distance(full[0][2], input[0][2]) * 0.5 + 1e-12);
});

test('refusals name the value and what to pass', () => {
  const strands = fan();
  assert.throws(() => frizzStrands(strands, { amplitude: -0.1 }), /frizz\.amplitude.*0 to 100/);
  assert.throws(() => frizzStrands(strands, {}), /frizz\.amplitude/);
  assert.throws(() => frizzStrands(strands, { amplitude: Number.NaN }), /frizz\.amplitude/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, profile: 0 }), /frizz\.profile.*0\.1 to 8/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, frequency: 100 }), /frizz\.frequency/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, seed: -1 }), /frizz\.seed.*whole number/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, factor: [1] }), /frizz\.factor.*one number from 0 to 1 per strand \(4 here\)/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, factor: [1, 1, 2, 1] }), /frizz\.factor\[2\]/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, preserveLength: 'yes' }), /preserveLength.*true or false/);
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, wobble: 1 }), /wobble.*use one of/);
  assert.throws(() => noiseStrands(strands, { amplitude: -1 }), /noise\.amplitude/);
  assert.throws(() => noiseStrands(strands, { amplitude: 1, scale: 0 }), /noise\.scale/);
  assert.throws(() => noiseStrands(strands, { amplitude: 1, mask: [0.5] }), /noise\.mask/);
  assert.throws(() => noiseStrands([[[0, 0, 0], [0, Number.NaN, 0]]], { amplitude: 1 }), /strands\[0\]\[1\]/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, 0, 0], normal: [0, 0, 0] }), /trimToPlane\.normal.*not \[0, 0, 0\]/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, 0, 0] }), /trimToPlane\.normal/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, Infinity, 0], normal: [0, 1, 0] }), /trimToPlane\.point/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, 0, 0], normal: [0, 1, Number.NaN] }), /trimToPlane\.normal/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, 0, 0], normal: [0, 1, 0], rootBeyond: 'drop' }), /rootBeyond.*'remove'/);
  assert.throws(() => trimStrandsToPlane(strands, { point: [0, 0, 0], normal: [0, 1, 0], resample: 3 }), /resample.*true or false/);
});

test('counts over the caps are refused with the number and the limit', () => {
  const tooMany = Array.from({ length: 16385 }, () => upward(0, 0, 2));
  assert.throws(() => frizzStrands(tooMany, { amplitude: 0.1 }), /1 to 16384 strands/);
  assert.throws(() => noiseStrands(tooMany, { amplitude: 0.1 }), /1 to 16384 strands/);
  assert.throws(() => trimStrandsToPlane(tooMany, { point: [0, 0, 0], normal: [0, 1, 0] }), /1 to 16384 strands/);
  assert.throws(() => frizzStrands([upward(0, 0, 257)], { amplitude: 0.1 }), /2 to 256 points \(this one has 257\)/);
  assert.throws(() => frizzStrands([], { amplitude: 0.1 }), /strands/);
});

test('trim with a denormal-length normal still cuts where the plane is', () => {
  const { strands, report } = trimStrandsToPlane([[[0, 0, 0], [1, 0, 0]]], { point: [0.5, 0, 0], normal: [1e-320, 0, 0] });
  assert.equal(report.cut, 1);
  assert.ok(Math.abs(strands[0].at(-1)[0] - 0.5) < 1e-12);
});

test('a factor or mask list with a hole is refused, not read as undefined', () => {
  const strands = [upward(0, 0)];
  assert.throws(() => frizzStrands(strands, { amplitude: 0.1, factor: new Array(1) }), /frizz\.factor\[0\]/);
  assert.throws(() => noiseStrands(strands, { amplitude: 0.1, mask: new Array(1) }), /noise\.mask\[0\]/);
});
