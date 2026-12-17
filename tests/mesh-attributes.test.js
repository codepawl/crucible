import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';
import { mergeByDistance, deleteFaces, extrudeFaceRegion } from '../src/mesh-ops.js';
import { triangulateFaces } from '../src/mesh-restructure.js';
import { editMesh, meshData } from '../src/mesh-edit.js';
import { evaluateField, meshFieldContext } from '../src/mesh-fields.js';
import {
  ATTRIBUTE_TYPES, MAX_USER_ATTRIBUTES, captureField, convertAttribute, getAttribute, listAttributes, removeAttribute, renameAttribute, setAttribute,
} from '../src/mesh-attributes.js';
import '../src/field-domains.js';

// Two by two quads in the z = 0 plane: vertex = y * 3 + x, faces [0 1 4 3] [1 2 5 4] [3 4 7 6] [4 5 8 7], corners 0 to 15 by face.
function grid() {
  const positions = new Float32Array(27);
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) positions.set([x, y, 0], (y * 3 + x) * 3);
  }
  const faceOffsets = Uint32Array.from([0, 4, 8, 12, 16]);
  const cornerVertices = Uint32Array.from([0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7]);
  const derived = createMeshData({ positions, faceOffsets, cornerVertices });
  return createMeshData({ positions, faceOffsets, cornerVertices, edgeVertices: derived.edgeVertices, cornerEdges: derived.cornerEdges });
}

const COUNT_OF = { point: 9, edge: 12, face: 4, corner: 16 };
const SAMPLE = {
  float: index => index + 0.5,
  float2: index => index % 7,
  float3: index => index % 5,
  color: index => (index % 4 === 3 ? 1 : (index % 9) / 10),
  int: index => index - 3,
  bool: index => index % 2,
};
const values = (domain, type) => Array.from({ length: COUNT_OF[domain] * { float: 1, float2: 2, float3: 3, color: 4, int: 1, bool: 1 }[type] }, (_, index) => SAMPLE[type](index));

function everyKind() {
  let mesh = grid();
  for (const domain of Object.keys(COUNT_OF)) {
    for (const type of ATTRIBUTE_TYPES) mesh = setAttribute(mesh, { name: `${domain}_${type}`, domain, type, values: values(domain, type) });
  }
  return mesh;
}

function assertLengths(mesh, label) {
  for (const entry of listAttributes(mesh)) {
    const attribute = mesh.attributes[entry.domain][entry.name];
    const expected = { point: mesh.vertexCount, edge: mesh.edgeCount, face: mesh.faceCount, corner: mesh.cornerCount }[entry.domain] * attribute.size;
    assert.equal(attribute.data.length, expected, `${label}: ${entry.name} on ${entry.domain}`);
  }
}

test('every domain and type round-trips through setAttribute and getAttribute', () => {
  const mesh = everyKind();
  assert.equal(listAttributes(mesh).length, 24);
  for (const domain of Object.keys(COUNT_OF)) {
    for (const type of ATTRIBUTE_TYPES) {
      const read = getAttribute(mesh, `${domain}_${type}`);
      assert.equal(read.domain, domain);
      assert.equal(read.type, type);
      assert.equal(read.count, COUNT_OF[domain]);
      assert.deepEqual(Array.from(read.data), values(domain, type).map(value => Math.fround(value)));
    }
  }
});

test('typed storage: int is Int32, bool is Uint8, everything else Float32', () => {
  const mesh = everyKind();
  assert.ok(getAttribute(mesh, 'face_int').data instanceof Int32Array);
  assert.ok(getAttribute(mesh, 'face_bool').data instanceof Uint8Array);
  assert.ok(getAttribute(mesh, 'corner_color').data instanceof Float32Array);
  assert.equal(getAttribute(mesh, 'corner_color').size, 4);
});

test('a constant fills every element', () => {
  const mesh = setAttribute(grid(), { name: 'tint', domain: 'corner', type: 'color', value: [0.1, 0.2, 0.3, 1] });
  const data = getAttribute(mesh, 'tint').data;
  assert.equal(data.length, 64);
  assert.deepEqual(Array.from(data.slice(60)), [Math.fround(0.1), Math.fround(0.2), Math.fround(0.3), 1]);
  assert.deepEqual(Array.from(getAttribute(setAttribute(grid(), { name: 'on', domain: 'edge', type: 'bool', value: true }), 'on').data), new Array(12).fill(1));
});

