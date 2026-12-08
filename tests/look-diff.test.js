import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePng } from '../scripts/agent-icon-png.mjs';
import { comparePixels, frameStatus, lookVerdict, sideBySidePng, summaryMarkdown } from '../scripts/look-diff-compare.mjs';
import { LOOK_DIFF_SCENES } from '../scripts/look-diff-scenes.mjs';
import { lookDiffFrames, parseLookDiffArguments, shouldRunLookDiff } from '../scripts/look-diff.mjs';
import { RECIPES } from '../scripts/recipe-catalog.mjs';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';

function image(width, height, fill) {
  return { width, height, data: Buffer.alloc(width * height * 4, fill) };
}

test('identical pixels compare as identical and one changed channel does not', () => {
  const base = image(4, 3, 100);
  assert.deepEqual(comparePixels(base, image(4, 3, 100)), { identical: true, changedPixels: 0, maxDelta: 0, sizeChanged: false });
  const head = image(4, 3, 100);
  head.data[4 * 5 + 2] = 103;
  assert.deepEqual(comparePixels(base, head), { identical: false, changedPixels: 1, maxDelta: 3, sizeChanged: false });
});

test('renders of different sizes count every pixel as changed', () => {
  const result = comparePixels(image(4, 3, 0), image(4, 2, 0));
  assert.equal(result.identical, false);
  assert.equal(result.sizeChanged, true);
  assert.equal(result.changedPixels, 12);
});

test('the side by side picture holds base, branch and the changed pixels in white', () => {
  const base = image(2, 1, 40);
  const head = image(2, 1, 40);
  head.data[4] = 200;
  const picture = decodePng(sideBySidePng(base, head));
  assert.equal(picture.width, 6);
  assert.equal(picture.height, 1);
  assert.equal(picture.data[0], 40);
  assert.equal(picture.data[(2 + 1) * 4], 200);
  assert.deepEqual([...picture.data.subarray(4 * 4, 4 * 4 + 4)], [10, 10, 10, 255]);
  assert.deepEqual([...picture.data.subarray(5 * 4, 5 * 4 + 4)], [255, 255, 255, 255]);
});

test('a frame that differs from base is changed only when the branch repeats itself', () => {
  assert.equal(frameStatus({ error: 'base: render job failed' }), 'failed');
  assert.equal(frameStatus({ comparison: { identical: true } }), 'identical');
  assert.equal(frameStatus({ comparison: { identical: false }, repeat: { identical: true } }), 'changed');
  assert.equal(frameStatus({ comparison: { identical: false }, repeat: { identical: false } }), 'unstable');
});

test('pixels are unchanged only when every frame is identical', () => {
  assert.equal(lookVerdict([]).pixelsUnchanged, false);
  assert.equal(lookVerdict([{ status: 'identical' }, { status: 'identical' }]).pixelsUnchanged, true);
  for (const status of ['changed', 'unstable', 'failed']) {
    const verdict = lookVerdict([{ status: 'identical' }, { status }]);
    assert.equal(verdict.pixelsUnchanged, false);
    assert.equal(verdict.reason, `1 ${status}`);
  }
});

test('the summary names the verdict, both commits and each frame', () => {
  const markdown = summaryMarkdown({ base: 'a'.repeat(40), head: 'b'.repeat(40), size: { width: 480, height: 270 }, backend: 'cpu',
    frames: [{ name: 'one', status: 'identical' }, { name: 'two', status: 'changed', changedPixels: 13, pixels: 1300, maxDelta: 4 }, { name: 'three', status: 'failed', error: 'base: a | b' }] });
  assert.match(markdown, /Pixels changed or unproven/);
  assert.match(markdown, /bbbbbbbbb against merge base aaaaaaaaa, 480x270, cpu/);
  assert.match(markdown, /\| two \| changed \| 13 px \(1\.00%\), largest step 4 \|/);
  assert.match(markdown, /\| three \| failed \| base: a \/ b \|/);
});

test('the arguments default to a small CPU render and refuse what they cannot use', () => {
  const options = parseLookDiffArguments([]);
  assert.equal(options.width, 480);
  assert.equal(options.height, 270);
  assert.equal(options.backend, 'cpu');
  assert.equal(options.base, null);
  assert.equal(parseLookDiffArguments(['--size', '320x180', '--base', 'origin/main']).width, 320);
  assert.throws(() => parseLookDiffArguments(['--size', '9x9']), /from 64x64 to 1920x1080/);
  assert.throws(() => parseLookDiffArguments(['--backend', 'native']), /cpu or --backend gpu/);
  assert.throws(() => parseLookDiffArguments(['--base']), /needs a value/);
  assert.throws(() => parseLookDiffArguments(['--colour', 'red']), /Unknown option --colour/);
});

test('every recipe page frame and every look scene is rendered once, with unique names', () => {
  const frames = lookDiffFrames({ width: 480, height: 270 });
  const pageFrames = RECIPES.reduce((total, recipe) => total + recipe.frames.length, 0);
  assert.equal(frames.length, pageFrames + LOOK_DIFF_SCENES.length);
  assert.equal(new Set(frames.map(frame => frame.name)).size, frames.length);
  const dolly = frames.find(frame => frame.name === 'dolly-zoom-after');
  assert.deepEqual(dolly.settings, { kind: 'image', width: 480, height: 270, motion: { start: 4.8 } });
});

test('the look scenes are valid recipes that reach node groups, toon steps, lines and depth of field', async () => {
  for (const scene of LOOK_DIFF_SCENES) {
    const recipe = scene.recipe();
    await loadAgentSceneModules(recipe);
    const session = createAgentScene(recipe);
    assert.ok(session.parts.length > 0, scene.name);
  }
  const [graph, toon, depth] = LOOK_DIFF_SCENES.map(scene => scene.recipe());
  assert.ok(graph.materials.find(material => material.id === 'tiles').pattern.graph.nodeGroups.chip);
  assert.equal(toon.materials.find(material => material.id === 'tiles').toon, 3);
  assert.deepEqual(toon.environment.lines, { width: 1.5 });
  assert.equal(depth.camera.fStop, 2);
});

test('the render runs for a look file by the bot rule or a file of the look diff, and skips everything else', () => {
  assert.equal(shouldRunLookDiff([{ filename: 'src/lighting.js', patch: '@@\n+color *= 2.0;' }]).run, true);
  assert.equal(shouldRunLookDiff([{ filename: 'scripts/look-diff-scenes.mjs' }]).run, true);
  const guardOnly = { filename: 'src/lighting.js', patch: "@@\n+if (!scene) {\n+  throw new Error('needs a scene');\n+}" };
  assert.deepEqual(shouldRunLookDiff([guardOnly, { filename: 'docs/look.md' }]), { run: false, reason: 'no look file changed' });
  assert.match(shouldRunLookDiff([{ filename: 'src/post.js', patch: '@@\n+a' }]).reason, /touches src\/post\.js/);
  assert.equal(parseLookDiffArguments(['--should-run', '--base', 'origin/main']).shouldRun, true);
});
