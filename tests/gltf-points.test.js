import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import * as splatsEntry from '../src/gaussian-splats.js';
import { readGltfPointClouds } from '../src/gltf-points.js';

const FLOAT = 5126;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;

function alignedBytes(typed) {
  const bytes = new Uint8Array(Math.ceil(typed.byteLength / 4) * 4);
  bytes.set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength));
  return bytes;
}

// Each part is { bytes, accessor } and lands in its own buffer view.
function buildGlb({ parts, meshes, nodes, scene = { nodes: [0] } }) {
  let offset = 0;
  const bufferViews = [];
  const accessors = parts.map(({ bytes, accessor }, index) => {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    offset += bytes.length;
    return { bufferView: index, ...accessor };
  });
  const binary = new Uint8Array(offset);
  let cursor = 0;
  for (const { bytes } of parts) {
    binary.set(bytes, cursor);
    cursor += bytes.length;
  }
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [scene], nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: offset }] });
  const jsonBytes = new TextEncoder().encode(json + ' '.repeat((4 - (json.length % 4)) % 4));
  const glb = new Uint8Array(28 + jsonBytes.length + binary.length);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.length, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);
  view.setUint32(20 + jsonBytes.length, binary.length, true);
  view.setUint32(24 + jsonBytes.length, 0x004e4942, true);
  glb.set(binary, 28 + jsonBytes.length);
  return glb.buffer;
}

const positionPart = (values, extra = {}) => ({ bytes: alignedBytes(new Float32Array(values)), accessor: { componentType: FLOAT, type: 'VEC3', count: values.length / 3, ...extra } });
const colorPart = (typed, accessor) => ({ bytes: alignedBytes(typed), accessor: { count: 2, ...accessor } });

function pointsGlb({ positionExtra, positions = [0, 0, 0, 1, 2, 3], node = {}, extraParts = [], attributes = {}, primitive = {} } = {}) {
  return buildGlb({
    parts: [positionPart(positions, positionExtra), ...extraParts],
    meshes: [{ name: 'Cloud', primitives: [{ mode: 0, attributes: { POSITION: 0, ...attributes }, ...primitive }] }],
    nodes: [{ mesh: 0, name: 'Dust', ...node }],
  });
}

test('positions come out with the node transform applied', async () => {
  const [entry] = await readGltfPointClouds(pointsGlb({ node: { translation: [10, 0, 0], scale: [2, 2, 2] } }), { radius: 0.2 });
  assert.equal(entry.name, 'Dust');
  assert.equal(entry.cloud.count, 2);
  assert.deepEqual([...entry.cloud.positions], [10, 0, 0, 12, 4, 6]);
  assert.equal(entry.cloud.radii[0], Math.fround(0.2));
  assert.deepEqual(entry.cloud.bounds.minimum, [10, 0, 0]);
});

test('a parent node transform composes with the child', async () => {
  const data = buildGlb({
    parts: [positionPart([1, 0, 0])],
    meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
    nodes: [{ translation: [0, 5, 0], children: [1] }, { mesh: 0, translation: [1, 0, 0] }],
  });
  const [entry] = await readGltfPointClouds(data);
  assert.deepEqual([...entry.cloud.positions], [2, 5, 0]);
});

test('float colours of 3 and 4 components become bytes', async () => {
  const rgb = colorPart(new Float32Array([1, 0, 0.5, 0, 1, 0]), { componentType: FLOAT, type: 'VEC3' });
  const [first] = await readGltfPointClouds(pointsGlb({ extraParts: [rgb], attributes: { COLOR_0: 1 } }));
  assert.deepEqual([...first.cloud.colors], [255, 0, 128, 255, 0, 255, 0, 255]);
  const rgba = colorPart(new Float32Array([1, 1, 1, 0.5, 0, 0, 0, 1]), { componentType: FLOAT, type: 'VEC4' });
  const [second] = await readGltfPointClouds(pointsGlb({ extraParts: [rgba], attributes: { COLOR_0: 1 } }));
  assert.deepEqual([...second.cloud.colors], [255, 255, 255, 128, 0, 0, 0, 255]);
});

test('normalized byte and short colours scale to bytes', async () => {
  const bytes = colorPart(new Uint8Array([255, 0, 51, 0, 255, 0]), { componentType: UNSIGNED_BYTE, normalized: true, type: 'VEC3' });
  const [first] = await readGltfPointClouds(pointsGlb({ extraParts: [bytes], attributes: { COLOR_0: 1 } }));
  assert.deepEqual([...first.cloud.colors], [255, 0, 51, 255, 0, 255, 0, 255]);
  const shorts = colorPart(new Uint16Array([65535, 0, 0, 0, 0, 65535]), { componentType: UNSIGNED_SHORT, normalized: true, type: 'VEC3' });
  const [second] = await readGltfPointClouds(pointsGlb({ extraParts: [shorts], attributes: { COLOR_0: 1 } }));
  assert.deepEqual([...second.cloud.colors], [255, 0, 0, 255, 0, 0, 255, 255]);
});