test('listAttributes separates built-in data from user data', () => {
  let mesh = setAttribute(grid(), { name: 'heat', domain: 'point', type: 'float', value: 1 });
  assert.throws(() => setAttribute(mesh, { name: 'seam', domain: 'face', type: 'bool', value: 0 }), /built-in/);
  assert.throws(() => setAttribute(mesh, { name: 'tag:wall', domain: 'face', type: 'bool', value: 1 }), /1 to 48 letters/);
  const withBuiltIn = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices, edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, corner: { uv: { data: new Float32Array(32), size: 2 } }, face: { 'tag:wall': { data: new Uint8Array(4), size: 1 } } },
  });
  const entries = listAttributes(withBuiltIn);
  assert.deepEqual(entries.map(entry => [entry.name, entry.domain, entry.type, entry.size, entry.count, entry.builtin]), [
    ['heat', 'point', 'float', 1, 9, false],
    ['tag:wall', 'face', 'bool', 1, 4, true],
    ['uv', 'corner', 'float2', 2, 16, true],
  ]);
});

test('setAttribute refuses bad input with a message that says what to pass', () => {
  const mesh = grid();
  const set = options => () => setAttribute(mesh, { name: 'a', domain: 'face', type: 'float', value: 1, ...options });
  assert.throws(set({ domain: 'vertex' }), /domain must be one of point, edge, face, corner/);
  assert.throws(set({ type: 'double' }), /type must be one of/);
  assert.throws(set({ name: 'bad name' }), /1 to 48 letters/);
  assert.throws(set({ name: 'uv' }), /built-in/);
  assert.throws(set({ name: '__proto__' }), /1 to 48|built-in|reserved/);
  assert.throws(set({ name: 'constructor' }), /reserved/);
  assert.throws(set({ name: 'prototype' }), /reserved/);
  assert.throws(set({ value: undefined }), /either values/);
  assert.throws(set({ values: [1, 2, 3, 4], value: 1 }), /not both/);
  assert.throws(set({ value: undefined, values: [1, 2] }), /needs 4 values/);
  assert.throws(set({ value: Number.NaN }), /finite/);
  assert.throws(set({ type: 'int', value: 1.5 }), /whole number/);
  assert.throws(set({ type: 'bool', value: 2 }), /true, false, 0 or 1/);
  assert.throws(set({ type: 'float3', value: 1 }), /constant of 3 numbers/);
});

test('a mesh holds a bounded number of user attributes', () => {
  let mesh = grid();
  for (let index = 0; index < MAX_USER_ATTRIBUTES; index++) mesh = setAttribute(mesh, { name: `a${index}`, domain: 'face', type: 'float', value: index });
  assert.throws(() => setAttribute(mesh, { name: 'extra', domain: 'face', type: 'float', value: 0 }), /at most 32/);
  assert.equal(listAttributes(setAttribute(mesh, { name: 'a0', domain: 'face', type: 'float', value: 9 })).length, MAX_USER_ATTRIBUTES);
});

test('removeAttribute drops user data and refuses built-ins and unknown names', () => {
  const mesh = setAttribute(grid(), { name: 'heat', domain: 'point', type: 'float', value: 1 });
  const removed = removeAttribute(mesh, 'heat');
  assert.equal(listAttributes(removed).length, 0);
  assert.equal(listAttributes(mesh).length, 1, 'the input is not changed');
  assert.throws(() => removeAttribute(mesh, 'cold'), /Unknown attribute cold.*Known attributes: heat \(point\)/);
  const seamed = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices, edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { edge: { seam: { data: new Uint8Array(12), size: 1 } } },
  });
  assert.throws(() => removeAttribute(seamed, 'seam'), /built-in/);
});

