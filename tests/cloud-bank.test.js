import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeFilmTimeline, sampleFilmTimeline } from '../src/film-timeline.js';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import { resolveLocalVolumes, createLocalVolumeBuffers, packLocalVolumes } from '../src/local-volumes.js';
import { bindLocalVolumeParts } from '../src/local-volume-parts.js';
import { volumeGridUses } from '../src/mcp-volume-grids.js';
import { cloudLightDepth } from '../src/cloud-light.js';
import { floatToHalf, volumeGridFloats } from '../src/volume-grid.js';

const bank = { shape: 'grid', center: [1, 2, 3], cloud: { resolution: 32, wind: [2, 0, -1] } };

function bound(cloud, time = 0) {
  const volumes = resolveLocalVolumes([{ ...bank, cloud: { ...bank.cloud, ...cloud } }]);
  return bindLocalVolumeParts(volumes, [], { time })[0];
}

test('clouds own the one grid slot, need no file, and round-trip without voxel data', () => {
  const volumes = resolveLocalVolumes([bank]);
  assert.deepEqual(resolveLocalVolumes(volumes), volumes);
  assert.equal(volumes[0].scatter, 1);
  assert.equal(volumes[0].blur, 0);
  assert.deepEqual(volumeGridUses({ environment: { localVolumes: volumes } }), []);
  assert.throws(() => resolveLocalVolumes([bank, bank]), /At most one/);
  assert.throws(() => resolveLocalVolumes([{ ...bank, grid: 'test.67vg' }]), /one of cloud/);
  assert.throws(() => resolveLocalVolumes([{ ...bank, frames: ['test'] }]), /one of cloud/);
  assert.throws(() => resolveLocalVolumes([{ ...bank, shape: 'sphere' }]), /belongs to shape/);
  assert.throws(() => resolveLocalVolumes([{ ...bank, blackbodyIntensity: 1 }]), /only density/);
  for (const cloud of [null, [], { url: 'invalid' }, { resolution: 193 }, { resolution: 97.2 }, { seed: -1 }, { coverage: 1.01 }, { erosion: NaN }, { wind: [0, 201, 0] }, { wind: [1] }]) {
    assert.throws(() => resolveLocalVolumes([{ ...bank, cloud }]), /localVolumes\[0\]\.cloud/);
  }
});

test('the field shares one grid across motion and step changes, and keeps a low deck under its towers', () => {
  const cloud = { layout: 'field', seed: 2, coverage: 0.92, resolution: 32 };
  const field = bound(cloud);
  assert.deepEqual(field.size, [150, 50, 150]);
  const [volume] = resolveLocalVolumes([{ ...bank, cloud, steps: 384 }]);
  assert.equal(bindLocalVolumeParts([volume], [], { time: 1 })[0].gridData, field.gridData);
  assert.deepEqual(resolveLocalVolumes([volume]), [volume]);
  for (const layout of ['unknown', null, 1]) {
    assert.throws(() => bound({ layout }), /cloud.layout/);
  }
  assert.throws(() => resolveLocalVolumes([{ ...bank, cloud, steps: 385 }]), /steps/);
  assert.throws(() => resolveLocalVolumes([{ shape: 'grid', center: bank.center, grid: 'test', steps: 129 }]), /steps/);
  const density = volumeGridFloats(field.gridData).density;
  const layers = [0, 0, 0];
  for (let i = 0; i < density.length; i++) {
    const y = (i >> 5) % 32;
    if ([i % 32, y, i >> 10].some(n => n === 0 || n === 31)) assert.equal(density[i], 0);
    if (density[i] > 0.5) layers[Math.floor(y * 3 / 32)]++;
  }
  assert.ok(layers[0] > layers[1] && layers[1] > layers[2] && layers[2] > 0);
  assert.notEqual(bound({ ...cloud, layout: 'bank' }).gridData, field.gridData);
  assert.deepEqual(bound(cloud).gridData.channels.density, field.gridData.channels.density);
  assert.ok(bound({ ...cloud, coverage: 0 }).gridData.channels.density.every(value => value === 0));
});

test('the sky disc follows the field and clears when switching to a bank', async () => {
  const { bindSkySun } = await import('../src/post.js');
  const values = [];
  const backend = { uniform3fv() {}, uniform1f: (_, value) => values.push(value) };
  for (const layout of ['field', 'bank']) {
    bindSkySun(backend, {}, { sunAngularRadius: 0.012, localVolumes: [{ cloud: { layout } }] });
  }
  assert.deepEqual(values, [0.012, 0]);
});

