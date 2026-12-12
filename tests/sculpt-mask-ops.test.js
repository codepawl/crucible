import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData, normalizeMeshEdits } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';

// A flat grid of 5 by 3 vertices (4 by 2 quads). Vertex (column, row) has index row * 5 + column.
const COLUMNS = 5;
const ROWS = 3;
const vertexAt = (column, row) => row * COLUMNS + column;

function gridMesh({ mask, faceSets } = {}) {
  const positions = [];
  for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) positions.push(column, row, 0);
  const cornerVertices = [];
  for (let row = 0; row < ROWS - 1; row++) {
    for (let column = 0; column < COLUMNS - 1; column++) {
      cornerVertices.push(vertexAt(column, row), vertexAt(column + 1, row), vertexAt(column + 1, row + 1), vertexAt(column, row + 1));
    }
  }
  const faceCount = cornerVertices.length / 4;
  const attributes = { point: {}, face: {} };
  if (mask) attributes.point.mask = { data: Float32Array.from(mask), size: 1 };
  if (faceSets) attributes.face.face_set = { data: Int32Array.from(faceSets), size: 1 };
  return createMeshData({
    positions: new Float32Array(positions),
    faceOffsets: Uint32Array.from({ length: faceCount + 1 }, (_, face) => face * 4),
    cornerVertices: Uint32Array.from(cornerVertices),
    attributes,
  });
}

function maskWithPeak(value = 1) {
  const mask = new Array(COLUMNS * ROWS).fill(0);
  mask[vertexAt(2, 1)] = value;
  return mask;
}

function runMaskOp(mask, entry) {
  return Array.from(sculptMesh(gridMesh({ mask }), { strokes: [entry] }).mesh.attributes.point.mask.data);
}

const PUFF = { type: 'inflate', center: [2, 1, 0], radius: 10, strength: 0.5, falloff: 'constant' };

test('grow_mask makes each vertex the largest mask among its edge neighbours', () => {
  const grown = runMaskOp(maskWithPeak(), { filter: 'grow_mask' });
  const expected = new Array(COLUMNS * ROWS).fill(0);
  for (const [column, row] of [[2, 1], [1, 1], [3, 1], [2, 0], [2, 2]]) expected[vertexAt(column, row)] = 1;
  assert.deepEqual(grown, expected);
});

test('grow_mask runs its iterations one ring at a time', () => {
  const twice = runMaskOp(maskWithPeak(), { filter: 'grow_mask', iterations: 2 });
  assert.equal(twice[vertexAt(0, 1)], 1);
  assert.equal(twice[vertexAt(4, 1)], 1);
  assert.equal(twice[vertexAt(0, 0)], 0);
  assert.equal(twice[vertexAt(1, 0)], 1);
});

test('shrink_mask makes each vertex the smallest mask among its edge neighbours', () => {
  const shrunk = runMaskOp(maskWithPeak(), { filter: 'shrink_mask' });
  assert.deepEqual(shrunk, new Array(COLUMNS * ROWS).fill(0));
  const wide = new Array(COLUMNS * ROWS).fill(1);
  wide[vertexAt(0, 0)] = 0;
  const eroded = runMaskOp(wide, { filter: 'shrink_mask' });
  assert.deepEqual([eroded[vertexAt(0, 0)], eroded[vertexAt(1, 0)], eroded[vertexAt(0, 1)], eroded[vertexAt(1, 1)]], [0, 0, 0, 1]);
});

test('sharpen_mask pushes values toward 0 or 1 around 0.5 and leaves 0.5 alone', () => {
  const mask = new Array(COLUMNS * ROWS).fill(0);
  mask[0] = 0.25;
  mask[1] = 0.5;
  mask[2] = 0.75;
  mask[3] = 1;
  const half = runMaskOp(mask, { filter: 'sharpen_mask', strength: 0.5 });
  assert.deepEqual(half.slice(0, 5), [0.125, 0.5, 0.875, 1, 0]);
  const full = runMaskOp(mask, { filter: 'sharpen_mask', strength: 1 });
  assert.deepEqual(full.slice(0, 5), [0, 0.5, 1, 1, 0]);
  const twice = runMaskOp(mask, { filter: 'sharpen_mask', strength: 0.5, iterations: 2 });
  assert.deepEqual(twice.slice(0, 3), [0.0625, 0.5, 0.9375]);
});

