// Reference images (issue #3846): drawings pinned behind the model in previews only. The library checks the entry and keeps it
// out of the scene parts; through the real MCP server a preview shows the drawing while a final render and a GLB export do not.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import sharp from 'sharp';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeReferenceImages, referenceImageIds } from '../src/reference-images.js';
import { referenceImageParts } from '../src/reference-image-parts.js';
import { withoutReferenceImages } from '../src/reference-images.js';
import { sequenceFrameIds } from '../src/agent-texture-sequence.js';

const IMAGE_ID = 'ab'.repeat(32);
const entry = { id: 'front-drawing', image: IMAGE_ID, view: 'front', opacity: 0.5, size: 2 };
const baseRecipe = environment => ({ format: 'crucible.scene', schemaVersion: 1, nodes: [], ...(environment ? { environment } : {}) });

test('validation names the field and what to pass', () => {
  const bad = (value, pattern) => assert.throws(() => normalizeReferenceImages(value), pattern);
  bad('front', /environment\.referenceImages: got "front"; expected a list of at most 8 entries/);
  bad(Array.from({ length: 9 }, (_, index) => ({ ...entry, id: `drawing-${index}` })), /expected at most 8 entries; remove some/);
  bad([{ ...entry, image: 'https://example.com/a.png' }], /\[0\]\.image: got "https:\/\/example\.com\/a\.png"; expected the 64 hexadecimal characters of a catalog image asset ID/);
  bad([{ ...entry, view: 'back' }], /\[0\]\.view: got "back"; expected one of front, side, top/);
  bad([{ ...entry, opacity: 2 }], /\[0\]\.opacity: got 2; expected a number from 0 to 1/);
  bad([{ ...entry, size: 0 }], /\[0\]\.size: got 0; expected a number from 0\.001/);
  bad([{ ...entry, size: undefined }], /\[0\]\.size: got undefined/);
  bad([{ ...entry, offset: [1, 2] }], /\[0\]\.offset: got \[1,2\]; expected three numbers/);
  bad([{ ...entry, path: '/etc/passwd' }], /\[0\]\.path: .*no such field; use one of id, image, view, opacity, size, offset/);
  bad([entry, entry], /\[1\]\.id: got "front-drawing"; expected an ID that no other reference image uses/);
  assert.equal(normalizeReferenceImages([]), null);
  assert.equal(normalizeReferenceImages(null), null);
  assert.equal(normalizeReferenceImages([{ id: 'a', image: IMAGE_ID.toUpperCase(), view: 'top', size: 1 }])[0].opacity, 0.5);
});

test('the entry round-trips through create, apply, inspect and export, and is never a scene part', () => {
  const scene = createAgentScene(baseRecipe({ referenceImages: [entry] }));
  assert.deepEqual(scene.inspect().referenceImages, [{ id: 'front-drawing', view: 'front', opacity: 0.5, size: 2 }]);
  assert.equal(scene.parts.length, 0);
  scene.apply([{ type: 'set-environment', environment: { referenceImages: [{ ...entry, id: 'side-drawing', view: 'side', opacity: 0.25 }] } }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.inspect().referenceImages, [{ id: 'side-drawing', view: 'side', opacity: 0.25, size: 2 }]);
  const exported = scene.exportRecipe();
  assert.equal(exported.environment.referenceImages[0].image, IMAGE_ID);
  assert.deepEqual(createAgentScene(exported).inspect().referenceImages, scene.inspect().referenceImages);
  scene.apply([{ type: 'set-environment', environment: { referenceImages: null } }], { expectedRevision: scene.revision });
  assert.equal(scene.inspect().referenceImages, undefined);
  assert.equal('referenceImages' in scene.exportRecipe().environment, false);
  assert.throws(() => scene.apply([{ type: 'set-environment', environment: { referenceImages: [{ ...entry, view: 'back' }] } }], { expectedRevision: scene.revision }), /expected one of front, side, top/);
});

test('only the preview host collects the image IDs, and the planes are deterministic and face their view', () => {
  const recipe = baseRecipe({ referenceImages: [entry] });
  assert.deepEqual(referenceImageIds(recipe), [IMAGE_ID]);
  assert.deepEqual(sequenceFrameIds(recipe), []);
  const pool = new Map([[IMAGE_ID, { width: 4, height: 2, data: new Uint8ClampedArray(32) }]]);
  const sceneParts = [{ geometry: { positions: new Float32Array([-1, 0, -1, 1, 2, 1]) }, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }];
  const first = referenceImageParts([entry], pool, sceneParts);
  const second = referenceImageParts([entry], pool, sceneParts);
  assert.deepEqual(Array.from(first[0].matrix), Array.from(second[0].matrix));
  assert.equal(first[0].material.tag, 'unlit');
  assert.equal(first[0].material.opacity, 0.5);
  // Width follows the aspect ratio (4 by 2 at size 2 is 4 wide), and the plane sits behind the far side of the model for its view.
  assert.equal(first[0].matrix[0], 4);
  assert.ok(first[0].matrix[14] < -1);
  assert.deepEqual(referenceImageParts([entry], new Map(), sceneParts), []);
});

let directory;
let client;

async function call(name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 240000 });
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result;
}

