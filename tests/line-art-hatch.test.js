// Pen hatching (#3752): `environment.lines.hatch` draws screen-space strokes where the lit surface is dark. The field is
// opt-in, so the unit tests pin the validation and the render test pins the pixels: no hatch changes nothing, hatch changes
// the dark wall and leaves the bright wall alone, and the cross direction adds strokes to the darkest part only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LINE_HATCH_DEFAULTS, LINE_HATCH_LIMITS, resolveLineArt } from '../src/line-art.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { withDevServerPage } from './helpers/dev-server-browser.js';

const IMAGE_SIZE = 160;
const MINIMUM_LEVELS = 3;
const NO_OUTLINES = { boundaries: false, creaseAngle: 0, depthJump: 0 };

test('hatch true takes the defaults, and a missing, false or null hatch leaves no field', () => {
  assert.deepEqual(resolveLineArt({ hatch: true }).hatch, { ...LINE_HATCH_DEFAULTS });
  for (const hatch of [undefined, false, null]) assert.equal('hatch' in resolveLineArt({ hatch }), false);
  assert.equal('hatch' in resolveLineArt({}), false);
  assert.deepEqual(resolveLineArt({ hatch: { angle: -30 } }).hatch, { ...LINE_HATCH_DEFAULTS, angle: -30 });
});

test('a resolved hatch passes through resolveLineArt unchanged', () => {
  const once = resolveLineArt({ hatch: { density: 20, cross: false } });
  assert.deepEqual(resolveLineArt(once), once);
});

test('hatch fields are checked with messages that name the field and the fix', () => {
  const [densityMinimum, densityMaximum] = LINE_HATCH_LIMITS.density;
  assert.throws(() => resolveLineArt({ hatch: { density: 0 } }), new RegExp(`lines\\.hatch\\.density must be a number between ${densityMinimum} and ${densityMaximum}`));
  assert.throws(() => resolveLineArt({ hatch: { angle: 400 } }), /lines\.hatch\.angle must be a number between -180 and 180/);
  assert.throws(() => resolveLineArt({ hatch: { width: 9 } }), /lines\.hatch\.width must be a number between 0\.25 and 4/);
  assert.throws(() => resolveLineArt({ hatch: { threshold: 0 } }), /lines\.hatch\.threshold must be a number between 0\.05 and 1/);
  assert.throws(() => resolveLineArt({ hatch: { cross: 'yes' } }), /lines\.hatch\.cross must be true or false/);
  assert.throws(() => resolveLineArt({ hatch: { spacing: 4 } }), /lines\.hatch has unknown field: spacing\. Allowed: density, angle, width, cross, threshold/);
  assert.throws(() => resolveLineArt({ hatch: 'dense' }), /lines\.hatch must be true, false or an object/);
  assert.throws(() => resolveLineArt({ hatch: [] }), /lines\.hatch must be true, false or an object/);
});

test('scene_capabilities lists the hatch fields', () => {
  assert.match(AGENT_SCENE_CAPABILITIES.lineArt.fields, /hatch \{density, angle, width, cross, threshold\}/);
});

// A dark wall on the left half and a bright wall on the right half, both facing the camera.
const DARK_AND_BRIGHT_WALLS = {
  camera: { eye: [0, 0, 5], target: [0, 0, 0], fov: 40 },
  parts: [
    { name: 'dark', at: [-2, 0, 0], scale: [4, 8, 0.1], color: [0.01, 0.01, 0.01] },
    { name: 'bright', at: [2, 0, 0], scale: [4, 8, 0.1], color: [0.9, 0.9, 0.9] },
  ],
};
const DARK_REGION = { left: 8, right: 72, top: 8, bottom: 152 };
const BRIGHT_REGION = { left: 88, right: 152, top: 8, bottom: 152 };

