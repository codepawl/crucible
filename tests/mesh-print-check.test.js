import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { mat4 } from 'gl-matrix';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { box } from '../src/geometry.js';
import { createAgentAssetScene } from '../src/agent-asset.js';
import { createAgentScene, loadMeshBooleans } from '../src/agent-scene.js';
import { checkPrintability } from '../src/mesh-print-check.js';

await loadMeshBooleans();

// Corners of a box: 0-3 at the low z, 4-7 at the high z; each quad is wound to face outward.
const BOX_QUADS = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];

function boxParts([x0, y0, z0], [x1, y1, z1], { inside = false } = {}) {
  const corners = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const triangles = BOX_QUADS.flatMap(([first, second, third, fourth]) => (inside ? [[first, third, second], [first, fourth, third]] : [[first, second, third], [first, third, fourth]]));
  return { corners, triangles };
}

// A T-shaped profile in x and y, counter-clockwise, split into triangles, pushed out along z into one solid.
const TEE_PROFILE = [[4, 0], [6, 0], [6, 10], [10, 10], [10, 14], [0, 14], [0, 10], [4, 10]];
const TEE_PROFILE_TRIANGLES = [[0, 1, 2], [0, 2, 7], [6, 7, 5], [7, 4, 5], [7, 2, 4], [2, 3, 4]];

function teeSolid(depth = 10) {
  const count = TEE_PROFILE.length;
  const corners = [...TEE_PROFILE.map(([x, y]) => [x, y, 0]), ...TEE_PROFILE.map(([x, y]) => [x, y, depth])];
  const caps = TEE_PROFILE_TRIANGLES.flatMap(([first, second, third]) => [[first, third, second], [first + count, second + count, third + count]]);
  const sides = TEE_PROFILE.flatMap((_, from) => {
    const to = (from + 1) % count;
    return [[from, to, to + count], [from, to + count, from + count]];
  });
  return { corners, triangles: [...caps, ...sides] };
}

// Builds metre geometry from boxes given in millimetres.
function geometryOf(...parts) {
  const positions = [];
  const indices = [];
  for (const { corners, triangles } of parts) {
    const base = positions.length / 3;
    for (const corner of corners) positions.push(...corner.map(value => value / 1000));
    for (const triangle of triangles) indices.push(...triangle.map(corner => base + corner));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

const cube = () => geometryOf(boxParts([0, 0, 0], [10, 10, 10]));
const hollowBox = wall => geometryOf(boxParts([0, 0, 0], [10, 10, 10]), boxParts([wall, wall, wall], [10 - wall, 10 - wall, 10 - wall], { inside: true }));
const hollowShell = () => geometryOf(boxParts([0, 0, 0], [10, 10, 10]), boxParts([0.4, 0.4, 0.4], [9.6, 9.6, 9.6], { inside: true }));

test('a cube passes with its volume, size and a measured wall', () => {
  const result = checkPrintability(cube());
  assert.equal(result.ok, true);
  assert.equal(result.closed, true);
  assert.equal(result.volumeCm3, 1);
  assert.deepEqual(result.size, [10, 10, 10]);
  assert.equal(result.thinWalls.minimum, 10);
  assert.equal(result.overhang.faces, 0);
  assert.equal(result.fitsBed, undefined);
});

test('a 0.4 mm shell fails at the default 0.8 mm and reports the measured minimum', () => {
  const result = checkPrintability(hollowShell());
  assert.equal(result.ok, false);
  assert.ok(Math.abs(result.thinWalls.minimum - 0.4) < 0.01, `minimum ${result.thinWalls.minimum}`);
  assert.ok(result.thinWalls.faces > 0);
  assert.ok(result.thinWalls.samples.length > 0 && result.thinWalls.samples.length <= 8);
  assert.equal(checkPrintability(hollowShell(), { minWall: 0.3 }).thinWalls.faces, 0);
});

const scaling = factor => [factor, 0, 0, 0, 0, factor, 0, 0, 0, 0, factor, 0, 0, 0, 0, 1];
// Column-major turns: a quarter turn about x sends y to z and z to -y; a half turn flips y and z.
const QUARTER_TURN_ABOUT_X = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
const HALF_TURN_ABOUT_X = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];

test('a wall exactly at the limit passes', () => {
  const result = checkPrintability(hollowBox(0.8), { minWall: 0.8 });
  assert.equal(result.thinWalls.faces, 0);
  assert.equal(result.fails.includes('thinWalls'), false);
  assert.ok(checkPrintability(hollowBox(0.7), { minWall: 0.8 }).fails.includes('thinWalls'));
});

test('a part far from the world origin keeps its walls: they are measured relative to the part, not rounded at 1e7 mm', () => {
  const far = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10_000, 10_000, 10_000, 1];
  const result = checkPrintability(hollowBox(0.8), { minWall: 0.9 }, far);
  assert.ok(result.thinWalls.faces > 0, 'a 0.8 mm wall is under 0.9 mm even at 10 km');
  assert.ok(Math.abs(result.thinWalls.minimum - 0.8) < 0.01, `minimum ${result.thinWalls.minimum}`);
  assert.ok(Math.abs(result.thinWalls.samples[0].at[0] - 1e7) < 20, 'samples are reported in scene millimetres');
  assert.equal(checkPrintability(hollowBox(0.8), { minWall: 0.8 }, far).thinWalls.faces, 0);
});

