import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import * as realPolicy from '../src/device-policy.js';
import * as support from '../src/glaze-webgpu-support.js';
import { installMeshBlend } from '../src/mesh-blend.js';
import { installUserPasses } from '../src/user-pass.js';
import { createCadGridFloor, createShowcaseLighting } from '../src/showcase-viewer.js';
import {
  createViewerRenderer,
  openViewerRenderer,
  replaceDomCanvas,
  wrapWebGpuViewerRenderer,
} from '../src/viewer-renderer.js';

const PROBE_BOTH = Object.freeze({
  webgpu: { available: true, gpu: 'nvidia ampere', software: false },
  webgl2: { available: true, gpu: 'angle', software: false },
  wasm: { available: true },
});
const PROBE_WEBGL2_ONLY = Object.freeze({
  webgpu: { available: false, gpu: null, software: false, reason: 'navigator.gpu is missing on this page' },
  webgl2: { available: true, gpu: 'angle', software: false },
  wasm: { available: true },
});
const PROBE_SOFTWARE_WEBGPU = Object.freeze({
  webgpu: { available: true, gpu: 'swiftshader', software: true },
  webgl2: { available: true, gpu: 'angle', software: false },
  wasm: { available: true },
});

const SIMPLE_PART = Object.freeze({
  name: 'Unit box',
  geometry: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  },
  matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  material: { tag: 'surface', color: [0.8, 0.8, 0.8], metallic: 0, roughness: 0.5, emission: 0 },
});
const BASE_OPTIONS = Object.freeze({ ground: false, hdr: true, samples: 4, pixelRatio: 1.25, memoryBudgetMiB: 256 });
const BASE_FRAME = Object.freeze({ eye: [0, 1, 4], target: [0, 0, 0], exposure: 1, effects: {} });

function makeDomCanvas(id, { clientWidth = 200, clientHeight = 100 } = {}) {
  const state = {
    id,
    clientWidth,
    clientHeight,
    width: 300,
    height: 150,
    replacedBy: null,
    cloneNode() {
      return makeDomCanvas(`${state.id}-clone`, { clientWidth: state.clientWidth, clientHeight: state.clientHeight });
    },
    replaceWith(next) {
      state.replacedBy = next;
    },
  };
  return state;
}

