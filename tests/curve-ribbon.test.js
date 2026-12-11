import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { offsetCurve, ribbonCurve, sweepCurve } from '../src/curve-shape.js';

const UNIT_SQUARE = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];

function positionsOf(mesh) {
  return Array.from({ length: mesh.positions.length / 3 }, (_, index) => Array.from(mesh.positions.subarray(index * 3, index * 3 + 3)));
}

function areaOf({ positions, indices }) {
  let area = 0;
  for (let offset = 0; offset < indices.length; offset += 3) {
    const [origin, near, far] = [0, 1, 2].map(corner => positions.subarray(indices[offset + corner] * 3, indices[offset + corner] * 3 + 3));
    const first = [near[0] - origin[0], near[1] - origin[1], near[2] - origin[2]];
    const second = [far[0] - origin[0], far[1] - origin[1], far[2] - origin[2]];
    area += Math.hypot(
      first[1] * second[2] - first[2] * second[1],
      first[2] * second[0] - first[0] * second[2],
      first[0] * second[1] - first[1] * second[0],
    ) / 2;
  }
  return area;
}

function rounded(point) {
  return point.map(value => Math.round(value * 1e9) / 1e9 + 0);
}

function hashOf(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.normals, mesh.uvs, mesh.indices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex');
}

test('a ribbon of a straight 2 long line, 0.5 wide along +Z, has four exact corners and an area of 1', () => {
  const ribbon = ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 0.5, direction: [0, 0, 1] });
  assert.deepEqual(positionsOf(ribbon), [[0, 0, 0], [0, 0, 0.5], [2, 0, 0], [2, 0, 0.5]]);
  assert.deepEqual(Array.from(ribbon.uvs), [0, 0, 0, 1, 1, 0, 1, 1]);
  assert.equal(ribbon.indices.length, 6);
  assert.equal(areaOf(ribbon), 1);
  assert.deepEqual(Array.from(ribbon.normals.subarray(0, 3)), [0, -1, 0]);
});

test('center alignment puts the curve in the middle and flipping the direction flips the side and the normal', () => {
  const centered = ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 0.5, direction: [0, 0, 1], align: 'center' });
  assert.deepEqual(positionsOf(centered), [[0, 0, -0.25], [0, 0, 0.25], [2, 0, -0.25], [2, 0, 0.25]]);
  const flipped = ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 0.5, direction: [0, 0, -1] });
  assert.deepEqual(positionsOf(flipped)[1], [0, 0, -0.5]);
  assert.deepEqual(Array.from(flipped.normals.subarray(0, 3), value => value + 0), [0, 1, 0]);
});

test('a flat curve without a direction extrudes along its own normal, and uv u follows the length', () => {
  const ribbon = ribbonCurve([[0, 0, 0], [1, 0, 0], [1, 3, 0]], { width: 2 });
  assert.deepEqual(positionsOf(ribbon)[1], [0, 0, 2]);
  assert.deepEqual(Array.from(ribbon.uvs.filter((_, index) => index % 4 === 0)), [0, 0.25, 1]);
  assert.equal(areaOf(ribbon), 8);
});

test('a closed ribbon repeats the seam row so u reaches 1 and its wall area is perimeter times width', () => {
  const ribbon = ribbonCurve(UNIT_SQUARE, { width: 0.5, closed: true });
  assert.equal(ribbon.positions.length / 3, 10);
  assert.equal(ribbon.indices.length, 24);
  assert.equal(ribbon.uvs[8 * 2], 1);
  assert.equal(areaOf(ribbon), 2);
  assert.deepEqual(positionsOf(ribbon).slice(8), positionsOf(ribbon).slice(0, 2));
});

test('a ribbon gives the same bytes twice', () => {
  const run = () => ribbonCurve(UNIT_SQUARE, { width: 0.3, closed: true, align: 'center' });
  assert.equal(hashOf(run()), hashOf(run()));
});

test('ribbon errors name the value and what to pass', () => {
  assert.throws(() => ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 1 }), /lie on one line.*Pass direction/);
  assert.throws(() => ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 0, direction: [0, 0, 1] }), /width was 0; pass a number from/);
  assert.throws(() => ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 1, direction: [0, 0, 0] }), /direction was \[0,0,0\]; pass a direction that is not zero/);
  assert.throws(() => ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 1, direction: [1, 0, 0] }), /must not run parallel/);
  assert.throws(() => ribbonCurve([[0, 0, 0], [2, 0, 0]], { direction: [0, 0, 1], align: 'top' }), /align was "top"; pass one of edge, center/);
  assert.throws(() => ribbonCurve([[0, 0, 0], [0, 0, 0]], { direction: [0, 0, 1] }), /points 0 and 1 are the same point/);
  assert.throws(() => ribbonCurve([[0, 0, 0]], { direction: [0, 0, 1] }), /points needs 2 to 256 points/);
  assert.throws(() => ribbonCurve(UNIT_SQUARE, { closed: 'yes' }), /closed must be true or false/);
});

