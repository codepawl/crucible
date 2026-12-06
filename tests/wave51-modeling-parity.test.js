import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { box, cylinder, grid } from '../src/geometry.js';
import { createMeshData } from '../src/mesh-data.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry, selectFaces } from '../src/mesh.js';

function glbDocument(binary) {
  const view = new DataView(binary);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  const jsonLength = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(binary, 20, jsonLength)));
}

function prismWithCapNgon(sides) {
  const positions = [];
  for (const height of [-1, 1]) {
    for (let side = 0; side < sides; side++) {
      const angle = (side / sides) * Math.PI * 2;
      positions.push(Math.cos(angle), Math.sin(angle), height);
    }
  }
  const faces = [
    Array.from({ length: sides }, (_, side) => sides - 1 - side),
    Array.from({ length: sides }, (_, side) => sides + side),
  ];
  for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    faces.push([side, next, sides + next, sides + side]);
  }
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => {
    faceOffsets[index + 1] = faceOffsets[index] + face.length;
  });
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets,
    cornerVertices: Uint32Array.from(faces.flat()),
  });
}

function meshWithVertexGroup(baseMesh, groupName, weightFn) {
  const weights = new Float32Array(baseMesh.vertexCount);
  for (let vertex = 0; vertex < baseMesh.vertexCount; vertex++) {
    weights[vertex] = weightFn(
      baseMesh.positions[vertex * 3],
      baseMesh.positions[vertex * 3 + 1],
      baseMesh.positions[vertex * 3 + 2],
      vertex,
    );
  }
  return createMeshData({
    ...baseMesh,
    attributes: {
      ...(baseMesh.attributes ?? {}),
      point: {
        ...(baseMesh.attributes?.point ?? {}),
        [`group:${groupName}`]: { type: 'float', size: 1, data: weights },
      },
    },
  });
}

function baseRecipe(nodes) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'finish', color: [0.3, 0.5, 0.7] }],
    nodes,
  };
}

test('node custom properties validate, mutate, inspect, clear, and export to glTF node.extras', () => {
  const scene = createAgentScene(baseRecipe([
    { id: 'rigRoot', label: 'Rig Root', properties: { role: 'root', active: true } },
    { id: 'crate', parent: 'rigRoot', geometry: 'box', material: 'finish', properties: { health: 100, offset: [1, 2, 3], fragile: false } },
  ]));

  const inspected = scene.inspect();
  assert.deepEqual(inspected.nodes.find(node => node.id === 'rigRoot').properties, { role: 'root', active: true });
  assert.deepEqual(inspected.nodes.find(node => node.id === 'crate').properties, { health: 100, offset: [1, 2, 3], fragile: false });
  assert.deepEqual(scene.parts[0].properties, { health: 100, offset: [1, 2, 3], fragile: false });

  scene.apply([{ type: 'set-node', id: 'crate', properties: { health: 40, note: 'chipped' } }], { expectedRevision: 0 });
  assert.deepEqual(scene.inspect().nodes.find(node => node.id === 'crate').properties, { health: 40, note: 'chipped' });

  const document = glbDocument(exportGlb(scene.parts, {
    nodes: [{ name: 'rigRoot', translation: [0, 0, 0], properties: { role: 'root', active: true } }],
  }));
  const rootGlbNode = document.nodes.find(node => node.name === 'rigRoot');
  const meshGlbNode = document.nodes.find(node => node.mesh !== undefined);
  assert.deepEqual(rootGlbNode.extras.properties, { role: 'root', active: true });
  assert.deepEqual(meshGlbNode.extras.properties, { health: 40, note: 'chipped' });

  scene.apply([{ type: 'set-node', id: 'crate', properties: null }], { expectedRevision: 1 });
  assert.equal(scene.inspect().nodes.find(node => node.id === 'crate').properties, undefined);
  assert.equal(scene.parts[0].properties, undefined);

  assert.throws(() => createAgentScene(baseRecipe([{ id: 'bad', geometry: 'box', material: 'finish', properties: { nested: { a: 1 } } }])), /properties/);
  assert.throws(() => createAgentScene(baseRecipe([{ id: 'bad', geometry: 'box', material: 'finish', properties: { '': 1 } }])), /properties/);
  assert.throws(() => createAgentScene(baseRecipe([{ id: 'bad', geometry: 'box', material: 'finish', properties: { list: ['a'] } }])), /properties/);
  assert.throws(() => createAgentScene(baseRecipe([{ id: 'bad', geometry: 'box', material: 'finish', properties: { text: 'x'.repeat(257) } }])), /properties/);
  const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, index]));
  assert.throws(() => createAgentScene(baseRecipe([{ id: 'bad', geometry: 'box', material: 'finish', properties: tooMany }])), /32/);
});

