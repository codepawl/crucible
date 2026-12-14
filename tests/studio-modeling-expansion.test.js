import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadMeshBooleans } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { box } from '../src/geometry.js';
import { setSemanticUvAccelerator } from '../src/mesh-uv.js';
import { evaluateMeshStack, meshFromGeometry, normalizeMeshStack } from '../src/mesh.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { STUDIO_ICON_PATHS } from '../src/studio-icons.js';
import { MODELING_EXTRAS_CSS } from '../src/studio-modeling-extras.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import {
  MODIFIERS,
  MODIFIER_TARGET_PRIMITIVES,
  modifierFieldValue,
  modifierIdOf,
  withModifierField,
} from '../src/studio-modifier-catalog.js';
import {
  decodeSceneTargetValue,
  encodeSceneTargetValue,
  sceneTargetOptions,
} from '../src/studio-modifier-panel.js';
import {
  DEFAULT_SCULPT_FALLOFF,
  DEFAULT_SCULPT_REMESH_RESOLUTION,
  SCULPT_FALLOFFS,
  createSculptBar,
  createSculptMode,
} from '../src/studio-sculpt-mode.js';
import {
  bevelSelectionVertices,
  planMeshBevel,
} from '../src/studio-mesh-bevel-loop.js';
import {
  createMeshEditor,
  planMeshDeleteFaces,
  planMeshDeleteLoose,
  planMeshFlipNormals,
  planMeshMergeByDistance,
  planMeshTransform,
} from '../src/studio-mesh-edit.js';
import { faceToolEdit, faceToolFrame, faceToolTargets } from '../src/studio-mesh-tool.js';
import {
  STUDIO_GENERATORS,
  STUDIO_GENERATOR_GROUPS,
  buildGeneratorAddOperations,
  generatorSpec,
} from '../src/studio-templates.js';
import { byDataset, byText, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

await loadMeshBooleans();

const CAMERA = { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function baseRecipe({ base = { type: 'box', bevel: 0 }, edits = [], extraNodes = [], extraGeometries = [] } = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.65, 0.58, 0.52] }],
    geometries: [
      { id: 'hero-geo', type: 'mesh', base, ...(edits.length ? { edits } : {}) },
      ...extraGeometries,
    ],
    nodes: [
      { id: 'hero', label: 'Hero', geometry: 'hero-geo', material: 'clay' },
      ...extraNodes,
    ],
    camera: CAMERA,
  };
}

function mountStudio(testContext, recipe = baseRecipe()) {
  const dom = installStudioDom();
  const renderer = createFakeRenderer();
  const studio = createStudio(dom.container, { recipe, renderer });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  studio.controller.selectNode('hero');
  const canvas = viewport.querySelector('canvas');
  const press = (key, properties = {}) => dispatch(dom.document, 'keydown', { key, ...properties });
  const pixelOf = point => {
    const pixel = studio.controller.projectWorldPoint(point);
    return { clientX: VIEWPORT_BOX.left + pixel.x, clientY: VIEWPORT_BOX.top + pixel.y };
  };
  const click = (point, modifiers = {}) => {
    const at = pixelOf(point);
    dispatch(canvas, 'pointerdown', { ...at, button: 0, ...modifiers });
    dispatch(viewport, 'pointerup', { ...at, ...modifiers });
    studio.renderNow();
    return at;
  };
  const hover = at => dispatch(viewport, 'pointermove', at);
  const movePointer = at => dispatch(dom.document, 'pointermove', at);
  const pressButton = (button, at = { clientX: VIEWPORT_BOX.left + 400, clientY: VIEWPORT_BOX.top + 300 }) => {
    dispatch(dom.document, 'pointerdown', { ...at, button });
  };
  const status = () => root.querySelector('.crucible-studio-status').textContent;
  return { dom, studio, root, viewport, canvas, renderer, controller: studio.controller, press, pixelOf, click, hover, movePointer, pressButton, status };
}

