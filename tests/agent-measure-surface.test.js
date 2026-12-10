import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';

const TILT = [0.2, 0.3, 0.1, 0.927];

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} is not ${expected}`);
}

function sceneWithSlab() {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }, { id: 'sheet', type: 'plane' }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [
      { id: 'rig', rotation: TILT, scale: [1, 1, 1] },
      { id: 'slab', parent: 'rig', geometry: 'box', material: 'plain', scale: [2, 1, 3], rotation: TILT },
      { id: 'sheet', geometry: 'sheet', material: 'plain' },
    ],
  });
}

// The vertex that differs from vertex 0 along one local axis only: the far end of one edge of the unit cube.
function edgeAlong(scene, axis) {
  const { positions } = scene.parts[0].geometry;
  const other = Array.from({ length: positions.length / 3 }, (_, vertex) => vertex).find(vertex => [0, 1, 2].every(coordinate => (coordinate === axis) === (Math.abs(positions[vertex * 3 + coordinate] - positions[coordinate]) > 0.5)));
  return [0, other];
}

function measure(scene, query) {
  return scene.inspect({ measure: query }).measure;
}

test('edge lengths of a scaled and rotated cube are 2, 1 and 3 and a list adds up', () => {
  const scene = sceneWithSlab();
  const [x, y, z] = [0, 1, 2].map(axis => edgeAlong(scene, axis));
  assertClose(measure(scene, { kind: 'edge', node: 'slab', edge: x }).length, 2);
  assertClose(measure(scene, { kind: 'edge', node: 'slab', edge: y }).length, 1);
  assertClose(measure(scene, { kind: 'edge', node: 'slab', edge: z }).length, 3);
  const listed = measure(scene, { kind: 'edge', node: 'slab', edges: [x, y, z], unit: 'cm' });
  assertClose(listed.length, 6);
  assert.deepEqual(listed.lengths.map(length => Math.round(length * 1e6) / 1e6), [2, 1, 3]);
  assertClose(listed.converted.length, 600, 1e-3);
  assert.equal(listed.converted.unit, 'cm');
});

test('area of the rotated scaled cube is 22, a face list is part of it, and a unit squares the factor', () => {
  const scene = sceneWithSlab();
  const whole = measure(scene, { kind: 'area', node: 'slab' });
  assertClose(whole.area, 22);
  assert.equal(whole.unit, 'm2');
  assert.equal(whole.faces, 12);
  assertClose(measure(scene, { kind: 'area', node: 'slab', faces: Array.from({ length: 12 }, (_, index) => index) }).area, 22);
  const listed = measure(scene, { kind: 'area', node: 'slab', faces: [0, 1] });
  assert.equal(listed.faces, 2);
  assert.ok([2, 3, 6].some(face => Math.abs(listed.area - face) < 1e-6), `${listed.area} is not one face of the slab`);
  const converted = measure(scene, { kind: 'area', node: 'slab', unit: 'cm' });
  assertClose(converted.converted.area, 220000, 0.1);
  assert.equal(converted.converted.unit, 'cm2');
});

test('volume of the scaled cube is 6 and an open sheet has none', () => {
  const scene = sceneWithSlab();
  const volume = measure(scene, { kind: 'volume', node: 'slab', unit: 'mm' });
  assertClose(volume.volume, 6);
  assertClose(volume.converted.volume, 6e9, 1e4);
  assert.equal(volume.converted.unit, 'mm3');
  assert.throws(() => measure(scene, { kind: 'volume', node: 'sheet' }), /measure\.node: got "sheet"; expected a closed mesh; this node has \d+ edges that join only one face/);
});

function sceneWithLShapedRoom(scale) {
  const corners = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'plan', type: 'floorPlan', thickness: 0.2, walls: corners.map((from, index) => ({ from, to: corners[(index + 1) % corners.length] })) }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'house', geometry: 'plan', material: 'plain', scale }],
  });
}

test('an L-shaped room reports its inside floor area, in the node scale and a unit', () => {
  const answer = measure(sceneWithLShapedRoom([1, 1, 1]), { kind: 'area', node: 'house', unit: 'cm' });
  assert.equal(answer.rooms.length, 1);
  assertClose(answer.rooms[0].area, 10.44);
  assertClose(answer.rooms[0].converted.area, 104400, 1e-2);
  const stretched = measure(sceneWithLShapedRoom([2, 1, 1]), { kind: 'area', node: 'house' });
  assertClose(stretched.rooms[0].area, 20.88);
  assert.equal(measure(sceneWithLShapedRoom([1, 1, 1]), { kind: 'area', node: 'house', faces: [0] }).rooms, undefined);
});

test('a bad edge, face or node says what failed and what to pass', () => {
  const scene = sceneWithSlab();
  const fails = (query, pattern) => assert.throws(() => measure(scene, query), pattern);
  fails({ kind: 'edge', node: 'slab', edge: [0, 24] }, /measure\.edge\[1\]: got 24; expected a vertex index, a whole number from 0 to 23 \(this node has 24 vertices\)/);
  fails({ kind: 'edge', node: 'slab', edges: [[0, 1], [-1, 2]] }, /measure\.edges\[1\]\[0\]: got -1; expected a vertex index, a whole number from 0 to 23/);
  fails({ kind: 'edge', node: 'slab', edge: [0] }, /measure\.edge: got \[0\]; expected two vertex indices \[a, b\]/);
  fails({ kind: 'edge', node: 'slab' }, /measure\.edge: got undefined; expected two vertex indices, such as/);
  fails({ kind: 'edge', node: 'slab', edge: [0, 1], edges: [[0, 1]] }, /measure\.edges: .*either edge: \[a, b\] or edges/);
  fails({ kind: 'edge', node: 'slab', edges: Array.from({ length: 1001 }, () => [0, 1]) }, /measure\.edges: got "1001 edges"; expected a list of 1 to 1000 edges/);
  fails({ kind: 'area', node: 'slab', faces: [12] }, /measure\.faces\[0\]: got 12; expected a triangle number, a whole number from 0 to 11 \(this node has 12 triangles\)/);
  fails({ kind: 'area', node: 'slab', faces: [] }, /measure\.faces: got "0 faces"; expected a list of 1 to 100000 triangle numbers/);
  fails({ kind: 'area', node: 'rig' }, /measure\.node: got "rig"; expected the ID of a node with a drawn geometry/);
  fails({ kind: 'volume', node: 'slab', faces: [0] }, /measure\.faces: .*one of kind, unit, node/);
  fails({ kind: 'area', node: 'slab', unit: 'yard' }, /measure\.unit: got "yard"; expected one of m, cm, mm, in, ft/);
});
