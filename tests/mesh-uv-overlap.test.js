import assert from 'node:assert/strict';
import test from 'node:test';
import * as meshModule from '../src/mesh.js';
import { createMeshData, loadUvOverlaps } from '../src/mesh.js';
import { findUvOverlaps } from '../src/mesh-uv-overlap.js';

const CLOSE = 1e-7;

function assertClose(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= CLOSE, `${message ?? 'value'}: got ${actual}, expected ${expected}`);
}

/** Each face is a list of [u, v] corners; the 3D position of a corner is its uv with z 0, so ear clipping sees the same polygon. */
function layoutMesh(faces) {
  const positions = [];
  const uv = [];
  const offsets = [0];
  for (const corners of faces) {
    for (const [u, v] of corners) {
      positions.push(u, v, 0);
      uv.push(u, v);
    }
    offsets.push(offsets[offsets.length - 1] + corners.length);
  }
  const cornerCount = offsets[offsets.length - 1];
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from(offsets),
    cornerVertices: Uint32Array.from({ length: cornerCount }, (_, index) => index),
    attributes: { point: {}, edge: {}, face: {}, corner: { uv: { size: 2, data: Float32Array.from(uv) } } },
  });
}

function rectangle(minU, minV, maxU, maxV) {
  return [[minU, minV], [maxU, minV], [maxU, maxV], [minU, maxV]];
}

test('two quads side by side share an edge and do not overlap', () => {
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.5, 0, 1, 0.5)]));
  assert.equal(result.ok, true);
  assert.equal(result.counts.overlappingPairs, 0);
  assert.equal(result.overlapArea, 0);
  assert.equal(result.overlapFraction, 0);
  assert.deepEqual(result.pairs, []);
  assert.equal(result.triangleCount, 4);
  assertClose(result.usedArea, 0.5);
});

test('two quads that touch at one corner do not overlap', () => {
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.5, 0.5, 1, 1)]));
  assert.equal(result.ok, true);
  assert.equal(result.counts.overlappingPairs, 0);
});

test('a quad shifted by half its width overlaps by half of one quad', () => {
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.25, 0, 0.75, 0.5)]));
  assert.equal(result.ok, false);
  assert.equal(result.counts.overlappingPairs, 1);
  assert.equal(result.counts.overlappingFaces, 2);
  assertClose(result.overlapArea, 0.125);
  assertClose(result.usedArea, 0.5);
  assertClose(result.overlapFraction, 0.25);
  assert.equal(result.pairs.length, 1);
  assert.equal(result.pairs[0].faceA, 0);
  assert.equal(result.pairs[0].faceB, 1);
  assertClose(result.pairs[0].area, 0.125);
  assert.equal(result.pairs[0].stacked, false);
});

test('an exact duplicate is stacked: every triangle of one lies on a triangle of the other', () => {
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0, 0, 0.5, 0.5)]));
  assertClose(result.overlapArea, 0.25);
  assert.equal(result.counts.stackedPairs, 2);
  assert.equal(result.pairs[0].stacked, true);
  assertClose(result.overlapFraction, 0.5);
});

test('a mirrored island on top of another overlaps and is flagged as flipped', () => {
  const mirrored = [[0.5, 0], [0, 0], [0, 0.5], [0.5, 0.5]];
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), mirrored]));
  assertClose(result.overlapArea, 0.25);
  assert.equal(result.counts.flipped, 2);
  assert.deepEqual(result.flippedFaces, [1]);
  assert.equal(result.counts.stackedPairs, 0, 'the two quads split along different diagonals');
  assert.equal(result.ok, false);
});

test('the minority winding is the flipped one', () => {
  const faces = [rectangle(0, 0, 0.2, 0.2), rectangle(0.3, 0, 0.5, 0.2), rectangle(0.6, 0, 0.8, 0.2)];
  const mirrored = [[1, 0.4], [0.8, 0.4], [0.8, 0.6], [1, 0.6]];
  const result = findUvOverlaps(layoutMesh([...faces, mirrored]));
  assert.deepEqual(result.flippedFaces, [3]);
  assert.equal(result.counts.overlappingPairs, 0);
  const reversed = findUvOverlaps(layoutMesh([...faces.map(face => [...face].reverse()), [[0.8, 0.4], [1, 0.4], [1, 0.6], [0.8, 0.6]]]));
  assert.deepEqual(reversed.flippedFaces, [3], 'the majority decides, not the sign');
});

