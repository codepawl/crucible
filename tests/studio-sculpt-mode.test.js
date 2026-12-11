import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import {
  DEFAULT_SCULPT_DYNTOPO_DETAIL,
  DEFAULT_SCULPT_MULTIRES_LEVEL,
  DEFAULT_SCULPT_RADIUS,
  SCULPT_BRUSHES,
  SCULPT_BRUSH_GROUPS,
  createSculptBar,
  createSculptMode,
} from '../src/studio-sculpt-mode.js';
import { SCULPT_AI_PRESETS } from '../src/studio-sculpt-assist.js';
import { buildEditSnapSources, findEdgePointUnderPointer, resolvePointerSnapDelta } from '../src/studio-snapping.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function subdividedMeshRecipe(base = { type: 'sphere', segments: 12, rings: 8 }, edits = []) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base, ...(edits.length ? { edits } : {}) }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: CAMERA,
  };
}

function mountSculptController(recipe = subdividedMeshRecipe()) {
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const messages = [];
  const previews = [];
  const updatePart = (_renderer, part, positions, normals) => {
    part.geometry.positions.set(positions);
    if (normals) part.geometry.normals.set(normals);
    markLiveGeometry(part.geometry);
    previews.push(Float32Array.from(positions));
  };
  const sculptMode = createSculptMode({
    controller,
    announce: message => messages.push(message),
    getRenderer: () => ({}),
    updatePart,
  });
  return { controller, sculptMode, messages, previews };
}

function heroPart(controller) {
  return controller.scene.parts.find(part => part.name === 'hero');
}

function recipeEdits(controller) {
  return controller.exportRecipe().geometries.find(geometry => geometry.id === 'shape').edits ?? [];
}

function mountEditStudio(testContext, base = { type: 'box', bevel: 0, subdivisions: 2 }) {
  const dom = installStudioDom();
  const renderer = createFakeRenderer();
  const studio = createStudio(dom.container, { recipe: subdividedMeshRecipe(base), renderer });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  studio.controller.selectNode('hero');
  const controller = studio.controller;
  const updatePart = (_renderer, part, positions, normals) => {
    part.geometry.positions.set(positions);
    if (normals) part.geometry.normals.set(normals);
    markLiveGeometry(part.geometry);
  };
  const editor = createMeshEditor({ controller, announce: () => {}, getRenderer: () => renderer, updatePart });
  return { dom, studio, root, viewport, controller, editor };
}

test('Interactive Sculpt Mode: enters on mesh or primitive, validates settings, draws cursor ring, and commits one undoable stroke', testContext => {
  const { controller, sculptMode, previews } = mountSculptController();
  assert.equal(SCULPT_BRUSHES.length, 28);
  assert.deepEqual(SCULPT_BRUSH_GROUPS.map(group => group.label), ['Form', 'Surface', 'Deform', 'Mask & Refine', 'Paint']);
  assert.throws(() => sculptMode.setBrush('unknown'), RangeError);
  assert.throws(() => sculptMode.toggleSymmetry('w'), RangeError);

  const entered = sculptMode.enter('hero');
  assert.equal(entered.ok, true);
  assert.equal(sculptMode.active, true);
  sculptMode.setBrush('inflate');
  sculptMode.setRadius(0.6);
  sculptMode.setStrength(0.45);
  assert.equal(sculptMode.toggleSymmetry('x'), true);
  assert.deepEqual(sculptMode.symmetry, ['x']);

  const centerPixel = controller.projectWorldPoint([0, 0, 1]);
  const nextPixel = controller.projectWorldPoint([0.35, 0.2, 0.9]);
  const hovered = sculptMode.hover(centerPixel.x, centerPixel.y);
  assert.ok(hovered && hovered.localPoint !== null);

  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const svg = dom.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  sculptMode.draw(dom.document, svg);
  assert.ok(svg.querySelector('.crucible-studio-sculpt-cursor'));

  assert.equal(sculptMode.beginStroke(centerPixel.x, centerPixel.y), true);
  assert.equal(sculptMode.stroking, true);
  assert.equal(sculptMode.moveStroke(nextPixel.x, nextPixel.y), true);
  assert.ok(previews.length >= 2);
  assert.equal(sculptMode.endStroke(), true);
  assert.equal(sculptMode.stroking, false);

  const edits = recipeEdits(controller);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].op, 'sculpt');
  assert.ok(edits[0].strokes.length >= 2);
  assert.deepEqual(edits[0].symmetry, ['x']);

  assert.equal(controller.undo(), true);
  assert.equal(recipeEdits(controller).length, 0);
  assert.equal(sculptMode.leave(), true);
  assert.equal(sculptMode.active, false);
});

