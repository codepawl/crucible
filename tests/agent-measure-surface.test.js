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

test('an edge by two world points snaps to vertices, reports them, and the reported numbers measure the same', () => {
  const scene = sceneWithSlab();
  const known = measure(scene, { kind: 'edge', node: 'slab', edge: edgeAlong(scene, 0) });
  assert.equal(known.snapDistances, undefined);
  const [start, end] = known.positions;
  const nudged = point => point.map(value => value + 0.01);
  const byPoints = measure(scene, { kind: 'edge', node: 'slab', edge: [nudged(start), nudged(end)] });
  assertClose(byPoints.length, 2);
  assert.deepEqual(byPoints.positions, known.positions);
  assert.equal(byPoints.vertices.length, 2);
  assert.ok(byPoints.snapDistances.every(distance => distance > 0 && distance < 0.02), `${byPoints.snapDistances}`);
  assertClose(measure(scene, { kind: 'edge', node: 'slab', edge: byPoints.vertices }).length, 2);
  const far = measure(scene, { kind: 'edge', node: 'slab', edges: [[start, [100, 100, 100]], [0, 1]] });
  assert.ok(far.edges[0].snapDistances[1] > 100);
  assert.deepEqual(far.edges[1].snapDistances, undefined);
  assert.equal(far.edges.length, 2);
});

function triangleNormalsOf(geometry) {
  return Array.from({ length: geometry.indices.length / 3 }, (_, triangle) => {
    const [first, second, third] = [0, 1, 2].map(corner => [0, 1, 2].map(axis => geometry.positions[geometry.indices[triangle * 3 + corner] * 3 + axis]));
    const left = second.map((value, axis) => value - first[axis]);
    const right = third.map((value, axis) => value - first[axis]);
    const normal = [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
    const length = Math.hypot(...normal);
    return { area: length / 2, up: normal[1] / length };
  });
}

test('side +y of a box turned about y and scaled [2, 1, 3] is its 6 m2 top, with its two triangles listed', () => {
  const turn = Math.PI / 6;
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'block', geometry: 'box', material: 'plain', scale: [2, 1, 3], rotation: [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)] }],
  });
  const top = measure(scene, { kind: 'area', node: 'block', side: '+y' });
  assertClose(top.area, 6);
  assert.equal(top.faces, 2);
  assert.equal(top.triangles.length, 2);
  assert.equal(top.side, '+y');
  assertClose(measure(scene, { kind: 'area', node: 'block', faces: top.triangles }).area, 6);
  assertClose(measure(scene, { kind: 'area', node: 'block', side: '-y' }).area, 6);
});

test('side on a sphere counts the cap within 45 degrees of the axis, and a long list gives only the count', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'sphere' }],
    materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'ball', geometry: 'ball', material: 'plain' }],
  });
  const normals = triangleNormalsOf(scene.parts[0].geometry);
  const total = normals.reduce((sum, { area }) => sum + area, 0);
  const expected = normals.filter(({ up }) => up >= Math.SQRT1_2 - 1e-9).reduce((sum, { area }) => sum + area, 0);
  const cap = measure(scene, { kind: 'area', node: 'ball', side: '+y' });
  assertClose(cap.area, expected, 1e-4);
  assert.ok(cap.area > total / 10 && cap.area < total / 3, `${cap.area} of ${total}`);
  assert.equal(cap.faces, normals.filter(({ up }) => up >= Math.SQRT1_2 - 1e-9).length);
  if (cap.faces > 64) assert.equal(cap.triangles, undefined);
});

test('side with faces, a repeated triangle and a group name what to pass', () => {
  const scene = sceneWithSlab();
  const fails = (query, pattern) => assert.throws(() => measure(scene, query), pattern);
  fails({ kind: 'area', node: 'slab', side: '+y', faces: [0] }, /measure\.side: .*either side or faces, not both; pass one/);
  fails({ kind: 'area', node: 'slab', faces: [3, 5, 3] }, /measure\.faces\[2\]: got 3; expected each triangle number once; 3 is repeated/);
  fails({ kind: 'area', node: 'slab', side: 'up' }, /measure\.side: got "up"; expected one of \+x, -x, \+y, -y, \+z, -z/);
  for (const kind of ['edge', 'area', 'volume']) {
    fails({ kind, node: 'rig', ...(kind === 'edge' ? { edge: [0, 1] } : {}) }, new RegExp(`${kind} needs a mesh node.*scene_inspect lists node IDs`));
  }
  fails({ kind: 'edge', node: 'missing', edge: [0, 1] }, /edge needs a mesh node/);
});

test('a bad edge, face or node says what failed and what to pass', () => {
  const scene = sceneWithSlab();
  const fails = (query, pattern) => assert.throws(() => measure(scene, query), pattern);
  fails({ kind: 'edge', node: 'slab', edge: [0, 24] }, /measure\.edge\[1\]: got 24; expected a vertex number, a whole number from 0 to 23 \(this node has 24 vertices\)/);
  fails({ kind: 'edge', node: 'slab', edges: [[0, 1], [-1, 2]] }, /measure\.edges\[1\]\[0\]: got -1; expected a vertex number, a whole number from 0 to 23/);
  fails({ kind: 'edge', node: 'slab', edge: [0] }, /measure\.edge: got \[0\]; expected two ends \[a, b\]/);
  fails({ kind: 'edge', node: 'slab' }, /measure\.edge: got undefined; expected two ends, each a vertex number or a world point, such as/);
  fails({ kind: 'edge', node: 'slab', edge: [0, 1], edges: [[0, 1]] }, /measure\.edges: .*either edge: \[a, b\] or edges/);
  fails({ kind: 'edge', node: 'slab', edges: Array.from({ length: 1001 }, () => [0, 1]) }, /measure\.edges: got "1001 edges"; expected a list of 1 to 1000 edges/);
  fails({ kind: 'area', node: 'slab', faces: [12] }, /measure\.faces\[0\]: got 12; expected a triangle number, a whole number from 0 to 11 \(this node has 12 triangles\)/);
  fails({ kind: 'area', node: 'slab', faces: [] }, /measure\.faces: got "0 faces"; expected a list of 1 to 100000 triangle numbers/);
  fails({ kind: 'area', node: 'rig' }, /measure\.node: got "rig"; expected the ID of a node with a drawn geometry/);
  fails({ kind: 'volume', node: 'slab', faces: [0] }, /measure\.faces: .*one of kind, unit, node/);
  fails({ kind: 'area', node: 'slab', unit: 'yard' }, /measure\.unit: got "yard"; expected one of m, cm, mm, in, ft/);
});
