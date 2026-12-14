import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import {
  applyHandleDragToTracks,
  applyHandleTypeToTracks,
  collectGraphCurves,
  computeHandleSpan,
  computeMultiCurveValueBounds,
  effectiveKeyTangents,
  sampleMultiCurve,
  slopeFromHandleDrag,
  tangentHandlePosition,
} from '../src/studio-timeline-graph.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeMultiTrackRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0.04 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [
      { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0], scale: [1, 1, 1] },
      { id: 'ally', geometry: 'cube', material: 'paint', translation: [2, 0.5, 0], scale: [1, 1, 1] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    motion: {
      duration: 4,
      loop: true,
      tracks: [
        {
          kind: 'node',
          id: 'hero',
          property: 'translation',
          interpolation: 'LINEAR',
          keyframes: [
            { time: 0, value: [0, 0, 0] },
            { time: 2, value: [2, 3, -1] },
            { time: 4, value: [4, 1, 0] },
          ],
        },
        {
          kind: 'node',
          id: 'hero',
          property: 'scale',
          interpolation: 'LINEAR',
          keyframes: [
            { time: 0, value: [1, 1, 1] },
            { time: 2, value: [1.5, 2, 1] },
            { time: 4, value: [1, 1, 1] },
          ],
        },
        {
          kind: 'node',
          id: 'ally',
          property: 'translation',
          interpolation: 'LINEAR',
          keyframes: [
            { time: 0, value: [2, 0, 0] },
            { time: 4, value: [2, 2, 0] },
          ],
        },
      ],
    },
  };
}

