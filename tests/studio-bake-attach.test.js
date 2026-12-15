import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { createStudioCatalog } from '../src/studio-catalog.js';
import { createStudioController } from '../src/studio-controller.js';
import { createBakeJobStarter } from '../src/studio-features-wiring.js';

function bakeTestRecipe(extraMaterial = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'low-geo', type: 'sphere', segments: 12, rings: 8 },
      { id: 'detail-geo', type: 'box', bevel: 0 },
    ],
    materials: [
      { id: 'clay', tag: 'surface', color: [0.7, 0.7, 0.7], roughness: 0.5, metallic: 0, ...extraMaterial },
    ],
    nodes: [
      { id: 'low', geometry: 'low-geo', material: 'clay', translation: [0, 0.5, 0] },
      { id: 'detail', geometry: 'detail-geo', material: 'clay', translation: [0, 0.5, 0], scale: [1.5, 1.5, 1.5] },
    ],
    camera: { eye: [2, 2, 2], target: [0, 0.5, 0], fov: 45 },
  };
}

function createWiredStudio(recipe, { withStore = true } = {}) {
  const stored = [];
  const catalog = createStudioCatalog(
    withStore
      ? {
        store: async entry => {
          stored.push(entry);
        },
        image: async id => stored.find(entry => entry.id === id)?.bytes,
      }
      : {},
  );
  const scene = createAgentScene(recipe, {}, { assets: catalog.pool, sequenceFrames: catalog.pool, deferInitialFlush: true });
  const changes = [];
  const controller = createStudioController({
    scene,
    assets: catalog.pool,
    onChange: detail => changes.push(detail),
  });
  const prepareRecipe = async nextRecipe => {
    await loadAgentSceneModules(nextRecipe);
    await catalog.prepare(nextRecipe);
  };
  return { catalog, controller, prepareRecipe, stored, changes };
}