test('wind moves the bank without changing its grid or the serialized center', () => {
  const recipe = { format: 'crucible.scene', schemaVersion: 2, nodes: [], environment: { localVolumes: [bank] } };
  const scene = createAgentScene(recipe);
  const before = scene.exportRecipe();
  const timeline = normalizeFilmTimeline({ shots: [{ name: 'sky', duration: 3, motionStart: 1 }] }, recipe);
  const pose = sampleFilmTimeline(timeline, recipe, 1);
  assert.equal(pose.motionTime, 2);
  scene.sampleMotion(pose.motionTime);
  assert.equal(scene.environment.volumeTime, 2);
  const [moved] = bindLocalVolumeParts(scene.environment.localVolumes, [], { time: scene.environment.volumeTime });
  assert.deepEqual(moved.center, [5, 2, 1]);
  assert.equal(moved.gridData, bound({}).gridData);
  assert.deepEqual(scene.exportRecipe(), before);
  assert.deepEqual(createAgentScene(before).environment.localVolumes, scene.environment.localVolumes);
  assert.equal(packLocalVolumes([moved], createLocalVolumeBuffers()).gridVolume.gridData, moved.gridData);
  const job = { kind: 'stills', width: 320, height: 180 };
  assert.deepEqual(normalizeJobSettings(job, [], recipe).motion, { start: 0 });
  assert.deepEqual(normalizeJobSettings({ ...job, motion: { start: 2 } }, [], recipe).motion, { start: 2 });
  const still = { ...recipe, environment: { localVolumes: [{ ...bank, cloud: {} }] } };
  assert.equal(normalizeJobSettings(job, [], still).motion, undefined);
  assert.throws(() => createAgentScene(still).sampleMotion(1), /no motion/);
});

test('a seed reconstructs identical density after eviction and all six outer faces are clear', () => {
  const grid = bound({}).gridData;
  const density = volumeGridFloats(grid).density;
  assert.equal(density.length, 32 ** 3);
  assert.ok(density.some(value => value > 0.7));
  assert.ok(density.every(value => value >= 0 && value <= 1));
  for (let i = 0; i < density.length; i++) {
    if ([i % 32, (i >> 5) % 32, i >> 10].some(n => n === 0 || n === 31)) assert.equal(density[i], 0);
  }
  assert.notDeepEqual(bound({ seed: 9 }).gridData.channels.density, grid.channels.density);
  assert.notDeepEqual(bound({ erosion: 0 }).gridData.channels.density, grid.channels.density);
  assert.ok(bound({ coverage: 0 }).gridData.channels.density.every(value => value === 0));
  assert.deepEqual(bound({}).gridData.channels.density, grid.channels.density);
});

test('sun columns integrate metres to the voxel center from either side of all axes', () => {
  const grid = { resolution: [3, 3, 3], channels: { density: new Uint16Array(27).fill(floatToHalf(0.5)) } };
  const size = [3, 6, 12];
  for (const axis of [0, 1, 2]) {
    for (const sign of [-1, 1]) {
      const direction = [0, 0, 0];
      direction[axis] = sign * 2;
      const depth = cloudLightDepth(grid, size, direction);
      const step = size[axis] / 3;
      assert.equal(depth[13], step * 0.75);
      assert.equal(depth[13 + sign * 3 ** axis], step * 0.25);
      assert.equal(depth[13 - sign * 3 ** axis], step * 1.25);
    }
  }
  assert.ok(cloudLightDepth(grid, size, [0, 0, 0]).every(value => value === 0));
  const diagonal = cloudLightDepth(grid, size, [1, 1, 2]);
  assert.ok(Math.abs(diagonal[13] - 0.75 * Math.sqrt(6)) < 1e-5);
  assert.ok(diagonal[16] < diagonal[13]);
});

test('clouds anchor slices to the bank and filter fine detail in the post and glow passes', async () => {
  await import('../src/fog-shader.js');
  const { createPostFragment, createLocalVolumeCompositeFragment, localVolumeKindSteps, GRID_DETAIL_STEP } = await import('../src/post.js');
  for (const detail of [false, true]) {
    const steps = ['local', ...localVolumeKindSteps('grid', true)];
    if (detail) steps.push(GRID_DETAIL_STEP);
    for (const shader of [createPostFragment(steps), createLocalVolumeCompositeFragment(false, 'grid', false, detail, true)]) {
      assert.doesNotMatch(shader, /float gridJitter/);
      assert.match(shader, /origin - localVolumeCenters\[nearest\]\.xyz \+ direction \* entry/);
      assert.match(shader, /1\.0 - fract\(phase\)/);
      assert.match(shader, /min\(gridSpan, \(first \+ float\(step\)\) \* stride\)/);
      assert.match(shader, /gridSteps = 3 \* gridSteps \+ 2/);
      assert.match(shader, /step < 1154/);
      assert.match(shader, /gridCursor \+ 0\.5 \* gridStepSize/);
      assert.equal(shader.includes('cloudDetailWeight = inversesqrt'), detail);
      assert.equal(shader.includes('footprint = stride *'), detail);
    }
  }
  const fileGrid = createPostFragment(['local', ...localVolumeKindSteps('grid')]);
  assert.match(fileGrid, /float gridJitter = fract\(localVolumeJitter/);
  assert.doesNotMatch(fileGrid, /cloudDetailWeight|gridCursor/);
});

test('only cloud programs read sky and sun from the temperature slots, with or without bloom', async () => {
  await import('../src/fog-shader.js');
  const { createPostFragment, createLocalVolumeCompositeFragment, localVolumeKindSteps } = await import('../src/post.js');
  for (const kind of ['grid', 'both']) {
    const post = createPostFragment(['local', ...localVolumeKindSteps(kind, true)]);
    const composite = createLocalVolumeCompositeFragment(false, kind, true, true, true);
    for (const shader of [post, composite]) {
      assert.match(shader, /localGridTexel\(index, position\)\.ga/);
      assert.doesNotMatch(shader, /localVolumeDepthGrid|localGridBlackbody\(nearest/);
    }
    assert.match(composite, /float tuft = localGridDetail/);
    assert.doesNotMatch(createPostFragment(['local', ...localVolumeKindSteps(kind)]), /columns\.y/);
  }
});