test('indices pick which points are kept', async () => {
  const indices = colorPart(new Uint16Array([1, 1]), { componentType: UNSIGNED_SHORT, type: 'SCALAR' });
  const [entry] = await readGltfPointClouds(pointsGlb({ extraParts: [indices], primitive: { indices: 1 } }));
  assert.deepEqual([...entry.cloud.positions], [1, 2, 3, 1, 2, 3]);
});

test('the gaussian splats entry exports the reader', () => {
  assert.equal(splatsEntry.readGltfPointClouds, readGltfPointClouds);
});

test('a file with triangles and points loads its triangles exactly as without the points', async () => {
  const triangle = positionPart([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const triangleMesh = { name: 'Tri', primitives: [{ mode: 4, attributes: { POSITION: 0 } }] };
  const withPoints = buildGlb({
    parts: [triangle, positionPart([5, 5, 5])],
    meshes: [triangleMesh, { name: 'Dust', primitives: [{ mode: 0, attributes: { POSITION: 1 } }] }],
    nodes: [{ mesh: 0 }, { mesh: 1 }],
    scene: { nodes: [0, 1] },
  });
  const trianglesOnly = buildGlb({ parts: [triangle], meshes: [triangleMesh], nodes: [{ mesh: 0 }] });
  const full = await parseGltf(withPoints);
  const reference = await parseGltf(trianglesOnly);
  assert.deepEqual(full.parts.map(part => [...part.geometry.positions]), reference.parts.map(part => [...part.geometry.positions]));
  assert.ok(full.warnings.some(warning => /POINTS/.test(warning)));
  const clouds = await readGltfPointClouds(withPoints);
  assert.equal(clouds.length, 1);
  assert.deepEqual([...clouds[0].cloud.positions], [5, 5, 5]);
  assert.deepEqual(await readGltfPointClouds(trianglesOnly), []);
});

test('a POSITION accessor of the wrong type names the fix', async () => {
  const bad = buildGlb({
    parts: [{ bytes: alignedBytes(new Float32Array([0, 0])), accessor: { componentType: FLOAT, type: 'VEC2', count: 1 } }],
    meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
  });
  await assert.rejects(readGltfPointClouds(bad), /meshes\[0\]\.primitives\[0\]\.attributes\.POSITION.*VEC2.*Fix: store POSITION as VEC3/);
});

test('an accessor that runs past its buffer view fails', async () => {
  await assert.rejects(readGltfPointClouds(pointsGlb({ positionExtra: { count: 9 } })), /exceeds|past|Fix/);
});

test('COLOR_0 with a different count than POSITION names the fix', async () => {
  const colors = colorPart(new Float32Array([1, 1, 1]), { componentType: FLOAT, type: 'VEC3', count: 1 });
  await assert.rejects(readGltfPointClouds(pointsGlb({ extraParts: [colors], attributes: { COLOR_0: 1 } })), /COLOR_0 has 1 elements but POSITION has 2.*Fix: give COLOR_0 one element per point/);
});

test('an index past the points fails by name', async () => {
  const indices = colorPart(new Uint16Array([7]), { componentType: UNSIGNED_SHORT, type: 'SCALAR', count: 1 });
  await assert.rejects(readGltfPointClouds(pointsGlb({ extraParts: [indices], primitive: { indices: 1 } })), /indices\[0\] is 7, past the 2 points.*use indices below 2/);
});

test('more points than maxPoints fails before anything is read', async () => {
  await assert.rejects(readGltfPointClouds(pointsGlb(), { maxPoints: 1 }), /more than 1 points in all.*Fix: export fewer points, or pass maxPoints/);
  await assert.rejects(readGltfPointClouds(pointsGlb(), { maxPoints: 3_000_000 }), /maxPoints must be an integer from 1 to 2000000.*Pass a count/);
  await assert.rejects(readGltfPointClouds(pointsGlb({ positionExtra: { count: 9_999_999 } })), /more than 2000000 points in all/);
});

test('a node reached twice is refused', async () => {
  const data = buildGlb({
    parts: [positionPart([0, 0, 0])],
    meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
    nodes: [{ children: [1, 1] }, { mesh: 0 }],
  });
  await assert.rejects(readGltfPointClouds(data), /nodes\[1\].*reached twice.*Fix: give every node one parent/);
});