test('a unit square offset outward by 0.5 has the four exact corners of a square of side 2', () => {
  assert.deepEqual(offsetCurve(UNIT_SQUARE, -0.5, { closed: true }).map(rounded), [[-0.5, -0.5, 0], [1.5, -0.5, 0], [1.5, 1.5, 0], [-0.5, 1.5, 0]]);
  assert.deepEqual(offsetCurve(UNIT_SQUARE, 0.25, { closed: true }).map(rounded), [[0.25, 0.25, 0], [0.75, 0.25, 0], [0.75, 0.75, 0], [0.25, 0.75, 0]]);
});

test('an open polyline offset keeps its point count on a mitered corner and gains a corner point when the miter is cut', () => {
  const bent = [[0, 0, 0], [2, 0, 0], [2, 2, 0]];
  assert.deepEqual(offsetCurve(bent, -0.5).map(rounded), [[0, -0.5, 0], [2.5, -0.5, 0], [2.5, 2, 0]]);
  assert.equal(offsetCurve([[0, 0, 0], [10, 0, 0], [0, 1, 0]], -0.1).length, 4);
});

test('a square profile swept along a straight line gives a box with the expected bounds', () => {
  const box = sweepCurve([[0, 0, 0], [0, 0, 4]], { kind: 'poly', radius: 0.5, profile: [[1, 1], [-1, 1], [-1, -1], [1, -1]], resolution: 1 });
  const bounds = positionsOf(box).reduce((range, point) => range.map((entry, axis) => ({ low: Math.min(entry.low, point[axis]), high: Math.max(entry.high, point[axis]) })), [0, 1, 2].map(() => ({ low: Infinity, high: -Infinity })));
  bounds.slice(0, 2).forEach(({ low, high }) => {
    assert.ok(Math.abs(low + 0.5) < 1e-6 && Math.abs(high - 0.5) < 1e-6);
  });
  assert.ok(Math.abs(bounds[2].low) < 1e-6 && Math.abs(bounds[2].high - 4) < 1e-6);
});

function windingAgreesWithNormals({ positions, normals, indices }) {
  for (let offset = 0; offset < indices.length; offset += 3) {
    const [origin, near, far] = [0, 1, 2].map(corner => positions.subarray(indices[offset + corner] * 3, indices[offset + corner] * 3 + 3));
    const first = [near[0] - origin[0], near[1] - origin[1], near[2] - origin[2]];
    const second = [far[0] - origin[0], far[1] - origin[1], far[2] - origin[2]];
    const face = [
      first[1] * second[2] - first[2] * second[1],
      first[2] * second[0] - first[0] * second[2],
      first[0] * second[1] - first[1] * second[0],
    ];
    for (let corner = 0; corner < 3; corner += 1) {
      const normal = normals.subarray(indices[offset + corner] * 3, indices[offset + corner] * 3 + 3);
      if (face[0] * normal[0] + face[1] * normal[1] + face[2] * normal[2] <= 0) return false;
    }
  }
  return true;
}

test('ribbon triangles wind toward their normals, and the front is cross(tangent, direction)', () => {
  const open = ribbonCurve([[0, 0, 0], [2, 0, 0]], { width: 0.5, direction: [0, 0, 1] });
  assert.equal(windingAgreesWithNormals(open), true);
  assert.deepEqual(rounded(Array.from(open.normals.subarray(0, 3))), [0, -1, 0]);
  const bent = ribbonCurve([[0, 0, 0], [1, 0, 0], [1, 1, 0]], { width: 0.5, direction: [0, 0, 1], align: 'center' });
  assert.equal(windingAgreesWithNormals(bent), true);
  const closed = ribbonCurve(UNIT_SQUARE, { width: 0.25, direction: [0, 0, 1], closed: true });
  assert.equal(windingAgreesWithNormals(closed), true);
  const flipped = { ...open, indices: Uint32Array.from(open.indices).reverse() };
  assert.equal(windingAgreesWithNormals(flipped), false);
});

test('ribbonCurve refuses options that are not an object and leaves its input alone', () => {
  assert.throws(() => ribbonCurve([[0, 0, 0], [1, 0, 0]], null), /options must be an object/);
  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0]];
  const before = JSON.stringify(points);
  ribbonCurve(points, { direction: [0, 0, 1] });
  assert.equal(JSON.stringify(points), before);
});
