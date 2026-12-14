import assert from 'node:assert/strict';
import test from 'node:test';
import '../src/mesh-select-rules.js';
import { createMeshData } from '../src/mesh-data.js';
import { selectFaces } from '../src/mesh-select.js';
import { selectEdges, edgeFaces } from '../src/mesh-bevel.js';
import { selectVertices } from '../src/mesh-dissolve.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';

// Edge and vertex selection rules (#3752): side, linked, mirror, grow, shrink, checker, random, and the lasso on faces, edges and vertices.

function meshOf(positionList, faceList) {
  const faceOffsets = new Uint32Array(faceList.length + 1);
  faceList.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({
    positions: new Float32Array(positionList.flat()),
    faceOffsets,
    cornerVertices: new Uint32Array(faceList.flat()),
  });
}

// A columns by rows grid of quads in the z = 0 plane: vertex (column, row) is row * (columns + 1) + column, face (column, row) is row * columns + column.
function gridParts(columns, rows, originX = 0, vertexBase = 0) {
  const positions = [];
  for (let row = 0; row <= rows; row += 1) for (let column = 0; column <= columns; column += 1) positions.push([originX + column, row, 0]);
  const faces = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const corner = vertexBase + row * (columns + 1) + column;
      faces.push([corner, corner + 1, corner + columns + 2, corner + columns + 1]);
    }
  }
  return { positions, faces };
}

const grid = (columns, rows) => {
  const { positions, faces } = gridParts(columns, rows);
  return meshOf(positions, faces);
};

function twoSeparateGrids() {
  const first = gridParts(2, 1);
  const second = gridParts(2, 1, 10, first.positions.length);
  return meshOf([...first.positions, ...second.positions], [...first.faces, ...second.faces]);
}

// Faces: 0 is z=0, 1 is z=1, 2 is y=0, 3 is y=1, 4 is x=0, 5 is x=1. Vertex index is x + 2y + 4z.
const CUBE_FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

function unitCube() {
  const positions = [];
  for (let index = 0; index < 8; index += 1) positions.push([index & 1, (index >> 1) & 1, (index >> 2) & 1]);
  return meshOf(positions, CUBE_FACES);
}

function markEdges(mesh, mark, pairs) {
  return applyMeshEdits(mesh, [{ op: 'mark_edge', edges: { edges: pairs }, ...mark }]).mesh;
}

const indicesOf = mask => [...mask].flatMap((value, index) => (value ? [index] : []));
const vertexRule = (mesh, rule) => indicesOf(selectVertices(mesh, rule));
const edgeRule = (mesh, rule) => indicesOf(selectEdges(mesh, rule, edgeFaces(mesh)));
const faceRule = (mesh, rule) => indicesOf(selectFaces(mesh, rule));

function edgeIndexOf(mesh, first, second) {
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const [a, b] = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]];
    if ((a === first && b === second) || (a === second && b === first)) return edge;
  }
  throw new Error(`no edge between ${first} and ${second}`);
}

const edgesOf = (mesh, pairs) => pairs.map(([first, second]) => edgeIndexOf(mesh, first, second)).sort((a, b) => a - b);
const edgeSeed = (first, second) => ({ edges: [[first, second]] });

// Maps x to 0.5x - 1 and y to 0.5y - 1 on screen, so a 4 by 4 area fills the screen square.
const HALF_MATRIX = [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, -1, -1, 0, 1];
const MIRRORED_X_MATRIX = [-0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, 1, -1, 0, 1];
const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const CORNER_TRIANGLE = [[-1.1, -1.1], [0.2, -1.1], [-1.1, 0.2]];
const WHOLE_SCREEN = [[-0.5, -0.5], [1.5, -0.5], [1.5, 1.5], [-0.5, 1.5]];

// side

test('vertex side picks the vertices past, before or level with the active vertex on an axis', () => {
  const mesh = grid(3, 3);
  const active = { vertices: [5] };
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'x', mode: 'greater' }), [2, 3, 6, 7, 10, 11, 14, 15]);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'x', mode: 'less' }), [0, 4, 8, 12]);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'x', mode: 'aligned' }), [1, 5, 9, 13]);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'y', mode: 'greater' }), [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'x', mode: 'greater', threshold: 1.5 }), [3, 7, 11, 15]);
  assert.deepEqual(vertexRule(mesh, { side: active }), [2, 3, 6, 7, 10, 11, 14, 15]);
});