test('sharp_edges and similar selection rules select expected faces and reject invalid shapes', () => {
  const cube = meshFromGeometry(box(0, 1));
  const flatGrid = meshFromGeometry(grid(4));

  assert.equal(selectFaces(cube, { sharp_edges: { angle: 30 } }).reduce((a, b) => a + b, 0), 6);
  assert.equal(selectFaces(flatGrid, { sharp_edges: { angle: 30 } }).reduce((a, b) => a + b, 0), 0);

  const markedGrid = applyMeshEdits(flatGrid, [
    { op: 'mark_edge', edges: { edges: [[0, 1]] }, sharp: true },
  ]).mesh;
  assert.ok(selectFaces(markedGrid, { sharp_edges: { angle: 30, includeMarked: true } }).some(Boolean));
  assert.equal(selectFaces(markedGrid, { sharp_edges: { angle: 30, includeMarked: false } }).reduce((a, b) => a + b, 0), 0);

  const pentPrism = prismWithCapNgon(5);
  assert.deepEqual([...selectFaces(cube, { similar: { from: { tag: 'top' }, by: 'normal', threshold: 10 } })], [...selectFaces(cube, { tag: 'top' })]);
  assert.equal(selectFaces(cube, { similar: { from: { tag: 'top' }, by: 'area', threshold: 0.05 } }).reduce((a, b) => a + b, 0), 6);
  assert.equal(selectFaces(pentPrism, { similar: { from: { faces: [0] }, by: 'sides' } }).reduce((a, b) => a + b, 0), 2);
  assert.equal(selectFaces(cube, { similar: { from: { tag: 'side' }, by: 'tag' } }).reduce((a, b) => a + b, 0), 4);

  assert.throws(() => selectFaces(cube, { sharp_edges: { angle: 200 } }), /Selection rule/);
  assert.throws(() => selectFaces(cube, { similar: { by: 'normal' } }), /Selection rule/);
  assert.throws(() => selectFaces(cube, { similar: { from: { tag: 'top' }, by: 'invalid' } }), /Selection rule/);
});

test('wireframe and screw support boundary, creaseWeight, vertex groups, axisOrigin, merge, and calcOrder', () => {
  const sheet = meshWithVertexGroup(meshFromGeometry(grid(2)), 'thick', (x) => (x > 0 ? 1 : 0.1));
  const withBoundary = evaluateMeshStack(sheet, [{ op: 'wireframe', thickness: 0.04, boundary: true, creaseWeight: 0.75, group: 'thick', groupFactor: 0.5 }]).mesh;
  const withoutBoundary = evaluateMeshStack(sheet, [{ op: 'wireframe', thickness: 0.04, boundary: false }]).mesh;
  assert.ok(withBoundary.faceCount > withoutBoundary.faceCount);
  assert.ok(withBoundary.attributes?.edge?.crease?.data.some(value => Math.abs(value - 0.75) < 1e-5));

  const profileOnAxis = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 4]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3]),
  });
  const merged = evaluateMeshStack(profileOnAxis, [{ op: 'screw', axis: 'y', axisOrigin: [0, 0, 0], angle: 360, steps: 8, merge: true, mergeThreshold: 0.05, calcOrder: true }]).mesh;
  const unmerged = evaluateMeshStack(profileOnAxis, [{ op: 'screw', axis: 'y', axisOrigin: [0, 0, 0], angle: 360, steps: 8, merge: false }]).mesh;
  const shifted = evaluateMeshStack(profileOnAxis, [{ op: 'screw', axis: 'y', axisOrigin: [2, 0, 0], angle: 360, steps: 8, merge: false }]).mesh;
  assert.ok(merged.vertexCount < unmerged.vertexCount);
  assert.ok(shifted.positions.some((value, index) => index % 3 === 0 && value > 2));
});

