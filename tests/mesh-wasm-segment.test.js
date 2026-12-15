import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSceneGate } from '../packages/linter/index.mjs';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { applyMeshPartsOperation, setSegmentAccelerator } from '../src/agent-mesh-parts.js';
import { lintMesh } from '../src/mesh-lint.js';
import { polygonMeshOf } from '../src/agent-mesh.js';

function assertPartsManifold(parts, label) {
  const gate = runSceneGate({ parts });
  const nonManifold = gate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
  assert.deepEqual(nonManifold, [], `${label} runSceneGate NON_MANIFOLD: ${JSON.stringify(nonManifold)}`);
  for (const part of parts) {
    const mesh = polygonMeshOf(part.geometry);
    const lint = lintMesh(mesh);
    const errors = lint.problems.filter(problem => problem.severity === 'error');
    assert.deepEqual(errors, [], `${label}/${part.name} lintMesh errors: ${JSON.stringify(errors)}`);
  }
}

function worldPositionsOfScene(scene) {
  const points = [];
  for (const part of scene.parts) {
    const { positions } = part.geometry;
    const matrix = part.matrix;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const px = matrix[0] * positions[offset] + matrix[4] * positions[offset + 1] + matrix[8] * positions[offset + 2] + matrix[12];
      const py = matrix[1] * positions[offset] + matrix[5] * positions[offset + 1] + matrix[9] * positions[offset + 2] + matrix[13];
      const pz = matrix[2] * positions[offset] + matrix[6] * positions[offset + 1] + matrix[10] * positions[offset + 2] + matrix[14];
      points.push([Number(px.toFixed(4)), Number(py.toFixed(4)), Number(pz.toFixed(4))]);
    }
  }
  return points;
}

function worldBoundsOfNode(scene, nodeId) {
  const part = scene.parts.find(candidate => candidate.name === nodeId);
  assert.ok(part, `part ${nodeId} exists`);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < part.geometry.positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = part.matrix[axis] * part.geometry.positions[offset]
        + part.matrix[4 + axis] * part.geometry.positions[offset + 1]
        + part.matrix[8 + axis] * part.geometry.positions[offset + 2]
        + part.matrix[12 + axis];
      low[axis] = Math.min(low[axis], value);
      high[axis] = Math.max(high[axis], value);
    }
  }
  return { low, high };
}

test('separate-faces validates by/faces mutual exclusion, geometry type, and empty modifier stack', () => {
  const primitiveScene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'boxGeo', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'item', geometry: 'boxGeo', material: 'clay' }],
  });
  assert.throws(
    () => primitiveScene.apply([{ type: 'separate-faces', node: 'item', by: 'loose' }], { expectedRevision: primitiveScene.revision }),
    /mesh/,
  );

  const stackedScene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'meshGeo', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'subdivide', levels: 1 }] }],
    materials: [{ id: 'clay', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'item', geometry: 'meshGeo', material: 'clay' }],
  });
  assert.throws(
    () => stackedScene.apply([{ type: 'separate-faces', node: 'item', by: 'semantic' }], { expectedRevision: stackedScene.revision }),
    /set-mesh-stack/,
  );
  assert.throws(
    () => stackedScene.apply([{ type: 'separate-faces', node: 'item', by: 'semantic', faces: [0] }], { expectedRevision: stackedScene.revision }),
    /left out when "by" is passed/,
  );
  assert.throws(
    () => stackedScene.apply([{ type: 'separate-faces', node: 'item' }], { expectedRevision: stackedScene.revision }),
    /either "faces".*or "by"/,
  );

  const plainScene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'meshGeo', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    materials: [{ id: 'clay', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'item', geometry: 'meshGeo', material: 'clay' }],
  });
  for (const [field, value] of [['sealCaps', true], ['pivot', 'centroid'], ['creaseAngle', 30], ['minFaces', 4]]) {
    assert.throws(
      () => plainScene.apply([{ type: 'separate-faces', node: 'item', faces: [0], [field]: value }], { expectedRevision: plainScene.revision }),
      new RegExp(`${field}.*used with by`),
    );
  }
});

