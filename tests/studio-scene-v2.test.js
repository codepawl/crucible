import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { boundsForGeometry } from '../src/node-bounds.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createApplyMenus } from '../src/studio-apply-menu.js';
import { planJoinOperations } from '../src/studio-material-slots.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import { addModifier, modifierRefusalOf } from '../src/studio-modifier-panel.js';
import { compileGeometryGraphToOperations, decompileNodeToGeometryGraph } from '../src/studio-node-editor-compile.js';
import { meshGeometryOfPrimitive, nodeGeometrySpec, nodeHasGeometry, planOwnMesh } from '../src/studio-own-mesh.js';
import { planUnwrapForStroke } from '../src/studio-paint-auto-unwrap.js';
import { createSculptMode } from '../src/studio-sculpt-mode.js';
import { changeShapeSetting, shapeSectionOf } from '../src/studio-shape-settings.js';
import {
  STUDIO_PRIMITIVES,
  STUDIO_TEMPLATES,
  buildGeneratorAddOperations,
  buildTemplateRecipe,
  primitiveGeometrySpec,
} from '../src/studio-templates.js';
import { planVertexPaintStroke } from '../src/studio-vertex-paint-strokes.js';
import { byText, createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

function worldBoundsOfNode(scene, nodeId) {
  const part = scene.parts.find(candidate => candidate.name === nodeId);
  assert.ok(part, `expected rendered part for node "${nodeId}"`);
  return boundsForGeometry(part.geometry, part.matrix);
}

function assertBoundsClose(actual, expected, label, tolerance = 1e-3) {
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(
      Math.abs(actual.min[axis] - expected.min[axis]) <= tolerance,
      `${label} min[${axis}]: got ${actual.min[axis]}, expected ${expected.min[axis]}`,
    );
    assert.ok(
      Math.abs(actual.max[axis] - expected.max[axis]) <= tolerance,
      `${label} max[${axis}]: got ${actual.max[axis]}, expected ${expected.max[axis]}`,
    );
  }
}

