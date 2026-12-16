import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { box } from '../src/geometry.js';
import { applyMeshEdits, loadCustomNormals, meshFromGeometry, normalizeMeshEdits } from '../src/mesh.js';
import { vertexGroupNames, vertexGroupWeights } from '../src/mesh-data.js';
import { customNormalOpsLoaded, registerCustomNormalOps, requireCustomNormalOps } from '../src/mesh-custom-normals-hooks.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import { createFaceToolInput, faceToolEdit, faceToolTargets, normalizeInsetOptions } from '../src/studio-mesh-tool.js';
import {
  elementsForVertexSet,
  planCustomNormalEdit,
  planMeshInset,
  planVertexGroupAssign,
  planVertexGroupCreate,
  planVertexGroupDelete,
  planVertexGroupRemove,
  planVertexGroupRename,
  vertexGroupMembers,
  vertexGroupSummary,
} from '../src/studio-mesh-edit-actions.js';
import { byDataset, byText, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

await loadCustomNormals();

const CAMERA = { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function baseRecipe({ base = { type: 'box', bevel: 0 }, edits = [] } = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.65, 0.58, 0.52] }],
    geometries: [{ id: 'hero-geo', type: 'mesh', base, ...(edits.length ? { edits } : {}) }],
    nodes: [{ id: 'hero', geometry: 'hero-geo', material: 'clay' }],
    camera: CAMERA,
  };
}

function mountEditor(recipe = baseRecipe()) {
  const scene = createAgentScene(recipe);
  const controller = createStudioController({ scene, viewportSize: { width: 800, height: 600 } });
  controller.selectNode('hero');
  const messages = [];
  const editor = createMeshEditor({ controller, announce: message => messages.push(String(message)) });
  return { controller, editor, messages };
}

function currentMeshOf(controller) {
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  return meshEditSourceOf(part.geometry).mesh;
}

test('vertex_group engine edit supports vertex rules, remove, rename, delete and validation', () => {
  const cube = meshFromGeometry(box(0));
  const assigned = applyMeshEdits(cube, [
    { op: 'vertex_group', select: { all: true }, name: 'pin', weight: 0 },
    { op: 'vertex_group', verts: { vertices: [0, 2] }, name: 'pin', weight: 0.75 },
  ]).mesh;
  assert.deepEqual(vertexGroupNames(assigned), ['pin']);
  const weights = vertexGroupWeights(assigned, 'pin');
  assert.equal(weights[0], 0.75);
  assert.equal(weights[1], 0);
  assert.equal(weights[2], 0.75);

  const removed = applyMeshEdits(assigned, [
    { op: 'vertex_group', verts: { vertices: [0] }, name: 'pin', action: 'remove' },
  ]).mesh;
  assert.equal(vertexGroupWeights(removed, 'pin')[0], 0);
  assert.equal(vertexGroupWeights(removed, 'pin')[2], 0.75);

  const renamed = applyMeshEdits(removed, [
    { op: 'vertex_group', name: 'pin', action: 'rename', renameTo: 'anchor' },
  ]).mesh;
  assert.deepEqual(vertexGroupNames(renamed), ['anchor']);
  assert.equal(vertexGroupWeights(renamed, 'anchor')[2], 0.75);

  const deleted = applyMeshEdits(renamed, [
    { op: 'vertex_group', name: 'anchor', action: 'delete' },
  ]).mesh;
  assert.deepEqual(vertexGroupNames(deleted), []);

  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_group', name: 'pin', action: 'bogus' }]), /assign, remove, rename, delete/);
  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_group', name: 'pin', action: 'rename', renameTo: 'pin' }]), /different group name/);
  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_group', name: 'pin', select: { all: true }, verts: { vertices: [0] } }]), /not both/);
  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_group', name: 'pin', action: 'delete', renameTo: 'x' }]), /left out/);
  assert.throws(() => applyMeshEdits(cube, [{ op: 'vertex_group', name: 'missing', action: 'delete' }]), /existing vertex group/);
  assert.throws(() => applyMeshEdits(cube, [{ op: 'vertex_group', name: 'missing', action: 'remove', verts: { vertices: [0] } }]), /existing vertex group/);
});

