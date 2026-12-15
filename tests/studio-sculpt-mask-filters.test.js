import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { maskedFacesOf, maskedSeedVertices } from '../src/studio-sculpt-mask-filters.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeSculptableRecipe({ withMask = false, withDent = false, withColor = false } = {}) {
  const edits = [
    { op: 'subdivide', levels: 2, mode: 'simple' },
  ];
  if (withDent) {
    edits.push({
      op: 'sculpt',
      strokes: [{ type: 'draw', center: [0, 0.5, 0], radius: 0.45, strength: -0.35, falloff: 'smooth' }],
    });
  }
  if (withMask) {
    edits.push({
      op: 'sculpt',
      select: { normal: [0, 1, 0], maxAngle: 20 },
      strokes: [{ type: 'mask', center: [0, 0.5, 0], radius: 2, strength: 1, falloff: 'constant' }],
    });
  }
  if (withColor) {
    edits.push({
      op: 'vertex_color',
      select: { all: true },
      color: [0.2, 0.2, 0.2],
    });
    edits.push({
      op: 'vertex_color',
      select: { normal: [0, 1, 0], maxAngle: 45 },
      color: [1, 0, 0],
    });
  }
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.5, 0.48, 0.45], roughness: 0.7 }],
    geometries: [{ id: 'clay-geo', type: 'mesh', base: { type: 'box', bevel: 0 }, edits }],
    nodes: [{ id: 'clay', geometry: 'clay-geo', material: 'clay' }],
    camera: { eye: [0, 1.5, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function mountSculpt(testContext, options = {}) {
  const dom = installStudioDom();
  const scene = createAgentScene(makeSculptableRecipe(options));
  const controller = createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('clay');
  const announcements = [];
  const sculptMode = createSculptMode({
    controller,
    announce: message => announcements.push(String(message)),
    getRenderer: () => null,
    updatePart: () => {},
  });
  const bar = createSculptBar({ documentReference: dom.document, sculptMode });
  dom.container.append(bar.element);
  sculptMode.enter();
  bar.sync();
  testContext.after(() => {
    bar.dispose();
    sculptMode.leave();
    dom.uninstall();
  });
  return { dom, controller, sculptMode, bar, announcements };
}

test('Sculpt Filters section runs Smooth, Inflate, Relax, Sharpen, and Enhance as single undo steps (#4170)', testContext => {
  const { bar, controller, sculptMode } = mountSculpt(testContext, { withDent: true });
  const filterButtons = bar.panelElement.querySelectorAll('button').filter(button => button.dataset.sculptFilter);
  assert.deepEqual(filterButtons.map(button => button.dataset.sculptFilter), ['smooth', 'inflate', 'relax', 'sharpen', 'enhance']);

  const strengthInput = byLabel(bar.panelElement, 'Sculpt filter strength');
  const passesInput = byLabel(bar.panelElement, 'Sculpt filter passes');
  strengthInput.value = '0.4';
  dispatch(strengthInput, 'change');
  passesInput.value = '3';
  dispatch(passesInput, 'change');
  assert.equal(sculptMode.maskFilters.filterStrength, 0.4);
  assert.equal(sculptMode.maskFilters.filterIterations, 3);

  const editsBefore = controller.exportRecipe().geometries[0].edits.length;
  for (const name of ['smooth', 'inflate', 'relax', 'sharpen', 'enhance']) {
    const button = filterButtons.find(candidate => candidate.dataset.sculptFilter === name);
    dispatch(button, 'click');
    const edits = controller.exportRecipe().geometries[0].edits;
    assert.equal(edits.length, editsBefore + 1, `${name} appended one sculpt edit`);
    const lastStroke = edits.at(-1).strokes[0];
    assert.equal(lastStroke.filter, name);
    assert.equal(lastStroke.strength, 0.4);
    assert.equal(lastStroke.iterations, 3);
    assert.equal(lastStroke.useMask, true);
    controller.undo();
    assert.equal(controller.exportRecipe().geometries[0].edits.length, editsBefore, `${name} reverted in one undo step`);
  }
});

test('Sculpt Mask section runs Grow, Shrink, Sharpen, Expand, Cavity, Color, Extract, and Slice (#4170)', testContext => {
  const { bar, controller, sculptMode } = mountSculpt(testContext, { withMask: true, withDent: true, withColor: true });

  // Grow, Shrink, Sharpen write mask-op sculpt filter entries
  const growBtn = byLabel(bar.panelElement, 'Grow Mask');
  const shrinkBtn = byLabel(bar.panelElement, 'Shrink Mask');
  const sharpenBtn = byLabel(bar.panelElement, 'Sharpen Mask');
  dispatch(growBtn, 'click');
  assert.equal(controller.exportRecipe().geometries[0].edits.at(-1).strokes[0].filter, 'grow_mask');
  dispatch(shrinkBtn, 'click');
  assert.equal(controller.exportRecipe().geometries[0].edits.at(-1).strokes[0].filter, 'shrink_mask');
  dispatch(sharpenBtn, 'click');
  assert.equal(controller.exportRecipe().geometries[0].edits.at(-1).strokes[0].filter, 'sharpen_mask');

  // Expand mask expands from currently masked seeds
  const expandResult = sculptMode.maskFilters.expandCurrentMask(1);
  assert.equal(expandResult.ok, true);
  assert.ok(expandResult.faceCount > 0);

  // Mask by cavity masks dented faces
  const cavityResult = sculptMode.maskFilters.applyMaskByCavity(5);
  assert.equal(cavityResult.ok, true);
  assert.ok(cavityResult.faceCount > 0);

  // Mask by color masks red top faces
  sculptMode.surfaceBrushes.setColor([1, 0, 0]);
  const colorResult = sculptMode.maskFilters.applyMaskByColor();
  assert.equal(colorResult.ok, true);
  assert.ok(colorResult.faceCount > 0);

  // Extract masked shell creates a new solidified node while keeping original intact
  const nodesBefore = controller.exportRecipe().nodes.length;
  const extractResult = sculptMode.maskFilters.extractMaskedShell(0.06);
  assert.equal(extractResult.ok, true);
  assert.equal(controller.exportRecipe().nodes.length, nodesBefore + 1);
  const extractedGeo = controller.exportRecipe().geometries.find(geometry => geometry.id === extractResult.geometryId);
  assert.equal(extractedGeo.stack.at(-1).op, 'solidify');
  assert.equal(extractedGeo.stack.at(-1).thickness, 0.06);
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.length, nodesBefore, 'extract shell undoes in one step');

  // Slice masked part separates masked faces into a second node in one undo step
  const sliceResult = sculptMode.maskFilters.sliceMaskedPart();
  assert.equal(sliceResult.ok, true);
  assert.equal(controller.exportRecipe().nodes.length, nodesBefore + 1);
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.length, nodesBefore, 'slice undoes in one step');
});

test('Sculpt Mask helpers refuse gracefully when no mask exists yet (#4170)', testContext => {
  const { sculptMode } = mountSculpt(testContext, { withMask: false });
  assert.equal(sculptMode.maskFilters.expandCurrentMask().ok, false);
  assert.equal(sculptMode.maskFilters.extractMaskedShell().ok, false);
  assert.equal(sculptMode.maskFilters.sliceMaskedPart().ok, false);
  assert.equal(sculptMode.maskFilters.applyMaskByColor().ok, false);

  const tinyMesh = {
    vertexCount: 4,
    faceCount: 1,
    faceOffsets: new Uint32Array([0, 4]),
    cornerVertices: new Uint32Array([0, 1, 2, 3]),
    attributes: { point: { mask: { data: new Float32Array([1, 0, 0, 0]), size: 1 } } },
  };
  assert.deepEqual(maskedSeedVertices(tinyMesh), [0]);
  assert.deepEqual(maskedFacesOf(tinyMesh, tinyMesh.attributes.point.mask.data, { requireAllCorners: false }), [0]);
  assert.deepEqual(maskedFacesOf(tinyMesh, tinyMesh.attributes.point.mask.data, { requireAllCorners: true }), []);
});