function makeInlineV2Recipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [
      { id: 'clay', tag: 'surface', color: [0.62, 0.62, 0.64], roughness: 0.7, metallic: 0 },
      { id: 'brass', tag: 'surface', color: [0.82, 0.56, 0.14], roughness: 0.25, metallic: 0.92 },
    ],
    nodes: [
      { id: 'crate', label: 'Crate', geo: { type: 'box', width: 2.4, height: 1.2, depth: 0.8, bevel: 0 }, material: 'clay', translation: [0, 0.6, 0] },
      { id: 'pillar', label: 'Pillar', geo: { type: 'cylinder', radius: 0.35, height: 2.2, segments: 32 }, material: 'brass', translation: [2.2, 1.1, 0] },
      { id: 'orb', label: 'Orb', geo: { type: 'sphere', radius: 0.65, segments: 24, rings: 16 }, material: 'clay', translation: [-2, 0.65, 0] },
      { id: 'pad', label: 'Pad', geo: { type: 'plane', width: 4, depth: 3, segments: 4 }, material: 'clay', translation: [0, 0, 0] },
    ],
    camera: { eye: [5, 3, 6], target: [0, 0.8, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 120 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function makeLegacyV1Recipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'cube', type: 'box', bevel: 0.04 },
      { id: 'ball', type: 'sphere', segments: 24, rings: 16 },
    ],
    materials: [
      { id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 },
    ],
    nodes: [
      { id: 'hero', label: 'Hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
      { id: 'orb', label: 'Orb', geometry: 'ball', material: 'paint', translation: [2, 0.5, 0], scale: [0.5, 0.5, 0.5] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

test('all built-in Studio templates emit schemaVersion 2 and load cleanly through createAgentScene', () => {
  for (const templateName of Object.keys(STUDIO_TEMPLATES)) {
    const recipe = buildTemplateRecipe(templateName);
    assert.equal(recipe.format, 'crucible.scene', templateName);
    assert.equal(recipe.schemaVersion, 2, `${templateName} should emit schemaVersion 2`);
    const scene = createAgentScene(recipe);
    assert.ok(scene.parts.length >= 1, `${templateName} renders at least one part`);
    const exported = scene.exportRecipe();
    assert.equal(exported.schemaVersion, 2, `${templateName} exports schemaVersion 2`);
  }
});

test('primitiveGeometrySpec(type, 2) matches v1 visual world bounds for every Studio primitive', () => {
  for (const primitiveType of STUDIO_PRIMITIVES) {
    const v1Spec = primitiveGeometrySpec(primitiveType, 1);
    const v2Spec = primitiveGeometrySpec(primitiveType, 2);
    const v1Scene = createAgentScene({
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'shape', ...v1Spec.geometry }],
      materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
      nodes: [{ id: 'item', geometry: 'shape', material: 'clay', translation: v1Spec.translation, rotation: v1Spec.rotation, scale: v1Spec.scale }],
    });
    const v2Scene = createAgentScene({
      format: 'crucible.scene',
      schemaVersion: 2,
      geometries: [{ id: 'shape', ...v2Spec.geometry }],
      materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
      nodes: [{ id: 'item', geometry: 'shape', material: 'clay', translation: v2Spec.translation, rotation: v2Spec.rotation, scale: v2Spec.scale }],
    });
    assertBoundsClose(worldBoundsOfNode(v2Scene, 'item'), worldBoundsOfNode(v1Scene, 'item'), `primitive ${primitiveType}`, 2e-3);
  }
});

test('nodeGeometrySpec and planOwnMesh convert every v2 inline node.geo primitive while preserving exact meter bounds', () => {
  const cases = [
    { id: 'box-whd', geo: { type: 'box', width: 2.4, height: 1.2, depth: 0.8 } },
    { id: 'box-size', geo: { type: 'box', size: [1.5, 0.4, 3.0] } },
    { id: 'cyl', geo: { type: 'cylinder', radius: 0.35, height: 2.2, segments: 32 } },
    { id: 'sph-r', geo: { type: 'sphere', radius: 0.75, segments: 24, rings: 16 } },
    { id: 'sph-size', geo: { type: 'sphere', size: [1.2, 0.6, 2.0], segments: 24, rings: 16 } },
    { id: 'ico', geo: { type: 'icoSphere', radius: 0.8, subdivisions: 2 } },
    { id: 'cone', geo: { type: 'cone', radiusTop: 0.15, radiusBottom: 0.6, height: 1.8, segments: 32 } },
    { id: 'torus', geo: { type: 'torus', radius: 0.9, tubeRadius: 0.2, segments: 32, sides: 16 } },
    { id: 'circle', geo: { type: 'circle', radius: 0.85, innerRadius: 0.25, segments: 32 } },
    { id: 'grid', geo: { type: 'grid', width: 2.5, height: 1.5, segments: 4 } },
    { id: 'plane', geo: { type: 'plane', width: 4.0, depth: 2.5, segments: 4 } },
  ];

  for (const entry of cases) {
    const rawRecipe = {
      format: 'crucible.scene',
      schemaVersion: 2,
      materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
      nodes: [{ id: entry.id, geo: entry.geo, material: 'clay', translation: [0.2, 0.5, -0.3] }],
    };
    assert.equal(nodeHasGeometry(rawRecipe.nodes[0]), true);
    assert.deepEqual(nodeGeometrySpec(rawRecipe, rawRecipe.nodes[0]), entry.geo);

    const scene = createAgentScene(rawRecipe);
    const boundsBefore = worldBoundsOfNode(scene, entry.id);

    const exportedBefore = scene.exportRecipe();
    assert.equal(exportedBefore.geometries.length, 0, `${entry.id}: pure inline v2 starts with empty geometries[]`);
    const own = planOwnMesh(exportedBefore, entry.id);
    assert.ok(own.operations.length >= 2, `${entry.id}: planOwnMesh emits add-geometry + set-node`);
    assert.equal(own.operations[1].geo, null, `${entry.id}: set-node clears inline geo`);
    assert.equal(own.operations[1].geometry, own.geometryId);

    scene.apply(own.operations, { expectedRevision: scene.revision });
    const boundsAfter = worldBoundsOfNode(scene, entry.id);
    assertBoundsClose(boundsAfter, boundsBefore, `inline v2 ${entry.id}`, 1e-3);

    const exportedAfter = scene.exportRecipe();
    assert.equal(exportedAfter.schemaVersion, 2);
    const updatedNode = exportedAfter.nodes.find(node => node.id === entry.id);
    assert.equal(updatedNode.geo, undefined);
    assert.equal(updatedNode.geometry, own.geometryId);
    const meshGeo = exportedAfter.geometries.find(geometry => geometry.id === own.geometryId);
    assert.equal(meshGeo.type, 'mesh');
  }
});

test('planOwnMesh handles raw v2 inline recipes with undefined geometries, inline meshes, and shared v2 primitives', () => {
  const rawWithoutGeometries = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'inline-mesh', geo: { type: 'mesh', base: { type: 'box', bevel: 0 } }, material: 'default' }],
  };
  const inlinePlan = planOwnMesh(rawWithoutGeometries, 'inline-mesh');
  assert.equal(inlinePlan.geometryId, 'inline-mesh-mesh');
  assert.equal(inlinePlan.operations[1].geo, null);

  const sharedV2 = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [{ id: 'ball', type: 'sphere', radius: 0.4, segments: 24, rings: 16 }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
    nodes: [{ id: 'orb', geometry: 'ball', material: 'clay' }],
  });
  const before = worldBoundsOfNode(sharedV2, 'orb');
  const sharedPlan = planOwnMesh(sharedV2.exportRecipe(), 'orb');
  sharedV2.apply(sharedPlan.operations, { expectedRevision: sharedV2.revision });
  assertBoundsClose(worldBoundsOfNode(sharedV2, 'orb'), before, 'shared v2 sphere', 1e-3);
});

