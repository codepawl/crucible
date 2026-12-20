import assert from 'node:assert/strict';
import test from 'node:test';
import { CrucibleRenderer, groupParts } from '../src/renderer.js';
import { bottomUpPixels, idPassAlphaFactor, encodeObjectId, objectIdOrder, objectNamesOf, objectNodesOf, paddedBytesPerRow, syncObjectIdOrder } from '../src/object-id-order.js';
import { compareObjectIdImages } from '../scripts/parity-backends-ids.mjs';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';

const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const MIRROR = Object.freeze([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const SHARED = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint16Array([0, 1, 2]) };
const OTHER = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint16Array([0, 1, 2]) };

function part(name, overrides = {}) {
  const { material, ...rest } = overrides;
  return { name, geometry: SHARED, matrix: [...IDENTITY], material: { color: [1, 1, 1], metallic: 0, roughness: 0.5, alphaMode: 'opaque', ...material }, castShadow: true, receiveShadow: true, ...rest };
}

// Parts that share a geometry but differ in what the WebGL2 batch key holds, so WebGL2 batches them apart and reorders them.
const PARTS = [
  part('a'),
  part('b', { geometry: OTHER }),
  part('c', { receiveShadow: false }),
  part('d', { matrix: [...MIRROR] }),
  part('e', { material: { alphaMode: 'mask', alphaCutoff: 0.4 } }),
  part('f'),
  part('g', { castShadow: false }),
  part('h', { geometry: OTHER, receiveShadow: false }),
];

test('object ids follow the WebGL2 batch order, which is not the part order', () => {
  const order = objectIdOrder(PARTS, groupParts);
  assert.equal(order.length, PARTS.length);
  assert.deepEqual([...order].sort(), PARTS.map((_, index) => index));
  assert.notDeepEqual(order, PARTS.map((_, index) => index), 'the fixture must make WebGL2 reorder parts');
  const batches = groupParts(PARTS, true).flat();
  assert.deepEqual(order.map(index => PARTS[index]), batches);
});

test('additive parts take no object id, as WebGL2 skips them in its id pass', () => {
  const parts = [part('glow', { material: { alphaMode: 'add', opacity: 0.6 } }), ...PARTS, part('sheet', { material: { alphaMode: 'blend', opacity: 0.5, depthTest: false } })];
  const order = objectIdOrder(parts, groupParts);
  assert.equal(order.length, parts.length - 1);
  assert.ok(!order.includes(0), 'the additive part must not consume an id');
  assert.ok(order.includes(parts.length - 1), 'an overlay blend part keeps its id');
  const webgl = CrucibleRenderer.prototype;
  const expected = groupParts(parts, true).flat().filter(entry => webgl.takesObjectIds(entry.material));
  assert.deepEqual(order.map(index => parts[index]), expected);
});

test('without batching the ids follow the part order', () => {
  assert.deepEqual(objectIdOrder(PARTS, groupParts, false), PARTS.map((_, index) => index));
});

test('a part that appears twice keeps both ids and a shadow-only part takes none', () => {
  const repeated = [PARTS[0], PARTS[1], PARTS[0], part('hidden', { shadowOnly: true })];
  assert.deepEqual([...objectIdOrder(repeated, groupParts)].sort(), [0, 1, 2]);
});

test('names and nodes read by id minus one', () => {
  const ordered = [part('wheel', { group: 'car' }), part('body', { group: 'car' }), part('rock')];
  assert.deepEqual(objectNamesOf(ordered), ['wheel', 'body', 'rock']);
  const nodes = objectNodesOf(ordered);
  assert.deepEqual({ ...nodes }, { car: [1, 2], rock: [3] });
  assert.equal(Object.getPrototypeOf(nodes), null);
});

test('an id is written as red, green and blue bytes', () => {
  assert.deepEqual(encodeObjectId(1), [1, 0, 0]);
  assert.deepEqual(encodeObjectId(0x030201), [1, 2, 3]);
});

