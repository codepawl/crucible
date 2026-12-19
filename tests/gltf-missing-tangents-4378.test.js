import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGltf } from '../src/gltf.js';
import { createAgentScene } from '../src/agent-scene.js';
import { loadAllAgentSceneModules } from '../src/agent-scene-modules.js';
import { assetCopyKey } from '../src/agent-scene-assets.js';
import { validateGeometryTangents } from '../src/tangent-encoding.js';
import { describeGeometryOwner } from '../src/renderer.js';

// Issue #4378: a GLB whose material has a normalTexture and whose primitives carry POSITION, NORMAL and TEXCOORD_0 but no
// TANGENT failed scene_create with "Geometry tangents must be a Float32Array ...". The loader generates the tangents; this
// drives the same path scene_create takes for a placed catalog asset and checks what reaches the renderer.

const ASSET_ID = 'ab'.repeat(32);
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4AWI6k2b8H4SZGKAAAAAA//8VS4tGAAAABklEQVQDAEBuBM3uhq5wAAAAAElFTkSuQmCC', 'base64');

/** Stands in for the browser image decoder, which Node does not have. */
async function withImageDecoder(run) {
  const previousBitmap = globalThis.createImageBitmap;
  const previousSelf = globalThis.self;
  globalThis.self = globalThis;
  globalThis.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
  try {
    return await run();
  } finally {
    if (previousBitmap) globalThis.createImageBitmap = previousBitmap;
    else delete globalThis.createImageBitmap;
    if (previousSelf) globalThis.self = previousSelf;
    else delete globalThis.self;
  }
}

/** A quad through four corners (counter-clockwise seen from the side `normal` points to), with UVs, as glTF vertex data. */
function quad(corners, normal) {
  return {
    positions: new Float32Array(corners.flat()),
    normals: new Float32Array([...normal, ...normal, ...normal, ...normal]),
    uvs: new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
}

/** An upward-facing square of `size` metres at `height`. */
function square(size, height) {
  const half = size / 2;
  return quad([[-half, height, -half], [-half, height, half], [half, height, half], [half, height, -half]], [0, 1, 0]);
}

/** A closed 4 x 3 x 4 m room: floor, ceiling and four walls facing in, every face its own normal-mapped part. */
function room() {
  const [x, y, z] = [2, 3, 2];
  return [
    square(4, 0),
    quad([[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]], [0, -1, 0]),
    quad([[-x, 0, -z], [x, 0, -z], [x, y, -z], [-x, y, -z]], [0, 0, 1]),
    quad([[x, 0, z], [-x, 0, z], [-x, y, z], [x, y, z]], [0, 0, -1]),
    quad([[-x, 0, z], [-x, 0, -z], [-x, y, -z], [-x, y, z]], [1, 0, 0]),
    quad([[x, 0, -z], [x, 0, z], [x, y, z], [x, y, -z]], [-1, 0, 0]),
  ];
}

/** A GLB with one mesh node per square, every primitive POSITION + NORMAL + TEXCOORD_0 (no TANGENT) and a normal-mapped material. */
function glbWithoutTangents(squares) {
  const document = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: squares.map((_, index) => index) }],
    nodes: squares.map((_, index) => ({ name: `Panel${index}`, mesh: index })),
    meshes: [],
    materials: [{ name: 'Brick', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.4, 0.3, 1] }, normalTexture: { index: 0 } }],
    textures: [{ source: 0 }], images: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }],
  };
  const chunks = [];
  let length = 0;
  function appendView(bytes) {
    document.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength });
    chunks.push([length, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)]);
    length += Math.ceil(bytes.byteLength / 4) * 4;
    return document.bufferViews.length - 1;
  }
  function append(data, componentType, type, size) {
    document.accessors.push({ bufferView: appendView(data), componentType, count: data.length / size, type });
    return document.accessors.length - 1;
  }
  document.images.push({ bufferView: appendView(PNG_BYTES), mimeType: 'image/png' });
  for (const { positions, normals, uvs, indices } of squares) {
    const attributes = { POSITION: append(positions, FLOAT, 'VEC3', 3), NORMAL: append(normals, FLOAT, 'VEC3', 3), TEXCOORD_0: append(uvs, FLOAT, 'VEC2', 2) };
    const axis = slot => positions.filter((_, index) => index % 3 === slot);
    document.accessors[attributes.POSITION].min = [0, 1, 2].map(slot => Math.min(...axis(slot)));
    document.accessors[attributes.POSITION].max = [0, 1, 2].map(slot => Math.max(...axis(slot)));
    document.meshes.push({ primitives: [{ attributes, indices: append(indices, UNSIGNED_SHORT, 'SCALAR', 1), material: 0 }] });
  }
  document.buffers[0].byteLength = length;
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = new ArrayBuffer(28 + jsonLength + length);
  const header = new DataView(glb);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, glb.byteLength, true);
  header.setUint32(12, jsonLength, true);
  header.setUint32(16, 0x4e4f534a, true);
  const bytes = new Uint8Array(glb);
  bytes.fill(32, 20, 20 + jsonLength);
  bytes.set(json, 20);
  header.setUint32(20 + jsonLength, length, true);
  header.setUint32(24 + jsonLength, 0x004e4942, true);
  for (const [start, chunk] of chunks) bytes.set(chunk, 28 + jsonLength + start);
  return glb;
}

function recipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [], materials: [],
    nodes: [{ id: 'wall', asset: { id: ASSET_ID } }],
  };
}

async function sceneOf(squares) {
  return withImageDecoder(async () => {
    const assets = new Map([[assetCopyKey(ASSET_ID, 0), await parseGltf(glbWithoutTangents(squares))]]);
    const source = recipe();
    // The MCP preview page loads every scene module, so a closed room gets the floor sky trace as it does in scene_create.
    await loadAllAgentSceneModules();
    return createAgentScene(source, {}, { assets });
  });
}

function assertDrawableTangents(scene) {
  const normalMapped = scene.parts.filter(part => part.material?.normalMap);
  assert.ok(normalMapped.length, 'the placed asset keeps its normal map');
  for (const part of normalMapped) {
    const { tangents, positions } = part.geometry;
    if (tangents === undefined) continue;
    assert.ok(tangents instanceof Float32Array, `${part.name} tangents are a Float32Array`);
    assert.equal(tangents.length, positions.length / 3 * 4, `${part.name} has four tangent values per vertex`);
    assert.doesNotThrow(() => validateGeometryTangents(tangents, positions.length / 3));
  }
}

test('a tangent error names the part and material, what it found and how to fix it (#4378)', () => {
  const owner = describeGeometryOwner({ name: 'wall/0' }, { name: 'Brick' });
  assert.equal(owner, 'part "wall/0" (material "Brick")');
  assert.equal(describeGeometryOwner(null, { name: 'Brick' }), 'material "Brick"');
  assert.equal(describeGeometryOwner(null, {}), '');
  assert.throws(() => validateGeometryTangents(new Float32Array(16), 2113, owner), error => {
    assert.match(error.message, /^Geometry tangents of part "wall\/0" \(material "Brick"\) must be a Float32Array/);
    assert.match(error.message, /for each of the 2113 vertices; got 16 values, which fit 4 vertices\./);
    assert.match(error.message, /regenerate them for the new vertices, or drop geometry\.tangents/);
    return true;
  });
  assert.throws(() => validateGeometryTangents([1, 0, 0, 1], 1), /got a plain array/);
});

test('a normal-mapped GLB without TANGENT places with generated tangents (#4378)', async () => {
  const scene = await sceneOf([square(2, 0)]);
  const part = scene.parts.find(entry => entry.material?.normalMap);
  assert.ok(part.geometry.tangents instanceof Float32Array);
  assert.equal(part.geometry.tangents.length, part.geometry.positions.length / 3 * 4);
  assertDrawableTangents(scene);
});

test('a normal-mapped panel cut by the flush pass keeps tangents that fit its vertices (#4378)', async () => {
  const scene = await sceneOf([square(2, 0), square(0.5, 0.0005)]);
  assertDrawableTangents(scene);
});

test('a normal-mapped room cut by the floor sky trace keeps tangents that fit its vertices (#4378)', async () => {
  const assetParts = (await withImageDecoder(() => parseGltf(glbWithoutTangents(room())))).parts;
  const scene = await sceneOf(room());
  const floor = scene.parts.find(part => part.name === 'wall/0');
  const source = assetParts[0].geometry;
  assert.ok(floor.geometry.skyVisibility, 'the floor sky trace ran on the room');
  assert.ok(floor.geometry.positions.length > source.positions.length, 'the trace cut the floor into more vertices');
  assert.equal(floor.geometry.tangents.length, floor.geometry.positions.length / 3 * 4);
  for (let vertex = 0; vertex < floor.geometry.tangents.length / 4; vertex++) {
    // Every vertex of the flat floor keeps the floor's unit tangent along +x (u grows with x) and its handedness.
    assert.deepEqual(Array.from(floor.geometry.tangents.subarray(vertex * 4, vertex * 4 + 4)).map(value => Math.round(value * 1e4) / 1e4), Array.from(source.tangents.subarray(0, 4)).map(value => Math.round(value * 1e4) / 1e4));
  }
  assertDrawableTangents(scene);
});
