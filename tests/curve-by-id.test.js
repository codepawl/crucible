import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { resolveCurveEdits, resolveMotionCurves } from '../src/curve-by-id.js';
import { splineFrom, splinesOfGeometry } from '../src/modeling.js';
import { sampleSpline } from '../src/modeling-splines.js';

// A curve is a node that draws a `curve` geometry. Each consumer takes it by `curveId` and must match the same points given inline.

const CURVE_POINTS = [[0, 0, 0], [1, 0.5, 0], [2, 0, 0.5], [3, 0.25, 0]];
const MOVED_POINTS = [[0, 0, 0], [1, 0.5, 0], [2, 1.5, 0.5], [3, 0.25, 0]];
const CURVE_NODE_OFFSET = [0, 2, 0];

function curveNodes(translation = [0, 0, 0], extra = {}) {
  return [{ id: 'path', geometry: 'curve-geometry', material: 'paint', translation, ...extra }];
}

function recipe({ points = CURVE_POINTS, closed = false, nodes = [], geometries = [], motion, curveNode = curveNodes() }) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'curve-geometry', type: 'curve', kind: 'poly', points, closed, radius: 0.02 }, { id: 'box', type: 'box', bevel: 0 }, ...geometries],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: [...curveNode, ...nodes],
    ...(motion ? { motion } : {}),
  };
}

const worldPoints = (points, translation) => points.map(point => point.map((value, axis) => value + translation[axis]));
const partMatrix = (scene, name) => scene.parts.find(part => part.name === name).matrix;
const partPosition = (scene, name) => Array.from(mat4.getTranslation(new Float64Array(3), partMatrix(scene, name)));

function assertClose(actual, expected, label = '') {
  expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) <= 1e-6, `${label} ${JSON.stringify(Array.from(actual))} vs ${JSON.stringify(expected)}`));
}

function followScene(constraint, curveOptions) {
  return createAgentScene(recipe({
    ...curveOptions,
    nodes: [{ id: 'rider', geometry: 'box', material: 'paint', scale: [0.1, 0.1, 0.1] }],
    motion: { duration: 1, tracks: [], constraints: [{ type: 'follow_path', node: 'rider', followCurve: true, ...constraint }] },
  }));
}

const FOLLOW_TIMES = [0, 0.25, 0.6, 1];

function sampledMatrices(scene) {
  return FOLLOW_TIMES.map(time => {
    scene.sampleMotion(time);
    return Array.from(partMatrix(scene, 'rider'));
  });
}

test('follow_path from curveId matches inline points, closed or open', () => {
  for (const closed of [false, true]) {
    const byId = sampledMatrices(followScene({ curveId: 'path' }, { closed }));
    const inline = sampledMatrices(followScene({ points: CURVE_POINTS, closed }, { closed }));
    assert.deepEqual(byId, inline, `closed ${closed}`);
  }
});

test('follow_path from curveId lands on hand-worked positions of a moved curve node', () => {
  const scene = followScene({ curveId: 'path' }, { curveNode: curveNodes(CURVE_NODE_OFFSET) });
  scene.sampleMotion(0);
  assertClose(partPosition(scene, 'rider'), [0, 2, 0], 'start');
  scene.sampleMotion(1);
  assertClose(partPosition(scene, 'rider'), [3, 2.25, 0], 'end');
});

test('follow_path respects the curve node scale and parent', () => {
  const curveNode = [
    { id: 'holder', translation: [0, 1, 0], scale: [2, 2, 2] },
    { id: 'path', parent: 'holder', geometry: 'curve-geometry', material: 'paint', translation: [1, 0, 0] },
  ];
  const scene = followScene({ curveId: 'path' }, { curveNode });
  scene.sampleMotion(0);
  assertClose(partPosition(scene, 'rider'), [2, 1, 0], 'start');
  scene.sampleMotion(1);
  assertClose(partPosition(scene, 'rider'), [8, 1.5, 0], 'end');
});

