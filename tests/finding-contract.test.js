import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createFinding, FINDING_SEVERITIES, isFinding, liftFindings, NO_FIX_KNOWN, withFindingContract } from '../src/finding-contract.js';
import { DIAGNOSTIC_SEVERITIES } from '../src/diagnostic-bag.js';
import { framingProblems, mergeFrameDiagnostics } from '../src/frame-checks.js';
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

test('scene_inspect diagnostics follow the contract and keep kind and target', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'pond', tag: 'water', clearcoat: 1 }],
    nodes: [{ id: 'cube', geometry: 'box', material: 'pond' }],
  });
  const found = scene.inspect().diagnostics.filter(finding => finding.kind === 'ignored-material-field');
  assert.equal(found.length, 1);
  assertContract(found[0]);
  assert.equal(found[0].id, found[0].kind);
  assert.equal(found[0].where, 'pond');
  assert.equal(found[0].target, 'pond');
});

test('a diagnostic with no fix gets the no-fix line instead of crashing the read', () => {
  const [lifted] = liftFindings([{ kind: 'sky-trace-stopped', severity: 'warning', target: 'environment', message: 'Stopped.', fix: undefined }]);
  assertContract(lifted);
  assert.equal(lifted.fix, NO_FIX_KNOWN);
});

test('render job diagnostics follow the contract and keep kind and target', () => {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'red', color: [0.8, 0.2, 0.2] }],
    nodes: [{ id: 'cube', geometry: 'box', material: 'red' }],
    camera: { eye: [3, 2, 4], target: [30, 2, -40], fov: 45 },
  };
  const scene = createAgentScene(recipe);
  const metrics = {};
  mergeFrameDiagnostics(metrics, framingProblems({ camera: scene.camera, aspect: 1, boxes: scene.worldBounds() }));
  assert.equal(metrics.diagnostics.length, 1);
  const [problem] = metrics.diagnostics;
  assertContract(problem);
  assert.equal(problem.id, 'subject-out-of-frame');
  assert.equal(problem.id, problem.kind);
  assert.equal(problem.where, problem.target);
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

test('lifting an incomplete entry degrades instead of throwing, and createFinding stays strict', () => {
  const bare = withFindingContract({ kind: 'odd' });
  assert.deepEqual(bare, { kind: 'odd', id: 'odd', severity: 'warning', message: 'Finding odd gave no message.', where: 'scene', fix: NO_FIX_KNOWN });
  assertContract(bare);
  assertContract(withFindingContract({ code: 'X', severity: 'fatal', message: '  ', target: '', fix: '' }));
  assert.equal(withFindingContract({ code: 'X', severity: 'fatal' }).severity, 'warning');
  assert.equal(withFindingContract({}).id, 'unnamed-finding');
  assert.equal(withFindingContract({ kind: 'k', severity: 'info' }, { message: 'from fallback', where: 'mesh' }).where, 'mesh');
  assert.throws(() => createFinding({ ...VALID, severity: undefined }), /severity must be one of/);
});

test('a numeric target such as a particle system index becomes a string where and stays numeric in target', () => {
  const lifted = withFindingContract({ kind: 'particle-stuck', severity: 'warning', target: 3, message: 'm' });
  assert.equal(lifted.where, '3');
  assert.equal(lifted.target, 3);
  assertContract(lifted);
});

test('mergeFrameDiagnostics keeps a frame diagnostic that has no severity', () => {
  const metrics = {};
  mergeFrameDiagnostics(metrics, [{ kind: 'no-severity', target: 7, message: 'm' }]);
  assert.equal(metrics.diagnostics.length, 1);
  assertContract(metrics.diagnostics[0]);
  assert.equal(liftFindings([{ kind: 'a' }]).length, 1);
});
