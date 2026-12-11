import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { expandMask, maskByCavity, maskByColor, extractMask, sliceMask } from '../src/mesh.js';

// A size x size vertex grid in the XY plane, quads facing +Z, spaced `spacing` apart, centred on the origin.
function grid(size, { spacing = 1, dents = {}, colors = null } = {}) {
  const positions = new Float32Array(size * size * 3);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const vertex = row * size + column;
      positions.set([(column - (size - 1) / 2) * spacing, (row - (size - 1) / 2) * spacing, dents[vertex] ?? 0], vertex * 3);
    }
  }
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let row = 0; row < size - 1; row++) {
    for (let column = 0; column < size - 1; column++) {
      const base = row * size + column;
      cornerVertices.push(base, base + 1, base + size + 1, base + size);
      faceOffsets.push(cornerVertices.length);
    }
  }
  const attributes = {};
  if (colors) attributes.corner = { color: { data: Float32Array.from(cornerVertices.flatMap(vertex => colors[vertex])), size: 3 } };
  return createMeshData({ positions, faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices), attributes });
}

function withMask(mesh, values) {
  const attributes = { point: { ...mesh.attributes.point, mask: { data: Float32Array.from(values), size: 1 } } };
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function maskedVertices(mask, threshold = 0.5) {
  return [...mask].flatMap((value, vertex) => (value >= threshold ? [vertex] : []));
}

const CENTRE = 12;

test('expandMask with 1 step masks the centre of a 5x5 grid and its 4 edge neighbours, 5 vertices', () => {
  const source = grid(5);
  const { mask, mesh, summary } = expandMask(source, { seeds: [CENTRE], steps: 1 });
  assert.deepEqual(maskedVertices(mask), [7, 11, 12, 13, 17]);
  assert.equal(summary.masked, 5);
  assert.equal(mesh.attributes.point.mask.data, mask);
});

test('expandMask with 2 steps adds the diamond: 13 vertices', () => {
  const { mask } = expandMask(grid(5), { seeds: [CENTRE], steps: 2 });
  assert.equal(maskedVertices(mask).length, 13);
  assert.equal(mask[0], 0);
  assert.equal(mask[2], 1);
});

test('expandMask by distance follows edge length: 1.5 on a unit grid is 5 vertices, 2.5 is 13', () => {
  const unit = grid(5);
  assert.deepEqual(maskedVertices(expandMask(unit, { seeds: [CENTRE], distance: 1.5 }).mask), [7, 11, 12, 13, 17]);
  assert.equal(maskedVertices(expandMask(unit, { seeds: [CENTRE], distance: 2.5 }).mask).length, 13);
});

test('expandMask distance is length, not edge count: 1.5 on a half-unit grid reaches 3 edges and masks 21 vertices', () => {
  const half = grid(5, { spacing: 0.5 });
  const { mask } = expandMask(half, { seeds: [CENTRE], distance: 1.5 });
  assert.equal(maskedVertices(mask).length, 21);
  assert.deepEqual([0, 4, 20, 24].map(corner => mask[corner]), [0, 0, 0, 0]);
  assert.equal(maskedVertices(expandMask(half, { seeds: [CENTRE], steps: 1 }).mask).length, 5);
});

// One hexagon, vertex 0 the seed: the long way round is 4 short edges to vertex 4 (length 10), the short way in edges is
// 2 long edges through vertex 5 (length 14.1).
function detourHexagon() {
  const positions = Float32Array.from([0, 0, 0, 2.5, 0, 0, 5, 0, 0, 7.5, 0, 0, 10, 0, 0, 5, 5, 0]);
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from([0, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5]),
    attributes: {},
  });
}

