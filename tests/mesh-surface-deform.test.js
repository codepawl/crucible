import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, grid } from '../src/geometry.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry, normalizeMeshEdits } from '../src/mesh.js';
import { createAgentScene } from '../src/agent-scene.js';

function spikeCenterVertex(mesh, lift = 0.6) {
  const positions = new Float32Array(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const dist = Math.hypot(positions[vertex * 3], positions[vertex * 3 + 1]);
    if (dist < 1e-4) positions[vertex * 3 + 2] += lift;
  }
  return { ...mesh, positions };
}

function bendTargetMesh(mesh, lift = 0.8) {
  const positions = new Float32Array(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const coordX = positions[vertex * 3];
    positions[vertex * 3 + 2] += lift * coordX * coordX;
  }
  return { ...mesh, positions };
}

test('corrective_smooth reduces deformation spikes, pins boundaries, preserves rest details when matching, and works with { geometry } rest targets', () => {
  const restSheet = meshFromGeometry(grid(6));
  const spiked = spikeCenterVertex(restSheet, 0.8);

  const smoothed = applyMeshEdits(spiked, [
    { op: 'corrective_smooth', factor: 0.7, iterations: 6, smoothType: 'simple', onlySmooth: true, pinBoundaries: true },
  ]).mesh;
  const centerIndex = Array.from({ length: restSheet.vertexCount }, (_, vertex) => vertex).find(vertex => Math.hypot(restSheet.positions[vertex * 3], restSheet.positions[vertex * 3 + 1]) < 1e-4);
  const cornerIndex = Array.from({ length: restSheet.vertexCount }, (_, vertex) => vertex).find(vertex => Math.hypot(restSheet.positions[vertex * 3], restSheet.positions[vertex * 3 + 1]) > 0.65);
  assert.ok(smoothed.positions[centerIndex * 3 + 2] < 0.7, 'spiked center vertex moves down cleanly');
  assert.ok(Math.abs(smoothed.positions[cornerIndex * 3 + 2] - restSheet.positions[cornerIndex * 3 + 2]) < 1e-6, 'boundary stays pinned');

  const identityRest = applyMeshEdits(
    spiked,
    [{ op: 'corrective_smooth', factor: 0.6, iterations: 4, smoothType: 'length_weight', scale: 1, rest: { geometry: 'same_rest' } }],
    { resolveJoinMesh: id => (id === 'same_rest' ? spiked : restSheet) },
  ).mesh;
  assert.ok(
    Math.abs(identityRest.positions[centerIndex * 3 + 2] - spiked.positions[centerIndex * 3 + 2]) < 1e-4,
    'matching rest and current mesh reconstructs detail cleanly',
  );

  const zeroScale = applyMeshEdits(
    spiked,
    [{ op: 'corrective_smooth', factor: 0.6, iterations: 4, scale: 0, rest: { geometry: 'base_rest' } }],
    { resolveJoinMesh: () => restSheet },
  ).mesh;
  assert.ok(zeroScale.positions[centerIndex * 3 + 2] < spiked.positions[centerIndex * 3 + 2]);

  const groupMasked = applyMeshEdits(spiked, [
    { op: 'vertex_group', name: 'hold', select: { inside: { min: [-0.15, -0.15, -2], max: [0.15, 0.15, 2] } }, weight: 1 },
    { op: 'corrective_smooth', factor: 0.8, iterations: 4, onlySmooth: true, group: 'hold', invertGroup: true },
  ]).mesh;
  assert.ok(Math.abs(groupMasked.positions[centerIndex * 3 + 2] - spiked.positions[centerIndex * 3 + 2]) < 1e-6, 'invertGroup freezes group=1 center vertex');
});

test('corrective_smooth rejects mismatched rest vertex count and supports stack evaluation', () => {
  const restBox = meshFromGeometry(box(0, 1));
  const denserSheet = meshFromGeometry(grid(4));
  assert.throws(() => applyMeshEdits(
    restBox,
    [{ op: 'corrective_smooth', rest: { type: 'grid' } }],
    { resolveCutter: () => denserSheet },
  ), /vertex count/);

  const stacked = evaluateMeshStack(spikeCenterVertex(meshFromGeometry(grid(4)), 0.5), [
    { op: 'corrective_smooth', factor: 0.5, iterations: 3, onlySmooth: true },
  ]);
  assert.equal(stacked.results.length, 1);
  assert.equal(stacked.results[0].usedRest, false);
});

