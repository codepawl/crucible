import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { polygonMeshOf } from '../src/agent-mesh.js';
import { vertexGroupNames, vertexGroupWeights } from '../src/mesh-data.js';
import { createStudio } from '../src/studio.js';
import { planDirtyVertexColorEdits } from '../src/studio-dirty-vertex-colors.js';
import { WEIGHT_BRUSHES } from '../src/studio-paint-mode.js';
import { encodeWeightDiffEdits, sampleWeightBrush, surfacePointForNormalizedCanvasPoint } from '../src/studio-paint-weights.js';
import { byDataset, byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRiggedSubdividedRecipe({ boneWeight = 0.6 } = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'limb',
        type: 'mesh',
        base: { type: 'box', width: 2, height: 1, depth: 1, bevel: 0, subdivisions: 4 },
        edits: [
          {
            op: 'vertex_group',
            select: { all: true },
            name: 'arm_L',
            field: { if: [{ lt: [{ x: { attr: 'position' } }, -0.15] }, boneWeight, 0] },
          },
          {
            op: 'vertex_group',
            select: { all: true },
            name: 'base',
            field: { sub: [1, { attr: 'group', name: 'arm_L' }] },
          },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.8, 0.78, 0.74], roughness: 0.6, metallic: 0 }],
    armatures: [
      {
        id: 'rig',
        bones: [
          { name: 'base', head: [-1, 0, 0], tail: [0, 0, 0] },
          { name: 'arm_L', parent: 'base', head: [0, 0, 0], tail: [1, 0, 0] },
        ],
      },
    ],
    nodes: [
      {
        id: 'hero',
        label: 'Rigged Limb',
        geometry: 'limb',
        material: 'clay',
        skin: { armature: 'rig' },
      },
    ],
    camera: { eye: [0, 0, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function makeCavityMeshRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'cavityBox',
        type: 'mesh',
        base: { type: 'box', bevel: 0, subdivisions: 4 },
        edits: [
          {
            op: 'set_position',
            select: { all: true },
            offset: {
              if: [
                {
                  and: [
                    { gt: [{ z: { attr: 'position' } }, 0.45] },
                    { lt: [{ abs: { x: { attr: 'position' } } }, 0.3] },
                    { lt: [{ abs: { y: { attr: 'position' } } }, 0.3] },
                  ],
                },
                [0, 0, -0.4],
                [0, 0, 0],
              ],
            },
          },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.8, 0.8, 0.8], roughness: 0.7, metallic: 0 }],
    nodes: [{ id: 'pocket', label: 'Cavity Box', geometry: 'cavityBox', material: 'clay' }],
    camera: { eye: [2, 2, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

async function mountPaintTab(testContext, recipe) {
  const dom = installStudioDom();
  const notices = [];
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  studio.controller.selectNode(recipe.nodes[0].id);
  const previousAsk = globalThis.crucibleShell;
  byDataset(dom.container.firstElementChild, 'tab', 'paint').click();
  await dom.settle();
  const root = dom.container.firstElementChild;
  const panelRoot = root.querySelector('#crucible-studio-panel-paint');
  testContext.after(() => {
    globalThis.crucibleShell = previousAsk;
  });
  return { dom, studio, controller: studio.controller, root, panelRoot, notices };
}

function vertexLuminanceStats(mesh) {
  const color = mesh.attributes.corner.color.data;
  const cornerCount = mesh.cornerVertices.length;
  const vertexLuma = new Float64Array(mesh.vertexCount);
  const vertexHits = new Uint32Array(mesh.vertexCount);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const vertex = mesh.cornerVertices[corner];
    const luma = 0.2126 * color[corner * 3] + 0.7152 * color[corner * 3 + 1] + 0.0722 * color[corner * 3 + 2];
    vertexLuma[vertex] += luma;
    vertexHits[vertex] += 1;
  }
  const perVertex = Array.from({ length: mesh.vertexCount }, (_, vertex) => vertexHits[vertex] > 0 ? vertexLuma[vertex] / vertexHits[vertex] : 0);
  return { perVertex };
}

test('WEIGHT_BRUSHES includes Smear and Sample', () => {
  const ids = WEIGHT_BRUSHES.map(entry => entry.id);
  assert.ok(ids.includes('smear'));
  assert.ok(ids.includes('sample'));
});

test('Weight Sample brush reads active vertex weight into strength readout without creating an undo step', async testContext => {
  const ui = await mountPaintTab(testContext, makeRiggedSubdividedRecipe({ boneWeight: 0.6 }));
  const { controller, panelRoot } = ui;

  const groupSelect = byLabel(panelRoot, 'Vertex group or bone');
  groupSelect.value = 'arm_L';
  dispatch(groupSelect, 'change');

  byDataset(panelRoot, 'weightBrush', 'sample').click();
  const canvas = panelRoot.querySelector('.crucible-studio-paint-heatmap');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 260, height: 96 });

  const strengthSlider = byLabel(panelRoot, 'Strength');
  const strengthRow = strengthSlider.parentNode;
  const strengthReadout = strengthRow.querySelector('.crucible-studio-paint-readout');

  dispatch(canvas, 'pointerdown', { clientX: 25, clientY: 48 });
  assert.equal(Math.round(Number(strengthSlider.value) * 100), 60);
  assert.equal(strengthReadout.textContent, '60%');
  assert.equal(controller.canUndo, false, 'sampling weight stays read-only');

  dispatch(canvas, 'pointerdown', { clientX: 240, clientY: 48 });
  assert.equal(Number(strengthSlider.value), 0, 'sampling zero weight does not clamp above zero');
  assert.equal(strengthReadout.textContent, '0%');
  assert.equal(controller.canUndo, false);

  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  const mesh = polygonMeshOf(part.geometry);
  const missing = sampleWeightBrush(mesh, 'nonexistent_group', [0.2, 0.5]);
  assert.equal(missing.ok, true);
  assert.equal(missing.found, false);
  assert.equal(missing.weight, 0);
});