test('a triangle with collinear uv is degenerate and takes no part in the overlap', () => {
  const collinear = [[0.1, 0.1], [0.3, 0.3], [0.2, 0.2]];
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), collinear]));
  assert.equal(result.counts.degenerate, 1);
  assert.deepEqual(result.degenerateFaces, [1]);
  assert.equal(result.counts.overlappingPairs, 0);
  assertClose(result.usedArea, 0.25);
  assert.equal(result.ok, false);
});

test('a uv at 1.5 is out of bounds, and tiles are allowed with udim', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(1.25, 0, 1.5, 0.5)]);
  const strict = findUvOverlaps(mesh);
  assert.equal(strict.counts.outOfBounds, 2);
  assert.deepEqual(strict.outOfBoundsFaces, [1]);
  assert.equal(strict.ok, false);
  const tiled = findUvOverlaps(mesh, { udim: true });
  assert.equal(tiled.counts.outOfBounds, 0);
  assert.equal(tiled.ok, true);
  const crossing = findUvOverlaps(layoutMesh([rectangle(0.75, 0, 1.25, 0.5)]), { udim: true });
  assert.equal(crossing.counts.outOfBounds, 2, 'a face across a tile line is still out of bounds');
  const negative = findUvOverlaps(layoutMesh([rectangle(-0.25, 0, 0.25, 0.5)]), { udim: true });
  assert.equal(negative.counts.outOfBounds, 2);
});

test('faces in different udim tiles do not overlap even when they share the same place inside a tile', () => {
  const result = findUvOverlaps(layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(1, 0, 1.5, 0.5)]), { udim: true });
  assert.equal(result.ok, true);
});

test('a mesh with no uv is refused with what to run', () => {
  const mesh = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
  });
  assert.throws(() => findUvOverlaps(mesh), /no corner uv.*uv_unwrap/);
  assert.throws(() => findUvOverlaps(null), /no corner uv/);
});

test('a pentagon and a concave L face are triangulated by their outline, not fanned', () => {
  const pentagon = [[0, 0], [0.25, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]];
  const shifted = findUvOverlaps(layoutMesh([pentagon, rectangle(0.25, 0, 0.75, 0.5)]));
  assertClose(shifted.overlapArea, 0.125);
  assert.equal(shifted.counts.overlappingPairs, 1);
  const lShape = [[0, 0], [0.5, 0], [0.5, 0.25], [0.25, 0.25], [0.25, 0.5], [0, 0.5]];
  const notch = rectangle(0.25, 0.25, 0.5, 0.5);
  const fitted = findUvOverlaps(layoutMesh([lShape, notch]));
  assert.equal(fitted.counts.overlappingPairs, 0, 'the square sits in the notch of the L');
  assert.equal(fitted.ok, true);
  const intruding = findUvOverlaps(layoutMesh([lShape, rectangle(0.2, 0.2, 0.4, 0.4)]));
  assertClose(intruding.overlapArea, 0.2 * 0.05 + 0.15 * 0.05 - 0, 'the part of the square on the L arms');
});

test('pairs come largest first, then by face, and the list is cut at limit', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.25, 0, 0.75, 0.5), rectangle(0.4, 0, 0.9, 0.5)]);
  const full = findUvOverlaps(mesh);
  assert.deepEqual(full.pairs.map(pair => [pair.faceA, pair.faceB]), [[1, 2], [0, 1], [0, 2]]);
  assertClose(full.pairs[0].area, 0.175);
  assertClose(full.pairs[1].area, 0.125);
  assertClose(full.pairs[2].area, 0.05);
  assertClose(full.overlapArea, 0.35);
  assert.equal(full.truncated, false);
  const cut = findUvOverlaps(mesh, { limit: 2 });
  assert.deepEqual(cut.pairs.map(pair => [pair.faceA, pair.faceB]), [[1, 2], [0, 1]]);
  assert.equal(cut.truncated, true);
  assert.equal(cut.counts.overlappingPairs, 3, 'counts cover every pair, not only the listed ones');
  assert.deepEqual(findUvOverlaps(mesh, { limit: 0 }).pairs, []);
  assert.deepEqual(findUvOverlaps(mesh), full, 'same input, same answer');
});

