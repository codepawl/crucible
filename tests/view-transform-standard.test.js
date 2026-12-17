import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAgentLook } from '../src/agent-look.js';
import { fragmentShader, viewTransformShader } from '../src/shaders.js';
import { applyViewTransform, displayColor, srgbEncode, standardColor } from '../src/view-transform.js';
import { VIEW_TRANSFORM_NAMES } from '../src/view-transform-names.js';
import '../src/view-transform-shader.js';

const closeTo = (actual, expected, tolerance = 1e-4) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('standard is the sRGB curve with no tone mapping and clips above 1', () => {
  closeTo(srgbEncode(0), 0);
  closeTo(srgbEncode(0.0031308), 0.04045, 1e-5);
  closeTo(srgbEncode(0.18), 0.4614, 5e-4);
  closeTo(srgbEncode(1), 1);
  closeTo(srgbEncode(2), 1);
  closeTo(srgbEncode(-3), 0);
});

test('standard goes through the 1 / 2.2 power the renderer applies and comes out as the sRGB encoding', () => {
  const display = displayColor([0.18, 1, 4], { viewTransform: 'standard' });
  closeTo(display[0], srgbEncode(0.18));
  closeTo(display[1], 1);
  closeTo(display[2], 1);
  assert.deepEqual(standardColor([0, 0, 0]), [0, 0, 0]);
  assert.notDeepEqual(applyViewTransform('standard', [0.18, 0.18, 0.18]), applyViewTransform('neutral', [0.18, 0.18, 0.18]));
});

test('standard differs from neutral, which shifts shadows and compresses highlights', () => {
  const fireball = [6, 2.2, 0.3];
  const standard = displayColor(fireball, { viewTransform: 'standard' });
  const neutral = displayColor(fireball, { viewTransform: 'neutral' });
  assert.deepEqual(standard.map(value => Math.round(value * 255)), [255, 255, 149]);
  assert.ok(neutral[1] < standard[1] - 0.05, 'neutral compresses the highlight that standard clips');
});

test('the shader applies standard view transform and leaves default aces untouched', () => {
  const shader = viewTransformShader.apply(fragmentShader, 'main', 'standard', false);
  assert.ok(shader.includes('0.0031308') && shader.includes('selectedViewTransform(color)') && !shader.includes('2.51 * color'));
});

test('standard is accepted by the recipe, the names and the capabilities text', () => {
  assert.ok(VIEW_TRANSFORM_NAMES.includes('standard'));
  assert.equal(normalizeAgentLook({ environment: { viewTransform: 'standard' } }).environment.viewTransform, 'standard');
  assert.throws(() => normalizeAgentLook({ environment: { viewTransform: 'sepia' } }), /expected one of aces, agx, neutral, standard/);
});