test('Studio normal bake attaches normalMap to the selected material with undo, catalog storage and live refresh', async () => {
  const { catalog, controller, prepareRecipe, stored, changes } = createWiredStudio(bakeTestRecipe());
  controller.selectNodes(['detail', 'low']);
  const notices = [];
  const errors = [];
  const downloads = [];
  const startBake = createBakeJobStarter({
    controller,
    catalog,
    prepareRecipe,
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });

  const topologyBefore = controller.scene.topologyRevision;
  const result = await startBake({
    kind: 'normal',
    options: { resolution: 32 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });

  assert.equal(errors.length, 0);
  assert.equal(downloads.length, 0, 'attaching to the material skips a loose file download');
  assert.ok(result.attached);
  assert.equal(result.attached.materialId, 'clay');
  assert.equal(result.attached.slot, 'normalMap');
  assert.equal(result.attached.fileName, 'low-normal.png');
  assert.match(result.summary, /attached to clay/);
  assert.match(result.attached.imageId, /^[a-f0-9]{64}$/);

  // Catalog stores valid PNG bytes and decoded RGBA pixels for reload + undo/redo.
  assert.equal(stored.length, 1);
  assert.equal(stored[0].kind, 'image');
  assert.equal(stored[0].id, result.attached.imageId);
  assert.deepEqual(Array.from(stored[0].bytes.slice(1, 4)), [0x50, 0x4e, 0x47]);
  assert.equal(catalog.names[result.attached.imageId], 'low-normal.png');
  assert.equal(catalog.pool.get(result.attached.imageId).width, 32);

  // Recipe and live rendered scene part carry the attached normalMap, and viewport received a material change event.
  assert.equal(controller.exportRecipe().materials[0].normalMap, result.attached.imageId);
  assert.ok(controller.scene.topologyRevision > topologyBefore, 'topologyRevision increments so viewport replaces parts');
  const livePart = controller.scene.parts.find(part => part.name === 'low');
  assert.equal(livePart.material.normalMap.colorSpace, 'linear');
  assert.equal(livePart.material.normalMap.image.width, 32);
  assert.ok(changes.some(detail => detail.kind === 'material' && detail.materialId === 'clay'));

  // Undo removes the baked normalMap; redo restores it from catalog.pool.
  controller.undo();
  assert.equal(controller.exportRecipe().materials[0].normalMap, undefined);
  assert.equal(controller.scene.parts.find(part => part.name === 'low').material.normalMap, undefined);
  controller.redo();
  assert.equal(controller.exportRecipe().materials[0].normalMap, result.attached.imageId);
  assert.equal(controller.scene.parts.find(part => part.name === 'low').material.normalMap.image.width, 32);
  catalog.dispose();
});

test('Studio AO bake attaches unoccluded occlusionMap (self and high-to-low) with undo and works without a store hook', async () => {
  const { catalog, controller, prepareRecipe } = createWiredStudio(bakeTestRecipe(), { withStore: false });
  controller.selectNodes(['low']);
  const startBake = createBakeJobStarter({
    controller,
    catalog,
    prepareRecipe,
    announce: () => {},
    announceError: () => {},
    triggerBlobDownload: () => assert.fail('attached AO should not trigger a loose download'),
  });

  // Self-AO on convex sphere: hit share is near 0, so attached occlusionMap must be inverted near 255 (white = unoccluded).
  const selfAo = await startBake({
    kind: 'ao',
    options: { resolution: 16, rays: 4 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(selfAo.attached.slot, 'occlusionMap');
  assert.equal(controller.exportRecipe().materials[0].occlusionMap, selfAo.attached.imageId);
  const attachedPixels = controller.scene.parts.find(part => part.name === 'low').material.occlusionMap.image.data;
  let brightTexels = 0;
  for (let offset = 0; offset < attachedPixels.length; offset += 4) {
    if (attachedPixels[offset] > 200) brightTexels += 1;
  }
  assert.ok(brightTexels > 100, `expected unoccluded open texels near 255, got ${brightTexels}`);

  // High-to-low AO when two meshes are selected also attaches cleanly.
  controller.selectNodes(['detail', 'low']);
  const highToLowAo = await startBake({
    kind: 'ao',
    options: { resolution: 16, rays: 4 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(highToLowAo.attached.slot, 'occlusionMap');
  assert.equal(controller.exportRecipe().materials[0].occlusionMap, highToLowAo.attached.imageId);

  controller.undo();
  assert.equal(controller.exportRecipe().materials[0].occlusionMap, selfAo.attached.imageId);
  controller.undo();
  assert.equal(controller.exportRecipe().materials[0].occlusionMap, undefined);
  catalog.dispose();
});

test('Studio curvature bake and non-surface materials fall back cleanly to PNG download without breaking the scene', async () => {
  const { catalog, controller, prepareRecipe } = createWiredStudio(bakeTestRecipe({ tag: 'unlit' }));
  controller.selectNodes(['low']);
  const downloads = [];
  const startBake = createBakeJobStarter({
    controller,
    catalog,
    prepareRecipe,
    announce: () => {},
    announceError: () => {},
    triggerBlobDownload: (bytes, fileName) => downloads.push({ bytes, fileName }),
  });

  const aoResult = await startBake({
    kind: 'ao',
    options: { resolution: 16, rays: 2 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(aoResult.attached, undefined);
  assert.equal(aoResult.fileName, 'low-ao.png');
  assert.match(aoResult.summary, /not attached: material uses the unlit tag/);
  assert.equal(downloads.length, 1);

  const curvResult = await startBake({
    kind: 'curvature',
    options: { resolution: 16 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(curvResult.attached, undefined);
  assert.equal(curvResult.fileName, 'low-curvature.png');
  assert.equal(downloads.length, 2);
  catalog.dispose();
});

test('Studio normal bake resets directx normalConvention to opengl when attaching', async () => {
  const existingNormalId = 'ab'.repeat(32);
  const directxRecipe = bakeTestRecipe({ normalMap: existingNormalId, normalConvention: 'directx' });
  const { catalog, controller, prepareRecipe } = createWiredStudio(bakeTestRecipe(), { withStore: false });
  // Seed the existing normal map in catalog.pool so the directx recipe loads cleanly.
  const dummyPixels = new Uint8ClampedArray(4 * 4 * 4).fill(128);
  catalog.pool.set(existingNormalId, { width: 4, height: 4, data: dummyPixels });
  await loadAgentSceneModules(directxRecipe);
  controller.loadRecipe(directxRecipe);
  controller.selectNodes(['detail', 'low']);

  const startBake = createBakeJobStarter({
    controller,
    catalog,
    prepareRecipe,
    announce: () => {},
    announceError: () => {},
  });
  const result = await startBake({
    kind: 'normal',
    options: { resolution: 16 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(controller.exportRecipe().materials[0].normalMap, result.attached.imageId);
  assert.equal(controller.exportRecipe().materials[0].normalConvention, 'opengl');
  catalog.dispose();
});

test('Studio AO bake works immediately on a default box without prior UVs by generating primitive UVs', async () => {
  const boxRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube-geo', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.7, 0.7, 0.7], roughness: 0.5, metallic: 0 }],
    nodes: [{ id: 'cube', geometry: 'cube-geo', material: 'clay' }],
    camera: { eye: [2, 2, 2], target: [0, 0, 0], fov: 45 },
  };
  const { catalog, controller, prepareRecipe } = createWiredStudio(boxRecipe, { withStore: false });
  controller.selectNodes(['cube']);
  assert.equal(controller.scene.parts[0].geometry.uvs, undefined, 'default box starts without UVs');
  const startBake = createBakeJobStarter({
    controller,
    catalog,
    prepareRecipe,
    announce: () => {},
    announceError: () => {},
  });
  const result = await startBake({
    kind: 'ao',
    options: { resolution: 16, rays: 2 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(result.attached.slot, 'occlusionMap');
  assert.equal(controller.exportRecipe().materials[0].occlusionMap, result.attached.imageId);
  assert.ok(controller.scene.parts[0].geometry.uvs, 'box gains UVs once occlusionMap is attached');
  assert.equal(controller.scene.parts[0].material.occlusionMap.image.width, 16);
  catalog.dispose();
});
