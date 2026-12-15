import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { box, sphere } from '../src/geometry.js';
import { resolveFocusNodeIds, solveNextBestView } from '../src/agent-nbv.js';
import { NBV_CAPABILITIES } from '../src/agent-nbv-notes.js';
import { createSceneBvhCache } from '../src/scene-bvh-cache.js';

function matrixAt(translation = [0, 0, 0], scale = [1, 1, 1]) {
  return mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], translation, scale);
}

function makePart(name, translation, scale, options = {}) {
  return {
    name,
    ...(options.group ? { group: options.group } : {}),
    geometry: options.geometry ?? box(0, 1),
    matrix: options.matrix ?? matrixAt(translation, scale),
    material: { color: [0.6, 0.6, 0.6], metallic: 0, roughness: 0.6, ...(options.material ?? {}) },
    ...(options.visibility ? { visibility: options.visibility } : {}),
  };
}

function makeInvertedRoomBox(name, size) {
  const raw = box(0, 1);
  const flipped = new Uint32Array(raw.indices.length);
  for (let i = 0; i < raw.indices.length; i += 3) {
    flipped[i] = raw.indices[i];
    flipped[i + 1] = raw.indices[i + 2];
    flipped[i + 2] = raw.indices[i + 1];
  }
  return {
    name,
    geometry: { positions: raw.positions, normals: raw.normals, indices: flipped },
    matrix: matrixAt([0, size / 2, 0], [size, size, size]),
    material: { color: [0.8, 0.8, 0.8], metallic: 0, roughness: 0.8 },
  };
}

test('NBV_CAPABILITIES exposes lookCamera and reviewShot guidance', () => {
  assert.equal(typeof NBV_CAPABILITIES.lookCamera, 'string');
  assert.equal(typeof NBV_CAPABILITIES.reviewShot, 'string');
});

test('resolveFocusNodeIds validates explicit focus IDs and supports groups and asset mesh IDs', () => {
  const nodes = [
    { id: 'chair', parent: null, geometry: null },
    { id: 'seat', parent: 'chair', geometry: 'seat-geo' },
    { id: 'leg', parent: 'chair', geometry: 'leg-geo' },
    { id: 'mesh-0', parent: null, geometry: 'geometry-0' },
  ];
  const parts = [
    makePart('seat', [0, 0.5, 0], [0.5, 0.1, 0.5]),
    makePart('leg', [0, 0.25, 0], [0.1, 0.5, 0.1]),
    makePart('mesh-0', [2, 0.5, 0], [0.5, 0.5, 0.5]),
    makePart('Automatic floor', [0, -0.01, 0], [50, 0.01, 50]),
  ];

  assert.deepEqual(resolveFocusNodeIds({ focus: ['chair'], nodes, parts }), ['chair']);
  assert.deepEqual(resolveFocusNodeIds({ focus: ['mesh-0'], nodes, parts }), ['mesh-0']);
  assert.throws(
    () => resolveFocusNodeIds({ focus: ['missing-node'], nodes, parts }),
    error => error instanceof RangeError && error.fieldPath === 'focus',
  );
});

test('resolveFocusNodeIds unions applyDiff and findings and excludes Automatic floor and oversized floor planes', () => {
  const nodes = [
    { id: 'floor', parent: null, geometry: 'floor-geo' },
    { id: 'crate', parent: null, geometry: 'crate-geo' },
    { id: 'lamp', parent: null, geometry: 'lamp-geo' },
  ];
  const parts = [
    makePart('Automatic floor', [0, -0.02, 0], [80, 0.01, 80]),
    makePart('floor', [0, -0.05, 0], [20, 0.1, 20]),
    makePart('crate', [1, 0.5, 0], [1, 1, 1]),
    makePart('lamp', [-1, 1.5, 0], [0.3, 0.6, 0.3]),
  ];

  assert.deepEqual(
    resolveFocusNodeIds({
      applyDiff: { addedNodes: ['lamp'], changedNodes: ['crate', 'removed-one'], removedNodes: ['removed-one'] },
      findings: [{ code: 'PENETRATION', node_id: 'crate', peer_node_id: 'floor' }],
      nodes,
      parts,
    }),
    ['lamp', 'crate'],
  );

  assert.deepEqual(
    resolveFocusNodeIds({ applyDiff: null, findings: [], nodes, parts }),
    ['crate', 'lamp'],
  );

  // When a floor is the only mesh in the scene, fallback keeps it.
  assert.deepEqual(
    resolveFocusNodeIds({
      nodes: [{ id: 'floor', parent: null, geometry: 'floor-geo' }],
      parts: [makePart('floor', [0, -0.05, 0], [20, 0.1, 20])],
    }),
    ['floor'],
  );
});