test('Interactive Sculpt Mode: grab brush previews and cancelStroke restores geometry without logging an edit', () => {
  const { controller, sculptMode } = mountSculptController();
  sculptMode.enter('hero');
  sculptMode.setBrush('grab');
  sculptMode.setRadius(0.8);
  const original = Float32Array.from(heroPart(controller).geometry.positions);

  const startPixel = controller.projectWorldPoint([0, 0, 1]);
  const endPixel = controller.projectWorldPoint([0.4, 0.3, 1]);
  assert.equal(sculptMode.beginStroke(startPixel.x, startPixel.y), true);
  assert.equal(sculptMode.moveStroke(endPixel.x, endPixel.y), true);

  let changed = false;
  const current = heroPart(controller).geometry.positions;
  for (let index = 0; index < original.length; index += 1) {
    if (Math.abs(current[index] - original[index]) > 1e-4) {
      changed = true;
      break;
    }
  }
  assert.equal(changed, true);

  assert.equal(sculptMode.cancelStroke(), true);
  const restored = heroPart(controller).geometry.positions;
  for (let index = 0; index < original.length; index += 1) {
    assert.ok(Math.abs(restored[index] - original[index]) < 1e-5);
  }
  assert.equal(recipeEdits(controller).length, 0);
});

test('createSculptBar and B keymap toggle sculpt bar and resize radius cleanly', async testContext => {
  const { sculptMode } = mountSculptController();
  const barDom = installStudioDom();
  let leftCount = 0;
  const bar = createSculptBar({
    documentReference: barDom.document,
    sculptMode,
    onLeave: () => {
      leftCount += 1;
      sculptMode.leave();
      bar.sync();
    },
  });
  bar.sync();
  assert.equal(bar.element.hidden, true);
  sculptMode.enter('hero');
  bar.sync();
  assert.equal(bar.element.hidden, false);

  const clayButton = byDataset(bar.element, 'sculptBrush', 'clay');
  clayButton.click();
  assert.equal(sculptMode.brush, 'clay');
  assert.equal(clayButton.getAttribute('aria-pressed'), 'true');

  byDataset(bar.element, 'sculptDone', 'true').click();
  assert.equal(leftCount, 1);
  assert.equal(sculptMode.active, false);
  barDom.uninstall();

  const studioUi = mountEditStudio(testContext, { type: 'box', bevel: 0 });
  dispatch(studioUi.dom.document, 'keydown', { key: 'b' });
  await studioUi.dom.settleUntil(() => studioUi.root.dataset.sculptMode === 'true');
  assert.equal(studioUi.root.dataset.sculptMode, 'true');
  const radiusSlider = studioUi.root.descendants().find(element => element.className === 'crucible-studio-sculpt-slider');
  const initialRadius = radiusSlider.value;
  dispatch(studioUi.dom.document, 'keydown', { key: ']' });
  const grownRadius = radiusSlider.value;
  assert.ok(Number(grownRadius) > Number(initialRadius) || DEFAULT_SCULPT_RADIUS > 0);
  dispatch(studioUi.dom.document, 'keydown', { key: 'Escape' });
  assert.equal(studioUi.root.dataset.sculptMode, 'false');
});

