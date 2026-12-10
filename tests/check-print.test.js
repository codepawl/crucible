// Mesh export writes in the recipe unit (#3844), and the file it writes passes `crucible check-print` at the size the person works in.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { checkExportFormatOptions, defaultMeshExportUnit } from '../src/export-format-options.js';
import { parseStl } from '../src/import-mesh.js';

const crucibleCommand = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crucible.mjs');
const CUBE_RECIPE = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'm' }],
  nodes: [{ id: 'cube', geometry: 'box', material: 'm', scale: [0.02, 0.02, 0.02], translation: [0, 0.01, 0] }],
  camera: { eye: [0.1, 0.1, 0.1], target: [0, 0.01, 0], fov: 45 },
};

let directory;
let client;
let runtime;
let mcp;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'crucible-check-print-export-'));
  await mkdir(join(directory, 'assets'));
  runtime = createAgentRuntime({ backend: 'cpu', memory: 96, jobs: join(directory, 'jobs'), assets: join(directory, 'assets') });
  mcp = createAgentMcpServer(runtime);
  client = new Client({ name: 'check-print-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
});

after(async () => {
  await client?.close();
  await mcp?.close();
  await runtime?.close();
  await rm(directory, { recursive: true, force: true });
});

async function succeed(name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.structuredContent;
}

async function sceneWithUnit(units) {
  const recipe = units ? { ...CUBE_RECIPE, output: { width: 1920, height: 1080, units } } : CUBE_RECIPE;
  return (await succeed('scene_create', { recipe })).sessionId;
}

function widestCoordinate(stlBytes) {
  const positions = [].concat(parseStl(stlBytes)).flatMap(part => Array.from(part.geometry.positions));
  return Math.max(...positions.map(Math.abs));
}

function checkPrint(argumentList) {
  const finished = spawnSync(process.execPath, [crucibleCommand, 'check-print', ...argumentList], { encoding: 'utf8', env: { ...process.env, CRUCIBLE_NO_PROMO: '1' } });
  return { code: finished.status, out: finished.stdout, err: finished.stderr };
}

test('the default unit is the recipe unit, metres without one, and 3MF stays millimetres', () => {
  assert.equal(defaultMeshExportUnit('stl', { output: { units: 'mm' } }), 'mm');
  assert.equal(defaultMeshExportUnit('obj', { output: { width: 8, height: 8 } }), 'm');
  assert.equal(defaultMeshExportUnit('ply', {}), 'm');
  assert.equal(defaultMeshExportUnit('3mf', { output: { units: 'in' } }), 'mm');
  assert.equal(checkExportFormatOptions({ format: 'stl' }).unit, 'm');
});

test('an STL of a recipe in millimetres is written in millimetres and says so', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId: await sceneWithUnit('mm'), format: 'stl' });
  assert.equal(result.unit, 'mm');
  assert.equal(result.unitFrom, 'recipe');
  const biggest = widestCoordinate(await readFile(result.path));
  assert.ok(Math.abs(biggest - 20) < 1e-3, `a 20 mm cube standing on the floor reaches 20, got ${biggest}`);
});

test('a unit the caller passes wins over the recipe unit', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId: await sceneWithUnit('mm'), format: 'stl', unit: 'cm' });
  assert.equal(result.unit, 'cm');
  assert.equal(result.unitFrom, 'request');
  assert.ok(Math.abs(widestCoordinate(await readFile(result.path)) - 2) < 1e-3);
});

test('a recipe without a unit exports the bytes of an explicit metre export', { timeout: 300000 }, async () => {
  const sessionId = await sceneWithUnit(undefined);
  const implicit = await succeed('scene_export_glb', { sessionId, format: 'stl' });
  const explicit = await succeed('scene_export_glb', { sessionId, format: 'stl', unit: 'm' });
  assert.equal(implicit.unit, 'm');
  assert.equal(implicit.unitFrom, 'default');
  assert.equal(implicit.sha256, explicit.sha256);
});

test('3MF keeps millimetres whatever the recipe unit is', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId: await sceneWithUnit('in'), format: '3mf' });
  assert.equal(result.unit, 'mm');
});

test('the exported STL passes crucible check-print at the size the recipe works in', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId: await sceneWithUnit('mm'), format: 'stl', up: 'z' });
  const printed = checkPrint([result.path, '--unit', result.unit, '--up', result.up, '--bed', '100x100x100', '--max-overhang', '90']);
  assert.equal(printed.code, 0, printed.out + printed.err);
  assert.match(printed.out, /Size: 20 x 20 x 20 mm, fits the bed/);
  const tooSmallBed = checkPrint([result.path, '--unit', 'mm', '--up', 'z', '--bed', '10x10x10', '--max-overhang', '90']);
  assert.equal(tooSmallBed.code, 1);
  assert.match(tooSmallBed.out, /bigger than the bed/);
});
