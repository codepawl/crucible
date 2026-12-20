import assert from 'node:assert/strict';
import test from 'node:test';
import { denseVariant, drawDense, prepareDenseSurfaces, releaseDensePrograms } from '../src/dense-surfaces.js';
import { materialTags } from '../src/shader-registry.js';
import { withDevServerPage } from './helpers/dev-server-browser.js';

function batchWithTags(...tags) {
  const instanceData = new Float32Array(42 * tags.length);
  tags.forEach((tag, i) => { instanceData[i * 42 + 31] = tag; });
  return { instanceData, instanceCount: tags.length, indexCount: 60000, mapState: [], cullable: true, alphaMode: 'opaque' };
}

test('only large rigid opaque draws without material textures skip map work', () => {
  const batch = batchWithTags(0);
  assert.equal(denseVariant(batch, 42), 'lit');
  assert.equal(denseVariant(batchWithTags(materialTags.unlit, materialTags.unlit), 42), 'unlit');
  assert.equal(denseVariant(batchWithTags(materialTags.unlit, 0), 42), 'lit');
  assert.equal(denseVariant(batchWithTags(0, materialTags.armor), 42), null);
  for (const change of [
    { indexCount: 3 }, { cullable: false }, { alphaMode: 'mask' }, { depthLayer: 1 }, { flushOrder: {} },
    ...Array.from({ length: 5 }, (_, i) => ({ mapState: { [i]: {} } })),
  ]) assert.equal(denseVariant({ ...batch, ...change }, 42), null);
});

test('dense draws in water scenes keep snippet, mirror and deformed batches on the full program', () => {
  const renderer = {
    program: 'main',
    shaderFeatures: new Set(['normalMap', 'vertexColors', 'instanced', 'renderPass', 'morph', 'waterReflection', 'emissiveMap', 's123abcde']),
  };
  assert.ok(prepareDenseSurfaces(renderer));
  const rigid = batchWithTags(0);
  assert.equal(denseVariant(rigid, 42), 'lit');
  assert.equal(drawDense(renderer, {}, batchWithTags(materialTags.unlit), {}, { fogUnlit: true }, 42), false);
  for (const exception of [{ morph: {} }, { mapState: { 20: true } }, { parts: [{ material: { snippet: {} } }] }]) {
    assert.equal(denseVariant({ ...rigid, ...exception }, 42), null);
  }
  renderer.shaderFeatures.add('unknown');
  assert.equal(prepareDenseSurfaces(renderer), null);
});

test('specialized programs follow the source program, rebind each frame and restore state after failure', () => {
  const deleted = [];
  const bound = [];
  const uniforms = {};
  const renderer = {
    shaderFeatures: new Set(['normalMap', 'vertexColors', 'instanced', 'unlit']),
    program: 'main', uniforms,
    backend: { useProgram: program => bound.push(program), deleteProgram: program => deleted.push(program) },
    drawAlphaBatch() { throw new Error('draw failed'); },
  };
  const cache = prepareDenseSurfaces(renderer);
  cache.lit = { program: 'lit', bound: true };
  cache.unlit = { program: 'unlit', bound: true };
  assert.throws(() => drawDense(renderer, cache, batchWithTags(0), {}, {}, 42), /draw failed/);
  assert.equal(renderer.uniforms, uniforms);
  assert.equal(renderer.drawingDenseSurface, false);
  assert.deepEqual(bound, ['lit', 'main']);
  assert.equal(prepareDenseSurfaces(renderer), cache);
  assert.equal(cache.lit.bound || cache.unlit.bound, false);
  renderer.program = 'changed';
  assert.notEqual(prepareDenseSurfaces(renderer), cache);
  releaseDensePrograms(renderer);
  assert.deepEqual(deleted, ['lit', 'unlit']);
  for (const change of [{ shadowCascades: {} }, { clipPlaneCount: 1 }, { look: {} }, { pixelGrid: { active: true } }, { reversedDepth: true }]) {
    assert.equal(prepareDenseSurfaces({ ...renderer, ...change }), null);
  }
  renderer.shaderFeatures.add('skin');
  assert.equal(prepareDenseSurfaces(renderer), null);
});

test('dense lit and unlit draws keep the same pixels, including after moving the camera', async context => {
  await withDevServerPage(context, async page => {
    const checks = await page.evaluate(async () => {
      const { sphere } = await import('/src/geometry.js');
      const { CrucibleRenderer } = await import('/src/renderer.js');
      const image = document.createElement('canvas');
      image.width = image.height = 2;
      const paint = image.getContext('2d');
      paint.fillStyle = '#8080ff';
      paint.fillRect(0, 0, 2, 2);
      const plain = { tag: 'gltf', color: [0.7, 0.5, 0.3], metallic: 0.2, roughness: 0.6 };
      const leaf = { ...plain, tag: 'unlit', emission: 0.15 };
      const surface = sphere(88, 64);
      surface.colors = new Float32Array(surface.positions.length).fill(0.7);
      const matrix = (x, y) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);
      const parts = [];
      for (const [geometry, material, y] of [[surface, plain, 1], [sphere(89, 64), leaf, -1]]) {
        for (const x of [-1, 1]) parts.push({ name: 'mesh' + parts.length, geometry, material, matrix: matrix(x, y) });
      }
      parts.push({ name: 'mapped', geometry: sphere(16, 8), material: { ...plain, normalMap: { image, colorSpace: 'linear' } }, matrix: matrix(0, 0) });
      const results = [];
      for (const reversedDepth of [false, 'auto']) {
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'width:128px;height:128px;display:block';
        document.body.append(canvas);
        const renderer = new CrucibleRenderer(canvas, parts, { pixelRatio: 1, ground: false, samples: 1, reversedDepth });
        renderer.resize();
        const gl = canvas.getContext('webgl2');
        function capture(frame) {
          renderer.render(frame);
          const pixels = new Uint8Array(canvas.width * canvas.height * 4);
          gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels;
        }
        for (const x of [0, 2]) {
          const frame = { eye: [x, 0.5, 7], target: [0, 0, 0], fov: 47, up: [0, 1, 0], exposure: 1 + x * 0.1 };
          const actual = capture(frame);
          const cache = renderer.densePrograms;
          // An unfamiliar feature forces the material path without changing the linked program.
          renderer.shaderFeatures.add('testFallback');
          const reference = capture(frame);
          renderer.shaderFeatures.delete('testFallback');
          results.push([Boolean(cache?.lit && cache?.unlit), actual.every((v, i) => reference[i] === v), new Set(actual).size > 8, gl.getError()]);
        }
        renderer.dispose();
        canvas.remove();
      }
      return results;
    });
    assert.deepEqual(checks, Array(4).fill([true, true, true, 0]));
  });
});