test('mask operations give the same bytes for the same input and stay in the selected region', () => {
  const run = () => sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [{ filter: 'grow_mask', iterations: 3 }, { filter: 'sharpen_mask' }] }).mesh;
  assert.deepEqual(Buffer.from(run().attributes.point.mask.data.buffer), Buffer.from(run().attributes.point.mask.data.buffer));
  const selected = sculptMesh(gridMesh({ mask: maskWithPeak() }), { select: { faces: [0] }, strokes: [{ filter: 'grow_mask' }] }).mesh;
  assert.equal(selected.attributes.point.mask.data[vertexAt(3, 1)], 0);
});

test('a mask stroke followed by grow_mask in one edit keeps the grown mask', () => {
  const stroke = { type: 'mask', center: [2, 1, 0], radius: 0.4, strength: 1, falloff: 'constant' };
  const result = sculptMesh(gridMesh(), { strokes: [stroke, { filter: 'grow_mask' }] }).mesh;
  assert.equal(result.attributes.point.mask.data[vertexAt(1, 1)], 1);
  assert.equal(result.attributes.point.mask.data[vertexAt(0, 1)], 0);
});

test('invert_mask works as a stroke through a sculpt edit', () => {
  const result = sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [{ type: 'invert_mask', center: [2, 1, 0], radius: 10, strength: 1, falloff: 'constant' }] }).mesh;
  assert.equal(result.attributes.point.mask.data[vertexAt(2, 1)], 0);
  assert.equal(result.attributes.point.mask.data[vertexAt(0, 0)], 1);
});

test('a masked vertex does not move under a stroke, so growing the mask holds more vertices still', () => {
  const plain = sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [PUFF] }).mesh;
  const grown = sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [{ filter: 'grow_mask' }, PUFF] }).mesh;
  assert.equal(plain.positions[vertexAt(1, 1) * 3 + 2] !== 0, true);
  assert.equal(grown.positions[vertexAt(1, 1) * 3 + 2], 0);
});

test('mask operations refuse bad input with an error that says what to pass', () => {
  const run = entry => () => sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [entry] });
  assert.throws(run({ filter: 'grow_mask', iterations: 0 }), /iterations must be a whole number from 1 to 32/);
  assert.throws(run({ filter: 'shrink_mask', iterations: 33 }), /iterations must be a whole number from 1 to 32/);
  assert.throws(run({ filter: 'grow_mask', iterations: 1.5 }), /iterations/);
  assert.throws(run({ filter: 'sharpen_mask', strength: 0 }), /strength must be a number above 0 and at most 1/);
  assert.throws(run({ filter: 'sharpen_mask', strength: 2 }), /strength must be a number above 0 and at most 1/);
  assert.throws(run({ filter: 'grow_mask', strength: 0.5 }), /one of filter, iterations for grow_mask; remove "strength"/);
  assert.throws(run({ filter: 'hide' }), /faceSets .* or maskAbove/);
  assert.throws(run({ filter: 'hide', maskAbove: 0 }), /maskAbove must be a number above 0/);
  assert.throws(run({ filter: 'hide', faceSets: [] }), /faceSets must be a list of 1 to 64 face set ids/);
  assert.throws(run({ filter: 'hide', faceSets: [-1] }), /faceSets must be a list/);
  assert.throws(run({ filter: 'show_all', faceSets: [1] }), /remove "faceSets"/);
  assert.throws(run({ filter: 'nope' }), /one of smooth, inflate, relax, sharpen, enhance, grow_mask, shrink_mask, sharpen_mask, hide, show_all, detail, cloth/);
});

test('a recipe edit names the bad field of a mask operation by its path', () => {
  assert.throws(
    () => normalizeMeshEdits([{ op: 'sculpt', strokes: [{ filter: 'grow_mask', iterations: 99 }] }]),
    /edits\[0\]\.strokes\[0\]\.iterations/,
  );
  const [edit] = normalizeMeshEdits([{ op: 'sculpt', strokes: [{ filter: 'hide', faceSets: [2, 1, 2] }, { filter: 'show_all' }] }]);
  assert.deepEqual(edit.strokes, [{ filter: 'hide', faceSets: [1, 2] }, { filter: 'show_all' }]);
});

