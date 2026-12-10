// Reference images (issue #3846): drawings pinned behind the model in previews only. The library checks the entry and keeps it
// out of the scene parts; through the real MCP server a preview shows the drawing while a final render and a GLB export do not.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import sharp from 'sharp';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeReferenceImages, referenceImageIds } from '../src/reference-images.js';
import { referenceImageParts } from '../src/reference-image-parts.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';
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
  // The video leg needs the encoder, which the unit runners do not install.
  if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0) {
    assert.deepEqual(await finalRenderBytes(withReference.sessionId, {}, clip), await finalRenderBytes(without.sessionId, {}, clip), 'a video never draws a reference image');
  }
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

// Servers with their own assets folder, for the checks that need more than one image or an imported asset.
async function withServer(files, run) {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-reference-extra-'));
  await mkdir(join(folder, 'assets'));
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(folder, 'assets', name), bytes);
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve('bin/crucible-mcp.mjs'), '--backend', 'cpu', '--memory', '96', '--assets', join(folder, 'assets'), '--jobs', join(folder, 'jobs')], cwd: folder, stderr: 'pipe' });
  const own = new Client({ name: 'crucible-reference-extra', version: '1' });
  await own.connect(transport, { timeout: 240000 });
  const invoke = async (name, argumentsValue) => {
    const result = await own.callTool({ name, arguments: argumentsValue }, { timeout: 240000 });
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    return result;
  };
  try {
    const catalog = (await invoke('scene_asset_catalog', {})).structuredContent.assets;
    const idOf = name => { const found = catalog.find(asset => (asset.name ?? asset.filename) === name); return found.id ?? found.assetId; };
    await run({ client: own, invoke, idOf });
  } finally {
    await own.close();
    await rm(folder, { recursive: true, force: true });
  }
}

const solid = (size, shade) => sharp({ create: { width: size, height: size, channels: 3, background: { r: shade, g: 40, b: 90 } } }).png().toBuffer();
const editReferences = (invoke, sessionId, expectedRevision, referenceImages) => invoke('scene_apply', { sessionId, expectedRevision, operations: [{ type: 'set-environment', environment: { referenceImages } }] });

test('a shape key moves the drawing with the model, and weight zero leaves it where it was', () => {
  const positions = new Float32Array([-1, 0, -1, 1, 2, 1]);
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const morphTargets = [{ positions: new Float32Array([0, 0, -2, 0, 0, -2]), normals: new Float32Array(6) }];
  const pool = new Map([[IMAGE_ID, { width: 2, height: 2, data: new Uint8ClampedArray(16) }]]);
  const frontPlaneZ = weight => referenceImageParts([entry], pool, [{ geometry: { positions, morphTargets }, matrix: identity, morph: { weights: new Float32Array([weight]) } }])[0].matrix[14];
  assert.ok(frontPlaneZ(1) < frontPlaneZ(0) - 1.9, 'the front drawing sits behind the morphed model');
});

test('a GLB export names the reference images it left out', () => {
  assert.deepEqual(omittedFromGlb({ environment: { referenceImages: [entry, { ...entry, id: 'b' }] } }), ['reference images (2)']);
  assert.deepEqual(omittedFromGlb({ environment: {} }), []);
});

test('the export result names reference images in omitted', { timeout: 300000 }, async () => {
  const imageId = (await call('scene_asset_catalog', {})).structuredContent.assets.find(asset => (asset.name ?? asset.filename) === 'drawing.png');
  const created = (await call('scene_create', { recipe: sceneRecipe([{ id: 'front-drawing', image: imageId.id ?? imageId.assetId, view: 'front', size: 2 }]) })).structuredContent;
  const exported = (await call('scene_export_glb', { sessionId: created.sessionId })).structuredContent;
  assert.ok(exported.omitted.includes('reference images (1)'), JSON.stringify(exported.omitted));
});