async function enterEditMode(ui) {
  ui.press('Tab');
  for (let attempt = 0; attempt < 2000 && ui.root.dataset.meshEdit !== 'true'; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(ui.root.dataset.meshEdit, 'true');
}

function heroMesh(controller) {
  return meshEditSourceOf(controller.scene.parts.find(part => part.name === 'hero').geometry).mesh;
}

function heroEdits(controller) {
  return controller.exportRecipe().geometries.find(geometry => geometry.id === 'hero-geo').edits ?? [];
}

function heroStack(controller) {
  return controller.exportRecipe().geometries.find(geometry => geometry.id === 'hero-geo').stack ?? [];
}

function fieldByKey(id, key) {
  return MODIFIERS[id].fields.find(field => field.key === key);
}

test('Modeling extras CSS is registered cleanly without horizontal rules or literal hex colors', () => {
  assert.ok(registeredStudioStyles().includes('.crucible-studio-sculpt-select'));
  assert.equal(MODELING_EXTRAS_CSS.includes('#'), false);
});

test('UV modifiers expose semantic Foil WASM, smart projection, uv_pack and uv_warp fields with tidy cleanup', testContext => {
  // uv_unwrap: semantic method reveals fast and raysPerEdge, switching away drops them.
  let unwrap = MODIFIERS.uv_unwrap.create();
  unwrap = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'method'), 'semantic');
  unwrap = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'fast'), true);
  unwrap = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'raysPerEdge'), 12);
  unwrap = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'shape'), 'convex');
  unwrap = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'rotationMethod'), 'cardinal');
  assert.equal(fieldByKey('uv_unwrap', 'fast').visible(unwrap), true);
  assert.equal(fieldByKey('uv_unwrap', 'raysPerEdge').visible(unwrap), true);
  assert.doesNotThrow(() => normalizeMeshStack([unwrap]));

  // Verify semantic accelerator actually runs through evaluateMeshStack.
  let calledSemantic = false;
  setSemanticUvAccelerator((mesh, _seamMask, options) => {
    calledSemantic = true;
    assert.equal(options.fast, true);
    assert.equal(options.raysPerEdge, 12);
    const uv = new Float32Array(mesh.cornerCount * 2);
    return {
      mesh: { ...mesh, attributes: { ...mesh.attributes, corner: { ...mesh.attributes.corner, uv: { data: uv, size: 2 } } } },
      islands: 1,
      seamEdges: 0,
      cutEdges: 0,
      chartEdges: 0,
      flatIslands: 0,
      flipped: 0,
      areaDistortion: 0,
      utilization: 0.9,
    };
  });
  testContext.after(() => setSemanticUvAccelerator(null));
  const evaluated = evaluateMeshStack(meshFromGeometry(box(0)), [unwrap]);
  assert.equal(calledSemantic, true);
  assert.equal(evaluated.results[0].islands, 1);

  const backToConformal = withModifierField(unwrap, 'uv_unwrap', fieldByKey('uv_unwrap', 'method'), 'conformal');
  assert.equal(backToConformal.fast, undefined);
  assert.equal(backToConformal.raysPerEdge, undefined);
  assert.equal(fieldByKey('uv_unwrap', 'fast').visible(backToConformal), false);

  // uv_project: smart mode reveals angleLimit and hides axis; cylinder reveals axis and drops angleLimit.
  let project = MODIFIERS.uv_project.create();
  project = withModifierField(project, 'uv_project', fieldByKey('uv_project', 'mode'), 'smart');
  project = withModifierField(project, 'uv_project', fieldByKey('uv_project', 'angleLimit'), 45);
  assert.equal(fieldByKey('uv_project', 'angleLimit').visible(project), true);
  assert.equal(fieldByKey('uv_project', 'axis').visible(project), false);
  const cylinderProject = withModifierField(project, 'uv_project', fieldByKey('uv_project', 'mode'), 'cylinder');
  assert.equal(cylinderProject.angleLimit, undefined);
  assert.equal(fieldByKey('uv_project', 'axis').visible(cylinderProject), true);

  // uv_warp: edits U/V axes and handles scalar scale fallback cleanly.
  const scalarWarp = { op: 'uv_warp', scale: 2 };
  assert.equal(modifierFieldValue(scalarWarp, fieldByKey('uv_warp', 'scaleU')), 2);
  assert.equal(modifierFieldValue(scalarWarp, fieldByKey('uv_warp', 'offsetU')), 0);
  const editedWarp = withModifierField(scalarWarp, 'uv_warp', fieldByKey('uv_warp', 'offsetV'), 0.25);
  assert.deepEqual(editedWarp.offset, [0, 0.25]);
  const scaledWarp = withModifierField(editedWarp, 'uv_warp', fieldByKey('uv_warp', 'scaleV'), 3);
  assert.deepEqual(scaledWarp.scale, [2, 3]);
  const pivotedWarp = withModifierField(scaledWarp, 'uv_warp', fieldByKey('uv_warp', 'centerU'), 0.2);
  assert.deepEqual(pivotedWarp.center, [0.2, 0.5]);
  const pivotedV = withModifierField(pivotedWarp, 'uv_warp', fieldByKey('uv_warp', 'centerV'), 0.8);
  assert.deepEqual(pivotedV.center, [0.2, 0.8]);
});