function makeRig({ probe = PROBE_BOTH, preference = 'auto', webGpuFails = null, drawFailures = [] } = {}) {
  const rig = {
    probe,
    preference,
    loads: { policy: 0, support: 0, webgpu: 0, webgl2: 0 },
    webGpuOptions: [],
    webGl2Options: [],
    installedPasses: [],
    devices: [],
    renderers: [],
    draws: [],
    canvasChanges: [],
  };

  class FakeRawRenderer {
    constructor(kind, canvas, parts, options) {
      this.kind = kind;
      this.canvas = canvas;
      this.parts = parts;
      this.options = options;
      this.disposed = false;
      this.samples = options.samples ?? 4;
      this.hdr = Boolean(options.hdr);
      this.world = Boolean(options.world);
      this.pixelRatio = options.pixelRatio ?? 1.5;
      this.batches = [{ parts }];
      this.stats = { geometryBytes: 1024, textureBytes: 2048, gpuTimeMs: null };
      this.assemblyAmount = 0;
      this.shadowTexture = {};
      this.projection = new Float32Array(16);
      this.view = new Float32Array(16);
      this.viewProjection = new Float32Array(16);
      this.inverseViewProjection = new Float32Array(16);
      this.postStages = [];
      this.resizes = [];
      this.updates = [];
      rig.renderers.push(this);
    }

    resize(width, height) {
      this.resizes.push([width, height]);
      if (width !== undefined) this.canvas.width = width;
      if (height !== undefined) this.canvas.height = height;
    }

    render(frame) {
      rig.draws.push({ kind: this.kind, frame });
      const failure = drawFailures.shift();
      if (failure && this.kind === failure.kind) throw new Error(failure.message);
    }

    updateParts(nextParts) {
      this.updates.push(nextParts);
    }

    dispose() {
      this.disposed = true;
    }
  }

  rig.modules = {
    loadPolicy: async () => {
      rig.loads.policy += 1;
      return { ...realPolicy, probeDevices: async () => rig.probe, backendPreference: () => rig.preference };
    },
    loadSupport: async () => {
      rig.loads.support += 1;
      return support;
    },
    loadWebGpuRenderer: async () => {
      rig.loads.webgpu += 1;
      return {
        createGlazeRenderer: async (canvas, parts, options) => {
          if (webGpuFails) throw new Error(webGpuFails);
          rig.webGpuOptions.push(options);
          const raw = new FakeRawRenderer('webgpu', canvas, parts, options);
          let triggerLoss;
          raw.device = {
            limits: { maxTextureDimension2D: 8192 },
            lost: new Promise(resolve => { triggerLoss = resolve; }),
          };
          raw.lose = reason => triggerLoss({ reason, message: 'device lost' });
          rig.devices.push(raw);
          return raw;
        },
      };
    },
    loadWebGl2Renderer: async () => {
      rig.loads.webgl2 += 1;
      return {
        CrucibleRenderer: class extends FakeRawRenderer {
          constructor(canvas, parts, options) {
            super('webgl2', canvas, parts, options);
            rig.webGl2Options.push(options);
          }
        },
      };
    },
  };

  rig.config = (extra = {}) => ({
    canvas: makeDomCanvas('viewport'),
    parts: [SIMPLE_PART],
    rendererOptions: { ...BASE_OPTIONS },
    frame: { ...BASE_FRAME },
    onCanvasChange: (next, previous) => rig.canvasChanges.push([previous.id, next.id]),
    modules: rig.modules,
    ...extra,
  });

  return rig;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('auto picks WebGPU for supported scenes without loading WebGL2', async () => {
  const rig = makeRig();
  const opened = await openViewerRenderer(rig.config());
  assert.equal(opened.device.backend, 'webgpu');
  assert.equal(opened.device.requested, 'auto');
  assert.deepEqual(opened.device.tried, []);
  assert.equal(opened.renderer.deviceReport.backend, 'webgpu');
  assert.equal(rig.loads.webgpu, 1);
  assert.equal(rig.loads.webgl2, 0);
  assert.equal(opened.renderer.partCount, 1);
  assert.equal(opened.renderer.triangles, 1);
  assert.ok(opened.renderer.memoryPlan.estimatedBytes > 0);
});

test('auto skips loading WebGPU support and renderer when WebGPU is unavailable or software', async () => {
  const unavailable = makeRig({ probe: PROBE_WEBGL2_ONLY });
  const first = await openViewerRenderer(unavailable.config());
  assert.equal(first.device.backend, 'webgl2');
  assert.match(first.device.tried[0].reason, /navigator\.gpu is missing/);
  assert.equal(unavailable.loads.support, 0);
  assert.equal(unavailable.loads.webgpu, 0);
  assert.equal(unavailable.loads.webgl2, 1);

  const software = makeRig({ probe: PROBE_SOFTWARE_WEBGPU });
  const second = await openViewerRenderer(software.config());
  assert.equal(second.device.backend, 'webgl2');
  assert.match(second.device.tried[0].reason, /software adapter/);
  assert.equal(software.loads.support, 0);
  assert.equal(software.loads.webgpu, 0);
});

test('explicit webgl2 preference never loads WebGPU support or renderer modules', async () => {
  const rig = makeRig({ preference: 'webgl2' });
  const opened = await openViewerRenderer(rig.config());
  assert.equal(opened.device.backend, 'webgl2');
  assert.equal(opened.device.requested, 'webgl2');
  assert.equal(rig.loads.support, 0);
  assert.equal(rig.loads.webgpu, 0);
  assert.equal(rig.loads.webgl2, 1);
});

test('WebGL2-only passes and unsupported frames fall back to WebGL2 with reasons in device.tried', async () => {
  const webGl2OnlyRig = makeRig();
  let installedOn = null;
  const webGl2OnlyPass = renderer => { installedOn = renderer; };
  webGl2OnlyPass.backends = ['webgl2'];
  const openedPass = await openViewerRenderer(webGl2OnlyRig.config({
    rendererOptions: { ...BASE_OPTIONS, passes: [webGl2OnlyPass] },
  }));
  assert.equal(openedPass.device.backend, 'webgl2');
  assert.match(openedPass.device.tried[0].reason, /installed render passes require WebGL2/);
  assert.equal(installedOn, openedPass.renderer);
  assert.equal(webGl2OnlyRig.loads.webgpu, 0);

  const frameRig = makeRig();
  const openedFrame = await openViewerRenderer(frameRig.config({
    frame: { ...BASE_FRAME, effects: { sunRays: { intensity: 0.4, spread: 0.7 } } },
  }));
  assert.equal(openedFrame.device.backend, 'webgl2');
  assert.match(openedFrame.device.tried[0].reason, /effects\.sunRays/);
  assert.equal(frameRig.loads.webgpu, 0);

  const meshBlendRig = makeRig();
  const openedBlend = await openViewerRenderer(meshBlendRig.config({
    rendererOptions: { ...BASE_OPTIONS, passes: [installMeshBlend, installUserPasses] },
  }));
  assert.equal(openedBlend.device.backend, 'webgpu');
  assert.equal(meshBlendRig.loads.webgl2, 0);
});

test('explicit webgpu throws on unsupported scenes without falling back to WebGL2', async () => {
  const rig = makeRig();
  const webGl2OnlyPass = Object.assign(() => {}, { backends: ['webgl2'] });
  await assert.rejects(
    openViewerRenderer(rig.config({
      backend: 'webgpu',
      rendererOptions: { ...BASE_OPTIONS, passes: [webGl2OnlyPass] },
    })),
    /No device could run backend "webgpu".*installed render passes require WebGL2/s,
  );
  assert.equal(rig.loads.webgl2, 0);
});

test('WebGPU start-up failure swaps DOM canvas and falls back cleanly to WebGL2', async () => {
  const rig = makeRig({ webGpuFails: 'adapter lost at startup' });
  const initialCanvas = makeDomCanvas('viewport');
  const opened = await openViewerRenderer(rig.config({ canvas: initialCanvas }));
  assert.equal(opened.device.backend, 'webgl2');
  assert.match(opened.device.tried[0].reason, /adapter lost at startup/);
  assert.notEqual(opened.canvas, initialCanvas);
  assert.equal(initialCanvas.replacedBy, opened.canvas);
  assert.deepEqual(rig.canvasChanges, [['viewport', 'viewport-clone']]);
});

test('switching backend on the same canvas replaces the DOM canvas to avoid context-type locks', async () => {
  const rig = makeRig();
  const sharedCanvas = makeDomCanvas('showcase-viewport');
  const first = await openViewerRenderer(rig.config({ canvas: sharedCanvas }));
  assert.equal(first.device.backend, 'webgpu');
  assert.equal(first.canvas, sharedCanvas);

  const second = await openViewerRenderer(rig.config({ canvas: first.canvas, backend: 'webgl2' }));
  assert.equal(second.device.backend, 'webgl2');
  assert.notEqual(second.canvas, first.canvas);
  assert.equal(sharedCanvas.replacedBy, second.canvas);
});

test('createViewerRenderer recovers from WebGPU device loss and draw failures', async () => {
  const rig = makeRig();
  const rebuilt = [];
  const handle = await createViewerRenderer(rig.config({
    onRebuilt: event => rebuilt.push(event),
  }));
  assert.equal(handle.device.backend, 'webgpu');
  assert.equal(handle.draw(BASE_FRAME), true);
  // First loss retries WebGPU on a fresh canvas.
  rig.devices[0].lose('unknown');
  await settle();
  assert.equal(handle.device.backend, 'webgpu');
  assert.equal(rig.devices.length, 2);
  assert.equal(rebuilt.length, 1);
  assert.match(rebuilt[0].reason, /device was lost \(unknown\)/);

  // Second loss moves to WebGL2 for the rest of the session.
  rig.devices[1].lose('destroyed');
  await settle();
  assert.equal(handle.device.backend, 'webgl2');
  assert.match(handle.device.tried[0].reason, /device was lost \(destroyed\)/);
  assert.equal(rebuilt.length, 2);
  assert.equal(handle.draw(BASE_FRAME), true);

  handle.dispose();
  assert.equal(rig.renderers.every(entry => entry.disposed), true);
});

test('createViewerRenderer moves to WebGL2 when a WebGPU draw throws or fallbackToWebGl2 is requested', async () => {
  const drawErrorRig = makeRig({ drawFailures: [{ kind: 'webgpu', message: 'pipeline error' }] });
  const handle = await createViewerRenderer(drawErrorRig.config());
  assert.equal(handle.draw(BASE_FRAME), false);
  await settle();
  assert.equal(handle.device.backend, 'webgl2');
  assert.match(handle.device.tried[0].reason, /drawing on WebGPU failed: pipeline error/);
  assert.equal(handle.draw(BASE_FRAME), true);
  handle.dispose();

  const manualRig = makeRig();
  const manual = await createViewerRenderer(manualRig.config());
  assert.equal(manual.device.backend, 'webgpu');
  const switched = await manual.fallbackToWebGl2('post steps require WebGL2');
  assert.equal(switched, true);
  assert.equal(manual.device.backend, 'webgl2');
  assert.match(manual.device.tried[0].reason, /post steps require WebGL2/);
  manual.dispose();
});

test('wrapWebGpuViewerRenderer matches WebGL2 default perspective FOV and zero-arg resize', async () => {
  const canvas = makeDomCanvas('viewport', { clientWidth: 400, clientHeight: 200 });
  const raw = {
    canvas,
    world: false,
    hdr: true,
    samples: 4,
    pixelRatio: 1.5,
    batches: [{}],
    stats: { geometryBytes: 0, textureBytes: 0, gpuTimeMs: 1.25 },
    device: { limits: { maxTextureDimension2D: 8192 } },
    resizes: [],
    rendered: [],
    resize(width, height) {
      this.resizes.push([width, height]);
      canvas.width = width;
      canvas.height = height;
    },
    render(frame) {
      this.rendered.push(frame);
    },
    updateParts() {},
    dispose() {},
  };
  const wrapped = wrapWebGpuViewerRenderer(raw, canvas, [SIMPLE_PART], { pixelRatio: 1.5, hdr: true });
  assert.deepEqual(raw.resizes, [[600, 300]]);
  wrapped.resize();
  assert.equal(raw.resizes.length, 1);
  wrapped.pixelRatio = 1;
  wrapped.resize();
  assert.deepEqual(raw.resizes.at(-1), [400, 200]);
  wrapped.memoryBudgetMiB = 64;
  assert.equal(wrapped.memoryBudgetMiB, 64);
  wrapped.resize();
  assert.ok(wrapped.memoryPlan.estimatedBytes <= 64 * 1024 ** 2);
  wrapped.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  assert.ok(Math.abs(raw.rendered[0].fov - (180 / 5.5)) < 1e-6);
  wrapped.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 60 });
  assert.equal(raw.rendered[1].fov, 60);
  await wrapped.programsReady();
  await wrapped.prepareFrame({ eye: [0, 1, 4], target: [0, 0, 0] });
  assert.equal(raw.rendered.length, 3);
  assert.equal(wrapped.gpuMilliseconds, 1.25);
  assert.equal(typeof wrapped.cpuMilliseconds, 'number');
  assert.equal(replaceDomCanvas(null), null);
});

