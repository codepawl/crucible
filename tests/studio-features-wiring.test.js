import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { encodePng } from '../src/export-png.js';
import { parseGaussianSplatPly } from '../src/gaussian-splat-ply.js';
import { registeredStudioTabs } from '../src/studio-registry.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createStudioCatalog } from '../src/studio-catalog.js';
import { STUDIO_IMPORT_ACCEPT as IMPORT_MODULE_ACCEPT } from '../src/studio-import.js';
import { createMeshMenus } from '../src/studio-mesh-menus.js';
import {
  STUDIO_IMPORT_ACCEPT,
  attachShellCommandBridge,
  buildGeneratorAddMenuGroups,
  createBakeJobStarter,
  exportStudioImage,
  exportStudioModel,
  importStudioFiles,
} from '../src/studio-features-wiring.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';
import { createHost, installImageDecoder, installImmediateScheduler, tinyPng } from './support/studio-import-fixtures.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function createTestRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box-geo', type: 'sphere' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.5, 0.4], roughness: 0.7, metallic: 0 }],
    nodes: [{ id: 'box-1', label: 'Box', geometry: 'box-geo', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [3, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
    effects: { exposure: 1 },
  };
}

test('STUDIO_IMPORT_ACCEPT matches studio-import.js', () => {
  assert.equal(STUDIO_IMPORT_ACCEPT, IMPORT_MODULE_ACCEPT);
});

test('buildGeneratorAddMenuGroups wires all 8 generator groups (including cloud, explosion, grass, water) and handles errors', async () => {
  const scene = createAgentScene(createTestRecipe());
  let appliedOps = null;
  let selectedTab = null;
  const messages = [];
  const errors = [];
  let hidden = false;
  const controller = {
    exportRecipe: () => scene.exportRecipe(),
    applyImportOperations: operations => { appliedOps = operations; },
  };

  const groups = buildGeneratorAddMenuGroups({
    loadAgentSceneModules: async () => {},
    controller,
    addPopover: { hidePopover: () => { hidden = true; } },
    announceSuccess: message => messages.push(message),
    announceError: message => errors.push(message),
    selectInspectorTab: tab => { selectedTab = tab; },
  });

  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, 'Generators');
  assert.deepEqual(
    groups[0].entries.map(entry => entry.section),
    ['Curve', 'Terrain', 'Tree', 'SDF', 'Floor Plan', 'Instances', 'Nature', 'Nature', 'FX & Cloud', 'FX & Cloud'],
  );
  await groups[0].entries[0].choose();
  assert.equal(hidden, true);
  assert.equal(selectedTab, 'node');
  assert.ok(appliedOps.some(op => op.type === 'add-geometry'));
  assert.equal(messages[0], 'Added Bezier curve');

  for (const label of ['Grass field', 'Water surface', 'Cloud', 'Explosion']) {
    const entry = groups[0].entries.find(candidate => candidate.label === label);
    assert.ok(entry, `Expected generator menu entry for ${label}`);
    await entry.choose();
  }
  assert.ok(appliedOps.some(op => op.type === 'add-explosion'));

  const failingGroups = buildGeneratorAddMenuGroups({
    loadAgentSceneModules: async () => { throw new Error('module load failed'); },
    controller,
    addPopover: {},
    announceSuccess: () => {},
    announceError: message => errors.push(message),
  });
  await failingGroups[0].entries[1].choose();
  assert.equal(errors[0], 'module load failed');
});

