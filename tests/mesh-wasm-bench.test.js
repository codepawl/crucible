import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BENCH_PATH = join(ROOT, 'bench', 'mesh-wasm', 'bench.mjs');

test('bench/mesh-wasm/bench.mjs --quick --json produces finite speedup metrics and clean manifold outputs', () => {
  const cleanEnvironment = { ...process.env, NODE_V8_COVERAGE: '' };
  const stdout = execFileSync(process.execPath, [BENCH_PATH, '--quick', '--json'], {
    cwd: ROOT,
    env: cleanEnvironment,
    encoding: 'utf8',
    timeout: 60000,
  });
  const report = JSON.parse(stdout);
  assert.equal(report.quick, true);
  assert.equal(report.runs, 1);
  assert.ok(report.meshTriangles >= 1000);
  assert.equal(report.capabilities.kernel.wasm, true);
  assert.equal(report.capabilities.kernel.simd, true);
  assert.equal(report.capabilities.pool.workers, true);
  assert.ok(Number.isFinite(report.totalJsMs) && report.totalJsMs > 0);
  assert.ok(Number.isFinite(report.totalWasmMs) && report.totalWasmMs > 0);
  assert.ok(Number.isFinite(report.overallSpeedup) && report.overallSpeedup > 0);
  assert.ok(Number.isFinite(report.jsVsWasm200kSpeedup) && report.jsVsWasm200kSpeedup > 0);

  const expectedIds = [
    'quad_flow_retopo',
    'decimate_barriers',
    'simplify_lod',
    'semantic_segment',
    'meshopt_pack',
    'map_bake_ao_curvature',
  ];
  assert.deepEqual(report.workloads.map(entry => entry.id), expectedIds);
  for (const entry of report.workloads) {
    assert.ok(Number.isFinite(entry.jsMs) && entry.jsMs > 0, `${entry.id} jsMs`);
    assert.ok(Number.isFinite(entry.wasmMs) && entry.wasmMs > 0, `${entry.id} wasmMs`);
    assert.ok(Number.isFinite(entry.speedup) && entry.speedup > 0, `${entry.id} speedup`);
    assert.equal(entry.verification.lintErrors, 0, `${entry.id} lintErrors`);
    assert.equal(entry.verification.nonManifoldFindings, 0, `${entry.id} nonManifoldFindings`);
  }
});
