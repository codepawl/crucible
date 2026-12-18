import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { assetDiagnostics } from '../src/agent-diagnostics.js';
import { createFinding, FINDING_SEVERITIES, isFinding, withFindingContract } from '../src/finding-contract.js';
import { DIAGNOSTIC_SEVERITIES } from '../src/diagnostic-bag.js';
import { framingProblems } from '../src/frame-checks.js';
import { createMeshData } from '../src/mesh.js';
import { lintMesh } from '../src/mesh-lint.js';
import { compileScene, lintScene } from '../packages/linter/index.mjs';

const VALID = { id: 'floating-part', severity: 'warning', message: 'Part a floats.', where: 'a', fix: 'Move it down.' };

function assertContract(finding) {
  assert.ok(isFinding(finding), `not a finding: ${JSON.stringify(finding)}`);
  assert.ok(FINDING_SEVERITIES.includes(finding.severity));
  for (const field of ['id', 'message', 'where', 'fix']) {
    assert.equal(typeof finding[field], 'string', field);
    assert.ok(finding[field].length > 0, field);
  }
}

test('the constructor returns the five contract fields and keeps extra details', () => {
  assert.deepEqual(createFinding({ ...VALID, count: 3 }), { ...VALID, count: 3 });
  assert.deepEqual(FINDING_SEVERITIES, DIAGNOSTIC_SEVERITIES);
});

test('the constructor names the field that is wrong and what to pass', () => {
  assert.throws(() => createFinding({ ...VALID, id: '' }), /non-empty string id.*rule name/);
  assert.throws(() => createFinding({ ...VALID, severity: 'warn' }), /severity must be one of error, warning, info, got "warn"/);
  assert.throws(() => createFinding({ ...VALID, message: undefined }), /non-empty string message/);
  assert.throws(() => createFinding({ ...VALID, where: ' ' }), /non-empty string where.*"scene"/);
  assert.throws(() => createFinding({ ...VALID, fix: 3 }), /non-empty string fix.*next action/);
  assert.throws(() => createFinding(), /non-empty string id/);
});

test('an old entry is lifted by renaming code, target and fix_hint and keeps its other fields', () => {
  const lifted = withFindingContract({ code: 'FLOATING', severity: 'warning', message: 'm', node_id: 'a', fix_hint: 'f', measured: 2 });
  assert.deepEqual(lifted, { id: 'FLOATING', severity: 'warning', message: 'm', where: 'a', fix: 'f', code: 'FLOATING', node_id: 'a', fix_hint: 'f', measured: 2 });
});

test('linter findings follow the contract and keep code, node_id and fix_hint', () => {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'red', color: [0.8, 0.2, 0.2] }],
    nodes: [{ id: 'cube', geometry: 'missing', material: 'red' }],
  };
  const result = compileScene({ recipe, parts: [] });
  assert.ok(result.findings.length > 0);
  for (const finding of result.findings) {
    assertContract(finding);
    assert.equal(finding.id, finding.code);
    assert.equal(finding.where, finding.node_id);
    assert.equal(finding.fix, finding.fix_hint);
  }
  assert.equal(lintScene({ recipe, parts: [], revision: 0 }).stage, 'linter');
});

test('scene diagnostics follow the contract and keep kind and target', () => {
  const found = assetDiagnostics({ assetId: 'robot', warnings: ['KHR_materials_sheen is not drawn'], skinnedParts: 2, jointCount: 0, clipCount: 0 });
  assert.deepEqual(found.map(finding => finding.id), ['unsupported-asset-feature', 'rig-without-joints', 'asset-without-clips']);
  for (const finding of found) {
    assertContract(finding);
    assert.equal(finding.id, finding.kind);
    assert.equal(finding.where, 'robot');
    assert.equal(finding.target, 'robot');
  }
});

test('render frame checks follow the contract and keep kind and target', () => {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'red', color: [0.8, 0.2, 0.2] }],
    nodes: [{ id: 'cube', geometry: 'box', material: 'red' }],
    camera: { eye: [3, 2, 4], target: [30, 2, -40], fov: 45 },
  };
  const scene = createAgentScene(recipe);
  const problems = framingProblems({ camera: scene.camera, aspect: 1, boxes: scene.worldBounds() });
  assert.equal(problems.length, 1);
  assertContract(problems[0]);
  assert.equal(problems[0].id, 'subject-out-of-frame');
  assert.equal(problems[0].id, problems[0].kind);
  assert.equal(problems[0].where, problems[0].target);
});

test('mesh gate problems follow the contract and keep kind, count and sample', () => {
  const quad = createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceOffsets: new Uint32Array([0, 4]),
    cornerVertices: new Uint32Array([0, 1, 2, 3]),
  });
  const { problems } = lintMesh(quad);
  const boundary = problems.find(problem => problem.kind === 'boundary-edge');
  assert.ok(boundary);
  for (const problem of problems) {
    assertContract(problem);
    assert.equal(problem.id, problem.kind);
  }
  assert.equal(boundary.count, 4);
  assert.equal(boundary.where, 'mesh');
  assert.match(boundary.message, /^4 boundary-edge/);
});