test('normal_edit engine edit runs custom normal modes on faces, vertices and whole mesh', async () => {
  const cube = meshFromGeometry(box(0));

  const fromFaces = applyMeshEdits(cube, [{ op: 'normal_edit', mode: 'set_from_faces', select: { faces: [0] } }]).mesh;
  assert.ok(fromFaces.attributes.corner.normal, 'set_from_faces stores corner normal attribute');

  const averaged = applyMeshEdits(cube, [{ op: 'normal_edit', mode: 'average', verts: { vertices: [0, 1] }, weight: 'area' }]).mesh;
  assert.ok(averaged.attributes.corner.normal, 'average stores corner normal attribute');

  const pointed = applyMeshEdits(cube, [{ op: 'normal_edit', mode: 'point_at', target: [0, 5, 0], away: true }]).mesh;
  assert.ok(pointed.attributes.corner.normal, 'point_at stores corner normal attribute');

  const smoothed = applyMeshEdits(pointed, [{ op: 'normal_edit', mode: 'smooth', factor: 0.5, iterations: 2 }]).mesh;
  assert.ok(smoothed.attributes.corner.normal, 'smooth stores corner normal attribute');

  const pasted = applyMeshEdits(cube, [{ op: 'normal_edit', mode: 'paste', select: { faces: [0] }, direction: [0, 1, 0] }]).mesh;
  const cornerStart = pasted.faceOffsets[0] * 3;
  assert.ok(Math.abs(pasted.attributes.corner.normal.data[cornerStart + 1] - 1) < 1e-5);

  const flipped = applyMeshEdits(pasted, [{ op: 'normal_edit', mode: 'flip', select: { faces: [0] } }]).mesh;
  assert.ok(Math.abs(flipped.attributes.corner.normal.data[cornerStart + 1] + 1) < 1e-5);

  const resetAll = applyMeshEdits(pasted, [{ op: 'normal_edit', mode: 'reset' }]).mesh;
  assert.equal(resetAll.attributes.corner.normal, undefined, 'resetting all corners removes stored normal attribute');

  assert.throws(() => normalizeMeshEdits([{ op: 'normal_edit', mode: 'average', weight: 'bad' }]), /area, angle, plain/);
  assert.throws(() => normalizeMeshEdits([{ op: 'normal_edit', mode: 'point_at' }]), /target/);
  assert.throws(() => normalizeMeshEdits([{ op: 'normal_edit', mode: 'paste', direction: [0, 0, 0] }]), /non-zero/);
  assert.throws(() => normalizeMeshEdits([{ op: 'normal_edit', mode: 'smooth', factor: 2 }]), /factor/);
  assert.throws(() => normalizeMeshEdits([{ op: 'normal_edit', mode: 'reset', select: { all: true }, verts: { vertices: [0] } }]), /not both/);

  assert.equal(customNormalOpsLoaded(), true);
  const savedOps = requireCustomNormalOps('reset');
  registerCustomNormalOps(null);
  try {
    assert.equal(customNormalOpsLoaded(), false);
    assert.throws(() => requireCustomNormalOps('average'), /loadCustomNormals/);
  } finally {
    registerCustomNormalOps(savedOps);
  }
});