test('surface_deform transfers deformation from matching restTarget and target with falloff, strength, group, and cycle guard', () => {
  const restCarrier = meshFromGeometry(grid(4));
  const bentCarrier = bendTargetMesh(restCarrier, 0.9);
  const rider = applyMeshEdits(meshFromGeometry(grid(4)), [
    { op: 'translate', select: { all: true }, offset: [0, 0, 0.05] },
  ]).mesh;

  const lookup = { rest: restCarrier, deformed: bentCarrier };
  const deformed = applyMeshEdits(
    rider,
    [{ op: 'surface_deform', restTarget: { geometry: 'rest' }, target: { geometry: 'deformed' }, falloff: 4, strength: 1 }],
    { resolveJoinMesh: id => lookup[id] },
  ).mesh;

  const edgeVertex = Array.from({ length: rider.vertexCount }, (_, vertex) => vertex).find(vertex => rider.positions[vertex * 3] > 0.45);
  const centerVertex = Array.from({ length: rider.vertexCount }, (_, vertex) => vertex).find(vertex => Math.abs(rider.positions[vertex * 3]) < 1e-4 && Math.abs(rider.positions[vertex * 3 + 1]) < 1e-4);
  assert.ok(deformed.positions[edgeVertex * 3 + 2] > rider.positions[edgeVertex * 3 + 2] + 0.15, 'outer edge lifts with bent target');
  assert.ok(Math.abs(deformed.positions[centerVertex * 3 + 2] - rider.positions[centerVertex * 3 + 2]) < 0.05, 'center near 0 stays close');

  const outsideDistance = applyMeshEdits(
    rider,
    [{ op: 'surface_deform', restTarget: { geometry: 'rest' }, target: { geometry: 'deformed' }, maxDistance: 0.01 }],
    { resolveJoinMesh: id => lookup[id] },
  ).mesh;
  assert.ok(Math.abs(outsideDistance.positions[edgeVertex * 3 + 2] - rider.positions[edgeVertex * 3 + 2]) < 1e-6, 'vertices past maxDistance remain unbound');

  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'carrierRest', type: 'mesh', base: { type: 'plane', segments: 4 } },
      { id: 'carrierBent', type: 'mesh', base: { type: 'plane', segments: 4 }, edits: [{ op: 'displace', field: 0.4, midlevel: 0, direction: 'z' }] },
      {
        id: 'detail',
        type: 'mesh',
        base: { type: 'plane', segments: 2 },
        stack: [{ op: 'surface_deform', restTarget: { geometry: 'carrierRest' }, target: { geometry: 'carrierBent' }, falloff: 4, strength: 0.5 }],
      },
    ],
    nodes: [{ id: 'hero', geometry: 'detail', material: 'plain' }],
  });
  const report = scene.inspectMeshes().meshes.find(entry => entry.geometry === 'detail');
  assert.ok(report.stack[0].boundVertices > 0);
  assert.ok(Math.abs(report.bounds.min[2] - 0.2) < 0.05 && Math.abs(report.bounds.max[2] - 0.2) < 0.05, '0.4 displacement at strength 0.5 shifts detail z by ~0.2');

  assert.throws(() => applyMeshEdits(
    rider,
    [{ op: 'surface_deform', restTarget: { geometry: 'rest' }, target: { geometry: 'bad' } }],
    { resolveJoinMesh: id => (id === 'rest' ? restCarrier : meshFromGeometry(box(0, 1))) },
  ), /must match restTarget topology/);

  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'aGeo', type: 'mesh', base: { type: 'plane', segments: 2 }, stack: [{ op: 'surface_deform', restTarget: { geometry: 'bGeo' }, target: { geometry: 'bGeo' } }] },
      { id: 'bGeo', type: 'mesh', base: { type: 'plane', segments: 2 }, stack: [{ op: 'surface_deform', restTarget: { geometry: 'aGeo' }, target: { geometry: 'aGeo' } }] },
    ],
    nodes: [{ id: 'loopNode', geometry: 'aGeo', material: 'plain' }],
  }), /aGeo -> bGeo -> aGeo/);

  assert.throws(() => normalizeMeshEdits([{ op: 'surface_deform', restTarget: { type: 'box' }, target: { type: 'box' }, falloff: 1 }]), /edits\[0\]\.falloff/);
  assert.throws(() => normalizeMeshEdits([{ op: 'corrective_smooth', smoothType: 'bogus' }]), /edits\[0\]\.smoothType/);
});