test('wrapWebGpuViewerRenderer forwards WebGPU renderer properties and methods cleanly', async () => {
  const calls = [];
  const canvas = makeDomCanvas('viewport', { clientWidth: 200, clientHeight: 100 });
  const raw = {
    canvas,
    backend: { name: 'webgpu' },
    device: { limits: { maxTextureDimension2D: 8192 } },
    disposed: false,
    world: true,
    hdr: true,
    samples: 4,
    pixelRatio: 1,
    batches: [{}],
    stats: { geometryBytes: 12, textureBytes: 34, gpuTimeMs: null },
    assemblyAmount: 0.5,
    shadowTexture: { id: 'shadow' },
    projection: new Float32Array(16),
    view: new Float32Array(16),
    viewProjection: new Float32Array(16),
    inverseViewProjection: new Float32Array(16),
    postStages: [],
    meshBlend: { active: true },
    userPasses: { set() {} },
    passSupport: { ok: true },
    resize(width, height) {
      calls.push(['resize', width, height]);
      canvas.width = width;
      canvas.height = height;
    },
    render(frame) { calls.push(['render', frame.fov]); },
    updateParts(next) { calls.push(['updateParts', next.length]); },
    updatePartVertices(part) { calls.push(['updatePartVertices', part.name]); },
    dispose() { this.disposed = true; calls.push(['dispose']); },
    setClipPlanes(planes) { calls.push(['setClipPlanes', planes.length]); },
    readObjectIds: async () => new Uint8Array(4),
    readAutoExposure: async () => ({ exposure: 1 }),
    objectIdTable: async () => ({ names: [] }),
    memoryReport: () => ({ totalBytes: 46 }),
    readDepth: async () => new Float32Array(1),
    readFloatPixels: async () => new Float32Array(4),
    drawOverlayCanvas() { calls.push(['drawOverlayCanvas']); },
    setFogField() { calls.push(['setFogField']); },
    attachWebGpuWaterReflection() { calls.push(['attachWebGpuWaterReflection']); return () => {}; },
    installWebGpuMeshBlend() { calls.push(['installWebGpuMeshBlend']); return raw; },
    installWebGpuRain() { calls.push(['installWebGpuRain']); return raw; },
    installWebGpuRenderPasses() { calls.push(['installWebGpuRenderPasses']); return raw; },
  };
  const wrapped = wrapWebGpuViewerRenderer(raw, canvas, [SIMPLE_PART], { pixelRatio: 1, hdr: true });
  wrapped.resize(320, 180);
  wrapped.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  wrapped.updateParts([SIMPLE_PART]);
  wrapped.updatePartVertices(SIMPLE_PART);
  wrapped.setClipPlanes([]);
  assert.equal((await wrapped.readObjectIds({})).length, 4);
  assert.equal((await wrapped.readAutoExposure()).exposure, 1);
  assert.deepEqual(await wrapped.objectIdTable(), { names: [] });
  assert.equal(wrapped.memoryReport().totalBytes, 46);
  assert.equal((await wrapped.readDepth()).length, 1);
  assert.equal((await wrapped.readFloatPixels({})).length, 4);
  wrapped.drawOverlayCanvas({});
  wrapped.setFogField(null);
  wrapped.attachWebGpuWaterReflection(null, {});
  wrapped.installWebGpuMeshBlend();
  wrapped.installWebGpuRain();
  wrapped.installWebGpuRenderPasses();
  assert.equal(wrapped.canvas, canvas);
  assert.equal(wrapped.backend, raw.backend);
  assert.equal(wrapped.device, raw.device);
  assert.equal(wrapped.disposed, false);
  assert.equal(wrapped.batches, raw.batches);
  assert.equal(wrapped.stats, raw.stats);
  assert.equal(wrapped.assemblyAmount, 0.5);
  assert.equal(wrapped.shadowTexture, raw.shadowTexture);
  assert.equal(wrapped.projection, raw.projection);
  assert.equal(wrapped.view, raw.view);
  assert.equal(wrapped.viewProjection, raw.viewProjection);
  assert.equal(wrapped.inverseViewProjection, raw.inverseViewProjection);
  assert.equal(wrapped.hdr, true);
  assert.equal(wrapped.world, true);
  assert.equal(wrapped.samples, 4);
  assert.equal(wrapped.postStages, raw.postStages);
  assert.equal(wrapped.meshBlend, raw.meshBlend);
  assert.equal(wrapped.userPasses, raw.userPasses);
  assert.equal(wrapped.passSupport, raw.passSupport);
  assert.equal(wrapped.pixelRatio, 1);
  assert.equal(wrapped.gpuMilliseconds, null);
  wrapped.dispose();
  assert.equal(wrapped.disposed, true);
  assert.ok(calls.some(([name, value]) => name === 'render' && value === 45));
});