test('Weight Smear brush drags weights into zeroed center vertices in one undo step, updates skinning, and replays identically', async testContext => {
  const ui = await mountPaintTab(testContext, makeRiggedSubdividedRecipe({ boneWeight: 1.0 }));
  const { controller, panelRoot } = ui;
  const heroPart = () => controller.scene.parts.find(candidate => candidate.name === 'hero');

  const groupSelect = byLabel(panelRoot, 'Vertex group or bone');
  groupSelect.value = 'arm_L';
  dispatch(groupSelect, 'change');

  const radiusSlider = byLabel(panelRoot, 'Radius');
  radiusSlider.value = '0.9';
  dispatch(radiusSlider, 'input');
  const strengthSlider = byLabel(panelRoot, 'Strength');
  strengthSlider.value = '1';
  dispatch(strengthSlider, 'input');

  const beforeMesh = polygonMeshOf(heroPart().geometry);
  const beforeWeights = Float32Array.from(vertexGroupWeights(beforeMesh, 'arm_L'));
  const beforeSkinWeights = Float32Array.from(heroPart().geometry.skinWeights);
  const centerVerts = [];
  for (let vertex = 0; vertex < beforeMesh.vertexCount; vertex += 1) {
    const posX = beforeMesh.positions[vertex * 3];
    if (posX > -0.1 && posX < 0.25) {
      assert.equal(beforeWeights[vertex], 0, 'center region starts unweighted before smear');
      centerVerts.push(vertex);
    }
  }
  assert.ok(centerVerts.length > 0);

  byDataset(panelRoot, 'weightBrush', 'smear').click();
  const canvas = panelRoot.querySelector('.crucible-studio-paint-heatmap');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 260, height: 96 });

  dispatch(canvas, 'pointerdown', { clientX: 60, clientY: 48, pointerId: 1 });
  assert.equal(controller.canUndo, false, 'pointermove before pointerup does not commit yet');
  dispatch(canvas, 'pointermove', { clientX: 110, clientY: 48, pointerId: 1 });
  dispatch(canvas, 'pointermove', { clientX: 165, clientY: 48, pointerId: 1 });
  assert.equal(controller.canUndo, false);
  dispatch(canvas, 'pointerup', { clientX: 165, clientY: 48, pointerId: 1 });

  assert.equal(controller.canUndo, true, 'entire smear drag commits cleanly');
  const smearedMesh = polygonMeshOf(heroPart().geometry);
  const smearedWeights = Float32Array.from(vertexGroupWeights(smearedMesh, 'arm_L'));
  const smearedCenterMax = Math.max(...centerVerts.map(vertex => smearedWeights[vertex]));
  assert.ok(smearedCenterMax > 0.1, `expected weight smeared into center vertices, got max ${smearedCenterMax}`);
  assert.notDeepEqual(
    Array.from(heroPart().geometry.skinWeights),
    Array.from(beforeSkinWeights),
    'rigged mesh skin weights update immediately after smear stroke',
  );

  // One undo restores all weights identically; redo restores smeared weights.
  controller.undo();
  assert.equal(controller.canUndo, false, 'smear stroke used exactly one undo step');
  const undoneWeights = vertexGroupWeights(polygonMeshOf(heroPart().geometry), 'arm_L');
  assert.deepEqual(Array.from(undoneWeights), Array.from(beforeWeights));

  controller.redo();
  const redoneWeights = vertexGroupWeights(polygonMeshOf(heroPart().geometry), 'arm_L');
  assert.deepEqual(Array.from(redoneWeights), Array.from(smearedWeights));

  // Deterministic replay via createAgentScene
  const replayedScene = createAgentScene(controller.exportRecipe());
  const replayedMesh = polygonMeshOf(replayedScene.parts.find(candidate => candidate.name === 'hero').geometry);
  assert.deepEqual(Array.from(vertexGroupWeights(replayedMesh, 'arm_L')), Array.from(smearedWeights));
});