function mountGraphStudio(testContext) {
  const dom = installStudioDom();
  dom.container.clientWidth = 960;
  const studio = createStudio(dom.container, { recipe: makeMultiTrackRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const controller = studio.controller;
  controller.selectNode('hero');
  const dock = root.querySelector('.crucible-studio-timeline-dock');
  return { dom, studio, controller, root, dock };
}

test('collectGraphCurves flattens multiple tracks and axes and skips visibility tracks (#4164)', () => {
  const tracks = [
    ...makeMultiTrackRecipe().motion.tracks,
    {
      kind: 'node',
      id: 'hero',
      property: 'visible',
      interpolation: 'STEP',
      keyframes: [{ time: 0, value: 1 }, { time: 2, value: 0 }],
    },
  ];
  const entries = tracks.map(track => ({ kind: track.kind, id: track.id, property: track.property, keys: track.keyframes }));
  const curves = collectGraphCurves(entries, tracks, { scope: 'all' });
  assert.equal(curves.length, 9, '3 tracks x 3 axes, excluding visible');
  assert.ok(curves.every(curve => curve.visible));
  assert.equal(curves[0].label, 'hero Position X');
  assert.equal(curves[3].label, 'hero Scale X');
  assert.equal(curves[6].label, 'ally Position X');

  const bounds = computeMultiCurveValueBounds(curves, 4);
  assert.ok(bounds.valueMin < -1 && bounds.valueMax > 4);
});

test('applyHandleTypeToTracks and applyHandleDragToTracks convert to CUBICSPLINE and keep aligned vs free rules (#4164)', () => {
  const tracks = [
    {
      kind: 'node',
      id: 'hero',
      property: 'translation',
      interpolation: 'LINEAR',
      keyframes: [
        { time: 0, value: [0, 0, 0], easing: 'easeInOutCubic' },
        { time: 2, value: [2, 3, 0] },
        { time: 4, value: [4, 0, 0] },
      ],
    },
  ];
  const target = { kind: 'node', id: 'hero', property: 'translation' };
  const handleState = new Map();

  const aligned = applyHandleTypeToTracks(tracks, target, 2, 'aligned', handleState);
  assert.equal(aligned.tracks[0].interpolation, 'CUBICSPLINE');
  assert.equal(aligned.tracks[0].keyframes[0].easing, undefined, 'easing stripped before CUBICSPLINE');
  assert.equal(aligned.tracks[0].keyframes[1].handleType, undefined, 'handleType stripped for recipe schema');
  assert.equal(handleState.get('node:hero:translation@20000'), 'aligned');

  // Dragging out handle on aligned key moves both inTangent and outTangent together on the edited axis.
  const draggedAligned = applyHandleDragToTracks(aligned.tracks, target, 2, 1, 'out', 2.5, handleState);
  assert.equal(draggedAligned.tracks[0].keyframes[1].outTangent[1], 2.5);
  assert.equal(draggedAligned.tracks[0].keyframes[1].inTangent[1], 2.5);

  // Switching to free lets out handle move without changing inTangent.
  const freed = applyHandleTypeToTracks(draggedAligned.tracks, target, 2, 'free', handleState);
  const draggedFree = applyHandleDragToTracks(freed.tracks, target, 2, 1, 'out', -1.25, handleState);
  assert.equal(draggedFree.tracks[0].keyframes[1].outTangent[1], -1.25);
  assert.equal(draggedFree.tracks[0].keyframes[1].inTangent[1], 2.5);

  // Sampled cubic spline curves respond to the edited tangent slopes.
  const samples = sampleMultiCurve(draggedFree.tracks[0], 1, 0, 4, 40);
  assert.equal(samples.length, 41);
  assert.ok(samples.every(point => Number.isFinite(point.value)));
});

test('effectiveKeyTangents, tangentHandlePosition and slopeFromHandleDrag round-trip accurately (#4164)', () => {
  const track = makeMultiTrackRecipe().motion.tracks[0];
  const tangents = effectiveKeyTangents(track, 1, 1);
  assert.equal(tangents.inSlope, 1.5);
  assert.equal(tangents.outSlope, -1);

  const span = computeHandleSpan(track.keyframes, 1, 4, 'out');
  const pos = tangentHandlePosition({ keyTime: 2, keyValue: 3, slope: -1, side: 'out', handleSpan: span });
  const recovered = slopeFromHandleDrag({ keyTime: 2, keyValue: 3, pointerTime: pos.time, pointerValue: pos.value, side: 'out' });
  assert.ok(Math.abs(recovered - (-1)) < 1e-3);
});

test('Studio timeline Graph button switches to multi-curve view, toggles curves and edits handles with single undo steps (#4164)', testContext => {
  const { root, dock, controller } = mountGraphStudio(testContext);
  const graphToggle = byLabel(dock, 'Graph view');
  assert.ok(graphToggle, 'ruler corner has a Graph toggle button');
  assert.equal(graphToggle.getAttribute('aria-pressed'), 'false');

  // Switch into Graph mode
  dispatch(graphToggle, 'click');
  assert.equal(graphToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(dock.dataset.viewMode, 'graph');
  assert.equal(root.querySelector('.crucible-studio-keyrows').hidden, true);
  const graphView = dock.querySelector('.crucible-studio-graph-view');
  assert.equal(graphView.hidden, false);

  // Selected node ("hero") has Position X/Y/Z and Scale X/Y/Z -> 6 simultaneous curves plotted
  const initialCurves = graphView.querySelectorAll('.crucible-studio-graph-curve');
  assert.equal(initialCurves.length, 6, 'all 6 curves of Position and Scale plot together');

  // Toggling a channel hides its curve without hiding the others
  const channelButtons = graphView.querySelectorAll('.crucible-studio-graph-channel');
  assert.equal(channelButtons.length, 6);
  dispatch(channelButtons[0], 'click');
  assert.equal(graphView.querySelectorAll('.crucible-studio-graph-curve').length, 5);

  // Alt+click solos a curve; Alt+click again restores all curves
  dispatch(channelButtons[1], 'click', { altKey: true });
  assert.equal(graphView.querySelectorAll('.crucible-studio-graph-curve').length, 1);
  dispatch(graphView.querySelectorAll('.crucible-studio-graph-channel')[1], 'click', { altKey: true });
  assert.equal(graphView.querySelectorAll('.crucible-studio-graph-curve').length, 6);

  // Click the middle keyframe on Position Y (time = 2) -> reveals both in and out Bezier handles + handle bar
  const midKey = graphView.querySelectorAll('.crucible-studio-graph-key').find(
    dot => dot.getAttribute('data-curve-id') === 'node:hero:translation:1' && Number(dot.getAttribute('data-time')) === 2,
  );
  assert.ok(midKey, 'middle Position Y key dot exists');
  dispatch(midKey, 'pointerdown', { button: 0, clientX: 320, clientY: 50, pointerId: 1 });
  dispatch(graphView.querySelector('.crucible-studio-graph-svg'), 'pointerup', { button: 0, clientX: 320, clientY: 50, pointerId: 1 });

  const handles = graphView.querySelectorAll('.crucible-studio-graph-handle');
  assert.equal(handles.length, 2, 'middle key shows both incoming and outgoing Bezier handles');
  const handleBar = dock.querySelector('.crucible-studio-graph-bar');
  assert.equal(handleBar.hidden, false, 'handle editor bar opens for selected graph key');

  // Change handle type via dropdown -> converts track to CUBICSPLINE in one undo step
  const handleSelect = byLabel(handleBar, 'Key handle type');
  handleSelect.value = 'aligned';
  dispatch(handleSelect, 'change');
  let track = controller.exportRecipe().motion.tracks.find(candidate => candidate.id === 'hero' && candidate.property === 'translation');
  assert.equal(track.interpolation, 'CUBICSPLINE');
  assert.ok(Array.isArray(track.keyframes[1].outTangent));

  // Drag the outgoing Bezier handle upward -> updates both aligned tangents in one undo step
  const outHandle = graphView.querySelectorAll('.crucible-studio-graph-handle').find(dot => dot.getAttribute('data-side') === 'out');
  assert.ok(outHandle);
  const svg = graphView.querySelector('.crucible-studio-graph-svg');
  const beforeOutSlope = track.keyframes[1].outTangent[1];
  dispatch(outHandle, 'pointerdown', { button: 0, clientX: 360, clientY: 60, pointerId: 2 });
  dispatch(svg, 'pointermove', { button: 0, clientX: 390, clientY: 16, pointerId: 2 });
  dispatch(svg, 'pointerup', { button: 0, clientX: 390, clientY: 16, pointerId: 2 });

  track = controller.exportRecipe().motion.tracks.find(candidate => candidate.id === 'hero' && candidate.property === 'translation');
  assert.notEqual(track.keyframes[1].outTangent[1], beforeOutSlope, 'dragging handle updates spline tangent');
  assert.equal(track.keyframes[1].inTangent[1], track.keyframes[1].outTangent[1], 'aligned handle updates both sides together');

  // Single undo reverts the handle drag cleanly
  controller.undo();
  track = controller.exportRecipe().motion.tracks.find(candidate => candidate.id === 'hero' && candidate.property === 'translation');
  assert.equal(track.keyframes[1].outTangent[1], beforeOutSlope);

  // Switch back to dope-sheet rows
  dispatch(graphToggle, 'click');
  assert.equal(graphToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(dock.dataset.viewMode, 'rows');
  assert.equal(graphView.hidden, true);
  assert.equal(root.querySelector('.crucible-studio-keyrows').hidden, false);
});