test('importStudioFiles handles missing store, empty list, single/multi imports, splat attach and errors', async testContext => {
  installImageDecoder(testContext);
  installImmediateScheduler(testContext);
  const warnings = [];
  const notices = [];
  const errors = [];

  await importStudioFiles({
    files: [],
    canImport: false,
    noStoreMessage: 'Store disabled',
    announceWarning: message => warnings.push(message),
  });
  assert.deepEqual(warnings, ['Store disabled']);

  await importStudioFiles({
    files: [],
    canImport: true,
    announce: message => notices.push(message),
  });
  assert.equal(notices.length, 0);

  const host = createHost();
  host.files.look = new Map();
  host.files.splat = new Map();
  const catalog = createStudioCatalog(host.hooks);
  testContext.after(() => catalog.dispose());
  const scene = createAgentScene(createTestRecipe(), {}, { assets: catalog.pool, sequenceFrames: catalog.pool });
  const controller = createStudioController({ scene, assets: catalog.pool });
  controller.selectNode('box-1');

  const pngBytes = tinyPng(2, 2);
  const cubeBytes = new TextEncoder().encode('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
  await importStudioFiles({
    files: [{ name: 'wood_albedo.png', bytes: pngBytes }],
    canImport: true,
    catalog,
    controller,
    prepareRecipe: nextRecipe => catalog.prepare(nextRecipe),
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    statusDurationMs: 2500,
  });
  assert.deepEqual(errors, []);
  assert.equal(notices.length, 1);

  await importStudioFiles({
    files: [
      { name: 'wood_roughness.png', bytes: pngBytes },
      { name: 'grade.cube', bytes: cubeBytes },
    ],
    canImport: true,
    catalog,
    controller,
    prepareRecipe: nextRecipe => catalog.prepare(nextRecipe),
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    statusDurationMs: 2500,
  });
  assert.deepEqual(errors, []);
  assert.equal(notices[1], 'Imported 2 files');

  const plyHeader = new TextEncoder().encode([
    'ply',
    'format binary_little_endian 1.0',
    'element vertex 1',
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'property float opacity',
    'property float scale_0',
    'property float scale_1',
    'property float scale_2',
    'property float rot_0',
    'property float rot_1',
    'property float rot_2',
    'property float rot_3',
    'end_header\n',
  ].join('\n'));
  const plyBody = new Uint8Array(new Float32Array([0, 0, 0, 0, 0, 0, 1, -2, -2, -2, 1, 0, 0, 0]).buffer);
  const plyBytes = new Uint8Array(plyHeader.byteLength + plyBody.byteLength);
  plyBytes.set(plyHeader, 0);
  plyBytes.set(plyBody, plyHeader.byteLength);
  assert.equal(parseGaussianSplatPly(plyBytes).count, 1);

  const attachedSplats = [];
  await importStudioFiles({
    files: [{ name: 'cloud.ply', bytes: plyBytes }],
    canImport: true,
    catalog,
    controller,
    prepareRecipe: nextRecipe => catalog.prepare(nextRecipe),
    getRenderer: () => ({ id: 'fake-renderer' }),
    attachSplats: (renderer, data) => attachedSplats.push({ renderer, data }),
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    statusDurationMs: 2500,
  });
  assert.deepEqual(errors, []);
  assert.equal(attachedSplats.length, 1);
  assert.equal(attachedSplats[0].renderer.id, 'fake-renderer');

  await importStudioFiles({
    files: [{ name: 'bad.bin', bytes: new Uint8Array([1, 2, 3, 4]) }],
    canImport: true,
    catalog,
    controller,
    prepareRecipe: nextRecipe => catalog.prepare(nextRecipe),
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    statusDurationMs: 2500,
  });
  assert.equal(errors.length, 1);

  await importStudioFiles({
    files: [
      { name: 'bad1.bin', bytes: new Uint8Array([1, 2]) },
      { name: 'bad2.bin', bytes: new Uint8Array([3, 4]) },
    ],
    canImport: true,
    catalog,
    controller,
    prepareRecipe: nextRecipe => catalog.prepare(nextRecipe),
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
    statusDurationMs: 2500,
  });
  assert.match(errors[1], /2 files failed to import:/);
});

test('createBakeJobStarter runs lightmap and mesh map bakes and handles missing meshes or abort', async () => {
  const scene = createAgentScene(createTestRecipe());
  const notices = [];
  const errors = [];
  const controller = {
    scene,
    selectedNodeId: 'box-1',
  };
  const startBake = createBakeJobStarter({
    controller,
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
  });

  const lightmap = await startBake({
    kind: 'lightmap',
    options: { samples: 1, bounces: 1, texelsPerUnit: 2 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(lightmap.kind, 'lightmap');
  assert.match(lightmap.summary, /^Baked lightmap/);

  const aoResult = await startBake({
    kind: 'ao',
    options: { resolution: 32, rays: 2 },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.equal(aoResult.kind, 'ao');
  assert.equal(aoResult.width, 32);

  const emptyController = { scene: { parts: [] }, selectedNodeId: null };
  const startEmptyBake = createBakeJobStarter({
    controller: emptyController,
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
  });
  await assert.rejects(
    () => startEmptyBake({ kind: 'ao', options: {}, signal: new AbortController().signal }),
    /Select a mesh object/,
  );
  assert.equal(errors.length, 1);

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => startEmptyBake({ kind: 'ao', options: {}, signal: aborted.signal }),
    /Select a mesh object/,
  );
  assert.equal(errors.length, 1);
});

test('a normal bake takes its detail from the other selected mesh, refuses one mesh and saves the map (#3835)', async () => {
  const recipe = createTestRecipe();
  recipe.geometries.push({ id: 'detail-geo', type: 'box', bevel: 0 });
  recipe.nodes.push({ id: 'detail', geometry: 'detail-geo', material: 'clay', translation: [0, 0.5, 0], scale: [1.5, 1.5, 1.5] });
  const scene = createAgentScene(recipe);
  const errors = [];
  const downloads = [];
  const controller = { scene, selectedNodeId: 'box-1', selectedNodeIds: ['detail', 'box-1'] };
  const startBake = createBakeJobStarter({
    controller,
    announce: () => {},
    announceError: message => errors.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });
  const job = { kind: 'normal', options: { resolution: 32 }, signal: new AbortController().signal, onProgress: () => {} };

  const baked = await startBake(job);
  let bentTexels = 0;
  for (let offset = 0; offset < baked.map.data.length; offset += 4) {
    if (Math.abs(baked.map.data[offset] - 128) > 8 || Math.abs(baked.map.data[offset + 1] - 128) > 8) bentTexels += 1;
  }
  assert.ok(bentTexels > 100, `the box bends the normals of the sphere, got ${bentTexels} bent texels`);
  assert.equal(baked.fileName, 'box-1-normal.png');
  assert.match(baked.summary, /saved as box-1-normal\.png$/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].mimeType, 'image/png');
  assert.deepEqual(Array.from(downloads[0].bytes.slice(1, 4)), [0x50, 0x4e, 0x47]);

  controller.selectedNodeIds = ['box-1'];
  await assert.rejects(() => startBake(job), /needs two meshes/);
  assert.equal(errors.length, 1);
  assert.equal(downloads.length, 1);

  const farRecipe = createTestRecipe();
  farRecipe.geometries.push({ id: 'detail-geo', type: 'box', bevel: 0 });
  farRecipe.nodes.push({ id: 'detail', geometry: 'detail-geo', material: 'clay', translation: [40, 0.5, 0] });
  const farController = { scene: createAgentScene(farRecipe), selectedNodeId: 'box-1', selectedNodeIds: ['detail', 'box-1'] };
  const startFarBake = createBakeJobStarter({ controller: farController, announce: () => {}, announceError: message => errors.push(message), triggerBlobDownload: () => assert.fail('a flat map is not saved') });
  await assert.rejects(() => startFarBake(job), /found no detail.*overlap/);

  // A recipe refuses a zero scale, but an animated part can reach one.
  const squashedParts = scene.parts.map(part => (part.name === 'box-1' ? { ...part, matrix: new Float32Array(16) } : part));
  const flatController = { scene: { parts: squashedParts }, selectedNodeId: 'box-1', selectedNodeIds: ['detail', 'box-1'] };
  const startFlatBake = createBakeJobStarter({ controller: flatController, announce: () => {}, announceError: message => errors.push(message) });
  await assert.rejects(() => startFlatBake(job), /zero scale/);

  const canceling = new AbortController();
  const startCanceledBake = createBakeJobStarter({ controller: { scene, selectedNodeId: 'box-1', selectedNodeIds: ['box-1'] }, announce: () => {}, announceError: () => {}, triggerBlobDownload: () => assert.fail('a canceled bake saves nothing') });
  await assert.rejects(() => startCanceledBake({ kind: 'curvature', options: { resolution: 16 }, signal: canceling.signal, onProgress: () => canceling.abort() }), /canceled/);

  const saved = [];
  const desktop = { savePng: async request => { saved.push(request); return { fileName: request.suggestedName }; } };
  const startDesktopBake = createBakeJobStarter({ controller, announce: () => {}, announceError: () => {}, desktop, triggerBlobDownload: () => assert.fail('the desktop app saves through its own dialog') });
  const curvature = await startDesktopBake({ ...job, kind: 'curvature' });
  assert.equal(curvature.fileName, 'box-1-curvature.png');
  assert.match(saved[0].dataUrl, /^data:image\/png;base64,/);
});

test('exportStudioImage and exportStudioModel cover raster, pathtraced, float, turntable, video, glb, obj, stl and errors', async () => {
  const scene = createAgentScene(createTestRecipe());
  const downloads = [];
  const reports = [];
  const failures = [];
  const notices = [];
  const floatPixel = new Float32Array(4 * 4 * 4).fill(0.5);
  const fakeRenderer = {
    pixelRatio: 1,
    resize: () => {},
    backend: {
      name: 'fake-webgl2',
      extension: () => true,
      createFramebufferTarget: () => ({ complete: true, framebuffer: {}, colorTexture: {} }),
      deleteFramebuffer: () => {},
      deleteTexture: () => {},
      readFloatPixels: (_framebuffer, _x, _y, _width, _height, target) => target.set(floatPixel),
    },
    outputTarget: { framebuffer: {} },
  };
  const canvas = { width: 4, height: 4, style: { width: '4px', height: '4px' } };
  const controller = {
    scene,
    viewportWidth: 4,
    viewportHeight: 4,
    setViewportSize: () => {},
    setCamera: () => {},
    time: 0,
    setTime: () => {},
  };
  const common = {
    activeFileName: 'demo.scene.json',
    controller,
    canvas,
    getRenderer: () => fakeRenderer,
    captureOutputStill: () => ({ dataUrl: 'data:image/png;base64,AAAA', width: 4, height: 4 }),
    capturePngDataUrl: () => 'data:image/png;base64,AAAA',
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
    dataUrlByteLength: () => 3,
  };

  await exportStudioImage({ ...common, options: { renderMode: 'raster', imageFormat: 'png' } });
  assert.equal(downloads.at(-1).fileName, 'demo.png');

  await exportStudioImage({
    ...common,
    desktop: { savePng: async () => ({ canceled: false, fileName: 'saved-desktop.png' }) },
    options: { renderMode: 'raster', imageFormat: 'png' },
  });
  assert.equal(reports.at(-1).fileName, 'saved-desktop.png');

  await exportStudioImage({
    ...common,
    desktop: { savePng: async () => ({ canceled: true }) },
    options: { renderMode: 'raster', imageFormat: 'png' },
  });

  await exportStudioImage({ ...common, options: { renderMode: 'pathtraced', pathTracerBackend: 'cpu', samples: 1, oidnDenoise: false } });
  assert.equal(downloads.at(-1).fileName, 'demo-pathtraced.png');

  await exportStudioImage({
    ...common,
    desktop: { savePng: async () => ({ canceled: true }) },
    options: { renderMode: 'pathtraced', samples: 1, oidnDenoise: false },
  });

  await exportStudioImage({ ...common, options: { imageFormat: 'png16' } });
  assert.equal(downloads.at(-1).fileName, 'demo.png');

  const renderedPasses = [];
  fakeRenderer.passSupport = { framebuffer: {} };
  await exportStudioImage({
    ...common,
    options: {
      imageFormat: 'exr',
      exrPasses: ['normal', 'depth'],
      renderExrPass: passName => renderedPasses.push(passName),
    },
  });
  assert.equal(downloads.at(-1).fileName, 'demo.exr');
  assert.deepEqual(renderedPasses, ['normal', 'depth']);

  await exportStudioImage({ ...common, options: { imageFormat: 'turntable', turntableFrames: 2, turntableAngle: 180 } });
  assert.equal(downloads.at(-1).fileName, 'demo-turntable.json');

  await exportStudioImage({ ...common, options: { imageFormat: 'mp4', videoFps: 2, videoDuration: 0.5 } });
  assert.equal(downloads.at(-1).fileName, 'demo-frames.json');

  await exportStudioImage({ ...common, captureOutputStill: () => { throw new Error('still boom'); } });
  assert.equal(failures.at(-1).message, 'still boom');

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    options: { modelFormat: 'glb' },
    exportGlbBytes: () => new Uint8Array([1, 2, 3]),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });
  assert.equal(downloads.at(-1).fileName, 'demo.glb');

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    desktop: { saveGlb: async () => ({ canceled: false, fileName: 'desk.glb' }) },
    options: { modelFormat: 'glb' },
    exportGlbBytes: () => new Uint8Array([1, 2, 3]),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });
  assert.equal(reports.at(-1).fileName, 'desk.glb');

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    desktop: { saveGlb: async () => ({ canceled: true }) },
    options: { modelFormat: 'glb' },
    exportGlbBytes: () => new Uint8Array([1, 2, 3]),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    options: { modelFormat: 'obj' },
    exportGlbBytes: () => new Uint8Array([1, 2, 3]),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });
  assert.equal(downloads.at(-2).fileName, 'demo.obj');
  assert.equal(downloads.at(-1).fileName, 'demo.mtl');

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    options: { modelFormat: 'stl' },
    exportGlbBytes: () => new Uint8Array([1, 2, 3]),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: message => notices.push(message),
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
  });
  assert.equal(downloads.at(-1).fileName, 'demo.stl');

  await exportStudioModel({
    activeFileName: 'demo.scene.json',
    controller,
    options: { modelFormat: 'glb' },
    exportGlbBytes: () => { throw new Error('glb boom'); },
    reportExport: () => {},
    reportExportFailure: (kind, error) => failures.push({ kind, message: error.message }),
    announce: () => {},
    triggerBlobDownload: () => {},
  });
  assert.equal(failures.at(-1).message, 'glb boom');
});

