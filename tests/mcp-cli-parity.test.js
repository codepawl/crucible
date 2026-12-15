import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { usageText } from '../bin/crucible.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { checkedAssetMeshPath, convertAssetMeshFile, inspectAssetMeshFile } from '../scripts/mcp-mesh-files.mjs';
import { packIndexHtml, packRuntimeModuleNames, writePackWebBuild } from '../scripts/web-pack-export.mjs';
import { export3mf } from '../src/export-3mf.js';
import { exportObj, exportPly, exportStl } from '../src/export-mesh.js';
import { exportGlb } from '../src/export.js';
import { box } from '../src/geometry.js';
import { parseObj, parsePly, parseStl } from '../src/import-mesh.js';
import { compileRecipeToPack } from '../src/scene-pack-core.js';
import { decodePack } from '../src/scene-pack-format.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const PLAIN_MATERIAL = { color: [0.7, 0.7, 0.7], roughness: 0.6, metallic: 0 };

function boxPart(width = 1, height = 1, depth = 1, name = 'cube') {
  const matrix = [width, 0, 0, 0, 0, height, 0, 0, 0, 0, depth, 0, 0, 0, 0, 1];
  return { name, geometry: box(0), matrix, material: PLAIN_MATERIAL };
}

function openQuadObj() {
  return [
    'v 0 0 0',
    'v 20 0 0',
    'v 20 20 0',
    'v 0 20 0',
    'f 1 2 3',
    'f 1 3 4',
  ].join('\n');
}

function embeddedGltfJson() {
  const part = boxPart(1, 1, 1, 'embedded_box');
  const positions = part.geometry.positions;
  const indices = part.geometry.indices;
  const positionBytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const indexBytes = Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength);
  const combined = Buffer.concat([positionBytes, indexBytes]);
  const uri = `data:application/octet-stream;base64,${combined.toString('base64')}`;
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'EmbeddedCube', mesh: 0 }],
    meshes: [{ name: 'EmbeddedMesh', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ uri, byteLength: combined.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.byteLength },
      { buffer: 0, byteOffset: positionBytes.byteLength, byteLength: indexBytes.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  });
}

async function createTempFolders(context) {
  const root = await mkdtemp(join(tmpdir(), 'crucible-3944-'));
  const assets = join(root, 'assets');
  const jobs = join(root, 'jobs');
  const outside = join(root, 'outside');
  await mkdir(assets, { recursive: true });
  await mkdir(jobs, { recursive: true });
  await mkdir(outside, { recursive: true });
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, assets, jobs, outside };
}