test('a mesh with 260000 vertices is checked, one over the limit is refused with the limit named', () => {
  const whole = cube();
  const padded = new Float32Array(260_000 * 3);
  padded.set(whole.positions);
  const result = checkPrintability({ positions: padded, indices: whole.indices });
  assert.equal(result.closed, true);
  assert.equal(result.ok, true);
  const tooMany = new Float32Array(1_000_001 * 3);
  tooMany.set(whole.positions);
  assert.throws(() => checkPrintability({ positions: tooMany, indices: whole.indices }), /got "1000001 vertices"; expected at most 1000000 vertices/);
});

test('a wall thinner than a micrometre still reads thin: the ray starts just inside the face', () => {
  const result = checkPrintability(hollowBox(0.0005));
  assert.ok(result.thinWalls.faces > 0);
  assert.ok(result.thinWalls.minimum < 0.01, `minimum ${result.thinWalls.minimum}`);
});

test('two separate solids are oriented one by one: an inward second solid is not read inside out', () => {
  const inwardBeside = geometryOf(boxParts([0, 0, 0], [10, 10, 10]), boxParts([20, 0, 0], [24, 10, 10], { inside: true }));
  const result = checkPrintability(inwardBeside);
  assert.equal(result.closed, true);
  assert.equal(result.volumeCm3, 1.4);
  assert.equal(result.thinWalls.minimum, 4);
  assert.equal(result.overhang.faces, 0);
  assert.equal(checkPrintability(hollowShell()).volumeCm3, 0.2213, 'a cavity inside a solid keeps its winding and takes volume away');
});

test('a closed shell with no inside is not printable', () => {
  const corners = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
  const flat = geometryOf({ corners, triangles: [[0, 1, 2], [0, 2, 1]] });
  const result = checkPrintability(flat);
  assert.equal(result.closed, true);
  assert.equal(result.ok, false);
  assert.ok(result.fails.includes('volume'));
});

test('an active morph target is part of the shape that is checked', () => {
  const whole = cube();
  const morphed = { ...whole, morphTargets: [{ positions: Float32Array.from(whole.positions) }], morphTargetValues: Float32Array.of(1) };
  assert.deepEqual(checkPrintability(morphed).size, [20, 20, 20]);
  assert.deepEqual(checkPrintability({ ...morphed, morphTargetValues: Float32Array.of(0) }).size, [10, 10, 10]);
});

test('a scaled node changes the thickness', () => {
  const unscaled = checkPrintability(hollowShell(), { minWall: 0.6 });
  const doubled = checkPrintability(hollowShell(), { minWall: 0.6 }, scaling(2));
  assert.ok(unscaled.thinWalls.faces > 0);
  assert.equal(doubled.thinWalls.faces, 0);
  assert.ok(Math.abs(doubled.thinWalls.minimum - 0.8) < 0.01);
  assert.deepEqual(doubled.size, [20, 20, 20]);
});

test('a rotated node is checked as posed: extents, bed fit and overhang follow the rotation', () => {
  const slab = geometryOf(boxParts([0, 0, 0], [10, 20, 30]));
  const onItsSide = checkPrintability(slab, { bed: [10, 30, 20] }, QUARTER_TURN_ABOUT_X);
  assert.deepEqual(onItsSide.size, [10, 30, 20]);
  assert.equal(onItsSide.fitsBed, false, 'posed, the slab is 30 high and 20 deep');
  assert.equal(checkPrintability(slab, { bed: [10, 20, 30] }, QUARTER_TURN_ABOUT_X).fitsBed, true);
  const tee = geometryOf(teeSolid());
  assert.equal(checkPrintability(tee).closed, true);
  assert.ok(checkPrintability(tee).overhang.faces > 0);
  const upsideDown = checkPrintability(tee, {}, HALF_TURN_ABOUT_X);
  assert.equal(upsideDown.overhang.faces, 0);
  assert.equal(upsideDown.fails.includes('overhang'), false);
});