test('inset options normalize, build region/individual edits with flags/depth, and toggle interactively', () => {
  const cube = meshFromGeometry(box(0));
  assert.deepEqual(normalizeInsetOptions({}), {
    mode: 'region',
    depth: 0,
    boundary: true,
    relative: false,
    outset: false,
    edgeRail: false,
    even: true,
  });
  assert.throws(() => normalizeInsetOptions({ mode: 'diagonal' }), /region.*individual/);
  assert.throws(() => normalizeInsetOptions({ boundary: 'yes' }), /true or false/);

  const regionEdit = faceToolEdit('inset', [0, 1], 0.08, { mode: 'region', depth: -0.04, boundary: false, outset: true, relative: true, edgeRail: true, even: false });
  assert.deepEqual(regionEdit, {
    op: 'inset_region',
    select: { faces: [0, 1] },
    thickness: 0.08,
    depth: -0.04,
    boundary: false,
    relative: true,
    outset: true,
    edgeRail: true,
    even: false,
  });
  const individualEdit = faceToolEdit('insetIndividual', [0, 1], 0.05, { mode: 'individual', depth: 0.02 });
  assert.deepEqual(individualEdit, {
    op: 'inset_individual',
    select: { faces: [0, 1] },
    thickness: 0.05,
    depth: 0.02,
  });

  const outsetTargets = faceToolTargets(cube, 'inset', [0], 0.05, { outset: true, depth: 0.02 });
  assert.ok(outsetTargets.targets.size >= 4);
  assert.ok(outsetTargets.usedAmount > 0);

  const { controller, editor } = mountEditor();
  editor.enter();
  editor.selectElements('face', [0, 1]);
  const initialFaces = currentMeshOf(controller).faceCount;

  const outcome = editor.applyInset({ mode: 'individual', thickness: 0.08, depth: 0.03, even: false });
  assert.equal(outcome.ok, true);
  assert.ok(currentMeshOf(controller).faceCount > initialFaces);
  const lastEdit = controller.exportRecipe().geometries[0].edits.at(-1);
  assert.equal(lastEdit.op, 'inset_individual');
  assert.equal(lastEdit.depth, 0.03);
  assert.equal(lastEdit.even, false);

  assert.equal(controller.undo(), true);
  assert.equal(currentMeshOf(controller).faceCount, initialFaces);
  assert.equal(controller.redo(), true);
  assert.ok(currentMeshOf(controller).faceCount > initialFaces);

  // Interactive I-key toggles while held: I switches region <-> individual, B/O/R/E toggle flags, +/- and wheel adjust depth.
  const dom = installStudioDom({ viewportBox: VIEWPORT_BOX });
  try {
    controller.undo();
    editor.selectElements('face', [0, 1]);
    editor.setInsetOptions({ mode: 'region', depth: 0, boundary: true, outset: false, relative: false, even: true, edgeRail: false });
    const faceInput = createFaceToolInput({
      documentReference: dom.document,
      editor,
      localCoordinates: event => ({ x: event.clientX ?? 0, y: event.clientY ?? 0 }),
    });
    assert.equal(faceInput.start('inset', { x: 400, y: 300 }), true);
    editor.moveFaceTool(430, 300);
    faceInput.handleKey({ key: 'i', repeat: false, preventDefault() {} });
    assert.equal(editor.getInsetOptions().mode, 'individual');
    faceInput.handleKey({ key: 'b', repeat: false, preventDefault() {} });
    assert.equal(editor.getInsetOptions().boundary, false);
    faceInput.handleKey({ key: '+', repeat: false, preventDefault() {} });
    assert.equal(editor.getInsetOptions().depth, 0.02);
    faceInput.handleWheel({ deltaY: -100, deltaMode: 0 });
    assert.equal(editor.getInsetOptions().depth, 0.04);
    faceInput.handleKey({ key: 'Enter', repeat: false, preventDefault() {} });
    const heldEdit = controller.exportRecipe().geometries[0].edits.at(-1);
    assert.equal(heldEdit.op, 'inset_individual');
    assert.equal(heldEdit.boundary, false);
    assert.equal(heldEdit.depth, 0.04);
    faceInput.dispose();
  } finally {
    dom.uninstall();
  }
});

