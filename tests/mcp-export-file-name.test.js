// scene_export_glb with fileName (#3752): a caller-chosen bare file name inside the jobs folder, overwritten on a repeat call.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
  assert.equal(checkExportFileName('Hero_v2-final.GLB'), 'Hero_v2-final.glb');
  assert.equal(checkExportFileName('part.STL', 'stl'), 'part.stl');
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
  for (const [fileName, message] of [['../escape', /path separator/], ['a/b', /path separator/], ['..', /ends with a dot/], ['.env', /starts with a dot/], ['no spaces', /letters, digits/], ['a'.repeat(61), /limit is 64/]]) {
    const result = await call('scene_export_glb', { sessionId, fileName });
    assert.equal(result.isError, true, fileName);
    assert.match(result.content[0].text, message, fileName);
    assert.match(result.content[0].text, /Pass /, fileName);
  }
  assert.deepEqual(await readdir(join(directory, 'jobs', 'exports')), before);
});

test('a name ending in a dot, or a Windows device name, is refused', () => {
  for (const name of ['hero.', 'trail.glb.', 'trail.']) assert.throws(() => checkExportFileName(name), /ends with a dot/, name);
  for (const name of ['con', 'CON', 'Nul.glb', 'aux.v2', 'PRN', 'com1', 'LPT9.glb', 'Com5.GLB']) {
    assert.throws(() => checkExportFileName(name), /reserved device name on Windows\. Pass another file name/, name);
  }
  assert.equal(checkExportFileName('console'), 'console.glb');
  assert.equal(checkExportFileName('com10'), 'com10.glb');
});

test('the extension is written in lower case so the startup scan recognises the file', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId, fileName: 'Shout.GLB' });
  assert.equal(result.filename, 'Shout.glb');
});

test('a name that differs only in letter case from an earlier export is refused, in either order', { timeout: 300000 }, async () => {
  await succeed('scene_export_glb', { sessionId, fileName: 'casea' });
  const upper = await call('scene_export_glb', { sessionId, fileName: 'CASEA' });
  assert.equal(upper.isError, true);
  assert.match(upper.content[0].text, /differs only in letter case from the earlier export casea\.glb\. Reuse the exact name casea\.glb/);
  await succeed('scene_export_glb', { sessionId, fileName: 'CASEB' });
  const lower = await call('scene_export_glb', { sessionId, fileName: 'caseb' });
  assert.equal(lower.isError, true);
  assert.match(lower.content[0].text, /earlier export CASEB\.glb/);
  const again = await succeed('scene_export_glb', { sessionId, fileName: 'CASEB' });
  assert.equal(again.overwrote, true);
});

test('evicting an export that was already removed by hand does not fail the next export', { timeout: 300000 }, async () => {
  const exportsFolder = join(directory, 'jobs', 'exports');
  for (const name of await readdir(exportsFolder)) await rm(join(exportsFolder, name), { force: true });
  for (let index = 0; index < 10; index += 1) await succeed('scene_export_glb', { sessionId, fileName: `evict-${index}` });
  const kept = (await readdir(exportsFolder)).filter(name => name.endsWith('.glb'));
  assert.equal(kept.length, 8);
});

test('startup removes stale .partial- files, plain files only', { timeout: 300000 }, async () => {
  const jobs = join(directory, 'jobs-stale');
  const exportsFolder = join(jobs, 'exports');
  await mkdir(join(exportsFolder, '.partial-folder'), { recursive: true });
  await writeFile(join(exportsFolder, '.partial-old'), 'half');
  await writeFile(join(exportsFolder, '.other-file'), 'keep');
  const staleRuntime = createAgentRuntime({ backend: 'cpu', memory: 96, jobs });
  const staleMcp = createAgentMcpServer(staleRuntime);
  const staleClient = new Client({ name: 'stale-partial-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await staleMcp.connect(serverTransport);
  await staleClient.connect(clientTransport);
  try {
    const created = await staleClient.callTool({ name: 'scene_create', arguments: { recipe: RECIPE } }, { timeout: 120000 });
    const exported = await staleClient.callTool({ name: 'scene_export_glb', arguments: { sessionId: created.structuredContent.sessionId, fileName: 'fresh' } }, { timeout: 120000 });
    assert.equal(exported.isError, undefined, exported.content?.[0]?.text);
    assert.deepEqual((await readdir(exportsFolder)).sort(), ['.other-file', '.partial-folder', 'fresh.glb']);
  } finally {
    await staleClient.close();
    await staleMcp.close();
    await staleRuntime.close();
  }
});
