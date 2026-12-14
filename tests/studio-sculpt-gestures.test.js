import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { sculptMesh } from '../src/mesh-sculpt.js';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import {
  MAX_LASSO_POINTS,
  clipPolygonToRectangle,
  createLassoRecorder,
  facesInGesture,
  gestureTest,
  isFrontFacing,
  pointInBox,
  pointInPolygon,
  selectIndicesFromProjected,
  sideOfLine,
} from '../src/studio-sculpt-gestures.js';
import { CAMERA_STILL_MS, createMaskOverlay, maskOverlayPath, maskedFacesOf } from '../src/studio-sculpt-overlay.js';
import { byDataset, installStudioDom } from './support/studio-dom.mjs';

test('pointInBox includes its edges and rejects outside points', () => {
  const box = { left: 10, right: 20, top: 5, bottom: 15 };
  assert.equal(pointInBox({ x: 10, y: 5 }, box), true);
  assert.equal(pointInBox({ x: 15, y: 10 }, box), true);
  assert.equal(pointInBox({ x: 20.01, y: 10 }, box), false);
  assert.equal(pointInBox({ x: 15, y: 4.99 }, box), false);
});

test('pointInPolygon closes the lasso by itself and handles a concave shape', () => {
  const triangle = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
  assert.equal(pointInPolygon({ x: 2, y: 2 }, triangle), true);
  assert.equal(pointInPolygon({ x: 8, y: 8 }, triangle), false);
  const arrow = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 4 }, { x: 0, y: 10 }];
  assert.equal(pointInPolygon({ x: 5, y: 8 }, arrow), false, 'the notch is outside');
  assert.equal(pointInPolygon({ x: 5, y: 2 }, arrow), true);
});

test('sideOfLine is positive on the left of the drag direction as the screen shows it', () => {
  const start = { x: 0, y: 0 };
  const end = { x: 10, y: 0 };
  assert.ok(sideOfLine({ x: 5, y: -3 }, start, end) > 0, 'dragging right, the left is up the screen');
  assert.ok(sideOfLine({ x: 5, y: 3 }, start, end) < 0);
  assert.equal(sideOfLine({ x: 5, y: 0 }, start, end), 0);
  assert.ok(sideOfLine({ x: 3, y: 5 }, { x: 0, y: 0 }, { x: 0, y: 10 }) > 0, 'dragging down, the left is toward +x');
});

test('isFrontFacing uses the eye for a perspective camera and the look direction for an orthographic one', () => {
  assert.equal(isFrontFacing([0, 1, 0], [0, 0, 0], { eye: [0, 5, 0] }), true);
  assert.equal(isFrontFacing([0, 1, 0], [0, 0, 0], { eye: [0, -5, 0] }), false);
  assert.equal(isFrontFacing([0, 1, 0], [0, 0, 0], { direction: [0, -1, 0] }), true);
  assert.equal(isFrontFacing([0, 1, 0], [0, 0, 0], { direction: [0, 1, 0] }), false);
});

test('gestureTest returns null for a gesture without area and bounds the lasso', () => {
  assert.equal(gestureTest('box', [{ x: 5, y: 5 }, { x: 5, y: 5 }]), null);
  assert.equal(gestureTest('box', [{ x: 5, y: 5 }, { x: 40, y: 6 }]), null, 'thinner than two pixels');
  assert.equal(gestureTest('lasso', [{ x: 0, y: 0 }, { x: 10, y: 10 }]), null);
  assert.equal(gestureTest('lasso', [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }]), null, 'a straight lasso has no area');
  assert.equal(gestureTest('line', [{ x: 3, y: 3 }, { x: 3.5, y: 3 }]), null);
  assert.equal(gestureTest('off', []), null);
  const closeBy = createLassoRecorder();
  closeBy.add({ x: 0, y: 0 });
  assert.equal(closeBy.add({ x: 1, y: 1 }), false, 'points closer than the spacing are dropped');
});

test('selectIndicesFromProjected keeps indices the test accepts, skips unprojectable ones and back faces', () => {
  const positions = Float64Array.from([1, 1, 50, 50, Number.NaN, Number.NaN, 2, 2]);
  const inside = (x, y) => x < 10 && y < 10;
  assert.deepEqual([...selectIndicesFromProjected(positions, inside)], [0, 3]);
  assert.deepEqual([...selectIndicesFromProjected(positions, inside, Uint8Array.from([1, 1, 1, 0]))], [0]);
});