test('tolerance decides whether a sliver of 1e-4 counts, and scales with the layout', () => {
  const sliver = (scale = 1) => layoutMesh([rectangle(0, 0, 0.5 * scale, 0.5 * scale), rectangle((0.5 - 1e-4) * scale, 0, 1 * scale, 0.5 * scale)]);
  const counted = findUvOverlaps(sliver());
  assert.equal(counted.counts.overlappingPairs, 1);
  assertClose(counted.overlapArea, 1e-4 * 0.5, 'sliver area');
  assert.equal(findUvOverlaps(sliver(), { tolerance: 1e-3 }).counts.overlappingPairs, 0);
  const large = findUvOverlaps(sliver(1000), { tolerance: 1e-5, udim: true });
  assert.equal(large.counts.overlappingPairs, 1, 'a layout a thousand times larger gives the same verdict');
  assert.equal(findUvOverlaps(sliver(1000), { tolerance: 1e-3 }).counts.overlappingPairs, 0);
});

test('a large triangle is checked against the small ones inside it', () => {
  const faces = [[[0, 0], [1, 0], [0, 1]], rectangle(0.1, 0.1, 0.2, 0.2)];
  for (let row = 0; row < 20; row++) {
    for (let column = 0; column < 20; column++) {
      faces.push(rectangle(0.6 + column * 0.02, 0.6 + row * 0.02, 0.62 + column * 0.02, 0.62 + row * 0.02));
    }
  }
  const result = findUvOverlaps(layoutMesh(faces));
  assert.equal(result.counts.overlappingPairs, 1);
  assert.deepEqual([result.pairs[0].faceA, result.pairs[0].faceB], [0, 1]);
  assertClose(result.pairs[0].area, 0.01);
});

test('options of the wrong type are refused with what to pass', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5)]);
  assert.throws(() => findUvOverlaps(mesh, { udim: 'false' }), /udim was "false"; pass true or false/);
  assert.throws(() => findUvOverlaps(mesh, { tolerance: 'big' }), /tolerance was big; pass a number/);
  assert.throws(() => findUvOverlaps(mesh, { tolerance: 0 }), /tolerance was 0/);
  assert.throws(() => findUvOverlaps(mesh, { limit: 1.5 }), /limit was 1.5; pass a whole number/);
  assert.throws(() => findUvOverlaps(mesh, { limit: -1 }), /limit was -1/);
  assert.throws(() => findUvOverlaps(mesh, { maxPairs: 0 }), /maxPairs was 0/);
  assert.throws(() => findUvOverlaps(mesh, { rim: true }), /unknown option rim; pass maxTriangles/);
  assert.throws(() => findUvOverlaps(mesh, []), /options was/);
});

test('maxTriangles and maxPairs stop a check that would be too large and say what to pass', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0, 0, 0.5, 0.5), rectangle(0, 0, 0.5, 0.5)]);
  assert.throws(() => findUvOverlaps(mesh, { maxTriangles: 5 }), /6 triangles.*maxTriangles 5; pass a larger maxTriangles/);
  assert.throws(() => findUvOverlaps(mesh, { maxPairs: 3 }), /more than 3 triangle pairs.*pass a larger maxPairs/);
  assert.equal(findUvOverlaps(mesh, { maxPairs: 100 }).counts.overlappingPairs, 3);
});

test('a face whose own uv folds over itself is reported as a pair of that face with itself', () => {
  const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const bowtie = [[0, 0], [1, 1], [1, 0], [0, 1]];
  const folded = layoutMesh([square]);
  folded.attributes.corner.uv.data.set(bowtie.flat());
  const result = findUvOverlaps(folded);
  assert.deepEqual(result.pairs.map(pair => [pair.faceA, pair.faceB]), [[0, 0]]);
  assert.equal(result.counts.overlappingPairs, 1);
  assert.equal(result.counts.overlappingFaces, 1);
  assert.equal(result.ok, false);
  const flat = findUvOverlaps(layoutMesh([square]));
  assert.deepEqual(flat.pairs, [], 'a face that lies flat in uv is not paired with itself');
  assert.equal(flat.ok, true);
});

test('a simple concave quad is never paired with itself, whichever diagonal the triangulation takes', () => {
  const reproduction = findUvOverlaps(layoutMesh([[[0, 0], [0.5, 0.4], [1, 0], [0.5, 2]]]));
  assert.deepEqual(reproduction.pairs, []);
  let state = 12345;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let round = 0; round < 100; round++) {
    const base = [[random() * 0.2, random() * 0.2], [0.6 + random() * 0.4, random() * 0.3], [random() * 0.5 + 0.25, 0.7 + random() * 0.3]];
    const reflex = [(base[0][0] + base[1][0] + base[2][0]) / 3, (base[0][1] + base[1][1] + base[2][1]) / 3];
    const result = findUvOverlaps(layoutMesh([[base[0], reflex, base[1], base[2]]]));
    assert.deepEqual(result.pairs, [], `round ${round}`);
  }
});

