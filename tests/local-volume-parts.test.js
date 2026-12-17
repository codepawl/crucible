// Mesh volumes (issue 807): environment.localVolumes entries with shape "mesh" take their place and size from a part.
// Bounds fit becomes an oriented box for the rasterizer and the tracer; mesh fit walks the closed mesh in the CPU tracer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocalVolumes, createLocalVolumeBuffers, packLocalVolumes, localVolumeInterval } from '../src/local-volumes.js';
import { bindLocalVolumeParts } from '../src/local-volume-parts.js';
import { normalizeAgentLook } from '../src/agent-look.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// A closed box from (0,0,0) to (1,1,1), eight shared corners and twelve triangles.
function unitBox() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { positions, indices };
}

// An L-shaped prism: three unit squares in x and z (the notch is x in 1..2, z in 1..2), extruded in y from 0 to 1.
function lPrism() {
  const outline = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 1]];
  const positions = [];
  for (const height of [0, 1]) for (const [x, z] of outline) positions.push(x, height, z);
  const indices = [];
  const top = outline.length;
  for (const [firstCorner, secondCorner, thirdCorner, fourthCorner] of [[0, 1, 4, 7], [1, 2, 3, 4], [7, 4, 5, 6]]) {
    indices.push(firstCorner, secondCorner, thirdCorner, firstCorner, thirdCorner, fourthCorner, top + firstCorner, top + thirdCorner, top + secondCorner, top + firstCorner, top + fourthCorner, top + thirdCorner);
  }
  for (let corner = 0; corner < outline.length; corner++) {
    const next = (corner + 1) % outline.length;
    indices.push(corner, next, top + next, corner, top + next, top + corner);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

// Two unit boxes with a gap of two units between them, as one closed mesh in two shells.
function dumbbell() {
  const box = unitBox();
  const positions = new Float32Array(48);
  positions.set(box.positions);
  for (let index = 0; index < box.positions.length; index += 3) {
    positions[24 + index] = box.positions[index] + 3;
    positions[24 + index + 1] = box.positions[index + 1];
    positions[24 + index + 2] = box.positions[index + 2];
  }
  const indices = new Uint32Array(72);
  indices.set(box.indices);
  for (let index = 0; index < box.indices.length; index++) indices[36 + index] = box.indices[index] + 8;
  return { positions, indices };
}

function part(name, mesh, matrix = IDENTITY, extra = {}) {
  return { name, geometry: { ...mesh, normals: new Float32Array(mesh.positions.length) }, matrix, ...extra };
}

test('a mesh volume resolves to a part and refuses the fields of a box or a sphere, naming the field', () => {
  const [volume] = resolveLocalVolumes([{ shape: 'mesh', part: 'room' }]);
  assert.equal(volume.part, 'room');
  assert.equal(volume.fit, 'bounds');
  assert.equal('center' in volume, false);
  assert.throws(() => resolveLocalVolumes([{ shape: 'mesh' }]), /localVolumes\[0\]\.part must be the name of the part/);
  assert.throws(() => resolveLocalVolumes([{ shape: 'mesh', part: 'room', size: [1, 1, 1] }]), /localVolumes\[0\]\.size belongs to a box or a sphere/);
  assert.throws(() => resolveLocalVolumes([{ shape: 'mesh', part: 'room', fit: 'hull' }]), /localVolumes\[0\]\.fit must be one of bounds, mesh/);
  assert.throws(() => resolveLocalVolumes([{ center: [0, 0, 0], size: [1, 1, 1], part: 'room' }]), /localVolumes\[0\]\.part and localVolumes\[0\]\.fit belong to shape "mesh"/);
  assert.equal(normalizeAgentLook({ environment: { localVolumes: [{ shape: 'mesh', part: 'room' }] } }).environment.localVolumes[0].part, 'room');
});

test('a part reference that names no part throws with the field and the part names', () => {
  const [volume] = resolveLocalVolumes([{ shape: 'mesh', part: 'hall' }]);
  assert.throws(() => bindLocalVolumeParts([volume], [part('room', unitBox()), part('floor', unitBox())]), /environment\.localVolumes\[0\]\.part "hall" names no part in the scene; parts: room, floor/);
  assert.throws(() => bindLocalVolumeParts([{ ...volume, part: 'room' }], [part('room', unitBox(), IDENTITY, { skin: {} })]), /localVolumes\[0\]\.part "room" is skinned/);
  assert.throws(() => bindLocalVolumeParts([{ ...volume, part: 'room' }], [part('room', unitBox(), [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])]), /has a flat transform/);
});

test('the bounds of a rotated, scaled part become an oriented box that the interval and the packing carry', () => {
  const quarterTurn = [0, 0, -2, 0, 0, 3, 0, 0, 1, 0, 0, 0, 10, 0, 0, 1];
  const [volume] = resolveLocalVolumes([{ shape: 'mesh', part: 'room', falloff: 0 }]);
  const [box] = bindLocalVolumeParts([volume], [part('room', unitBox(), quarterTurn)]);
  assert.equal(box.shape, 'box');
  assert.deepEqual(box.size.map(extent => Math.round(extent * 1e6) / 1e6), [2, 3, 1]);
  assert.deepEqual(box.center.map(value => Math.round(value * 1e6) / 1e6), [10.5, 1.5, -1]);
  const span = new Float64Array(2);
  assert.equal(localVolumeInterval(box, 10.5, 1.5, -5, 0, 0, 1, 100, span), true, 'the long axis lies along z after the turn');
  assert.deepEqual(Array.from(span).map(value => Math.round(value * 1e6) / 1e6), [3, 5]);
  assert.equal(localVolumeInterval(box, 10.5, 1.5, -5, 1, 0, 0, 100, span), false);
  const buffers = packLocalVolumes([box], createLocalVolumeBuffers());
  assert.deepEqual(Array.from(buffers.axes.slice(0, 12)).map(value => Math.round(value)), [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
  assert.throws(() => packLocalVolumes([volume], createLocalVolumeBuffers()), /bindLocalVolumeParts/);
});

test('a fit "mesh" volume packs for the rasterizer as its bounds plus a slot in the mesh buffer', () => {
  const [volume] = resolveLocalVolumes([{ shape: 'mesh', part: 'room', fit: 'mesh' }]);
  const room = part('room', unitBox());
  const buffers = packLocalVolumes(bindLocalVolumeParts([volume], [room]), createLocalVolumeBuffers());
  assert.equal(buffers.centers[3], 2, 'packed as a mesh shape');
  assert.equal(buffers.steps[1], 0, 'the first slot');
  assert.deepEqual(buffers.meshParts, [{ part: room, label: 'environment.localVolumes[0]' }]);
  const bounds = packLocalVolumes(bindLocalVolumeParts(resolveLocalVolumes([{ shape: 'mesh', part: 'room' }]), [room]), createLocalVolumeBuffers());
  assert.equal(bounds.centers[3], 0, 'fit bounds packs as a box');
  assert.equal(bounds.meshParts.length, 0);
});