test('Hidden mode fields on decimate, remesh, bevel, multires, shrinkwrap, normal_edit and data_transfer tidy cleanly', () => {
  // Decimate mode transitions: collapse -> planar (preserving delimit) -> unsubdivide -> collapse.
  let decimate = MODIFIERS.decimate.create();
  decimate = withModifierField(decimate, 'decimate', fieldByKey('decimate', 'mode'), 'planar');
  decimate = withModifierField({ ...decimate, delimit: ['seam'] }, 'decimate', fieldByKey('decimate', 'angleLimit'), 15);
  decimate = withModifierField(decimate, 'decimate', fieldByKey('decimate', 'allBoundaries'), true);
  assert.equal(decimate.ratio, undefined);
  assert.deepEqual(decimate.delimit, ['seam']);
  assert.equal(fieldByKey('decimate', 'angleLimit').visible(decimate), true);
  assert.doesNotThrow(() => normalizeMeshStack([decimate]));

  decimate = withModifierField(decimate, 'decimate', fieldByKey('decimate', 'mode'), 'unsubdivide');
  decimate = withModifierField(decimate, 'decimate', fieldByKey('decimate', 'iterations'), 2);
  assert.equal(decimate.angleLimit, undefined);
  assert.equal(fieldByKey('decimate', 'iterations').visible(decimate), true);
  assert.doesNotThrow(() => normalizeMeshStack([decimate]));

  decimate = withModifierField(decimate, 'decimate', fieldByKey('decimate', 'mode'), 'collapse');
  assert.equal(decimate.ratio, 0.5);
  assert.equal(decimate.iterations, undefined);

  // Remesh sizing switch (resolution <-> voxelSize) and smooth/sharp mode tidying.
  let remesh = MODIFIERS.remesh.create();
  assert.equal(modifierFieldValue(remesh, fieldByKey('remesh', 'sizing')), 'resolution');
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'sizing'), 'voxel');
  assert.equal(remesh.voxelSize, 0.1);
  assert.equal(remesh.resolution, undefined);
  assert.equal(fieldByKey('remesh', 'voxelSize').visible(remesh), true);
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'sizing'), 'resolution');
  assert.equal(remesh.resolution, 24);
  assert.equal(remesh.voxelSize, undefined);
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'mode'), 'smooth');
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'smoothIterations'), 3);
  assert.equal(remesh.smoothIterations, 3);
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'mode'), 'sharp');
  remesh = withModifierField(remesh, 'remesh', fieldByKey('remesh', 'sharpness'), 1.5);
  assert.equal(remesh.smoothIterations, undefined);
  assert.equal(remesh.sharpness, 1.5);
  assert.doesNotThrow(() => normalizeMeshStack([remesh]));

  // Bevel affect switch (edges <-> vertices).
  let bevel = { ...MODIFIERS.bevel.create(), edges: { angle: 30 }, miterOuter: 'arc', miterInner: 'arc' };
  bevel = withModifierField(bevel, 'bevel', fieldByKey('bevel', 'affect'), 'vertices');
  assert.equal(bevel.edges, undefined);
  assert.equal(bevel.miterOuter, undefined);
  assert.equal(fieldByKey('bevel', 'miterOuter').visible(bevel), false);
  assert.doesNotThrow(() => normalizeMeshStack([bevel]));
  bevel = withModifierField({ ...bevel, verts: { all: true } }, 'bevel', fieldByKey('bevel', 'affect'), 'edges');
  assert.equal(bevel.verts, undefined);

  // Multires clamps sculptLevel <= levels.
  let multires = MODIFIERS.multires.create();
  multires = withModifierField(multires, 'multires', fieldByKey('multires', 'levels'), 3);
  multires = withModifierField(multires, 'multires', fieldByKey('multires', 'sculptLevel'), 3);
  multires = withModifierField(multires, 'multires', fieldByKey('multires', 'levels'), 1);
  assert.equal(multires.sculptLevel, 1);

  // Shrinkwrap project mode adds/drops direction.
  let wrap = MODIFIERS.shrinkwrap.create();
  wrap = withModifierField(wrap, 'shrinkwrap', fieldByKey('shrinkwrap', 'mode'), 'project');
  assert.deepEqual(wrap.direction, [0, -1, 0]);
  assert.equal(fieldByKey('shrinkwrap', 'direction').visible(wrap), true);
  wrap = withModifierField(wrap, 'shrinkwrap', fieldByKey('shrinkwrap', 'mode'), 'nearest');
  assert.equal(wrap.direction, undefined);

  // Normal edit directional mode adds/drops direction.
  let normalEdit = MODIFIERS.normal_edit.create();
  normalEdit = withModifierField(normalEdit, 'normal_edit', fieldByKey('normal_edit', 'mode'), 'directional');
  assert.deepEqual(normalEdit.direction, [0, 1, 0]);
  normalEdit = withModifierField(normalEdit, 'normal_edit', fieldByKey('normal_edit', 'mode'), 'radial');
  assert.equal(normalEdit.direction, undefined);

  // Data transfer layer field getter/setter + non-editable target rejections.
  let transfer = MODIFIERS.data_transfer.create();
  assert.equal(modifierFieldValue(transfer, fieldByKey('data_transfer', 'layer')), 'normals');
  assert.equal(modifierFieldValue({ op: 'data_transfer' }, fieldByKey('data_transfer', 'layer')), 'normals');
  transfer = withModifierField(transfer, 'data_transfer', fieldByKey('data_transfer', 'layer'), 'uv');
  assert.deepEqual(transfer.layers, ['uv']);
  assert.equal(modifierIdOf({ op: 'boolean', operation: 'difference', cutter: null }), null);
  assert.equal(modifierIdOf({ op: 'boolean', operation: 'difference', cutter: [] }), null);
  assert.equal(modifierIdOf({ op: 'boolean', operation: 'difference', cutter: { type: 'torus' } }), null);
  assert.equal(modifierIdOf({ op: 'boolean', operation: 'difference', cutter: { geometry: 'other-geo' } }), 'boolean');
  assert.ok(Object.keys(MODIFIER_TARGET_PRIMITIVES).includes('cylinder'));
});

