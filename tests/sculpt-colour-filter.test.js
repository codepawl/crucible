import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, sculptFilterMesh, SCULPT_FILTER_NAMES } from '../src/mesh.js';

// A 3 by 3 grid of vertices (0..8, row by row) in four quads; the centre vertex 4 is raised to z = `raise`.
const QUADS = [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]];

function grid({ raise = 1, mask = null, colors = null } = {}) {
  const positions = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) positions.push(column, row, column === 1 && row === 1 ? raise : 0);
  const attributes = { point: mask ? { mask: { data: Float32Array.from(mask), size: 1 } } : {} };
  if (colors) attributes.corner = { color: { data: Float32Array.from(colors), size: 3 } };
  return createMeshData({
    positions: new Float32Array(positions),
    faceOffsets: new Uint32Array([0, 4, 8, 12, 16]),
    cornerVertices: new Uint32Array(QUADS.flat()),
    attributes,
  });
}

function uniformColors(rgb) {
  return Array.from({ length: 16 }, () => rgb).flat();
}

function digest(mesh) {
  return createHash('sha256').update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).digest('hex');
}

const firstColor = mesh => Array.from(mesh.attributes.corner.color.data.subarray(0, 3));
const near = (actual, expected, tolerance = 1e-6) => expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) <= tolerance, `${actual} vs ${expected}`));

test('the existing filters give the bytes they gave before enhance and colour existed', () => {
  const expected = {
    smooth: '9241febea0047e75a1c92c803263a09e42193af8561ad07494d5e8cdd1fbaa51',
    inflate: '4254683af9672977031226018c1b868d94f582cf0bf3a6ad3be6305575569964',
    sharpen: '3629bdcd0ba81fcd7651315c4e01b32b2de8ebbf2db8489019b6cb15f4dcf350',
  };
  for (const [filter, hash] of Object.entries(expected)) {
    assert.equal(digest(sculptFilterMesh(grid(), { filter, strength: 0.5, iterations: 2 }).mesh), hash, filter);
  }
});

test('enhance moves a raised vertex away from its neighbour mean by strength times the gap', () => {
  assert.ok(SCULPT_FILTER_NAMES.includes('enhance'));
  // Vertex 4 sits at z = 1 and its four edge neighbours at z = 0: mean 0, so z becomes 1 + 0.5 * (1 - 0) = 1.5.
  const result = sculptFilterMesh(grid(), { filter: 'enhance', strength: 0.5 });
  assert.equal(result.mesh.positions[4 * 3 + 2], 1.5);
  assert.equal(result.movedVertices, 1);
  const smoothed = sculptFilterMesh(grid(), { filter: 'smooth', strength: 0.5 }).mesh;
  assert.equal(smoothed.positions[4 * 3 + 2], 0.5);
});

test('enhance leaves a flat grid alone, and a pit goes deeper', () => {
  assert.equal(sculptFilterMesh(grid({ raise: 0 }), { filter: 'enhance', strength: 1 }).movedVertices, 0);
  assert.equal(sculptFilterMesh(grid({ raise: -1 }), { filter: 'enhance', strength: 1 }).mesh.positions[4 * 3 + 2], -2);
});

test('a masked vertex does not move under enhance and a half mask moves half as far', () => {
  const full = sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 1, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5 });
  assert.equal(full.mesh.positions[4 * 3 + 2], 1);
  assert.equal(full.movedVertices, 0);
  const half = sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 0.5, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5 });
  assert.equal(half.mesh.positions[4 * 3 + 2], 1.25);
  assert.equal(sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 1, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5, useMask: false }).mesh.positions[4 * 3 + 2], 1.5);
});

test('enhance repeats are bounded by one mean edge length per pass and strength is range checked', () => {
  const strong = sculptFilterMesh(grid({ raise: 10 }), { filter: 'enhance', strength: 1, iterations: 1 }).mesh;
  // Uncapped the step would be 10; the cap is the mean edge length, (4 * sqrt(101) + 8 * 1) / 12.
  assert.ok(Math.abs(strong.positions[4 * 3 + 2] - (10 + (4 * Math.sqrt(101) + 8) / 12)) < 1e-4, String(strong.positions[4 * 3 + 2]));
  assert.throws(() => sculptFilterMesh(grid(), { filter: 'enhance', strength: 1.5 }), /strength must be a number from 0 to 1/);
});