const GRID_SEGMENTS = 8;
const GRID_CAMERA = { eye: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function gridRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'grid', segments: GRID_SEGMENTS } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: GRID_CAMERA,
  };
}

function mountGrid() {
  const controller = createStudioController({ scene: createAgentScene(gridRecipe()), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const messages = [];
  const sculptMode = createSculptMode({
    controller,
    announce: message => messages.push(message),
    getRenderer: () => ({}),
    updatePart: () => {},
  });
  sculptMode.enter('hero');
  return { controller, sculptMode, messages };
}

function meshOf(controller) {
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  return meshEditSourceOf(part.geometry).mesh;
}

function projectedVertices(controller) {
  const mesh = meshOf(controller);
  const project = controller.worldPointProjector();
  const points = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    points.push(project([mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]]));
  }
  return points;
}

function dragBox(sculptMode, from, to) {
  assert.equal(sculptMode.beginStroke(from.x, from.y), true);
  sculptMode.moveStroke(to.x, to.y);
  return sculptMode.endStroke();
}

test('a box Mask gesture over half a grid masks exactly those vertices and one undo restores the previous mask', () => {
  const { controller, sculptMode } = mountGrid();
  sculptMode.gestures.setShape('box');
  sculptMode.gestures.setAction('mask');
  const points = projectedVertices(controller);
  const columns = [...new Set(points.map(point => Math.round(point.x * 100) / 100))].sort((first, second) => first - second);
  assert.equal(columns.length, GRID_SEGMENTS + 1);
  const edge = columns[4];
  const vertical = { top: Math.min(...points.map(point => point.y)) - 20, bottom: Math.max(...points.map(point => point.y)) + 20 };
  const editsBefore = controller.exportRecipe().geometries[0].edits?.length ?? 0;
  assert.equal(dragBox(sculptMode, { x: columns[0] - 20, y: vertical.top }, { x: edge, y: vertical.bottom }), true);
  const mask = meshOf(controller).attributes.point.mask.data;
  const expected = points.map(point => point.x <= columns[4] + 0.01);
  assert.equal(expected.filter(Boolean).length, (GRID_SEGMENTS / 2 + 1) * (GRID_SEGMENTS + 1));
  for (let vertex = 0; vertex < points.length; vertex++) assert.equal(mask[vertex] === 1, expected[vertex], `vertex ${vertex}`);
  const edits = controller.exportRecipe().geometries[0].edits;
  assert.equal(edits.length, editsBefore + 1, 'one gesture is one stored edit');
  assert.equal(edits.at(-1).op, 'sculpt');
  assert.equal(controller.undo(), true);
  assert.equal(meshOf(controller).attributes.point.mask?.data.some(value => value > 0) ?? false, false, 'undo restores the empty mask');
});

test('a zero-area gesture and Escape change nothing; a face set gesture takes only the faces inside', () => {
  const { controller, sculptMode, messages } = mountGrid();
  sculptMode.gestures.setShape('box');
  const points = projectedVertices(controller);
  const centre = points[Math.floor(points.length / 2)];
  assert.equal(dragBox(sculptMode, { x: centre.x, y: centre.y }, { x: centre.x, y: centre.y }), false);
  sculptMode.beginStroke(centre.x - 30, centre.y - 30);
  sculptMode.moveStroke(centre.x + 30, centre.y + 30);
  assert.equal(sculptMode.gestures.dragging, true);
  assert.equal(sculptMode.cancelStroke(), true);
  assert.equal(sculptMode.gestures.dragging, false);
  assert.equal(sculptMode.endStroke(), false);
  assert.equal(controller.exportRecipe().geometries[0].edits, undefined, 'nothing was stored');

  sculptMode.gestures.setAction('faceSet');
  sculptMode.setActiveFaceSet(3);
  assert.equal(dragBox(sculptMode, { x: centre.x - 20, y: centre.y - 20 }, { x: centre.x + 20, y: centre.y + 20 }), true);
  const faceSets = meshOf(controller).attributes.face.face_set.data;
  const marked = [...faceSets].filter(value => value === 3).length;
  assert.ok(marked > 0 && marked < faceSets.length / 2, `${marked} faces of ${faceSets.length}`);
  const stored = controller.exportRecipe().geometries[0].edits.at(-1).select.faces;
  const inSet = [];
  faceSets.forEach((value, face) => { if (value === 3) inSet.push(face); });
  assert.deepEqual(inSet, stored, 'the set holds exactly the chosen faces, with no ring of neighbours');
  assert.ok(messages.some(message => message.startsWith('Put in face set 3')));
});