test('readback rows lose their padding and come back bottom row first', () => {
  const width = 2;
  const height = 3;
  const stride = paddedBytesPerRow(width);
  assert.equal(stride, 256);
  const padded = new Uint8Array(stride * height).fill(99);
  for (let row = 0; row < height; row++) padded.set([row, 0, 0, 255, row, 1, 0, 255], row * stride);
  const pixels = bottomUpPixels(padded, width, height, stride);
  assert.deepEqual([...pixels], [2, 0, 0, 255, 2, 1, 0, 255, 1, 0, 0, 255, 1, 1, 0, 255, 0, 0, 0, 255, 0, 1, 0, 255]);
  assert.throws(() => bottomUpPixels(new Uint8Array(4), width, height, stride), /fewer than 3 rows/);
});

test('the id comparison separates silhouette pixels from interior ones', () => {
  const width = 4;
  const height = 1;
  const reference = Uint8Array.from([0, 0, 0, 255, 1, 0, 0, 255, 1, 0, 0, 255, 1, 0, 0, 255]);
  const edgeShift = Uint8Array.from([1, 0, 0, 255, 1, 0, 0, 255, 1, 0, 0, 255, 1, 0, 0, 255]);
  assert.equal(compareObjectIdImages(reference, edgeShift, width, height).silhouetteMismatches, 1);
  assert.equal(compareObjectIdImages(reference, edgeShift, width, height).interiorMismatches, 0);
  const wrongInterior = Uint8Array.from([0, 0, 0, 255, 1, 0, 0, 255, 2, 0, 0, 255, 1, 0, 0, 255]);
  assert.equal(compareObjectIdImages(reference, wrongInterior, width, height).mismatches, 1);
  assert.equal(compareObjectIdImages(reference, wrongInterior, width, height).sameIdSet, false);
  assert.throws(() => compareObjectIdImages(reference, new Uint8Array(4), width, height), /must be 4x1x4 bytes/);
});

test('syncObjectIdOrder matches objectIdOrder(groupParts) on reordered, mirrored, alpha and transmissive parts (#4364)', () => {
  const parts = [
    ...PARTS,
    part('glass', { material: { transmission: 0.9, ior: 1.5 } }),
    part('glow', { material: { alphaMode: 'add', opacity: 0.5 } }),
    part('aov-a', { material: { aov: [1, 0, 0] } }),
    part('aov-b', { material: { aov: [0, 1, 0] } }),
    part('coat', { material: { clearcoat: 0.8, clearcoatRoughness: 0.2 } }),
  ];
  assert.deepEqual(syncObjectIdOrder(parts, true), objectIdOrder(parts, groupParts, true));
  assert.deepEqual(syncObjectIdOrder(parts, false), objectIdOrder(parts, groupParts, false));
});

test('WebGPU supports built-in frame passes, objectId included (#4364)', () => {
  const camera = { eye: [0, 1, 4] };
  assert.equal(supportsWebGpuGlazeFrame({ ...camera, pass: 'objectId' }, { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ ...camera, pass: 'albedo' }, { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ ...camera, pass: 'cryptomatte' }, { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame(camera, { hdr: true }).supported, true);
});

test('the cutout alpha factor follows WebGL2: mask ignores the opacity scale, blend multiplies it', () => {
  assert.equal(idPassAlphaFactor({ material: { alphaMode: 'mask', opacity: 0.8 }, opacityScale: { value: 0.5 } }), 0.8);
  assert.equal(idPassAlphaFactor({ material: { alphaMode: 'blend', opacity: 0.8 }, opacityScale: { value: 0.5 } }), 0.4);
  assert.equal(idPassAlphaFactor({ material: { alphaMode: 'opaque', opacity: 0.2 } }), 1);
});

test('WebGPU supports vertex alpha and multiplies object ID cutout alpha by vertexColor.a (#4364)', () => {
  const verdict = supportsWebGpuGlazeScene([{ ...part('a'), geometry: { ...SHARED, vertexOpacity: new Float32Array(3) } }], { hdr: true });
  assert.equal(verdict.supported, true);
  const plainShader = createWebGpuObjectIdShader();
  assert.doesNotMatch(plainShader, /vertexAlpha/);
  const alphaShader = createWebGpuObjectIdShader({ vertexAlpha: true });
  assert.match(alphaShader, /@location\(8\) vertexColor: vec4<f32>/);
  assert.match(alphaShader, /output\.vertexAlpha = vertexColor\.a;/);
  assert.match(alphaShader, /\* input\.vertexAlpha;/);
});