test('Scene target picker in modifier panel lists scene nodes, switches targets and validates values', testContext => {
  assert.equal(encodeSceneTargetValue({ geometry: 'cutter-geo' }), 'geo:cutter-geo');
  assert.equal(encodeSceneTargetValue({ type: 'sphere' }), 'prim:sphere');
  assert.equal(encodeSceneTargetValue(null), 'prim:box');
  assert.deepEqual(decodeSceneTargetValue('geo:cutter-geo'), { geometry: 'cutter-geo' });
  assert.deepEqual(decodeSceneTargetValue('prim:cylinder'), { type: 'cylinder', segments: 24 });
  assert.throws(() => decodeSceneTargetValue('bad:value'), RangeError);
  assert.throws(() => decodeSceneTargetValue('geo:'), RangeError);
  assert.throws(() => decodeSceneTargetValue('prim:unknown'), RangeError);

  const recipe = baseRecipe({
    extraGeometries: [{ id: 'cutter-geo', type: 'box' }],
    extraNodes: [
      { id: 'cutter', label: 'Cutter Box', geometry: 'cutter-geo', material: 'clay', translation: [0.4, 0.4, 0.4] },
      { id: 'cutter-twin', label: 'Twin', geometry: 'cutter-geo', material: 'clay', translation: [2, 0, 0] },
      { id: 'empty-group', label: 'Group' },
    ],
  });
  const options = sceneTargetOptions(recipe, 'hero', 'hero-geo');
  assert.equal(options[0].value, 'geo:cutter-geo');
  assert.equal(options[0].label, 'Cutter Box');
  assert.equal(options.filter(option => option.value === 'geo:cutter-geo').length, 1);

  const ui = mountStudio(testContext, recipe);
  ui.studio.setActiveTab('modifiers');
  const panel = ui.root.querySelector('.crucible-studio-modifiers');
  dispatch(panel.querySelector('.crucible-studio-modifier-add'), 'click');
  const booleanRow = panel.querySelector('.crucible-studio-modifier-add-menu').descendants().find(item => item.dataset.modifier === 'boolean');
  dispatch(booleanRow, 'click');

  const section = panel.querySelector('.crucible-studio-modifier');
  const picker = section.descendants().find(element => element.getAttribute('aria-label') === 'Object');
  assert.ok(picker);
  assert.equal(picker.value, 'prim:box');
  picker.value = 'geo:cutter-geo';
  dispatch(picker, 'change');
  assert.deepEqual(heroStack(ui.controller)[0].cutter, { geometry: 'cutter-geo' });

  // External missing geometry reference still stays visible in the picker without crashing.
  ui.controller.applyImportOperations([{
    type: 'set-mesh-stack',
    geometry: 'hero-geo',
    stack: [{ op: 'shrinkwrap', target: { geometry: 'cutter-geo' }, mode: 'nearest', onMiss: 'keep' }],
  }]);
  const wrapPicker = panel.querySelector('.crucible-studio-modifier').descendants().find(element => element.getAttribute('aria-label') === 'Target');
  assert.equal(wrapPicker.value, 'geo:cutter-geo');
});

