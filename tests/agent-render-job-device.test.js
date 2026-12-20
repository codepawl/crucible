import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseJobRenderer, settingsNeedWebGl2, timelineFrameNeedsWebGl2 } from '../scripts/agent-render-job-device.mjs';

const plainSample = { brightness: 1 };

test('a plain job keeps the renderer the server runs with', () => {
  assert.deepEqual(chooseJobRenderer({ previewRenderer: 'auto', settings: {}, highPrecision: false }), { renderer: 'auto' });
  assert.deepEqual(chooseJobRenderer({ previewRenderer: 'webgl2', settings: {}, highPrecision: false }), { renderer: 'webgl2' });
});

test('settings that read the frame from WebGL2 send the job there with the reason', () => {
  for (const [settings, highPrecision, pattern] of [
    [{ transparent: true }, false, /transparent/],
    [{}, true, /float output/],
    [{ mattes: [{ object: 'a' }] }, false, /mattes/],
    [{ passes: ['depth'] }, false, /passes/],
    [{ loop: { seconds: 4 } }, false, /loop meter/],
  ]) {
    assert.match(settingsNeedWebGl2({ settings, highPrecision }), pattern);
    const choice = chooseJobRenderer({ previewRenderer: 'auto', settings, highPrecision });
    assert.equal(choice.renderer, 'webgl2');
    assert.match(choice.reason, pattern);
  }
  assert.equal(settingsNeedWebGl2({ settings: { passes: [] }, highPrecision: false }), null);
});

test('a timeline frame with a stage, a coloured dip, a crossfade or overlays needs WebGL2, a cut with a new camera does not', () => {
  assert.equal(timelineFrameNeedsWebGl2(undefined), null);
  assert.equal(timelineFrameNeedsWebGl2({ ...plainSample, camera: { fov: 30 }, stage: { mode: 'hybrid', hiddenNodes: [] } }), null);
  assert.match(timelineFrameNeedsWebGl2({ ...plainSample, stage: { mode: 'hybrid', hiddenNodes: ['a'] } }), /own look or hidden nodes/);
  assert.match(timelineFrameNeedsWebGl2({ ...plainSample, stage: { mode: 'hybrid', hiddenNodes: [], exposure: 1.2 } }), /own look/);
  assert.equal(timelineFrameNeedsWebGl2({ brightness: 0.5 }), null);
  assert.match(timelineFrameNeedsWebGl2({ ...plainSample, dipColor: [1, 1, 1] }), /dip through a colour/);
  assert.match(timelineFrameNeedsWebGl2({ ...plainSample, blend: { mix: 0.5 } }), /crossfade/);
  assert.match(timelineFrameNeedsWebGl2({ ...plainSample, overlays: [{}] }), /overlays/);
});

test('one frame that needs WebGL2 sends the whole clip there, so no clip changes device halfway', () => {
  const samples = [plainSample, plainSample, { brightness: 0.5 }, plainSample];
  assert.deepEqual(chooseJobRenderer({ previewRenderer: 'auto', settings: {}, highPrecision: false, timelineSamples: samples }), { renderer: 'auto' });
  samples[2].dipColor = [1, 1, 1];
  const choice = chooseJobRenderer({ previewRenderer: 'auto', settings: {}, highPrecision: false, timelineSamples: samples });
  assert.equal(choice.renderer, 'webgl2');
  assert.match(choice.reason, /dip through a colour/);
  assert.deepEqual(chooseJobRenderer({ previewRenderer: 'auto', settings: {}, highPrecision: false, timelineSamples: [plainSample, plainSample] }), { renderer: 'auto' });
  assert.deepEqual(chooseJobRenderer({ previewRenderer: 'webgl2', settings: {}, highPrecision: false, timelineSamples: samples }), { renderer: 'webgl2' });
});
