import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { checkGeometryElement, geometryElementFrame } from '../src/geometry-attribute-constraint.js';
import { quaternionFromEuler } from '../src/rotation-euler.js';

// The target is a one-quad plane in the XY plane facing +z. Its render points are (-0.5, 0.5), (0.5, 0.5), (-0.5, -0.5) and
// (0.5, -0.5) at z 0; face 0 is the triangle of points 0, 2, 1 and face 1 the triangle of points 1, 2, 3.

const DEGREES = Math.PI / 180;

function sampled(nodes, constraint) {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'plane', segments: 1 }, { id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: nodes.map(node => (node.id === 'group' ? node : { geometry: 'box', material: 'paint', ...node })),
    motion: { duration: 1, tracks: [], constraints: [constraint.args ? { node: 'owner', type: 'geometry_attribute', ...constraint } : { node: 'owner', type: 'geometry_attribute', target: 'target', ...constraint }] },
  });
  scene.sampleMotion(0);
  return scene.parts.find(part => part.name === 'owner').matrix;
}

function assertClose(actual, expected, label, tolerance = 1e-4) {
  expected.forEach((value, index) => {
    assert.ok(Math.abs(actual[index] - value) <= tolerance, `${label}: ${JSON.stringify(Array.from(actual))} vs ${JSON.stringify(expected)}`);
  });
}

const translationOf = matrix => Array.from(mat4.getTranslation(new Float64Array(3), matrix));
const column = (matrix, index) => Array.from(matrix.slice(index * 4, index * 4 + 3));
const owner = { id: 'owner', scale: [0.1, 0.1, 0.1] };
const sheet = (extra = {}) => ({ id: 'target', geometry: 'sheet', translation: [1, 2, 3], scale: [2, 2, 2], ...extra });
const turnedUp = Array.from(quaternionFromEuler(new Float64Array(4), 90 * DEGREES, 0, 0));

test('geometry_attribute places the owner on a point of the target mesh in world space', () => {
  const matrix = sampled([owner, sheet()], { domain: 'point', index: 3 });
  assertClose(translationOf(matrix), [2, 1, 3], 'point 3 under a target moved to [1, 2, 3] and scaled by 2');
  assertClose([column(matrix, 0)[0], column(matrix, 1)[1], column(matrix, 2)[2]], [0.1, 0.1, 0.1], 'the owner keeps its scale and rotation');
});

test('geometry_attribute places the owner at the centre of a face', () => {
  assertClose(translationOf(sampled([owner, sheet()], { domain: 'face', index: 0 })), [1 - 1 / 3, 2 + 1 / 3, 3], 'face 0');
  assertClose(translationOf(sampled([owner, sheet()], { domain: 'face', index: 1 })), [1 + 1 / 3, 2 - 1 / 3, 3], 'face 1');
});

test('the default is point 0 and the position channel only', () => {
  assertClose(translationOf(sampled([owner, sheet()], {})), [0, 3, 3], 'point 0');
});

test('rotation takes the face normal as +z and the first edge as +x', () => {
  const matrix = sampled([{ ...owner, translation: [7, 8, 9] }, sheet({ rotation: turnedUp })], { domain: 'face', index: 0, apply: ['rotation'] });
  const scale = 0.1;
  assertClose(column(matrix, 2).map(value => value / scale), [0, -1, 0], 'z axis along the turned normal');
  assertClose(column(matrix, 0).map(value => value / scale), [0, 0, -1], 'x axis along the first edge');
  assertClose(column(matrix, 1).map(value => value / scale), [1, 0, 0], 'y axis completes the frame');
  assertClose(translationOf(matrix), [7, 8, 9], 'the position channel was left out');
});

test('scale takes the square root of a face area and the target scale', () => {
  const matrix = sampled([owner, sheet()], { domain: 'face', index: 0, apply: ['scale'] });
  const expected = Math.sqrt(0.5) * 2;
  assertClose([column(matrix, 0)[0], column(matrix, 1)[1], column(matrix, 2)[2]], [expected, expected, expected], 'uniform scale');
  assertClose(translationOf(matrix), [0, 0, 0], 'position left alone');
});

