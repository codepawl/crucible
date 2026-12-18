import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  agentSceneModulesNeeded,
  createAgentScene,
  loadAgentSceneModules,
  loadMeshBooleans,
  needsMeshBooleans,
} from '../src/agent-scene.js';
import { agentSceneModuleLoaded } from '../src/agent-scene-modules.js';
import { estimateGeoVertices } from '../packages/scene-v2/index.mjs';

function runInCleanProcess(source) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function approxArray(actual, expected, tolerance = 1e-4, label = 'array') {
  assert.equal(actual.length, expected.length, `${label} length mismatch`);
  for (let index = 0; index < expected.length; index++) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) <= tolerance,
      `${label}[${index}] expected ${expected[index]}, got ${actual[index]}`,
    );
  }
}

test('v2 module discovery avoids regex scanning and flags sceneV2, mesh, modeling, relations, and CSG', () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [
      { id: 'wire', type: 'sweep', points: [[0, 0, 0], [0, 1, 0]], radius: 0.05 },
    ],
    materials: [{ id: 'paint', colorMap: 'a'.repeat(64) }],
    nodes: [
      {
        id: 'cutPart',
        geo: {
          type: 'csg',
          operation: 'difference',
          base: { type: 'box', width: 1, height: 1, depth: 1 },
          cutter: { type: 'cylinder', radius: 0.2, height: 2 },
        },
        material: 'paint',
        place: { kind: 'rest_on', to: 'ground' },
      },
    ],
  };

  assert.equal(needsMeshBooleans(recipe), true);
  assert.equal(needsMeshBooleans([{ type: 'add-node', node: recipe.nodes[0] }]), true);

  const needed = agentSceneModulesNeeded(recipe);
  assert.ok(needed.includes('sceneV2'));
  assert.ok(needed.includes('mesh'));
  assert.ok(needed.includes('modeling'));
  assert.ok(needed.includes('relations'));
  assert.ok(needed.includes('assets'));
});

test('createAgentScene rejects unloaded v2 recipe with clear loadAgentSceneModules guidance, then succeeds once loaded', () => {
  const output = runInCleanProcess(`
    import { createAgentScene, loadAgentSceneModules } from './src/agent-scene.js';
    const recipe = {
      format: 'crucible.scene',
      schemaVersion: 2,
      materials: [{ id: 'm', color: [0.8, 0.2, 0.2] }],
      nodes: [{ id: 'cube', geo: { type: 'box', width: 2, height: 1, depth: 1 }, material: 'm' }],
    };
    let errorMessage = '';
    try {
      createAgentScene(recipe);
    } catch (error) {
      errorMessage = error.message;
    }
    await loadAgentSceneModules(recipe);
    const scene = createAgentScene(recipe);
    console.log(JSON.stringify({ errorMessage, parts: scene.parts.length, loaded: true }));
  `);
  assert.match(output.errorMessage, /loadAgentSceneModules/);
  assert.equal(output.parts, 1);
  assert.equal(output.loaded, true);
});

test('v1 recipes without sceneV2 continue through the untouched v1 pipeline in a clean process', () => {
  const output = runInCleanProcess(`
    import { createAgentScene } from './src/agent-scene.js';
    import { agentSceneModuleLoaded } from './src/agent-scene-modules.js';
    const scene = createAgentScene({
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'g', type: 'box' }],
      materials: [{ id: 'm', color: [0.5, 0.5, 0.5] }],
      nodes: [{ id: 'n', geometry: 'g', material: 'm' }],
    });
    console.log(JSON.stringify({ parts: scene.parts.length, v2Loaded: agentSceneModuleLoaded('sceneV2') }));
  `);
  assert.deepEqual(output, { parts: 1, v2Loaded: false });
});

