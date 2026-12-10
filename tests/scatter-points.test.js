import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, GROUP_PREFIX } from '../src/mesh-data.js';
import { loadScatterPoints } from '../src/mesh.js';
import { curveSet } from '../src/modeling.js';

const { scatterOnSurface, scatterInVolume, pointsToCurve, DEFAULT_MAX_SCATTER_POINTS } = await loadScatterPoints();

function quadMesh(positions, quads, attributes) {
  return createMeshData({
    positions: Float32Array.from(positions.flat()),
    faceOffsets: Uint32Array.from({ length: quads.length + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(quads.flat()),
    attributes,
  });
}

// A flat grid in the x-z plane from -2 to 2, 10 by 10 quads.
function plane(withWeights = false) {
  const steps = 10;
  const positions = [];
  for (let row = 0; row <= steps; row++) {
    for (let column = 0; column <= steps; column++) positions.push([-2 + (4 * column) / steps, 0, -2 + (4 * row) / steps]);
  }
  const quads = [];
  for (let row = 0; row < steps; row++) {
    for (let column = 0; column < steps; column++) {
      const first = row * (steps + 1) + column;
      quads.push([first, first + 1, first + steps + 2, first + steps + 1]);
    }
  }
  const attributes = withWeights
    ? { point: { [`${GROUP_PREFIX}grass`]: { data: Float32Array.from(positions, ([x]) => (x > 0.01 ? 1 : 0)), size: 1 } } }
    : undefined;
  return quadMesh(positions, quads, attributes);
}

function sphere(radius = 1, rings = 16, segments = 24) {
  const positions = [[0, radius, 0]];
  for (let ring = 1; ring < rings; ring++) {
    const polar = (Math.PI * ring) / rings;
    for (let segment = 0; segment < segments; segment++) {
      const azimuth = (2 * Math.PI * segment) / segments;
      positions.push([radius * Math.sin(polar) * Math.cos(azimuth), radius * Math.cos(polar), radius * Math.sin(polar) * Math.sin(azimuth)]);
    }
  }
  positions.push([0, -radius, 0]);
  const south = positions.length - 1;
  const at = (ring, segment) => 1 + (ring - 1) * segments + (segment % segments);
  const faces = [];
  for (let segment = 0; segment < segments; segment++) faces.push([0, at(1, segment + 1), at(1, segment)]);
  for (let ring = 1; ring < rings - 1; ring++) {
    for (let segment = 0; segment < segments; segment++) faces.push([at(ring, segment), at(ring, segment + 1), at(ring + 1, segment + 1), at(ring + 1, segment)]);
  }
  for (let segment = 0; segment < segments; segment++) faces.push([south, at(rings - 1, segment), at(rings - 1, segment + 1)]);
  return createMeshData({
    positions: Float32Array.from(positions.flat()),
    faceOffsets: Uint32Array.from([0, ...faces.map(face => face.length)].map((_, index, lengths) => lengths.slice(0, index + 1).reduce((sum, length) => sum + length, 0))),
    cornerVertices: Uint32Array.from(faces.flat()),
  });
}

function cube(size = 2) {
  const half = size / 2;
  const positions = [];
  for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [-half, half]) positions.push([x, y, z]);
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return quadMesh(positions, quads);
}

function torus(around = 24, tube = 12, major = 2, minor = 0.5) {
  const positions = [];
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < tube; j++) {
      const theta = (2 * Math.PI * i) / around;
      const phi = (2 * Math.PI * j) / tube;
      const ring = major + minor * Math.cos(phi);
      positions.push([ring * Math.cos(theta), minor * Math.sin(phi), ring * Math.sin(theta)]);
    }
  }
  const quads = [];
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < tube; j++) {
      const next = (i + 1) % around;
      const nextJ = (j + 1) % tube;
      quads.push([i * tube + j, next * tube + j, next * tube + nextJ, i * tube + nextJ]);
    }
  }
  return quadMesh(positions, quads);
}