test('a name on two domains needs the domain', () => {
  let mesh = setAttribute(grid(), { name: 'w', domain: 'point', type: 'float', value: 1 });
  mesh = setAttribute(mesh, { name: 'w', domain: 'face', type: 'float', value: 2 });
  assert.throws(() => getAttribute(mesh, 'w'), /exists on point and face; pass domain/);
  assert.equal(getAttribute(mesh, 'w', 'face').data[0], 2);
  assert.deepEqual(listAttributes(removeAttribute(mesh, 'w', 'point')).map(entry => entry.domain), ['face']);
});

test('renameAttribute moves the data and refuses built-ins, collisions and bad names', () => {
  let mesh = setAttribute(grid(), { name: 'heat', domain: 'face', type: 'int', values: [1, 2, 3, 4] });
  mesh = setAttribute(mesh, { name: 'cold', domain: 'face', type: 'int', value: 0 });
  const renamed = renameAttribute(mesh, 'heat', 'warm');
  assert.deepEqual(Array.from(getAttribute(renamed, 'warm').data), [1, 2, 3, 4]);
  assert.throws(() => getAttribute(renamed, 'heat'), /Unknown attribute heat/);
  assert.throws(() => renameAttribute(mesh, 'heat', 'cold'), /already has cold/);
  assert.throws(() => renameAttribute(mesh, 'heat', 'uv'), /built-in/);
  assert.throws(() => renameAttribute(mesh, 'heat', 'a b'), /1 to 48 letters/);
  assert.throws(() => renameAttribute(mesh, 'missing', 'x'), /Unknown attribute missing/);
  const marked = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices, edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { edge: { crease: { data: new Float32Array(12), size: 1 } } },
  });
  assert.throws(() => renameAttribute(marked, 'crease', 'fold'), /built-in/);
});

const convert = (type, domain, data, target) => convertAttribute(setAttribute(grid(), { name: 'v', domain, type, values: data }), 'v', target);
const read = mesh => Array.from(getAttribute(mesh, 'v').data);

test('point to face is the mean of the face corners, point to corner a copy', () => {
  const points = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(read(convert('float', 'point', points, { domain: 'face' })), [2, 3, 5, 6]);
  assert.deepEqual(read(convert('float', 'point', points, { domain: 'corner' })), [0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7]);
});

test('corner to point is the mean of the corners at the point, corner to face the mean of its corners', () => {
  const corners = Array.from({ length: 16 }, (_, index) => index);
  const atPoints = read(convert('float', 'corner', corners, { domain: 'point' }));
  assert.equal(atPoints[4], (2 + 7 + 9 + 12) / 4);
  assert.equal(atPoints[0], 0);
  assert.deepEqual(read(convert('float', 'corner', corners, { domain: 'face' })), [1.5, 5.5, 9.5, 13.5]);
});

test('face to point is the plain mean of the faces around, face to corner a copy', () => {
  const atPoints = read(convert('float', 'face', [10, 20, 30, 40], { domain: 'point' }));
  assert.deepEqual(atPoints, [10, 15, 20, 20, 25, 30, 30, 35, 40]);
  assert.deepEqual(read(convert('float', 'face', [10, 20, 30, 40], { domain: 'corner' })), [10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30, 40, 40, 40, 40]);
});

test('point to edge is the mean of the ends and edge to point the mean of the edges that meet', () => {
  const mesh = grid();
  const onEdges = convert('float', 'point', [0, 1, 2, 3, 4, 5, 6, 7, 8], { domain: 'edge' });
  for (let edge = 0; edge < 12; edge++) assert.equal(read(onEdges)[edge], (mesh.edgeVertices[edge * 2] + mesh.edgeVertices[edge * 2 + 1]) / 2);
  const back = read(convertAttribute(onEdges, 'v', { domain: 'point' }));
  const incident = Array.from({ length: 9 }, () => []);
  for (let edge = 0; edge < 12; edge++) {
    incident[mesh.edgeVertices[edge * 2]].push(read(onEdges)[edge]);
    incident[mesh.edgeVertices[edge * 2 + 1]].push(read(onEdges)[edge]);
  }
  incident.forEach((list, vertex) => assert.ok(Math.abs(back[vertex] - list.reduce((sum, value) => sum + value, 0) / list.length) < 1e-6));
});