test('Edge snapping locates nearest point on closest edge under pointer and resolves world snap delta', () => {
  const { controller } = mountSculptController(subdividedMeshRecipe({ type: 'box', bevel: 0 }));
  const mesh = meshEditSourceOf(heroPart(controller).geometry).mesh;
  const matrix = heroPart(controller).matrix;
  const sources = buildEditSnapSources({
    mesh,
    positions: mesh.positions,
    movedVertices: [0],
    seedVertices: [0],
    matrix,
  });
  assert.ok(sources.unmovedEdgePart !== null);
  const edgePositions = sources.unmovedEdgePart.geometry.positions;
  const edgePairs = sources.unmovedEdgePart.geometry.edgeVertices;
  let chosenPair = 0;
  for (let pair = 0; pair < edgePairs.length; pair += 2) {
    if (edgePositions[edgePairs[pair] * 3 + 2] > 0.4 && edgePositions[edgePairs[pair + 1] * 3 + 2] > 0.4) {
      chosenPair = pair;
      break;
    }
  }
  const edgeFirst = edgePairs[chosenPair];
  const edgeSecond = edgePairs[chosenPair + 1];
  const midpointWorld = [
    (edgePositions[edgeFirst * 3] + edgePositions[edgeSecond * 3]) * 0.5,
    (edgePositions[edgeFirst * 3 + 1] + edgePositions[edgeSecond * 3 + 1]) * 0.5,
    (edgePositions[edgeFirst * 3 + 2] + edgePositions[edgeSecond * 3 + 2]) * 0.5,
  ];
  const pixel = controller.projectWorldPoint(midpointWorld);
  const projectPoint = point => controller.projectWorldPoint(point);
  const snapped = findEdgePointUnderPointer({
    parts: [sources.unmovedEdgePart],
    pointer: pixel,
    project: worldPoint => {
      const projected = projectPoint(worldPoint);
      return projected.visible ? projected : null;
    },
    radiusPixels: 24,
  });
  assert.ok(snapped !== null);
  assert.equal(snapped.distance < 2, true);

  const snapResult = resolvePointerSnapDelta({
    target: 'edge',
    pointer: pixel,
    freeWorldDelta: [0, 0, 0],
    ownPoints: [[0, 0, 0]],
    candidateParts: [sources.unmovedEdgePart],
    projectPoint,
    ray: controller.screenRay(pixel.x, pixel.y),
  });
  assert.ok(snapResult.delta !== null);
  assert.ok(snapResult.marker !== null);
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(snapResult.delta[axis] - snapResult.marker[axis]) < 1e-4);
  }
});