test('a uv array shorter than the corners need is refused with what to pass', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.5, 0, 1, 0.5)]);
  const short = { ...mesh, attributes: { ...mesh.attributes, corner: { uv: { size: 2, data: mesh.attributes.corner.uv.data.slice(0, 10) } } } };
  assert.throws(() => findUvOverlaps(short), /corner uv holds 10 numbers but the mesh has 8 corners and needs 16, two per corner; pass a uv attribute with one u and one v for every corner/);
});

test('many small triangles packed into one cell of a large layout are refused before the pair scan', () => {
  const faces = [];
  const side = 1e-6;
  for (let row = 0; row < 200; row++) {
    for (let column = 0; column < 200; column++) {
      const u = column * 2e-5;
      const v = row * 2e-5;
      faces.push([[u, v], [u + side, v], [u, v + side]]);
    }
  }
  faces.push([[0.999, 0.999], [0.999 + side, 0.999], [0.999, 0.999 + side]]);
  const crowded = layoutMesh(faces);
  assert.throws(() => findUvOverlaps(crowded, { tolerance: 1e-9 }), /triangle pairs share a grid cell.*spread the islands.*pass a larger maxPairs/);
});

test('the check leaves the mesh untouched', () => {
  const mesh = layoutMesh([rectangle(0, 0, 0.5, 0.5), rectangle(0.25, 0, 0.75, 0.5)]);
  const before = Array.from(mesh.attributes.corner.uv.data);
  findUvOverlaps(mesh);
  assert.deepEqual(Array.from(mesh.attributes.corner.uv.data), before);
});

function gridMesh(cellsPerSide, duplicateFirstCell) {
  const side = cellsPerSide + 1;
  const positions = new Float32Array(side * side * 3);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) positions.set([column, row, 0], (row * side + column) * 3);
  }
  const faceCount = cellsPerSide * cellsPerSide + (duplicateFirstCell ? 1 : 0);
  const cornerVertices = new Uint32Array(faceCount * 4);
  for (let face = 0; face < faceCount; face++) {
    const cell = face < cellsPerSide * cellsPerSide ? face : 0;
    const row = Math.floor(cell / cellsPerSide);
    const column = cell % cellsPerSide;
    const first = row * side + column;
    cornerVertices.set([first, first + 1, first + side + 1, first + side], face * 4);
  }
  const uv = new Float32Array(cornerVertices.length * 2);
  for (let corner = 0; corner < cornerVertices.length; corner++) {
    uv[corner * 2] = positions[cornerVertices[corner] * 3] / cellsPerSide;
    uv[corner * 2 + 1] = positions[cornerVertices[corner] * 3 + 1] / cellsPerSide;
  }
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from({ length: faceCount + 1 }, (_, index) => index * 4),
    cornerVertices,
    attributes: { point: {}, edge: {}, face: {}, corner: { uv: { size: 2, data: uv } } },
  });
}

test('a 100k triangle grid with no overlap finishes quickly and a duplicated cell is found', () => {
  const clean = gridMesh(224, false);
  const started = performance.now();
  const result = findUvOverlaps(clean);
  const elapsed = performance.now() - started;
  assert.equal(result.triangleCount, 224 * 224 * 2);
  assert.equal(result.ok, true);
  assert.equal(result.overlapArea, 0);
  assertClose(result.usedArea, 1, 'the cells tile the unit square');
  assert.ok(elapsed < 20000, `took ${elapsed} ms`);
  const doubled = findUvOverlaps(gridMesh(224, true));
  assert.equal(doubled.counts.overlappingPairs, 1);
  assert.deepEqual([doubled.pairs[0].faceA, doubled.pairs[0].faceB], [0, 224 * 224]);
  assert.equal(doubled.pairs[0].stacked, true);
  assertClose(doubled.pairs[0].area, 1 / (224 * 224), 'one cell');
});

test('loadUvOverlaps gives findUvOverlaps and the entry does not export it statically', async () => {
  const loaded = await loadUvOverlaps();
  assert.equal(loaded.findUvOverlaps, findUvOverlaps);
  assert.equal(meshModule.findUvOverlaps, undefined, 'a static export would put the code in every mesh entry');
});