// Faces 0 and 1 (the left two columns of the bottom row) are face set 1; every other face is in no set.
const FACE_SETS = [1, 1, 0, 0, 0, 0, 0, 0];

function heights(mesh) {
  return Array.from({ length: COLUMNS * ROWS }, (_, vertex) => mesh.positions[vertex * 3 + 2]);
}

test('hide by face set leaves its vertices byte-identical under the next strokes, show_all restores them', () => {
  const source = gridMesh({ faceSets: FACE_SETS });
  const hidden = sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [1] }, PUFF] }).mesh;
  const hiddenPositions = new Uint8Array(hidden.positions.buffer);
  for (const [column, row] of [[0, 0], [1, 0]]) {
    const vertex = vertexAt(column, row);
    assert.deepEqual(hiddenPositions.slice(vertex * 12, vertex * 12 + 12), new Uint8Array(source.positions.buffer).slice(vertex * 12, vertex * 12 + 12));
  }
  assert.equal(heights(hidden)[vertexAt(4, 2)] !== 0, true);
  assert.equal(heights(hidden)[vertexAt(0, 0)], 0);
  const restored = sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [1] }, { filter: 'show_all' }, PUFF] }).mesh;
  const open = sculptMesh(source, { strokes: [PUFF] }).mesh;
  assert.deepEqual(Buffer.from(restored.positions.buffer), Buffer.from(open.positions.buffer));
  assert.equal(heights(restored)[vertexAt(0, 0)] !== 0, true);
});

test('strokes before hide still move the hidden faces', () => {
  const result = sculptMesh(gridMesh({ faceSets: FACE_SETS }), { strokes: [PUFF, { filter: 'hide', faceSets: [1] }, { ...PUFF, strength: 1 }] }).mesh;
  assert.equal(heights(result)[vertexAt(0, 0)] !== 0, true);
  assert.equal(heights(result)[vertexAt(4, 0)] > heights(result)[vertexAt(0, 0)], true);
});

test('hide by mask threshold keeps every face that touches a masked vertex out of the next strokes', () => {
  const hidden = sculptMesh(gridMesh({ mask: maskWithPeak() }), { strokes: [{ filter: 'hide', maskAbove: 0.5 }, { ...PUFF, strength: 1 }] }).mesh;
  const moved = heights(hidden).map(height => height !== 0);
  assert.equal(moved[vertexAt(2, 1)], false);
  assert.equal(moved[vertexAt(1, 1)], true);
  assert.equal(moved[vertexAt(0, 0)], true);
});

test('hide combines face sets and the mask threshold, and hide stacks until show_all', () => {
  const source = gridMesh({ faceSets: FACE_SETS, mask: maskWithPeak() });
  const both = sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [1], maskAbove: 0.5 }, PUFF] }).mesh;
  const stacked = sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [1] }, { filter: 'hide', maskAbove: 0.5 }, PUFF] }).mesh;
  assert.deepEqual(Buffer.from(both.positions.buffer), Buffer.from(stacked.positions.buffer));
  assert.equal(heights(both)[vertexAt(2, 1)], 0);
  assert.equal(heights(both)[vertexAt(0, 0)], 0);
});

test('hide respects the selection of the edit and never frees a vertex the edit did not select', () => {
  const source = gridMesh({ faceSets: FACE_SETS });
  const result = sculptMesh(source, { select: { faces: [4, 5] }, strokes: [{ filter: 'hide', faceSets: [1] }, { filter: 'show_all' }, PUFF] }).mesh;
  assert.equal(heights(result)[vertexAt(0, 0)], 0);
  assert.equal(heights(result)[vertexAt(0, 1)] !== 0, true);
});

test('hide refuses a missing face set, a mesh with every face hidden and a bad id with advice', () => {
  const source = gridMesh({ faceSets: FACE_SETS });
  assert.throws(() => sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [7] }] }), /face set 7, which this mesh does not have. Pass one of \[1\] or use maskAbove/);
  assert.throws(() => sculptMesh(source, { strokes: [{ filter: 'hide', faceSets: [0, 1] }] }), /hide every face .* show_all/);
});