test('edge side compares edge midpoints with the midpoint of the active edge', () => {
  const mesh = grid(3, 3);
  const active = edgeSeed(5, 6);
  const past = edgesOf(mesh, [[2, 3], [6, 7], [10, 11], [14, 15], [2, 6], [6, 10], [10, 14], [3, 7], [7, 11], [11, 15]]);
  assert.deepEqual(edgeRule(mesh, { side: active, axis: 'x', mode: 'greater' }), past);
  const level = edgesOf(mesh, [[1, 2], [5, 6], [9, 10], [13, 14]]);
  assert.deepEqual(edgeRule(mesh, { side: active, axis: 'x', mode: 'aligned' }), level);
  assert.deepEqual(edgeRule(mesh, { side: active, axis: 'y', mode: 'less' }), edgesOf(mesh, [[0, 1], [1, 2], [2, 3], [0, 4], [1, 5], [2, 6], [3, 7]]));
});

test('side flips with the mode: greater and less never overlap and aligned fills the gap', () => {
  const mesh = unitCube();
  const active = { vertices: [0] };
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'z', mode: 'greater' }), [4, 5, 6, 7]);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'z', mode: 'less' }), []);
  assert.deepEqual(vertexRule(mesh, { side: active, axis: 'z', mode: 'aligned' }), [0, 1, 2, 3]);
  assert.deepEqual(edgeRule(mesh, { side: edgeSeed(0, 1), axis: 'y', mode: 'greater' }), edgesOf(mesh, [[2, 3], [6, 7], [2, 6], [3, 7], [0, 2], [1, 3], [4, 6], [5, 7]]));
});

// linked