test('expandMask distance takes the shortest path by length even when it uses more edges', () => {
  const hexagon = detourHexagon();
  assert.deepEqual(maskedVertices(expandMask(hexagon, { seeds: [0], distance: 10 }).mask), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(maskedVertices(expandMask(hexagon, { seeds: [0], distance: 9 }).mask), [0, 1, 2, 3, 5]);
  assert.deepEqual(maskedVertices(expandMask(hexagon, { seeds: [0], steps: 2 }).mask), [0, 1, 2, 4, 5]);
});

test('expandMask on a 200x200 grid at 256 steps finishes well inside a second and fills the grid', () => {
  const big = grid(200);
  const started = performance.now();
  const { mask } = expandMask(big, { seeds: [100 * 200 + 100], steps: 256 });
  const elapsed = performance.now() - started;
  assert.equal(maskedVertices(mask).length, 200 * 200);
  // A shared CI runner takes about 400 ms here; the walk that scanned every vertex per step took about 1400 ms on a fast laptop.
  assert.ok(elapsed < 1000, `expandMask took ${Math.round(elapsed)} ms on 40000 vertices; the walk must not scan every vertex per step`);
});

test('expandMask takes several seeds', () => {
  const { mask } = expandMask(grid(5), { seeds: [0, 24], steps: 1 });
  assert.deepEqual(maskedVertices(mask), [0, 1, 5, 19, 23, 24]);
});

test('expandMask falloff eases from 1 to 0 past the reach and an ignored falloff would fail this', () => {
  const sharp = expandMask(grid(5), { seeds: [CENTRE], steps: 1 }).mask;
  const soft = expandMask(grid(5), { seeds: [CENTRE], steps: 1, falloff: 2 }).mask;
  assert.equal(sharp[2], 0);
  assert.equal(soft[7], 1);
  assert.equal(soft[2], 0.5);
  assert.equal(soft[0], 0);
  const wide = expandMask(grid(5), { seeds: [CENTRE], distance: 1, falloff: 2 }).mask;
  assert.ok(Math.abs(wide[2] - 0.5) < 1e-6, `${wide[2]}`);
});

test('expandMask treats the two sides of a seam as one vertex', () => {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0]);
  const seamed = createMeshData({
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
  });
  const { mask } = expandMask(seamed, { seeds: [1], steps: 1 });
  // Vertex 1 and 4 are one point, so both copies reach the welded neighbours 0, 2 and 5 (vertex 3 and 6 are two edges away).
  assert.deepEqual([...mask], [1, 1, 1, 0, 1, 1, 0, 1]);
});

test('expandMask is deterministic and leaves the input alone', () => {
  const source = grid(5);
  const before = JSON.stringify([...source.positions]);
  const first = expandMask(source, { seeds: [CENTRE], distance: 2.5, falloff: 1 });
  const second = expandMask(source, { seeds: [CENTRE], distance: 2.5, falloff: 1 });
  assert.deepEqual(Buffer.from(first.mask.buffer), Buffer.from(second.mask.buffer));
  assert.equal(JSON.stringify([...source.positions]), before);
  assert.equal(source.attributes.point.mask, undefined);
});

test('expandMask errors name the value and what to pass', () => {
  const source = grid(5);
  assert.throws(() => expandMask(source, { steps: 1 }), /seeds must be a list of 1 to 4096 vertex indices from 0 to 24/);
  assert.throws(() => expandMask(source, { seeds: [25], steps: 1 }), /seeds.*\[25\]/);
  assert.throws(() => expandMask(source, { seeds: [1] }), /exactly one of steps .* or distance/);
  assert.throws(() => expandMask(source, { seeds: [1], steps: 1, distance: 1 }), /exactly one of steps/);
  assert.throws(() => expandMask(source, { seeds: [1], steps: 1.5 }), /steps must be a whole number from 1 to 256.*1\.5/);
  assert.throws(() => expandMask(source, { seeds: [1], distance: -2 }), /distance must be a number above 0.*-2/);
  assert.throws(() => expandMask(source, { seeds: [1], steps: 1, falloff: 0.5 }), /falloff is a whole number of extra edges/);
  assert.throws(() => expandMask(source, { seeds: [1], steps: 1, radius: 3 }), /unknown option radius/);
});

