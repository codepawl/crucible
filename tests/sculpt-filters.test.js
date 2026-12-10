import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, normalizeMeshEdits, sculptFilterMesh, SCULPT_FILTER_NAMES } from '../src/mesh.js';

function buildMesh(positions, faces, point = {}) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => {
    faceOffsets[index + 1] = faceOffsets[index] + face.length;
  });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes: { point } });
}

function withMask(mesh, mask) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    attributes: { point: { mask: { data: Float32Array.from(mask), size: 1 } } },
  });
}

function seededNoise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  };
}

// A closed unit sphere: quads with triangle caps. `jitter(radius, polar, azimuth)` returns the radius of each ring vertex.
function sphereMesh(columns, rows, radiusAt = () => 1) {
  const positions = [0, 0, 1];
  for (let row = 1; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const polar = Math.PI * row / rows;
      const azimuth = 2 * Math.PI * column / columns;
      const radius = radiusAt(row, column);
      positions.push(radius * Math.sin(polar) * Math.cos(azimuth), radius * Math.sin(polar) * Math.sin(azimuth), radius * Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const ring = (row, column) => 1 + (row - 1) * columns + (column % columns);
  const bottom = positions.length / 3 - 1;
  const faces = [];
  for (let column = 0; column < columns; column++) faces.push([0, ring(1, column), ring(1, column + 1)]);
  for (let row = 1; row < rows - 1; row++) {
    for (let column = 0; column < columns; column++) faces.push([ring(row, column), ring(row + 1, column), ring(row + 1, column + 1), ring(row, column + 1)]);
  }
  for (let column = 0; column < columns; column++) faces.push([bottom, ring(rows - 1, column + 1), ring(rows - 1, column)]);
  return buildMesh(positions, faces);
}

function noisySphere(amplitude, seed = 7) {
  const noise = seededNoise(seed);
  return sphereMesh(32, 16, () => 1 + amplitude * noise());
}

function sheetMesh(cells, half, jitter = 0) {
  const noise = seededNoise(3);
  const positions = [];
  for (let row = 0; row <= cells; row++) {
    for (let column = 0; column <= cells; column++) {
      const inside = row > 0 && row < cells && column > 0 && column < cells;
      positions.push(-half + 2 * half * column / cells + (inside ? jitter * noise() : 0), -half + 2 * half * row / cells + (inside ? jitter * noise() : 0), 0);
    }
  }
  const faces = [];
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const corner = row * (cells + 1) + column;
      faces.push([corner, corner + 1, corner + cells + 2, corner + cells + 1]);
    }
  }
  return buildMesh(positions, faces);
}

function radius(mesh, vertex) {
  return Math.hypot(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
}

function meanRadius(mesh) {
  let total = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) total += radius(mesh, vertex);
  return total / mesh.vertexCount;
}

function meanDeviationFromFittedSphere(mesh) {
  const fitted = meanRadius(mesh);
  let total = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) total += Math.abs(radius(mesh, vertex) - fitted);
  return total / mesh.vertexCount;
}

function edgeLengths(mesh) {
  const lengths = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    lengths.push(Math.hypot(mesh.positions[first] - mesh.positions[second], mesh.positions[first + 1] - mesh.positions[second + 1], mesh.positions[first + 2] - mesh.positions[second + 2]));
  }
  return lengths;
}

// Edge lengths between rings from `rowFrom` to `rowTo`, where an even grid has nearly equal edges.
function bandEdgeLengths(mesh, columns, rowFrom, rowTo) {
  const ringRow = vertex => Math.floor((vertex - 1) / columns) + 1;
  const lengths = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    if (first === 0 || second === 0 || first >= mesh.vertexCount - 1 || second >= mesh.vertexCount - 1) continue;
    if (ringRow(first) < rowFrom || ringRow(first) > rowTo || ringRow(second) < rowFrom || ringRow(second) > rowTo) continue;
    lengths.push(Math.hypot(mesh.positions[first * 3] - mesh.positions[second * 3], mesh.positions[first * 3 + 1] - mesh.positions[second * 3 + 1], mesh.positions[first * 3 + 2] - mesh.positions[second * 3 + 2]));
  }
  return lengths;
}

function variance(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

function movedDistance(before, after, vertex) {
  return Math.hypot(after.positions[vertex * 3] - before.positions[vertex * 3], after.positions[vertex * 3 + 1] - before.positions[vertex * 3 + 1], after.positions[vertex * 3 + 2] - before.positions[vertex * 3 + 2]);
}

function largestMove(before, after) {
  let largest = 0;
  for (let vertex = 0; vertex < before.vertexCount; vertex++) largest = Math.max(largest, movedDistance(before, after, vertex));
  return largest;
}

function digest(mesh) {
  return createHash('sha256').update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).digest('hex');
}

