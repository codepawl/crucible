// A local volume casts the key light's shadow on opaque surfaces (#1047): castShadow, off by default so the default frame does not change, dims the sun's direct light at a surface by the optical depth the volume
// puts between it and the sun. The CPU path tracer does it exactly; the rasterizer's post pass scales the finished colour by a share (the raster test checks that).
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocalVolumes, createLocalVolumeBuffers, packLocalVolumes } from '../src/local-volumes.js';
import { bindLocalVolumeParts } from '../src/local-volume-parts.js';
import { encodeVolumeGrid, registerVolumeGrid } from '../src/volume-grid.js';

const SMOKE = { castShadow: true, shape: 'box', center: [0, 2, 0], size: [4, 2, 4], density: 0.6, falloff: 0.3, absorption: [0.7, 0.8, 1], noiseAmount: 0.6, noiseScale: 2, steps: 16 };

test('castShadow defaults to false and takes only true or false', () => {
  const { castShadow: _castShadow, ...withoutFlag } = SMOKE;
  assert.equal(resolveLocalVolumes([withoutFlag])[0].castShadow, false);
  assert.equal(resolveLocalVolumes([SMOKE])[0].castShadow, true);
  assert.equal(resolveLocalVolumes([{ ...SMOKE, castShadow: false }])[0].castShadow, false);
  for (const bad of ['no', 0, null]) {
    assert.throws(() => resolveLocalVolumes([{ ...SMOKE, castShadow: bad }], 'environment.localVolumes'), /environment\.localVolumes\[0\]\.castShadow must be true or false/);
  }
});

test('the packed grid vector carries the flag in its third component for a box', () => {
  const buffers = createLocalVolumeBuffers();
  const { castShadow: _castShadow, ...withoutFlag } = SMOKE;
  packLocalVolumes(resolveLocalVolumes([SMOKE, { ...SMOKE, castShadow: false }, withoutFlag]), buffers);
  assert.deepEqual([buffers.grid[2], buffers.grid[6], buffers.grid[10]], [1, 0, 0]);
});

registerVolumeGrid('surface-shadow-block', encodeVolumeGrid({ resolution: [8, 4, 8], channels: { density: new Float32Array(8 * 4 * 8).fill(1) }, size: [4, 2, 4] }));
const GRID_SMOKE = { castShadow: true, shape: 'grid', grid: 'surface-shadow-block', center: [0, 2, 0], density: 0.6, absorption: [0.7, 0.8, 1], steps: 16 };
const boundGrid = overrides => bindLocalVolumeParts(resolveLocalVolumes([{ ...GRID_SMOKE, ...overrides }]), []);

test('a grid volume that casts packs 2 in the first component of the packed grid vector, a plain grid still packs 1', () => {
  const buffers = createLocalVolumeBuffers();
  packLocalVolumes(boundGrid({}), buffers);
  assert.equal(buffers.grid[0], 2);
  packLocalVolumes(boundGrid({ castShadow: false }), buffers);
  assert.equal(buffers.grid[0], 1);
});
