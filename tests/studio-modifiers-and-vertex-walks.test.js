import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import { runSelectEntry, selectEntryById } from '../src/studio-mesh-select-entries.js';
import { addModifier, decodeSceneTargetValue, encodeSceneTargetValue } from '../src/studio-modifier-panel.js';
import { loadSolidifyComplex } from '../src/mesh.js';
import { MODIFIERS, modifierIdOf, withModifierField } from '../src/studio-modifier-catalog.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

await loadSolidifyComplex();

function makeTwoObjectRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'hero-geo', type: 'box', bevel: 0 },
      { id: 'cap-geo', type: 'cylinder', segments: 16 },
    ],
    materials: [{ id: 'clay', color: [0.55, 0.52, 0.48], roughness: 0.7 }],
    nodes: [
      { id: 'hero', geometry: 'hero-geo', material: 'clay', translation: [0, 0.5, 0] },
      { id: 'cap', geometry: 'cap-geo', material: 'clay', translation: [3, 0.5, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mountStudio(testContext) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeTwoObjectRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');
  studio.setWorkspace('build', 'modifiers');
  return { dom, studio, controller: studio.controller, root };
}

function findModifierSection(root, op) {
  return root.querySelectorAll('.crucible-studio-modifier').find(element => element.dataset.op === op) ?? null;
}

function findFieldRow(section, key) {
  return section.querySelectorAll('div').find(element => element.dataset?.field === key) ?? null;
}

test('optional scene target helpers round-trip None, scene geometry, and primitive targets (#4167)', () => {
  assert.equal(encodeSceneTargetValue(null, { optional: true }), 'none');
  assert.equal(encodeSceneTargetValue(undefined, { optional: true }), 'none');
  assert.equal(decodeSceneTargetValue('none', { optional: true }), undefined);
  assert.deepEqual(decodeSceneTargetValue(encodeSceneTargetValue({ geometry: 'cap-geo' }, { optional: true }), { optional: true }), { geometry: 'cap-geo' });
});

test('Studio Array panel edits transform step offsets, circle layout, and optional start/end caps (#4167)', testContext => {
  const { root, controller } = mountStudio(testContext);
  addModifier(controller, 'hero', 'array');
  const section = findModifierSection(root, 'array');
  assert.ok(section, 'Array modifier section rendered');

  // Set Start cap and End cap to scene geometry "cap-geo"
  const startCapSelect = byLabel(section, 'Start cap');
  const endCapSelect = byLabel(section, 'End cap');
  assert.equal(startCapSelect.value, 'none');
  startCapSelect.value = 'geo:cap-geo';
  dispatch(startCapSelect, 'change');
  endCapSelect.value = 'prim:sphere';
  dispatch(endCapSelect, 'change');

  let stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.deepEqual(stack[0].startCap, { geometry: 'cap-geo' });
  assert.equal(stack[0].endCap.type, 'sphere');

  // Switch Shape to transform and verify step fields appear and write radians
  const shapeSelect = byLabel(section, 'Shape');
  shapeSelect.value = 'transform';
  dispatch(shapeSelect, 'change');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].shape, 'transform');
  assert.deepEqual(stack[0].transform.translation, [1, 0, 0]);
  assert.equal(findFieldRow(section, 'transformTranslation').hidden, false);
  assert.equal(findFieldRow(section, 'axis').hidden, true);

  // Switch Shape to circle with 360° -> caps hide automatically and drop from recipe
  shapeSelect.value = 'circle';
  dispatch(shapeSelect, 'change');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].shape, 'circle');
  assert.equal(stack[0].startCap, undefined, 'closed 360 degree circle drops caps');
  assert.equal(findFieldRow(section, 'startCap').hidden, true);

  // Open the circle to 270° -> caps become available again
  const angleInput = byLabel(section, 'Angle');
  angleInput.value = '270';
  dispatch(angleInput, 'change');
  assert.equal(findFieldRow(section, 'startCap').hidden, false);
});

test('Studio Solidify panel switches between Simple and Complex modes and edits complex options (#4167)', testContext => {
  const { root, controller } = mountStudio(testContext);
  addModifier(controller, 'hero', 'solidify');
  const section = findModifierSection(root, 'solidify');
  assert.ok(section);

  assert.equal(findFieldRow(section, 'evenThickness').hidden, false);
  assert.equal(findFieldRow(section, 'thicknessMode').hidden, true);

  // Switch to Complex mode
  const modeSelect = byLabel(section, 'Mode');
  modeSelect.value = 'complex';
  dispatch(modeSelect, 'change');
  let stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].mode, 'complex');
  assert.equal(stack[0].evenThickness, undefined, 'simple-only evenThickness cleared in complex mode');
  assert.equal(findFieldRow(section, 'thicknessMode').hidden, false);
  assert.equal(findFieldRow(section, 'maxReach').hidden, false);
  assert.equal(findFieldRow(section, 'evenThickness').hidden, true);

  // Edit complex boundary mode and max reach
  const boundarySelect = byLabel(section, 'Boundary mode');
  boundarySelect.value = 'even';
  dispatch(boundarySelect, 'change');
  const maxReachInput = byLabel(section, 'Max reach');
  maxReachInput.value = '5';
  dispatch(maxReachInput, 'change');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].thicknessMode, 'even');
  assert.equal(stack[0].maxReach, 5);

  // Switch back to Simple mode -> complex options cleared
  modeSelect.value = 'simple';
  dispatch(modeSelect, 'change');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].mode, undefined);
  assert.equal(stack[0].thicknessMode, undefined);
  assert.equal(stack[0].maxReach, undefined);
});