const filter = (name, extra = {}) => ({ filter: name, ...extra });
const sculptWith = (mesh, strokes, symmetry) => applyMeshEdits(mesh, [{ op: 'sculpt', strokes, ...(symmetry ? { symmetry } : {}) }]).mesh;

test('smooth lowers the mean deviation from the fitted sphere at least threefold and keeps the vertex count', () => {
  const noisy = noisySphere(0.2);
  const smoothed = sculptFilterMesh(noisy, filter('smooth', { strength: 0.5, iterations: 3 })).mesh;
  assert.equal(smoothed.vertexCount, noisy.vertexCount);
  assert.equal(smoothed.faceCount, noisy.faceCount);
  assert.ok(meanDeviationFromFittedSphere(smoothed) * 3 < meanDeviationFromFittedSphere(noisy));
});

test('inflate moves each vertex strength times the mean edge length along its normal and negative strength shrinks', () => {
  const sphere = sphereMesh(32, 16);
  const lengths = edgeLengths(sphere);
  const scale = lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
  const grown = sculptFilterMesh(sphere, filter('inflate', { strength: 0.5 })).mesh;
  const shrunk = sculptFilterMesh(sphere, filter('inflate', { strength: -0.5 })).mesh;
  let totalMove = 0;
  for (let vertex = 0; vertex < sphere.vertexCount; vertex++) totalMove += movedDistance(sphere, grown, vertex) / sphere.vertexCount;
  assert.ok(Math.abs(totalMove - 0.5 * scale) < 1e-6, `${totalMove} vs ${0.5 * scale}`);
  const growth = meanRadius(grown) - meanRadius(sphere);
  assert.ok(growth > 0.9 * 0.5 * scale && growth <= 0.5 * scale + 1e-6);
  assert.ok(meanRadius(shrunk) < meanRadius(sphere));
  assert.ok(Math.abs(meanRadius(sphere) - meanRadius(shrunk) - growth) < 1e-3 * scale);
});

