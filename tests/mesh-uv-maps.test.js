import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { createMeshData, meshFromGeometry, applyMeshEdits, loadUvMaps, loadUvEdits } from '../src/mesh.js';
import {
  listUvMaps, addUvMap, removeUvMap, renameUvMap, setActiveUvMap, getUvMap, MAX_UV_MAPS,
} from '../src/mesh-uv-maps.js';

/** Two quads side by side (6 vertices, 8 corners) with the active uv 0..7 in the first float of each corner. */
function twoQuads() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0]),
    faceOffsets: new Uint32Array([0, 4, 8]),
    cornerVertices: new Uint32Array([0, 1, 4, 3, 1, 2, 5, 4]),
    attributes: { corner: { uv: { data: Float32Array.from({ length: 16 }, (_, index) => index), size: 2 } } },
  });
}

function cube() {
  const mesh = meshFromGeometry(box(0, 1));
  const uv = Float32Array.from({ length: mesh.cornerCount * 2 }, (_, index) => index / 100);
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
}
const numbers = array => Array.from(array);

test('a mesh with one map lists it as the active UVMap and is untouched by reads', () => {
  const mesh = twoQuads();
  assert.deepEqual(listUvMaps(mesh), [{ name: 'UVMap', active: true, count: 8 }]);
  assert.deepEqual(numbers(getUvMap(mesh, 'UVMap').data), numbers(mesh.attributes.corner.uv.data));
  assert.deepEqual(Object.keys(mesh.attributes.corner), ['uv']);
});

test('addUvMap copies the named map or starts at zero, and never changes its input', () => {
  const mesh = twoQuads();
  const copied = addUvMap(mesh, 'light', { copyFrom: 'UVMap' });
  const blank = addUvMap(mesh, 'blank');
  assert.deepEqual(Object.keys(mesh.attributes.corner), ['uv']);
  assert.deepEqual(numbers(getUvMap(copied, 'light').data), numbers(mesh.attributes.corner.uv.data));
  assert.deepEqual(numbers(getUvMap(blank, 'blank').data), new Array(16).fill(0));
  assert.deepEqual(listUvMaps(copied).map(entry => [entry.name, entry.active]), [['UVMap', true], ['light', false]]);
  assert.notEqual(getUvMap(copied, 'light').data.buffer, copied.attributes.corner['uvmap:light'].data.buffer);
});

test('the active map is the one stored as uv, and swapping twice restores every byte', () => {
  const second = addUvMap(twoQuads(), 'second');
  const shifted = Float32Array.from({ length: 16 }, (_, index) => 100 + index);
  const withData = createMeshData({
    positions: second.positions, faceOffsets: second.faceOffsets, cornerVertices: second.cornerVertices,
    attributes: { corner: { ...second.attributes.corner, 'uvmap:second': { data: shifted, size: 2 } } },
  });
  const swapped = setActiveUvMap(withData, 'second');
  assert.deepEqual(numbers(swapped.attributes.corner.uv.data), numbers(shifted));
  assert.deepEqual(numbers(getUvMap(swapped, 'UVMap').data), numbers(withData.attributes.corner.uv.data));
  assert.deepEqual(listUvMaps(swapped).map(entry => [entry.name, entry.active]), [['UVMap', false], ['second', true]]);
  const back = setActiveUvMap(swapped, 'UVMap');
  assert.deepEqual(Object.keys(back.attributes.corner).sort(), Object.keys(withData.attributes.corner).sort());
  assert.deepEqual(numbers(back.attributes.corner.uv.data), numbers(withData.attributes.corner.uv.data));
  assert.deepEqual(numbers(back.attributes.corner['uvmap:second'].data), numbers(shifted));
  assert.equal(setActiveUvMap(withData, 'UVMap'), withData);
});

test('uv edits act on the active map only', async () => {
  const { weldUvs } = await loadUvEdits();
  // Corners 1 and 4 share vertex 1. In 'other' their u are 0.2 and 0.6, so a weld at 0.5 moves both to 0.4.
  const close = Float32Array.from([0, 0, 0.2, 0, 0, 1, 0, 1, 0.6, 0, 1, 0, 1, 1, 0, 1]);
  const base = addUvMap(twoQuads(), 'other');
  const mesh = createMeshData({
    positions: base.positions, faceOffsets: base.faceOffsets, cornerVertices: base.cornerVertices,
    attributes: { corner: { ...base.attributes.corner, 'uvmap:other': { data: close, size: 2 } } },
  });
  const moved = setActiveUvMap(mesh, 'other');
  const welded = weldUvs(moved, { distance: 0.5 }).mesh;
  const weldedU = [welded.attributes.corner.uv.data[2], welded.attributes.corner.uv.data[8]];
  assert.deepEqual(weldedU.map(value => Number(value.toFixed(4))), [0.4, 0.4]);
  const restored = setActiveUvMap(welded, 'UVMap');
  assert.deepEqual(numbers(restored.attributes.corner.uv.data), numbers(mesh.attributes.corner.uv.data));
});