test('Sculpt mode supports all 5 falloffs, quick Voxel Remesh, refusals and toolbar controls', testContext => {
  assert.deepEqual([...SCULPT_FALLOFFS], ['smooth', 'sphere', 'sharp', 'linear', 'constant']);
  const controller = createStudioController({
    scene: createAgentScene(baseRecipe({ base: { type: 'sphere', segments: 12, rings: 8 } })),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  controller.selectNode('hero');
  const messages = [];
  const sculptMode = createSculptMode({ controller, announce: message => messages.push(message), getRenderer: () => ({}), updatePart: () => {} });

  assert.equal(sculptMode.falloff, DEFAULT_SCULPT_FALLOFF);
  assert.equal(sculptMode.remeshResolution, DEFAULT_SCULPT_REMESH_RESOLUTION);
  assert.throws(() => sculptMode.setFalloff('bogus'), RangeError);
  assert.throws(() => sculptMode.setRemeshResolution(NaN), TypeError);
  assert.equal(sculptMode.voxelRemesh().ok, false);

  assert.equal(sculptMode.enter('hero').ok, true);
  assert.throws(() => sculptMode.voxelRemesh({ mode: 'quads' }), RangeError);
  assert.equal(sculptMode.setFalloff('sharp'), 'sharp');
  assert.equal(sculptMode.setRemeshResolution(200), 128);
  assert.equal(sculptMode.setRemeshResolution(2), 8);
  assert.equal(sculptMode.setRemeshResolution(16), 16);

  // Stroke writes falloff into the dab.
  const hitPixel = controller.projectWorldPoint([0, 0, 1]);
  assert.equal(sculptMode.beginStroke(hitPixel.x, hitPixel.y), true);
  assert.equal(sculptMode.voxelRemesh().ok, false);
  assert.equal(sculptMode.endStroke(), true);
  assert.equal(heroEdits(controller)[0].strokes[0].falloff, 'sharp');

  // Voxel remesh executes cleanly as one atomic undo step and refreshes sculpt target.
  const facesBefore = heroMesh(controller).faceCount;
  const remeshed = sculptMode.voxelRemesh({ resolution: 16, mode: 'voxel' });
  assert.equal(remeshed.ok, true);
  assert.equal(remeshed.resolution, 16);
  assert.equal(heroEdits(controller).at(-1).op, 'remesh');
  assert.notEqual(heroMesh(controller).faceCount, facesBefore);
  assert.equal(controller.undo(), true);
  assert.equal(heroEdits(controller).length, 1);

  // Toolbar controls drive falloff, resolution input and Voxel Remesh button.
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  let updates = 0;
  const bar = createSculptBar({ documentReference: dom.document, sculptMode, onUpdate: () => { updates += 1; } });
  bar.sync();
  const falloffSelect = byDataset(bar.element, 'sculptFalloff', 'true');
  falloffSelect.value = 'constant';
  dispatch(falloffSelect, 'change');
  assert.equal(sculptMode.falloff, 'constant');

  const resInput = byDataset(bar.element, 'sculptRemeshResolution', 'true');
  resInput.value = '20';
  dispatch(resInput, 'change');
  assert.equal(sculptMode.remeshResolution, 20);
  resInput.value = '';
  dispatch(resInput, 'change');
  assert.equal(sculptMode.remeshResolution, 20);

  byDataset(bar.element, 'sculptRemesh', 'true').click();
  assert.equal(heroEdits(controller).at(-1).op, 'remesh');
  assert.equal(heroEdits(controller).at(-1).resolution, 20);
  assert.ok(updates >= 4);

  // Open mesh remesh reports a clean failure without throwing.
  const openController = createStudioController({
    scene: createAgentScene(baseRecipe({ edits: [{ op: 'delete', select: { tag: 'top' } }] })),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  openController.selectNode('hero');
  const openSculpt = createSculptMode({ controller: openController, announce: () => {}, getRenderer: () => null });
  openSculpt.enter('hero');
  assert.equal(openSculpt.voxelRemesh({ resolution: 12 }).ok, false);

  // Full edit log refuses remesh cleanly.
  const fullEdits = Array.from({ length: 256 }, () => ({ op: 'translate', select: { tag: 'top' }, offset: [0, 0.001, 0] }));
  const fullController = createStudioController({
    scene: createAgentScene(baseRecipe({ edits: fullEdits })),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  fullController.selectNode('hero');
  const fullSculpt = createSculptMode({ controller: fullController, announce: () => {}, getRenderer: () => null });
  fullSculpt.enter('hero');
  assert.equal(fullSculpt.voxelRemesh({ resolution: 12 }).ok, false);
});

test('Edit mode planners validate Delete Faces, Delete Loose, Merge by Distance, Flip Normals, Transform and Vertex Bevel', () => {
  const cube = meshFromGeometry(box(0));
  assert.deepEqual(planMeshDeleteFaces(cube, 'face', new Set([0])), { op: 'delete', select: { faces: [0] } });
  assert.throws(() => planMeshDeleteFaces(cube, 'face', new Set()), /at least one whole face/);
  assert.throws(() => planMeshDeleteFaces(cube, 'face', new Set([0, 1, 2, 3, 4, 5])), /Cannot delete every face/);
  assert.deepEqual(planMeshDeleteLoose(), { op: 'delete_loose' });

  assert.deepEqual(planMeshMergeByDistance(0.005), { op: 'merge_by_distance', distance: 0.005 });
  assert.throws(() => planMeshMergeByDistance(-1), RangeError);
  assert.throws(() => planMeshMergeByDistance('0.1'), RangeError);

  assert.deepEqual(planMeshFlipNormals(cube, 'face', new Set()), { op: 'flip_normals', select: { all: true } });
  assert.deepEqual(planMeshFlipNormals(cube, 'face', new Set([0])), { op: 'flip_normals', select: { faces: [0] } });
  assert.throws(() => planMeshFlipNormals(cube, 'vertex', new Set([0])), /whole faces/);

  assert.deepEqual(planMeshTransform(cube, 'face', new Set([0]), { pivot: [0, 0, 0], rotation: { axis: [0, 1, 0], angle: 0.5 } }), {
    op: 'transform_selection',
    select: { faces: [0] },
    pivot: [0, 0, 0],
    rotation: { axis: [0, 1, 0], angle: 0.5 },
  });
  assert.deepEqual(planMeshTransform(cube, 'vertex', new Set([0, 1]), { scale: [1, 2, 1], falloff: { radius: 0.5, curve: 'smooth' } }), {
    op: 'transform_selection',
    verts: { vertices: [0, 1] },
    scale: [1, 2, 1],
    falloff: { radius: 0.5, curve: 'smooth' },
  });
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set(), { scale: 2 }), RangeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), {}), RangeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), { pivot: [1, 2], scale: 2 }), TypeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), { rotation: { axis: [0, 0, 0], angle: 1 } }), TypeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), { rotation: { axis: [0, 1, 0], angle: 99 } }), RangeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), { scale: 0 }), RangeError);
  assert.throws(() => planMeshTransform(cube, 'vertex', new Set([0]), { scale: [1, 0, 1] }), RangeError);

  assert.deepEqual(planMeshBevel(cube, 'vertex', new Set([0]), { width: 0.1, segments: 2, profile: 0.25, affect: 'vertices', clampOverlap: false }), {
    op: 'bevel',
    affect: 'vertices',
    verts: { vertices: [0] },
    width: 0.1,
    segments: 2,
    profile: 0.25,
    clampOverlap: false,
  });
  assert.throws(() => bevelSelectionVertices(cube, 'vertex', new Set()), RangeError);
  assert.throws(() => planMeshBevel(cube, 'edge', new Set([0]), { width: 0.1, profile: 2 }), RangeError);
  assert.throws(() => planMeshBevel(cube, 'edge', new Set([0]), { width: 0.1, affect: 'faces' }), RangeError);
  assert.throws(() => planMeshBevel(cube, 'edge', new Set([0]), { width: 0.1, clampOverlap: 'yes' }), TypeError);

  assert.deepEqual(faceToolEdit('extrudeIndividual', [0, 1], 0.2), { op: 'extrude_individual', select: { faces: [0, 1] }, offset: 0.2 });
  assert.deepEqual(faceToolEdit('insetIndividual', [0, 1], 0.05), { op: 'inset_individual', select: { faces: [0, 1] }, thickness: 0.05 });
  assert.throws(() => faceToolEdit('bogus', [0], 0.1), RangeError);
  assert.ok(faceToolTargets(cube, 'extrudeIndividual', [0, 1], 0.2).targets.size > 0);
  assert.ok(faceToolFrame(cube, 'insetIndividual', [0, 1]).centre.length === 3);
});

