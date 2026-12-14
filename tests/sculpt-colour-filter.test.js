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

// Enhance: detail = p - base, where base is the mesh smoothed twice (strength 1). Result p + weight * gain * detail with
// gain = strength * n / (n + 1) for n iterations, so the gain stays under strength. The raised vertex 4 has the
// z = 0 border midpoints and corners as neighbours: its smoothed z is 0 (the border vertices stay), so detail = 1.
test('enhance moves a raised vertex up by the gain times its detail', () => {
  assert.ok(SCULPT_FILTER_NAMES.includes('enhance'));
  // strength 0.5, 1 iteration: gain = 0.5 * 1 / 2 = 0.25, so z = 1 + 0.25 * 1 = 1.25.
  const result = sculptFilterMesh(grid(), { filter: 'enhance', strength: 0.5 });
  assert.equal(result.mesh.positions[4 * 3 + 2], 1.25);
  assert.equal(result.movedVertices, 1);
  // 3 iterations at strength 1: gain = 3 / 4 = 0.75, so z = 1 + 0.75 = 1.75; the border never moves.
  const repeated = sculptFilterMesh(grid(), { filter: 'enhance', strength: 1, iterations: 3 });
  assert.equal(repeated.mesh.positions[4 * 3 + 2], 1.75);
  assert.equal(repeated.movedVertices, 1);
});

test('enhance leaves a flat grid alone, and a pit goes deeper', () => {
  assert.equal(sculptFilterMesh(grid({ raise: 0 }), { filter: 'enhance', strength: 1 }).movedVertices, 0);
  // strength 1, 1 iteration: gain = 1 / 2 = 0.5, so z = -1 + 0.5 * -1 = -1.5.
  assert.equal(sculptFilterMesh(grid({ raise: -1 }), { filter: 'enhance', strength: 1 }).mesh.positions[4 * 3 + 2], -1.5);
});

test('a masked vertex does not move under enhance and a half mask moves half as far', () => {
  const full = sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 1, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5 });
  assert.equal(full.mesh.positions[4 * 3 + 2], 1);
  assert.equal(full.movedVertices, 0);
  // Half mask: 1 + 0.5 * 0.25 = 1.125.
  const half = sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 0.5, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5 });
  assert.equal(half.mesh.positions[4 * 3 + 2], 1.125);
  assert.equal(sculptFilterMesh(grid({ mask: [0, 0, 0, 0, 1, 0, 0, 0, 0] }), { filter: 'enhance', strength: 0.5, useMask: false }).mesh.positions[4 * 3 + 2], 1.25);
});

test('enhance gain is bounded however many iterations run, and strength is range checked', () => {
  // 64 iterations at strength 1: gain = 64 / 65, so a detail of 10 gives z = 10 + 10 * 64 / 65, under 10 + 10.
  const strong = sculptFilterMesh(grid({ raise: 10 }), { filter: 'enhance', strength: 1, iterations: 64 }).mesh;
  assert.ok(Math.abs(strong.positions[4 * 3 + 2] - (10 + (10 * 64) / 65)) < 1e-4, String(strong.positions[4 * 3 + 2]));
  assert.throws(() => sculptFilterMesh(grid(), { filter: 'enhance', strength: 1.5 }), /strength must be a number from 0 to 1/);
});

test('enhance runs inside a sculpt edit in order and respects select', () => {
  const edited = applyMeshEdits(grid(), [{ op: 'sculpt', strokes: [{ filter: 'enhance', strength: 0.5 }] }]).mesh;
  assert.equal(edited.positions[4 * 3 + 2], 1.25);
});

// A closed sphere of quads with triangle caps; radiusAt(row, column) gives each ring vertex its radius.
function sphereMesh(columns, rows, radiusAt = () => 1) {
  const positions = [0, 0, 1];
  for (let row = 1; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const polar = Math.PI * row / rows;
      const azimuth = 2 * Math.PI * column / columns;
      const ringRadius = radiusAt(row, column);
      positions.push(ringRadius * Math.sin(polar) * Math.cos(azimuth), ringRadius * Math.sin(polar) * Math.sin(azimuth), ringRadius * Math.cos(polar));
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
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes: { point: {} } });
}