test('Studio Shrinkwrap panel exposes project axis, positive/negative rays, cull faces, and max distance (#4167)', testContext => {
  const { root, controller } = mountStudio(testContext);
  addModifier(controller, 'hero', 'shrinkwrap');
  const section = findModifierSection(root, 'shrinkwrap');
  assert.ok(section);

  assert.equal(findFieldRow(section, 'projectAxis').hidden, true);
  const wrapMethod = byLabel(section, 'Wrap method');
  wrapMethod.value = 'project';
  dispatch(wrapMethod, 'change');

  assert.equal(findFieldRow(section, 'projectAxis').hidden, false);
  assert.equal(findFieldRow(section, 'direction').hidden, false);
  assert.equal(findFieldRow(section, 'positive').hidden, false);
  assert.equal(findFieldRow(section, 'negative').hidden, false);
  assert.equal(findFieldRow(section, 'cull').hidden, false);

  // Switch Project axis to Vertex normal -> direction hides and axis writes "normal"
  const axisSelect = byLabel(section, 'Project axis');
  axisSelect.value = 'normal';
  dispatch(axisSelect, 'change');
  let stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].axis, 'normal');
  assert.equal(stack[0].direction, undefined);
  assert.equal(findFieldRow(section, 'direction').hidden, true);

  // Turning off positive while negative is false automatically flips negative on so recipe stays valid
  const positiveSwitch = byLabel(section, 'Project positive');
  dispatch(positiveSwitch, 'click');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].positive, false);
  assert.equal(stack[0].negative, true);

  // Cull faces and Max distance write cleanly
  const cullSelect = byLabel(section, 'Cull faces');
  cullSelect.value = 'back';
  dispatch(cullSelect, 'change');
  const maxDistInput = byLabel(section, 'Max distance');
  maxDistInput.value = '2.5';
  dispatch(maxDistInput, 'change');
  stack = controller.exportRecipe().geometries.find(geometry => geometry.type === 'mesh').stack;
  assert.equal(stack[0].cull, 'back');
  assert.equal(stack[0].maxDistance, 2.5);
  assert.equal(modifierIdOf(stack[0]), 'shrinkwrap');
});

test('Studio Edit mode Select by Walk runs vertex loop and vertex ring picks cleanly (#4167)', async () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'grid', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'subdivide', levels: 1, mode: 'simple' }] }],
    nodes: [{ id: 'hero', geometry: 'grid', material: 'grey' }],
    camera: { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  });
  const controller = createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const editor = createMeshEditor({ controller, getRenderer: () => ({}), updatePart: () => {} });
  editor.enter();
  editor.setMode('vertex');

  const mesh = editor.cage.mesh;
  // Pick an edge whose two ends both have valence 4 (on the equator of the subdivided box, not a 3-valent corner) so the loop closes around the box.
  const valence = new Uint32Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    valence[mesh.edgeVertices[edge * 2]] += 1;
    valence[mesh.edgeVertices[edge * 2 + 1]] += 1;
  }
  let equatorEdge = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (valence[mesh.edgeVertices[edge * 2]] === 4 && valence[mesh.edgeVertices[edge * 2 + 1]] === 4) {
      equatorEdge = edge;
      break;
    }
  }
  const firstEdgeStart = mesh.edgeVertices[equatorEdge * 2];
  const firstEdgeEnd = mesh.edgeVertices[equatorEdge * 2 + 1];

  // Selecting only 1 vertex refuses with the library's guidance message
  editor.selectElements('vertex', [firstEdgeStart]);
  const refused = await runSelectEntry(selectEntryById('vertex-loop'), editor);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /two vertices that share an edge/);

  // Selecting both ends of one equator edge walks the closed vertex loop (8 vertices around the subdivided box)
  editor.selectElements('vertex', [firstEdgeStart, firstEdgeEnd]);
  const loopResult = await runSelectEntry(selectEntryById('vertex-loop'), editor);
  assert.equal(loopResult.ok, true);
  assert.equal(loopResult.count, 8);
  assert.equal(loopResult.message, '8 vertices selected');

  // Selecting both ends of one equator edge walks the vertex ring (at least 8 vertices across the ring)
  editor.selectElements('vertex', [firstEdgeStart, firstEdgeEnd]);
  const ringResult = await runSelectEntry(selectEntryById('vertex-ring'), editor);
  assert.equal(ringResult.ok, true);
  assert.ok(ringResult.count >= 8, `expected vertex ring of at least 8 vertices, got ${ringResult.count}`);

  // Vertex loop/ring are disabled in edge/face modes
  editor.setMode('edge');
  const wrongMode = await runSelectEntry(selectEntryById('vertex-loop'), editor);
  assert.equal(wrongMode.ok, false);
  assert.match(wrongMode.message, /vertex mode; this is edge mode/);
});