test('int and bool take the mode (smaller value on a tie) and a bool is true on more than half', () => {
  assert.deepEqual(read(convert('int', 'face', [10, 20, 30, 40], { domain: 'point' })), [10, 10, 20, 10, 10, 20, 30, 30, 40]);
  assert.deepEqual(read(convert('int', 'face', [7, 7, 9, 7], { domain: 'point' })), [7, 7, 7, 7, 7, 7, 9, 7, 7]);
  assert.deepEqual(read(convert('bool', 'face', [1, 1, 0, 1], { domain: 'point' })), [1, 1, 1, 0, 1, 1, 0, 0, 1]);
});

test('type conversions: float to bool by threshold, float to int by rounding, vector to float by length, color to float by luminance', () => {
  assert.deepEqual(read(convert('float', 'face', [0.2, 0.6, 0.5, 0.9], { type: 'bool' })), [0, 1, 0, 1]);
  assert.deepEqual(read(convert('float', 'face', [0.2, 0.6, 0.5, 0.9], { type: 'bool', threshold: 0.1 })), [1, 1, 1, 1]);
  assert.deepEqual(read(convert('float', 'face', [0.4, 0.5, 1.5, 2.6], { type: 'int' })), [0, 1, 2, 3]);
  assert.deepEqual(read(convert('float3', 'face', [3, 4, 0, 0, 0, 2, 1, 2, 2, 0, 0, 0], { type: 'float' })), [5, 2, 3, 0]);
  const grey = read(convert('color', 'face', [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1], { type: 'float' }));
  [0.2126, 0.7152, 0.0722, 1].forEach((expected, face) => assert.ok(Math.abs(grey[face] - expected) < 1e-6));
});

test('float to color is grey with alpha 1, float3 to float2 drops z, float2 to float3 pads 0', () => {
  assert.deepEqual(read(convert('float', 'face', [0.25, 0.5, 0.75, 1], { type: 'color' })).slice(0, 8), [0.25, 0.25, 0.25, 1, 0.5, 0.5, 0.5, 1]);
  assert.deepEqual(read(convert('float3', 'face', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], { type: 'float2' })), [1, 2, 4, 5, 7, 8, 10, 11]);
  assert.deepEqual(read(convert('float2', 'face', [1, 2, 3, 4, 5, 6, 7, 8], { type: 'float3' })), [1, 2, 0, 3, 4, 0, 5, 6, 0, 7, 8, 0]);
});

test('convertAttribute moves the attribute (no copy left behind), keeps the input, and refuses collisions and unknowns', () => {
  const mesh = setAttribute(grid(), { name: 'v', domain: 'face', type: 'float', values: [1, 2, 3, 4] });
  const moved = convertAttribute(mesh, 'v', { domain: 'point' });
  assert.deepEqual(listAttributes(moved).map(entry => entry.domain), ['point']);
  assert.deepEqual(listAttributes(mesh).map(entry => entry.domain), ['face']);
  assert.equal(convertAttribute(mesh, 'v', {}), mesh);
  const both = setAttribute(mesh, { name: 'v', domain: 'point', type: 'float', value: 0 });
  assert.throws(() => convertAttribute(both, 'v', { from: 'face', domain: 'point' }), /already has v/);
  assert.throws(() => convertAttribute(mesh, 'v', { domain: 'solid' }), /domain must be one of/);
  assert.throws(() => convertAttribute(mesh, 'v', { threshold: 'x', type: 'bool' }), /threshold/);
  assert.throws(() => convertAttribute(mesh, 'nope', { domain: 'point' }), /Unknown attribute nope/);
});

test('conversion is deterministic and leaves the input bytes alone', () => {
  const mesh = everyKind();
  const before = listAttributes(mesh).map(entry => Array.from(mesh.attributes[entry.domain][entry.name].data));
  const first = convertAttribute(mesh, 'face_int', { domain: 'point', type: 'float' });
  const second = convertAttribute(mesh, 'face_int', { domain: 'point', type: 'float' });
  assert.deepEqual(Array.from(getAttribute(first, 'face_int').data), Array.from(getAttribute(second, 'face_int').data));
  assert.deepEqual(listAttributes(mesh).map(entry => Array.from(mesh.attributes[entry.domain][entry.name].data)), before);
});

