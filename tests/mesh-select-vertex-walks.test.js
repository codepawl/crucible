import assert from 'node:assert/strict';
import test from 'node:test';
import '../src/mesh-select-rules.js';
import { createMeshData } from '../src/mesh-data.js';
import { selectVertices } from '../src/mesh-dissolve.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';

// Vertex rules loop and ring (#3752): the vertices of the edge loop or edge ring through a seed edge.

function meshOf(positionList, faceList) {
  const faceOffsets = new Uint32Array(faceList.length + 1);
  faceList.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({
    positions: new Float32Array(positionList.flat()),
    faceOffsets,
    cornerVertices: new Uint32Array(faceList.flat()),
  });
}

// 4 by 4 quads: vertex (column, row) is row * 5 + column.
function grid() {
  const positions = [];
  for (let row = 0; row <= 4; row += 1) for (let column = 0; column <= 4; column += 1) positions.push([column, row, 0]);
  const faces = [];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const corner = row * 5 + column;
      faces.push([corner, corner + 1, corner + 6, corner + 5]);
    }
  }
  return meshOf(positions, faces);
}

// A strip of one row of quads: every top and bottom edge pair is its own ring.
function strip(columns) {
  const positions = [];
  for (let row = 0; row <= 1; row += 1) for (let column = 0; column <= columns; column += 1) positions.push([column, row, 0]);
  const faces = [];
  for (let column = 0; column < columns; column += 1) faces.push([column, column + 1, column + columns + 2, column + columns + 1]);
  return meshOf(positions, faces);
}

// Open tube of 4 sides and 3 levels: vertex (level, side) is level * 4 + side.
function tube() {
  const positions = [];
  for (let level = 0; level < 3; level += 1) {
    for (let side = 0; side < 4; side += 1) positions.push([Math.round(Math.cos(side * Math.PI / 2)), Math.round(Math.sin(side * Math.PI / 2)), level]);
  }
  const faces = [];
  for (let level = 0; level < 2; level += 1) {
    for (let side = 0; side < 4; side += 1) {
      const next = (side + 1) % 4;
      faces.push([level * 4 + side, level * 4 + next, (level + 1) * 4 + next, (level + 1) * 4 + side]);
    }
  }
  return meshOf(positions, faces);
}

// A cube: every corner is a 3-valent pole.
function cube() {
  const positions = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  return meshOf(positions, [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]);
}

const pick = (mesh, rule) => [...selectVertices(mesh, rule)].flatMap((value, index) => (value ? [index] : []));

test('loop on a grid row runs to both borders, from two adjacent vertices', () => {
  const mesh = grid();
  assert.deepEqual(pick(mesh, { loop: { vertices: [11, 12] } }), [10, 11, 12, 13, 14]);
  assert.deepEqual(pick(mesh, { loop: { vertices: [7, 12] } }), [2, 7, 12, 17, 22]);
});

test('ring on a grid edge crosses the row, which is not the loop', () => {
  const mesh = grid();
  assert.deepEqual(pick(mesh, { ring: { vertices: [11, 12] } }), [1, 2, 6, 7, 11, 12, 16, 17, 21, 22]);
  assert.notDeepEqual(pick(mesh, { ring: { vertices: [11, 12] } }), pick(mesh, { loop: { vertices: [11, 12] } }));
});

test('a border edge stops its loop at the next border vertex and its ring crosses the grid', () => {
  const mesh = grid();
  assert.deepEqual(pick(mesh, { loop: { vertices: [0, 1] } }), [0, 1]);
  assert.deepEqual(pick(mesh, { ring: { vertices: [0, 1] } }), [0, 1, 5, 6, 10, 11, 15, 16, 20, 21]);
});

test('on a tube the loop and the ring close up', () => {
  const mesh = tube();
  assert.deepEqual(pick(mesh, { loop: { vertices: [4, 5] } }), [4, 5, 6, 7]);
  assert.deepEqual(pick(mesh, { ring: { vertices: [0, 4] } }), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pick(mesh, { ring: { vertices: [4, 8] } }), [4, 5, 6, 7, 8, 9, 10, 11]);
});

test('a loop stops at a pole and a ring goes round the cube', () => {
  const mesh = cube();
  assert.deepEqual(pick(mesh, { loop: { vertices: [0, 1] } }), [0, 1]);
  assert.deepEqual(pick(mesh, { ring: { vertices: [0, 1] } }), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('loops wrap and nest with the other vertex rules', () => {
  const mesh = grid();
  assert.deepEqual(pick(mesh, { grow: { loop: { vertices: [11, 12] } } }), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.deepEqual(pick(mesh, { checker: { loop: { vertices: [11, 12] } }, every: 2 }), [10, 12, 14]);
  assert.deepEqual(pick(mesh, { loop: { ring: { vertices: [11, 12] } } }), [1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22]);
  const moved = applyMeshEdits(mesh, [{ op: 'translate', verts: { loop: { vertices: [11, 12] } }, offset: [0, 0, 1] }]).mesh;
  const lifted = [...moved.positions].filter((_, index) => index % 3 === 2).flatMap((z, vertex) => (z === 1 ? [vertex] : []));
  assert.deepEqual(lifted, [10, 11, 12, 13, 14]);
});

test('seeds that share no edge, and stray fields, are refused with what to pass', () => {
  const mesh = grid();
  assert.throws(() => selectVertices(mesh, { loop: { vertices: [0, 12] } }), /Selection rule loop: .*share an edge.*\{"vertices":\[5,6\]\}/);
  assert.throws(() => selectVertices(mesh, { ring: { vertices: [3] } }), /Selection rule ring: .*share an edge/);
  assert.throws(() => selectVertices(mesh, { loop: { vertices: [0, 1] }, steps: 2 }), /loop: unknown fields steps; this rule takes loop/);
  assert.throws(() => selectVertices(strip(300), { ring: { all: true } }), /ring: the seed vertices lie on more than 256 different rings/);
});

test('the older vertex rules give the same vertices as before', () => {
  const mesh = grid();
  assert.deepEqual(pick(mesh, { grow: { vertices: [12] } }), [7, 11, 12, 13, 17]);
  assert.deepEqual(pick(mesh, { shrink: { grow: { vertices: [12] } } }), [12]);
  assert.deepEqual(pick(mesh, { checker: { all: true }, every: 6 }), [0, 6, 12, 18, 24]);
  assert.deepEqual(pick(mesh, { side: { vertices: [12] }, axis: 'x' }), [3, 4, 8, 9, 13, 14, 18, 19, 23, 24]);
  assert.deepEqual(pick(mesh, { mirror: { vertices: [1] }, axis: 'x', at: 2 }), [3]);
  assert.deepEqual(pick(mesh, { linked: { vertices: [0] } }), Array.from({ length: 25 }, (_, index) => index));
});

test('loop through a very long row does not overflow the call stack', () => {
  const columns = 130000;
  const width = columns + 1;
  const positions = [];
  for (let row = 0; row <= 2; row += 1) for (let column = 0; column <= columns; column += 1) positions.push([column, row, 0]);
  const faces = [];
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < columns; column += 1) faces.push([row * width + column, row * width + column + 1, (row + 1) * width + column + 1, (row + 1) * width + column]);
  }
  const picked = pick(meshOf(positions, faces), { loop: { vertices: [width + 2, width + 3] } });
  assert.equal(picked.length, width);
  assert.equal(picked[0], width);
  assert.equal(picked.at(-1), width + columns);
});