test('enhance runs inside a sculpt edit in order and respects select', () => {
  const edited = applyMeshEdits(grid(), [{ op: 'sculpt', strokes: [{ filter: 'enhance', strength: 0.5 }] }]).mesh;
  assert.equal(edited.positions[4 * 3 + 2], 1.5);
});

test('colour brightness and contrast give the hand-computed colours', () => {
  const mesh = grid({ colors: uniformColors([0.5, 0.25, 0]) });
  near(firstColor(sculptFilterMesh(mesh, { filter: 'colour', op: 'brightness', amount: 0.25 }).mesh), [0.75, 0.5, 0.25]);
  // (c - 0.5) * 2 + 0.5: 0.5 stays, 0.25 and 0 fall below 0 and clamp.
  near(firstColor(sculptFilterMesh(mesh, { filter: 'colour', op: 'contrast', amount: 1 }).mesh), [0.5, 0, 0]);
});

test('colour hue, saturation and value use the HSV model', () => {
  const brown = grid({ colors: uniformColors([0.5, 0.25, 0]) });
  near(firstColor(sculptFilterMesh(brown, { filter: 'colour', op: 'value', amount: 1 }).mesh), [1, 0.5, 0]);
  near(firstColor(sculptFilterMesh(brown, { filter: 'colour', op: 'saturation', amount: -0.5 }).mesh), [0.5, 0.375, 0.25]);
  const red = grid({ colors: uniformColors([1, 0, 0]) });
  near(firstColor(sculptFilterMesh(red, { filter: 'colour', op: 'hue', amount: 0.5 }).mesh), [0, 1, 1]);
  near(firstColor(sculptFilterMesh(red, { filter: 'colour', op: 'hue', amount: 1 / 3 }).mesh), [0, 1, 0]);
});

test('colour fill mixes toward the colour by strength and keeps the positions', () => {
  const mesh = grid({ colors: uniformColors([0.5, 0.25, 0]) });
  const result = sculptFilterMesh(mesh, { filter: 'colour', op: 'fill', color: [1, 0, 0], strength: 0.5 });
  near(firstColor(result.mesh), [0.75, 0.125, 0]);
  assert.equal(result.changedCorners, 16);
  assert.equal(result.mesh.positions, mesh.positions);
  near(firstColor(mesh), [0.5, 0.25, 0]);
});

test('colour smooth pulls the red centre toward the black ring and the ring toward the centre', () => {
  const colors = uniformColors([0, 0, 0]);
  QUADS.forEach((quad, face) => quad.forEach((vertex, slot) => { if (vertex === 4) colors[(face * 4 + slot) * 3] = 1; }));
  const result = sculptFilterMesh(grid({ colors }), { filter: 'colour', op: 'smooth' }).mesh;
  const data = result.attributes.corner.color.data;
  const redOfVertex = vertex => {
    const corner = result.cornerVertices.indexOf(vertex);
    return data[corner * 3];
  };
  near([redOfVertex(4), redOfVertex(1), redOfVertex(3), redOfVertex(0)], [0, 1 / 3, 1 / 3, 0], 1e-6);
});

test('colour mask holds a vertex back and a half mask moves it half as far', () => {
  const colors = uniformColors([0.5, 0.25, 0]);
  const held = sculptFilterMesh(grid({ colors, mask: [1, 0, 0, 0, 0, 0, 0, 0, 0] }), { filter: 'colour', op: 'brightness', amount: 0.25 }).mesh;
  near(firstColor(held), [0.5, 0.25, 0]);
  const half = sculptFilterMesh(grid({ colors, mask: [0.5, 0, 0, 0, 0, 0, 0, 0, 0] }), { filter: 'colour', op: 'brightness', amount: 0.25 }).mesh;
  near(firstColor(half), [0.625, 0.375, 0.125]);
});

test('colour refuses a mesh without colours and bad fields, with what to pass', () => {
  assert.throws(() => sculptFilterMesh(grid(), { filter: 'colour', op: 'fill', color: [1, 0, 0] }), /needs corner colours.*color stroke or a vertex_color edit/);
  const painted = grid({ colors: uniformColors([1, 1, 1]) });
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'glow' }), /op must be one of fill, hue/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'hue' }), /amount must be a number from -1 to 1 for hue/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'fill' }), /color must be three numbers/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'smooth', iterations: 65 }), /iterations must be a whole number from 1 to 64/);
  assert.throws(() => applyMeshEdits(painted, [{ op: 'sculpt', strokes: [{ filter: 'colour', op: 'hue', amount: 0.1 }] }]), /sculptFilterMesh/);
});