test('inline node.geo deduplicates shared buffers, enforces maxGeometries, inspects cleanly, and round-trips exportRecipe', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [
      { id: 'plain', color: [0.7, 0.7, 0.7] },
      { id: 'textured', colorMap: 'a'.repeat(64) },
    ],
    nodes: [
      { id: 'a', geo: { type: 'box', width: 0.8, height: 0.4, depth: 0.6 }, material: 'plain', translation: [-1, 0, 0] },
      { id: 'b', geo: { type: 'box', width: 0.8, height: 0.4, depth: 0.6 }, material: 'plain', translation: [1, 0, 0] },
      { id: 'c', geo: { type: 'box', width: 0.8, height: 0.4, depth: 0.6 }, material: 'textured', translation: [0, 0, 1] },
    ],
  };
  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);

  const partA = scene.parts.find(part => part.name === 'a');
  const partB = scene.parts.find(part => part.name === 'b');
  const partC = scene.parts.find(part => part.name === 'c');
  assert.equal(partA.geometry, partB.geometry, 'identical untextured inline geo must share the same geometry buffer');
  assert.notEqual(partA.geometry, partC.geometry, 'textured vs untextured inline geo must allocate separate UV-bearing geometry');
  assert.ok(partC.geometry.uvs instanceof Float32Array);
  assert.equal(partC.geometry.uvs.length, (partC.geometry.positions.length / 3) * 2);

  const inspection = scene.inspect();
  assert.equal(inspection.counts.geometries, 2);
  assert.match(inspection.nodes[0].geometry, /^__geo_/);

  await loadAgentSceneModules({ schemaVersion: 2, geometries: [{ id: 'dummy', type: 'mesh' }], nodes: [] });
  const meshReport = scene.inspectMeshes();
  assert.equal(meshReport.meshes.length, 2);

  const exported = scene.exportRecipe();
  assert.equal(exported.geometries.length, 0, 'synthetic __geo_* entries must be omitted from exported geometries');
  assert.deepEqual(exported.nodes[0].geo, { type: 'box', width: 0.8, height: 0.4, depth: 0.6 });
  assert.equal(exported.nodes[0].geometry, undefined);

  assert.throws(() => createAgentScene({
    ...recipe,
  }, { limits: { maxGeometries: 1 } }), /maxGeometries|at most 1 geometries/);
});

test('v2 primitives (beveled box including full bevel, cylinder, capsule, plane, cone) generate valid UVs when textured', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'tex', colorMap: 'a'.repeat(64) }],
    nodes: [
      { id: 'bevelBox', geo: { type: 'box', width: 1.2, height: 0.6, depth: 0.8, bevel: 0.05, subdivisions: 3 }, material: 'tex' },
      { id: 'fullBevelBox', geo: { type: 'box', width: 0.4, height: 0.4, depth: 0.4, bevel: 0.19, subdivisions: 2 }, material: 'tex' },
      { id: 'plainCyl', geo: { type: 'cylinder', radius: 0.3, height: 1.5, segments: 16, bevel: 0 }, material: 'tex' },
      { id: 'bevelCyl', geo: { type: 'cylinder', radius: 0.4, height: 1.2, segments: 16, bevel: 0.04, bevelSegments: 3 }, material: 'tex' },
      { id: 'cap', geo: { type: 'capsule', radius: 0.25, height: 1.0, segments: 16, rings: 6 }, material: 'tex' },
      { id: 'capSphere', geo: { type: 'capsule', radius: 0.25, height: 0.5, segments: 16, rings: 6 }, material: 'tex' },
      { id: 'floor', geo: { type: 'plane', width: 4, depth: 3, segments: 2 }, material: 'tex' },
      { id: 'cone', geo: { type: 'cone', radiusTop: 0.1, radiusBottom: 0.4, height: 0.9, segments: 16 }, material: 'tex' },
    ],
  };
  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  for (const node of recipe.nodes) {
    const part = scene.parts.find(candidate => candidate.name === node.id);
    assert.ok(part, `part ${node.id} missing`);
    const vertexCount = part.geometry.positions.length / 3;
    assert.ok(part.geometry.uvs instanceof Float32Array, `${node.id} missing UVs`);
    assert.equal(part.geometry.uvs.length, vertexCount * 2, `${node.id} UV length mismatch`);
    for (let index = 0; index < part.geometry.uvs.length; index++) {
      assert.ok(Number.isFinite(part.geometry.uvs[index]), `${node.id} UV[${index}] not finite`);
    }
  }
});