test('a line Mask gesture masks the left of the drag; Hide and Show are not offered', () => {
  const { controller, sculptMode } = mountGrid();
  sculptMode.gestures.setShape('line');
  sculptMode.gestures.setAction('mask');
  assert.throws(() => sculptMode.gestures.setAction('hide'), /mask|clearMask|faceSet/);
  assert.throws(() => sculptMode.gestures.setAction('show'), /mask|clearMask|faceSet/);
  const points = projectedVertices(controller);
  const centreX = projectedVertices(controller)[40].x;
  const top = Math.min(...points.map(point => point.y)) - 10;
  const bottom = Math.max(...points.map(point => point.y)) + 10;
  assert.equal(sculptMode.beginStroke(centreX, bottom), true);
  sculptMode.moveStroke(centreX, top);
  assert.equal(sculptMode.endStroke(), true);
  const mask = meshOf(controller).attributes.point.mask.data;
  points.forEach((point, vertex) => {
    if (point.x < centreX - 0.5) assert.equal(mask[vertex], 1, 'left of an upward drag is the left of the screen');
    if (point.x > centreX + 0.5) assert.equal(mask[vertex], 0);
  });
});

function maskedFaceList(controller) {
  return [...maskedFacesOf(meshOf(controller))];
}

test('the mask picture comes from the stored mask: it follows undo, redo and reload and never changes the scene geometry or material', () => {
  const { controller, sculptMode } = mountGrid();
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  const geometryBefore = [Float32Array.from(part.geometry.positions), Float32Array.from(part.geometry.normals)];
  const materialBefore = JSON.stringify(controller.exportRecipe().materials);
  assert.deepEqual(maskedFaceList(controller), [], 'no mask, nothing to draw');
  sculptMode.gestures.setShape('box');
  const points = projectedVertices(controller);
  const columns = [...new Set(points.map(point => Math.round(point.x * 100) / 100))].sort((first, second) => first - second);
  dragBox(sculptMode, { x: columns[0] - 20, y: -1000 }, { x: columns[4], y: 5000 });
  const stored = controller.exportRecipe().geometries[0].edits.at(-1).select.faces;
  assert.deepEqual(maskedFaceList(controller), stored, 'the tinted faces are the stored faces');
  const project = controller.worldPointProjector();
  const matrix = controller.scene.parts.find(candidate => candidate.name === 'hero').matrix;
  const path = maskOverlayPath(meshOf(controller), maskedFacesOf(meshOf(controller)), matrix, project);
  assert.equal(path.split('M').length - 1, stored.length, 'one polygon per masked front face');
  const recipe = controller.exportRecipe();
  assert.equal(controller.undo(), true);
  assert.deepEqual(maskedFaceList(controller), [], 'undo clears the picture');
  assert.equal(controller.redo(), true);
  assert.deepEqual(maskedFaceList(controller), stored, 'redo brings it back');
  const reloaded = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  assert.deepEqual(maskedFaceList(reloaded), stored, 'a reload shows the same faces');
  const afterPart = controller.scene.parts.find(candidate => candidate.name === 'hero');
  assert.deepEqual(Float32Array.from(afterPart.geometry.positions), geometryBefore[0], 'a mask moves no vertex');
  assert.deepEqual(Float32Array.from(afterPart.geometry.normals), geometryBefore[1]);
  assert.equal(JSON.stringify(controller.exportRecipe().materials), materialBefore, 'a mask changes no material');
});

test('Front faces only skips faces turned away from the camera', () => {
  const { controller, sculptMode } = mountGrid();
  const mesh = meshOf(controller);
  const project = controller.worldPointProjector();
  const matrix = controller.scene.parts.find(part => part.name === 'hero').matrix;
  const everything = () => true;
  const fromAbove = { eye: [0, 0, 6] };
  const fromBelow = { eye: [0, 0, -6] };
  const seenFromAbove = facesInGesture(mesh, { matrix, project, viewer: fromAbove, test: everything, frontOnly: true }).length;
  const seenFromBelow = facesInGesture(mesh, { matrix, project, viewer: fromBelow, test: everything, frontOnly: true }).length;
  const all = facesInGesture(mesh, { matrix, project, viewer: fromBelow, test: everything, frontOnly: false }).length;
  assert.equal(all, mesh.faceCount);
  assert.equal(seenFromAbove + seenFromBelow, mesh.faceCount, 'every face of a flat grid faces exactly one side');
  assert.ok(sculptMode.gestures.frontOnly, 'the default is on');
});

