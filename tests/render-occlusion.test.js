import assert from 'node:assert/strict';
import test from 'node:test';
import { withDevServerPage } from './helpers/dev-server-browser.js';
import { mat4 } from 'gl-matrix';
import { beginOcclusion, cullHidden } from '../src/render-occlusion.js';
import { geometryBoundingSphere, InstanceSelection, selectInstances } from '../src/render-culling.js';
import { installInstanceOcclusion } from '../src/meshlets.js';
import { markLiveGeometry } from '../src/live-geometry.js';

function view(cache = {}, eye = 0, overrides = {}) {
  const projection = mat4.perspective(mat4.create(), Math.PI / 2, 1, 0.1, 100);
  const viewProjection = mat4.translate(mat4.create(), projection, [-eye, 0, 0]);
  return beginOcclusion({
    culling: true, canvas: { width: 1080, height: 1080 }, projection, viewProjection,
    batches: [{ indexCount: 3000, instanceCount: 100 }], ...overrides,
  }, cache, 16);
}

function panels(extents, repeats = 1) {
  const positions = [];
  const indices = [];
  for (const [left, right] of extents) {
    const n = positions.length / 3;
    positions.push(left, -1, 0, right, -1, 0, right, 1, 0, left, 1, 0);
    for (let i = 0; i < repeats; i++) indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function draw(grid, geometry, locations, options = {}) {
  const instanceData = new Float32Array(locations.length * 16);
  locations.forEach(([x, depth], i) => instanceData.set(mat4.fromTranslation(mat4.create(), [x, 0, -depth]), i * 16));
  const sphere = geometryBoundingSphere(geometry);
  const halfSize = sphere.maximum.map((v, i) => v - sphere.center[i]);
  const batch = {
    instanceData, levelGeometries: [geometry], indexCount: geometry.indices.length,
    bounds: { ...sphere, halfSize }, alphaMode: 'opaque', doubleSided: true, ...options,
  };
  const selection = new InstanceSelection(locations.length, 1);
  selection.visibleCount = locations.length;
  selection.counts[0] = locations.length;
  selection.indices[0].set(locations.map((_, i) => i));
  cullHidden(grid, batch, selection);
  return selection;
}

const small = panels([[-0.2, 0.2]], 180);
const wall = panels([[-1, 1]]);

test('only fully covered instances behind a two-sided opaque wall disappear, in stable order', () => {
  const cache = {};
  const grid = view(cache);
  draw(grid, wall, [[0, 2]]);
  const selected = draw(grid, small, [[0, 4], [0, 1], [0.5, 6], [2, 4], [0, 2], [0, 2.00001]]);
  assert.equal(selected.visibleCount, 4);
  assert.equal(selected.counts[0], 4);
  assert.deepEqual([...selected.indices[0].slice(0, 4)], [1, 3, 4, 5]);
  const moved = view(cache, 2.8);
  draw(moved, wall, [[0, 2]]);
  assert.equal(draw(moved, small, [[0, 4]]).visibleCount, 1);
  assert.equal(draw(view(cache), small, [[0, 4]]).visibleCount, 1);
});

test('respect gaps, boundaries crossing the viewport, near clipping and disabled paths', () => {
  const grid = view();
  draw(grid, panels([[-4, -0.3], [0.3, 4]]), [[0, 2]]);
  assert.equal(draw(grid, small, [[0, 4], [2, 4], [-2, 4]]).visibleCount, 1);
  for (const options of [{ doubleSided: false }, { alphaMode: 'mask' }, { depthTest: false }, { swayReach: 1 }, { depthLayer: 1 },
    { parts: [{ material: { snippet: {} } }] }, { bounds: {} }, { clipPlanes: [] }, { flushOrder: {} }, { crowd: {} }]) {
    const next = view();
    draw(next, wall, [[0, 2]], options);
    assert.equal(draw(next, small, [[0, 4]]).visibleCount, 1);
  }
  const near = view();
  draw(near, wall, [[0, 0.09]]);
  draw(near, markLiveGeometry(panels([[-2, 2]])), [[0, 2]]);
  assert.equal(draw(near, small, [[0, 4]]).visibleCount, 1);
  for (const options of [{ culling: false }, { projection: mat4.create() }, { batches: [] }]) {
    assert.equal(view({}, 0, options), null);
  }
});

test('a cancelled outline, clipped surface or uncertain transform leaves the view open', () => {
  const grid = view();
  draw(grid, panels([[-1, 1]], 2), [[0, 2]]);
  draw(grid, panels([[-0.2, 0.2]]), [[0, 120]]);
  draw(grid, panels([[5000, 5002]]), [[-5001, 2]]);
  assert.equal(draw(grid, small, [[0, 4]]).visibleCount, 1);
  draw(grid, wall, [[0, 2]]);
  const moving = markLiveGeometry(panels([[-0.2, 0.2]], 180));
  assert.equal(draw(grid, moving, [[0, 4]]).visibleCount, 1);
  assert.equal(draw(grid, small, [[0, 4]], { alphaMode: 'mask' }).visibleCount, 1);
});

test('a partly visible mesh draws intact, and a fresh selection includes all shadow casters', () => {
  const grid = view();
  draw(grid, wall, [[0, 2]]);
  const mesh = panels([[-0.2, 0.2], [2.5, 3]], 1152);
  const selection = draw(grid, mesh, [[0, 4]]);
  assert.equal(selection.visibleCount, 1);
  assert.equal(selection.isEverything, true);
  const behind = panels([[-0.2, 0.2], [5, 6]], 1152);
  const hidden = draw(grid, behind, [[0, 4]]);
  assert.equal(hidden.visibleCount, 0);
  selectInstances(hidden, { instanceCount: 1, stride: 16, instanceData: mat4.create(),
    bounds: geometryBoundingSphere(behind), levelErrors: [0], planes: new Float32Array(24) });
  assert.equal(hidden.isEverything, true);
});

test('installing twice reuses the handle and disposal restores both methods', () => {
  assert.throws(() => installInstanceOcclusion({}), /WebGL2 CrucibleRenderer/);
  const renderer = { renderFrame() {}, selectBatchInstances() {} };
  const original = { ...renderer };
  const handle = installInstanceOcclusion(renderer);
  assert.equal(installInstanceOcclusion(renderer), handle);
  handle.dispose();
  assert.deepEqual(renderer, original);
  const next = installInstanceOcclusion(renderer);
  handle.dispose();
  assert.notEqual(renderer.renderFrame, original.renderFrame);
  next.dispose();
  assert.deepEqual(renderer, original);
});

test('camera motion reveals previously hidden geometry with identical WebGL pixels', async context => {
  await withDevServerPage(context, async page => {
    const result = await page.evaluate(async () => {
      const { installInstanceOcclusion } = await import('/src/meshlets.js');
      const { sphere } = await import('/src/geometry.js');
      const { CrucibleRenderer } = await import('/src/renderer.js');
      const image = document.createElement('canvas');
      image.width = image.height = 2;
      const paint = image.getContext('2d');
      paint.fillStyle = '#8080ff';
      paint.fillRect(0, 0, 2, 2);
      const material = { tag: 'gltf', color: [0.7, 0.5, 0.3], metallic: 0.2, roughness: 0.6 };
      const panel = {
        positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      };
      const matrix = (x, z, scale) => new Float32Array([scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, x, 0, z, 1]);
      const parts = [{ name: 'wall', geometry: panel, material: { ...material, doubleSided: true }, matrix: matrix(0, 0, 1) }];
      const mesh = sphere(112, 80);
      mesh.colors = new Float32Array(mesh.positions.length).fill(0.75);
      const mapped = { ...material, normalMap: { image, colorSpace: 'linear' } };
      for (let i = 0; i < 7; i++) parts.push({ name: 'ball' + i, geometry: mesh, material: mapped, matrix: matrix(i - 3, -3, 0.38) });
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:144px;height:144px;display:block';
      document.body.append(canvas);
      const renderer = new CrucibleRenderer(canvas, parts, { ground: false, samples: 4, pixelRatio: 1 });
      renderer.resize();
      const gl = canvas.getContext('webgl2');
      const counts = [];
      const draw = renderer.drawBatch;
      renderer.drawBatch = function(batch, textured, selection) {
        if (textured && batch.parts[0].geometry === mesh && selection) counts.push(selection.visibleCount);
        return draw.apply(this, arguments);
      };
      function capture(x, culling) {
        renderer.culling = culling;
        renderer.render({ eye: [x, 0, 3], target: [0, 0, -3], fov: 70, up: [0, 1, 0] });
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      }
      capture(0, true);
      const before = counts.pop();
      const controller = installInstanceOcclusion(renderer);
      const matches = [0, 5, 0].map(x => {
        const actual = capture(x, true);
        const reference = capture(x, false);
        return actual.every((v, i) => v === reference[i]) && new Set(actual).size > 8;
      });
      controller.dispose();
      capture(0, true);
      const after = counts.pop();
      renderer.dispose();
      return { before, after, counts, matches, error: gl.getError() };
    });
    assert.equal(result.before, result.after);
    assert.ok(result.before > result.counts[0]);
    assert.deepEqual(result.matches, [true, true, true]);
    assert.equal(result.error, 0);
    assert.ok(result.counts[0] < result.counts[1], JSON.stringify(result.counts));
    assert.equal(result.counts[0], result.counts[2]);
  });
});