test('vertex group editor actions create, assign, remove, select, deselect, rename, lock, delete with undo/redo', () => {
  const { controller, editor } = mountEditor();
  editor.enter();
  editor.setMode('vertex');
  editor.selectElements('vertex', [0, 1, 2]);

  assert.equal(editor.createVertexGroup('spine').ok, true);
  assert.deepEqual(editor.vertexGroups().map(group => group.name), ['spine']);

  assert.equal(editor.assignVertexGroup('spine', 0.6).ok, true);
  let weights = vertexGroupWeights(currentMeshOf(controller), 'spine');
  assert.ok(Math.abs(weights[0] - 0.6) < 1e-5);
  assert.ok(Math.abs(weights[1] - 0.6) < 1e-5);
  assert.equal(weights[3], 0);

  editor.selectElements('vertex', [0]);
  assert.equal(editor.removeVertexGroup('spine').ok, true);
  weights = vertexGroupWeights(currentMeshOf(controller), 'spine');
  assert.equal(weights[0], 0);
  assert.ok(Math.abs(weights[1] - 0.6) < 1e-5);

  editor.selectNone();
  const selected = editor.selectVertexGroup('spine');
  assert.equal(selected.ok, true);
  assert.deepEqual(editor.selection.indices, [1, 2]);

  const deselected = editor.deselectVertexGroup('spine');
  assert.equal(deselected.ok, true);
  assert.deepEqual(editor.selection.indices, []);

  // Lock blocks assign, remove, rename and delete until unlocked.
  assert.equal(editor.toggleVertexGroupLock('spine').locked, true);
  editor.selectElements('vertex', [3]);
  assert.equal(editor.assignVertexGroup('spine', 1).ok, false);
  assert.equal(editor.removeVertexGroup('spine').ok, false);
  assert.equal(editor.renameVertexGroup('spine', 'torso').ok, false);
  assert.equal(editor.deleteVertexGroup('spine').ok, false);

  assert.equal(editor.toggleVertexGroupLock('spine').locked, false);
  assert.equal(editor.renameVertexGroup('spine', 'torso').ok, true);
  assert.deepEqual(editor.vertexGroups().map(group => group.name), ['torso']);

  assert.equal(editor.deleteVertexGroup('torso').ok, true);
  assert.deepEqual(editor.vertexGroups(), []);

  // Undo restores deleted group, undo again restores old name.
  assert.equal(controller.undo(), true);
  editor.refresh();
  assert.deepEqual(editor.vertexGroups().map(group => group.name), ['torso']);
  assert.equal(controller.undo(), true);
  editor.refresh();
  assert.deepEqual(editor.vertexGroups().map(group => group.name), ['spine']);
  assert.equal(controller.redo(), true);
  editor.refresh();
  assert.deepEqual(editor.vertexGroups().map(group => group.name), ['torso']);

  // Helper coverage for summary, members and element mapping.
  const cube = currentMeshOf(controller);
  assert.equal(vertexGroupSummary(cube)[0].count, 2);
  assert.deepEqual(vertexGroupMembers(cube, 'torso'), [1, 2]);
  assert.equal(elementsForVertexSet(cube, 'vertex', new Set([1, 2])).length, 2);
  assert.throws(() => planVertexGroupCreate(cube, ''), /Group name/);
  assert.throws(() => planVertexGroupAssign(cube, 'vertex', new Set([0]), { name: 'torso', weight: 2 }), /0 to 1/);
  assert.throws(() => planVertexGroupRemove(cube, 'vertex', new Set([0]), { name: 'unknown' }), /Unknown/);
  assert.throws(() => planVertexGroupRename(cube, { from: 'torso', to: 'torso' }), /different name/);
  assert.throws(() => planVertexGroupDelete(cube, { name: 'unknown' }), /Unknown/);
  assert.throws(() => planMeshInset(cube, 'face', new Set([0]), { thickness: 0 }), /positive/);
  assert.throws(() => planCustomNormalEdit(cube, 'face', new Set([0]), { action: 'invalid' }), /Unknown custom normal action/);
});

test('custom normal editor actions apply set_from_faces, average, point_at, weighted, smooth, copy/paste, reset with undo/redo', () => {
  const { controller, editor } = mountEditor();
  editor.enter();
  editor.selectElements('face', [0]);

  assert.equal(editor.customNormalState().hasCustomNormals, false);
  assert.equal(editor.applyCustomNormal({ action: 'set_from_faces' }).ok, true);
  assert.equal(editor.customNormalState().hasCustomNormals, true);

  assert.equal(editor.applyCustomNormal({ action: 'average', weight: 'area' }).ok, true);
  assert.equal(editor.applyCustomNormal({ action: 'point_at', target: [0, 4, 0], away: false }).ok, true);
  assert.equal(editor.applyCustomNormal({ action: 'smooth', factor: 0.5, iterations: 2 }).ok, true);
  assert.equal(editor.applyCustomNormal({ action: 'weighted', weight: 60, angle: 45 }).ok, true);

  const copied = editor.copySelectedNormal();
  assert.equal(copied.ok, true);
  assert.equal(copied.normal.length, 3);
  editor.selectElements('face', [1]);
  assert.equal(editor.applyCustomNormal({ action: 'paste' }).ok, true);

  editor.selectNone();
  assert.equal(editor.applyCustomNormal({ action: 'reset' }).ok, true);
  assert.equal(editor.customNormalState().hasCustomNormals, false);

  assert.equal(controller.undo(), true);
  editor.refresh();
  assert.equal(editor.customNormalState().hasCustomNormals, true);
  assert.equal(controller.redo(), true);
  editor.refresh();
  assert.equal(editor.customNormalState().hasCustomNormals, false);
});