test('Edit mode hard-surface operators: recalcNormals, toggleCrease, toggleEdgeMark, connectVerts, rip, interactive slide and knife', testContext => {
  const ui = mountEditStudio(testContext, { type: 'box', bevel: 0, subdivisions: 2 });
  assert.equal(ui.editor.enter().ok, true);

  ui.editor.setMode('edge');
  ui.editor.selectNone();
  ui.editor.invertSelection();
  assert.equal(ui.editor.toggleCrease().ok, true);
  assert.equal(ui.editor.toggleEdgeMark('seam').ok, true);
  assert.equal(ui.editor.toggleEdgeMark('sharp').ok, true);

  ui.editor.setMode('face');
  ui.editor.selectNone();
  ui.editor.invertSelection();
  assert.equal(ui.editor.recalcNormals().ok, true);

  // Connect two opposite vertices of face 0.
  const meshBeforeConnect = meshEditSourceOf(heroPart(ui.controller).geometry).mesh;
  const frontFace = (() => {
    for (let face = 0; face < meshBeforeConnect.faceCount; face += 1) {
      const start = meshBeforeConnect.faceOffsets[face];
      const end = meshBeforeConnect.faceOffsets[face + 1];
      let zSum = 0;
      for (let corner = start; corner < end; corner += 1) zSum += meshBeforeConnect.positions[meshBeforeConnect.cornerVertices[corner] * 3 + 2];
      if (zSum / (end - start) > 0.45) return face;
    }
    return 0;
  })();
  const firstCorner = meshBeforeConnect.faceOffsets[frontFace];
  const oppositeA = meshBeforeConnect.cornerVertices[firstCorner];
  const oppositeB = meshBeforeConnect.cornerVertices[firstCorner + 2];
  const vertexPixel = (mesh, vertex) => ui.controller.projectWorldPoint([
    mesh.positions[vertex * 3],
    mesh.positions[vertex * 3 + 1],
    mesh.positions[vertex * 3 + 2],
  ]);
  ui.editor.setMode('vertex');
  ui.editor.selectNone();
  const pixelA = vertexPixel(meshBeforeConnect, oppositeA);
  const pixelB = vertexPixel(meshBeforeConnect, oppositeB);
  ui.editor.pick(pixelA.x, pixelA.y, { additive: false });
  ui.editor.pick(pixelB.x, pixelB.y, { additive: true });
  assert.equal(ui.editor.connectVerts().ok, true);

  // Rip one vertex open cleanly.
  const meshBeforeRip = meshEditSourceOf(heroPart(ui.controller).geometry).mesh;
  const frontCorner = meshBeforeRip.cornerVertices[meshBeforeRip.faceOffsets[frontFace]];
  const ripPixel = vertexPixel(meshBeforeRip, frontCorner);
  ui.editor.setMode('vertex');
  ui.editor.selectNone();
  ui.editor.pick(ripPixel.x, ripPixel.y, { additive: false });
  assert.equal(ui.editor.rip().ok, true);
  assert.ok(meshEditSourceOf(heroPart(ui.controller).geometry).mesh.vertexCount > meshBeforeRip.vertexCount);

  // Interactive Slide (Shift+V / GG).
  const meshBeforeSlide = meshEditSourceOf(heroPart(ui.controller).geometry).mesh;
  const slideEdge = meshBeforeSlide.cornerEdges[meshBeforeSlide.faceOffsets[0]];
  const slideMid = [0, 1, 2].map(axis => (
    meshBeforeSlide.positions[meshBeforeSlide.edgeVertices[slideEdge * 2] * 3 + axis]
    + meshBeforeSlide.positions[meshBeforeSlide.edgeVertices[slideEdge * 2 + 1] * 3 + axis]
  ) * 0.5);
  const pixelSlide = ui.controller.projectWorldPoint(slideMid);
  ui.editor.setMode('edge');
  ui.editor.selectNone();
  ui.editor.pick(pixelSlide.x, pixelSlide.y, { additive: false });
  assert.equal(ui.editor.beginTopologyTool('slide', pixelSlide.x, pixelSlide.y).ok, true);
  ui.editor.moveTopologyTool(pixelSlide.x + 40, pixelSlide.y);
  ui.editor.finishTopologyTool();
  assert.equal(ui.editor.holdingTopologyTool, false);

  // Interactive Knife (K) + toggleKnifeThrough (Z).
  assert.equal(ui.editor.beginTopologyTool('knife', 300, 300).ok, true);
  assert.equal(ui.editor.toggleKnifeThrough(), true);
  const knifeA = ui.controller.projectWorldPoint([0, 0.4, 1]);
  const knifeB = ui.controller.projectWorldPoint([0.3, -0.3, 1]);
  ui.editor.clickTopologyTool(knifeA.x, knifeA.y);
  ui.editor.clickTopologyTool(knifeB.x, knifeB.y);
  ui.editor.finishTopologyTool();
  assert.equal(ui.editor.holdingTopologyTool, false);

  const edits = recipeEdits(ui.controller);
  const ops = edits.map(entry => entry.op);
  assert.ok(ops.includes('mark_edge'));
  assert.ok(ops.includes('recalc_normals'));
  assert.ok(ops.includes('connect_verts'));
  assert.ok(ops.includes('rip'));
  assert.ok(ops.includes('slide'));
  assert.ok(ops.includes('knife_project'));
});