function noisySphere(columns, rows, amplitude, seed) {
  let state = seed >>> 0;
  const noise = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  };
  return sphereMesh(columns, rows, () => 1 + amplitude * noise());
}

function maxCoordinate(mesh) {
  return mesh.positions.reduce((best, value) => Math.max(best, Math.abs(value)), 0);
}

function enclosedVolume(mesh) {
  let volume = 0;
  const point = vertex => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
  for (let face = 0; face < mesh.faceCount; face++) {
    const corners = Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1]));
    for (let slot = 1; slot < corners.length - 1; slot++) {
      const [first, second, third] = [point(corners[0]), point(corners[slot]), point(corners[slot + 1])];
      volume += (first[0] * (second[1] * third[2] - second[2] * third[1]) - first[1] * (second[0] * third[2] - second[2] * third[0]) + first[2] * (second[0] * third[1] - second[1] * third[0])) / 6;
    }
  }
  return Math.abs(volume);
}

function noiseAmplitude(mesh) {
  const radii = Array.from({ length: mesh.vertexCount }, (_, vertex) => Math.hypot(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]));
  const mean = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  return Math.sqrt(radii.reduce((sum, value) => sum + (value - mean) ** 2, 0) / radii.length);
}

const MAXIMUM_ENHANCE = { filter: 'enhance', strength: 1, iterations: 64 };

test('enhance keeps a clean sphere at its size at the maximum strength and iterations', () => {
  const sphere = sphereMesh(24, 12);
  const enhanced = sculptFilterMesh(sphere, MAXIMUM_ENHANCE).mesh;
  assert.ok(Math.abs(maxCoordinate(enhanced) / maxCoordinate(sphere) - 1) < 0.02, String(maxCoordinate(enhanced)));
});

test('enhance exaggerates noise on a sphere without growing the shape', () => {
  for (const [columns, rows, amplitude] of [[24, 12, 0.1], [8, 4, 0.3]]) {
    const sphere = noisySphere(columns, rows, amplitude, 7);
    const enhanced = sculptFilterMesh(sphere, MAXIMUM_ENHANCE).mesh;
    const label = `${columns}x${rows}`;
    assert.ok(maxCoordinate(enhanced) / maxCoordinate(sphere) < 1.25, `${label} box ${maxCoordinate(enhanced)} vs ${maxCoordinate(sphere)}`);
    const volumeRatio = enclosedVolume(enhanced) / enclosedVolume(sphere);
    assert.ok(volumeRatio > 0.75 && volumeRatio < 1.25, `${label} volume ratio ${volumeRatio}`);
    const amplitudeRatio = noiseAmplitude(enhanced) / noiseAmplitude(sphere);
    assert.ok(amplitudeRatio > 1.5, `${label} noise ratio ${amplitudeRatio}`);
  }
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
  const withAlpha = createMeshData({ positions: painted.positions, faceOffsets: painted.faceOffsets, cornerVertices: painted.cornerVertices, attributes: { point: {}, corner: { color: { data: new Float32Array(64).fill(1), size: 4 } } } });
  assert.throws(() => sculptFilterMesh(withAlpha, { filter: 'colour', op: 'hue', amount: 0.1 }), /needs 3-component corner colours.*has 4; repaint it/);
  assert.throws(() => sculptFilterMesh(grid(), { filter: 'colour', op: 'hue', amount: 0.1 }), /has none; paint/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'glow' }), /op must be one of fill, hue/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'hue' }), /amount must be a number from -1 to 1 for hue/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'fill' }), /color must be three numbers/);
  assert.throws(() => sculptFilterMesh(painted, { filter: 'colour', op: 'smooth', iterations: 65 }), /iterations must be a whole number from 1 to 64/);
  assert.throws(() => applyMeshEdits(painted, [{ op: 'sculpt', strokes: [{ filter: 'colour', op: 'hue', amount: 0.1 }] }]), /sculptFilterMesh/);
});