test('vertex and edge linked pick the whole connected part', () => {
  const mesh = twoSeparateGrids();
  assert.deepEqual(vertexRule(mesh, { linked: { vertices: [0] } }), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(vertexRule(mesh, { linked: { vertices: [8] } }), [6, 7, 8, 9, 10, 11]);
  assert.deepEqual(vertexRule(mesh, { linked: { vertices: [0, 11] } }), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(vertexRule(mesh, { linked: { vertices: [] } }), []);
  const first = edgesOf(mesh, [[0, 1], [1, 2], [3, 4], [4, 5], [0, 3], [1, 4], [2, 5]]);
  assert.deepEqual(edgeRule(mesh, { linked: edgeSeed(0, 1) }), first);
  assert.equal(edgeRule(mesh, { linked: edgeSeed(6, 7) }).length, 7);
});

test('vertex and edge linked stop at seam borders; a border element belongs to both sides', () => {
  const seamed = markEdges(grid(4, 2), { seam: true }, [[2, 7], [7, 12]]);
  assert.deepEqual(vertexRule(seamed, { linked: { vertices: [0] }, delimit: 'seam' }), [0, 1, 2, 5, 6, 7, 10, 11, 12]);
  assert.deepEqual(vertexRule(seamed, { linked: { vertices: [3] }, delimit: 'seam' }), [2, 3, 4, 7, 8, 9, 12, 13, 14]);
  assert.deepEqual(vertexRule(seamed, { linked: { vertices: [2] }, delimit: 'seam' }), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  const left = edgesOf(seamed, [[0, 1], [1, 2], [5, 6], [6, 7], [10, 11], [11, 12], [0, 5], [1, 6], [2, 7], [5, 10], [6, 11], [7, 12]]);
  assert.deepEqual(edgeRule(seamed, { linked: edgeSeed(0, 1), delimit: 'seam' }), left);
  assert.equal(edgeRule(seamed, { linked: edgeSeed(0, 1) }).length, seamed.edgeCount);
});

test('vertex and edge linked stop at sharp marks and at an angle', () => {
  const sharpened = markEdges(grid(4, 2), { sharp: true }, [[2, 7], [7, 12]]);
  assert.deepEqual(vertexRule(sharpened, { linked: { vertices: [4] }, delimit: ['sharp'] }), [2, 3, 4, 7, 8, 9, 12, 13, 14]);
  const cube = unitCube();
  assert.deepEqual(vertexRule(cube, { linked: { vertices: [0] }, delimit: 'angle' }), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(vertexRule(cube, { linked: { vertices: [0] }, delimit: 'angle', angle: 100 }), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(edgeRule(cube, { linked: edgeSeed(0, 1), delimit: 'angle' }), edgesOf(cube, [[0, 2], [2, 3], [1, 3], [0, 1], [1, 5], [4, 5], [0, 4]]));
  assert.equal(edgeRule(cube, { linked: edgeSeed(0, 1), delimit: 'angle', angle: 100 }).length, 12);
});

// grow and shrink

test('vertex grow adds the vertices one edge away, once per step', () => {
  const mesh = grid(3, 3);
  assert.deepEqual(vertexRule(mesh, { grow: { vertices: [5] } }), [1, 4, 5, 6, 9]);
  assert.deepEqual(vertexRule(mesh, { grow: { vertices: [5] }, steps: 2 }), [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 13]);
  assert.deepEqual(vertexRule(mesh, { grow: { vertices: [] } }), []);
});

test('vertex shrink keeps a vertex only when every neighbour is selected, and undoes grow', () => {
  const mesh = grid(3, 3);
  assert.deepEqual(vertexRule(mesh, { shrink: { vertices: [1, 4, 5, 6, 9] } }), [5]);
  assert.deepEqual(vertexRule(mesh, { shrink: { vertices: [0, 1, 4, 5] } }), [0]);
  assert.deepEqual(vertexRule(mesh, { shrink: { grow: { vertices: [5] } } }), [5]);
  assert.deepEqual(vertexRule(mesh, { shrink: { grow: { vertices: [5] }, steps: 2 } }), [0, 1, 4, 5, 6, 9]);
  assert.deepEqual(vertexRule(mesh, { shrink: { vertices: [0, 1, 4, 5] }, steps: 2 }), []);
});

test('edge grow adds the edges that share a vertex and edge shrink drops edges next to an unselected one', () => {
  const mesh = grid(3, 3);
  const grown = edgesOf(mesh, [[5, 6], [1, 5], [4, 5], [5, 9], [2, 6], [6, 7], [6, 10]]);
  assert.deepEqual(edgeRule(mesh, { grow: edgeSeed(5, 6) }), grown);
  assert.deepEqual(edgeRule(mesh, { shrink: { grow: edgeSeed(5, 6) } }), edgesOf(mesh, [[5, 6]]));
  assert.deepEqual(edgeRule(mesh, { shrink: edgeSeed(5, 6) }), []);
  const untouched = edgesOf(mesh, [[12, 13], [13, 14], [14, 15], [8, 12], [11, 15]]);
  const everyEdge = Array.from({ length: mesh.edgeCount }, (_, edge) => edge);
  assert.deepEqual(edgeRule(mesh, { grow: edgeSeed(5, 6), steps: 2 }), everyEdge.filter(edge => !untouched.includes(edge)));
  assert.deepEqual(edgeRule(mesh, { shrink: { all: true } }), edgesOf(mesh, [[5, 6], [5, 9], [6, 10], [9, 10]]));
  assert.deepEqual(edgeRule(mesh, { shrink: { all: true }, steps: 2 }), []);
  assert.equal(edgeRule(mesh, { shrink: { all: true }, steps: 3 }).length, 0);
});

// mirror

test('vertex and edge mirror pick the element across the plane and skip those with no partner', () => {
  const mesh = grid(3, 3);
  assert.deepEqual(vertexRule(mesh, { mirror: { vertices: [0, 4] }, axis: 'x', at: 1.5 }), [3, 7]);
  assert.deepEqual(vertexRule(mesh, { mirror: { vertices: [5] }, axis: 'x', at: 1.5 }), [6]);
  assert.deepEqual(vertexRule(mesh, { mirror: { vertices: [1] }, axis: 'y', at: 1.5 }), [13]);
  assert.deepEqual(vertexRule(mesh, { mirror: { vertices: [5] }, axis: 'x', at: 0 }), []);
  assert.deepEqual(vertexRule(mesh, { mirror: { vertices: [5, 6] }, axis: 'x', at: 1.5 }), [5, 6]);
  assert.deepEqual(edgeRule(mesh, { mirror: edgeSeed(0, 1), axis: 'x', at: 1.5 }), edgesOf(mesh, [[2, 3]]));
  assert.deepEqual(edgeRule(mesh, { mirror: edgeSeed(0, 4), axis: 'x', at: 1.5 }), edgesOf(mesh, [[3, 7]]));
  assert.deepEqual(edgeRule(mesh, { mirror: edgeSeed(0, 1), axis: 'x', at: 0 }), []);
});

// checker and random for vertices

test('vertex checker takes every nth selected vertex in index order from the offset', () => {
  const mesh = grid(3, 3);
  assert.deepEqual(vertexRule(mesh, { checker: { all: true } }), [0, 2, 4, 6, 8, 10, 12, 14]);
  assert.deepEqual(vertexRule(mesh, { checker: { all: true }, every: 4, offset: 1 }), [1, 5, 9, 13]);
  assert.deepEqual(vertexRule(mesh, { checker: { vertices: [9, 2, 5, 7, 12] }, every: 2, offset: 1 }), [5, 9]);
  assert.deepEqual(vertexRule(mesh, { checker: { side: { vertices: [5] }, axis: 'x', mode: 'greater' }, every: 3 }), [2, 7, 14]);
});

test('vertex random keeps a seeded fraction of the selection and never adds a vertex', () => {
  const mesh = grid(3, 3);
  const rule = (ratio, seed) => ({ random: { all: true }, ratio, seed });
  assert.deepEqual(vertexRule(mesh, rule(0, 1)), []);
  assert.deepEqual(vertexRule(mesh, rule(1, 1)), Array.from({ length: 16 }, (_, index) => index));
  const first = vertexRule(mesh, rule(0.5, 7));
  assert.deepEqual(vertexRule(mesh, rule(0.5, 7)), first);
  assert.notDeepEqual(vertexRule(mesh, rule(0.5, 8)), first);
  assert.ok(first.length > 0 && first.length < 16);
  const inner = [0, 1, 2, 3];
  assert.ok(vertexRule(mesh, { random: { vertices: inner }, ratio: 0.5, seed: 7 }).every(vertex => inner.includes(vertex)));
});

test('edge random with the same seed is the same set and a different seed is not', () => {
  const mesh = grid(3, 3);
  const rule = seed => ({ random: { all: true }, ratio: 0.5, seed });
  const first = edgeRule(mesh, rule(3));
  assert.deepEqual(edgeRule(mesh, rule(3)), first);
  assert.notDeepEqual(edgeRule(mesh, rule(4)), first);
  assert.ok(first.length > 0 && first.length < mesh.edgeCount);
});

// lasso

test('lasso on vertices keeps the vertices whose projection is inside the polygon', () => {
  const mesh = grid(3, 3);
  assert.deepEqual(vertexRule(mesh, { lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX }), [0, 1, 2, 4, 5, 8]);
  assert.deepEqual(vertexRule(mesh, { lasso: CORNER_TRIANGLE, matrix: MIRRORED_X_MATRIX }), [2, 3, 7]);
  assert.deepEqual(vertexRule(mesh, { lasso: [[-1.1, -1.1], [0.1, -1.1], [0.1, 0.1], [-1.1, 0.1]], matrix: HALF_MATRIX }), [0, 1, 2, 4, 5, 6, 8, 9, 10]);
});

test('lasso on edges tests the edge midpoint and on faces the face centre', () => {
  const mesh = grid(3, 3);
  const edges = edgesOf(mesh, [[0, 1], [1, 2], [4, 5], [0, 4], [1, 5], [4, 8]]);
  assert.deepEqual(edgeRule(mesh, { lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX }), edges);
  assert.deepEqual(faceRule(mesh, { lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX }), [0, 1, 3]);
  assert.deepEqual(faceRule(mesh, { lasso: CORNER_TRIANGLE, matrix: MIRRORED_X_MATRIX }), [2]);
  assert.deepEqual(faceRule(mesh, { and: [{ lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX }, { not: { faces: [1] } }] }), [0, 3]);
});

test('lasso frontFacing keeps only elements of faces that wind counter-clockwise on screen', () => {
  const cube = unitCube();
  const all = { lasso: WHOLE_SCREEN, matrix: IDENTITY_MATRIX };
  assert.deepEqual(vertexRule(cube, all), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(vertexRule(cube, { ...all, frontFacing: true }), [4, 5, 6, 7]);
  assert.deepEqual(vertexRule(cube, { ...all, frontFacing: false }), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(vertexRule(cube, { lasso: WHOLE_SCREEN, matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], frontFacing: true }), [0, 1, 2, 3]);
  assert.deepEqual(faceRule(cube, all), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(faceRule(cube, { ...all, frontFacing: true }), [1]);
  assert.deepEqual(edgeRule(cube, { ...all, frontFacing: true }), edgesOf(cube, [[4, 5], [5, 7], [6, 7], [4, 6]]));
});

test('lasso skips elements behind the camera', () => {
  const cube = unitCube();
  const behind = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, -0.5];
  assert.deepEqual(vertexRule(cube, { lasso: [[-0.5, -0.5], [2.5, -0.5], [2.5, 2.5], [-0.5, 2.5]], matrix: behind }), [4, 5, 6, 7]);
  assert.deepEqual(vertexRule(cube, { lasso: WHOLE_SCREEN, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1] }), []);
});

// consumers, input safety and errors

test('the new rules reach an edit through translate on verts and edges and delete on faces', () => {
  const mesh = grid(3, 3);
  const lasso = { lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX };
  const moved = applyMeshEdits(mesh, [{ op: 'translate', verts: lasso, offset: [0, 0, 1] }]).mesh;
  assert.deepEqual(vertexRule(moved, { inside: { min: [-1, -1, 0.5], max: [5, 5, 1.5] } }), [0, 1, 2, 4, 5, 8]);
  const edgeMoved = applyMeshEdits(mesh, [{ op: 'translate', edges: { shrink: { grow: edgeSeed(5, 6) } }, offset: [0, 0, 1] }]).mesh;
  assert.deepEqual(vertexRule(edgeMoved, { inside: { min: [-1, -1, 0.5], max: [5, 5, 1.5] } }), [5, 6]);
  const trimmed = applyMeshEdits(mesh, [{ op: 'delete', select: lasso }]).mesh;
  assert.equal(trimmed.faceCount, 6);
});

test('rules do not change the mesh or the rule and give the same answer twice', () => {
  const mesh = markEdges(grid(4, 2), { seam: true }, [[2, 7], [7, 12]]);
  const rules = [
    { side: { vertices: [5] }, axis: 'x' },
    { linked: { vertices: [0] }, delimit: 'seam' },
    { grow: { vertices: [5] }, steps: 2 },
    { shrink: { all: true } },
    { mirror: { vertices: [0] }, axis: 'x', at: 2 },
    { checker: { all: true }, every: 3 },
    { random: { all: true }, ratio: 0.4, seed: 5 },
    { lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX, frontFacing: true },
  ];
  const snapshot = () => JSON.stringify([Array.from(mesh.positions), Array.from(mesh.edgeVertices), Array.from(mesh.cornerVertices)]);
  const before = snapshot();
  for (const rule of rules) {
    const frozen = structuredClone(rule);
    assert.deepEqual(vertexRule(mesh, rule), vertexRule(mesh, rule));
    assert.deepEqual(rule, frozen);
  }
  assert.equal(snapshot(), before);
});

test('bad vertex and edge rules say the value and what to pass', () => {
  const mesh = grid(3, 3);
  const badVertex = (rule, pattern) => assert.throws(() => selectVertices(mesh, rule), pattern);
  const badEdge = (rule, pattern) => assert.throws(() => selectEdges(mesh, rule, edgeFaces(mesh)), pattern);
  badVertex({ side: { vertices: [1, 2] } }, /side: the active vertex is the one vertex the inner rule selects, but it selects 2; name one, for example \{"vertices":\[3\]\}/);
  badEdge({ side: { all: true } }, /side: the active edge is the one edge the inner rule selects, but it selects 12; name one, for example \{"edges":\[\[0,1\]\]\}/);
  badVertex({ side: { vertices: [1] }, axis: 'w' }, /side: axis must be one of x, y, z; got "w"/);
  badVertex({ side: { vertices: [1] }, mode: 'beside' }, /side: mode must be one of greater, less, aligned; got "beside"/);
  badVertex({ side: { vertices: [1] }, threshold: -1 }, /side: threshold must be a number from 0 to 1000000; got -1/);
  badVertex({ grow: { all: true }, steps: 0 }, /grow: steps must be a whole number from 1 to 64; got 0/);
  badEdge({ shrink: { all: true }, steps: 65 }, /shrink: steps must be a whole number from 1 to 64; got 65/);
  badVertex({ grow: { all: true }, ratio: 1 }, /grow: unknown fields ratio; this rule takes grow, steps/);
  badVertex({ mirror: { vertices: [1] }, axis: 'q' }, /mirror: axis must be one of x, y, z; got "q"/);
  badEdge({ mirror: edgeSeed(0, 1), tolerance: 5 }, /mirror: tolerance must be a number from 0.000001 to 1; got 5/);
  badVertex({ linked: { all: true }, delimit: 'crease' }, /linked: delimit must be one of seam, sharp, material, uv, angle; got "crease"/);
  badVertex({ linked: { all: true }, delimit: 'seam' }, /linked: delimit "seam" needs seam marks on the mesh edges and this mesh has none/);
  badEdge({ linked: { all: true }, extra: 1 }, /linked: unknown fields extra; this rule takes linked/);
  badVertex({ checker: { all: true }, every: 0 }, /checker: every must be a whole number from 1 to 1000000; got 0/);
  badVertex({ checker: { all: true }, every: 2, offset: 2 }, /checker: offset must be a whole number from 0 to 1; got 2/);
  badVertex({ random: { all: true }, ratio: 2 }, /random: ratio must be a number from 0 to 1.*got 2/);
  badVertex({ random: { all: true }, ratio: 0.5, speed: 1 }, /random: unknown fields speed; this rule takes random, ratio, seed/);
});

test('bad lasso rules say what to pass', () => {
  const mesh = grid(3, 3);
  const bad = (rule, pattern) => {
    assert.throws(() => selectVertices(mesh, rule), pattern);
    assert.throws(() => selectEdges(mesh, rule, edgeFaces(mesh)), pattern);
    assert.throws(() => selectFaces(mesh, rule), pattern);
  };
  bad({ lasso: [[0, 0], [1, 1]], matrix: HALF_MATRIX }, /lasso: the polygon is 3 to 256 points of \[x, y\] finite numbers in screen space \(-1 to 1, y up\); got \[\[0,0\],\[1,1\]\]/);
  bad({ lasso: [[0, 0], [1, 1], [1, 'a']], matrix: HALF_MATRIX }, /lasso: the polygon is 3 to 256 points/);
  bad({ lasso: Array.from({ length: 257 }, () => [0, 0]), matrix: HALF_MATRIX }, /lasso: the polygon is 3 to 256 points/);
  bad({ lasso: CORNER_TRIANGLE }, /lasso: matrix must be the 16 finite numbers of the view-projection matrix, column by column; got undefined/);
  bad({ lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX.slice(0, 15) }, /lasso: matrix must be the 16 finite numbers/);
  bad({ lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX, frontFacing: 'yes' }, /lasso: frontFacing is true or false; got "yes"/);
  bad({ lasso: CORNER_TRIANGLE, matrix: HALF_MATRIX, inside: 1 }, /lasso: unknown fields inside; this rule takes lasso, matrix, frontFacing/);
});

test('vertex rules nest at most 16 deep', () => {
  const mesh = grid(3, 3);
  let rule = { all: true };
  for (let depth = 0; depth < 20; depth += 1) rule = { grow: rule };
  assert.throws(() => selectVertices(mesh, rule), /Vertex rule nesting deeper than 16/);
});