async function drawFrames(page, scene, lineSets) {
  const task = async ({ imageSize, scene, lineSets }) => {
    const { box } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    const { installRenderPasses } = await import('/src/render-passes.js');
    const { installLineArt, resolveLineArt } = await import('/src/line-art.js');
    const canvas = document.createElement('canvas');
    canvas.width = imageSize;
    canvas.height = imageSize;
    document.body.append(canvas);
    const copy = document.createElement('canvas');
    copy.width = imageSize;
    copy.height = imageSize;
    const copyContext = copy.getContext('2d', { willReadFrequently: true });
    const parts = scene.parts.map(part => {
      const [scaleX, scaleY, scaleZ] = part.scale;
      const [x, y, z] = part.at;
      const matrix = new Float32Array([scaleX, 0, 0, 0, 0, scaleY, 0, 0, 0, 0, scaleZ, 0, x, y, z, 1]);
      return { name: part.name, geometry: box(0, 1), matrix, material: { id: `${part.name}-material`, tag: 'surface', color: part.color, metallic: 0, roughness: 0.9 } };
    });
    const renderer = installLineArt(installRenderPasses(new CrucibleRenderer(canvas, parts, { ground: false, world: true, samples: 1, pixelRatio: 1, depth: true })));
    renderer.resize();
    const frames = {};
    for (const [name, lines] of [['plain', null], ...Object.entries(lineSets)]) {
      const frame = { ...scene.camera, up: [0, 1, 0], time: 0, wind: 0, exposure: 1, effects: {}, lines: lines ? resolveLineArt(lines) : undefined };
      renderer.render(frame);
      renderer.render(frame);
      copyContext.drawImage(canvas, 0, 0, imageSize, imageSize);
      frames[name] = Array.from(copyContext.getImageData(0, 0, imageSize, imageSize).data);
    }
    renderer.dispose();
    return frames;
  };
  return page.evaluate(task, { imageSize: IMAGE_SIZE, scene, lineSets });
}

function changedPixelCount(frame, plain, region) {
  let count = 0;
  for (let row = region.top; row <= region.bottom; row++) {
    for (let column = region.left; column <= region.right; column++) {
      const index = (row * IMAGE_SIZE + column) * 4;
      const levels = Math.max(...[0, 1, 2].map(channel => Math.abs(frame[index + channel] - plain[index + channel])));
      if (levels >= MINIMUM_LEVELS) count++;
    }
  }
  return count;
}

function regionArea(region) {
  return (region.right - region.left + 1) * (region.bottom - region.top + 1);
}

test('without hatch the pixels are unchanged; with hatch the dark wall gets strokes and the bright wall stays as drawn', async (testContext) => {
  await withDevServerPage(testContext, async (page) => {
    const frames = await drawFrames(page, DARK_AND_BRIGHT_WALLS, {
      withoutHatch: { ...NO_OUTLINES },
      hatchOff: { ...NO_OUTLINES, hatch: false },
      hatched: { ...NO_OUTLINES, hatch: true },
      hatchedAgain: { ...NO_OUTLINES, hatch: true },
    });
    const everywhere = { left: 0, right: IMAGE_SIZE - 1, top: 0, bottom: IMAGE_SIZE - 1 };
    assert.equal(changedPixelCount(frames.withoutHatch, frames.plain, everywhere), 0);
    assert.equal(changedPixelCount(frames.hatchOff, frames.plain, everywhere), 0);
    assert.equal(changedPixelCount(frames.hatched, frames.plain, BRIGHT_REGION), 0, 'the bright wall must not be hatched');
    const darkChanged = changedPixelCount(frames.hatched, frames.plain, DARK_REGION);
    assert.ok(darkChanged > regionArea(DARK_REGION) * 0.05, `the dark wall should carry strokes, changed ${darkChanged} pixels`);
    assert.deepEqual(frames.hatchedAgain, frames.hatched, 'a still camera draws the same strokes every frame');
  });
});

test('the cross direction adds strokes in the dark wall, and width and density change the strokes', async (testContext) => {
  await withDevServerPage(testContext, async (page) => {
    const frames = await drawFrames(page, DARK_AND_BRIGHT_WALLS, {
      single: { ...NO_OUTLINES, hatch: { cross: false, threshold: 0.9 } },
      crossed: { ...NO_OUTLINES, hatch: { cross: true, threshold: 0.9 } },
      dense: { ...NO_OUTLINES, hatch: { cross: false, density: 40, threshold: 0.9 } },
      belowThreshold: { ...NO_OUTLINES, hatch: { threshold: 0.05 } },
    });
    const single = changedPixelCount(frames.single, frames.plain, DARK_REGION);
    const crossed = changedPixelCount(frames.crossed, frames.plain, DARK_REGION);
    const dense = changedPixelCount(frames.dense, frames.plain, DARK_REGION);
    assert.ok(crossed > single * 1.3, `cross should add strokes: ${single} then ${crossed}`);
    assert.ok(dense > single * 1.5, `a denser hatch should cover more: ${single} then ${dense}`);
    assert.ok(changedPixelCount(frames.belowThreshold, frames.plain, DARK_REGION) < single, 'a threshold below the wall brightness hatches less');
  });
});
