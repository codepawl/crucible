import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sphere } from '../src/geometry.js';
import { loadSculptBake } from '../src/mesh.js';
import { bakeSculptToLowMesh, SCULPT_BAKE_LIMITS } from '../src/mesh-sculpt-bake.js';

const RESOLUTION = 128;
const BUMP_CENTER = [0.5, 0, Math.sqrt(0.75)];
const BUMP_RADIUS = 0.35;
const BUMP_HEIGHT = 0.08;
// The bump lives within 0.35 m of its centre, so a low triangle whose centroid is 0.9 m or more away sees plain sphere.
const UNTOUCHED_DISTANCE = 0.9;
const SLOPED_DISTANCE = 0.5;

// A unit sphere whose surface rises by BUMP_HEIGHT * (1 + cos) / 2 within BUMP_RADIUS of BUMP_CENTER.
function sculptedSphere(segments, rings, height) {
  const base = sphere(segments, rings);
  const positions = Float32Array.from(base.positions);
  for (let vertex = 0; vertex < positions.length; vertex += 3) {
    const point = [positions[vertex], positions[vertex + 1], positions[vertex + 2]];
    const distance = Math.hypot(point[0] - BUMP_CENTER[0], point[1] - BUMP_CENTER[1], point[2] - BUMP_CENTER[2]);
    const lift = distance < BUMP_RADIUS ? height * (1 + Math.cos(Math.PI * distance / BUMP_RADIUS)) / 2 : 0;
    const scale = (1 + lift) / Math.hypot(...point);
    for (let axis = 0; axis < 3; axis++) positions[vertex + axis] = point[axis] * scale;
  }
  return { positions, indices: Uint32Array.from(base.indices) };
}

const plainHigh = sculptedSphere(48, 24, 0);
const bumpedHigh = sculptedSphere(48, 24, BUMP_HEIGHT);
const lowSphere = sphere(12, 6);
const lowGeometry = { positions: lowSphere.positions, indices: lowSphere.indices, uvs: lowSphere.uvs };

function texelAt(map, row, column) {
  const start = (row * map.width + column) * 4;
  return [...map.data.slice(start, start + 4)];
}

// Each low triangle: the texel at its UV centroid and how far its 3D centroid is from the bump centre.
function triangleSamples(geometry, resolution) {
  const samples = [];
  for (let triangle = 0; triangle < geometry.indices.length / 3; triangle++) {
    const corners = [0, 1, 2].map(corner => geometry.indices[triangle * 3 + corner]);
    const centroid = [0, 1, 2].map(axis => corners.reduce((total, vertex) => total + geometry.positions[vertex * 3 + axis], 0) / 3);
    const u = corners.reduce((total, vertex) => total + geometry.uvs[vertex * 2], 0) / 3;
    const v = corners.reduce((total, vertex) => total + geometry.uvs[vertex * 2 + 1], 0) / 3;
    samples.push({
      row: Math.floor(v * resolution),
      column: Math.floor(u * resolution),
      distance: Math.hypot(centroid[0] - BUMP_CENTER[0], centroid[1] - BUMP_CENTER[1], centroid[2] - BUMP_CENTER[2]),
    });
  }
  return samples;
}

function digest(result) {
  const hash = createHash('sha256');
  hash.update(Buffer.from(result.mesh.positions.buffer, result.mesh.positions.byteOffset, result.mesh.positions.byteLength));
  hash.update(Buffer.from(result.mesh.uvs.buffer, result.mesh.uvs.byteOffset, result.mesh.uvs.byteLength));
  for (const name of ['normal', 'ao', 'curvature']) hash.update(Buffer.from(result.maps[name].data));
  hash.update(JSON.stringify(result.report));
  return hash.digest('hex');
}

const bakedBump = bakeSculptToLowMesh(bumpedHigh, { low: lowGeometry, resolution: RESOLUTION });
const bakedPlain = bakeSculptToLowMesh(plainHigh, { low: lowGeometry, resolution: RESOLUTION });