async function drawing() {
  const raw = Buffer.alloc(64 * 32 * 3, 255);
  for (let row = 0; row < 16; row++) for (let column = 0; column < 24; column++) raw.set([230, 30, 30], (row * 64 + column) * 3);
  return sharp(raw, { raw: { width: 64, height: 32, channels: 3 } }).png().toBuffer();
}

const box = { id: 'body', geometry: 'box', material: 'steel', translation: [0, 0.5, 0] };
function sceneRecipe(referenceImages) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'steel', tag: 'surface', color: [0.2, 0.4, 0.8], roughness: 0.6 }],
    nodes: [box],
    camera: { eye: [2.5, 1.5, 4], target: [0, 0.5, 0], fov: 40 },
    ...(referenceImages ? { environment: { referenceImages } } : {}),
  };
}

async function finalRenderBytes(sessionId, extra = {}, settings = { kind: 'image', width: 192, height: 128 }) {
  const submitted = (await call('scene_render_submit', { sessionId, expectedRevision: 0, settings, ...extra })).structuredContent;
  for (let attempt = 0; attempt < 900; attempt++) {
    const record = (await call('scene_render_status', { jobId: submitted.jobId })).structuredContent;
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = (await call('scene_render_result', { jobId: submitted.jobId, images: false })).structuredContent;
  return readFile(result.artifacts[0].path);
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'crucible-reference-images-'));
  await mkdir(join(directory, 'assets'));
  await writeFile(join(directory, 'assets', 'drawing.png'), await drawing());
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve('bin/crucible-mcp.mjs'), '--backend', 'cpu', '--memory', '96', '--assets', join(directory, 'assets'), '--jobs', join(directory, 'jobs')], cwd: directory, stderr: 'pipe' });
  client = new Client({ name: 'crucible-reference-images-test', version: '1' });
  await client.connect(transport, { timeout: 240000 });
});

after(async () => {
  await client?.close();
  await rm(directory, { recursive: true, force: true });
});