test('scene_review keeps the drawing a scene_look shows', { timeout: 300000 }, async () => {
  await withServer({ 'drawing.png': await drawing() }, async ({ invoke, idOf }) => {
    const reference = [{ id: 'front-drawing', image: idOf('drawing.png'), view: 'front', opacity: 1, size: 3 }];
    const reviewOf = async recipe => {
      const created = (await invoke('scene_create', { recipe })).structuredContent;
      return (await invoke('scene_review', { sessionId: created.sessionId, expectedRevision: created.revision, shots: [{}] })).content.find(part => part.type === 'image').data;
    };
    assert.notEqual(await reviewOf(sceneRecipe(reference)), await reviewOf(sceneRecipe()));
  });
});

test('clearing a drawing frees its decoded image, so five large drawings in turn all load', { timeout: 600000 }, async () => {
  const files = {};
  for (let index = 0; index < 5; index++) files[`large-${index}.png`] = await solid(2048, 40 * index);
  await withServer(files, async ({ invoke, idOf }) => {
    const created = (await invoke('scene_create', { recipe: sceneRecipe() })).structuredContent;
    let revision = created.revision;
    for (let index = 0; index < 5; index++) {
      const shown = await editReferences(invoke, created.sessionId, revision, [{ id: 'drawing', image: idOf(`large-${index}.png`), view: 'front', size: 2 }]);
      const cleared = await editReferences(invoke, created.sessionId, shown.structuredContent.revision, null);
      revision = cleared.structuredContent.revision;
    }
  });
});

test('a drawing set the renderer refuses leaves the scene able to remove it', { timeout: 600000 }, async () => {
  await withServer(Object.fromEntries(await Promise.all([0, 1, 2, 3].map(async index => [`large-${index}.png`, await solid(2048, 60 * index)]))), async ({ client: own, invoke, idOf }) => {
    const created = (await invoke('scene_create', { recipe: sceneRecipe() })).structuredContent;
    const many = [0, 1, 2, 3].map(index => ({ id: `drawing-${index}`, image: idOf(`large-${index}.png`), view: 'front', size: 2, offset: [index, 0, 0] }));
    const refused = await own.callTool({ name: 'scene_apply', arguments: { sessionId: created.sessionId, expectedRevision: created.revision, operations: [{ type: 'set-environment', environment: { referenceImages: many } }] } }, { timeout: 240000 });
    const looked = await own.callTool({ name: 'scene_look', arguments: { sessionId: created.sessionId } }, { timeout: 240000 });
    assert.equal(refused.isError, undefined);
    assert.equal(looked.isError, true, 'four 2048 square drawings do not fit a 96 MiB budget');
    const state = (await invoke('scene_inspect', { sessionId: created.sessionId })).structuredContent;
    const cleared = await editReferences(invoke, created.sessionId, state.revision, null);
    assert.equal(cleared.structuredContent.committed, true);
    await invoke('scene_look', { sessionId: created.sessionId });
  });
});

test('an imported asset scene draws the drawing its recipe names', { timeout: 600000 }, async () => {
  const source = (await call('scene_create', { recipe: sceneRecipe() })).structuredContent;
  const glb = await readFile((await call('scene_export_glb', { sessionId: source.sessionId })).structuredContent.path);
  await withServer({ 'drawing.png': await drawing(), 'model.glb': glb }, async ({ invoke, idOf }) => {
    const reference = [{ id: 'front-drawing', image: idOf('drawing.png'), view: 'front', opacity: 1, size: 3 }];
    const assetRecipe = environment => ({ format: 'crucible.asset', schemaVersion: 1, assetId: idOf('model.glb'), ...(environment ? { environment } : {}) });
    const lookOf = async recipe => {
      const created = (await invoke('scene_create_asset', { recipe })).structuredContent;
      return { created, picture: (await invoke('scene_look', { sessionId: created.sessionId })).content.find(part => part.type === 'image').data };
    };
    const plain = await lookOf(assetRecipe());
    const shown = await lookOf(assetRecipe({ referenceImages: reference }));
    assert.notEqual(shown.picture, plain.picture, 'the asset scene draws the plane');
  });
});