test('rename keeps the active flag, and the new name must be free', () => {
  const mesh = addUvMap(twoQuads(), 'b');
  const renamedActive = renameUvMap(mesh, 'UVMap', 'diffuse');
  assert.deepEqual(listUvMaps(renamedActive).map(entry => [entry.name, entry.active]), [['b', false], ['diffuse', true]]);
  const renamedExtra = renameUvMap(renamedActive, 'b', 'c');
  assert.deepEqual(listUvMaps(renamedExtra).map(entry => entry.name), ['c', 'diffuse']);
  assert.deepEqual(numbers(renamedExtra.attributes.corner.uv.data), numbers(mesh.attributes.corner.uv.data));
  assert.deepEqual(Object.keys(renameUvMap(renamedActive, 'diffuse', 'UVMap').attributes.corner).sort(), ['uv', 'uvmap:b']);
  assert.throws(() => renameUvMap(mesh, 'b', 'UVMap'), /already has a uv map named "UVMap"/);
});

test('remove drops an extra map and refuses the active one', () => {
  const mesh = addUvMap(addUvMap(twoQuads(), 'a'), 'b');
  assert.deepEqual(listUvMaps(removeUvMap(mesh, 'a')).map(entry => entry.name), ['UVMap', 'b']);
  assert.throws(() => removeUvMap(mesh, 'UVMap'), /active uv map.*setActiveUvMap/);
  assert.throws(() => removeUvMap(mesh, 'missing'), /no uv map named "missing"\. Known maps: "UVMap", "a", "b"/);
});

test('names are validated and at most 8 maps fit', () => {
  const mesh = twoQuads();
  assert.throws(() => addUvMap(mesh, ''), /1 to 64 characters/);
  assert.throws(() => addUvMap(mesh, 'x'.repeat(65)), /1 to 64 characters/);
  assert.throws(() => addUvMap(mesh, 5), /1 to 64 characters/);
  assert.throws(() => addUvMap(mesh, 'UVMap'), /already has a uv map named "UVMap"/);
  assert.throws(() => addUvMap(mesh, 'n', { copyFrom: 'nope' }), /no uv map named "nope"/);
  assert.equal(listUvMaps(addUvMap(mesh, 'x'.repeat(64))).length, 2);
  let full = mesh;
  for (let index = 1; index < MAX_UV_MAPS; index++) full = addUvMap(full, `map${index}`);
  assert.equal(listUvMaps(full).length, 8);
  assert.throws(() => addUvMap(full, 'one-too-many'), /at most 8 uv maps/);
});

test('subdivide and bevel carry a second map with the right corner count', () => {
  const mesh = addUvMap(cube(), 'light', { copyFrom: 'UVMap' });
  assert.equal(mesh.attributes.corner.uv.data.length, mesh.cornerCount * 2);
  for (const edit of [{ op: 'subdivide', levels: 1 }, { op: 'bevel', edges: { all: true }, width: 0.1, segments: 1 }]) {
    const result = applyMeshEdits(mesh, [edit]).mesh;
    const maps = listUvMaps(result);
    assert.deepEqual(maps.map(entry => entry.name), ['UVMap', 'light'], edit.op);
    assert.equal(result.attributes.corner['uvmap:light'].data.length, result.cornerCount * 2, edit.op);
    assert.equal(result.attributes.corner['uvmap:light'].size, 2, edit.op);
  }
});

test('the active name survives subdivide', () => {
  const swapped = setActiveUvMap(addUvMap(cube(), 'light', { copyFrom: 'UVMap' }), 'light');
  const result = applyMeshEdits(swapped, [{ op: 'subdivide', levels: 1 }]).mesh;
  assert.deepEqual(listUvMaps(result).map(entry => [entry.name, entry.active]), [['UVMap', false], ['light', true]]);
});

test('loadUvMaps returns the module', async () => {
  const module = await loadUvMaps();
  assert.equal(module.addUvMap, addUvMap);
  assert.equal(module.setActiveUvMap, setActiveUvMap);
});
