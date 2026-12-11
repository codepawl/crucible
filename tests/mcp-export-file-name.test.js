// scene_export_glb with fileName (#3752): a caller-chosen bare file name inside the jobs folder, overwritten on a repeat call.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { checkExportFileName } from '../src/export-format-options.js';

const RECIPE = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'm' }],
  nodes: [{ id: 'cube', geometry: 'box', material: 'm' }],
  camera: { eye: [4, 3, 5], target: [0, 0, 0], fov: 45 },
};

let directory;
let client;
let runtime;
let mcp;
let sessionId;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'crucible-export-file-name-'));
  runtime = createAgentRuntime({ backend: 'cpu', memory: 96, jobs: join(directory, 'jobs') });
  mcp = createAgentMcpServer(runtime);
  client = new Client({ name: 'export-file-name-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  sessionId = (await succeed('scene_create', { recipe: RECIPE })).sessionId;
});

after(async () => {
  await client?.close();
  await mcp?.close();
  await runtime?.close();
  await rm(directory, { recursive: true, force: true });
});

async function call(name, argumentsValue) {
  return client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
}

async function succeed(name, argumentsValue) {
  const result = await call(name, argumentsValue);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.structuredContent;
}

test('fileName checks keep the name bare, inside the folder, and give it the format extension', () => {
  assert.equal(checkExportFileName('hero'), 'hero.glb');
  assert.equal(checkExportFileName('hero.glb'), 'hero.glb');
  assert.equal(checkExportFileName('Hero_v2-final.GLB'), 'Hero_v2-final.GLB');
  assert.equal(checkExportFileName('part.v2', 'stl'), 'part.v2.stl');
  assert.equal(checkExportFileName('a'.repeat(60)), `${'a'.repeat(60)}.glb`);
  const refused = [
    ['sub/hero.glb', /path separator or drive letter/],
    ['sub\\hero.glb', /path separator or drive letter/],
    ['/etc/hero', /path separator or drive letter/],
    ['C:hero', /path separator or drive letter/],
    ['..hero', /starts with a dot or holds "\.\."/],
    ['a..b', /starts with a dot or holds "\.\."/],
    ['.hidden', /starts with a dot or holds "\.\."/],
    ['bad name', /letters, digits/],
    ['bad\u0000name', /letters, digits/],
    ['bad\nname', /letters, digits/],
    ['café', /letters, digits/],
    ['-dash', /letters, digits/],
    ['a'.repeat(61), /65 characters with its \.glb extension; the limit is 64/],
    ['', /non-empty string/],
  ];
  for (const [name, message] of refused) assert.throws(() => checkExportFileName(name), message, JSON.stringify(name));
});

test('a named export is written under that name, and the same name overwrites it and says so', { timeout: 300000 }, async () => {
  const first = await succeed('scene_export_glb', { sessionId, fileName: 'round-trip' });
  assert.equal(first.filename, 'round-trip.glb');
  assert.equal(first.overwrote, false);
  assert.equal(first.path, join(directory, 'jobs', 'exports', 'round-trip.glb'));
  assert.equal((await readFile(first.path)).length, first.bytes);
  const keptAfterFirst = first.keptExports;

  await writeFile(first.path, 'stale');
  const second = await succeed('scene_export_glb', { sessionId, fileName: 'round-trip.glb' });
  assert.equal(second.path, first.path);
  assert.equal(second.overwrote, true);
  assert.equal(second.keptExports, keptAfterFirst);
  assert.equal((await readFile(second.path)).length, second.bytes);
  const names = await readdir(dirname(second.path));
  assert.deepEqual(names.filter(name => name.startsWith('.partial-')), []);
});

test('a mesh format gets its own extension on the chosen name', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId, format: 'stl', fileName: 'cube' });
  assert.equal(result.filename, 'cube.stl');
  assert.equal(result.overwrote, false);
});

test('without fileName the name is server-chosen and the result has no overwrote field', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId });
  assert.match(result.filename, /^[0-9a-f-]{36}\.glb$/);
  assert.equal('overwrote' in result, false);
});

test('a bad fileName is refused through the server with what to pass, and writes nothing', { timeout: 300000 }, async () => {
  const before = await readdir(join(directory, 'jobs', 'exports'));
  for (const [fileName, message] of [['../escape', /path separator/], ['a/b', /path separator/], ['..', /starts with a dot/], ['.env', /starts with a dot/], ['no spaces', /letters, digits/], ['a'.repeat(61), /limit is 64/]]) {
    const result = await call('scene_export_glb', { sessionId, fileName });
    assert.equal(result.isError, true, fileName);
    assert.match(result.content[0].text, message, fileName);
    assert.match(result.content[0].text, /Pass /, fileName);
  }
  assert.deepEqual(await readdir(join(directory, 'jobs', 'exports')), before);
});