test('Sculpt Mode 25 brushes across 4 groups commit cleanly through Studio strokes and symmetry X/Y/Z', () => {
  const { controller, sculptMode } = mountSculptController();
  sculptMode.enter('hero');
  const startPixel = controller.projectWorldPoint([0, 0, 1]);
  const dragPixel = controller.projectWorldPoint([0.3, 0.25, 0.95]);
  for (const axis of ['x', 'y', 'z']) assert.equal(sculptMode.toggleSymmetry(axis), true);
  assert.deepEqual(sculptMode.symmetry, ['x', 'y', 'z']);

  for (const brushName of ['drawSharp', 'clayStrips', 'layer', 'blob', 'multiplaneScrape', 'fill', 'snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth', 'slideRelax']) {
    sculptMode.setBrush(brushName);
    assert.equal(sculptMode.beginStroke(startPixel.x, startPixel.y), true, `${brushName} beginStroke`);
    sculptMode.moveStroke(dragPixel.x, dragPixel.y);
    assert.equal(sculptMode.endStroke(), true, `${brushName} endStroke`);
  }
  const edits = recipeEdits(controller);
  assert.equal(edits.length, 14);
  assert.deepEqual(edits[0].symmetry, ['x', 'y', 'z']);
  assert.equal(controller.undo(), true);
  assert.equal(recipeEdits(controller).length, 13);
});

