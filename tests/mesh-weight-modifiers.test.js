import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, grid, sphere } from '../src/geometry.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry, normalizeMeshEdits } from '../src/mesh.js';
import { vertexGroupWeights } from '../src/mesh-data.js';
import { createAgentScene } from '../src/agent-scene.js';

const resolvePrimitive = source => meshFromGeometry(source.type === 'sphere' ? sphere(16, 8) : source.type === 'plane' ? grid(4) : box(0, 2));

test('vertex_weight_edit remaps weights across falloffs, invertFalloff, thresholds, normalize, and mask', () => {
  const slab = meshFromGeometry(grid(4));
  const withGroup = applyMeshEdits(slab, [
    { op: 'vertex_group', name: 'grad', gradient: { axis: 'x', range: [-0.5, 0.5], weights: [0, 1] } },
    { op: 'vertex_weight_edit', group: 'grad', falloff: 'sharp', removeThreshold: 0.1 },
  ]).mesh;
  const sharpWeights = vertexGroupWeights(withGroup, 'grad');
  for (let vertex = 0; vertex < withGroup.vertexCount; vertex++) {
    const coordX = withGroup.positions[vertex * 3];
    const ratio = Math.max(0, Math.min(1, coordX + 0.5));
    const expected = ratio * ratio <= 0.1 ? 0 : ratio * ratio;
    assert.ok(Math.abs(sharpWeights[vertex] - expected) < 1e-5, `vertex ${vertex} expected ${expected}, got ${sharpWeights[vertex]}`);
  }

  const stackOutcome = evaluateMeshStack(slab, [
    { op: 'vertex_weight_edit', group: 'fresh', defaultWeight: 0.25, falloff: 'smooth', invertFalloff: true, normalize: false },
  ]);
  const fresh = vertexGroupWeights(stackOutcome.mesh, 'fresh');
  const smoothed = 3 * 0.25 * 0.25 - 2 * 0.25 ** 3;
  assert.ok(Math.abs(fresh[0] - (1 - smoothed)) < 1e-5);

  const normalized = applyMeshEdits(slab, [
    { op: 'vertex_group', name: 'band', gradient: { axis: 'x', range: [-0.5, 0.5], weights: [0.2, 0.6] } },
    { op: 'vertex_group', name: 'halfMask', select: { inside: { min: [-0.1, -1, -1], max: [1, 1, 1] } }, weight: 1 },
    { op: 'vertex_weight_edit', group: 'band', falloff: 'step', normalize: true, addThreshold: 0.1, mask: 'halfMask', maskConstant: 0.5 },
  ]).mesh;
  const masked = vertexGroupWeights(normalized, 'band');
  assert.ok(masked.some(weight => weight > 0.2 && weight < 1), 'maskConstant and mask blend partially');

  for (const curve of ['linear', 'step', 'smooth', 'sphere', 'root', 'sharp']) {
    const curved = applyMeshEdits(slab, [
      { op: 'vertex_group', name: 'curve', gradient: { axis: 'x', range: [-0.5, 0.5], weights: [0.25, 0.75] } },
      { op: 'vertex_weight_edit', group: 'curve', falloff: curve },
    ]).mesh;
    assert.ok(vertexGroupWeights(curved, 'curve').length === slab.vertexCount);
  }
});

test('vertex_weight_mix combines two groups with all nine modes, sets, inversions, and mask', () => {
  const sheet = meshFromGeometry(grid(2));
  const primed = applyMeshEdits(sheet, [
    { op: 'vertex_group', name: 'alpha', select: { inside: { min: [-1, -1, -1], max: [0.1, 1, 1] } }, weight: 0.8 },
    { op: 'vertex_group', name: 'beta', select: { inside: { min: [-0.1, -1, -1], max: [1, 1, 1] } }, weight: 0.4 },
  ]).mesh;

  const modes = ['replace', 'add', 'subtract', 'multiply', 'divide', 'difference', 'average', 'minimum', 'maximum'];
  for (const mode of modes) {
    const outcome = applyMeshEdits(primed, [{ op: 'vertex_weight_mix', groupA: 'alpha', groupB: 'beta', mode, set: 'or' }]).mesh;
    const mixed = vertexGroupWeights(outcome, 'alpha');
    assert.ok(mixed.length === primed.vertexCount);
  }

  const intersection = applyMeshEdits(primed, [
    { op: 'vertex_weight_mix', groupA: 'alpha', groupB: 'beta', mode: 'average', set: 'and', defaultA: 0.2, defaultB: 0.6 },
  ]).mesh;
  const both = vertexGroupWeights(intersection, 'alpha');
  const leftOnlyVertex = Array.from({ length: sheet.vertexCount }, (_, vertex) => vertex).find(vertex => sheet.positions[vertex * 3] < -0.2);
  const centerVertex = Array.from({ length: sheet.vertexCount }, (_, vertex) => vertex).find(vertex => Math.abs(sheet.positions[vertex * 3]) < 0.05);
  assert.ok(Math.abs(both[leftOnlyVertex] - 0.8) < 1e-6, 'outside "and" set keeps original alpha');
  assert.ok(Math.abs(both[centerVertex] - 0.6) < 1e-6, 'inside "and" set averages 0.8 and 0.4 -> 0.6');

  const inverted = applyMeshEdits(primed, [
    { op: 'vertex_weight_mix', groupA: 'alpha', groupB: 'beta', mode: 'add', set: 'all', invertA: true, invertB: true, maskConstant: 0.5 },
  ]).mesh;
  assert.ok(vertexGroupWeights(inverted, 'alpha').every(weight => weight >= 0 && weight <= 1));
});