test('up names a scene axis: a T that stands along z overhangs for up z and not for up y', () => {
  const standing = geometryOf(boxParts([4, 0, 0], [6, 10, 10]), boxParts([0, 0, 10], [10, 10, 14]));
  assert.ok(checkPrintability(standing, { up: 'z' }).overhang.faces > 0);
  assert.equal(checkPrintability(standing, { up: 'y' }).overhang.faces > 0, false);
});

test('a cube wound inside out is judged the same as one wound outward', () => {
  const outward = cube();
  const flipped = { positions: outward.positions, indices: Uint32Array.from(outward.indices, (_, index) => outward.indices[index - (index % 3) + [0, 2, 1][index % 3]]) };
  const result = checkPrintability(flipped);
  assert.equal(result.closed, true);
  assert.equal(result.ok, true);
  assert.deepEqual(result, checkPrintability(outward));
});

test('fails names each check that failed and nothing else', () => {
  assert.deepEqual(checkPrintability(cube()).fails, []);
  assert.deepEqual(checkPrintability(cube(), { bed: [5, 5, 5] }).fails, ['bed']);
  const whole = cube();
  assert.deepEqual(checkPrintability({ positions: whole.positions, indices: whole.indices.slice(0, 30) }).fails, ['closed']);
  assert.deepEqual(checkPrintability(geometryOf(teeSolid())).fails, ['overhang']);
});

test('a T shape overhangs, a cube does not', () => {
  const tee = geometryOf(teeSolid());
  const result = checkPrintability(tee);
  assert.equal(result.ok, false);
  assert.ok(result.overhang.faces > 0 && result.overhang.share > 0);
  assert.equal(result.overhang.samples[0].angle, 90);
  assert.equal(checkPrintability(cube()).overhang.share, 0);
  assert.equal(checkPrintability(tee, { up: '-y' }).overhang.faces, 0, 'with -y up the T stands on its bar');
});

test('a mesh with a hole is not closed and not ok', () => {
  const whole = cube();
  const open = { positions: whole.positions, indices: whole.indices.slice(0, whole.indices.length - 6) };
  const result = checkPrintability(open);
  assert.equal(result.closed, false);
  assert.equal(result.ok, false);
});

test('bed fit follows the print axes: width and depth across the bed, height along up', () => {
  const slab = geometryOf(boxParts([0, 0, 0], [10, 20, 30]));
  assert.equal(checkPrintability(slab, { bed: [10, 30, 20] }).fitsBed, true);
  const tooTall = checkPrintability(slab, { bed: [10, 20, 30] });
  assert.equal(tooTall.fitsBed, false);
  assert.equal(tooTall.ok, false);
  assert.equal(checkPrintability(slab, { up: 'z', bed: [10, 20, 30] }).fitsBed, true);
});

test('bad options throw an error that names the field', () => {
  const rejects = (options, field) => assert.throws(() => checkPrintability(cube(), options), error => error.message.startsWith(field) && error.fieldPath === field);
  rejects({ minWall: 0 }, 'print.minWall');
  rejects({ minWall: '0.8' }, 'print.minWall');
  rejects({ maxOverhang: 91 }, 'print.maxOverhang');
  rejects({ up: 'w' }, 'print.up');
  rejects({ bed: [220, 220] }, 'print.bed');
  rejects({ bed: [220, 0, 250] }, 'print.bed');
  rejects({ speed: 3 }, 'print.speed');
  assert.throws(() => checkPrintability({ positions: [], indices: [] }), /mesh: got/);
});

test('the same mesh gives the same result', () => {
  assert.deepEqual(checkPrintability(hollowShell()), checkPrintability(hollowShell()));
});

// A 40 mm ball of rings x segments quads, wound outward.
function ballGeometry(rings, segments) {
  const positions = [];
  const indices = [];
  for (let ring = 0; ring <= rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const polar = Math.PI * ring / rings;
      const azimuth = 2 * Math.PI * segment / segments;
      positions.push(0.02 * Math.sin(polar) * Math.cos(azimuth), 0.02 * Math.cos(polar), 0.02 * Math.sin(polar) * Math.sin(azimuth));
    }
  }
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const upperStart = ring * segments + segment;
      const upperEnd = ring * segments + (segment + 1) % segments;
      const lowerStart = (ring + 1) * segments + segment;
      const lowerEnd = (ring + 1) * segments + (segment + 1) % segments;
      if (ring > 0) indices.push(upperStart, lowerStart, upperEnd);
      if (ring < rings - 1) indices.push(upperEnd, lowerStart, lowerEnd);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

test('a mesh over 20000 faces is measured on an even sample and says so, with the same result each time', () => {
  const ball = ballGeometry(120, 120);
  const result = checkPrintability(ball);
  assert.equal(result.sampled, true);
  assert.equal(result.closed, true);
  assert.ok(Math.abs(result.thinWalls.minimum - 40) < 0.1);
  assert.ok(result.overhang.share > 0.1);
  assert.deepEqual(checkPrintability(ball), result);
  assert.equal(checkPrintability(cube()).sampled, undefined);
});