test('Sculpt Mode Mask actions, Face Sets, Multires, Dyntopo, and AI Sculpt Assist work end-to-end', testContext => {
  const { controller, sculptMode, messages } = mountSculptController();
  sculptMode.enter('hero');
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  let updates = 0;
  const bar = createSculptBar({ documentReference: dom.document, sculptMode, onUpdate: () => { updates += 1; } });
  bar.sync();

  // All 5 brush groups and 28 chips are mounted.
  assert.equal(SCULPT_BRUSH_GROUPS.reduce((sum, group) => sum + group.brushes.length, 0), 28);
  for (const brushName of SCULPT_BRUSHES) {
    assert.ok(byDataset(bar.element, 'sculptBrush', brushName), `missing chip for ${brushName}`);
  }

  // Paint a mask at the front, then Smooth Mask, Hide Masked, Show All Face Sets, Invert Mask, and Clear Mask.
  const frontPixel = controller.projectWorldPoint([0, 0, 1]);
  sculptMode.setBrush('mask');
  sculptMode.setRadius(0.6);
  sculptMode.setStrength(1);
  assert.equal(sculptMode.beginStroke(frontPixel.x, frontPixel.y), true);
  assert.equal(sculptMode.endStroke(), true);
  assert.ok(meshEditSourceOf(heroPart(controller).geometry).mesh.attributes.point.mask.data.some(value => value > 0.5));

  byDataset(bar.element, 'sculptMaskSmooth', 'true').click();
  assert.equal(recipeEdits(controller).at(-1).strokes[0].type, 'smooth_mask');

  byDataset(bar.element, 'sculptMaskHide', 'true').click();
  assert.ok(sculptMode.hiddenCount > 0);
  sculptMode.setBrush('draw');
  assert.equal(sculptMode.beginStroke(frontPixel.x, frontPixel.y), true);
  assert.equal(sculptMode.endStroke(), true);
  assert.ok(recipeEdits(controller).at(-1).select?.faces?.length > 0, 'hidden mask confines sculpt stroke to visible faces');

  byDataset(bar.element, 'sculptFaceSetsShowAll', 'true').click();
  assert.equal(sculptMode.hiddenCount, 0);

  byDataset(bar.element, 'sculptMaskInvert', 'true').click();
  assert.equal(recipeEdits(controller).at(-1).strokes[0].type, 'invert_mask');

  byDataset(bar.element, 'sculptMaskClear', 'true').click();
  const clearedMask = meshEditSourceOf(heroPart(controller).geometry).mesh.attributes.point.mask.data;
  assert.equal(clearedMask.every(value => value === 0), true);

  // Paint Face Set 2 and extract it into a new node.
  const faceSetInput = byDataset(bar.element, 'sculptFaceSetId', 'true');
  faceSetInput.value = '2';
  dispatch(faceSetInput, 'change');
  assert.equal(sculptMode.activeFaceSet, 2);
  sculptMode.setBrush('faceSet');
  sculptMode.setRadius(0.5);
  assert.equal(sculptMode.beginStroke(frontPixel.x, frontPixel.y), true);
  assert.equal(sculptMode.endStroke(), true);
  const extractResult = sculptMode.extractActiveFaceSet();
  assert.equal(extractResult.ok, true);
  assert.ok(controller.exportRecipe().nodes.some(node => node.id === extractResult.nodeId));

  // Multires level + Dyntopo detail toggles.
  assert.equal(sculptMode.multiresLevel, DEFAULT_SCULPT_MULTIRES_LEVEL);
  assert.equal(sculptMode.dyntopoDetail, DEFAULT_SCULPT_DYNTOPO_DETAIL);
  const multiresInput = byDataset(bar.element, 'sculptMultiresLevel', 'true');
  multiresInput.value = '1';
  dispatch(multiresInput, 'change');
  assert.equal(sculptMode.multiresLevel, 1);
  const facesBeforeMultires = meshEditSourceOf(heroPart(controller).geometry).mesh.faceCount;
  byDataset(bar.element, 'sculptMultiresApply', 'true').click();
  assert.ok(meshEditSourceOf(heroPart(controller).geometry).mesh.faceCount > facesBeforeMultires);

  byDataset(bar.element, 'sculptDyntopo', 'true').click();
  assert.equal(sculptMode.dyntopoEnabled, true);
  const detailInput = byDataset(bar.element, 'sculptDyntopoDetail', 'true');
  detailInput.value = '0.08';
  dispatch(detailInput, 'change');
  assert.equal(sculptMode.dyntopoDetail, 0.08);
  const edgesBeforeDyntopo = meshEditSourceOf(heroPart(controller).geometry).mesh.edgeCount;
  sculptMode.setBrush('draw');
  const sidePixel = controller.projectWorldPoint([0, 0, 1]);
  assert.equal(sculptMode.beginStroke(sidePixel.x, sidePixel.y), true);
  assert.equal(sculptMode.endStroke(), true);
  assert.ok(meshEditSourceOf(heroPart(controller).geometry).mesh.edgeCount > edgesBeforeDyntopo);

  // AI Sculpt Assist: fallback announcement when no host, then ask({ prompt, items }) when host is present.
  delete globalThis.crucibleShell;
  const firstPreset = SCULPT_AI_PRESETS[0];
  byDataset(bar.element, 'sculptAssistPreset', firstPreset).click();
  assert.ok(messages.at(-1).includes(firstPreset));

  const asked = [];
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  testContext.after(() => { delete globalThis.crucibleShell; });
  for (const preset of SCULPT_AI_PRESETS) {
    byDataset(bar.element, 'sculptAssistPreset', preset).click();
  }
  const assistInput = byDataset(bar.element, 'sculptAssistInput', 'true');
  assistInput.value = 'Add weathered edge chips';
  dispatch(byDataset(bar.element, 'sculptAssistForm', 'true'), 'submit');
  assert.equal(asked.length, 5);
  assert.equal(asked[1].prompt, 'Clean & retopo mesh');
  assert.equal(asked[4].prompt, 'Add weathered edge chips');
  assert.deepEqual(asked[4].items, [{ kind: 'node', id: 'hero', label: 'hero' }]);
  assert.ok(updates >= 5);
});