test('v2 sweep, CSG, and realized vs unrealized array nodes build and export accurately', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'metal', color: [0.6, 0.65, 0.7] }],
    nodes: [
      {
        id: 'pipe',
        geo: { type: 'sweep', points: [[0, 0, 0], [0, 0.5, 0], [0.5, 0.8, 0]], radius: 0.05 },
        material: 'metal',
      },
      {
        id: 'bracket',
        geo: {
          type: 'csg',
          operation: 'difference',
          base: { type: 'box', width: 1, height: 0.4, depth: 1 },
          cutter: { type: 'cylinder', radius: 0.2, height: 1, segments: 16 },
        },
        material: 'metal',
        translation: [2, 0, 0],
      },
      {
        id: 'realizedPosts',
        geo: {
          type: 'array',
          item: { type: 'box', width: 0.2, height: 1, depth: 0.2 },
          count: 3,
          offset: [0.5, 0, 0],
          realize: true,
        },
        material: 'metal',
        translation: [0, 0, 2],
      },
      {
        id: 'instancedPosts',
        geo: {
          type: 'array',
          item: { type: 'box', width: 0.2, height: 1, depth: 0.2 },
          count: 3,
          offset: [0.5, 0, 0],
          realize: false,
        },
        material: 'metal',
        place: { kind: 'rest_on', to: 'ground' },
      },
    ],
  };

  await loadAgentSceneModules(recipe);
  await loadMeshBooleans();
  const scene = createAgentScene(recipe);

  assert.ok(scene.parts.find(part => part.name === 'pipe'));
  assert.ok(scene.parts.find(part => part.name === 'bracket'));
  assert.ok(scene.parts.find(part => part.name === 'realizedPosts'));

  const instParts = scene.parts.filter(part => part.name.startsWith('instancedPosts.__inst.'));
  assert.equal(instParts.length, 3, 'unrealized array expands to 3 child instance parts');
  // Item height is 1 centered at y=0, so rest_on ground places group translation.y at 0.5.
  for (const part of instParts) {
    assert.ok(Math.abs(part.matrix[13] - 0.5) < 1e-5, `expected instance resting on y=0.5, got ${part.matrix[13]}`);
  }

  const exported = scene.exportRecipe();
  assert.equal(exported.nodes.some(node => node.id.includes('.__inst.')), false);
  const exportedUnrealized = exported.nodes.find(node => node.id === 'instancedPosts');
  assert.equal(exportedUnrealized.geo.realize, false);
  assert.equal(exportedUnrealized.material, 'metal');
});

test('Euler degree rotations normalize to unit XYZW quaternions internally and export back as Euler degrees', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    nodes: [
      {
        id: 'turned',
        geo: { type: 'box', width: 2, height: 0.4, depth: 0.5 },
        material: 'm',
        translation: [0, 0.2, 0],
        rotation: [0, 90, 0],
      },
    ],
  };
  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);

  const part = scene.parts[0];
  // Column 0 of Y+90 rotation matrix is (0, 0, -1), column 2 is (1, 0, 0)
  approxArray([part.matrix[0], part.matrix[1], part.matrix[2]], [0, 0, -1], 1e-5, 'basis X');
  approxArray([part.matrix[8], part.matrix[9], part.matrix[10]], [1, 0, 0], 1e-5, 'basis Z');

  const exported = scene.exportRecipe();
  assert.deepEqual(exported.nodes[0].rotation, [0, 90, 0]);
});

test('sampleMotion stages pose and compile cleanly on v2 scene with Euler rotation', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    nodes: [
      {
        id: 'arm',
        geo: { type: 'box', width: 1, height: 0.2, depth: 0.2 },
        material: 'm',
        rotation: [0, 90, 0],
      },
    ],
    motion: {
      duration: 1,
      tracks: [
        { kind: 'node', id: 'arm', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 2, 0] }] },
      ],
    },
  };
  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  scene.sampleMotion(0.5);
  const movedPart = scene.parts.find(part => part.name === 'arm');
  assert.ok(Math.abs(movedPart.matrix[13] - 1) < 1e-5);
  approxArray([movedPart.matrix[0], movedPart.matrix[1], movedPart.matrix[2]], [0, 0, -1], 1e-5, 'motion posed basis X');
  assert.deepEqual(scene.exportRecipe().nodes[0].rotation, [0, 90, 0]);
});