test('all three channels apply together', () => {
  const matrix = sampled([owner, sheet({ rotation: turnedUp })], { domain: 'face', index: 0, apply: ['position', 'rotation', 'scale'] });
  assertClose(translationOf(matrix), [1 - 1 / 3, 2, 3 + 1 / 3], 'turned face centre');
  assertClose(column(matrix, 2), [0, -Math.sqrt(0.5) * 2, 0], 'z axis scaled along the normal');
});

test('influence blends from the owner pose to the element', () => {
  assertClose(translationOf(sampled([owner, sheet()], { domain: 'point', index: 3, influence: 0.5 })), [1, 0.5, 1.5], 'half way');
  assertClose(translationOf(sampled([owner, sheet()], { domain: 'point', index: 3, influence: 0 })), [0, 0, 0], 'no influence');
});

test('local space reads the element in the target frame and keeps the owner parent', () => {
  const nodes = [{ id: 'rig', translation: [10, 0, 0] }, { ...owner, parent: 'rig' }, sheet()];
  assertClose(translationOf(sampled(nodes, { domain: 'point', index: 3, space: 'local' })), [10.5, -0.5, 0], 'local point 3 under the parent');
  assertClose(translationOf(sampled(nodes, { domain: 'point', index: 3 })), [2, 1, 3], 'world point 3');
});

test('mix before and after multiply the element with the owner like copy_transforms', () => {
  const placed = { ...owner, translation: [1, 0, 0], scale: [1, 1, 1] };
  const rig = [placed, sheet({ rotation: turnedUp })];
  const apply = ['position', 'rotation'];
  assertClose(translationOf(sampled(rig, { domain: 'point', index: 3, apply })), [2, 2, 2], 'replace');
  assertClose(translationOf(sampled(rig, { domain: 'point', index: 3, apply, mix: 'before' })), [3, 2, 2], 'owner then element');
  assertClose(translationOf(sampled(rig, { domain: 'point', index: 3, apply, mix: 'after' })), [2, 2, 3], 'element then owner, the offset turned with the element');
});

test('geometry_attribute accepts its fields in args', () => {
  assertClose(translationOf(sampled([owner, sheet()], { args: { target: 'target', domain: 'point', index: 3 } })), [2, 1, 3], 'args');
});

test('geometry_attribute reads a named vector attribute for the position', () => {
  const geometry = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    vertexVectors: { spray: new Float32Array([0, 0, 0, 0, 0, 5, 0, 0, 0]) },
  };
  assertClose(geometryElementFrame(geometry, { domain: 'point', index: 1, attribute: 'spray' }).position, [0, 0, 5], 'attribute position');
  assertClose(geometryElementFrame(geometry, { domain: 'point', index: 1 }).position, [1, 0, 0], 'mesh position without attribute');
  assert.throws(() => checkGeometryElement(geometry, { target: 'mesh', domain: 'point', index: 0, attribute: 'wind' }, 'c'), /"wind".*known vectors: spray/);
});

test('geometry_attribute names what to pass for a bad target, index, domain, channel or attribute', () => {
  const pair = [owner, sheet()];
  const refuses = (constraint, pattern, nodes = pair) => assert.throws(() => sampled(nodes, constraint), pattern);
  refuses({ target: 'missing' }, /target must be a node ID in this recipe/);
  refuses({ target: 'owner' }, /cannot be the constrained node itself/);
  refuses({ target: 'group' }, /draws no mesh; pass a node that has a geometry/, [owner, { id: 'group' }]);
  refuses({ domain: 'point', index: 4 }, /index 4 is outside the 4 points.*pass an index from 0 to 3/);
  refuses({ domain: 'face', index: 2 }, /index 2 is outside the 2 faces.*pass an index from 0 to 1/);
  refuses({ index: -1 }, /index/);
  refuses({ index: 1.5 }, /whole number/);
  refuses({ index: 1e9 }, /index/);
  refuses({ domain: 'edge' }, /domain must be one of point, face/);
  refuses({ apply: [] }, /apply must list distinct channels/);
  refuses({ apply: ['position', 'position'] }, /distinct channels/);
  refuses({ apply: ['shear'] }, /position, rotation, scale/);
  refuses({ mix: 'add' }, /mix must be one of replace, before, after/);
  refuses({ attribute: 'wind' }, /"wind" is not a vector of the target mesh \(known vectors: none\)/);
  refuses({ attribute: 'wind', domain: 'face' }, /read on the point domain/);
  refuses({ speed: 1 }, /Allowed fields/);
});