async function connectServer(context, runtime) {
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'crucible-3944-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

test('checkedAssetMeshPath rejects URLs, absolute paths, drive letters, backslashes, NUL bytes and traversal', () => {
  assert.equal(checkedAssetMeshPath('part.stl'), 'part.stl');
  assert.equal(checkedAssetMeshPath('./models/part.obj'), 'models/part.obj');
  for (const bad of [
    '',
    '../secret.obj',
    'sub/../../secret.obj',
    '/etc/passwd.obj',
    '\\windows\\part.stl',
    'sub\\part.stl',
    'C:/models/part.stl',
    'https://example.com/model.glb',
    'http://127.0.0.1/model.obj',
    'file:///tmp/model.stl',
    'data:application/octet-stream;base64,AAAA',
    'models//part.obj',
    'models/./part.obj',
    'part.obj\0.stl',
    'a'.repeat(257),
  ]) {
    assert.throws(() => checkedAssetMeshPath(bad), /outside|relative path/, `expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('mesh_inspect reads OBJ, STL, PLY, GLB and embedded glTF files strictly inside --assets and runs 3D print checks', async context => {
  const { assets, outside } = await createTempFolders(context);
  const cube20mm = boxPart(0.02, 0.02, 0.02, 'cube20');
  await mkdir(join(assets, 'sub'), { recursive: true });
  await writeFile(join(assets, 'cube.obj'), exportObj([boxPart(1, 2, 3, 'crate')], { mtlFilename: null }).obj);
  await writeFile(join(assets, 'cube20.stl'), Buffer.from(exportStl([cube20mm], { unit: 'mm', up: 'y' })));
  await writeFile(join(assets, 'cube20-zup.stl'), Buffer.from(exportStl([cube20mm], { unit: 'mm', up: 'z' })));
  await writeFile(join(assets, 'sub', 'cube.ply'), Buffer.from(exportPly([boxPart(1, 1, 1, 'plybox')], { unit: 'm', up: 'y' })));
  await writeFile(join(assets, 'box.glb'), Buffer.from(exportGlb([boxPart(0.02, 0.02, 0.02, 'glbbox')])));
  await writeFile(join(assets, 'embedded.gltf'), embeddedGltfJson());
  await writeFile(join(assets, 'open.obj'), openQuadObj());
  await writeFile(join(assets, 'model.3mf'), Buffer.from(export3mf([cube20mm])));
  await writeFile(join(assets, 'external.gltf'), JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: '../outside/secret.bin', byteLength: 4 }],
  }));
  await writeFile(join(outside, 'secret.obj'), exportObj([boxPart()], { mtlFilename: null }).obj);
  await symlink(join(outside, 'secret.obj'), join(assets, 'link-outside.obj'));
  await symlink(outside, join(assets, 'link-dir'));

  const objReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'cube.obj' });
  assert.equal(objReport.file, 'cube.obj');
  assert.equal(objReport.ok, true);
  assert.equal(objReport.errors, 0);
  assert.equal(objReport.warnings, 0);
  assert.deepEqual(objReport.values.size, [1, 2, 3]);
  assert.equal(objReport.objects.length, 1);

  const plyReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'sub/cube.ply' });
  assert.equal(plyReport.file, 'sub/cube.ply');
  assert.equal(plyReport.ok, true);
  assert.equal(plyReport.values.faces, 6);
  assert.equal(plyReport.values.quads, 6);

  const glbReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'box.glb', print: { bed: [100, 100, 100] } });
  assert.equal(glbReport.ok, true);
  assert.equal(glbReport.print.ok, true);
  assert.equal(glbReport.print.unit, 'm');
  assert.equal(glbReport.print.fitsBed, true);
  assert.deepEqual(glbReport.print.size, [20, 20, 20]);

  const gltfReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'embedded.gltf' });
  assert.equal(gltfReport.ok, true);
  assert.equal(gltfReport.values.faces, 6);
  assert.equal(gltfReport.values.quads, 6);

  // STL print check defaults to mm (matching `crucible check-print`), so a 20x20x20 mm STL passes a 220x220x250 bed.
  const stlPrint = await inspectAssetMeshFile({
    assetRoot: assets,
    file: 'cube20.stl',
    print: { minWall: 1.0, maxOverhang: 45, bed: [220, 220, 250] },
  });
  assert.equal(stlPrint.ok, true);
  assert.equal(stlPrint.print.ok, true);
  assert.equal(stlPrint.print.closed, true);
  assert.equal(stlPrint.print.fitsBed, true);
  assert.equal(stlPrint.print.unit, 'mm');
  assert.deepEqual(stlPrint.print.size, [20, 20, 20]);
  assert.equal(stlPrint.print.volumeCm3, 8);

  const zUpPrint = await inspectAssetMeshFile({
    assetRoot: assets,
    file: 'cube20-zup.stl',
    unit: 'mm',
    up: 'z',
    print: { bed: [10, 10, 10] },
  });
  assert.equal(zUpPrint.print.ok, false);
  assert.equal(zUpPrint.print.fileUp, 'z');
  assert.equal(zUpPrint.print.fitsBed, false);
  assert.ok(zUpPrint.print.fails.includes('bed'));

  const openPrint = await inspectAssetMeshFile({ assetRoot: assets, file: 'open.obj', print: {} });
  assert.ok(openPrint.warnings > 0);
  assert.equal(openPrint.print.ok, false);
  assert.equal(openPrint.print.closed, false);
  assert.ok(openPrint.print.fails.includes('closed'));

  // Security & validation checks:
  await assert.rejects(inspectAssetMeshFile({ assetRoot: undefined, file: 'cube.obj' }), /--assets/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: '../outside/secret.obj' }), /outside/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'https://evil.example/a.glb' }), /outside/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: join(outside, 'secret.obj') }), /outside/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'link-outside.obj' }), /regular files|symbolic links/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'link-dir/secret.obj' }), /outside|symbolic links/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'sub' }), /regular files/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'external.gltf' }), /outside file/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'model.3mf' }), /3MF input is not supported/);
  await assert.rejects(inspectAssetMeshFile({ assetRoot: assets, file: 'box.glb', unit: 'mm' }), /do not apply to GLB/);
});

test('mesh_inspect via MCP works with file even while another scene session is active and rejects mixing file with sessionId', async context => {
  const { assets } = await createTempFolders(context);
  await writeFile(join(assets, 'part.stl'), Buffer.from(exportStl([boxPart(0.02, 0.02, 0.02)], { unit: 'mm', up: 'y' })));
  const runtime = createAgentRuntime({ assets, backend: 'cpu' });
  const activeSession = randomUUID();
  const proxyRuntime = {
    ...runtime,
    activeSessionId: () => activeSession,
  };
  const client = await connectServer(context, proxyRuntime);
  context.after(() => runtime.close());

  const inspected = await client.callTool({ name: 'mesh_inspect', arguments: { file: 'part.stl', print: { bed: [50, 50, 50] } } });
  assert.equal(inspected.isError, undefined, inspected.content[0]?.text);
  const body = JSON.parse(inspected.content[0].text);
  assert.equal(body.file, 'part.stl');
  assert.equal(body.ok, true);
  assert.equal(body.print.ok, true);
  assert.equal(body.print.fitsBed, true);

  const mixed = await client.callTool({ name: 'mesh_inspect', arguments: { sessionId: activeSession, file: 'part.stl' } });
  assert.equal(mixed.isError, true);
  assert.match(mixed.content[0].text, /not both/);

  const badUnit = await client.callTool({ name: 'mesh_inspect', arguments: { sessionId: activeSession, unit: 'mm' } });
  assert.equal(badUnit.isError, true);
  assert.match(badUnit.content[0].text, /apply only when inspecting a mesh file/);
});

test('mesh_convert converts between OBJ, STL, PLY, 3MF and GLB into --jobs/exports with unit/up conversion and strict bounds', async context => {
  const { assets, jobs, outside } = await createTempFolders(context);
  await writeFile(join(assets, 'box.obj'), exportObj([boxPart(1, 2, 3, 'box')], { mtlFilename: null }).obj);
  await writeFile(join(assets, 'mm-zup.stl'), Buffer.from(exportStl([boxPart(0.01, 0.02, 0.03, 'mmbox')], { unit: 'mm', up: 'z' })));
  await writeFile(join(assets, 'shape.ply'), Buffer.from(exportPly([boxPart(1, 1, 1, 'ply')], { unit: 'm', up: 'y' })));
  await writeFile(join(assets, 'model.glb'), Buffer.from(exportGlb([boxPart(0.02, 0.02, 0.02, 'glb')])));
  await writeFile(join(assets, 'bad.3mf'), Buffer.from(export3mf([boxPart(0.02, 0.02, 0.02)])));
  await writeFile(join(outside, 'secret.obj'), exportObj([boxPart()], { mtlFilename: null }).obj);
  await symlink(join(outside, 'secret.obj'), join(assets, 'escape.obj'));

  const runtime = createAgentRuntime({ assets, jobs, backend: 'cpu' });
  const client = await connectServer(context, runtime);
  const realJobsExports = join(await realpath(jobs), 'exports');

  try {
    // 1) OBJ (m, Y-up) -> STL (mm, Z-up) with bare fileName
    const stlCall = await client.callTool({
      name: 'mesh_convert',
      arguments: { file: 'box.obj', format: 'stl', unit: 'mm', up: 'z', fileName: 'print-box' },
    });
    assert.equal(stlCall.isError, undefined, stlCall.content[0]?.text);
    const stlResult = JSON.parse(stlCall.content[0].text);
    assert.equal(stlResult.file, 'box.obj');
    assert.equal(stlResult.format, 'stl');
    assert.equal(stlResult.filename, 'print-box.stl');
    assert.equal(stlResult.unit, 'mm');
    assert.equal(stlResult.up, 'z');
    assert.equal(stlResult.triangles, 12);
    assert.deepEqual(stlResult.size, [1000, 3000, 2000]);
    assert.ok(stlResult.path.startsWith(realJobsExports));
    const stlParsed = parseStl(await readFile(stlResult.path), { unit: 'mm', up: 'z' });
    assert.equal(stlParsed[0].geometry.indices.length / 3, 12);

    // 2) STL (mm, Z-up) -> OBJ (m, Y-up)
    const objCall = await client.callTool({
      name: 'mesh_convert',
      arguments: { file: 'mm-zup.stl', format: 'obj', fromUnit: 'mm', fromUp: 'z', unit: 'm', up: 'y' },
    });
    assert.equal(objCall.isError, undefined, objCall.content[0]?.text);
    const objResult = JSON.parse(objCall.content[0].text);
    assert.equal(objResult.format, 'obj');
    assert.deepEqual(objResult.size, [0.01, 0.02, 0.03]);
    const objParsed = parseObj(await readFile(objResult.path));
    assert.equal(objParsed[0].geometry.indices.length / 3, 12);

    // 3) PLY -> GLB (m, Y-up)
    const glbCall = await client.callTool({ name: 'mesh_convert', arguments: { file: 'shape.ply', format: 'glb' } });
    assert.equal(glbCall.isError, undefined, glbCall.content[0]?.text);
    const glbResult = JSON.parse(glbCall.content[0].text);
    assert.equal(glbResult.format, 'glb');
    assert.equal(glbResult.unit, 'm');
    assert.equal(glbResult.up, 'y');
    const glbBytes = await readFile(glbResult.path);
    assert.equal(glbBytes.subarray(0, 4).toString('latin1'), 'glTF');

    // 4) OBJ -> 3MF (mm, Z-up)
    const threeMfCall = await client.callTool({ name: 'mesh_convert', arguments: { file: 'box.obj', format: '3mf' } });
    assert.equal(threeMfCall.isError, undefined, threeMfCall.content[0]?.text);
    const threeMfResult = JSON.parse(threeMfCall.content[0].text);
    assert.equal(threeMfResult.format, '3mf');
    assert.equal(threeMfResult.unit, 'mm');
    assert.equal(threeMfResult.up, 'z');
    const threeMfBytes = await readFile(threeMfResult.path);
    assert.equal(threeMfBytes.subarray(0, 2).toString('latin1'), 'PK');

    // 5) GLB -> PLY
    const plyCall = await client.callTool({ name: 'mesh_convert', arguments: { file: 'model.glb', format: 'ply', unit: 'mm' } });
    assert.equal(plyCall.isError, undefined, plyCall.content[0]?.text);
    const plyResult = JSON.parse(plyCall.content[0].text);
    assert.equal(plyResult.format, 'ply');
    assert.deepEqual(plyResult.size, [20, 20, 20]);
    const plyParsed = parsePly(await readFile(plyResult.path), { unit: 'mm' });
    assert.equal(plyParsed[0].geometry.indices.length / 3, 12);

    // Security & validation rejections:
    for (const [args, pattern] of [
      [{ file: '../outside/secret.obj', format: 'stl' }, /outside/],
      [{ file: 'https://example.com/a.obj', format: 'stl' }, /outside/],
      [{ file: 'escape.obj', format: 'stl' }, /regular files|symbolic links/],
      [{ file: 'box.obj', format: 'stl', fileName: '../escape.stl' }, /path separator/],
      [{ file: 'box.obj', format: 'stl', fileName: 'CON.stl' }, /reserved/],
      [{ file: 'box.obj', format: '3mf', unit: 'm' }, /do not apply to format 3mf/],
      [{ file: 'box.obj', format: 'glb', up: 'z' }, /do not apply to format glb/],
      [{ file: 'model.glb', format: 'stl', fromUnit: 'mm' }, /do not apply to GLB/],
      [{ file: 'bad.3mf', format: 'stl' }, /3MF input is not supported/],
    ]) {
      const refused = await client.callTool({ name: 'mesh_convert', arguments: args });
      assert.equal(refused.isError, true, `expected error for ${JSON.stringify(args)}`);
      assert.match(refused.content[0].text, pattern);
    }

    // Missing --jobs refuses conversion
    const noJobsRuntime = createAgentRuntime({ assets, backend: 'cpu' });
    try {
      await assert.rejects(noJobsRuntime.convertMesh({ file: 'box.obj', format: 'stl' }), /--jobs/);
    } finally {
      await noJobsRuntime.close();
    }
    await assert.rejects(convertAssetMeshFile({ assetRoot: undefined, file: 'box.obj', format: 'stl' }), /--assets/);
  } finally {
    await runtime.close();
  }
});

test('writePackWebBuild writes scene.pack, crucible-scene.js chunks, optional poster, and escaped index.html', async context => {
  const { root } = await createTempFolders(context);
  const buildDirectory = join(root, 'build');
  const outputDirectory = join(root, 'out-pack');
  await mkdir(buildDirectory, { recursive: true });
  await writeFile(join(buildDirectory, 'crucible-scene.js'), 'import { helper } from "./chunk-a.js";\nexport const ok = helper;\n');
  await writeFile(join(buildDirectory, 'chunk-a.js'), 'export const helper = 1;\n');

  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'mat', color: [0.5, 0.5, 0.5], roughness: 0.6 }],
    nodes: [{ id: 'cube', geometry: 'box', material: 'mat' }],
    camera: { eye: [2, 2, 2], target: [0, 0, 0], fov: 45 },
  };
  const packBytes = await compileRecipeToPack(recipe);

  const summary = await writePackWebBuild({
    packBytes,
    buildDirectory,
    outputDirectory,
    title: 'Lamp <script>alert(1)</script>',
    posterBytes: Buffer.from('RIFF\x00\x00\x00\x00WEBP'),
    posterExtension: '.webp',
  });
  assert.equal(summary.directory, outputDirectory);
  assert.equal(summary.packBytes, packBytes.byteLength);
  assert.equal(summary.poster, 'poster.webp');
  assert.equal(summary.runtimeModules, 2);
  assert.equal(summary.files, 5);
  assert.deepEqual((await readdir(outputDirectory)).sort(), ['chunk-a.js', 'crucible-scene.js', 'index.html', 'poster.webp', 'scene.pack']);

  const decoded = decodePack(new Uint8Array(await readFile(join(outputDirectory, 'scene.pack'))));
  assert.equal(decoded.parts.length, 1);

  const html = await readFile(join(outputDirectory, 'index.html'), 'utf8');
  assert.match(html, /<crucible-scene src="\.\/scene\.pack" poster="\.\/poster\.webp"><\/crucible-scene>/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&#60;script&#62;/);

  // Without poster
  const noPosterDir = join(root, 'out-no-poster');
  const noPoster = await writePackWebBuild({ packBytes, buildDirectory, outputDirectory: noPosterDir, title: 'Clean' });
  assert.equal(noPoster.poster, undefined);
  assert.equal(noPoster.files, 4);
  const noPosterHtml = await readFile(join(noPosterDir, 'index.html'), 'utf8');
  assert.match(noPosterHtml, /<crucible-scene src="\.\/scene\.pack"><\/crucible-scene>/);
  assert.doesNotMatch(noPosterHtml, /poster=/);

  // Error paths
  assert.match(packIndexHtml({ title: 'Demo' }), /<title>Demo<\/title>/);
  await assert.rejects(packRuntimeModuleNames(join(root, 'missing-build')), /crucible-scene\.js is missing.*build:lib/);
  await assert.rejects(writePackWebBuild({ packBytes: Buffer.alloc(0), buildDirectory, outputDirectory: join(root, 'empty') }), /empty/);
});

test('scene_export_web schema and runtime handle pack: true, poster: false, and reject invalid flag combinations', async context => {
  const { root, jobs } = await createTempFolders(context);
  const buildDirectory = join(root, 'build');
  await mkdir(join(buildDirectory, 'mcp'), { recursive: true });
  await writeFile(join(buildDirectory, 'crucible-scene.js'), 'export const packed = true;\n');

  const runtime = createAgentRuntime({
    jobs,
    backend: 'cpu',
    previewUrl: pathToFileURL(join(buildDirectory, 'mcp', 'preview.js')),
  });
  context.after(() => runtime.close());
  const sessionId = randomUUID();

  await assert.rejects(runtime.exportWeb({ sessionId, review: true, pack: true }), /review or pack, not both/);
  await assert.rejects(runtime.exportWeb({ sessionId, poster: false }), /poster applies to pack: true only/);

  const calls = [];
  const client = await connectServer(context, {
    activeSessionId: () => sessionId,
    async close() {},
    async exportWeb(input) {
      calls.push(input);
      return { sessionId: input.sessionId, revision: 1, pack: Boolean(input.pack), entry: join(jobs, 'exports', 'web-1', 'index.html') };
    },
  });
  const packCall = await client.callTool({ name: 'scene_export_web', arguments: { pack: true, poster: false, title: 'Lamp' } });
  assert.equal(packCall.isError, undefined, packCall.content[0]?.text);
  assert.deepEqual(calls[0], { sessionId, pack: true, poster: false, title: 'Lamp' });
});

test('CLI parity fixes: crucible usage lists 3mf and FEATURES.md documents crucible-doctor and mesh_convert', async () => {
  const usage = usageText({ noPromo: true });
  assert.match(usage, /crucible convert <input> --to obj\|stl\|ply\|3mf\|glb/);

  const features = await readFile(new URL('../FEATURES.md', import.meta.url), 'utf8');
  assert.match(features, /^### `crucible-doctor`$/m);
  assert.match(features, /^### `mesh_convert`$/m);
  const statInfo = await stat(new URL('../bin/crucible-doctor.mjs', import.meta.url));
  assert.ok(statInfo.isFile());
});
