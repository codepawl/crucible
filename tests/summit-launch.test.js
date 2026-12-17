import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunch } from '../scripts/alpine-lake/summit-launch.js';
import { seededRandom } from '../src/seeded-random.js';

// Capture construction points before GPU upload. The four draws use separate transforms.
function collectLaunch() {
  let seed = 0;
  let points = [];
  const wheel = [];
  const palms = [];
  const parts = buildLaunch({
    random: () => seededRandom(seed++, 1, 138),
    appendShape(shape, x, y, z, width, height, depth, color) {
      if (color[0] === -7 && width > 0.04) palms.push([x, y, z]);
      points.push(x, y, z, width, height, depth, ...color);
    },
    pipe(start, end, radius, color) {
      if (radius === 0.015 && start[2] < -0.4 && start[2] > -0.7) wheel.push(start);
      points.push(...start, ...end, radius, ...color);
    },
    quad(first, second, third, fourth, color) {
      points.push(...first, ...second, ...third, ...fourth, ...color);
    },
    uploadMesh() {
      const vertices = new Float32Array(points);
      points = [];
      return vertices;
    },
  });
  return { parts, wheel, palms };
}

test('Summit rebuilds the hull, jacket, head and glass with finite, repeatable coordinates', () => {
  const first = collectLaunch().parts;
  const second = collectLaunch().parts;
  for (const name of ['boat', 'body', 'head', 'windshield']) {
    assert.ok(first[name].length > 0 && first[name].every(Number.isFinite), name);
    assert.deepEqual(first[name], second[name]);
  }
});

test('both palms grip the wheel on opposite sides of the steering column in the seated pose', () => {
  const { wheel, palms } = collectLaunch();
  assert.equal(palms.length, 2);
  assert.ok(palms[0][0] < 0.375 && palms[1][0] > 0.375);
  for (const hand of palms) {
    assert.ok(wheel.some(point => Math.hypot(...point.map((value, index) => value - hand[index])) < 0.015));
  }
});