test('a preview shows the drawing; a final render and a GLB export are byte-identical without it', { timeout: 600000 }, async () => {
  const catalog = (await call('scene_asset_catalog', {})).structuredContent;
  const image = catalog.assets.find(asset => (asset.name ?? asset.filename) === 'drawing.png');
  const imageId = image.id ?? image.assetId;
  const reference = [{ id: 'front-drawing', image: imageId, view: 'front', opacity: 0.8, size: 2.5 }];
  const withReference = (await call('scene_create', { recipe: sceneRecipe(reference) })).structuredContent;
  const without = (await call('scene_create', { recipe: sceneRecipe() })).structuredContent;
  const inspected = (await call('scene_inspect', { sessionId: withReference.sessionId })).structuredContent;
  assert.deepEqual(inspected.referenceImages, [{ id: 'front-drawing', view: 'front', opacity: 0.8, size: 2.5 }]);

  const lookOf = async sessionId => (await call('scene_look', { sessionId })).content.find(part => part.type === 'image').data;
  const previewWith = await lookOf(withReference.sessionId);
  const previewWithout = await lookOf(without.sessionId);
  assert.notEqual(previewWith, previewWithout, 'the preview must draw the plane');
  if (process.env.REFERENCE_EVIDENCE_DIRECTORY) {
    await mkdir(process.env.REFERENCE_EVIDENCE_DIRECTORY, { recursive: true });
    await writeFile(join(process.env.REFERENCE_EVIDENCE_DIRECTORY, 'preview-with-reference.png'), Buffer.from(previewWith, 'base64'));
  }

  // Same session after a preview: the final render must still be free of the plane.
  const renderWith = await finalRenderBytes(withReference.sessionId);
  const renderWithout = await finalRenderBytes(without.sessionId);
  assert.deepEqual(renderWith, renderWithout, 'a final render never draws a reference image');
  if (process.env.REFERENCE_EVIDENCE_DIRECTORY) await writeFile(join(process.env.REFERENCE_EVIDENCE_DIRECTORY, 'final-render-with-reference.png'), renderWith);

  const glbOf = async sessionId => readFile((await call('scene_export_glb', { sessionId })).structuredContent.path);
  assert.deepEqual(await glbOf(withReference.sessionId), await glbOf(without.sessionId), 'an export never holds a reference image');
});

test('a path-traced render, a video and a web export carry no reference image and match the scene without it', { timeout: 900000 }, async () => {
  const imageId = (await call('scene_asset_catalog', {})).structuredContent.assets.find(asset => (asset.name ?? asset.filename) === 'drawing.png');
  const reference = [{ id: 'side-drawing', image: imageId.id ?? imageId.assetId, view: 'side', size: 2 }];
  const withReference = (await call('scene_create', { recipe: sceneRecipe(reference) })).structuredContent;
  const without = (await call('scene_create', { recipe: sceneRecipe() })).structuredContent;
  const pathTraced = {};
  const small = { kind: 'image', width: 64, height: 64, renderer: { type: 'pathTracer', samples: 4, bounces: 1, seed: 1, backend: 'cpu', maxSeconds: 60 } };
  assert.deepEqual(await finalRenderBytes(withReference.sessionId, pathTraced, small), await finalRenderBytes(without.sessionId, pathTraced, small), 'a path-traced render never reads a reference image');
  const clip = { kind: 'video', width: 64, height: 64, fps: 2, duration: 1 };
  assert.deepEqual(await finalRenderBytes(withReference.sessionId, {}, clip), await finalRenderBytes(without.sessionId, {}, clip), 'a video never draws a reference image');
  const recipe = withoutReferenceImages(createAgentScene(sceneRecipe(reference)).exportRecipe());
  assert.equal('referenceImages' in recipe.environment, false);
  assert.equal(withoutReferenceImages(baseRecipe()).environment, undefined);
});

test('a top drawing shows above the default ground', { timeout: 300000 }, async () => {
  const imageId = (await call('scene_asset_catalog', {})).structuredContent.assets.find(asset => (asset.name ?? asset.filename) === 'drawing.png');
  const top = { ...sceneRecipe([{ id: 'top-drawing', image: imageId.id ?? imageId.assetId, view: 'top', size: 3 }]), camera: { eye: [0, 7, 0.01], target: [0, 0, 0], fov: 40 } };
  const plain = { ...sceneRecipe(), camera: top.camera };
  const lookOf = async recipe => (await call('scene_look', { sessionId: (await call('scene_create', { recipe })).structuredContent.sessionId })).content.find(part => part.type === 'image').data;
  const shown = await lookOf(top);
  assert.notEqual(shown, await lookOf(plain));
  if (process.env.REFERENCE_EVIDENCE_DIRECTORY) await writeFile(join(process.env.REFERENCE_EVIDENCE_DIRECTORY, 'preview-top-default-ground.png'), Buffer.from(shown, 'base64'));
});