test('Studio Edit Mode side toolbox panel and Custom normals menu drive inset, vertex groups and normals cleanly', async testContext => {
  const dom = installStudioDom();
  const renderer = createFakeRenderer();
  const studio = createStudio(dom.container, { recipe: baseRecipe(), renderer });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  const { controller } = studio;
  controller.selectNode('hero');
  dispatch(dom.document, 'keydown', { key: 'Tab' });
  await dom.settleUntil(() => root.dataset.meshEdit === 'true');

  const editPanel = byDataset(root, 'meshEditPanel', 'true');
  assert.ok(editPanel, 'edit mode side toolbox panel is mounted inside Object properties');
  assert.equal(editPanel.hidden, false);
  assert.ok(root.querySelector('.crucible-studio-inspector').contains(editPanel));
  assert.equal(editPanel.descendants().some(child => child.tagName?.toLowerCase() === 'hr'), false, 'no <hr> dividers inside edit panel');

  const panelStyle = dom.document.head.descendants().find(child => child.dataset.meshEditPanel === 'true');
  assert.ok(panelStyle, 'edit panel CSS is injected');
  assert.doesNotMatch(panelStyle.textContent, /#[0-9a-fA-F]{3,8}/, 'edit panel CSS uses Studio tokens with zero literal hex colors');

  // Inset controls in side toolbox
  const modeSelect = byDataset(editPanel, 'insetMode', 'true');
  const depthInput = byDataset(editPanel, 'insetDepth', 'true');
  const outsetSwitch = byDataset(editPanel, 'insetFlag', 'outset');
  modeSelect.value = 'individual';
  dispatch(modeSelect, 'change');
  depthInput.value = '0.02';
  dispatch(depthInput, 'change');
  outsetSwitch.click();
  assert.equal(outsetSwitch.getAttribute('aria-checked'), 'true');

  // Vertex groups controls in side toolbox
  const nameInput = byDataset(editPanel, 'vertexGroupName', 'true');
  const createButton = byDataset(editPanel, 'vertexGroupCreate', 'true');
  nameInput.value = 'bevel_zone';
  createButton.click();
  assert.deepEqual(vertexGroupNames(currentMeshOf(controller)), ['bevel_zone']);
  assert.ok(byDataset(editPanel, 'vertexGroupItem', 'bevel_zone'));

  // Lock toggle disables delete button
  const lockButton = byDataset(editPanel, 'vertexGroupLock', 'bevel_zone');
  lockButton.click();
  assert.equal(byDataset(editPanel, 'vertexGroupDelete', 'bevel_zone').disabled, true);
  lockButton.click();
  assert.equal(byDataset(editPanel, 'vertexGroupDelete', 'bevel_zone').disabled, false);

  // Rename through panel
  nameInput.value = 'rim_zone';
  byDataset(editPanel, 'vertexGroupRename', 'true').click();
  assert.deepEqual(vertexGroupNames(currentMeshOf(controller)), ['rim_zone']);

  // Custom normals through panel + right-click menu
  byDataset(editPanel, 'customNormalAction', 'set_from_faces').click();
  assert.ok(currentMeshOf(controller).attributes.corner.normal);
  assert.match(byDataset(editPanel, 'customNormalsStatus', 'true').textContent, /Custom normals active/);

  byDataset(editPanel, 'customNormalAction', 'reset').click();
  assert.equal(currentMeshOf(controller).attributes.corner.normal, undefined);

  const customNormalsPopover = root.querySelector('#crucible-studio-pop-mesh-custom-normals');
  assert.ok(customNormalsPopover, 'Custom normals submenu exists in Mesh tools');
  byText(customNormalsPopover, 'Weighted normals').click();
  assert.ok(currentMeshOf(controller).attributes.corner.normal);

  // Undo / redo through Studio updates the edit panel automatically.
  assert.equal(controller.undo(), true);
  assert.equal(currentMeshOf(controller).attributes.corner.normal, undefined);
  assert.match(byDataset(editPanel, 'customNormalsStatus', 'true').textContent, /Automatic normals/);
  assert.equal(controller.redo(), true);
  assert.ok(currentMeshOf(controller).attributes.corner.normal);
  assert.match(byDataset(editPanel, 'customNormalsStatus', 'true').textContent, /Custom normals active/);

  // Leaving edit mode hides the edit panel cleanly.
  dispatch(dom.document, 'keydown', { key: 'Tab' });
  assert.equal(root.dataset.meshEdit, 'false');
  assert.equal(editPanel.hidden, true);
});