test('all 6 v2 constraints, group anchors, parent-space inverse, no-op apply idempotency, and export round-trip', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    nodes: [
      {
        id: 'floor',
        geo: { type: 'plane', width: 10, depth: 10 },
        material: 'm',
      },
      {
        id: 'room',
        geo: { type: 'box', width: 8, height: 4, depth: 8 },
        material: 'm',
        translation: [0, 2, 0],
      },
      {
        id: 'tableGroup',
        translation: [0, 0, 0],
        anchors: {
          centerMount: { position: [0, 0.8, 0], normal: [0, 1, 0] },
        },
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'tableTop',
        parent: 'tableGroup',
        geo: { type: 'box', width: 1.6, height: 0.1, depth: 0.9 },
        material: 'm',
        translation: [0, 0.75, 0],
      },
      {
        id: 'leg',
        parent: 'tableGroup',
        geo: { type: 'box', width: 0.1, height: 0.7, depth: 0.1 },
        material: 'm',
        translation: [-0.6, 0.35, 0],
      },
      {
        id: 'parentPivot',
        translation: [1, 0, 1],
        rotation: [0, 90, 0],
      },
      {
        id: 'lamp',
        parent: 'parentPivot',
        geo: { type: 'cylinder', radius: 0.12, height: 0.4, segments: 12 },
        material: 'm',
        translation: [0, 5, 0],
        rotation: [0, 15, 0],
        place: [
          { kind: 'attach', to: 'tableGroup', from: 'bottom', at: 'centerMount', alignNormals: true },
          { kind: 'offset', by: [0.15, 0, 0], space: 'world' },
          { kind: 'rotate', by: [0, 30, 0], space: 'local' },
          { kind: 'keep_inside', to: 'room', margin: 0.1 },
        ],
      },
      {
        id: 'mug',
        geo: { type: 'cylinder', radius: 0.05, height: 0.12, segments: 12 },
        material: 'm',
        place: [
          { kind: 'rest_on', to: 'tableTop', surface: 'raycast' },
          { kind: 'align', to: 'lamp', axis: 'z', at: 'center' },
          { kind: 'clear_of', to: 'lamp', gap: 0.1, mode: '2d' },
        ],
      },
    ],
  };

  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);

  const lampPart = scene.parts.find(part => part.name === 'lamp');
  const mugPart = scene.parts.find(part => part.name === 'mug');
  // Lamp bottom sits at tableGroup.centerMount (y = 0.8), so center of height=0.4 lamp is y = 1.0; world x = 0.15
  assert.ok(Math.abs(lampPart.matrix[12] - 0.15) < 1e-4, `lamp world X expected 0.15, got ${lampPart.matrix[12]}`);
  assert.ok(Math.abs(lampPart.matrix[13] - 1.0) < 1e-4, `lamp world Y expected 1.0, got ${lampPart.matrix[13]}`);
  assert.ok(Math.abs(lampPart.matrix[14] - 0) < 1e-4, `lamp world Z expected 0, got ${lampPart.matrix[14]}`);

  // Mug rests on tableTop top (0.75 + 0.05 = 0.8), so center of height=0.12 mug is y = 0.86, cleared from lamp by >= 0.1
  assert.ok(Math.abs(mugPart.matrix[13] - 0.86) < 1e-4, `mug world Y expected 0.86, got ${mugPart.matrix[13]}`);
  const xDist = Math.abs(mugPart.matrix[12] - lampPart.matrix[12]);
  const lampHalfWidth = 0.12 * Math.cos((15 * Math.PI) / 180);
  assert.ok(xDist >= lampHalfWidth + 0.05 + 0.1 - 1e-4, `mug should clear lamp in X, got delta ${xDist}`);

  const initialMatrices = scene.parts.map(part => [...part.matrix]);
  const initialExport = scene.exportRecipe();

  // Repeated no-op apply calls must be byte-idempotent (offset/rotate must NOT accumulate!)
  for (let pass = 1; pass <= 3; pass++) {
    scene.apply([{ type: 'set-camera', fov: 45 + pass }], { expectedRevision: scene.revision });
    const matricesAfter = scene.parts.map(part => [...part.matrix]);
    assert.deepEqual(matricesAfter, initialMatrices, `pass ${pass} matrices drifted`);
    const exportedAfter = scene.exportRecipe();
    assert.deepEqual(exportedAfter.nodes, initialExport.nodes, `pass ${pass} exported nodes drifted`);
  }

  // Re-importing exported recipe produces identical world matrices
  const roundTripped = createAgentScene(initialExport);
  assert.deepEqual(
    roundTripped.parts.map(part => [...part.matrix]),
    initialMatrices,
    'round-tripped exportRecipe must preserve identical transforms',
  );
});