test('Weight encoding handles contiguous spans over 48 vertices and sparse deltas cleanly', () => {
  const before = new Float32Array(130).fill(0);
  const after = Float32Array.from(before);
  for (let index = 0; index <= 60; index += 1) after[index] = 0.75;
  after[80] = 0.25;
  after[105] = 0.5;
  after[120] = 0.9;
  const edits = encodeWeightDiffEdits('bone', before, after, true, 0);
  assert.equal(edits[0].weight, 0);
  const spanEdits = edits.filter(edit => edit.field?.if);
  assert.equal(spanEdits.length, 2, '61 contiguous vertices split cleanly across two <=48-item span edits');
  const sparseEdits = edits.filter(edit => edit.field?.saturate);
  assert.equal(sparseEdits.length, 1, '3 sparse vertices batch into one add/saturate edit');
  assert.deepEqual(surfacePointForNormalizedCanvasPoint(null, 0.5, 0.5), [0, 0, 0]);
});

test('Dirty Vertex Colors shades concave cavities darker than ridges in one undo step and replays identically', async testContext => {
  const ui = await mountPaintTab(testContext, makeCavityMeshRecipe());
  const { controller, panelRoot } = ui;
  const pocketPart = () => controller.scene.parts.find(candidate => candidate.name === 'pocket');

  byDataset(panelRoot, 'paintMode', 'vertex').click();
  const strengthSlider = byLabel(panelRoot, 'Strength');
  strengthSlider.value = '1';
  dispatch(strengthSlider, 'input');

  const dirtyBtn = byDataset(panelRoot, 'paintAction', 'dirty-vertex-colors');
  assert.ok(dirtyBtn, 'Dirty Vertex Colors button exists in Vertex Paint');
  dirtyBtn.click();

  assert.equal(controller.canUndo, true);
  const dirtyMesh = polygonMeshOf(pocketPart().geometry);
  assert.ok(vertexGroupNames(dirtyMesh).includes('curvature'));
  assert.ok(vertexGroupNames(dirtyMesh).includes('occlusion'));
  assert.ok(vertexGroupNames(dirtyMesh).includes('dirty'));
  assert.ok(dirtyMesh.attributes.corner.color?.data?.length > 0);

  const { perVertex } = vertexLuminanceStats(dirtyMesh);
  const cavityLumas = [];
  const ridgeLumas = [];
  for (let vertex = 0; vertex < dirtyMesh.vertexCount; vertex += 1) {
    const posX = dirtyMesh.positions[vertex * 3];
    const posY = dirtyMesh.positions[vertex * 3 + 1];
    const posZ = dirtyMesh.positions[vertex * 3 + 2];
    if (posZ > 0 && posZ < 0.25 && Math.abs(posX) < 0.3 && Math.abs(posY) < 0.3) {
      cavityLumas.push(perVertex[vertex]);
    }
    if (Math.abs(posX) > 0.45 && Math.abs(posY) > 0.45 && posZ > 0.45) {
      ridgeLumas.push(perVertex[vertex]);
    }
  }
  assert.ok(cavityLumas.length > 0 && ridgeLumas.length > 0);
  const meanCavity = cavityLumas.reduce((sum, value) => sum + value, 0) / cavityLumas.length;
  const meanRidge = ridgeLumas.reduce((sum, value) => sum + value, 0) / ridgeLumas.length;
  assert.ok(meanCavity < meanRidge - 0.15, `expected recessed cavity (${meanCavity}) darker than outer ridge (${meanRidge})`);

  // Deterministic replay
  const replayedScene = createAgentScene(controller.exportRecipe());
  const replayedMesh = polygonMeshOf(replayedScene.parts.find(candidate => candidate.name === 'pocket').geometry);
  assert.deepEqual(
    Array.from(replayedMesh.attributes.corner.color.data),
    Array.from(dirtyMesh.attributes.corner.color.data),
  );

  // Single undo reverts everything cleanly
  controller.undo();
  assert.equal(controller.canUndo, false);
  assert.equal(vertexGroupNames(polygonMeshOf(pocketPart().geometry)).includes('dirty'), false);

  controller.redo();
  assert.deepEqual(
    Array.from(polygonMeshOf(pocketPart().geometry).attributes.corner.color.data),
    Array.from(dirtyMesh.attributes.corner.color.data),
  );

  // Strength 0 neutralizes dirty mix, and huge meshes stay capped in occlusion rays
  const flatEdits = planDirtyVertexColorEdits({ vertexCount: 250_000, strength: 0 });
  assert.equal(flatEdits[1].rays, 8);
  assert.equal(flatEdits[2].field.saturate.mix[2], 0);
});