test('maskByCavity masks exactly the two dent vertices and leaves the flat part at 0', () => {
  const dented = grid(7, { dents: { 24: -0.3, 25: -0.3 } });
  const { mask, summary } = maskByCavity(dented, { factor: 4 });
  assert.deepEqual(maskedVertices(mask), [24, 25]);
  assert.ok(mask[24] > 0.5 && mask[25] > 0.5);
  for (let vertex = 0; vertex < 49; vertex++) {
    if (vertex !== 24 && vertex !== 25) assert.equal(mask[vertex], 0, `vertex ${vertex}`);
  }
  assert.equal(summary.masked, 2);
});

test('maskByCavity factor scales the mask and invert flips it to the bulges', () => {
  const dented = grid(5, { dents: { 12: -0.3 } });
  const weak = maskByCavity(dented, { factor: 1 }).mask[12];
  const strong = maskByCavity(dented, { factor: 2 }).mask[12];
  const expected = 0.3 / Math.hypot(1, 0.3); // depth 0.3 over the mean edge length of the dented vertex
  assert.ok(Math.abs(weak - expected) < 1e-6 && Math.abs(strong - 2 * expected) < 1e-6, `${weak} ${strong}`);
  const bump = grid(5, { dents: { 12: 0.3 } });
  assert.equal(maskByCavity(bump, { factor: 4 }).mask[12], 0);
  assert.deepEqual(maskedVertices(maskByCavity(bump, { factor: 4, invert: true }).mask), [12]);
  assert.equal(maskByCavity(dented, { factor: 4, invert: true }).mask[12], 0);
});

test('maskByCavity gives a flat grid an empty mask and rejects bad options', () => {
  assert.equal(maskedVertices(maskByCavity(grid(5), { factor: 50 }).mask, 1e-9).length, 0);
  assert.throws(() => maskByCavity(grid(5), { factor: 0 }), /factor must be a number above 0.*got 0/);
  assert.throws(() => maskByCavity(grid(5), { invert: 'yes' }), /invert must be true or false.*"yes"/);
});

test('maskByColor masks the red vertices and the threshold decides how near counts', () => {
  const colors = Array.from({ length: 25 }, (_, vertex) => (vertex % 5 < 2 ? [1, 0, 0] : [0, 0, 1]));
  colors[2] = [0.9, 0.1, 0];
  const painted = grid(5, { colors });
  assert.deepEqual(maskedVertices(maskByColor(painted, { color: [1, 0, 0], threshold: 0.05 }).mask), [0, 1, 5, 6, 10, 11, 15, 16, 20, 21]);
  const near = maskByColor(painted, { color: [1, 0, 0], threshold: 0.2 }).mask;
  assert.equal(near[2], 1);
  assert.equal(near[3], 0);
  const eased = maskByColor(painted, { color: [1, 0, 0], threshold: 0.05, falloff: 0.2 }).mask;
  assert.ok(eased[2] > 0 && eased[2] < 1, `${eased[2]}`);
});

test('maskByColor errors when there is no colour and names bad input', () => {
  assert.throws(() => maskByColor(grid(3), { color: [1, 0, 0] }), /no corner attribute "color"/);
  const painted = grid(3, { colors: Array.from({ length: 9 }, () => [0, 0, 0]) });
  assert.throws(() => maskByColor(painted, { color: [2, 0, 0] }), /color must be three numbers from 0 to 1.*\[2,0,0\]/);
  assert.throws(() => maskByColor(painted, { color: [1, 0, 0], threshold: 5 }), /threshold must be a number/);
});

function topLeftMasked() {
  // Vertices 0, 1, 2, 5, 6, 7 of a 4x4 grid (the top two rows of three) are masked: faces 0 and 1 hold only masked vertices.
  const values = new Array(16).fill(0);
  for (const vertex of [0, 1, 2, 4, 5, 6]) values[vertex] = 1;
  return withMask(grid(4), values);
}