test('the sculpt bar lists the Gesture controls and they reach the gesture state', () => {
  const { sculptMode } = mountGrid();
  const dom = installStudioDom();
  const bar = createSculptBar({ documentReference: dom.document, sculptMode });
  dom.uninstall();
  const shape = byDataset(bar.element, 'sculptGestureShape', 'true');
  assert.ok(shape, 'a Gesture control is in the bar');
  assert.equal(shape.getAttribute('aria-label'), 'Sculpt gesture shape');
  assert.throws(() => sculptMode.gestures.setShape('circle'), /box|lasso/);
});

test('a long lasso keeps the whole shape: it thins at the cap and the end of the drag stays inside', () => {
  const radius = 175;
  const recorder = createLassoRecorder();
  const samples = Math.round(2 * Math.PI * radius);
  for (let index = 0; index <= samples; index++) {
    const angle = (index / samples) * 2 * Math.PI * 0.995;
    recorder.add({ x: 400 + radius * Math.cos(angle), y: 300 + radius * Math.sin(angle) });
  }
  const points = recorder.points();
  assert.ok(points.length <= MAX_LASSO_POINTS + 1, `${points.length} points`);
  const test = gestureTest('lasso', points);
  const nearEnd = { x: 400 + radius * 0.9 * Math.cos(2 * Math.PI * 0.97), y: 300 + radius * 0.9 * Math.sin(2 * Math.PI * 0.97) };
  assert.equal(test(nearEnd.x, nearEnd.y), true, 'a point near the end of the drag is inside');
  assert.equal(test(400, 300), true);
  assert.equal(test(400 + radius * 1.2, 300), false);
});

test('clipPolygonToRectangle keeps a half plane inside the viewport', () => {
  const clipped = clipPolygonToRectangle([[-4000, -4000], [4000, -4000], [4000, 100], [-4000, 100]], 800, 600);
  const xs = clipped.map(point => point[0]);
  const ys = clipped.map(point => point[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [0, 800, 0, 100]);
});

test('a face set stroke with a face rule sets exactly the selected faces, not the faces touching their vertices', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'grid', segments: 10 } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: GRID_CAMERA,
  });
  const mesh = meshEditSourceOf(scene.parts[0].geometry).mesh;
  const stroke = { type: 'faceSet', center: [0, 0, 0], radius: 10, strength: 3, falloff: 'constant' };
  const result = sculptMesh(mesh, { select: { faces: [44, 45, 54] }, strokes: [stroke] }).mesh;
  const painted = [];
  result.attributes.face.face_set.data.forEach((value, face) => { if (value === 3) painted.push(face); });
  assert.deepEqual(painted, [44, 45, 54]);
});

test('the mask picture is hidden while the camera moves and comes back once it has been still', () => {
  const { controller, sculptMode } = mountGrid();
  sculptMode.gestures.setShape('box');
  dragBox(sculptMode, { x: -1000, y: -1000 }, { x: 5000, y: 5000 });
  const mesh = meshOf(controller);
  const matrix = controller.scene.parts[0].matrix;
  let clock = 1000;
  const timers = [];
  let wakes = 0;
  const overlay = createMaskOverlay({ now: () => clock, setTimer: callback => timers.push(callback) - 1, clearTimer: () => {} });
  overlay.setWake(() => { wakes += 1; });
  const drawn = [];
  const documentReference = { createElementNS: () => ({ setAttribute() {} }) };
  const svg = { append: element => drawn.push(element) };
  const draw = project => overlay.draw(documentReference, svg, { mesh, worldMatrix: matrix, project });
  const still = controller.worldPointProjector();
  draw(still);
  assert.equal(drawn.length, 1, 'a new mesh draws at once');
  const shifted = point => { const result = still(point); return { ...result, x: result.x + 40 }; };
  draw(shifted);
  assert.equal(drawn.length, 1, 'while the camera moves nothing is drawn');
  assert.equal(timers.length, 1, 'one wake is scheduled');
  clock += CAMERA_STILL_MS + 20;
  draw(shifted);
  assert.equal(drawn.length, 2, 'it comes back when the camera has been still');
});
