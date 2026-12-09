import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { checkPrintability } from '../src/mesh-print-check.js';

// Corners of a box: 0-3 at the low z, 4-7 at the high z; each quad is wound to face outward.
const BOX_QUADS = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];

function boxParts([x0, y0, z0], [x1, y1, z1], { inside = false } = {}) {
  const corners = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const triangles = BOX_QUADS.flatMap(([first, second, third, fourth]) => (inside ? [[first, third, second], [first, fourth, third]] : [[first, second, third], [first, third, fourth]]));
  return { corners, triangles };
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

test('a scaled node changes the thickness', () => {
  const unscaled = checkPrintability(hollowShell(), { minWall: 0.6 });
  const doubled = checkPrintability(hollowShell(), { minWall: 0.6 }, [2, 2, 2]);
  assert.ok(unscaled.thinWalls.faces > 0);
  assert.equal(doubled.thinWalls.faces, 0);
  assert.ok(Math.abs(doubled.thinWalls.minimum - 0.8) < 0.01);
  assert.deepEqual(doubled.size, [20, 20, 20]);
});

test('a T shape overhangs, a cube does not', () => {
  const tee = geometryOf(boxParts([4, 0, 0], [6, 10, 10]), boxParts([0, 10, 0], [10, 14, 10]));
  const result = checkPrintability(tee);
  assert.equal(result.ok, false);
  assert.ok(result.overhang.faces > 0 && result.overhang.share > 0);
  assert.equal(result.overhang.samples[0].angle, 90);
  assert.equal(checkPrintability(cube()).overhang.share, 0);
  assert.equal(checkPrintability(tee, { up: '-y' }).overhang.faces > 0, true);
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
    nodes: [{ id: 'big', geometry: 'cube', material: 'blue', scale: [2, 2, 2] }],
  };
  const { sessionId } = await call(client, 'scene_create', { recipe });
  const plain = await call(client, 'mesh_inspect', { sessionId });
  assert.equal('print' in plain.meshes[0], false);
  const checked = await call(client, 'mesh_inspect', { sessionId, print: { bed: [1500, 1500, 1500] } });
  const { print, ...rest } = checked.meshes[0];
  assert.deepEqual(rest, plain.meshes[0]);
  assert.deepEqual(print.size, [2000, 2000, 2000]);
  assert.equal(print.closed, true);
  assert.equal(print.fitsBed, false);
  assert.equal(print.ok, false);
  const rejected = await client.callTool({ name: 'mesh_inspect', arguments: { sessionId, print: { minWall: -1 } } });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /print\.minWall/);
});