test('solveNextBestView frames focus deterministically without mutating input camera and respects focalLength', () => {
  const nodes = [{ id: 'crate', parent: null, geometry: 'crate-geo' }];
  const parts = [makePart('crate', [2, 1, -1], [1, 1, 1])];
  const inputCamera = {
    eye: [6, 3, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    focalLength: 35,
    sensorWidth: 36,
    near: 0.1,
    far: 200,
  };
  const snapshot = structuredClone(inputCamera);

  const first = solveNextBestView({ parts, nodes, camera: inputCamera, width: 640, height: 480 });
  const second = solveNextBestView({ parts, nodes, camera: inputCamera, width: 640, height: 480 });

  assert.deepEqual(inputCamera, snapshot);
  assert.deepEqual(first, second);
  assert.equal(first.candidatesEvaluated, 24);
  assert.equal(first.validCandidates, 24);
  assert.equal(first.reason, 'nbv-solved');
  assert.equal(first.camera.focalLength, 35);
  assert.equal('fov' in first.camera, false);
  assert.deepEqual(first.camera.target, [2, 1, -1]);
});

test('solveNextBestView clamps viewpoints inside closed room walls', () => {
  const room = makeInvertedRoomBox('room', 4);
  const prop = makePart('prop', [0, 0.5, 0], [1.6, 1.0, 1.6]);
  const nodes = [
    { id: 'room', parent: null, geometry: 'room-geo' },
    { id: 'prop', parent: null, geometry: 'prop-geo' },
  ];
  const bvhCache = createSceneBvhCache();

  const solved = solveNextBestView({
    parts: [room, prop],
    nodes,
    camera: { eye: [1.2, 1.5, 1.2], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 },
    width: 640,
    height: 480,
    focusIds: ['prop'],
    bvhCache,
    revision: 1,
    roomMargin: 0.25,
  });

  assert.equal(solved.reason, 'nbv-clamped');
  assert.ok(solved.validCandidates > 0);
  assert.ok(Math.abs(solved.camera.eye[0]) <= 2 - 0.12 + 1e-4, `eye.x=${solved.camera.eye[0]} stays inside room`);
  assert.ok(Math.abs(solved.camera.eye[2]) <= 2 - 0.12 + 1e-4, `eye.z=${solved.camera.eye[2]} stays inside room`);
  assert.ok(solved.camera.eye[1] <= 4 - 0.12 + 1e-4, `eye.y=${solved.camera.eye[1]} stays under ceiling`);
});

test('solveNextBestView guards against solid geometry within 0.12 m and skips singular matrices cleanly', () => {
  const targetCube = makePart('target_cube', [0, 0.5, 0], [0.5, 0.5, 0.5]);
  const singularPart = makePart('singular', [0, 0, 0], [0, 0, 0], { matrix: new Float32Array(16) });
  // Place solid blocker pillars near the nominal framing ring on +X/+Z.
  const blocker = makePart('blocker', [1.4, 1.0, 1.4], [1.2, 2.0, 1.2]);
  const nodes = [
    { id: 'target_cube', parent: null, geometry: 'cube' },
    { id: 'singular', parent: null, geometry: 'cube' },
    { id: 'blocker', parent: null, geometry: 'cube' },
  ];

  const solved = solveNextBestView({
    parts: [targetCube, singularPart, blocker],
    nodes,
    camera: { eye: [1.4, 1.0, 1.4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 },
    width: 640,
    height: 480,
    focusIds: ['target_cube'],
  });

  assert.ok(solved.validCandidates > 0);
  // Camera must not sit inside or within 0.12 m of blocker ([0.8..2.0, 0..2.0, 0.8..2.0]).
  const [ex, ey, ez] = solved.camera.eye;
  const dx = Math.max(0.8 - ex, 0, ex - 2.0);
  const dy = Math.max(0 - ey, 0, ey - 2.0);
  const dz = Math.max(0.8 - ez, 0, ez - 2.0);
  const clearance = Math.hypot(dx, dy, dz);
  assert.ok(clearance >= 0.12 - 1e-4, `expected clearance >= 0.12 m, got ${clearance}`);
});

test('solveNextBestView avoids foreground occluder and chooses broadside view for PENETRATION and FLOATING', () => {
  const targetBall = makePart('target_ball', [0, 0.5, 0], [0.5, 0.5, 0.5], { geometry: sphere(12, 8) });
  // Large occluder blocking the +Z hemisphere from target_ball.
  const frontWall = makePart('front_wall', [0, 0.9, 0.6], [3.6, 2.4, 0.3]);
  const nodes = [
    { id: 'target_ball', parent: null, geometry: 'ball' },
    { id: 'front_wall', parent: null, geometry: 'wall' },
  ];

  const unoccluded = solveNextBestView({
    parts: [targetBall, frontWall],
    nodes,
    camera: { eye: [1.5, 1.2, 2.2], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 },
    width: 640,
    height: 480,
    focusIds: ['target_ball'],
  });
  assert.ok(unoccluded.camera.eye[2] < 0, `expected camera to swing behind/away from front_wall, got z=${unoccluded.camera.eye[2]}`);

  // PENETRATION along X axis -> camera should prefer viewing from Z axis (perpendicular to X).
  const crateA = makePart('crate_a', [0, 0.5, 0], [1, 1, 1]);
  const crateB = makePart('crate_b', [0.8, 0.5, 0], [1, 1, 1]);
  const penSolved = solveNextBestView({
    parts: [crateA, crateB],
    nodes: [{ id: 'crate_a', parent: null, geometry: 'b' }, { id: 'crate_b', parent: null, geometry: 'b' }],
    camera: { eye: [5, 1.5, 0.2], target: [0.4, 0.5, 0], up: [0, 1, 0], fov: 45 },
    width: 640,
    height: 480,
    findings: [{ code: 'PENETRATION', node_id: 'crate_a', peer_node_id: 'crate_b', measured: { depth_m: 0.2, axis: [1, 0, 0] } }],
  });
  const penDir = [
    penSolved.camera.eye[0] - penSolved.camera.target[0],
    penSolved.camera.eye[1] - penSolved.camera.target[1],
    penSolved.camera.eye[2] - penSolved.camera.target[2],
  ];
  const penLen = Math.hypot(...penDir);
  assert.ok(Math.abs(penDir[0] / penLen) < 0.5, `expected broadside view perpendicular to X penetration axis, got |dx|=${Math.abs(penDir[0] / penLen)}`);

  // FLOATING -> camera should prefer lower elevation to show vertical gap cleanly.
  const floater = makePart('floater', [0, 1.5, 0], [0.8, 0.8, 0.8]);
  const floatSolved = solveNextBestView({
    parts: [floater],
    nodes: [{ id: 'floater', parent: null, geometry: 'b' }],
    camera: { eye: [0.5, 5, 0.5], target: [0, 1.5, 0], up: [0, 1, 0], fov: 45 },
    width: 640,
    height: 480,
    findings: [{ code: 'FLOATING', node_id: 'floater', measured: { gap_m: 1.1, ground_y: 0 } }],
  });
  const floatDirY = (floatSolved.camera.eye[1] - floatSolved.camera.target[1])
    / Math.hypot(
      floatSolved.camera.eye[0] - floatSolved.camera.target[0],
      floatSolved.camera.eye[1] - floatSolved.camera.target[1],
      floatSolved.camera.eye[2] - floatSolved.camera.target[2],
    );
  assert.ok(floatDirY < 0.45, `expected low-elevation view for FLOATING gap, got dir.y=${floatDirY}`);
});

test('solveNextBestView falls back cleanly when all 24 candidates are blocked inside a tight shell', () => {
  const tinyRoom = makeInvertedRoomBox('tiny_room', 0.3);
  const prop = makePart('prop', [0, 0.15, 0], [0.1, 0.1, 0.1]);
  const inputCamera = { eye: [0, 0.15, 0.12], target: [0, 0.15, 0], up: [0, 1, 0], fov: 45 };
  const solved = solveNextBestView({
    parts: [tinyRoom, prop],
    nodes: [{ id: 'tiny_room', parent: null, geometry: 'r' }, { id: 'prop', parent: null, geometry: 'p' }],
    camera: inputCamera,
    width: 320,
    height: 240,
    focusIds: ['prop'],
    roomMargin: 0.25,
  });
  assert.equal(solved.validCandidates, 0);
  assert.equal(solved.reason, 'fallback-no-valid-candidate');
  assert.deepEqual(solved.camera.eye, inputCamera.eye);
});