test('createViewerRenderer handles createCanvas/discardCanvas, WebGL2 pass installers, onFailed and dispose races', async () => {
  const passRig = makeRig({ probe: PROBE_WEBGL2_ONLY });
  let installedByObject = false;
  const openedObjPass = await openViewerRenderer(passRig.config({
    rendererOptions: {
      ...BASE_OPTIONS,
      passes: [{ install() { installedByObject = true; } }],
    },
  }));
  assert.equal(installedByObject, true);
  assert.equal(openedObjPass.device.backend, 'webgl2');

  await assert.rejects(
    openViewerRenderer(passRig.config({
      rendererOptions: { ...BASE_OPTIONS, passes: ['invalid'] },
    })),
    /Each entry in options\.passes/,
  );

  // WebGL2 draw errors propagate directly without swallowing.
  const webGlDrawRig = makeRig({ probe: PROBE_WEBGL2_ONLY, drawFailures: [{ kind: 'webgl2', message: 'context lost' }] });
  const webGlHandle = await createViewerRenderer(webGlDrawRig.config());
  assert.throws(() => webGlHandle.draw(BASE_FRAME), /context lost/);
  webGlHandle.dispose();
  webGlHandle.dispose();

  // Recovery failure invokes onFailed and stops future draws.
  const failRig = makeRig();
  const failures = [];
  const discarded = [];
  let createdCount = 0;
  const failing = await createViewerRenderer(failRig.config({
    createCanvas: () => makeDomCanvas(`custom-${createdCount++}`),
    discardCanvas: canvas => discarded.push(canvas.id),
    onFailed: error => failures.push(error.message),
  }));
  failRig.probe = { ...PROBE_WEBGL2_ONLY, webgl2: { available: false, reason: 'WebGL2 disabled' } };
  failRig.devices[0].lose('unknown');
  await settle();
  assert.equal(failures.length, 1);
  assert.match(failures[0], /No device could run backend "auto"/);
  assert.equal(failing.draw(BASE_FRAME), false);
  failing.dispose();
  assert.ok(discarded.includes('custom-0'));

  // Disposing mid-recovery cleans up the newly opened renderer and canvas.
  const raceRig = makeRig();
  const raceDiscarded = [];
  let raceCount = 0;
  const racing = await createViewerRenderer(raceRig.config({
    createCanvas: () => makeDomCanvas(`race-${raceCount++}`),
    discardCanvas: canvas => raceDiscarded.push(canvas.id),
    onRebuilt: async () => {
      racing.dispose();
    },
  }));
  assert.equal(racing.recovering, false);
  raceRig.devices[0].lose('unknown');
  await settle();
  assert.equal(raceRig.renderers.every(entry => entry.disposed), true);
  assert.ok(raceDiscarded.includes('race-0'));
  assert.ok(raceDiscarded.includes('race-1'));
});