test('attachShellCommandBridge dispatches commands, handles errors and disposes cleanly', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const calls = [];
  const errors = [];
  const bridge = attachShellCommandBridge({
    documentReference: dom.document,
    onError: error => errors.push(error.message),
    handlers: {
      'file.new': detail => calls.push(detail.command),
      'fail.cmd': async () => { throw new Error('shell err'); },
    },
  });

  const ignored = dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'unknown.cmd' } });
  assert.equal(ignored.defaultPrevented, false);

  const handled = dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'file.new' } });
  assert.equal(handled.defaultPrevented, true);
  assert.deepEqual(calls, ['file.new']);

  dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'fail.cmd' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(errors, ['shell err']);

  // Default onError handler path
  const defaultErrBridge = attachShellCommandBridge({
    documentReference: dom.document,
    handlers: { 'fail.default': () => { throw new Error('ignored'); } },
  });
  dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'fail.default' } });
  defaultErrBridge.dispose();

  bridge.dispose();
  dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'file.new' } });
  assert.deepEqual(calls, ['file.new']);
});

test('createMeshMenus drives tools, topology operations, submenus and null-editor guard', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const startedTools = [];
  const calls = [];
  let topologyCount = 0;
  let separatedCount = 0;
  let openPopover = null;
  let activeEditor = {
    mode: 'vertex',
    selectionCentre: [0, 1, 0],
    deleteFaces: () => calls.push('deleteFaces'),
    deleteLoose: () => calls.push('deleteLoose'),
    dissolve: kind => calls.push(`dissolve:${kind}`),
    merge: kind => calls.push(`merge:${kind}`),
    mergeByDistance: () => calls.push('mergeByDistance'),
    symmetrize: spec => calls.push(`symmetrize:${spec.axis}:${spec.keep}`),
    makeFace: () => calls.push('makeFace'),
    connectVerts: () => calls.push('connectVerts'),
    rip: () => calls.push('rip'),
    fill: () => calls.push('fill'),
    gridFill: () => calls.push('gridFill'),
    bridge: () => calls.push('bridge'),
    subdivide: () => calls.push('subdivide'),
    toggleCrease: () => calls.push('toggleCrease'),
    toggleEdgeMark: kind => calls.push(`toggleEdgeMark:${kind}`),
    recalcNormals: () => calls.push('recalcNormals'),
    flipNormals: () => calls.push('flipNormals'),
  };
  const createMenuPopover = (id, ...items) => {
    const popover = dom.document.createElement('div');
    popover.id = id;
    popover.getBoundingClientRect = () => ({ left: 10, top: 20, width: openPopover === popover ? 100 : 0 });
    popover.matches = selector => selector === ':popover-open' && openPopover === popover;
    popover.append(...items);
    return popover;
  };
  const createMenuItem = (label, shortcut, onClick) => {
    const button = dom.document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.shortcut = shortcut;
    button.addEventListener('click', onClick);
    return button;
  };
  const menus = createMeshMenus({
    createMenuPopover,
    createMenuItem,
    controller: { projectWorldPoint: () => ({ x: 50, y: 60 }) },
    getCanvas: () => ({ getBoundingClientRect: () => VIEWPORT_BOX }),
    openPopoverAt: popover => { openPopover = popover; },
    getMeshEditor: () => activeEditor,
    separateMeshSelection: () => { separatedCount += 1; },
    onStartTool: tool => startedTools.push(tool),
    onTopologyApplied: () => { topologyCount += 1; },
  });

  menus.openMeshMenu(menus.meshToolsPopover);
  assert.equal(menus.isOpen(), true);
  menus.meshToolsPopover.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'closed' }));
  // Trigger openSubmenu branch via openToolsAt bounds fallback and no-point fallback
  openPopover = menus.meshToolsPopover;
  const subButtons = menus.meshToolsPopover.querySelectorAll('button');
  for (const button of subButtons) {
    button.click();
  }
  assert.deepEqual(startedTools, ['rotate', 'scale', 'extrudeIndividual', 'insetIndividual', 'bevel', 'bevelVertices', 'loopCut', 'slide', 'knife']);
  menus.openToolsAt(120, 140);
  for (const popover of [menus.separatePopover, menus.meshDeletePopover, menus.meshMergePopover, menus.meshSymmetrizePopover]) {
    for (const button of popover.querySelectorAll('button')) {
      button.click();
    }
  }
  assert.equal(separatedCount, 1);
  assert.ok(calls.includes('deleteFaces'));
  assert.ok(calls.includes('dissolve:edges'));
  assert.ok(calls.includes('merge:center'));
  assert.ok(calls.includes('mergeByDistance'));
  assert.ok(calls.includes('symmetrize:x:positive'));
  assert.ok(calls.includes('makeFace'));
  assert.ok(calls.includes('connectVerts'));
  assert.ok(calls.includes('rip'));
  assert.ok(calls.includes('gridFill'));
  assert.ok(calls.includes('toggleEdgeMark:seam'));
  assert.ok(calls.includes('flipNormals'));
  assert.ok(topologyCount >= 18);

  // Null editor guard + openSubmenu fallback when tools popover closed & no lastMenuPoint
  activeEditor = null;
  openPopover = null;
  menus.meshToolsPopover.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'closed' }));
  subButtons.find(button => button.textContent.startsWith('Merge')).click();
  menus.meshDeletePopover.querySelectorAll('button')[0].click();
  assert.equal(menus.isOpen(), true);
  openPopover = { matches: () => { throw new Error('bad selector'); } };
  assert.equal(menus.isOpen(), false);
});

