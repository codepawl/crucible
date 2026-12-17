// The exact glow of one march step (#1894): a dense uniform volume marched in few steps must give the analytic integral
// emission * (1 - exp(-k L)) / k, not the start-of-step sum that counts each step's light too bright.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stepIntegralWeight, STEP_INTEGRAL_GLSL } from '../src/volume-step-integral.js';
import '../src/fog-shader.js';
import { createLocalVolumeCompositeFragment } from '../src/post.js';

test('the step weight is the exact integral (1 - exp(-tau)) / tau and continuous through the series limit', () => {
  assert.equal(stepIntegralWeight(0), 1);
  for (const opticalDepth of [1e-6, 5e-4, 0.00099999, 0.001, 0.0010001, 0.1, 0.44, 3, 40]) {
    const exact = -Math.expm1(-opticalDepth) / opticalDepth;
    assert.ok(Math.abs(stepIntegralWeight(opticalDepth) - exact) < 1e-9, `tau ${opticalDepth}: ${stepIntegralWeight(opticalDepth)} against ${exact}`);
  }
});

test('the Glaze local volume composite shader defines and uses volumeStepIntegral', () => {
  const fragment = createLocalVolumeCompositeFragment(false, 'both', false);
  assert.ok(fragment.includes(STEP_INTEGRAL_GLSL), 'the rasterizer defines volumeStepIntegral');
  assert.equal((fragment.match(/volumeStepIntegral\(/g) ?? []).length, 3, 'one definition, the shape march and the grid march');
});