test('an imported part is checked as posed by its matrix', async () => {
  const inspect = async matrix => {
    const part = { name: 'Crate', geometry: box(0, 1), matrix, material: { color: [1, 1, 1], metallic: 0, roughness: 1 } };
    const asset = await parseGltf(exportGlb([part]));
    const scene = createAgentAssetScene(asset, { format: 'crucible.asset', schemaVersion: 1, assetId: 'ab'.repeat(32) });
    const { print } = scene.inspectMeshes({ geometries: ['mesh-0'], print: {} }).meshes[0];
    asset.dispose();
    return print;
  };
  const plain = await inspect(mat4.create());
  assert.equal(plain.closed, true);
  assert.deepEqual(plain.size, [1000, 1000, 1000]);
  const doubled = await inspect(mat4.fromScaling(mat4.create(), [2, 1, 1]));
  assert.deepEqual(doubled.size, [2000, 1000, 1000]);
  const turned = await inspect(mat4.fromRotationTranslationScale(mat4.create(), [Math.SQRT1_2, 0, 0, Math.SQRT1_2], [0, 0, 0], [2, 1, 3]));
  assert.deepEqual(turned.size, [2000, 3000, 1000]);
  assert.equal('node' in plain, false);
});

const doublingTrack = id => ({ kind: 'node', id, property: 'scale', keyframes: [{ time: 0, value: [1, 1, 1] }, { time: 1, value: [2, 2, 2] }] });

test('after a motion seek the print check sees the node as drawn, not as authored', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'a', geometry: 'cube', material: 'blue' }],
    motion: { duration: 1, tracks: [doublingTrack('a')] },
  });
  const sizeAt = time => {
    scene.sampleMotion(time);
    return scene.inspectMeshes({ print: { bed: [1500, 1500, 1500] } }).meshes[0].print;
  };
  assert.deepEqual(sizeAt(null).size, [1000, 1000, 1000]);
  const doubled = sizeAt(1);
  assert.deepEqual(doubled.size, [2000, 2000, 2000]);
  assert.equal(doubled.fitsBed, false);
});

test('after a motion seek an imported part is checked as drawn', async () => {
  const part = { name: 'Crate', geometry: box(0, 1), matrix: mat4.create(), material: { color: [1, 1, 1], metallic: 0, roughness: 1 } };
  const asset = await parseGltf(exportGlb([part]));
  try {
    const hierarchy = createAgentAssetScene(asset, { format: 'crucible.asset', schemaVersion: 1, assetId: 'ab'.repeat(32) }).inspect({ kind: 'hierarchy' });
    const nodeId = hierarchy.nodes[0].id;
    const scene = createAgentAssetScene(asset, { format: 'crucible.asset', schemaVersion: 1, assetId: 'ab'.repeat(32), motion: { duration: 1, tracks: [doublingTrack(nodeId)] } });
    scene.sampleMotion(1);
    assert.deepEqual(scene.inspectMeshes({ geometries: ['mesh-0'], print: {} }).meshes[0].print.size, [2000, 2000, 2000]);
  } finally { asset.dispose(); }
});

const directories = [];
let connection;
async function connect() {
  if (connection) return connection;
  const directory = await mkdtemp(join(tmpdir(), 'crucible-print-check-'));
  directories.push(directory);
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'print-check-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  connection = { client, close: async () => { await client.close(); await mcp.close(); await runtime.close(); } };
  return connection;
}
after(async () => {
  if (connection) await connection.close();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function call(client, name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

test('mesh_inspect adds a print block only when print is given, at the node scale', async () => {
  const { client } = await connect();
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'big', geometry: 'cube', material: 'blue', scale: [2, 2, 2] }, { id: 'small', geometry: 'cube', material: 'blue', translation: [5, 0, 0] }],
  };
  const { sessionId } = await call(client, 'scene_create', { recipe });
  const plain = await call(client, 'mesh_inspect', { sessionId });
  assert.equal('print' in plain.meshes[0], false);
  const checked = await call(client, 'mesh_inspect', { sessionId, print: { bed: [1500, 1500, 1500] } });
  const { print, ...rest } = checked.meshes[0];
  assert.deepEqual(rest, plain.meshes[0]);
  assert.deepEqual(print.size, [2000, 2000, 2000]);
  assert.equal(print.node, 'big');
  assert.equal(print.sharedBy, 2);
  assert.equal(print.closed, true);
  assert.equal(print.fitsBed, false);
  assert.equal(print.ok, false);
  const rejected = await client.callTool({ name: 'mesh_inspect', arguments: { sessionId, print: { minWall: -1 } } });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /print\.minWall/);
});
