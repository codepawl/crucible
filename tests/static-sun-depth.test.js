import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSunDepth, releaseStaticDepth } from '../src/static-sun-depth.js';
import { RenderTargetLedger } from '../src/render-target-ledger.js';

function fixture() {
  const fixed = {
    cullable: true, alphaMode: 'opaque', castShadow: true, parts: [{ material: { tag: 'gltf' } }],
    indexCount: 3000, instanceCount: 300, bounds: {},
  };
  const moving = { ...fixed, instanceMoved: true };
  const draws = [];
  const copies = [];
  const deleted = [];
  let bound;
  const backend = {
    context: { blitFramebuffer() {} },
    createFramebuffer: () => 'static',
    createTexture: () => 'depth',
    attachDepthTexture() {},
    uploadDepthTexture2D() {},
    bindFramebuffer(framebuffer) { bound = framebuffer; },
    bindTextureUnit() {},
    clearDepthBuffer() {},
    copyDepth(options) { copies.push(options); },
    deleteTexture(texture) { deleted.push(texture); },
    deleteFramebuffer(framebuffer) { deleted.push(framebuffer); },
  };
  const renderer = {
    batches: [fixed, moving], depthProgram: {}, lightProjection: new Float32Array(16),
    shadowFramebuffer: 'live', renderTargets: new RenderTargetLedger(),
    canvas: { width: 800, height: 600 }, samples: 4, memoryBudgetMiB: 128, textureBytes: 0, geometryBytes: 0,
    drawShadowCasters(matrix, size, sun, batches = this.batches) {
      assert.equal(matrix, this.lightProjection);
      assert.equal(sun, true);
      draws.push([bound, batches]);
    },
  };
  function draw(size = 2048) {
    backend.bindFramebuffer('live');
    draws.length = 0;
    drawSunDepth(renderer, backend, size);
    return draws;
  }
  return { renderer, fixed, moving, draw, backend, copies, deleted, current: () => bound };
}

test('a rigid layer is drawn once and restored before each moving draw, then rebuilt when inputs change', () => {
  const { renderer, fixed, moving, draw, copies, deleted } = fixture();
  assert.deepEqual(draw(), [['static', [fixed]], ['live', [moving]]]);
  assert.deepEqual(draw(), [['live', [moving]]]);
  assert.equal(copies.length, 2);
  assert.deepEqual(copies[1], { source: 'static', destination: 'live', width: 2048, height: 2048 });
  assert.equal(renderer.renderTargets.report().totalMegabytes, 16);
  renderer.lightProjection[12] = 0.1;
  assert.equal(draw().length, 2);
  renderer.depthProgram = {};
  assert.equal(draw().length, 2);
  fixed.bounds = {};
  assert.equal(draw().length, 2);
  renderer.culling = true;
  assert.equal(draw().length, 2);
  assert.equal(draw(1024).length, 2);
  assert.deepEqual(deleted, ['static', 'depth']);
  assert.equal(renderer.renderTargets.report().totalMegabytes, 4);
  fixed.instanceMoved = true;
  assert.deepEqual(draw(1024), [['live', [fixed, moving]]]);
  assert.equal(renderer.renderTargets.report().totalBytes, 0);
});

test('moving one more caster removes it from the cached depth before the next draw', () => {
  const { renderer, fixed, moving, draw } = fixture();
  const next = { ...fixed };
  renderer.batches.push(next);
  draw();
  next.instanceMoved = true;
  assert.deepEqual(draw(), [['static', [fixed]], ['live', [moving, next]]]);
  assert.deepEqual(draw(), [['live', [moving, next]]]);
});

test('the cache stays off for small, constrained or unsupported draws and excludes changing depth sources', () => {
  for (const overrides of [{ memoryBudgetMiB: 1 }, { clipPlaneCount: 1 }, { shadowCascades: {} }, { assemblyAmount: 1 }, { tintedShadowsActive: true }]) {
    const { renderer, draw, copies } = fixture();
    Object.assign(renderer, overrides);
    assert.deepEqual(draw(), [['live', renderer.batches]]);
    assert.equal(copies.length, 0);
  }
  for (const overrides of [{ instanceCount: 1 }, { alphaMode: 'mask' }, { shadowLevels: {} }, { swayReach: 1 }, { skin: {} }, { crowd: {} },
    { morph: {} }, { clipPlanes: [] }, { parts: [{ material: { snippet: {} } }] }, { parts: [{ material: { tag: 'water' } }] }]) {
    const { fixed, draw, copies } = fixture();
    Object.assign(fixed, overrides);
    draw();
    assert.equal(copies.length, 0);
  }
  const { backend, renderer, moving, draw, copies } = fixture();
  draw(1);
  moving.instanceMoved = false;
  draw();
  moving.instanceMoved = true;
  backend.context = {};
  draw();
  assert.equal(copies.length, 0);
  assert.equal(renderer.staticSunDepth, undefined);
});

test('allocation failure falls back to the full draw and a failed static pass never becomes reusable', () => {
  const { backend, renderer, draw, current, deleted } = fixture();
  backend.attachDepthTexture = () => { throw new Error('Static sun framebuffer is incomplete.'); };
  assert.deepEqual(draw(), [['live', renderer.batches]]);
  assert.deepEqual(deleted, ['depth', 'static']);
  backend.attachDepthTexture = () => {};
  const original = renderer.drawShadowCasters;
  renderer.drawShadowCasters = () => { throw new Error('failed draw'); };
  assert.throws(() => draw(), /failed draw/);
  assert.equal(current(), 'live');
  renderer.drawShadowCasters = original;
  assert.equal(draw().length, 2);
  releaseStaticDepth(renderer, backend);
  releaseStaticDepth(renderer, backend);
  assert.equal(deleted.length, 4);
  assert.equal(renderer.renderTargets.report().totalBytes, 0);
});
