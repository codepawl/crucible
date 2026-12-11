import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createGroomBrush } from '../src/studio-groom-brush.js';
import { GROOM_STROKE_CAP, planGroomCommit } from '../src/studio-groom-strokes.js';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const HEAD_SCALE = 0.5;
const HEAD_LIFT = 1;

function hairRecipe(groom, extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [
      { id: 'head', geometry: 'head', material: 'fur', translation: [0, HEAD_LIFT, 0], scale: [HEAD_SCALE, HEAD_SCALE, HEAD_SCALE] },
      { id: 'strands', geometry: 'strands', material: 'fur' },
    ].map(node => (node.id === 'strands' ? { ...node, id: 'fur' } : node)),
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: 60, length: 0.2, segments: 4, droop: 1, ...extra, ...(groom && { groom }) }] },
    camera: { eye: [0, 1.4, 3], target: [0, HEAD_LIFT, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function mount(testContext, recipe = hairRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  studio.controller.selectNode('fur');
  return studio.controller;
}

function brushOn(controller, kind, messages = []) {
  const original = controller.scene.parts.find(part => part.name === 'fur');
  const uploads = [];
  const renderer = { partLocations: new Map([[original, {}]]), groundPart: null };
  renderer.replaceParts = parts => { renderer.partLocations = new Map(parts.map(part => [part, {}])); };
  let clock = 0;
  const brush = createGroomBrush({
    controller,
    announce: message => messages.push(message),
    getRenderer: () => renderer,
    updatePart: (_, part, positions) => uploads.push(positions.slice()),
    now: () => (clock += 100),
  });
  brush.state.armed = true;
  brush.state.kind = kind;
  brush.state.radius = 0.15;
  brush.state.strength = 1;
  return { brush, original, uploads, messages };
}

function overHair(brush) {
  for (let pixelY = 260; pixelY < 340; pixelY += 10) {
    for (let pixelX = 400; pixelX < 450; pixelX += 10) {
      if (brush.begin(pixelX, pixelY)) return [pixelX, pixelY];
    }
  }
  return null;
}

async function letSceneBuilderLoad() {
  await import('../src/agent-scene.js');
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

const groomOf = controller => controller.exportRecipe().particles.systems[0].groom ?? [];
const furPositions = controller => controller.scene.parts.find(part => part.name === 'fur').geometry.positions;

test('a slide drag previews moved strands, commits slide strokes with a direction and undoes as one step', async testContext => {
  const controller = mount(testContext);
  const { brush, original, uploads } = brushOn(controller, 'slide');
  const [pixelX, pixelY] = overHair(brush);
  await letSceneBuilderLoad();
  for (let step = 1; step <= 8; step += 1) brush.move(pixelX + step * 12, pixelY);
  assert.ok(uploads.length > 0, 'the preview uploaded strands while dragging');
  assert.notDeepEqual(Array.from(uploads.at(-1)), Array.from(original.geometry.positions), 'the strands moved in the preview');
  assert.equal(brush.end().ok, true);
  const strokes = groomOf(controller);
  assert.ok(strokes.length >= 2 && strokes.every(stroke => stroke.type === 'slide' && stroke.direction.length === 3 && !('count' in stroke)));
  controller.undo();
  assert.deepEqual(groomOf(controller), []);
});

test('slide on skinned hair says what to change and adds nothing', () => {
  const recipe = hairRecipe(undefined, { skinned: true });
  const slide = { type: 'slide', center: [0, 1, 0], radius: 0.1, strength: 1, falloff: 'smooth', direction: [1, 0, 0] };
  const plan = planGroomCommit(recipe, 'fur', [slide]);
  assert.equal(plan.ok, false);
  assert.match(plan.message, /Slide moves roots along the skin.*Turn skinned off.*another brush/);
  assert.equal(planGroomCommit(recipe, 'fur', [{ ...slide, type: 'cut', direction: undefined }]).ok, true);
});

test('undo after an add drag brings back the original strand count and redo grows it again', async testContext => {
  const controller = mount(testContext);
  const { brush, original } = brushOn(controller, 'add');
  const [pixelX, pixelY] = overHair(brush);
  await letSceneBuilderLoad();
  for (let step = 1; step <= 6; step += 1) brush.move(pixelX + step * 12, pixelY);
  const plain = original.geometry.positions.length;
  assert.equal(brush.end().ok, true);
  assert.equal(brush.dragging, false);
  assert.ok(furPositions(controller).length > plain, 'the commit grew strands');
  controller.undo();
  assert.equal(furPositions(controller).length, plain);
  assert.deepEqual(groomOf(controller), []);
  controller.redo();
  assert.ok(furPositions(controller).length > plain);
});

test('hair full of slide and add strokes refuses another drag and names the limit', testContext => {
  const full = Array.from({ length: GROOM_STROKE_CAP }, (_, index) => (index % 2
    ? { type: 'add', center: [0, 1, 0], radius: 0.1, strength: 0.5, falloff: 'smooth', count: 1, seed: index }
    : { type: 'slide', center: [0, 1, 0], radius: 0.1, strength: 0.5, falloff: 'smooth', direction: [1, 0, 0] }));
  const controller = mount(testContext, hairRecipe(full));
  const { brush, messages } = brushOn(controller, 'slide');
  assert.equal(brush.begin(450, 300), false);
  assert.match(messages.at(-1), new RegExp(`Hair has ${GROOM_STROKE_CAP} of ${GROOM_STROKE_CAP} groom strokes`));
  assert.ok(createAgentScene(controller.exportRecipe()).parts.length > 0, 'the full list still builds');
});