const asMask = (...faces) => Array.from({ length: 4 }, (_, face) => faces.includes(face));
const EDITS = {
  subdivide: mesh => subdivideMesh(mesh, { levels: 1 }),
  merge: mesh => mergeByDistance(mesh, 0.01),
  triangulate: mesh => triangulateFaces(mesh),
  delete: mesh => {
    const edit = editMesh(mesh);
    deleteFaces(edit, asMask(0));
    return meshData(edit);
  },
  extrude: mesh => {
    const edit = editMesh(mesh);
    extrudeFaceRegion(edit, asMask(0), { offset: 1 });
    return meshData(edit);
  },
};

test('array lengths stay right through subdivide, merge, triangulate, delete and extrude for every domain and type', () => {
  for (const [name, edit] of Object.entries(EDITS)) {
    const result = edit(everyKind());
    const mesh = result.mesh ?? result;
    assertLengths(mesh, name);
    assert.ok(listAttributes(mesh).some(entry => entry.domain === 'face'), `${name} keeps face data`);
  }
});

test('kept values: face data follows its faces, corner data its corners, new edges start at 0', () => {
  const mesh = setAttribute(setAttribute(setAttribute(grid(), { name: 'f', domain: 'face', type: 'int', values: [10, 20, 30, 40] }), { name: 'c', domain: 'corner', type: 'float', values: Array.from({ length: 16 }, (_, index) => index) }), { name: 'e', domain: 'edge', type: 'float', values: Array.from({ length: 12 }, (_, index) => index + 1) });
  const subdivided = subdivideMesh(mesh, { levels: 1 });
  assert.deepEqual(Array.from(getAttribute(subdivided, 'f').data), [10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30, 40, 40, 40, 40]);
  const deleted = EDITS.delete(mesh);
  assert.deepEqual(Array.from(getAttribute(deleted, 'f').data), [20, 30, 40]);
  assert.deepEqual(Array.from(getAttribute(deleted, 'c').data), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(getAttribute(deleted, 'e').count, 10);
  const merged = mergeByDistance(mesh, 0.01).mesh;
  assert.deepEqual(Array.from(getAttribute(merged, 'f').data), [10, 20, 30, 40]);
  const triangulated = triangulateFaces(mesh).mesh;
  assert.deepEqual(Array.from(getAttribute(triangulated, 'f').data), [10, 10, 20, 20, 30, 30, 40, 40]);
  const extruded = EDITS.extrude(mesh);
  assert.deepEqual(Array.from(getAttribute(extruded, 'f').data), [10, 20, 30, 40, 10, 10, 10, 10]);
  assert.equal(getAttribute(extruded, 'e').data.filter(value => value === 0).length, 8, 'the eight new edges start at 0');
});

test('triangulate drops point attributes cleanly (documented), never a wrong length', () => {
  const mesh = setAttribute(grid(), { name: 'p', domain: 'point', type: 'float', value: 1 });
  const triangulated = triangulateFaces(mesh).mesh;
  assert.equal(listAttributes(triangulated).filter(entry => entry.domain === 'point').length, 0);
  assertLengths(triangulated, 'triangulate');
});

test('a field reads a face integer and a corner colour and captures the result into a point float', () => {
  let mesh = setAttribute(grid(), { name: 'slot', domain: 'face', type: 'int', values: [10, 20, 30, 40] });
  mesh = setAttribute(mesh, { name: 'tint', domain: 'corner', type: 'color', values: Array.from({ length: 16 }, (_, corner) => [corner / 16, 0.5, 0, 1]).flat() });
  const onFaces = evaluateField({ attr: 'attribute', name: 'slot', type: 'number' }, meshFieldContext(mesh, 'face'));
  assert.deepEqual(Array.from(onFaces.values), [10, 20, 30, 40]);
  const onPoints = evaluateField({ attr: 'attribute', name: 'slot', type: 'number' }, meshFieldContext(mesh, 'point'));
  assert.deepEqual(Array.from(onPoints.values), [10, 15, 20, 20, 25, 30, 30, 35, 40]);
  const onCorners = evaluateField({ attr: 'attribute', name: 'tint', type: 'vector' }, meshFieldContext(mesh, 'corner'));
  assert.deepEqual(Array.from(onCorners.values.slice(9, 12)), [3 / 16, 0.5, 0]);
  const redAtPoints = evaluateField({ attr: 'attribute', name: 'tint', type: 'vector', component: 'x' }, meshFieldContext(mesh, 'point'));
  assert.ok(Math.abs(redAtPoints.values[4] - (2 + 7 + 9 + 12) / 4 / 16) < 1e-6);
  const luminance = evaluateField({ attr: 'attribute', name: 'tint', type: 'number' }, meshFieldContext(mesh, 'corner'));
  assert.ok(Math.abs(luminance.values[0] - 0.7152 * 0.5) < 1e-6);
  const captured = captureField(mesh, { mul: [{ attr: 'attribute', name: 'slot', type: 'number' }, 2] }, { name: 'twice', domain: 'point', type: 'float' });
  assert.deepEqual(Array.from(getAttribute(captured, 'twice').data), [20, 30, 40, 40, 50, 60, 60, 70, 80]);
});

test('a field names the source domain when a name sits on two, and agrees with convertAttribute for floats', () => {
  let mesh = setAttribute(grid(), { name: 'w', domain: 'point', type: 'float', values: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  mesh = setAttribute(mesh, { name: 'w', domain: 'face', type: 'float', values: [100, 200, 300, 400] });
  const own = evaluateField({ attr: 'attribute', name: 'w', type: 'number' }, meshFieldContext(mesh, 'face'));
  assert.deepEqual(Array.from(own.values), [100, 200, 300, 400], 'the evaluation domain wins');
  const fromPoints = evaluateField({ attr: 'attribute', name: 'w', type: 'number', domain: 'point' }, meshFieldContext(mesh, 'face'));
  assert.deepEqual(Array.from(fromPoints.values), [2, 3, 5, 6]);
  const pointsOnly = setAttribute(grid(), { name: 'w', domain: 'point', type: 'float', values: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  const moved = convertAttribute(pointsOnly, 'w', { domain: 'edge' });
  const viaField = evaluateField({ attr: 'attribute', name: 'w', type: 'number' }, meshFieldContext(pointsOnly, 'edge'));
  assert.deepEqual(Array.from(viaField.values), Array.from(getAttribute(moved, 'w').data));
});

test('field reads refuse a wrong width and unknown names with the fix', () => {
  const mesh = setAttribute(setAttribute(grid(), { name: 'dir', domain: 'face', type: 'float3', value: [1, 0, 0] }), { name: 'ids', domain: 'face', type: 'int', value: 1 });
  const read = (name, type) => () => evaluateField({ attr: 'attribute', name, type }, meshFieldContext(mesh, 'face'));
  assert.throws(read('dir', 'number'), /read it with "type": "vector"/);
  assert.throws(read('ids', 'vector'), /read it with "type": "number"/);
  assert.throws(read('nope', 'number'), /Unknown attribute nope. Known attributes: dir \(face\), ids \(face\)/);
});

test('captureField stores int, bool, color and refuses a wrong kind or a built-in name', () => {
  const mesh = grid();
  const ids = captureField(mesh, { attr: 'index' }, { name: 'i', domain: 'face', type: 'int' });
  assert.deepEqual(Array.from(getAttribute(ids, 'i').data), [0, 1, 2, 3]);
  const flags = captureField(mesh, { gt: [{ attr: 'index' }, 1] }, { name: 'late', domain: 'face', type: 'bool' });
  assert.deepEqual(Array.from(getAttribute(flags, 'late').data), [0, 0, 1, 1]);
  const tint = captureField(mesh, [1, 0.5, 0], { name: 'tint', domain: 'face', type: 'color' });
  assert.deepEqual(Array.from(getAttribute(tint, 'tint').data.slice(0, 4)), [1, 0.5, 0, 1]);
  assert.throws(() => captureField(mesh, [1, 0, 0], { name: 'bad', domain: 'face', type: 'float' }), /expected a number expression/);
  assert.throws(() => captureField(mesh, 1, { name: 'uv', domain: 'face', type: 'float' }), /built-in/);
});