test('Edit Mode, Sculpt Mode, Modifier stack, Paint auto-unwrap, Vertex paint, and Node Editor work on inline node.geo with clean undo/redo', () => {
  const scene = createAgentScene(makeInlineV2Recipe());
  const controller = createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
  assert.equal(controller.selectedNodeId, 'crate', 'initial selection picks first inline node.geo node');

  // 1. Edit Mode on inline box preserves exact meter bounds and undoes back to inline geo
  const crateBoundsBefore = worldBoundsOfNode(controller.scene, 'crate');
  const meshEditor = createMeshEditor({ controller, getRenderer: () => null, announce: () => {} });
  const enteredEdit = meshEditor.enter();
  assert.equal(enteredEdit.ok, true, 'Edit Mode enters on inline node.geo');
  assertBoundsClose(worldBoundsOfNode(controller.scene, 'crate'), crateBoundsBefore, 'Edit Mode crate bounds');
  meshEditor.leave();
  controller.undo();
  assert.deepEqual(controller.exportRecipe().nodes.find(node => node.id === 'crate').geo, makeInlineV2Recipe().nodes[0].geo);
  controller.redo();
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'crate').geometry, 'crate-mesh');
  controller.undo();

  // 2. Sculpt Mode on inline sphere
  controller.selectNode('orb');
  const orbBoundsBefore = worldBoundsOfNode(controller.scene, 'orb');
  const sculpt = createSculptMode({ controller, getRenderer: () => null, announce: () => {} });
  const enteredSculpt = sculpt.enter('orb');
  assert.equal(enteredSculpt.ok, true, 'Sculpt Mode enters on inline node.geo sphere');
  assertBoundsClose(worldBoundsOfNode(controller.scene, 'orb'), orbBoundsBefore, 'Sculpt Mode orb bounds');
  sculpt.leave();
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'orb').geo.type, 'sphere');

  // 3. Modifier stack on inline cylinder
  controller.selectNode('pillar');
  assert.equal(modifierRefusalOf(controller, 'pillar'), null, 'Modifier panel accepts inline node.geo');
  const pillarBoundsBefore = worldBoundsOfNode(controller.scene, 'pillar');
  addModifier(controller, 'pillar', 'subdivide');
  const pillarRecipe = controller.exportRecipe();
  const pillarNode = pillarRecipe.nodes.find(node => node.id === 'pillar');
  const pillarGeo = pillarRecipe.geometries.find(geometry => geometry.id === pillarNode.geometry);
  assert.equal(pillarGeo.type, 'mesh');
  assert.equal(pillarGeo.stack[0].op, 'subdivide');
  assert.ok(Math.abs(worldBoundsOfNode(controller.scene, 'pillar').max[1] - pillarBoundsBefore.max[1]) < 0.25);
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'pillar').geo.type, 'cylinder');

  // 4. Paint auto-unwrap + Vertex paint on inline box
  controller.selectNode('crate');
  const unwrapPlan = planUnwrapForStroke(
    controller.exportRecipe(),
    'crate',
    { ok: true, operations: [] },
    { triangleCount: 12 },
  );
  assert.equal(unwrapPlan.ok, true, 'auto-unwrap plans on inline node.geo');
  controller.applyImportOperations(unwrapPlan.operations, { detail: { kind: 'topology', nodeId: 'crate' } });
  const crateMeshAfterUnwrap = controller.exportRecipe().geometries.find(g => g.id === 'crate-mesh');
  assert.ok(crateMeshAfterUnwrap.edits.some(edit => edit.op === 'uv_unwrap'));
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'crate').geo.type, 'box');

  const vertexPaintPlan = planVertexPaintStroke(controller.exportRecipe(), 'crate', {
    points: [[0, 0.6, 0.4]],
    radius: 0.4,
    strength: 1,
    hardness: 0.5,
    color: '#ff4422',
  });
  assert.equal(vertexPaintPlan.ok, true, 'vertex paint plans on inline node.geo');
  controller.applyImportOperations(vertexPaintPlan.operations, { detail: { kind: 'topology', nodeId: 'crate' } });
  assert.equal(controller.exportRecipe().schemaVersion, 2);
  controller.undo();

  // 5. Node editor decompile + compile on inline node.geo
  const graph = decompileNodeToGeometryGraph(controller.exportRecipe(), 'crate');
  assert.ok(graph.nodes.length >= 2);
  const compiled = compileGeometryGraphToOperations(graph, controller.exportRecipe(), 'crate');
  assert.ok(compiled.operations.length >= 2);
  controller.applyImportOperations(compiled.operations, { detail: { kind: 'topology', nodeId: 'crate' } });
  assert.equal(controller.exportRecipe().schemaVersion, 2);
  controller.undo();

  // 6. Shape settings edit on inline node.geo updates geo in place
  assert.ok(shapeSectionOf(controller.exportRecipe(), 'pillar')?.fields?.length > 0);
  changeShapeSetting(controller, 'pillar', 'segments', 48);
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'pillar').geo.segments, 48);

  // 7. Add primitive, Duplicate, Water generator, Join, and Apply transform on v2
  const addedPlane = controller.addPrimitive('plane');
  const addedPlaneBounds = worldBoundsOfNode(controller.scene, addedPlane.id);
  assert.ok(Math.abs(addedPlaneBounds.max[1] - addedPlaneBounds.min[1]) < 1e-4, 'v2 Add > Plane lies flat in XZ');
  assert.ok(Math.abs((addedPlaneBounds.max[0] - addedPlaneBounds.min[0]) - 4) < 1e-3, 'v2 Add > Plane is 4m wide');

  const waterBatch = buildGeneratorAddOperations(controller.exportRecipe(), 'water');
  controller.applyImportOperations(waterBatch.operations, { detail: { kind: 'topology', nodeId: waterBatch.nodeId } });
  const waterBounds = worldBoundsOfNode(controller.scene, waterBatch.nodeId);
  assert.ok(Math.abs(waterBounds.max[1] - waterBounds.min[1]) < 1e-4, 'v2 Water generator lies flat in XZ');

  controller.selectNode('crate');
  const copy = controller.duplicateSelected();
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === copy.id).geo.type, 'box');

  const joinOps = planJoinOperations(controller.exportRecipe(), 'crate', [copy.id], meshGeometryOfPrimitive);
  controller.applyImportOperations(joinOps, { detail: { kind: 'topology', nodeId: 'crate' } });
  assert.equal(controller.exportRecipe().nodes.some(node => node.id === copy.id), false);
  controller.undo();

  controller.selectNode('crate');
  controller.updateNodeTransform('crate', { scale: [2, 1, 1] });
  const dom = installStudioDom();
  const applyMenus = createApplyMenus({
    createMenuPopover: () => dom.document.createElement('div'),
    createMenuItem: () => dom.document.createElement('button'),
    controller,
    announce: () => {},
    announceError: message => { throw new Error(message); },
    getMeshEditor: () => null,
    openPopoverAtMenuPoint: () => {},
  });
  applyMenus.applyTransform(['scale']);
  assert.deepEqual(controller.exportRecipe().nodes.find(node => node.id === 'crate').scale, [1, 1, 1]);
  assert.ok(Math.abs((worldBoundsOfNode(controller.scene, 'crate').max[0] - worldBoundsOfNode(controller.scene, 'crate').min[0]) - 4.8) < 1e-2);
  dom.uninstall();
  controller.dispose();
});

