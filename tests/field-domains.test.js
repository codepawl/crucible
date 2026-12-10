import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { applyMeshEdits } from '../src/mesh.js';
import { NAMED_ATTRIBUTE_PREFIX } from '../src/mesh-named-attributes.js';
import { compileField, evaluateField, meshFieldContext, validateField } from '../src/mesh-fields.js';

const QUARTER_TURN = Math.PI / 2;

function polygonMesh(positions, faces) {
  const faceOffsets = [0];
  for (const face of faces) faceOffsets.push(faceOffsets.at(-1) + face.length);
  return createMeshData({ positions: new Float32Array(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(faces.flat()) });
}

// Vertex index = x + 2y + 4z; every face winds outward.
const CUBE_FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

function box(width = 1) {
  const positions = [];
  for (let vertex = 0; vertex < 8; vertex++) positions.push((vertex & 1) * width, (vertex >> 1) & 1, vertex >> 2);
  return polygonMesh(positions, CUBE_FACES);
}

// Two quads side by side, the second twice as wide: points 0 to 2 along the bottom, 3 to 5 along the top.
// Edges in first-seen order: 0 to 1, 1 to 4, 4 to 3, 3 to 0, 1 to 2, 2 to 5, 5 to 4.
function strip() {
  return polygonMesh([0, 0, 0, 1, 0, 0, 3, 0, 0, 0, 1, 0, 1, 1, 0, 3, 1, 0], [[0, 1, 4, 3], [1, 2, 5, 4]]);
}

// Two by two quads: nine points, twelve edges, eight of them on the border.
function grid() {
  const positions = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) positions.push(column, 0, row);
  const faces = [];
  for (let row = 0; row < 2; row++) for (let column = 0; column < 2; column++) faces.push([row * 3 + column, (row + 1) * 3 + column, (row + 1) * 3 + column + 1, row * 3 + column + 1]);
  return polygonMesh(positions, faces);
}

function on(mesh, domain, expression, kind = 'scalar') {
  return Array.from(evaluateField(expression, meshFieldContext(mesh, domain), { kind }).values);
}

