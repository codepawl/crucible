import test from 'node:test';
import assert from 'node:assert/strict';
import { layerTextureSupport } from '../src/shader-registry.js';
import { attachWaterReflection } from '../src/water-reflection.js';
import '../src/world-material-shader.js';

function waterRig() {
  const water = {
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]),
    geometry: { positions: new Float32Array([-1, 0, -1, 1, 0, 1]) },
    material: { tag: 'water', alphaMode: 'blend', ripples: { strength: 0.5, speed: 1 } },
  };
  const sheet = { parts: [water] };
  const rock = { parts: [{ material: { tag: 'surface' } }] };
  const calls = [];
  const context = new Proxy({
    getUniformLocation: (program, name) => name,
    isEnabled: () => context.blending,
    FRAMEBUFFER_COMPLETE: 1,
    FRAMEBUFFER: 36160,
    DEPTH_ATTACHMENT: 36096,
    checkFramebufferStatus: () => 1,
    blending: false,
  }, {
    get: (target, name) => target[name] ?? ((...values) => calls.push([name, ...values])),
  });
  let scans = 0;
  const mirrors = [];
  const renderer = {
    get batches() {
      scans++;
      return [rock, sheet];
    },
    renderRevision: 1, context, program: {}, shaderFeatures: new Set(['water', 'waterReflection']),
    frameTexture: {}, canvas: { width: 8, height: 8 }, viewProjection: new Float32Array(16),
    render(frame) {
      if (frame.reflectionTarget) mirrors.push(frame.reflectionTarget);
    },
  };
  const bind = batch => layerTextureSupport.bind(renderer, { 20: batch === sheet }, [], batch);
  const values = name => calls.filter(call => call[1] === name).map(call => call[2]);
  return { renderer, rock, sheet, bind, values, mirrors, scanCount: () => scans, resolves: () => calls.filter(call => call[0] === 'blitFramebuffer').length };
}

test('a water pass scans the scene once, resolves on blend and restores the default style after water', () => {
  const { renderer, bind, rock, sheet, values, scanCount, resolves } = waterRig();
  for (let index = 0; index < 100; index++) bind(rock);
  assert.equal(scanCount(), 1);
  assert.equal(resolves(), 0);
  renderer.context.blending = true;
  bind(sheet);
  bind(rock);
  bind(rock);
  assert.equal(scanCount(), 1);
  assert.deepEqual(values('waterBody'), [2]);
  assert.deepEqual(values('waterRipples'), [1, 0.5, 1]);
  assert.equal(resolves(), 1);
  sheet.parts[0].matrix[13] = 3;
  renderer.renderRevision++;
  bind(sheet);
  assert.equal(resolves(), 2);
  renderer.program = {};
  bind(sheet);
  assert.deepEqual(values('waterBody'), [2, 3, 3]);
});

test('a mirror or auxiliary pass skips the volume scan and the next lit pass sends the actual water level', () => {
  const { renderer, bind, rock, values, scanCount } = waterRig();
  renderer.mirrorCulling = {};
  bind(rock);
  renderer.mirrorCulling = null;
  renderer.renderingPass = true;
  renderer.renderRevision++;
  bind(rock);
  assert.equal(scanCount(), 0);
  renderer.renderingPass = false;
  renderer.renderRevision++;
  bind(rock);
  assert.deepEqual(values('waterBody'), [0, 0, 2]);
  assert.equal(scanCount(), 1);
});

test('only the mirror colour persists and sampling toggles at material boundaries', () => {
  const { renderer, bind, rock, sheet, values, mirrors } = waterRig();
  const detach = attachWaterReflection(renderer, { height: 2 });
  renderer.render({ eye: [0, 10, 0] });
  let discarded;
  renderer.context.invalidateFramebuffer = (target, attachments) => { discarded = [target, attachments]; };
  mirrors[0].discardDepth();
  assert.deepEqual(discarded, [renderer.context.FRAMEBUFFER, [renderer.context.DEPTH_ATTACHMENT]]);
  bind(rock);
  bind(rock);
  bind(sheet);
  bind(rock);
  renderer.renderRevision++;
  bind(rock);
  assert.deepEqual(values('waterClip'), [2, 2]);
  assert.deepEqual(values('waterReflectionEnabled'), [0, 1, 0, 0]);
  detach();
});
