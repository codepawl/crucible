// A dip through black (#4321): the film timeline dims the finished frame with the post pass fade, so fog, glow and linear output go black with the lit surfaces.
// These checks need no browser. The measured proof is a fog and point light scene rendered through the render job at the middle of a dip: the brightest pixel was 255 with the old exposure dip and is 0 with the fade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as post from '../src/post.js';
import '../src/linear-output-shader.js';

const FADE_MULTIPLY = '(1.0 - fade)';

test('the display post program multiplies its last colour by the fade', () => {
  const display = post.createPostFragment(post.POST_STEPS);
  assert.ok(display.includes(`outputColor = vec4(color * ${FADE_MULTIPLY} * alpha, alpha);`));
});

test('the linear output exit is faded too, so a dip reaches float output', () => {
  const linear = post.createPostFragment([...post.POST_STEPS, 'linearOutput']);
  assert.ok(linear.includes(`outputColor = vec4(color * ${FADE_MULTIPLY} * linearAlpha, linearAlpha);`));
});

test('a timeline brightness below 1 reaches the renderer as a fade, not as an exposure scale', () => {
  const source = readFileSync(new URL('../scripts/agent-preview-browser.js', import.meta.url), 'utf8');
  assert.match(source, /brightness === 1 \|\| dipColor \? \{\} : \{ fade: 1 - brightness \}/);
  assert.doesNotMatch(source, /effects\.exposure \* brightness/);
});