test('separate-faces with pivot !== keep shifts nested child nodes so children stay fixed in world space', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      {
        id: 'pair',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'array', count: 2, offset: [3, 0, 0], relativeOffset: [0, 0, 0], merge: 0 }],
      },
      { id: 'markerGeo', type: 'box', bevel: 0 },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.6, 0.6] }],
    nodes: [
      {
        id: 'parent',
        geometry: 'pair',
        material: 'clay',
        translation: [2, 1, -1],
        rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
        scale: [2, 1.5, 1],
      },
      {
        id: 'child',
        parent: 'parent',
        geometry: 'markerGeo',
        material: 'clay',
        translation: [0.5, 0.75, -0.25],
      },
      {
        id: 'grandchild',
        parent: 'child',
        geometry: 'markerGeo',
        material: 'clay',
        translation: [-0.2, 0.4, 0.3],
      },
    ],
  });

  const childBefore = worldBoundsOfNode(scene, 'child');
  const grandchildBefore = worldBoundsOfNode(scene, 'grandchild');

  scene.apply([{ type: 'separate-faces', node: 'parent', by: 'loose', pivot: 'bottom_center' }], {
    expectedRevision: scene.revision,
  });

  const childAfter = worldBoundsOfNode(scene, 'child');
  const grandchildAfter = worldBoundsOfNode(scene, 'grandchild');
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(childAfter.low[axis] - childBefore.low[axis]) < 1e-4, `child low[${axis}] moved`);
    assert.ok(Math.abs(childAfter.high[axis] - childBefore.high[axis]) < 1e-4, `child high[${axis}] moved`);
    assert.ok(Math.abs(grandchildAfter.low[axis] - grandchildBefore.low[axis]) < 1e-4, `grandchild low[${axis}] moved`);
    assert.ok(Math.abs(grandchildAfter.high[axis] - grandchildBefore.high[axis]) < 1e-4, `grandchild high[${axis}] moved`);
  }
});

test('separate-faces by loose splits disconnected shells with pivot adjustment and replay parity', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      {
        id: 'pair',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'array', count: 2, offset: [3, 0, 0], relativeOffset: [0, 0, 0], merge: 0 }],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.6, 0.6] }],
    nodes: [{ id: 'twin', geometry: 'pair', material: 'clay', translation: [1, 2, 0], scale: [2, 1, 1] }],
  });
  const beforeBounds = [
    { low: [0, 1.5, -0.5], high: [2, 2.5, 0.5] },
    { low: [6, 1.5, -0.5], high: [8, 2.5, 0.5] },
  ];

  const beforeRecipe = scene.exportRecipe();
  const operation = { type: 'separate-faces', node: 'twin', by: 'loose', pivot: 'bottom_center' };
  scene.apply([operation], { expectedRevision: scene.revision });
  const recipe = scene.exportRecipe();
  const report = describeApplication(beforeRecipe, recipe, [operation]);
  assert.ok(report.diff.nodes.added.includes('twin-part'));
  assert.deepEqual(recipe.nodes.map(node => node.id), ['twin', 'twin-part']);

  const firstBounds = worldBoundsOfNode(scene, 'twin');
  const secondBounds = worldBoundsOfNode(scene, 'twin-part');
  const boundsList = [firstBounds, secondBounds].sort((left, right) => left.low[0] - right.low[0]);
  for (let index = 0; index < 2; index++) {
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(Math.abs(boundsList[index].low[axis] - beforeBounds[index].low[axis]) < 1e-4);
      assert.ok(Math.abs(boundsList[index].high[axis] - beforeBounds[index].high[axis]) < 1e-4);
    }
  }
  assertPartsManifold(scene.parts, 'separate-loose');

  // Replay exported recipe and verify identical geometry.
  const replayed = createAgentScene(recipe);
  assert.deepEqual(worldPositionsOfScene(replayed), worldPositionsOfScene(scene));
});