function assertClose(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label} length`);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-12, `${label}[${index}] ${value} vs ${expected[index]}`));
}

const filled = (count, value) => new Array(count).fill(value);

test('a unit cube reads edge length, face count, angle and border on its twelve edges', () => {
  const cube = box();
  assertClose(on(cube, 'edge', { edgeLength: {} }), filled(12, 1), 'length');
  assertClose(on(cube, 'edge', { neighbors: { read: 'faces' } }), filled(12, 2), 'faceCount');
  assertClose(on(cube, 'edge', { edgeAngle: {} }), filled(12, QUARTER_TURN), 'angle');
  assertClose(on(cube, 'edge', { isBoundary: {} }), filled(12, 0), 'isBoundary');
  assertClose(on(cube, 'edge', { neighbors: { read: 'edges' } }), filled(12, 4), 'edges that share an end');
});

test('a unit cube reads valence on points, side and neighbour counts on faces and angle on corners', () => {
  const cube = box();
  assertClose(on(cube, 'point', { neighbors: { read: 'edges' } }), filled(8, 3), 'valence');
  assertClose(on(cube, 'point', { neighbors: { read: 'faces' } }), filled(8, 3), 'point faceCount');
  assertClose(on(cube, 'face', { neighbors: { read: 'edges' } }), filled(6, 4), 'sideCount');
  assertClose(on(cube, 'face', { neighbors: { read: 'faces' } }), filled(6, 4), 'neighborCount');
  assertClose(on(cube, 'corner', { cornerAngle: {} }), filled(24, QUARTER_TURN), 'corner angle');
  assertClose(on(cube, 'corner', { cornerIndex: {} }), Array.from({ length: 24 }, (_, corner) => corner % 4), 'index in face');
  assertClose(on(cube, 'corner', { neighbors: { read: 'edges' } }), filled(24, 4), 'a corner reads the face it belongs to');
  assertClose(on(cube, 'point', { cornerAngle: {} }), filled(8, QUARTER_TURN), 'point mean of corner angles');
});

test('interior corner angles sum to pi in a triangle and read above pi where a face bends inward', () => {
  const triangle = polygonMesh([0, 0, 0, 3, 0, 0, 0, 4, 0], [[0, 1, 2]]);
  const angles = on(triangle, 'corner', { cornerAngle: {} });
  assertClose(angles, [Math.PI / 2, Math.atan2(4, 3), Math.PI / 2 - Math.atan2(4, 3)], 'right triangle');
  const arrow = polygonMesh([0, 0, 0, 2, 0, 0, 2, 2, 0, 1, 1, 0, 0, 2, 0], [[0, 1, 2, 3, 4]]);
  const arrowAngles = on(arrow, 'corner', { cornerAngle: {} });
  assert.ok(arrowAngles[3] > Math.PI, `reflex corner ${arrowAngles[3]}`);
  assert.ok(Math.abs(arrowAngles.reduce((sum, angle) => sum + angle, 0) - 3 * Math.PI) < 1e-12, 'a pentagon sums to three pi');
});

test('an open grid flags its border edges and counts faces exactly', () => {
  const open = grid();
  const border = on(open, 'edge', { isBoundary: {} });
  const faceCounts = on(open, 'edge', { neighbors: { read: 'faces' } });
  assert.equal(border.length, 12);
  assert.equal(border.filter(flag => flag === 1).length, 8);
  assert.equal(faceCounts.filter(count => count === 1).length, 8);
  assert.equal(faceCounts.filter(count => count === 2).length, 4);
  border.forEach((flag, edge) => assert.equal(flag, faceCounts[edge] === 1 ? 1 : 0, `edge ${edge}`));
  assertClose(on(open, 'edge', { edgeAngle: {} }), filled(12, 0), 'a flat grid and its border read 0');
  assertClose(on(open, 'point', { neighbors: { read: 'edges' } }), [2, 3, 2, 3, 4, 3, 2, 3, 2], 'valence');
  assertClose(on(open, 'point', { isBoundary: {} }), [1, 1, 1, 1, 0, 1, 1, 1, 1], 'border points');
  assertClose(on(open, 'face', { isBoundary: {} }), filled(4, 1), 'every face touches the border');
});

test('values move between domains by the stated means', () => {
  const mesh = strip();
  assertClose(on(mesh, 'edge', { attr: 'position', component: 'x' }), [0.5, 1, 0.5, 0, 2, 3, 2], 'point to edge');
  assertClose(on(mesh, 'point', { edgeLength: {} }), [1, 4 / 3, 1.5, 1, 4 / 3, 1.5], 'edge to point');
  assertClose(on(mesh, 'face', { edgeLength: {} }), [1, 1.5], 'edge to face');
  assertClose(on(mesh, 'corner', { edgeLength: {} }), [1, 1, 1, 1, 2, 1, 2, 1], 'edge to corner copy');
  assertClose(on(mesh, 'edge', { faceArea: {} }), [1, 1.5, 1, 1, 2, 2, 2], 'face to edge');
  assertClose(on(mesh, 'corner', { faceArea: {} }), [1, 1, 1, 1, 2, 2, 2, 2], 'face to corner copy');
  assertClose(on(mesh, 'point', { onDomain: { domain: 'corner', value: { cornerIndex: {} } } }), [0, 0.5, 1, 3, 2.5, 2], 'corner to point');
  assertClose(on(mesh, 'face', { onDomain: { domain: 'corner', value: { cornerIndex: {} } } }), [1.5, 1.5], 'corner to face');
  assertClose(on(mesh, 'edge', { onDomain: { domain: 'corner', value: { cornerIndex: {} } } }), [0, 2, 2, 3, 0, 1, 2], 'corner to edge');
  assertClose(on(mesh, 'point', { onDomain: { domain: 'edge', value: { attr: 'position', component: 'x' } } }), [0.25, 3.5 / 3, 2.5, 0.25, 3.5 / 3, 2.5], 'point to edge to point');
  assertClose(on(mesh, 'corner', { attr: 'position', component: 'x' }), [0, 1, 1, 0, 1, 3, 3, 1], 'point to corner copy');
});

test('attr inputs follow the domain: edge midpoints, corner points, unit edge normals and indices', () => {
  const cube = box();
  const midpoints = on(cube, 'edge', { attr: 'position' }, 'vector');
  assert.equal(midpoints.length, 36);
  for (let edge = 0; edge < 12; edge++) {
    const halves = midpoints.slice(edge * 3, edge * 3 + 3).filter(value => value === 0.5).length;
    assert.equal(halves, 1, `edge ${edge} has one centred axis`);
  }
  const normals = on(cube, 'edge', { attr: 'normal' }, 'vector');
  for (let edge = 0; edge < 12; edge++) assert.ok(Math.abs(Math.hypot(normals[edge * 3], normals[edge * 3 + 1], normals[edge * 3 + 2]) - 1) < 1e-12, `edge ${edge} normal`);
  assertClose(on(cube, 'corner', { attr: 'index' }), Array.from({ length: 24 }, (_, corner) => corner), 'corner index');
  assertClose(on(cube, 'edge', { attr: 'index' }), Array.from({ length: 12 }, (_, edge) => edge), 'edge index');
});

test('statistic works on the edge and corner domains', () => {
  const wide = box(2);
  assertClose(on(wide, 'edge', { statistic: { value: { edgeLength: {} }, mode: 'max' } }), filled(12, 2), 'max edge length of a 2 by 1 by 1 box');
  assertClose(on(wide, 'edge', { statistic: { value: { edgeLength: {} }, mode: 'sum' } }), filled(12, 16), 'sum');
  assertClose(on(wide, 'point', { onDomain: { domain: 'edge', value: { statistic: { value: { edgeLength: {} }, mode: 'max' } } } }), filled(8, 2), 'from points');
  const grouped = on(wide, 'edge', { statistic: { value: { attr: 'index' }, mode: 'sum', group: { eq: [{ edgeLength: {} }, 2] } } });
  const longEdges = on(wide, 'edge', { eq: [{ edgeLength: {} }, 2] });
  const indexSum = group => longEdges.reduce((sum, flag, edge) => sum + (flag === group ? edge : 0), 0);
  assertClose(grouped, longEdges.map(flag => indexSum(flag)), 'sum of edge indices per group');
  assertClose(on(wide, 'corner', { statistic: { value: { cornerAngle: {} }, mode: 'range' } }), filled(24, 0), 'corner range');
});

test('a mesh edit sets a point attribute from an edge expression', () => {
  const result = applyMeshEdits(strip(), [
    { op: 'store_attribute', name: 'reach', type: 'number', value: { onDomain: { domain: 'edge', value: { edgeLength: {} } } } },
    { op: 'store_attribute', name: 'sharp', type: 'number', value: { onDomain: { domain: 'edge', value: { isBoundary: {} } } } },
  ]).mesh;
  const reach = result.attributes.point[`${NAMED_ATTRIBUTE_PREFIX}reach`].data;
  assertClose(Array.from(reach), [1, 4 / 3, 1.5, 1, 4 / 3, 1.5].map(Math.fround), 'mean of the edges at each point');
  const sharp = result.attributes.point[`${NAMED_ATTRIBUTE_PREFIX}sharp`].data;
  assertClose(Array.from(sharp, value => (value > 0 ? 1 : 0)), filled(6, 1), 'every point of a single strip touches the border');
});

test('an expression with onDomain validates without a mesh and is the same twice over', () => {
  assert.equal(validateField({ onDomain: { domain: 'edge', value: { edgeLength: {} } } }, { kind: 'scalar' }), 'scalar');
  assert.equal(validateField({ onDomain: { domain: 'corner', value: { attr: 'position' } } }, { kind: 'vector' }), 'vector');
  const mesh = box(2);
  const expression = { onDomain: { domain: 'edge', value: { mul: [{ edgeLength: {} }, { attr: 'index' }] } } };
  assert.deepEqual(on(mesh, 'point', expression), on(mesh, 'point', expression));
  assert.equal(compileField(expression, meshFieldContext(mesh, 'point')).kind, 'scalar');
});

test('bad domains and inputs are refused with the valid ones', () => {
  const cube = box();
  assert.throws(() => meshFieldContext(cube, 'vertex'), /domain must be one of point, face, edge, corner/);
  assert.throws(() => on(cube, 'point', { onDomain: { domain: 'solid', value: 1 } }), /onDomain domain must be one of point, edge, face, corner/);
  assert.throws(() => on(cube, 'point', { onDomain: { domain: 'edge' } }), /onDomain needs "value"/);
  assert.throws(() => on(cube, 'edge', { cornerIndex: {} }), /cornerIndex is not defined on the edge domain\. Mesh inputs on the edge domain: .*edgeLength.*isBoundary/);
  assert.throws(() => on(cube, 'edge', { cornerAngle: {} }), /cornerAngle is not defined on the edge domain/);
  assert.throws(() => on(cube, 'point', { cornerIndex: {} }), /cornerIndex is not defined on the point domain/);
  assert.throws(() => on(cube, 'corner', { blur: { value: 1 } }), /blur is not defined on the corner domain\. Mesh inputs on the corner domain: .*cornerIndex/);
  assert.throws(() => on(cube, 'edge', { attr: 'group', name: 'missing' }), /Unknown vertex group/);
  assert.throws(() => on(cube, 'edge', { attr: 'tag', name: 'missing' }), /Unknown tag missing/);
});