test('showcase viewer CAD grid and lighting pass WebGPU support checks', () => {
  const floor = createCadGridFloor({ radius: 4, height: 0, theme: 'prototype', textureSize: 64 });
  const lighting = createShowcaseLighting({ theme: 'prototype' });
  const { viewTransform: ignoredViewTransform, ...frameEffects } = lighting.effects;
  void ignoredViewTransform;
  const sceneVerdict = support.supportsWebGpuGlazeScene([SIMPLE_PART, floor], {
    ground: false,
    hdr: true,
    compactColor: false,
    world: false,
    transparent: true,
    viewTransform: 'agx',
    samples: 4,
    pixelRatio: 1,
    environment: lighting.environment,
  });
  assert.equal(sceneVerdict.supported, true, sceneVerdict.reasons.join('; '));
  const frameVerdict = support.supportsWebGpuGlazeFrame({
    eye: [0, 1, 4],
    target: [0, 0, 0],
    exposure: lighting.exposure,
    effects: frameEffects,
  }, { hdr: true });
  assert.equal(frameVerdict.supported, true, frameVerdict.reasons.join('; '));
});

test('explicit blocked.webgpu routes auto to WebGL2 without loading WebGPU modules', async () => {
  const rig = makeRig();
  const opened = await openViewerRenderer(rig.config({
    blocked: { webgpu: 'deferred LOD swapping via setPartLods requires WebGL2 (#4350)' },
  }));
  assert.equal(opened.device.backend, 'webgl2');
  assert.match(opened.device.tried[0].reason, /setPartLods requires WebGL2/);
  assert.equal(rig.loads.support, 0);
  assert.equal(rig.loads.webgpu, 0);
  assert.equal(rig.loads.webgl2, 1);
});