test('separate-faces by material seals newly cut boundary loops cleanly', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      {
        id: 'slottedBox',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        slots: ['red', 'blue'],
        edits: [
          { op: 'subdivide', levels: 1, crease: { all: true }, sharpness: 10 },
          { op: 'material_slot', select: { inside: { min: [-1, 0.01, -1], max: [1, 1, 1] } }, slot: 1 },
        ],
      },
    ],
    materials: [{ id: 'red', color: [1, 0, 0] }, { id: 'blue', color: [0, 0, 1] }],
    nodes: [{ id: 'block', geometry: 'slottedBox', material: 'red' }],
  });

  scene.apply([{ type: 'separate-faces', node: 'block', by: 'material', sealCaps: true, pivot: 'centroid' }], {
    expectedRevision: scene.revision,
  });
  const recipe = scene.exportRecipe();
  assert.equal(recipe.nodes.length, 2);
  assertPartsManifold(scene.parts, 'separate-material-capped');
  for (const part of scene.parts) {
    const lint = lintMesh(polygonMeshOf(part.geometry));
    assert.equal(lint.parts.closed, lint.parts.count, `part ${part.name} must be closed after cap sealing`);
  }
});

test('separate-faces by semantic segments stepped shape, preserves checkpoint/restore, and supports setSegmentAccelerator', () => {
  const steppedScene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      {
        id: 'stepped',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'extrude_face_region', select: { tag: 'top' }, offset: 0.6, name: 'tower' }],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'towerNode', geometry: 'stepped', material: 'clay' }],
  });

  const beforeCheckpoint = steppedScene.checkpoint('before-split');
  steppedScene.apply([
    { type: 'separate-faces', node: 'towerNode', by: 'semantic', creaseAngle: 35, minFaces: 1, sealCaps: true, pivot: 'bottom_center' },
  ], { expectedRevision: steppedScene.revision });
  const splitNodes = steppedScene.exportRecipe().nodes;
  assert.ok(splitNodes.length >= 2, `expected >= 2 semantic parts, got ${splitNodes.length}`);
  assertPartsManifold(steppedScene.parts, 'separate-semantic');

  steppedScene.restore(beforeCheckpoint, { expectedRevision: steppedScene.revision });
  assert.equal(steppedScene.exportRecipe().nodes.length, 1);

  assert.throws(() => setSegmentAccelerator('bad'), TypeError);
  let calledWith = null;
  setSegmentAccelerator((mesh, options) => {
    calledWith = options;
    const upperFaces = [];
    const lowerFaces = [];
    for (let face = 0; face < mesh.faceCount; face++) {
      let sumY = 0;
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      for (let corner = start; corner < end; corner++) {
        sumY += mesh.positions[mesh.cornerVertices[corner] * 3 + 1];
      }
      if (sumY / (end - start) >= 0) upperFaces.push(face);
      else lowerFaces.push(face);
    }
    return { parts: [{ faces: upperFaces }, { faces: lowerFaces }] };
  });
  try {
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{
        id: 'boxGeo',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'subdivide', levels: 1, crease: { all: true }, sharpness: 10 }],
      }],
      materials: [{ id: 'clay', color: [0.5, 0.5, 0.5] }],
      nodes: [{ id: 'boxNode', geometry: 'boxGeo', material: 'clay' }],
    };
    const tempScene = createAgentScene(recipe);
    const candidate = tempScene.exportRecipe();
    const outcome = applyMeshPartsOperation(
      candidate,
      { type: 'separate-faces', node: 'boxNode', by: 'semantic', sealCaps: true, pivot: 'centroid', creaseAngle: 40, minFaces: 2 },
      new Set(),
      geometryId => tempScene.parts.find(part => candidate.nodes.find(node => node.geometry === geometryId)?.id === part.name).geometry,
    );
    assert.deepEqual(calledWith, { mode: 'semantic', creaseAngle: 40, minFaces: 2, sealCaps: true });
    assert.equal(outcome.separatedNodes.length, 2);
    assert.equal(outcome.separatedNodes[0].pivot, 'centroid');
    assert.ok(outcome.separatedNodes.every(entry => entry.cappedLoops >= 1));
  } finally {
    setSegmentAccelerator(null);
  }
});