function surfaceArea(mesh) {
  let total = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const corners = [];
    for (let corner = start; corner < mesh.faceOffsets[face + 1]; corner++) corners.push(mesh.cornerVertices[corner] * 3);
    for (let slot = 1; slot + 1 < corners.length; slot++) {
      const [first, second, third] = [corners[0], corners[slot], corners[slot + 1]];
      const edgeOne = [0, 1, 2].map(axis => mesh.positions[second + axis] - mesh.positions[first + axis]);
      const edgeTwo = [0, 1, 2].map(axis => mesh.positions[third + axis] - mesh.positions[first + axis]);
      total += Math.hypot(
        edgeOne[1] * edgeTwo[2] - edgeOne[2] * edgeTwo[1],
        edgeOne[2] * edgeTwo[0] - edgeOne[0] * edgeTwo[2],
        edgeOne[0] * edgeTwo[1] - edgeOne[1] * edgeTwo[0],
      ) / 2;
    }
  }
  return total;
}

function hashOf(result) {
  const hash = createHash('sha256');
  for (const field of ['positions', 'normals', 'faces']) if (result[field]) hash.update(Buffer.from(result[field].buffer, result[field].byteOffset, result[field].byteLength));
  return hash.digest('hex');
}

test('density gives about area times density points on a plane and a sphere', () => {
  for (const mesh of [plane(), sphere()]) {
    const density = 40;
    const expected = surfaceArea(mesh) * density;
    const result = scatterOnSurface(mesh, { density, seed: 5 });
    assert.ok(Math.abs(result.count - expected) <= expected * 0.05, `${result.count} points, expected ${expected.toFixed(1)}`);
    assert.equal(result.positions.length, result.count * 3);
    assert.equal(result.normals.length, result.count * 3);
    assert.equal(result.faces.length, result.count);
  }
});

test('surface points lie on the mesh with the normal and face of their source', () => {
  const mesh = plane();
  const result = scatterOnSurface(mesh, { density: 10, seed: 2 });
  for (let index = 0; index < result.count; index++) {
    assert.equal(result.positions[index * 3 + 1], 0);
    assert.ok(result.faces[index] < mesh.faceCount);
    assert.equal(Math.abs(result.normals[index * 3 + 1]), 1);
  }
  const globe = sphere();
  const onSphere = scatterOnSurface(globe, { density: 20, seed: 2 });
  for (let index = 0; index < onSphere.count; index++) {
    const [x, y, z] = onSphere.positions.subarray(index * 3, index * 3 + 3);
    assert.ok(Math.hypot(x, y, z) <= 1 + 1e-5);
    assert.ok(Math.hypot(x, y, z) > 0.9);
    assert.ok(x * onSphere.normals[index * 3] + y * onSphere.normals[index * 3 + 1] + z * onSphere.normals[index * 3 + 2] > 0, 'normal faces outward');
  }
});

test('a weight of 0 leaves its region empty and a weight of 1 fills the rest', () => {
  const mesh = plane(true);
  for (const weights of [`${GROUP_PREFIX}grass`, Float32Array.from(mesh.attributes.point[`${GROUP_PREFIX}grass`].data)]) {
    const result = scatterOnSurface(mesh, { density: 60, weights, seed: 3 });
    let right = 0;
    for (let index = 0; index < result.count; index++) {
      const x = result.positions[index * 3];
      assert.ok(x >= 0, `point at x ${x} is inside the weight 0 half`);
      if (x > 0.4) right++;
    }
    assert.ok(right > 0.4 * 60 * 8 * 0.9, `${right} points on the weighted half`);
  }
});

test('minimum distance holds for every pair', () => {
  const minimum = 0.2;
  const result = scatterOnSurface(plane(), { density: 60, minDistance: minimum, seed: 9 });
  assert.ok(result.count > 50);
  for (let first = 0; first < result.count; first++) {
    for (let second = first + 1; second < result.count; second++) {
      const distance = Math.hypot(...[0, 1, 2].map(axis => result.positions[first * 3 + axis] - result.positions[second * 3 + axis]));
      assert.ok(distance >= minimum * (1 - 1e-5), `points ${first} and ${second} are ${distance} apart`);
    }
  }
});

test('volume points are inside a cube', () => {
  const result = scatterInVolume(cube(2), { count: 500, seed: 4 });
  assert.equal(result.count, 500);
  assert.equal(result.positions.length, 1500);
  for (const value of result.positions) assert.ok(Math.abs(value) <= 1);
  assert.ok(Math.abs(result.volume - 8) < 1e-9);
});