test('scene_apply v2 operations (add-geometry, add-node, set-node, remove-node), checkpoint/restore, and rollback', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    geometries: [{ id: 'baseBox', type: 'box', width: 2, height: 0.2, depth: 2 }],
    nodes: [
      { id: 'pad', geometry: 'baseBox', material: 'm', translation: [0, 0.1, 0] },
      {
        id: 'crate',
        geo: { type: 'box', width: 0.4, height: 0.4, depth: 0.4 },
        material: 'm',
        translation: [0, 2, 0],
        rotation: [0, 45, 0],
        place: [
          { kind: 'rest_on', to: 'pad' },
          { kind: 'offset', by: [0.1, 0, 0], space: 'world' },
        ],
      },
    ],
  };

  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  const startCheckpoint = scene.checkpoint();

  // add-geometry + add-node with Euler rotation + place
  scene.apply([
    { type: 'add-geometry', geometry: { id: 'capGeo', type: 'capsule', radius: 0.15, height: 0.6 } },
    {
      type: 'add-node',
      node: {
        id: 'peg',
        geometry: 'capGeo',
        material: 'm',
        rotation: [0, 90, 0],
        place: { kind: 'rest_on', to: 'crate' },
      },
    },
  ], { expectedRevision: scene.revision });

  const pegPart = scene.parts.find(part => part.name === 'peg');
  // Crate top is pad top (0.2) + crate height (0.4) = 0.6; peg height=0.6 -> center y = 0.9
  assert.ok(Math.abs(pegPart.matrix[13] - 0.9) < 1e-4);
  assert.deepEqual(scene.exportRecipe().nodes.find(node => node.id === 'peg').rotation, [0, 90, 0]);

  // set-node updates authored translation without accumulating offset, then clears place
  scene.apply([
    { type: 'set-node', id: 'crate', translation: [0, 2, 0], rotation: [0, 30, 0] },
  ], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes.find(node => node.id === 'crate').rotation, [0, 30, 0]);

  const beforeFailExport = scene.exportRecipe();
  assert.throws(() => scene.apply([
    { type: 'set-node', id: 'crate', place: [{ kind: 'attach', to: 'missing_node' }] },
  ], { expectedRevision: scene.revision }), /UNKNOWN_REF/);
  assert.deepEqual(scene.exportRecipe(), beforeFailExport, 'failed v2 apply must preserve authored poses');

  // Clearing place: [] stops constraint solving and keeps node editable
  scene.apply([
    { type: 'set-node', id: 'crate', place: [], translation: [1.5, 0.5, 0] },
    { type: 'remove-node', id: 'peg' },
  ], { expectedRevision: scene.revision });
  const movedCrate = scene.parts.find(part => part.name === 'crate');
  assert.ok(Math.abs(movedCrate.matrix[12] - 1.5) < 1e-4);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'crate').place, undefined);

  // Checkpoint restore restores pre-edit v2Poses too
  scene.restore(startCheckpoint, { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes.find(node => node.id === 'crate').rotation, [0, 45, 0]);
  assert.equal(scene.parts.some(part => part.name === 'peg'), false);

  // restoreRevision and restoreRecipe also preserve v2Poses
  const revBeforeRestore = scene.revision;
  scene.restoreRevision(revBeforeRestore - 1, { expectedRevision: scene.revision });
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'crate').place, undefined);

  scene.restoreRecipe(recipe, { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().nodes.find(node => node.id === 'crate').rotation, [0, 45, 0]);
});