test('all 10 page viewers route through viewer-renderer.js and no other src module calls new CrucibleRenderer', async () => {
  const viewers = [
    'src/asset-viewer.js',
    'src/file-scene.js',
    'src/film-player.js',
    'src/landing-scene.js',
    'src/main.js',
    'src/motion-player.js',
    'src/nature-viewer.js',
    'src/showcase-viewer.js',
    'src/showcase.js',
    'src/view2d.js',
  ];
  for (const relativePath of viewers) {
    const source = await readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
    assert.match(source, /viewer-renderer\.js/, `${relativePath} should use viewer-renderer.js`);
    assert.doesNotMatch(source, /new\s+CrucibleRenderer\b/, `${relativePath} should not instantiate CrucibleRenderer directly`);
  }

  const allowedDirectCallers = new Set([
    'glaze-webgpu-renderer.js',
    'scene-pack-renderer.js',
    'viewer-renderer.js',
  ]);
  const sourceDir = new URL('../src/', import.meta.url);
  const entries = await readdir(sourceDir, { withFileTypes: true });
  const unexpectedCallers = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.js') || allowedDirectCallers.has(entry.name)) continue;
    const source = await readFile(new URL(entry.name, sourceDir), 'utf8');
    if (/\bnew\s+CrucibleRenderer\b/.test(source)) unexpectedCallers.push(`src/${entry.name}`);
  }
  assert.deepEqual(unexpectedCallers, [], `Only device-policy wrappers may construct CrucibleRenderer directly: ${unexpectedCallers.join(', ')}`);
});