test('vertex_weight_proximity supports object and vertex/edge/face geometry modes, inverted bounds, and { geometry } targets', () => {
  const sheet = meshFromGeometry(grid(4));
  const objectMode = applyMeshEdits(sheet, [
    {
      op: 'vertex_weight_proximity',
      group: 'nearCenter',
      mode: 'object',
      translation: [0, 0, 0],
      minDistance: 1,
      maxDistance: 0,
      falloff: 'smooth',
    },
  ]).mesh;
  const centerWeights = vertexGroupWeights(objectMode, 'nearCenter');
  let centerIndex = 0;
  let cornerIndex = 0;
  for (let vertex = 0; vertex < sheet.vertexCount; vertex++) {
    const dist = Math.hypot(sheet.positions[vertex * 3], sheet.positions[vertex * 3 + 1]);
    if (dist < 1e-4) centerIndex = vertex;
    if (dist > 0.6) cornerIndex = vertex;
  }
  assert.ok(centerWeights[centerIndex] > 0.99 && centerWeights[cornerIndex] < 0.3, 'inverted range puts 1.0 near target');

  for (const geometry of ['vertex', 'edge', 'face']) {
    const result = applyMeshEdits(sheet, [
      {
        op: 'vertex_weight_proximity',
        group: `prox_${geometry}`,
        mode: 'geometry',
        geometry,
        target: { type: 'sphere' },
        translation: [0.5, 0, 0],
        minDistance: 0.8,
        maxDistance: 0.0,
      },
    ], { resolveCutter: resolvePrimitive }).mesh;
    const weights = vertexGroupWeights(result, `prox_${geometry}`);
    assert.ok(Math.max(...weights) > 0.7 && Math.min(...weights) < 0.7);
  }

  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'beacon', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'translate', offset: [0.5, 0, 0] }] },
      {
        id: 'sheet',
        type: 'mesh',
        base: { type: 'plane', segments: 4 },
        stack: [
          {
            op: 'vertex_weight_proximity',
            group: 'glow',
            target: { geometry: 'beacon' },
            geometry: 'face',
            minDistance: 0.9,
            maxDistance: 0.0,
            normalize: true,
          },
        ],
      },
    ],
    nodes: [{ id: 'hero', geometry: 'sheet', material: 'plain' }],
  });
  const report = scene.inspectMeshes().meshes.find(entry => entry.geometry === 'sheet');
  assert.equal(report.stack[0].group, 'glow');
  assert.equal(report.stack[0].after.vertices, 25);

  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'loopA', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'vertex_weight_proximity', group: 'g', target: { geometry: 'loopB' } }] },
      { id: 'loopB', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'vertex_weight_proximity', group: 'g', target: { geometry: 'loopA' } }] },
    ],
    nodes: [{ id: 'nodeA', geometry: 'loopA', material: 'plain' }],
  }), /loopA -> loopB -> loopA/);

  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_weight_edit', group: 'bad group' }]), /edits\[0\]\.group/);
  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_weight_mix', groupA: 'a', groupB: 'b', mode: 'bogus' }]), /edits\[0\]\.mode/);
  assert.throws(() => normalizeMeshEdits([{ op: 'vertex_weight_proximity', group: 'g', target: { type: 'box' }, minDistance: 1, maxDistance: 1 }]), /edits\[0\]\.maxDistance/);
});
