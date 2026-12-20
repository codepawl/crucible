import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createWebGpuLiquidExitShader,
  createWebGpuLiquidShader,
  glassBatchOpacity,
  LIQUID_UNIFORM_FLOATS,
  packLiquidUniforms,
  partScale,
  resolveClosedGlassMetadata,
  webGpuAdditiveBehindShells,
} from '../src/glaze-webgpu-liquid.js';
import { isWebGpuLiquidPass, loadWebGpuGlassModule, requireWebGpuGlassModule, webGpuGlassBatchKey } from '../src/glaze-webgpu-glass.js';
import { WebGPUGlazeBackend, WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { partTakesObjectId } from '../src/object-id-order.js';
import { resolveLiquidOptics } from '../src/liquid-optics.js';
import { TranslucentOrder } from '../src/translucent-order.js';
import { WEBGPU_INSTANCE_FLOATS } from '../src/glaze-webgpu-resources.js';
import { createMockWebGpuEnvironment } from './helpers/webgpu-mock.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const boxGeometry = {
  positions: new Float32Array([-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};

function translatedMatrix(x, y, z, scale = 1) {
  return Float32Array.from([scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, x, y, z, 1]);
}

function makePart(material, matrix = identity, extra = {}) {
  return { name: extra.name ?? 'part', geometry: extra.geometry ?? boxGeometry, matrix, material, ...extra };
}

test('liquid and exit shaders emit all glass, liquid, foam, probe, clip, deform and reversed-depth paths cleanly', () => {
  const full = createWebGpuLiquidShader({
    deformed: true,
    hasBaseMap: true,
    lightMap: true,
    vertexColors: true,
    clip: true,
    reversedDepth: true,
  });
  assert.match(full, /@group\(3\) @binding\(6\) var<uniform> deform:/);
  assert.match(full, /@group\(3\) @binding\(9\) var<storage, read> morphDeltas:/);
  assert.match(full, /probeActive\(\)/);
  assert.match(full, /discardClipped\(input\.worldPosition\)/);
  assert.match(full, /metallicRoughnessSample\.b/);
  assert.match(full, /input\.vertexTint\.rgb/);
  assert.match(full, /instance\.surfaceAndFlags\.z == 12\.0/);
  assert.match(full, /liquidBackFaceRay\(/);
  assert.match(full, /liquidBallLensRay\(/);
  assert.match(full, /liquidMarchDepth\(/);
  assert.match(full, /projected\.z < stored/);

  const exit = createWebGpuLiquidExitShader({ deformed: true, clip: true, reversedDepth: false });
  assert.match(exit, /fn exitSurface\(/);
  assert.match(exit, /discardClipped\(input\.worldPosition\)/);
  assert.match(exit, /@group\(3\) @binding\(6\) var<uniform> deform:/);
  assert.match(exit, /select\(-identifier, identifier, normal\.z >= 0\.0\)/);
});

test('liquid uniform packing scales thickness by partScale and computes batch coverage and optics', () => {
  const scaled = translatedMatrix(0, 0, 0, 2);
  assert.equal(partScale(scaled), 2);
  assert.equal(glassBatchOpacity({ alphaMode: 'blend', transmission: 1, opacity: 0.4, opacityBias: 0.15 }), 0.55);
  assert.equal(glassBatchOpacity({ alphaMode: 'opaque', transmission: 1, opacity: 0.4 }), 1);

  const buffer = new Float32Array(LIQUID_UNIFORM_FLOATS);
  const optics = resolveLiquidOptics({ thickness: 0.8, ior: 1.36, refraction: 1.4, scattering: 1.5, foamOpacity: 0.65, foamSoftness: 0.5 });
  packLiquidUniforms(buffer, 0, {
    material: { transmission: 0.9, ior: 1.52, thickness: 0.3, attenuationColor: [0.4, 0.7, 0.9], attenuationDistance: 1.2, mediumContinues: true },
    partMatrix: scaled,
    coverage: 0.55,
    backEnabled: true,
    backFarEnabled: true,
    backFirst: 3,
    optics,
    hasMetallicRoughnessMap: 2,
  });
  assert.ok(Math.abs(buffer[0] - 0.9) < 1e-6);
  assert.ok(Math.abs(buffer[2] - 0.6) < 1e-6);
  assert.ok(Math.abs(buffer[7] - 0.55) < 1e-6);
  assert.deepEqual([...buffer.slice(8, 12)], [1, 1, 3, 1]);
  assert.ok(Math.abs(buffer[12] - 0.8) < 1e-6);
  assert.ok(Math.abs(buffer[16] - 0.65) < 1e-6);
  assert.equal(buffer[18], 2);
});

test('closed glass metadata detects nested shells, skips mediumContinues, and splits liquid/foam batch keys and object IDs', () => {
  const outer = { glass: true, instanceCount: 1, parts: [makePart({ transmission: 1, thickness: 0.5 }, translatedMatrix(0, 0, 0, 2))] };
  const inner = { glass: true, instanceCount: 1, parts: [makePart({ transmission: 1, thickness: 0.2 }, translatedMatrix(0, 0, 0, 0.5))] };
  const cap = { glass: true, instanceCount: 1, parts: [makePart({ transmission: 1, thickness: 0.2, mediumContinues: true })] };
  const metadata = resolveClosedGlassMetadata([outer, inner, cap]);
  assert.equal(metadata.closedBatches.length, 2);
  assert.equal(metadata.farLayer, true);
  assert.equal(metadata.firstInstances.get(outer), 0);
  assert.equal(metadata.firstInstances.get(inner), 1);
  assert.equal(metadata.firstInstances.has(cap), false);

  assert.equal(isWebGpuLiquidPass({ tag: 'liquid' }), true);
  assert.equal(isWebGpuLiquidPass({ tag: 'foam' }), true);
  assert.equal(webGpuGlassBatchKey({ tag: 'liquid' }), 'liquid');
  assert.equal(webGpuGlassBatchKey({ tag: 'foam' }), 'foam');
  assert.notEqual(
    webGpuGlassBatchKey({ transmission: 1, mediumContinues: false }),
    webGpuGlassBatchKey({ transmission: 1, mediumContinues: true }),
  );
  assert.equal(partTakesObjectId(makePart({ tag: 'liquid' })), false);
  assert.equal(partTakesObjectId(makePart({ tag: 'foam' })), false);
  assert.equal(partTakesObjectId(makePart({ tag: 'surface' })), true);
});

test('webGpuAdditiveBehindShells picks additive batches wholly behind every glass shell and skips throughGlass', () => {
  const makeBatch = (z, extra = {}) => {
    const instanceData = new Float32Array(WEBGPU_INSTANCE_FLOATS);
    instanceData.set(translatedMatrix(0, 0, z), 0);
    return { instanceCount: 1, instanceData, sortCenter: [0, 0, 0], ...extra };
  };
  const renderer = { view: identity, translucentOrder: new TranslucentOrder(WEBGPU_INSTANCE_FLOATS) };
  const shell = makeBatch(-2);
  const behind = makeBatch(-5);
  const inFront = makeBatch(-0.5);
  const through = makeBatch(-6, { throughGlass: true });
  assert.deepEqual(webGpuAdditiveBehindShells(renderer, [behind, inFront, through], [shell]), [behind]);
});

test('WebGPUGlazeRenderer records thick glass, nested back-faces, samples: 1 SDR, behind-glass additive, liquid and foam passes', async () => {
  const parts = [
    makePart({ color: [0.8, 0.3, 0.2], roughness: 0.5 }, translatedMatrix(0, 0, -4), { name: 'backdrop' }),
    makePart({ color: [0.9, 0.96, 1], roughness: 0.3, transmission: 1, ior: 1.5, thickness: 0.4, attenuationColor: [0.6, 0.85, 1], attenuationDistance: 1 }, translatedMatrix(0, 0, -1, 1.5), { name: 'outer-glass' }),
    makePart({ color: [1, 0.8, 0.6], roughness: 0.05, transmission: 1, ior: 1.45, thickness: 0.2 }, translatedMatrix(0, 0, -1, 0.4), { name: 'inner-glass' }),
    makePart({ color: [0.2, 0.7, 0.85], roughness: 0.05, tag: 'liquid' }, translatedMatrix(1.2, 0, -1.5), { name: 'drop' }),
    makePart({ color: [0.95, 0.98, 1], roughness: 0.6, tag: 'foam' }, translatedMatrix(-1.2, 0, -1.5), { name: 'crest' }),
    makePart({ color: [1, 0.5, 0.2], emission: 2, alphaMode: 'add', opacity: 0.8 }, translatedMatrix(0, 0, -3), { name: 'beam-behind' }),
    makePart({ color: [0.2, 0.8, 1], emission: 2, alphaMode: 'add', opacity: 0.7, throughGlass: true }, translatedMatrix(0, 0, -2.5), { name: 'beam-through' }),
  ];

  const glassModule = await loadWebGpuGlassModule(parts);
  assert.equal(requireWebGpuGlassModule(parts, glassModule), glassModule);

  for (const options of [{ hdr: true, samples: 4 }, { hdr: false, samples: 1, shading: 'light' }]) {
    const mock = createMockWebGpuEnvironment();
    const backend = new WebGPUGlazeBackend({ adapter: mock.adapter, device: mock.device, context: mock.webgpuContext, format: 'bgra8unorm', canvas: mock.canvas });
    const renderer = new WebGPUGlazeRenderer(backend, parts, options, { glassModule });
    renderer.render({ eye: [0, 0.5, 3], target: [0, 0, -1], liquid: { thickness: 0.7, foamOpacity: 0.6 } });
    const labels = mock.created.renderPasses.map(pass => pass.label);
    assert.ok(labels.includes('glaze-webgpu-opaque-pass'), JSON.stringify(options));
    assert.ok(labels.includes('glaze-webgpu-liquid-depth-resolve-pass'), JSON.stringify(options));
    assert.ok(labels.includes('glaze-webgpu-glass-back-near'), JSON.stringify(options));
    assert.ok(labels.includes('glaze-webgpu-glass-back-far'), JSON.stringify(options));
    assert.ok(labels.includes('glaze-webgpu-glass-pass'), JSON.stringify(options));
    if (options.samples === 1) {
      assert.ok(labels.includes('glaze-webgpu-liquid-copy-pass'), 'samples: 1 copies opaque scene into target');
    }
    assert.ok(renderer.glassPass.skippedAdditive?.size === 1, 'behind-glass additive batch is skipped in post-glass translucent draws');
    renderer.dispose();
  }
});