test('relax evens the edge lengths of a jittered sphere and keeps every vertex on the sphere', () => {
  const noise = seededNoise(11);
  const columns = 128;
  const rows = 64;
  const positions = [0, 0, 1];
  for (let row = 1; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const polar = Math.PI * (row + 0.4 * noise()) / rows;
      const azimuth = 2 * Math.PI * (column + 0.4 * noise()) / columns;
      positions.push(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const reference = sphereMesh(columns, rows);
  const jittered = createMeshData({ positions: new Float32Array(positions), faceOffsets: reference.faceOffsets, cornerVertices: reference.cornerVertices });
  const relaxed = sculptFilterMesh(jittered, filter('relax', { strength: 1, iterations: 20 })).mesh;
  const band = mesh => bandEdgeLengths(mesh, columns, 28, 36);
  assert.ok(variance(band(relaxed)) < 0.5 * variance(band(jittered)));
  for (let vertex = 0; vertex < relaxed.vertexCount; vertex++) assert.ok(Math.abs(radius(relaxed, vertex) - 1) < 1e-3, `vertex ${vertex} radius ${radius(relaxed, vertex)}`);
});

test('sharpen then smooth roughly cancel on low noise, and sharpen at full strength for 64 iterations stays bounded', () => {
  const quiet = noisySphere(0.004);
  const sharpened = sculptFilterMesh(quiet, filter('sharpen', { strength: 0.5 })).mesh;
  const restored = sculptFilterMesh(sharpened, filter('smooth', { strength: 0.5 })).mesh;
  assert.ok(largestMove(quiet, restored) < 0.5 * largestMove(quiet, sharpened), `${largestMove(quiet, restored)} vs ${largestMove(quiet, sharpened)}`);
  const lengths = edgeLengths(quiet);
  const scale = lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
  const extreme = sculptFilterMesh(noisySphere(0.06), filter('sharpen', { strength: 1, iterations: 64 })).mesh;
  assert.ok(extreme.positions.every(Number.isFinite));
  assert.ok(largestMove(noisySphere(0.06), extreme) <= 64 * 0.1 * scale * 1.2);
});

test('masked vertices stay byte for byte and a half mask moves half as far', () => {
  const sphere = noisySphere(0.03);
  const mask = new Float32Array(sphere.vertexCount);
  for (let vertex = 0; vertex < sphere.vertexCount; vertex++) mask[vertex] = sphere.positions[vertex * 3 + 2] > 0 ? 1 : 0;
  for (const name of SCULPT_FILTER_NAMES) {
    const moved = sculptFilterMesh(withMask(sphere, mask), filter(name, { strength: 0.6, iterations: 2 })).mesh;
    let changedBelow = 0;
    for (let vertex = 0; vertex < sphere.vertexCount; vertex++) {
      if (mask[vertex] === 1) assert.equal(movedDistance(sphere, moved, vertex), 0, `${name} moved masked vertex ${vertex}`);
      else if (movedDistance(sphere, moved, vertex) > 0) changedBelow++;
    }
    assert.ok(changedBelow > 0, `${name} moved nothing`);
  }
  for (const name of ['smooth', 'inflate', 'sharpen']) {
    const strength = name === 'inflate' ? 0.4 : 0.8;
    const full = sculptFilterMesh(sphere, filter(name, { strength })).mesh;
    const half = sculptFilterMesh(withMask(sphere, new Float32Array(sphere.vertexCount).fill(0.5)), filter(name, { strength })).mesh;
    let compared = 0;
    for (let vertex = 0; vertex < sphere.vertexCount; vertex++) {
      const fullMove = movedDistance(sphere, full, vertex);
      if (fullMove < 1e-4) continue;
      compared++;
      assert.ok(Math.abs(movedDistance(sphere, half, vertex) - fullMove / 2) < 2e-6, `${name} vertex ${vertex}`);
    }
    assert.ok(compared > 100);
  }
  const ignored = sculptFilterMesh(withMask(sphere, mask), filter('smooth', { useMask: false })).mesh;
  assert.deepEqual(ignored.positions, sculptFilterMesh(sphere, filter('smooth')).mesh.positions);
});

test('the selection limits a filter in the sculpt edit', () => {
  const sheet = sheetMesh(6, 1, 0.05);
  const result = applyMeshEdits(sheet, [{ op: 'sculpt', select: { faces: [0, 1, 2, 3, 4, 5, 6, 7] }, strokes: [filter('smooth', { strength: 1 })] }]);
  assert.ok(result.results[0].movedVertices > 0);
  assert.equal(result.mesh.positions[(6 * 7 + 3) * 3], sheet.positions[(6 * 7 + 3) * 3]);
});

test('the border of an open grid stays on its border line under every filter', () => {
  const sheet = sheetMesh(8, 1, 0.08);
  for (const name of SCULPT_FILTER_NAMES) {
    const result = sculptFilterMesh(sheet, filter(name, { strength: name === 'inflate' ? 0 : 1, iterations: 8 })).mesh;
    for (let row = 0; row <= 8; row++) {
      for (let column = 0; column <= 8; column++) {
        const vertex = row * 9 + column;
        if (row === 0 || row === 8) assert.ok(Math.abs(result.positions[vertex * 3 + 1] - sheet.positions[vertex * 3 + 1]) < 1e-6, `${name} bottom or top row ${row} column ${column}`);
        if (column === 0 || column === 8) assert.ok(Math.abs(result.positions[vertex * 3] - sheet.positions[vertex * 3]) < 1e-6, `${name} side ${row} ${column}`);
      }
    }
  }
});

test('the same input gives the same bytes', () => {
  const noisy = noisySphere(0.05);
  for (const name of SCULPT_FILTER_NAMES) {
    const entry = filter(name, { strength: 0.7, iterations: 3 });
    assert.equal(digest(sculptFilterMesh(noisy, entry).mesh), digest(sculptFilterMesh(noisy, entry).mesh));
  }
});

test('a symmetric mesh stays symmetric within 1e-6 (relax within 5e-3, since it projects onto triangulated quads)', () => {
  const columns = 32;
  const rows = 16;
  const sphere = sphereMesh(columns, rows, (row, column) => 1 + 0.03 * Math.abs(Math.sin(2 * Math.PI * column / columns)) * Math.sin(row));
  const mirrorOf = vertex => {
    if (vertex === 0 || vertex === sphere.vertexCount - 1) return vertex;
    const ringIndex = vertex - 1;
    const row = Math.floor(ringIndex / columns);
    const column = ringIndex % columns;
    return 1 + row * columns + ((columns / 2 - column + columns) % columns);
  };
  for (const name of SCULPT_FILTER_NAMES) {
    const result = sculptFilterMesh(sphere, filter(name, { strength: 0.6, iterations: 3 })).mesh;
    const tolerance = name === 'relax' ? 5e-3 : 1e-6;
    for (let vertex = 0; vertex < result.vertexCount; vertex++) {
      const mirror = mirrorOf(vertex);
      assert.ok(Math.abs(result.positions[vertex * 3] + result.positions[mirror * 3]) < tolerance, `${name} x of ${vertex}`);
      assert.ok(Math.abs(result.positions[vertex * 3 + 1] - result.positions[mirror * 3 + 1]) < tolerance, `${name} y of ${vertex}`);
      assert.ok(Math.abs(result.positions[vertex * 3 + 2] - result.positions[mirror * 3 + 2]) < tolerance, `${name} z of ${vertex}`);
    }
  }
});

test('stroke, filter, stroke replay in the order given', () => {
  const sphere = noisySphere(0.02);
  const first = { type: 'inflate', center: [0, 0, 1], radius: 0.7, strength: 0.1 };
  const second = { type: 'displace', center: [1, 0, 0], radius: 0.7, strength: 0.1, direction: [1, 0, 0] };
  const smooth = filter('smooth', { strength: 1, iterations: 2 });
  const inOrder = sculptWith(sphere, [first, smooth, second]);
  const stepwise = sculptWith(sculptWith(sculptWith(sphere, [first]), [smooth]), [second]);
  assert.ok(largestMove(inOrder, stepwise) < 1e-5);
  const filterFirst = sculptWith(sphere, [smooth, first, second]);
  assert.ok(largestMove(inOrder, filterFirst) > 1e-3);
  assert.equal(digest(inOrder), digest(sculptWith(sphere, [first, smooth, second])));
});

test('a recipe edit without filters is byte-identical to the stroke engine before filters existed', () => {
  const sphere = sphereMesh(32, 16);
  const strokes = [
    { type: 'inflate', center: [0, 0, 1], radius: 0.8, strength: 0.15 },
    { type: 'smooth', center: [0, 0, 1], radius: 0.6, strength: 0.5 },
    { type: 'mask', center: [1, 0, 0], radius: 0.5, strength: 1 },
    { type: 'grab', center: [0, 1, 0], radius: 0.6, strength: 1, delta: [0, 0.1, 0] },
  ];
  assert.equal(digest(sculptWith(sphere, strokes)), '33ea009f9922af319bc4690361bd2fda752120572c3bc27a458583eee3d71bb0');
});

test('bad names, ranges and fields are refused with what to pass', () => {
  const sphere = sphereMesh(8, 4);
  assert.throws(() => sculptFilterMesh(sphere, filter('blur')), /filter must be one of smooth, inflate, relax, sharpen/);
  assert.throws(() => sculptFilterMesh(sphere, filter('smooth', { strength: 1.5 })), /strength must be a number from 0 to 1 for smooth/);
  assert.throws(() => sculptFilterMesh(sphere, filter('smooth', { strength: -0.2 })), /from 0 to 1/);
  assert.throws(() => sculptFilterMesh(sphere, filter('inflate', { strength: 1.2 })), /from -1 to 1 for inflate/);
  assert.doesNotThrow(() => sculptFilterMesh(sphere, filter('inflate', { strength: -1 })));
  assert.throws(() => sculptFilterMesh(sphere, filter('relax', { iterations: 65 })), /whole number from 1 to 64/);
  assert.throws(() => sculptFilterMesh(sphere, filter('relax', { iterations: 1.5 })), /whole number from 1 to 64/);
  assert.throws(() => sculptFilterMesh(sphere, filter('sharpen', { useMask: 'yes' })), /true or false/);
  assert.throws(() => sculptFilterMesh(sphere, filter('smooth', { radius: 1 })), /one of filter, strength, iterations, useMask; remove "radius"/);
  assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes: [filter('smooth', { strength: 2 })] }]), /edits\[0\]\.strokes\[0\]\.strength/);
  assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes: [filter('nope')] }]), /edits\[0\]\.strokes\[0\]\.filter/);
});

test('the recipe form fills in the defaults', () => {
  const [edit] = normalizeMeshEdits([{ op: 'sculpt', strokes: [filter('sharpen')] }]);
  assert.deepEqual(edit.strokes, [{ filter: 'sharpen', strength: 0.5, iterations: 1, useMask: true }]);
});

test('too many vertex visits are refused with the numbers', () => {
  const sphere = sphereMesh(96, 48);
  const strokes = Array.from({ length: 32 }, () => filter('smooth', { iterations: 64 }));
  assert.throws(() => sculptWith(sphere, strokes), /would visit 9\d{6} vertices and the limit is 5000000/);
});

test('degenerate faces, isolated vertices and seams never produce NaN', () => {
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, 5, 5, 5, 0, 0, 0];
  const mesh = buildMesh(positions, [[0, 1, 2, 3], [4, 5, 6], [0, 1, 4]]);
  for (const name of SCULPT_FILTER_NAMES) {
    const result = sculptFilterMesh(mesh, filter(name, { strength: name === 'inflate' ? -1 : 1, iterations: 5 })).mesh;
    assert.ok(result.positions.every(Number.isFinite), name);
    assert.deepEqual(Array.from(result.positions.subarray(21, 24)), [5, 5, 5]);
  }
});
