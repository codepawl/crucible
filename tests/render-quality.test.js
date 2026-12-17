import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import { applyQuality, parseQuality, rasterOptionsFor, tierReport, QUALITY_TIERS } from '../scripts/agent-render-quality.mjs';
import { chooseBudgetSettings, parseBudget } from '../scripts/agent-render-budget.mjs';
import { estimateRenderJob } from '../scripts/agent-render-estimate.mjs';

const recipe = { format: 'crucible.scene' };
const base = { kind: 'image', width: 640, height: 360 };

test('the three Glaze tiers are named worst to best and a bad name says what to pass', () => {
  assert.deepEqual(QUALITY_TIERS, ['draft', 'realtime', 'realtime-high']);
  assert.equal(parseQuality('draft'), 'draft');
  assert.throws(() => parseQuality('ultra'), /quality must be one of draft, realtime, realtime-high/);
});

test('raster tiers differ in samples, shading and detail, and a software runtime never asks for more than one sample', () => {
  assert.deepEqual(rasterOptionsFor('draft', 'gpu'), { samples: 1, shading: 'light', lodPixelError: 4 });
  assert.deepEqual(rasterOptionsFor('realtime', 'gpu'), { samples: 4 });
  assert.deepEqual(rasterOptionsFor('realtime-high', 'gpu'), { samples: 8, lodPixelError: 0.5 });
  assert.equal(rasterOptionsFor('realtime-high', 'cpu').samples, 1);
  assert.equal(rasterOptionsFor('realtime', 'cpu').samples, 1);
});

test('the same settings render in every Glaze tier when only quality differs', () => {
  for (const tier of QUALITY_TIERS) {
    const { settings, report } = applyQuality({ quality: tier, base, backend: 'gpu' });
    assert.equal(report.picked, tier);
    assert.equal(report.steps, undefined);
    assert.equal(settings.quality, tier);
    const normalized = normalizeJobSettings(settings, [], recipe);
    assert.equal(normalized.quality, tier);
    assert.equal(normalized.renderer, undefined);
  }
});

test('a tier the runtime cannot run falls back one tier and names the missing capability', () => {
  const software = applyQuality({ quality: 'realtime-high', base, backend: 'cpu' });
  assert.equal(software.report.picked, 'realtime');
  assert.match(software.report.message, /realtime-high lacks a hardware GPU/);
  assert.equal(software.settings.quality, 'realtime');
});

test('normalize rejects unknown quality values and removed renderer objects', () => {
  assert.throws(() => normalizeJobSettings({ ...base, quality: 'final' }, [], recipe), /quality must be one of/);
  assert.throws(() => normalizeJobSettings({ ...base, quality: 'best' }, [], recipe), /quality must be one of/);
  assert.throws(() => normalizeJobSettings({ ...base, renderer: { type: 'pathTracer' } }, [], recipe), /Unknown settings field: renderer/);
});

test('the capabilities report lists the Glaze tiers a device can run and why it cannot run the others', () => {
  const gpu = tierReport({ backend: 'gpu' });
  assert.deepEqual(gpu.map(entry => entry.available), [true, true, true]);
  const software = tierReport({ backend: 'cpu' });
  assert.deepEqual(software.map(entry => entry.available), [true, true, false]);
  assert.match(software[2].missing, /hardware GPU/);
  assert.equal(software[2].fallsBackTo, 'realtime');
});

test('a budget names the tier it picked, and its settings carry the quality', () => {
  const size = { parts: 40, assetParts: 0, triangles: 60000, materials: 4, textures: 0, lights: 3 };
  const estimateOf = raw => estimateRenderJob({ size, settings: normalizeJobSettings(raw, [], recipe), backend: 'gpu', memoryBudgetMiB: 192 });
  const choose = budget => chooseBudgetSettings({ base, budget: parseBudget(budget), backend: 'gpu', frameCount: 1, estimateOf });
  const fast = choose({ framesPerSecond: 20 });
  assert.equal(fast.report.picked.tier, 'realtime-high');
  assert.equal(fast.settings.quality, 'realtime-high');
  const tiny = choose({ framesPerSecond: 240 });
  assert.ok(['draft', 'realtime-high'].includes(tiny.report.picked.tier));
});