test('Edit mode interactive Rotate, Scale, Individual Extrude/Inset, Vertex Bevel, Delete, Merge and Flip work through Studio DOM', async testContext => {
  const ui = mountStudio(testContext, baseRecipe());
  await enterEditMode(ui);

  // Pick top face in face mode.
  ui.press('3');
  const start = ui.click([0, 0.5, 0]);
  const toolsPopover = ui.root.querySelector('#crucible-studio-pop-mesh-tools');
  const deletePopover = ui.root.querySelector('#crucible-studio-pop-mesh-delete');
  const mergePopover = ui.root.querySelector('#crucible-studio-pop-mesh-merge');

  // Rotate via Mesh tools with X/Y/Z axis toggle and confirm.
  ui.hover({ clientX: start.clientX + 40, clientY: start.clientY });
  byText(toolsPopover, 'Rotate').click();
  assert.match(ui.status(), /Rotate selection:/);
  ui.press('y');
  assert.match(ui.status(), /Rotate axis: Y/);
  ui.movePointer({ clientX: start.clientX, clientY: start.clientY - 50 });
  ui.press('Enter');
  assert.equal(heroEdits(ui.controller).at(-1).op, 'transform_selection');
  assert.deepEqual(heroEdits(ui.controller).at(-1).rotation.axis, [0, 1, 0]);
  ui.controller.undo();

  // Scale via Mesh tools with X constraint and Esc cancel, then confirm.
  ui.hover({ clientX: start.clientX + 50, clientY: start.clientY });
  byText(toolsPopover, 'Scale').click();
  ui.press('x');
  ui.movePointer({ clientX: start.clientX + 90, clientY: start.clientY });
  ui.press('Escape');
  assert.equal(heroEdits(ui.controller).length, 0);

  ui.hover({ clientX: start.clientX + 50, clientY: start.clientY });
  byText(toolsPopover, 'Scale').click();
  ui.press('z');
  ui.movePointer({ clientX: start.clientX + 90, clientY: start.clientY });
  ui.pressButton(0);
  dispatch(ui.canvas, 'click', { button: 0 });
  assert.equal(heroEdits(ui.controller).at(-1).op, 'transform_selection');
  assert.ok(Array.isArray(heroEdits(ui.controller).at(-1).scale));
  ui.controller.undo();

  // Extrude individual & Inset individual via Mesh tools.
  ui.hover(start);
  byText(toolsPopover, 'Extrude individual').click();
  ui.movePointer({ clientX: start.clientX, clientY: start.clientY - 50 });
  ui.press('Enter');
  assert.equal(heroEdits(ui.controller).at(-1).op, 'extrude_individual');
  ui.controller.undo();

  ui.click([0, 0.5, 0]);
  ui.hover(start);
  byText(toolsPopover, 'Inset individual').click();
  ui.movePointer({ clientX: start.clientX + 25, clientY: start.clientY });
  ui.press('Enter');
  assert.equal(heroEdits(ui.controller).at(-1).op, 'inset_individual');
  ui.controller.undo();

  // Bevel vertices with profile [ / ], clamp toggle C, and affect toggle V.
  ui.click([0, 0.5, 0]);
  ui.hover(start);
  byText(toolsPopover, 'Bevel vertices').click();
  ui.press(']');
  ui.press('[');
  ui.press('[');
  ui.press('c');
  ui.movePointer({ clientX: start.clientX + 35, clientY: start.clientY });
  ui.press('v');
  ui.press('v');
  ui.press('Enter');
  const bevelEdit = heroEdits(ui.controller).at(-1);
  assert.equal(bevelEdit.op, 'bevel');
  assert.equal(bevelEdit.affect, 'vertices');
  assert.equal(bevelEdit.clampOverlap, false);
  assert.ok(bevelEdit.profile < 0.5);
  ui.controller.undo();

  // Flip Normals, Merge By Distance, Delete Faces, Delete Loose via popovers.
  ui.click([0, 0.5, 0]);
  byText(toolsPopover, 'Flip normals').click();
  assert.equal(heroEdits(ui.controller).at(-1).op, 'flip_normals');
  ui.controller.undo();

  byText(mergePopover, 'By Distance').click();
  assert.equal(heroEdits(ui.controller).at(-1).op, 'merge_by_distance');
  ui.controller.undo();

  ui.click([0, 0.5, 0]);
  byText(deletePopover, 'Delete Faces').click();
  assert.equal(heroEdits(ui.controller).at(-1).op, 'delete');
  assert.equal(heroMesh(ui.controller).faceCount, 5);

  // On a clean 5-face box without loose vertices, Delete Loose announces cleanly.
  byText(deletePopover, 'Delete Loose').click();
  assert.match(ui.status(), /no loose vertex/);
});

