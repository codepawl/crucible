import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { MESH_EDIT_OPERATIONS } from '../src/mesh-operations.js';
import { applyMeshEdits, normalizeMeshEdits } from '../src/mesh-recipe.js';
import { polygonMeshOf } from '../src/agent-mesh.js';
import { uvStretch } from '../src/mesh-uv-edit.js';
import { createStudio } from '../src/studio.js';
import {
  analyzeUvLayout,
  buildUvActionEdits,
  buildUvStitchEdits,
  createUvEditorPanel,
  findStitchableSeamEdges,
  stretchColorForFace,
  stretchSeverityForFace,
  summarizeUvStretch,
  UV_EDIT_ACTIONS,
  uvToCanvas,
} from '../src/studio-uv-editor.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeBoxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function makeThreeFaceStripMesh() {
  // Three unit squares sharing edges along x=1 (faces 0-1) and x=2 (faces 1-2), each placed in a separate UV island.
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    2, 0, 0, 2, 1, 0,
    3, 0, 0, 3, 1, 0,
  ]);
  const faceOffsets = Uint32Array.from([0, 4, 8, 12]);
  const cornerVertices = Uint32Array.from([
    0, 1, 2, 3,
    1, 4, 5, 2,
    4, 6, 7, 5,
  ]);
  const uv = Float32Array.from([
    0.05, 0.05, 0.25, 0.05, 0.25, 0.25, 0.05, 0.25,
    0.35, 0.05, 0.55, 0.05, 0.55, 0.25, 0.35, 0.25,
    0.65, 0.05, 0.85, 0.05, 0.85, 0.25, 0.65, 0.25,
  ]);
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    attributes: { point: {}, edge: {}, face: {}, corner: { uv: { size: 2, data: uv } } },
  });
}

function makeBoxWithSeamsRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'seamBox',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'uv_project', mode: 'smart', angleLimit: 66, pack: true, margin: 0.02 },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'seamBoxNode', label: 'Seam Box', geometry: 'seamBox', material: 'clay' }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function makeStretchedOnlyBoxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'stretchedOnlyBox',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'uv_project', mode: 'smart', angleLimit: 66, pack: true, margin: 0.02 },
          { op: 'uv_warp', scale: [0.3, 1.8] },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'stretchedNode', label: 'Stretched Box', geometry: 'stretchedOnlyBox', material: 'clay' }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function makeStretchBoxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'stretchBox',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'uv_project', mode: 'smart', angleLimit: 66, pack: true, margin: 0.02 },
          // Stretch face 1 strongly so heatmap has low, medium/high, and flipped colors
          { op: 'vertex_group', select: { all: true }, name: 'stretch_sel', weight: 0 },
          { op: 'vertex_group', select: { faces: [1] }, name: 'stretch_sel', weight: 1 },
          { op: 'uv_warp', scale: [0.15, 2.5], group: 'stretch_sel' },
          // Flip face 2 vertically
          { op: 'vertex_group', select: { all: true }, name: 'flip_sel', weight: 0 },
          { op: 'vertex_group', select: { faces: [2] }, name: 'flip_sel', weight: 1 },
          { op: 'uv_warp', scale: [1, -1], group: 'flip_sel' },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'sampleNode', label: 'Stretch Box', geometry: 'stretchBox', material: 'clay' }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function makeStretchSampleMesh() {
  // Face 0: undistorted square, Face 1: heavily squashed (4x), Face 2: flipped triangle/quad, Face 3: collapsed zero-area UV.
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0,
    4, 0, 0, 5, 0, 0, 5, 1, 0, 4, 1, 0,
    6, 0, 0, 7, 0, 0, 7, 1, 0, 6, 1, 0,
  ]);
  const faceOffsets = Uint32Array.from([0, 4, 8, 12, 16]);
  const cornerVertices = Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  const uv = Float32Array.from([
    // Face 0: square (low stretch)
    0.0, 0.0, 0.2, 0.0, 0.2, 0.2, 0.0, 0.2,
    // Face 1: squashed width vs height (4:1 angle stretch)
    0.3, 0.0, 0.35, 0.0, 0.35, 0.2, 0.3, 0.2,
    // Face 2: flipped winding in UV (clockwise instead of counter-clockwise)
    0.4, 0.2, 0.6, 0.2, 0.6, 0.0, 0.4, 0.0,
    // Face 3: zero-area collapsed UV -> Infinity angleStretch, 0 areaStretch
    0.7, 0.1, 0.7, 0.1, 0.7, 0.1, 0.7, 0.1,
  ]);
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    attributes: { point: {}, edge: {}, face: {}, corner: { uv: { size: 2, data: uv } } },
  });
}