test('Studio DOM prompt reports dynamic schemaVersion (v2 for v2 scenes, v1 for legacy v1 scenes) and edits v1 identically', async testContext => {
  const dom = installStudioDom();
  const v2Studio = createStudio(dom.container, { recipe: makeInlineV2Recipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    v2Studio.dispose();
    dom.uninstall();
  });
  v2Studio.renderNow();
  const root = dom.container.firstElementChild;
  byText(root, 'Copy a prompt for the agent').click();
  await dom.settle();
  assert.match(dom.clipboardTexts.at(-1), /format crucible\.scene v2/);

  v2Studio.controller.loadRecipe(makeLegacyV1Recipe());
  v2Studio.renderNow();
  assert.equal(v2Studio.exportRecipe().schemaVersion, 1);
  byText(root, 'Copy a prompt for the agent').click();
  await dom.settle();
  assert.match(dom.clipboardTexts.at(-1), /format crucible\.scene v1/);

  const v1Added = v2Studio.controller.addPrimitive('sphere');
  const v1SphereBounds = worldBoundsOfNode(v2Studio.controller.scene, v1Added.id);
  assert.ok(Math.abs((v1SphereBounds.max[0] - v1SphereBounds.min[0]) - 1) < 1e-2, 'v1 Add > Sphere still produces 1m diameter sphere');
  assert.equal(v2Studio.exportRecipe().schemaVersion, 1);
});