test('Direct mesh editor transformSelection and transform tool edge cases behave cleanly', () => {
  const controller = createStudioController({
    scene: createAgentScene(baseRecipe()),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  controller.selectNode('hero');
  const messages = [];
  const editor = createMeshEditor({ controller, announce: message => messages.push(message), getRenderer: () => null });

  assert.throws(() => editor.beginTransformTool('shear', 0, 0), RangeError);
  assert.equal(editor.beginTransformTool('rotate', 0, 0).ok, false);
  assert.equal(editor.setTransformToolAxis('x'), false);
  assert.equal(editor.stepBevelProfile(0.1), false);
  assert.equal(editor.toggleBevelAffect(), false);
  assert.equal(editor.toggleBevelClamp(), false);

  assert.equal(editor.enter().ok, true);
  assert.equal(editor.beginTransformTool('scale', 0, 0).ok, false);

  const topPixel = controller.projectWorldPoint([0, 0.5, 0]);
  editor.pick(topPixel.x, topPixel.y);
  assert.equal(editor.transformSelection({ rotation: { axis: [0, 1, 0], angle: 0.4 }, scale: 1.2 }).ok, true);
  assert.equal(heroEdits(controller).at(-1).op, 'transform_selection');

  // Non-radial start (pointer on pivot), busy refusal, axis toggle off, zero-angle finish no-op.
  assert.equal(editor.beginTransformTool('rotate', topPixel.x, topPixel.y).ok, true);
  assert.equal(editor.holdingTransformTool, true);
  assert.equal(editor.beginTransformTool('scale', topPixel.x, topPixel.y).ok, false);
  assert.throws(() => editor.setTransformToolAxis('w'), RangeError);
  assert.equal(editor.setTransformToolAxis('x'), true);
  assert.equal(editor.setTransformToolAxis('x'), true);
  editor.moveTransformTool(topPixel.x + 30, topPixel.y);
  editor.cancelTransformTool();
  assert.equal(editor.holdingTransformTool, false);

  // Radial rotate crossing PI / -PI wraparound and Y-axis scale.
  assert.equal(editor.beginTransformTool('rotate', topPixel.x - 40, topPixel.y - 5).ok, true);
  editor.moveTransformTool(topPixel.x - 40, topPixel.y + 5);
  editor.moveTransformTool(topPixel.x + 40, topPixel.y - 1);
  editor.finishTransformTool();
  assert.equal(heroEdits(controller).length, 2);

  assert.equal(editor.beginTransformTool('scale', topPixel.x, topPixel.y).ok, true);
  editor.finishTransformTool();
  assert.equal(heroEdits(controller).length, 2);

  assert.equal(editor.beginTransformTool('scale', topPixel.x, topPixel.y).ok, true);
  editor.setTransformToolAxis('y');
  editor.moveTransformTool(topPixel.x + 60, topPixel.y);
  editor.finishTransformTool();
  assert.equal(heroEdits(controller).length, 3);

  // Single vertex bevel refuses toggleAffect back to edges cleanly.
  editor.setMode('vertex');
  const mesh = heroMesh(controller);
  const v0Pixel = controller.projectWorldPoint([mesh.positions[0], mesh.positions[1], mesh.positions[2]]);
  editor.pick(v0Pixel.x, v0Pixel.y);
  assert.equal(editor.beginTopologyTool('bevelVertices', v0Pixel.x, v0Pixel.y).ok, true);
  assert.equal(editor.toggleBevelAffect(), false);
  assert.equal(editor.stepBevelProfile(0), false);
  assert.equal(editor.stepBevelProfile(0.6), true);
  assert.equal(editor.stepBevelProfile(0.5), false);
  assert.equal(editor.toggleBevelClamp(), true);
  editor.cancelTopologyTool();
});

test('Categorized procedural generators build valid, deterministic scenes and unique operation batches', () => {
  assert.deepEqual(
    STUDIO_GENERATOR_GROUPS.map(group => group.label),
    ['Curve', 'Terrain', 'Tree', 'SDF', 'Floor Plan', 'Instances', 'Nature', 'FX & Cloud'],
  );
  assert.deepEqual(STUDIO_GENERATOR_GROUPS.flatMap(group => group.generators), [...STUDIO_GENERATORS]);
  assert.throws(() => generatorSpec('metaball'), /Unknown generator "metaball"/);

  for (const generatorId of STUDIO_GENERATORS) {
    const spec = generatorSpec(generatorId);
    assert.ok(STUDIO_ICON_PATHS[spec.icon], `${generatorId} icon "${spec.icon}" resolves`);
    const emptyRecipe = { format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [], camera: CAMERA };
    const first = buildGeneratorAddOperations(emptyRecipe, generatorId);
    assert.ok(first.operations.length >= 1);

    const scene = createAgentScene(emptyRecipe);
    scene.apply(first.operations, { expectedRevision: scene.revision });
    assert.ok(scene.parts.length >= 1, `${generatorId} built at least one scene part`);

    // Adding a second instance of the same generator deduplicates node & geometry IDs cleanly.
    const second = buildGeneratorAddOperations(scene.exportRecipe(), generatorId);
    assert.notEqual(second.nodeId, first.nodeId);
    if (generatorId === 'explosion') {
      assert.throws(() => scene.apply(second.operations, { expectedRevision: scene.revision }), /grid volume/);
      continue;
    }
    scene.apply(second.operations, { expectedRevision: scene.revision });
    const third = buildGeneratorAddOperations(scene.exportRecipe(), generatorId);
    assert.notEqual(third.nodeId, second.nodeId);
  }
});