function createRecordingCanvasContext() {
  const calls = [];
  let currentFill = '';
  let currentStroke = '';
  const context = {
    lineWidth: 1,
    set fillStyle(value) {
      currentFill = value;
    },
    get fillStyle() {
      return currentFill;
    },
    set strokeStyle(value) {
      currentStroke = value;
    },
    get strokeStyle() {
      return currentStroke;
    },
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    setLineDash() {},
    fill() {
      calls.push({ kind: 'fill', style: currentFill });
    },
    stroke() {
      calls.push({ kind: 'stroke', style: currentStroke });
    },
  };
  return { context, calls };
}

function createStandaloneBuilders(documentReference, onCanvas) {
  return {
    createElement(doc, tag, props = {}, ...children) {
      const element = doc.createElement(tag);
      for (const [key, value] of Object.entries(props)) {
        if (key === 'attributes') {
          for (const [attrName, attrValue] of Object.entries(value)) {
            element.setAttribute(attrName, String(attrValue));
          }
        } else if (key === 'dataset') {
          Object.assign(element.dataset, value);
        } else {
          element[key] = value;
        }
      }
      element.append(...children);
      if (tag === 'canvas' && onCanvas) onCanvas(element);
      return element;
    },
    createIcon(doc) {
      return doc.createElement('svg');
    },
  };
}

