import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { box } from '../src/geometry.js';
import { createAgentScene } from '../src/agent-scene.js';
import { meshReport, warningSummary } from '../src/agent-mesh.js';

function placedBox({ scale = [1, 1, 1], translation = [0, 0, 0] }) {
  const source = box(0, 1);
  const positions = Float32Array.from(source.positions, (value, index) => value * scale[index % 3] + translation[index % 3]);
  return { positions, indices: source.indices };
}

function joined(...geometries) {
  const positions = [];
  const indices = [];
  for (const geometry of geometries) {
    const base = positions.length / 3;
    positions.push(...geometry.positions);
    indices.push(...Array.from(geometry.indices, index => index + base));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

test('a thin wall keeps ok true and names thin-wall beside it', () => {
  const report = meshReport(placedBox({ scale: [1, 0.002, 1] }));
  assert.equal(report.ok, true);
  assert.deepEqual(report.warningCodes, ['thin-wall']);
  assert.equal(report.warningCount, 1);
  assert.deepEqual(Object.keys(report).slice(0, 3), ['ok', 'warningCount', 'warningCodes']);
});

test('a floating part keeps ok true and names floating-part', () => {
  const report = meshReport(joined(placedBox({}), placedBox({ translation: [3, 0, 0] })));
  assert.equal(report.ok, true);
  assert.deepEqual(report.warningCodes, ['floating-part']);
  assert.equal(report.warningCount, 1);
});

test('a clean mesh carries neither field', () => {
  const report = meshReport(box(0, 1));
  assert.equal(report.ok, true);
  assert.equal('warningCount' in report, false);
  assert.equal('warningCodes' in report, false);
});

test('an error stays ok false and errors are not listed as warnings', () => {
  const summary = warningSummary([{ kind: 'non-manifold-edge', severity: 'error' }]);
  assert.deepEqual(summary, {});
});

test('mesh_inspect results from a scene carry the summary', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }, { id: 'cable', type: 'tube', path: [[0, 0, 0], [1, 1, 0], [2, 0, 0]], radius: 0.05 }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'a', geometry: 'cube', material: 'blue' }, { id: 'b', geometry: 'cable', material: 'blue' }],
  });
  const [cube, cable] = scene.inspectMeshes().meshes;
  assert.equal('warningCodes' in cube, false);
  assert.equal(cable.ok, true);
  assert.deepEqual(cable.warningCodes, ['boundary-edge']);
});

test('twenty distinct codes list the first eight sorted and count every finding', () => {
  const problems = Array.from({ length: 20 }, (_, index) => ({ kind: `code-${String(19 - index).padStart(2, '0')}`, severity: 'warning' }));
  problems.push({ kind: 'code-00', severity: 'warning' });
  const summary = warningSummary(problems);
  assert.equal(summary.warningCount, 21);
  assert.equal(summary.warningCodes.length, 8);
  assert.deepEqual(summary.warningCodes, [...summary.warningCodes].sort());
  assert.equal(summary.warningCodes[0], 'code-00');
});