test('the blue channel dominates every texel centroid of the plain sphere bake, with no tilt past the low facets', () => {
  for (const { row, column } of triangleSamples(lowGeometry, RESOLUTION)) {
    const [red, green, blue] = texelAt(bakedPlain.maps.normal, row, column);
    assert.ok(blue > 230 && blue > red && blue > green, `texel ${row},${column} was ${red},${green},${blue}`);
  }
});

test('texels far from the bump match the plain sphere bake byte for byte and texels on its slope tilt', () => {
  let tilted = 0;
  let untouched = 0;
  for (const { row, column, distance } of triangleSamples(lowGeometry, RESOLUTION)) {
    const withBump = texelAt(bakedBump.maps.normal, row, column);
    const without = texelAt(bakedPlain.maps.normal, row, column);
    if (distance >= UNTOUCHED_DISTANCE) {
      assert.deepEqual(withBump, without, `texel ${row},${column} is far from the bump but changed`);
      untouched++;
    } else if (distance <= SLOPED_DISTANCE) {
      const tilt = Math.max(Math.abs(withBump[0] - without[0]), Math.abs(withBump[1] - without[1]));
      if (tilt >= 8 && withBump[2] < without[2]) tilted++;
    }
  }
  assert.ok(untouched >= 20, `only ${untouched} untouched samples`);
  assert.ok(tilted >= 1, 'no texel near the bump tilted');
});

test('the report counts faces, map size, missed texels and the distance to the sculpt', () => {
  const { report, maps } = bakedBump;
  assert.deepEqual(report.faces, { high: 48 * 23 * 2, low: 12 * 5 * 2 });
  assert.equal(report.resolution, RESOLUTION);
  assert.equal(maps.normal.width, RESOLUTION);
  assert.equal(maps.ao.height, RESOLUTION);
  assert.equal(maps.curvature.data.length, RESOLUTION * RESOLUTION * 4);
  assert.ok(report.coveredTexels > 0 && report.coveredTexels <= RESOLUTION * RESOLUTION);
  assert.ok(report.missShare >= 0 && report.missShare <= 0.02, `miss share ${report.missShare}`);
  // The low sphere sits inside the high one: a 12 segment facet sags 1 - cos(15 deg) = 0.034 at most, plus the 0.08 bump.
  assert.ok(report.maxDistance >= BUMP_HEIGHT * 0.9 && report.maxDistance <= 0.2, `max distance ${report.maxDistance}`);
  assert.ok(bakedBump.report.maxDistance > bakedPlain.report.maxDistance, 'the bump must raise the distance');
});

test('without options.low the sculpt is decimated to targetFaces and unwrapped', () => {
  const result = bakeSculptToLowMesh(bumpedHigh, { targetFaces: 300, resolution: 64 });
  const lowFaces = result.mesh.indices.length / 3;
  assert.equal(result.report.faces.low, lowFaces);
  assert.ok(lowFaces >= 200 && lowFaces <= 400, `low mesh has ${lowFaces} triangles`);
  assert.equal(result.mesh.uvs.length, (result.mesh.positions.length / 3) * 2);
  assert.equal(result.maps.normal.width, 64);
  assert.ok(result.report.missShare <= 0.05, `miss share ${result.report.missShare}`);
  assert.ok(result.report.maxDistance <= 0.25, `max distance ${result.report.maxDistance}`);
  const smaller = bakeSculptToLowMesh(bumpedHigh, { targetFaces: 100, resolution: 64 });
  assert.ok(smaller.report.faces.low < lowFaces, 'targetFaces was ignored');
});

test('a low mesh without uvs is unwrapped and a low mesh with uvs keeps them', () => {
  const unwrapped = bakeSculptToLowMesh(bumpedHigh, { low: { positions: lowSphere.positions, indices: lowSphere.indices }, resolution: 32 });
  assert.ok(unwrapped.mesh.uvs.length > 0);
  assert.deepEqual([...bakedBump.mesh.uvs], [...lowSphere.uvs]);
});