test('cast, simple_deform, hook, and wave support parity fields cleanly', () => {
  const tallBox = meshWithVertexGroup(
    applyMeshEdits(meshFromGeometry(box(0, 1)), [{ op: 'subdivide', levels: 2, mode: 'simple' }]).mesh,
    'mask',
    (_x, y) => (y >= 0 ? 1 : 0),
  );

  const cylCast = evaluateMeshStack(tallBox, [{ op: 'cast', shape: 'cylinder', factor: 1, radius: 2, useX: true, useY: false, useZ: true, center: [0, 0, 0], group: 'mask' }]).mesh;
  const cuboidCast = evaluateMeshStack(tallBox, [{ op: 'cast', shape: 'cuboid', factor: 0.8, size: 1.5 }]).mesh;
  assert.notDeepEqual([...cylCast.positions], [...tallBox.positions]);
  assert.notDeepEqual([...cuboidCast.positions], [...cylCast.positions]);

  const twistedLimited = evaluateMeshStack(tallBox, [{ op: 'simple_deform', mode: 'twist', axis: 'y', angle: 90, limits: [0.5, 1], lockAxes: ['y'], origin: [0, 0, 0], group: 'mask' }]).mesh;
  for (let vertex = 0; vertex < tallBox.vertexCount; vertex++) {
    const yBefore = tallBox.positions[vertex * 3 + 1];
    if (yBefore < -0.1) {
      assert.ok(Math.abs(twistedLimited.positions[vertex * 3] - tallBox.positions[vertex * 3]) < 1e-5);
    }
    assert.ok(Math.abs(twistedLimited.positions[vertex * 3 + 1] - yBefore) < 1e-5);
  }

  for (const falloff of ['smooth', 'sphere', 'root', 'inverse_square', 'sharp', 'linear', 'constant']) {
    const hooked = evaluateMeshStack(tallBox, [{
      op: 'hook',
      center: [0, 0.5, 0],
      radius: 1.5,
      translation: [0.2, 0, 0],
      rotation: [0, 30, 0],
      scale: [1.2, 1.2, 1.2],
      strength: 1,
      falloff,
      group: 'mask',
    }]).mesh;
    assert.notDeepEqual([...hooked.positions], [...tallBox.positions]);
  }

  const sheet = meshWithVertexGroup(meshFromGeometry(grid(4)), 'ripple', (x) => (x >= 0 ? 1 : 0));
  const undamped = evaluateMeshStack(sheet, [{ op: 'wave', height: 0.5, width: 1, normal: true, time: 3, falloff: 0, group: 'ripple' }]).mesh;
  const damped = evaluateMeshStack(sheet, [{ op: 'wave', height: 0.5, width: 1, normal: true, time: 3, lifetime: 2, damping: 2, falloff: 1, group: 'ripple' }]).mesh;
  let peakUndamped = 0;
  let peakDamped = 0;
  for (let vertex = 0; vertex < sheet.vertexCount; vertex++) {
    peakUndamped = Math.max(peakUndamped, Math.abs(undamped.positions[vertex * 3 + 2]));
    peakDamped = Math.max(peakDamped, Math.abs(damped.positions[vertex * 3 + 2]));
    if (sheet.positions[vertex * 3] < -0.1) {
      assert.ok(Math.abs(undamped.positions[vertex * 3 + 2] - sheet.positions[vertex * 3 + 2]) < 1e-6);
    }
  }
  assert.ok(peakUndamped > peakDamped);

  const drum = meshFromGeometry(cylinder(8, 0));
  assert.throws(() => applyMeshEdits(drum, [{ op: 'cast', shape: 'pyramid' }]), /sphere, cylinder, cuboid/);
  assert.throws(() => applyMeshEdits(drum, [{ op: 'simple_deform', mode: 'twist', limits: [0.8, 0.2] }]), /limits/);
});