test('attach with non-zero roll round-trips exportRecipe and re-import byte-idempotently', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    nodes: [
      {
        id: 'base',
        geo: { type: 'box', width: 1, height: 0.4, depth: 1 },
        material: 'm',
        translation: [0, 0.2, 0],
      },
      {
        id: 'finial',
        geo: { type: 'box', width: 0.2, height: 0.5, depth: 0.1 },
        material: 'm',
        place: { kind: 'attach', to: 'base', from: 'bottom', at: 'top', roll: 45 },
      },
    ],
  };

  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  const initialMatrices = scene.parts.map(part => [...part.matrix]);
  const exported = scene.exportRecipe();
  assert.deepEqual(exported.nodes[1].rotation, [0, 0, 0, 1]);

  const reimported = createAgentScene(exported);
  assert.deepEqual(
    reimported.parts.map(part => [...part.matrix]),
    initialMatrices,
    'attach with roll: 45 must not compound across exportRecipe -> createAgentScene round-trips',
  );
});

test('un-targeted rest_on declared before align target solves in dependency order', async () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm' }],
    nodes: [
      {
        id: 'cup',
        geo: { type: 'cylinder', radius: 0.08, height: 0.2, segments: 12 },
        material: 'm',
        translation: [2, 2, 0],
        place: { kind: 'rest_on' },
      },
      {
        id: 'table',
        geo: { type: 'box', width: 2, height: 0.8, depth: 2 },
        material: 'm',
        translation: [0, 0.4, 0],
        place: { kind: 'align', to: 2, axis: 'x', at: 'center' },
      },
    ],
  };

  await loadAgentSceneModules(recipe);
  const scene = createAgentScene(recipe);
  const cupPart = scene.parts.find(part => part.name === 'cup');
  // Table aligned to x = 2 with top at y = 0.8; cup height is 0.2 so cup center lands at y = 0.9.
  assert.ok(Math.abs(cupPart.matrix[13] - 0.9) < 1e-4, `expected cup resting on aligned table at y=0.9, got ${cupPart.matrix[13]}`);
});

test('pattern mapping "uv" on inline v2 box generates UV channel 0 cleanly in a clean process', async () => {
  const output = runInCleanProcess(`
    import { createAgentScene, loadAgentSceneModules } from './src/agent-scene.js';
    const recipe = {
      format: 'crucible.scene',
      schemaVersion: 2,
      materials: [{ id: 'brickMat', pattern: { type: 'bricks', mapping: 'uv' } }],
      nodes: [{ id: 'wall', geo: { type: 'box', width: 2, height: 1, depth: 0.3 }, material: 'brickMat' }],
    };
    await loadAgentSceneModules(recipe);
    const scene = createAgentScene(recipe);
    const wallPart = scene.parts.find(part => part.name === 'wall');
    console.log(JSON.stringify({
      hasUvs: wallPart.geometry.uvs instanceof Float32Array,
      uvCount: wallPart.geometry.uvs?.length ?? 0,
      vertexCount: wallPart.geometry.positions.length / 3,
      hasMap: wallPart.material.map !== undefined,
    }));
  `);
  assert.equal(output.hasUvs, true);
  assert.equal(output.uvCount, output.vertexCount * 2);
  assert.equal(output.hasMap, true);
});

test('sweep resolution reaches 256 samples a segment for long twisted ribbons and the vertex budget still holds (#4381)', async () => {
  const ribbon = resolution => ({
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'ribbon', geo: { type: 'sweep', points: [[0, 0, 0], [8, 0, 0]], kind: 'poly', profile: [[1, 0.05], [-1, 0.05], [-1, -0.05], [1, -0.05]], twist: 3600, resolution } }],
  });
  await loadAgentSceneModules(ribbon(256));
  assert.equal(createAgentScene(ribbon(256)).exportRecipe().nodes[0].geo.resolution, 256);
  // Ten turns over one segment: 64 samples left 56 degrees a ring, 256 leave 14.
  const vertexCount = resolution => estimateGeoVertices(ribbon(resolution).nodes[0].geo);
  assert.ok(vertexCount(256) > vertexCount(64) * 3.5);
  assert.throws(() => createAgentScene(ribbon(257)), /resolution: got 257; expected an integer from 1 to 256/);
  const longRibbon = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'ribbon', geo: { type: 'sweep', points: Array.from({ length: 1024 }, (_, index) => [index, 0, 0]), resolution: 256, radialSegments: 128 } }],
  };
  assert.throws(() => createAgentScene(longRibbon), /estimated vertices/);
});