test('the cage option reaches the bake', () => {
  const tinyCage = bakeSculptToLowMesh(bumpedHigh, { low: lowGeometry, resolution: 32, cage: 0.001 });
  const defaultCage = bakeSculptToLowMesh(bumpedHigh, { low: lowGeometry, resolution: 32 });
  assert.ok(tinyCage.report.missShare > defaultCage.report.missShare + 0.2, `${tinyCage.report.missShare} against ${defaultCage.report.missShare}`);
});

test('the same input gives the same bytes and the inputs are left alone', () => {
  const highCopy = Float32Array.from(bumpedHigh.positions);
  const indexCopy = Uint32Array.from(bumpedHigh.indices);
  const lowCopy = Float32Array.from(lowGeometry.positions);
  const first = bakeSculptToLowMesh(bumpedHigh, { targetFaces: 200, resolution: 32 });
  const second = bakeSculptToLowMesh(bumpedHigh, { targetFaces: 200, resolution: 32 });
  assert.equal(digest(first), digest(second));
  bakeSculptToLowMesh(bumpedHigh, { low: lowGeometry, resolution: 32 });
  assert.deepEqual(bumpedHigh.positions, highCopy);
  assert.deepEqual(bumpedHigh.indices, indexCopy);
  assert.deepEqual(lowGeometry.positions, lowCopy);
  assert.notEqual(digest(first), digest(bakeSculptToLowMesh(bumpedHigh, { targetFaces: 200, resolution: 32, seed: 7 })));
});

test('it refuses values out of range and says what to pass', () => {
  const refuse = (high, options, pattern) => assert.throws(() => bakeSculptToLowMesh(high, options), pattern);
  refuse(null, {}, /highMesh\.positions/);
  refuse({ positions: bumpedHigh.positions, indices: [0, 1, 2] }, {}, /highMesh\.indices.*Uint32Array/);
  refuse({ positions: bumpedHigh.positions, indices: Uint32Array.from([0, 1, 999999]) }, {}, /vertex indices below/);
  refuse(bumpedHigh, { resolution: 4 }, /resolution.*8 to 2048/);
  refuse(bumpedHigh, { resolution: 4096 }, /resolution.*8 to 2048/);
  refuse(bumpedHigh, { resolution: 64.5 }, /whole number/);
  refuse(bumpedHigh, { targetFaces: 2 }, /targetFaces.*4 to 20000/);
  refuse(bumpedHigh, { targetFaces: 100000 }, /4 to 20000/);
  refuse(bumpedHigh, { targetFaces: 2208 }, /below the 2208 triangles/);
  refuse(bumpedHigh, { low: lowGeometry, targetFaces: 100 }, /nothing when options.low is given/);
  refuse(bumpedHigh, { resolutoin: 64 }, /one of low, targetFaces, resolution/);
  refuse(bumpedHigh, { rays: 0 }, /rays/);
  refuse(bumpedHigh, { cage: -1 }, /cage/);
  refuse(bumpedHigh, { low: { positions: lowSphere.positions } }, /options\.low\.indices/);
  refuse({ positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2]) }, {}, /4 to 200000 triangles/);
  assert.deepEqual(SCULPT_BAKE_LIMITS.lowTriangles, [4, 20000]);
});

test('the lazy loader on mesh.js returns the function', async () => {
  const module = await loadSculptBake();
  assert.equal(module.bakeSculptToLowMesh, bakeSculptToLowMesh);
});

test('a small bake finishes within a bound 40 times its local time', () => {
  const started = performance.now();
  bakeSculptToLowMesh(bumpedHigh, { targetFaces: 300, resolution: 64 });
  const elapsed = performance.now() - started;
  // Local time is about 0.15 s on an M-series laptop; the bound is 40 times that.
  assert.ok(elapsed < 6000, `bake took ${elapsed} ms`);
});
