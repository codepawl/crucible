import assert from 'node:assert/strict';
import test from 'node:test';
import { drawIndexedGeometry } from '../src/glaze-webgpu-draw.js';
import { litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { litVertexStreams } from '../src/glaze-webgpu-tangents.js';
import { attachVertexColors } from '../src/glaze-webgpu-vertex-colors.js';

test('colored LODs share RGB buffers and unpainted levels multiply by white', () => {
  const renderer = { gpuBuffers: [] };
  const positions = new Float32Array(6);
  const colors = new Float32Array([0, 0.5, 1, 1, 0.25, 0]);
  const geometries = [{ positions, colors }, { positions }, { positions, colors: [...colors] }];
  const levels = [{}, {}, {}];
  const attach = () => attachVertexColors(renderer, geometries, levels, (_, data) => data, 32);
  assert.equal(attach(), 3 * colors.byteLength);
  assert.equal(levels[0].colorBuffer, colors);
  assert.deepEqual(levels[1].colorBuffer, new Float32Array(6).fill(1));
  assert.deepEqual(levels[2].colorBuffer, colors);
  assert.equal(attach(), 0);
  assert.equal(renderer.gpuBuffers.length, 3);
  assert.throws(() => attachVertexColors(renderer, [{ positions, colors: [1, 1, 1] }], [{}]), /RGB for every vertex/);
});

test('both lit paths tint linear base color before texture modulation and leave emission alone', () => {
  for (const hasBaseMap of [false, true]) {
    const options = { hasBaseMap, vertexColors: true };
    assert.notEqual(litPipelineKey(options), litPipelineKey({ hasBaseMap }));
    assert.doesNotMatch(createWebGpuOpaqueShader({ hasBaseMap }), /vertexTint/);
    const code = createWebGpuOpaqueShader(options);
    assert.match(code, /output.vertexTint = vertexTint/);
    assert.match(code, /var color = instance.colorAndMetallic.rgb \* input.vertexTint;/);
    if (hasBaseMap) assert.ok(code.indexOf('* input.vertexTint') < code.indexOf('color *= sampledBase.rgb'));
    assert.doesNotMatch(code, /let emission = [^;]*vertexTint/);
  }
});

test('color follows UV, light UV, water and tangent streams only on colored draws', () => {
  const geometry = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'uv', lightUvBuffer: 'light', tangentBuffer: 't', skyVisibilityBuffer: 'sky', colorBuffer: 'c' };
  const bound = [];
  const pass = { setVertexBuffer(slot, buffer) { bound[slot] = buffer; }, setIndexBuffer() {}, drawIndexed() {} };
  for (const [batch, order] of [
    [{}, ['p', 'n']],
    [{ hasBaseMap: true, hasLightMap: true, hasTangents: true }, ['p', 'n', 'uv', 'light', 't']],
    [{ hasBaseMap: true, water: { surface: true } }, ['p', 'n', 'uv', 'sky']],
  ]) {
    bound.length = 0;
    drawIndexedGeometry(pass, geometry, 1, 0, litVertexStreams({ ...batch, hasVertexColors: true }));
    assert.deepEqual(bound, [...order, 'c']);
  }
});