test('moving a curve point moves the follower on the next apply', () => {
  const scene = followScene({ curveId: 'path' });
  scene.sampleMotion(0.6);
  const before = partPosition(scene, 'rider');
  scene.apply([
    { type: 'add-geometry', geometry: { id: 'curve-moved', type: 'curve', kind: 'poly', points: MOVED_POINTS, closed: false, radius: 0.02 } },
    { type: 'set-node', id: 'path', geometry: 'curve-moved' },
  ], { expectedRevision: 0 });
  scene.sampleMotion(0.6);
  const after = partPosition(scene, 'rider');
  assert.ok(Math.abs(after[1] - before[1]) > 0.05, `${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  const inline = followScene({ points: MOVED_POINTS }, { points: MOVED_POINTS });
  inline.sampleMotion(0.6);
  assertClose(after, partPosition(inline, 'rider'), 'same as inline');
});

function splineScene(curveFields, curveOptions) {
  const nodes = [
    { id: 'b0', translation: [0, 0, 0] },
    { id: 'b1', parent: 'b0', translation: [0.5, 0, 0] },
    { id: 'b2', parent: 'b1', translation: [0.5, 0, 0] },
    { id: 'tip', parent: 'b2', translation: [0.5, 0, 0], geometry: 'box', material: 'paint', scale: [0.05, 0.05, 0.05] },
  ];
  return createAgentScene(recipe({ ...curveOptions, nodes, motion: { duration: 1, tracks: [], ik: [{ type: 'spline', chain: ['b0', 'b1', 'b2', 'tip'], stretch: 1, ...curveFields }] } }));
}

test('spline IK from curveId matches inline points, also on a moved curve node and when closed', () => {
  const offset = [0, 3, 0];
  const byId = splineScene({ curveId: 'path' }, { curveNode: curveNodes(offset) });
  const inline = splineScene({ curve: worldPoints(CURVE_POINTS, offset) });
  byId.sampleMotion(0);
  inline.sampleMotion(0);
  assert.deepEqual(Array.from(partMatrix(byId, 'tip')), Array.from(partMatrix(inline, 'tip')));
  const closedById = splineScene({ curveId: 'path' }, { closed: true });
  const closedInline = splineScene({ curve: [...CURVE_POINTS, CURVE_POINTS[0]] });
  closedById.sampleMotion(0);
  closedInline.sampleMotion(0);
  assert.deepEqual(Array.from(partMatrix(closedById, 'tip')), Array.from(partMatrix(closedInline, 'tip')));
});

test('spline IK follows an edited curve', () => {
  const scene = splineScene({ curveId: 'path' });
  scene.sampleMotion(0);
  const before = partPosition(scene, 'tip');
  scene.apply([
    { type: 'add-geometry', geometry: { id: 'curve-moved', type: 'curve', kind: 'poly', points: MOVED_POINTS, closed: false, radius: 0.02 } },
    { type: 'set-node', id: 'path', geometry: 'curve-moved' },
  ], { expectedRevision: 0 });
  scene.sampleMotion(0);
  assert.notDeepEqual(partPosition(scene, 'tip'), before);
});

function deformScene(editFields, { points, curveNode, closed } = {}) {
  return createAgentScene(recipe({
    points, closed, curveNode,
    geometries: [{ id: 'bar', type: 'mesh', base: { type: 'box', subdivisions: 12 }, edits: [{ op: 'curve', axis: 'x', ...editFields }] }],
    nodes: [{ id: 'bar-node', geometry: 'bar', material: 'paint' }],
  }));
}

const barPositions = scene => Array.from(scene.parts.find(part => part.name === 'bar-node').geometry.positions);

test('the curve deform modifier from curveId matches inline path', () => {
  assert.deepEqual(barPositions(deformScene({ curveId: 'path' })), barPositions(deformScene({ path: CURVE_POINTS })));
});

test('the curve deform modifier respects the curve node transform, relative to the mesh node', () => {
  const byId = deformScene({ curveId: 'path' }, { curveNode: curveNodes([0, 2, 0]) });
  const inline = deformScene({ path: worldPoints(CURVE_POINTS, [0, 2, 0]) });
  assert.deepEqual(barPositions(byId), barPositions(inline));
});

test('the curve deform modifier follows an edited curve', () => {
  const scene = deformScene({ curveId: 'path' });
  const before = barPositions(scene);
  scene.apply([
    { type: 'add-geometry', geometry: { id: 'curve-moved', type: 'curve', kind: 'poly', points: MOVED_POINTS, closed: false, radius: 0.02 } },
    { type: 'set-node', id: 'path', geometry: 'curve-moved' },
  ], { expectedRevision: 0 });
  const after = barPositions(scene);
  assert.notDeepEqual(after, before);
  assert.deepEqual(after, barPositions(deformScene({ path: MOVED_POINTS })));
});

test('an unknown id, a non-curve id and both forms at once say what to pass', () => {
  assert.throws(() => followScene({ curveId: 'nope' }), /curveId.*"nope".*node that draws a curve geometry/s);
  assert.throws(() => followScene({ curveId: 'rider' }), /curveId.*"rider" draws a box geometry/s);
  assert.throws(() => followScene({ curveId: 'path', points: CURVE_POINTS }), /one of curveId \(a curve node\) or points \(the points\), not both/);
  assert.throws(() => followScene({ curveId: 'path', closed: true }), /closed comes from the curve/);
  assert.throws(() => splineScene({ curveId: 'nope' }), /curveId.*"nope"/s);
  assert.throws(() => splineScene({ curveId: 'path', curve: CURVE_POINTS }), /one of curveId \(a curve node\) or curve \(the points\), not both/);
  assert.throws(() => deformScene({ curveId: 'nope' }), /curveId.*"nope"/s);
  assert.throws(() => deformScene({ curveId: 'bar-node' }), /"bar-node" draws a mesh geometry/);
  assert.throws(() => deformScene({ curveId: 'path', path: CURVE_POINTS }), /one of curveId \(a curve node\) or path \(the points\), not both/);
});

test('a curve with several splines is refused with a way out', () => {
  const curveNode = curveNodes();
  assert.throws(() => createAgentScene({
    ...recipe({ curveNode, nodes: [{ id: 'rider', geometry: 'box', material: 'paint' }], motion: { duration: 1, tracks: [], constraints: [{ type: 'follow_path', node: 'rider', curveId: 'path' }] } }),
    geometries: [{ id: 'curve-geometry', type: 'curve', splines: [{ points: CURVE_POINTS }, { points: MOVED_POINTS }], radius: 0.02 }, { id: 'box', type: 'box', bevel: 0 }],
  }), /curve with one spline/);
});

// A drawn curve is a cubic Bezier through its knots; the path a consumer follows is that curve, not the polyline of its knots.
const HANDLE_KNOTS = [
  { position: [0, 0, 0], handleIn: [-1, 0, 0], handleOut: [3, 4, 0] },
  { position: [4, 0, 0], handleIn: [1, -4, 0], handleOut: [7, 4, 0] },
  { position: [8, 0, 0], handleIn: [5, -4, 0], handleOut: [9, 0, 0] },
];
const HANDLE_TOLERANCE = 0.05;

function drawnCurve(points, closed) {
  const geometry = recipe({ points, closed }).geometries[0];
  const { splines } = splinesOfGeometry({ ...geometry, kind: 'bezier' });
  return sampleSpline(splineFrom(splines[0], 'curve'), 64).points;
}

function distanceToPolyline(point, polyline) {
  return Math.min(...polyline.map(sample => Math.hypot(point[0] - sample[0], point[1] - sample[1], point[2] - sample[2])));
}

function farthestFrom(points, polyline) {
  return Math.max(...points.map(point => distanceToPolyline(point, polyline)));
}

function bezierRecipe(points, closed = false, extra = {}) {
  const model = recipe({ points, closed, ...extra });
  model.geometries[0].kind = 'bezier';
  return model;
}

test('each consumer path stays on the curve as drawn, handles included', () => {
  const drawn = drawnCurve(HANDLE_KNOTS, false);
  const motion = { constraints: [{ type: 'follow_path', node: 'rider', curveId: 'path' }], ik: [{ type: 'spline', chain: ['b0', 'tip'], curveId: 'path' }] };
  const model = bezierRecipe(HANDLE_KNOTS);
  const resolved = resolveMotionCurves(motion, model);
  const modifier = resolveCurveEdits([{ op: 'curve', curveId: 'path', axis: 'x' }], model, 'bar')[0].path;
  const deviations = [farthestFrom(resolved.constraints[0].points, drawn), farthestFrom(resolved.ik[0].curve, drawn), farthestFrom(modifier, drawn)];
  const worst = Math.max(...deviations);
  assert.ok(worst < HANDLE_TOLERANCE, `measured maximum ${worst}`);
  const scene = createAgentScene({
    ...bezierRecipe(HANDLE_KNOTS),
    nodes: [...bezierRecipe(HANDLE_KNOTS).nodes, { id: 'rider', geometry: 'box', material: 'paint', scale: [0.1, 0.1, 0.1] }],
    motion: { duration: 1, tracks: [], constraints: [{ type: 'follow_path', node: 'rider', curveId: 'path' }] },
  });
  let ridden = 0;
  for (const time of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    scene.sampleMotion(time);
    ridden = Math.max(ridden, distanceToPolyline(partPosition(scene, 'rider'), drawn));
  }
  assert.ok(ridden < HANDLE_TOLERANCE, `the follower sat ${ridden} from the curve`);
});

test('a closed curve with handles keeps the path on the curve and closes it', () => {
  const closedKnots = [
    { position: [0, 0, 0], handleIn: [-2, -2, 0], handleOut: [2, 2, 0] },
    { position: [4, 0, 0], handleIn: [2, -2, 0], handleOut: [6, 2, 0] },
    { position: [2, -4, 0], handleIn: [5, -4, 0], handleOut: [-1, -4, 0] },
  ];
  const samples = drawnCurve(closedKnots, true);
  const drawn = [...samples, samples[0]];
  const resolved = resolveMotionCurves({ constraints: [{ type: 'follow_path', node: 'rider', curveId: 'path' }] }, bezierRecipe(closedKnots, true));
  assert.equal(resolved.constraints[0].closed, true);
  assert.ok(farthestFrom(resolved.constraints[0].points, drawn) < HANDLE_TOLERANCE);
});

test('a curve with many knots is thinned evenly to the cap and never refused', () => {
  const knots = Array.from({ length: 200 }, (_, index) => [index * 0.1, Math.sin(index * 0.3), 0]);
  const path = resolveCurveEdits([{ op: 'curve', curveId: 'path', axis: 'x' }], bezierRecipe(knots), 'bar')[0].path;
  assert.equal(path.length, 64);
  assert.deepEqual(path[0], knots[0]);
  const closedPath = resolveMotionCurves({ constraints: [{ type: 'follow_path', node: 'rider', curveId: 'path' }] }, bezierRecipe(knots, true)).constraints[0].points;
  assert.equal(closedPath.length, 63);
});

test('curveId longer than 128 characters says so', () => {
  assert.throws(() => followScene({ curveId: 'a'.repeat(129) }), /at most 128 characters/);
});