test('extractMask returns exactly the faces whose vertices are all masked, with their positions', () => {
  const source = topLeftMasked();
  const { mesh, summary } = extractMask(source);
  assert.equal(mesh.faceCount, 2);
  assert.equal(mesh.vertexCount, 6);
  assert.equal(summary.faces, 2);
  assert.equal(summary.source, 9);
  const xy = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) xy.push(`${mesh.positions[vertex * 3]},${mesh.positions[vertex * 3 + 1]}`);
  assert.deepEqual(xy.sort(), ['-0.5,-0.5', '-0.5,-1.5', '-1.5,-0.5', '-1.5,-1.5', '0.5,-0.5', '0.5,-1.5']);
});

test('extractMask threshold decides which vertices count, and a thickness adds the solidify shell', () => {
  const half = withMask(grid(3), [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.2, 0.2, 0.2]);
  assert.equal(extractMask(half, { threshold: 0.5 }).mesh.faceCount, 2);
  assert.throws(() => extractMask(half, { threshold: 0.7 }), /no face has all of its vertices at mask 0\.7 or above/);
  const flat = extractMask(half).mesh;
  const thick = extractMask(half, { thickness: 0.2 }).mesh;
  assert.ok(thick.faceCount > flat.faceCount * 2 - 1);
  assert.equal(thick.vertexCount, flat.vertexCount * 2);
  const zs = [...thick.positions].filter((_, index) => index % 3 === 2);
  assert.ok(Math.min(...zs) < -0.19, `${Math.min(...zs)}`);
});

test('sliceMask returns two meshes whose face counts add up to the source', () => {
  const source = topLeftMasked();
  const { masked, rest, summary } = sliceMask(source);
  assert.equal(masked.faceCount, 2);
  assert.equal(rest.faceCount, 7);
  assert.equal(masked.faceCount + rest.faceCount, source.faceCount);
  assert.deepEqual(summary, { maskedFaces: 2, restFaces: 7 });
  assert.equal(masked.vertexCount, 6);
  assert.equal(rest.vertexCount, 14);
});

test('extract and slice leave the source untouched and give the same bytes twice', () => {
  const source = topLeftMasked();
  const positions = Float32Array.from(source.positions);
  const faceOffsets = Uint32Array.from(source.faceOffsets);
  const first = sliceMask(source);
  const second = sliceMask(source);
  assert.deepEqual(first.masked.positions, second.masked.positions);
  assert.deepEqual(first.rest.cornerVertices, second.rest.cornerVertices);
  assert.deepEqual(extractMask(source).mesh.positions, extractMask(source).mesh.positions);
  assert.deepEqual(source.positions, positions);
  assert.deepEqual(source.faceOffsets, faceOffsets);
  assert.equal(source.faceCount, 9);
});

test('extract and slice name what to pass when the mask is missing or does not split the mesh', () => {
  assert.throws(() => extractMask(grid(3)), /no point attribute "mask".*expandMask, maskByCavity, maskByColor/);
  assert.throws(() => sliceMask(grid(3)), /no point attribute "mask"/);
  const everything = withMask(grid(3), new Array(9).fill(1));
  assert.throws(() => sliceMask(everything), /every face has all of its vertices at mask 0\.5 or above/);
  assert.equal(extractMask(everything).mesh.faceCount, 4);
  assert.throws(() => sliceMask(topLeftMasked(), { threshold: 2 }), /threshold must be a number above 0 and at most 1.*2/);
  assert.throws(() => extractMask(topLeftMasked(), { thickness: -1 }), /thickness must be a number above 0/);
});

test('expandMask feeds extractMask: 2 steps from the centre of a 5x5 grid extracts the 4 faces around it', () => {
  const { mesh } = expandMask(grid(5), { seeds: [CENTRE], steps: 2 });
  const piece = extractMask(mesh).mesh;
  assert.equal(piece.faceCount, 4);
  assert.equal(piece.vertexCount, 9);
});