test('createStudio end-to-end wires generators, PBR panel, Edit Mode R/S, timeline controls, AOV pass, dither, bake and shell commands', async testContext => {
  const dom = installStudioDom();
  const renderer = createFakeRenderer();
  const studio = createStudio(dom.container, { recipe: createTestRecipe(), renderer });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();

  // Sim & Rig tab registered and mounted
  assert.ok(registeredStudioTabs().some(tab => tab.id === 'sim-rig'));
  assert.ok(byDataset(root, 'tab', 'sim-rig'));

  // Material PBR panel mounted inside materialControls
  assert.ok(byDataset(root, 'materialPbrPanel', 'true'));

  // Timeline controls & drawer mounted above rows inside footer
  const footer = root.querySelector('.crucible-studio-timeline-dock');
  assert.ok(footer.querySelector('.crucible-studio-timeline-controls'));
  assert.ok(footer.querySelector('.crucible-studio-motion-drawer'));

  // importInput accepts expanded formats
  const importInput = root.querySelectorAll('input').find(input => input.type === 'file' && input.multiple);
  assert.ok(importInput);
  assert.equal(importInput.accept, STUDIO_IMPORT_ACCEPT);

  // Add menu renders grouped Generators submenu headers and adds procedural terrain
  assert.deepEqual(
    root.querySelectorAll('#crucible-studio-pop-add .crucible-studio-menu-group-title').map(element => element.textContent),
    ['Curve', 'Terrain', 'Tree', 'SDF', 'Floor Plan', 'Instances', 'Nature', 'FX & Cloud'],
  );
  const terrainButton = root.querySelectorAll('#crucible-studio-pop-add button').find(button => button.textContent === 'Terrain');
  assert.ok(terrainButton);
  terrainButton.click();
  for (let tick = 0; tick < 50 && !studio.exportRecipe().geometries.some(geo => geo.type === 'terrain'); tick += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(studio.exportRecipe().geometries.some(geo => geo.type === 'terrain'));

  // Timeline NLA section labels Start, Weight, and Blend inputs clearly
  const nlaLabels = footer.querySelector('.crucible-studio-motion-add').querySelectorAll('.crucible-studio-timeline-label').map(element => element.textContent);
  assert.deepEqual(nlaLabels, ['Start', 'Weight', 'Blend']);

  // Effects dither operation works in agent-scene
  studio.controller.applyImportOperations([{ type: 'set-effects', effects: { dither: true } }]);
  assert.equal(studio.exportRecipe().effects.dither, true);

  // Edit mode R/S toolbar triggers interactive transform tool without throwing
  studio.selectNode('box-1');
  dispatch(dom.document, 'keydown', { key: 'Tab' });
  for (let tick = 0; tick < 200 && root.dataset.meshEdit !== 'true'; tick += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(root.dataset.meshEdit, 'true');
  byDataset(root, 'tool', 'rotate').click();
  dispatch(dom.document, 'keydown', { key: 'Escape' });
  byDataset(root, 'tool', 'scale').click();
  dispatch(dom.document, 'keydown', { key: 'Escape' });
  byDataset(root, 'tool', 'select').click();
  dispatch(dom.document, 'keydown', { key: 'Tab' });
  assert.equal(root.dataset.meshEdit, 'false');

  // Switch to modifiers tab and verify PBR panel syncs
  studio.setActiveTab('modifiers');
  studio.setActiveTab('sim-rig');
  assert.equal(studio.controller.activeTab, 'sim-rig');
  const simAddButton = byDataset(root, 'tab', 'sim-rig') && root.querySelector('.crucible-studio-sim-add');
  const simPopover = root.querySelector('.crucible-studio-sim-popover');
  simAddButton.box = { top: 600, bottom: 640, left: 640, right: 860, width: 220, height: 40 };
  simPopover.box = { top: 0, bottom: 240, left: 0, right: 350, width: 350, height: 240 };
  simAddButton.click();
  assert.equal(simPopover.dataset.placement, 'above');
  assert.equal(simPopover.style.left, '640px');
  assert.equal(simPopover.style.width, '');
  assert.ok(Number.parseInt(simPopover.style.top, 10) >= 12);
  simAddButton.click();

  // Generators cascade submenu uses fixed viewport-clamped coordinates so overflow:auto ancestors never clip it
  const generatorsSubmenu = root.querySelectorAll('#crucible-studio-pop-add .crucible-studio-submenu').find(item => item.children[0]?.textContent?.includes('Generators'));
  assert.ok(generatorsSubmenu);
  const generatorsList = generatorsSubmenu.querySelector('.crucible-studio-submenu-list');
  generatorsSubmenu.box = { top: 200, bottom: 224, left: 100, right: 280, width: 180, height: 24 };
  generatorsList.box = { top: 0, bottom: 320, left: 0, right: 200, width: 200, height: 320 };
  dispatch(generatorsSubmenu, 'pointerenter');
  assert.equal(generatorsSubmenu.dataset.side, 'end');
  assert.equal(generatorsList.style.left, '284px');
  assert.equal(generatorsList.style.top, '196px');
  // Near right/bottom viewport edge flips left and clamps vertically inside viewport
  dom.document.defaultView.innerWidth = 900;
  dom.document.defaultView.innerHeight = 680;
  generatorsSubmenu.box = { top: 520, bottom: 544, left: 680, right: 860, width: 180, height: 24 };
  dispatch(generatorsSubmenu, 'focusin');
  assert.equal(generatorsSubmenu.dataset.side, 'start');
  assert.equal(generatorsList.style.left, '476px');
  assert.equal(generatorsList.style.top, '352px');
  // Below-anchored fixed sim popover clamps inside 900x680 viewport too
  simAddButton.box = { top: 100, bottom: 132, left: 720, right: 940, width: 220, height: 32 };
  simAddButton.click();
  assert.equal(simPopover.dataset.placement, undefined);
  assert.equal(simPopover.style.left, '538px');
  assert.equal(simPopover.style.top, '136px');
  simAddButton.click();

  // The sculpt bar labels Sym and the Topology section of the panel labels Res
  studio.selectNode('box-1');
  dispatch(dom.document, 'keydown', { key: 'b' });
  for (let tick = 0; tick < 200 && root.dataset.sculptMode !== 'true'; tick += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  const sculptBar = root.querySelector('.crucible-studio-sculpt-bar');
  const sculptPanel = root.querySelector('.crucible-studio-sculpt-panel');
  assert.ok(sculptPanel.querySelectorAll('span').some(span => span.textContent === 'Res'));
  assert.ok(sculptBar.querySelectorAll('span').some(span => span.textContent === 'Sym'));
  dispatch(dom.document, 'keydown', { key: 'Escape' });

  // Shell command opens export workspace
  dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'file.export' } });
  assert.equal(root.dataset.workspace, 'export');

  // Shell command opens bake popover
  dispatch(dom.document, 'crucible-shell:command', { detail: { command: 'bake.open' } });
  const bakePopover = root.querySelector('.crucible-studio-bake-popover');
  assert.ok(bakePopover && !bakePopover.hidden);

  // Exercise UI desktop shell bridge commands (export/bake pipelines are covered in unit tests above without hanging full-res jobs)
  for (const command of ['edit.preferences', 'help.quickSetup', 'help.shortcuts']) {
    const evt = dispatch(dom.document, 'crucible-shell:command', { detail: { command } });
    assert.equal(evt.defaultPrevented, true);
  }
});
