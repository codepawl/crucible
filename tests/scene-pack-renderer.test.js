import assert from 'node:assert/strict';
import test from 'node:test';

import * as realPolicy from '../src/device-policy.js';
import * as support from '../src/glaze-webgpu-support.js';
import { createPackRenderer, openPackRenderer } from '../src/scene-pack-renderer.js';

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
const RENDERER_OPTIONS = Object.freeze({ ground: false, hdr: true, compactColor: true, depth: true, world: false, environment: {}, shadowBounds: undefined });
const FRAME = Object.freeze({ eye: [0, 1, 4], target: [0, 0, 0], environment: {}, effects: {}, exposure: 1, time: 0 });

// Fakes for the two renderers and the page, so the policy runs in Node with no GPU. Each WebGPU renderer owns a `lost` promise a test settles.
function makeRig({ probe = PROBE_BOTH, webGpuFails = null, drawFailures = [] } = {}) {
  const rig = { webGpuOptions: [], webGl2Options: [], loads: { webgpu: 0, webgl2: 0 }, devices: [], canvases: [], discarded: [], renderers: [], draws: [], probe };
  class FakeRenderer {
    constructor(kind, options) {
      this.kind = kind;
      this.options = options;
      this.disposed = false;
      this.samples = 4;
      this.hdr = true;
      this.stats = { geometryBytes: 0, textureBytes: 0 };
      this.resizes = [];
      this.canvas = null;
      rig.renderers.push(this);
    }

    resize(width, height) {
      this.resizes.push([width, height]);
      if (width !== undefined) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
    }

    render(frame) {
      rig.draws.push({ kind: this.kind, frame });
      const failure = drawFailures.shift();
      if (failure && this.kind === failure.kind) throw new Error(failure.message);
    }

    dispose() {
      this.disposed = true;
    }
  }
  rig.modules = {
    loadPolicy: async () => ({ ...realPolicy, probeDevices: async () => rig.probe, backendPreference: () => 'auto' }),
    loadSupport: async () => support,
    loadWebGpuRenderer: async () => {
      rig.loads.webgpu += 1;
      return {
        createGlazeRenderer: async (canvas, parts, options) => {
          if (webGpuFails) throw new Error(webGpuFails);
          rig.webGpuOptions.push(options);
          const renderer = new FakeRenderer('webgpu', options);
          renderer.canvas = canvas;
          let lose;
          renderer.device = { limits: { maxTextureDimension2D: 8192 }, lost: new Promise(resolve => { lose = resolve; }) };
          renderer.lose = reason => lose({ reason, message: 'gone' });
          rig.devices.push(renderer);
          return renderer;
        },
      };
    },
    loadWebGl2Renderer: async () => {
      rig.loads.webgl2 += 1;
      return {
        CrucibleRenderer: class extends FakeRenderer {
          constructor(canvas, parts, options) {
            super('webgl2', options);
            this.canvas = canvas;
            rig.webGl2Options.push(options);
          }
        },
      };
    },
  };
  rig.config = (extra = {}) => ({
    parts: [],
    rendererOptions: { ...RENDERER_OPTIONS },
    frame: { ...FRAME },
    createCanvas: () => {
      const canvas = { id: rig.canvases.length, clientWidth: 100, clientHeight: 50, width: 300, height: 150 };
      rig.canvases.push(canvas);
      return canvas;
    },
    discardCanvas: canvas => rig.discarded.push(canvas.id),
    modules: rig.modules,
    ...extra,
  });
  return rig;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('auto draws a supported scene on WebGPU and never loads the WebGL2 renderer', async () => {
  const rig = makeRig();
  const opened = await openPackRenderer(rig.config());
  assert.equal(opened.device.backend, 'webgpu');
  assert.equal(opened.device.requested, 'auto');
  assert.deepEqual(opened.device.tried, []);
  assert.equal(rig.loads.webgl2, 0);
  assert.equal(rig.webGpuOptions[0].backend, 'webgpu');
  assert.equal('depth' in rig.webGpuOptions[0], false, 'the WebGPU renderer reads no depth target');
  assert.equal(rig.webGpuOptions[0].hdr, true);
});

test('a page without WebGPU draws on WebGL2 with the same options as before and never loads the WebGPU renderer', async () => {
  const rig = makeRig({ probe: PROBE_WEBGL2_ONLY });
  const opened = await openPackRenderer(rig.config());
  assert.equal(opened.device.backend, 'webgl2');
  assert.match(opened.device.tried[0].reason, /navigator\.gpu is missing/);
  assert.equal(rig.loads.webgpu, 0);
  assert.equal(rig.webGl2Options[0].depth, true);
  assert.equal(rig.webGl2Options[0].pixelRatio, 1.5);
});

test('a scene the support check refuses stays on WebGL2 and says why', async () => {
  const rig = makeRig();
  const opened = await openPackRenderer(rig.config({ rendererOptions: { ...RENDERER_OPTIONS, shading: 'wireframe' } }));
  assert.equal(opened.device.backend, 'webgl2');
  assert.equal(opened.device.tried[0].backend, 'webgpu');
  assert.match(opened.device.tried[0].reason, /shading/);
  assert.equal(rig.webGl2Options[0].shading, 'wireframe');
  assert.equal(rig.webGl2Options[0].depth, true);
});

test('a frame the support check refuses stays on WebGL2 and says why', async () => {
  const rig = makeRig();
  const opened = await openPackRenderer(rig.config({ frame: { ...FRAME, outputFramebuffer: {} } }));
  assert.equal(opened.device.backend, 'webgl2');
  assert.match(opened.device.tried[0].reason, /output framebuffers/);
});

test('an explicit webgpu that the scene cannot use throws and opens no canvas', async () => {
  const rig = makeRig();
  await assert.rejects(
    openPackRenderer(rig.config({ backend: 'webgpu', rendererOptions: { ...RENDERER_OPTIONS, shading: 'wireframe' } })),
    /No device could run backend "webgpu".*shading/s,
  );
  assert.equal(rig.canvases.length, 0);
  assert.equal(rig.loads.webgl2, 0);
});

test('an explicit webgl2 skips WebGPU even when it is available', async () => {
  const rig = makeRig();
  const opened = await openPackRenderer(rig.config({ backend: 'webgl2' }));
  assert.equal(opened.device.backend, 'webgl2');
  assert.equal(rig.loads.webgpu, 0);
});

test('a WebGPU renderer that fails to open falls back on a fresh canvas and drops the first', async () => {
  const rig = makeRig({ webGpuFails: 'adapter lost during start-up' });
  const opened = await openPackRenderer(rig.config());
  assert.equal(opened.device.backend, 'webgl2');
  assert.match(opened.device.tried[0].reason, /adapter lost during start-up/);
  assert.deepEqual(rig.discarded, [0], 'the canvas that asked for a webgpu context is not reused');
  assert.equal(opened.canvas.id, 1);
});

test('the WebGPU wrapper sizes the canvas like WebGL2 does and resizes only when the size changes', async () => {
  const rig = makeRig();
  const opened = await openPackRenderer(rig.config());
  opened.renderer.resize();
  opened.renderer.resize();
  assert.deepEqual(rig.devices[0].resizes, [[150, 75]]);
  opened.canvas.clientWidth = 200;
  opened.renderer.resize();
  assert.deepEqual(rig.devices[0].resizes.at(-1), [300, 75]);
});

test('a lost device rebuilds on a fresh WebGPU device and swaps the canvas only when the new renderer is ready', async () => {
  const rig = makeRig();
  const rebuilt = [];
  const handle = await createPackRenderer(rig.config({ onRebuilt: event => rebuilt.push(event) }));
  assert.equal(handle.device.backend, 'webgpu');
  assert.equal(handle.draw(FRAME), true);
  rig.devices[0].lose('unknown');
  await settle();
  assert.equal(rig.devices.length, 2, 'the first loss tries WebGPU again');
  assert.equal(handle.device.backend, 'webgpu');
  assert.equal(rig.renderers[0].disposed, true);
  assert.deepEqual(rig.discarded, [0], 'the old canvas goes after the new one is ready');
  assert.equal(handle.canvas.id, 1);
  assert.equal(rebuilt.length, 1);
  assert.match(rebuilt[0].reason, /device was lost \(unknown\)/);
  assert.equal(handle.draw(FRAME), true);
});

test('a second loss stays on WebGL2 and keeps the reason', async () => {
  const rig = makeRig();
  const handle = await createPackRenderer(rig.config());
  rig.devices[0].lose('unknown');
  await settle();
  rig.devices[1].lose('destroyed');
  await settle();
  assert.equal(handle.device.backend, 'webgl2');
  assert.match(handle.device.tried[0].reason, /device was lost \(destroyed\)/);
  assert.equal(handle.draw(FRAME), true);
  assert.deepEqual(rig.discarded, [0, 1]);
});

test('draw reports false while the renderer rebuilds, so the page draws nothing on a dead device', async () => {
  const rig = makeRig();
  const handle = await createPackRenderer(rig.config());
  rig.devices[0].lose('unknown');
  await Promise.resolve();
  await Promise.resolve();
  const drawsBefore = rig.draws.length;
  assert.equal(handle.draw(FRAME), false);
  assert.equal(rig.draws.length, drawsBefore);
  await settle();
  assert.equal(handle.draw(FRAME), true);
});

test('a WebGPU frame that throws moves the scene to WebGL2 for good', async () => {
  const rig = makeRig({ drawFailures: [{ kind: 'webgpu', message: 'validation error in the post pass' }] });
  const rebuilt = [];
  const handle = await createPackRenderer(rig.config({ onRebuilt: event => rebuilt.push(event) }));
  assert.equal(handle.draw(FRAME), false);
  await settle();
  assert.equal(handle.device.backend, 'webgl2');
  assert.match(handle.device.tried[0].reason, /drawing on WebGPU failed: validation error in the post pass/);
  assert.equal(rebuilt.length, 1);
  assert.equal(handle.draw(FRAME), true);
});

test('a WebGL2 frame that throws is not hidden', async () => {
  const rig = makeRig({ probe: PROBE_WEBGL2_ONLY, drawFailures: [{ kind: 'webgl2', message: 'context lost' }] });
  const handle = await createPackRenderer(rig.config());
  assert.throws(() => handle.draw(FRAME), /context lost/);
});

test('a rebuild that no device can answer reports through onFailed', async () => {
  const rig = makeRig();
  const failures = [];
  const handle = await createPackRenderer(rig.config({ onFailed: error => failures.push(error.message) }));
  rig.probe = { ...PROBE_WEBGL2_ONLY, webgl2: { available: false, reason: 'WebGL2 is off' } };
  rig.devices[0].lose('unknown');
  await settle();
  assert.equal(failures.length, 1);
  assert.match(failures[0], /No device could run backend "auto"/);
  assert.equal(handle.draw(FRAME), false);
});

test('dispose frees the renderer and its canvas, and a rebuild that finishes after it frees its own', async () => {
  const rig = makeRig();
  const handle = await createPackRenderer(rig.config());
  handle.dispose();
  assert.equal(rig.renderers[0].disposed, true);
  assert.deepEqual(rig.discarded, [0]);
  rig.devices[0].lose('unknown');
  await settle();
  assert.equal(rig.devices.length, 1, 'a disposed handle does not rebuild');

  const second = makeRig();
  const racing = await createPackRenderer(second.config());
  second.devices[0].lose('unknown');
  await Promise.resolve();
  await Promise.resolve();
  racing.dispose();
  await settle();
  assert.equal(second.renderers.every(renderer => renderer.disposed), true);
  assert.deepEqual(second.discarded.sort(), [0, 1]);
});