function parseRgba(color) {
  const match = /^rgba\((\d+),\s*(\d+),\s*(\d+),/.exec(color);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

test('stretch overlay summarizes zero-area and flipped faces gracefully and produces green-yellow-red colors', () => {
  assert.equal(summarizeUvStretch(null, uvStretch), null);
  assert.equal(summarizeUvStretch(makeThreeFaceStripMesh(), null), null);
  assert.equal(stretchSeverityForFace(null, 0), 0);
  assert.equal(stretchColorForFace(null, 0), null);

  const undistortedReport = summarizeUvStretch(makeThreeFaceStripMesh(), uvStretch);
  const pureGreenRgb = parseRgba(stretchColorForFace(undistortedReport, 0).fillStyle);
  assert.ok(stretchSeverityForFace(undistortedReport, 0) < 1e-5);
  assert.ok(pureGreenRgb[1] > pureGreenRgb[0], 'undistorted face renders cool green');

  const sample = makeStretchSampleMesh();
  const report = summarizeUvStretch(sample, uvStretch);
  assert.ok(report, 'returns stretch report');
  assert.equal(report.flippedCount, 1, 'counts flipped UV face');
  assert.equal(report.collapsedCount, 1, 'counts zero-area UV face without crashing');
  assert.equal(report.energy, Infinity, 'preserves raw non-finite energy when collapsed');
  assert.ok(report.maxAngleStretch >= 3.9, 'captures maximum finite distortion');

  // Undistorted face has lower severity than squashed face; collapsed/flipped reach 1
  const lowColor = stretchColorForFace(report, 0);
  const squashedColor = stretchColorForFace(report, 1);
  const flippedColor = stretchColorForFace(report, 2);
  const collapsedColor = stretchColorForFace(report, 3);
  assert.ok(stretchSeverityForFace(report, 0) < stretchSeverityForFace(report, 1));
  assert.equal(stretchSeverityForFace(report, 2), 1);
  assert.equal(stretchSeverityForFace(report, 3), 1);
  assert.equal(flippedColor.flipped, true);
  assert.equal(collapsedColor.severity, 1);

  const lowRgb = parseRgba(lowColor.fillStyle);
  const squashedRgb = parseRgba(squashedColor.fillStyle);
  const flippedRgb = parseRgba(flippedColor.fillStyle);
  assert.ok(squashedRgb[0] >= lowRgb[0], 'higher stretch shifts toward warm yellow/red');
  assert.ok(flippedRgb[0] > 200 && flippedRgb[1] < 80, 'flipped face renders high-alert red');
});

test('Stretch toggle chip defaults off, lazily imports uvStretch, updates legend/readout and draws heatmap on canvas', async testContext => {
  const editorSource = readFileSync(resolve(import.meta.dirname, '../src/studio-uv-editor.js'), 'utf8');
  assert.equal(/^\s*import\s+[^;]*mesh-uv-edit\.js/m.test(editorSource), false, 'studio-uv-editor.js must not statically import mesh-uv-edit.js');
  assert.equal(Object.hasOwn(MESH_EDIT_OPERATIONS, 'uv_stitch'), false, 'uv_stitch stays outside core MESH_EDIT_OPERATIONS');

  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeBoxRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  studio.controller.selectNode('hero');

  const recorder = createRecordingCanvasContext();
  const notices = [];
  let capturedCanvas = null;
  const panel = createUvEditorPanel({
    documentReference: dom.document,
    controller: studio.controller,
    announce: message => notices.push(message),
    builders: createStandaloneBuilders(dom.document, canvas => {
      capturedCanvas = canvas;
      canvas.getContext = () => recorder.context;
    }),
  });
  testContext.after(() => panel.dispose());
  dom.container.append(panel.element);
  panel.sync();

  const stretchChip = byDataset(panel.element, 'uvToggle', 'stretch');
  assert.ok(stretchChip, 'Stretch toggle chip exists');
  assert.equal(stretchChip.getAttribute('aria-pressed'), 'false');
  assert.equal(panel.getToggles().stretch, false);

  const legend = panel.element.querySelector('.crucible-studio-uv-legend');
  assert.equal(legend.hidden, true, 'legend hidden when stretch overlay is off');

  // Load an unflipped stretched mesh first so Stretch reports finite energy > 1.00
  studio.controller.loadRecipe(makeStretchedOnlyBoxRecipe());
  studio.controller.selectNode('stretchedNode');
  panel.sync();

  recorder.calls.length = 0;
  stretchChip.click();
  assert.equal(stretchChip.getAttribute('aria-pressed'), 'true');
  assert.equal(panel.getToggles().stretch, true);

  await dom.settleUntil(() => panel.getStretchReport() !== null);
  assert.ok(capturedCanvas, 'captured 2D canvas');
  assert.equal(legend.hidden, false, 'stretch legend is visible when Stretch toggle is active');

  const finiteStatValues = panel.element.querySelectorAll('.crucible-studio-uv-stat-value').map(element => element.textContent);
  assert.ok(Number.isFinite(Number(finiteStatValues[2])) && Number(finiteStatValues[2]) > 1, 'stretch stat shows finite energy above 1.00');
  const warmFillStyles = recorder.calls.filter(call => call.kind === 'fill').map(call => call.style);
  assert.ok(warmFillStyles.some(style => {
    const rgb = parseRgba(style);
    return rgb && rgb[0] > 180;
  }), 'draws warm yellow/red stretch heatmap triangles on canvas');

  // Now load a box with flipped faces and verify flipped badge, alert state, and red flipped fills
  studio.controller.loadRecipe(makeStretchBoxRecipe());
  studio.controller.selectNode('sampleNode');
  recorder.calls.length = 0;
  panel.sync();

  await dom.settleUntil(() => (panel.getStretchReport()?.flippedCount ?? 0) >= 1);
  const stretchReport = panel.getStretchReport();
  assert.ok(stretchReport.flippedCount >= 1, 'reports flipped face count when Stretch is on');

  const badges = panel.element.querySelectorAll('.crucible-studio-uv-badge').map(element => element.textContent);
  assert.ok(badges.includes(`Flipped: ${stretchReport.flippedCount}`), `expected Flipped badge in ${JSON.stringify(badges)}`);
  const statValues = panel.element.querySelectorAll('.crucible-studio-uv-stat-value').map(element => element.textContent);
  assert.equal(statValues[2], 'Inf', 'flipped mesh shows Inf energy in stretch readout');

  const fillStyles = recorder.calls.filter(call => call.kind === 'fill').map(call => call.style);
  assert.ok(fillStyles.some(style => style.startsWith('rgba(224, 48, 64')), 'draws flipped red triangle fill on canvas');

  // Toggle back off hides legend
  stretchChip.click();
  assert.equal(stretchChip.getAttribute('aria-pressed'), 'false');
  assert.equal(legend.hidden, true);
});

test('findStitchableSeamEdges and buildUvStitchEdits honor selection scope and pinned island guards', () => {
  const strip = makeThreeFaceStripMesh();
  const analysis = analyzeUvLayout(strip);
  assert.equal(analysis.islandCount, 3);

  // Unselected -> returns both seams (between 0-1 and 1-2)
  const allPlan = findStitchableSeamEdges(strip, analysis, new Set(), new Set());
  assert.equal(allPlan.edges.length, 2);
  assert.equal(allPlan.reason, null);

  // Single selected island 0 -> returns only seam between island 0 and 1
  const singlePlan = findStitchableSeamEdges(strip, analysis, new Set([0]), new Set());
  assert.equal(singlePlan.edges.length, 1);

  // Disjoint selection (islands 0 and 2 share no edge) -> empty with clear reason
  const disjointPlan = findStitchableSeamEdges(strip, analysis, new Set([0, 2]), new Set());
  assert.equal(disjointPlan.edges.length, 0);
  assert.match(disjointPlan.reason, /share no stitchable seam edge/);

  // Pinning island 0 blocks seam 0-1 but allows seam 1-2
  const mixedPinPlan = findStitchableSeamEdges(strip, analysis, new Set(), new Set([0]));
  assert.equal(mixedPinPlan.edges.length, 1);
  assert.equal(mixedPinPlan.blockedByPin.length, 1);

  // Pinning island 1 blocks every seam (both 0-1 and 1-2 touch island 1)
  const allBlockedPlan = findStitchableSeamEdges(strip, analysis, new Set(), new Set([1]));
  assert.equal(allBlockedPlan.edges.length, 0);
  assert.equal(allBlockedPlan.blockedByPin.length, 2);
  assert.match(allBlockedPlan.reason, /Pinned islands stay put/);

  assert.throws(() => buildUvStitchEdits(strip, analysis, new Set(), new Set([1])), /Pinned islands stay put/);
  const edits = buildUvStitchEdits(strip, analysis, new Set([0, 1]), new Set());
  assert.equal(edits.length, 1);
  assert.equal(edits[0].op, 'uv_stitch');
  assert.equal(edits[0].edges.edges.length, 1);

  assert.throws(() => buildUvActionEdits('stitch', analysis, new Set(), new Set()), /Mesh has no UVs/, 'missing options.mesh refuses safely');
});

test('Studio UV tab Stitch stitches selected/unpinned islands, undoes/redoes cleanly, and refuses pinned islands', async testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeBoxWithSeamsRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  const notices = [];
  const panel = createUvEditorPanel({
    documentReference: dom.document,
    controller: studio.controller,
    announce: message => notices.push(message),
    builders: createStandaloneBuilders(dom.document),
  });
  testContext.after(() => panel.dispose());
  studio.controller.selectNode('seamBoxNode');
  dom.container.append(panel.element);
  panel.sync();

  const stitchButton = byDataset(panel.element, 'uvAction', 'stitch');
  assert.ok(stitchButton, 'Stitch button renders in UV Editor');
  assert.ok(UV_EDIT_ACTIONS.some(action => action.id === 'stitch'));

  const currentAnalysis = () => {
    const part = studio.controller.scene.parts.find(candidate => candidate.name === 'seamBoxNode');
    return { part, mesh: polygonMeshOf(part.geometry), analysis: analyzeUvLayout(polygonMeshOf(part.geometry)) };
  };

  const initial = currentAnalysis();
  assert.equal(initial.analysis.islandCount, 6, 'smart_box starts with 6 disjoint UV islands');

  // Pin island 5 (leaves zero overlaps after remaining islands stitch, so its center picks cleanly after stitch)
  const pinnedIsland = initial.analysis.islands[5];
  const pinnedFaces = pinnedIsland.faces;
  const cornerStart = initial.mesh.faceOffsets[pinnedFaces[0]] * 2;
  const cornerEnd = initial.mesh.faceOffsets[pinnedFaces[0] + 1] * 2;
  const canvas = panel.element.querySelector('.crucible-studio-uv-canvas');
  const [island0X, island0Y] = uvToCanvas(...pinnedIsland.center, canvas.width, canvas.height);
  dispatch(canvas, 'pointerdown', { button: 0, clientX: island0X, clientY: island0Y });
  byDataset(panel.element, 'uvAction', 'pin').click();
  assert.equal(studio.controller.exportRecipe().nodes[0].properties?.uvPinnedFaces, String(Math.min(...pinnedFaces)));

  // Selecting pinned island 0 alone and clicking Stitch must refuse and leave geometry & UVs untouched
  const uvsBeforePinGuard = new Float32Array(initial.mesh.attributes.corner.uv.data);
  const editCountBefore = studio.controller.exportRecipe().geometries[0].edits.length;
  stitchButton.click();
  assert.equal(studio.controller.exportRecipe().geometries[0].edits.length, editCountBefore, 'refused stitch writes no recipe edit');
  assert.deepEqual(new Float32Array(currentAnalysis().mesh.attributes.corner.uv.data), uvsBeforePinGuard);
  assert.match(notices.at(-1), /Pinned islands stay put/);

  // Deselect island 0 (click empty background) and Stitch: stitches unpinned islands 1..5, keeping pinned island 0 untouched
  const [emptyX, emptyY] = uvToCanvas(0.005, 0.995, canvas.width, canvas.height);
  dispatch(canvas, 'pointerdown', { button: 0, clientX: emptyX, clientY: emptyY });
  const pinnedFaceUvSnapshot = Array.from(initial.mesh.attributes.corner.uv.data.slice(cornerStart, cornerEnd));
  stitchButton.click();
  const afterPartialStitch = currentAnalysis();
  assert.equal(afterPartialStitch.analysis.islandCount, 2, 'stitched the unpinned islands while preserving the pinned island');
  assert.deepEqual(
    Array.from(afterPartialStitch.mesh.attributes.corner.uv.data.slice(cornerStart, cornerEnd)),
    pinnedFaceUvSnapshot,
    'pinned island UVs stay identical when unpinned siblings stitch',
  );
  assert.match(notices.at(-1), /kept pinned islands untouched/);

  // Undo restores all 6 islands; Redo re-stitches to 2 islands
  assert.equal(studio.controller.undo(), true);
  assert.equal(currentAnalysis().analysis.islandCount, 6, 'undo restores 6 islands');
  assert.equal(studio.controller.redo(), true);
  assert.equal(currentAnalysis().analysis.islandCount, 2, 'redo re-applies uv_stitch');
  panel.sync();

  // Unpin the pinned island and Stitch again -> merges remaining seams down to 1 island
  const refreshedPinned = afterPartialStitch.analysis.islands.find(island => island.faces.includes(pinnedFaces[0]));
  const [afterPinnedX, afterPinnedY] = uvToCanvas(...refreshedPinned.center, canvas.width, canvas.height);
  dispatch(canvas, 'pointerdown', { button: 0, clientX: afterPinnedX, clientY: afterPinnedY });
  byDataset(panel.element, 'uvAction', 'unpin').click();
  dispatch(canvas, 'pointerdown', { button: 0, clientX: emptyX, clientY: emptyY });
  stitchButton.click();
  assert.equal(currentAnalysis().analysis.islandCount, 1, 'remaining unpinned seams stitch into 1 island');
  assert.equal(notices.at(-1), 'Applied Stitch');
});

test('mesh-recipe uv_stitch executes deterministically and rejects invalid inputs cleanly', () => {
  const strip = makeThreeFaceStripMesh();
  const noUvStrip = createMeshData({
    positions: strip.positions,
    faceOffsets: strip.faceOffsets,
    cornerVertices: strip.cornerVertices,
  });

  // Edge rule { all: true } stitches both inter-island seams deterministically
  const runA = applyMeshEdits(strip, [{ op: 'uv_stitch', edges: { all: true } }]);
  const runB = applyMeshEdits(strip, [{ op: 'uv_stitch', edges: { all: true } }]);
  assert.equal(runA.results[0].stitched, 2);
  assert.deepEqual(runA.mesh.positions, runB.mesh.positions);
  assert.deepEqual(runA.mesh.attributes.corner.uv.data, runB.mesh.attributes.corner.uv.data);
  assert.equal(analyzeUvLayout(runA.mesh).islandCount, 1);

  // Explicit edge index array works too
  const singleEdgeRun = applyMeshEdits(strip, [{ op: 'uv_stitch', edges: [3] }]);
  assert.equal(singleEdgeRun.results[0].stitched + (singleEdgeRun.results[0].skipped ?? 0), 1);

  // Normalization & execution errors
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch' }]), /edges/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: [] }]), /1 to 65536/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: [-1] }]), /whole edge indices/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: [1.5] }]), /whole edge indices/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: {} }]), /edge rule/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: [0], extraField: true }]), /remove "extraField"/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_stitch', edges: Array.from({ length: 65537 }, () => 0) }]), /65536/);
  assert.throws(() => applyMeshEdits(strip, [{ op: 'uv_stitch', edges: { edges: [[999, 1000]] } }]), /uv_stitch/);
  assert.throws(() => applyMeshEdits(noUvStrip, [{ op: 'uv_stitch', edges: { all: true } }]), /uv_stitch/);
});