test('volume points are inside a torus and none sit in its hole', () => {
  const mesh = torus();
  const result = scatterInVolume(mesh, { count: 800, seed: 6 });
  assert.equal(result.count, 800);
  for (let index = 0; index < result.count; index++) {
    const [x, y, z] = result.positions.subarray(index * 3, index * 3 + 3);
    const ring = Math.hypot(x, z);
    assert.ok(ring > 1.4, `point ${index} is in the hole at ring distance ${ring}`);
    assert.ok((ring - 2) ** 2 + y * y <= 0.3025, `point ${index} is outside the tube`);
  }
});

test('volume density gives count equal to volume times density', () => {
  const result = scatterInVolume(cube(2), { density: 25, seed: 1 });
  assert.equal(result.count, 200);
});

test('the same seed gives the same bytes and another seed differs', () => {
  const mesh = sphere();
  assert.equal(hashOf(scatterOnSurface(mesh, { density: 30, minDistance: 0.1, seed: 7 })), hashOf(scatterOnSurface(mesh, { density: 30, minDistance: 0.1, seed: 7 })));
  assert.notEqual(hashOf(scatterOnSurface(mesh, { density: 30, seed: 7 })), hashOf(scatterOnSurface(mesh, { density: 30, seed: 8 })));
  assert.equal(hashOf(scatterInVolume(torus(), { count: 100, seed: 7 })), hashOf(scatterInVolume(torus(), { count: 100, seed: 7 })));
});

test('counts are bounded and errors say what to pass', () => {
  const mesh = plane();
  assert.throws(() => scatterOnSurface(mesh, { density: 1e5 }), error => /cap is 100000/.test(error.message) && /Lower density to/.test(error.message));
  assert.equal(DEFAULT_MAX_SCATTER_POINTS, 100000);
  assert.throws(() => scatterOnSurface(mesh, { density: 1e5, maxPoints: 2e6 }), /maxPoints must be a whole number from 1 up to 1000000/);
  assert.throws(() => scatterOnSurface(mesh, {}), /density must be a number above 0/);
  assert.throws(() => scatterOnSurface(mesh, { density: 1, bogus: 1 }), /unknown option bogus/);
  assert.throws(() => scatterOnSurface(mesh, { density: 1, weights: 'group:missing' }), /not a one-value point attribute/);
  assert.throws(() => scatterOnSurface(mesh, { density: 1, minDistance: 0 }), /minDistance must be a number above 0/);
  assert.throws(() => scatterInVolume(cube(), { density: 1e6 }), /cap is 100000/);
  assert.throws(() => scatterInVolume(cube(), { count: 5, density: 1 }), /count or density/);
  assert.throws(() => scatterInVolume(cube(), { count: 2e6, maxPoints: 1e6 }), /count must be a whole number from 1 up to 1000000/);
});

test('an open mesh is refused for a volume and the message says it must be closed', () => {
  assert.throws(() => scatterInVolume(plane(), { count: 10 }), /mesh must be closed/);
});

test('points to curve passes through the points in order', () => {
  const points = [[0, 0, 0], [1, 0.5, 0], [2, 0, 1], [3, 1, 1]];
  const poly = pointsToCurve(points);
  assert.deepEqual(poly, { kind: 'poly', closed: false, points });
  const smooth = pointsToCurve(Float32Array.from(points.flat()), { kind: 'smooth', closed: true });
  assert.equal(smooth.kind, 'bezier');
  assert.equal(smooth.closed, true);
  assert.deepEqual(smooth.points, points);
  for (const spline of [poly, smooth]) {
    const swept = curveSet([spline], { radius: 0.05 });
    assert.ok(swept.positions.length > 0);
  }
  const scattered = scatterOnSurface(plane(), { density: 0.5, seed: 2 });
  const fromScatter = pointsToCurve(scattered.positions);
  assert.equal(fromScatter.points.length, scattered.count);
});

test('points to curve refuses bad input with a message that says what to pass', () => {
  assert.throws(() => pointsToCurve([[0, 0, 0]]), /needs 2 to 1024 points/);
  assert.throws(() => pointsToCurve([[0, 0, 0], [1, 0, 0]], { closed: true }), /closed curve needs 3 to 1024/);
  assert.throws(() => pointsToCurve([[0, 0, 0], [0, 0, 0]]), /zero-length segment/);
  assert.throws(() => pointsToCurve([[0, 0, 0], [1, NaN, 0]]), /points\[1\] must be three finite numbers/);
  assert.throws(() => pointsToCurve([[0, 0, 0], [1, 0, 0]], { kind: 'round' }), /kind must be "poly" or "smooth"/);
});
