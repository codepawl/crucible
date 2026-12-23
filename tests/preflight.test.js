import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONCURRENCY, GATES_ONLY_REASON, LAST_PASS_PATH, gatesOnlyFolder, logFolderFor, LEFT_TO_CI_PREFIX, isVersionBump, lastPassRecord, manualChecksFor, needsMachineLock, planChecks, readLastPass, runChecks, shouldRecordPass } from '../scripts/preflight.mjs';

function checkNamed(checks, name) {
  return checks.find(check => check.name === name);
}

test('a docs-only change runs the link check and skips the code gates', () => {
  const checks = planChecks(['docs/guide.md']);
  assert.equal(checkNamed(checks, 'links').skipped, null);
  assert.match(checkNamed(checks, 'size').skipped, /no shipped code/);
  assert.match(checkNamed(checks, 'tool cost').skipped, /no MCP tool code/);
  assert.match(checkNamed(checks, 'change note').skipped, /no change under/);
});

test('a source change without a change note fails the note check', () => {
  const checks = planChecks(['src/camera.js']);
  assert.match(checkNamed(checks, 'change note').failure, /changes\/<issue>\.md/);
  assert.equal(checkNamed(checks, 'size').skipped, null);
});

test('a size note alone does not count as a change note', () => {
  const checks = planChecks(['src/camera.js', 'changes/700.size.md']);
  assert.ok(checkNamed(checks, 'change note').failure);
  const withNote = planChecks(['src/camera.js', 'changes/700.size.md', 'changes/700.md']);
  assert.equal(checkNamed(withNote, 'change note').failure, null);
});

test('a release (version bump) may edit protected files and fold every change note', () => {
  const releasePaths = ['CHANGELOG.md', 'bench/size/budgets.json', 'bench/tool-cost-budgets.json', 'package.json', 'src/version.js', 'changes/700.md'];
  const checks = planChecks(releasePaths, { release: true });
  assert.equal(checkNamed(checks, 'protected files').failure, null);
  assert.match(checkNamed(checks, 'protected files').skipped, /release/);
  assert.equal(checkNamed(checks, 'change note').failure, null);
  assert.equal(isVersionBump('{"version":"0.18.0"}', '{"version":"0.19.0"}'), true);
  assert.equal(isVersionBump('{"version":"0.18.0"}', '{"version":"0.18.0","name":"x"}'), false);
  assert.equal(isVersionBump(null, '{"version":"0.19.0"}'), false);
  const notRelease = planChecks(releasePaths);
  assert.match(checkNamed(notRelease, 'protected files').failure, /CHANGELOG\.md/);
});

test('editing a protected file fails with the alternative', () => {
  const checks = planChecks(['CHANGELOG.md', 'bench/size/budgets.json']);
  const failure = checkNamed(checks, 'protected files').failure;
  assert.match(failure, /CHANGELOG\.md: Add a changes/);
  assert.match(failure, /budgets\.json: Accept a size increase/);
});

test('MCP tool code runs the schema and tool cost checks', () => {
  const checks = planChecks(['src\\agent-scene.js', 'changes/700.md']);
  assert.equal(checkNamed(checks, 'tool schemas').skipped, null);
  assert.equal(checkNamed(checks, 'tool cost').skipped, null);
});

test('the MCP server scripts that shape tool results run the tool cost check', () => {
  for (const path of ['scripts/capabilities-topics.mjs', 'scripts/mcp-server.mjs', 'scripts/tool-examples.mjs']) {
    assert.equal(checkNamed(planChecks([path, 'changes/700.md']), 'tool cost').skipped, null, path);
  }
});

test('--skip-tests skips the build, the tests and the coverage gate', () => {
  const checks = planChecks(['src/camera.js'], { skipTests: true });
  for (const name of ['build library', 'unit tests and coverage', 'coverage gate']) {
    assert.match(checkNamed(checks, name).skipped, /--skip-tests/);
  }
});

test('preflight runs affected tests only when --skip-tests is set', () => {
  const skipped = checkNamed(planChecks(['docs/guide.md'], { skipTests: true, baseRef: 'origin/main' }), 'affected tests');
  assert.equal(skipped.skipped, null);
  assert.deepEqual(skipped.command, ['node', 'scripts/test-affected.mjs', '--base', 'origin/main']);
  const defaultBase = checkNamed(planChecks(['docs/guide.md'], { skipTests: true }), 'affected tests');
  assert.deepEqual(defaultBase.command, ['node', 'scripts/test-affected.mjs']);
  const full = checkNamed(planChecks(['docs/guide.md']), 'affected tests');
  assert.match(full.skipped, /full unit test pass/);
});

test('the pre-push cap reaches test-affected only with --skip-tests', () => {
  const capped = checkNamed(planChecks(['src/shaders.js'], { skipTests: true, baseRef: 'origin/main', affectedCap: 60 }), 'affected tests');
  assert.deepEqual(capped.command, ['node', 'scripts/test-affected.mjs', '--base', 'origin/main', '--cap', '60']);
  assert.equal(capped.skipped, null);
  assert.equal(capped.echoPrefix, LEFT_TO_CI_PREFIX);
  const uncapped = checkNamed(planChecks(['src/shaders.js'], { skipTests: true }), 'affected tests');
  assert.deepEqual(uncapped.command, ['node', 'scripts/test-affected.mjs']);
  const full = checkNamed(planChecks(['src/shaders.js'], { affectedCap: 60 }), 'affected tests');
  assert.match(full.skipped, /full unit test pass/);
});

test('--gates-only skips the affected tests and keeps the cheap gates', () => {
  const paths = ['src/shaders.js', 'docs/guide.md', 'CHANGELOG.md'];
  const checks = planChecks(paths, { skipTests: true, gatesOnly: true });
  assert.equal(checkNamed(checks, 'affected tests').skipped, GATES_ONLY_REASON);
  for (const name of ['links', 'names', 'size']) assert.equal(checkNamed(checks, name).skipped, null, name);
  assert.match(checkNamed(checks, 'protected files').failure, /CHANGELOG\.md/);
  assert.match(checkNamed(checks, 'change note').failure, /no changes\/<issue>\.md/);
  const withoutSkipTests = checkNamed(planChecks(paths, { gatesOnly: true }), 'affected tests');
  assert.match(withoutSkipTests.skipped, /full unit test pass/);
});

test('runChecks copies the left-to-CI line from a check log into its output', async () => {
  const outputs = [];
  const log = `Running 40 of 900 affected test file(s).\n${LEFT_TO_CI_PREFIX} 860 of 900 affected test files.\nok\n`;
  const checks = [{ name: 'affected tests', command: ['node', 'x'], skipped: null, echoPrefix: LEFT_TO_CI_PREFIX, fix: 'fix' }];
  const results = await runChecks(checks, {
    writeOutput: text => outputs.push(text),
    readLog: () => log,
    rootFolder: '/repo',
    runCommand: async () => ({ code: 0, logPath: '/repo/artifacts/preflight/affected-tests.log' }),
  });
  assert.equal(results[0].status, 'ok');
  assert.deepEqual(outputs.filter(text => text.startsWith(LEFT_TO_CI_PREFIX)), [`${LEFT_TO_CI_PREFIX} 860 of 900 affected test files.\n`]);
});

test('a passing run on a clean, unchanged tree against origin/main records its tree', () => {
  const passing = { failed: false, args: ['--skip-tests'], baseRef: 'origin/main', treeBefore: 'abc', treeAfter: 'abc', cleanBefore: true, cleanAfter: true };
  assert.equal(shouldRecordPass(passing), true);
  assert.equal(shouldRecordPass({ ...passing, args: [] }), true, 'a full run records');
  assert.equal(shouldRecordPass({ ...passing, failed: true }), false);
  assert.equal(shouldRecordPass({ ...passing, args: ['--skip-tests', '--gates-only'] }), false, 'a run without tests never records');
  assert.equal(shouldRecordPass({ ...passing, baseRef: 'HEAD' }), false, 'another base can leave nothing to test');
  assert.equal(shouldRecordPass({ ...passing, cleanBefore: false }), false, 'a dirty tree is not the pushed tree');
  assert.equal(shouldRecordPass({ ...passing, cleanAfter: false }), false);
  assert.equal(shouldRecordPass({ ...passing, treeAfter: 'def' }), false, 'a commit during the run moves the tree');
  assert.equal(shouldRecordPass({ ...passing, treeBefore: null, treeAfter: null }), false);
});

test('only a run without tests skips the machine lock', () => {
  assert.equal(needsMachineLock(['--skip-tests', '--gates-only']), false);
  assert.equal(needsMachineLock(['--skip-tests', '--affected-cap', '60']), true);
  assert.equal(needsMachineLock(['--skip-tests']), true);
  assert.equal(needsMachineLock([]), true);
});

test('the last-pass record round-trips and a broken file reads as no pass', () => {
  const folder = mkdtempSync(join(tmpdir(), 'crucible-last-pass-'));
  try {
    assert.equal(readLastPass(folder), null);
    const record = lastPassRecord({ tree: 'abc', args: ['--skip-tests', '--affected-cap', '60'], now: new Date('2026-12-18T00:00:00Z') });
    assert.deepEqual(record, { tree: 'abc', base: 'origin/main', mode: 'skip-tests', capped: true, recordedAt: '2026-12-18T00:00:00.000Z' });
    assert.equal(lastPassRecord({ tree: 'abc', args: [] }).mode, 'full');
    mkdirSync(join(folder, 'artifacts', 'preflight'), { recursive: true });
    writeFileSync(join(folder, LAST_PASS_PATH), JSON.stringify(record));
    assert.deepEqual(readLastPass(folder), record);
    writeFileSync(join(folder, LAST_PASS_PATH), '{not json');
    assert.equal(readLastPass(folder), null);
    writeFileSync(join(folder, LAST_PASS_PATH), '{"tree": 7}');
    assert.equal(readLastPass(folder), null);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('manual GPU checks are pointed out by the files they cover', () => {
  const commands = manualChecksFor(['src/cascaded-shadows.js', 'src/gltf-loader.js']).map(check => check.command);
  assert.deepEqual(commands, ['npm run reference', 'npm run smoke:character']);
  assert.deepEqual(manualChecksFor(['docs/guide.md']), []);
});

test('the names check runs for a changed source file and is skipped for docs', () => {
  assert.equal(checkNamed(planChecks(['src/camera.js']), 'names').skipped, null);
  assert.match(checkNamed(planChecks(['docs/guide.md']), 'names').skipped, /no scanned source/);
});

test('planChecks orders unit tests after build library and build library after package links', () => {
  const checks = planChecks(['src/camera.js', 'docs/guide.md', 'changes/1.md']);
  assert.equal(checkNamed(checks, 'unit tests and coverage').dependsOn, 'build library');
  assert.deepEqual(checkNamed(checks, 'build library').after, ['package links']);
});

test('runChecks runs ready checks concurrently within the concurrency cap and preserves check order', async () => {
  assert.equal(DEFAULT_CONCURRENCY, 4);
  let active = 0;
  let peakActive = 0;
  const delays = new Map([['slow', 40], ['medium', 15], ['fast', 5], ['tail', 5]]);
  const checks = [
    { name: 'inline ok', kind: 'inline', skipped: null, failure: null },
    { name: 'slow', command: ['node', 'slow'], skipped: null },
    { name: 'medium', command: ['node', 'medium'], skipped: null },
    { name: 'fast', command: ['node', 'fast'], skipped: null },
    { name: 'tail', command: ['node', 'tail'], skipped: null },
  ];
  const outputs = [];
  const results = await runChecks(checks, {
    concurrency: 2,
    writeOutput: text => outputs.push(text),
    readLog: () => '',
    rootFolder: '/repo',
    runCommand: async check => {
      active++;
      peakActive = Math.max(peakActive, active);
      await new Promise(resolveWait => setTimeout(resolveWait, delays.get(check.name)));
      active--;
      return { code: 0, logPath: `/repo/artifacts/preflight/${check.name}.log` };
    },
  });
  assert.equal(peakActive, 2);
  assert.deepEqual(results.map(result => result.name), ['inline ok', 'slow', 'medium', 'fast', 'tail']);
  assert.deepEqual(results.map(result => result.status), ['ok', 'ok', 'ok', 'ok', 'ok']);
});

test('runChecks skips dependents on failure but still runs after-ordered checks when the prior check fails', async () => {
  const events = [];
  const checks = [
    { name: 'package links', command: ['node', 'links'], skipped: null, fix: 'fix links' },
    { name: 'build library', command: ['node', 'build'], skipped: null, after: ['package links'], fix: 'fix build' },
    { name: 'unit tests', command: ['node', 'test'], skipped: null, dependsOn: 'build library', fix: 'fix tests' },
    { name: 'coverage gate', command: ['node', 'cov'], skipped: null, dependsOn: 'unit tests', fix: 'fix cov' },
  ];
  const outputs = [];
  const results = await runChecks(checks, {
    concurrency: 4,
    writeOutput: text => outputs.push(text),
    readLog: path => `line 1 of ${path}\nline 2 of ${path}\n`,
    rootFolder: '/repo',
    runCommand: async check => {
      events.push(`start:${check.name}`);
      await new Promise(resolveWait => setTimeout(resolveWait, check.name === 'package links' ? 20 : 5));
      events.push(`end:${check.name}`);
      return { code: check.name === 'unit tests' ? 0 : 1, logPath: `/repo/artifacts/preflight/${check.name}.log` };
    },
  });
  assert.ok(events.indexOf('end:package links') < events.indexOf('start:build library'), 'build library waited for package links');
  assert.deepEqual(results.map(result => result.status), ['fail', 'fail', 'skip', 'skip']);
  assert.equal(results[2].detail, 'build library did not pass');
  assert.equal(results[3].detail, 'unit tests did not pass');
  assert.ok(outputs.some(text => text.includes('line 2 of /repo/artifacts/preflight/package links.log')));
});

test('a --gates-only run keeps its logs and site build apart from a full run in the same checkout', () => {
  const paths = ['src/shaders.js'];
  const fullBuild = checkNamed(planChecks(paths, { skipTests: true }), 'site build').command;
  assert.deepEqual(fullBuild, ['npm', 'run', 'check:site-build']);
  const gatesOnlyBuild = checkNamed(planChecks(paths, { skipTests: true, gatesOnly: true }), 'site build').command;
  assert.ok(gatesOnlyBuild.includes('--bypass-lock'), 'the gates-only build must not trip on a running full build');
  assert.equal(gatesOnlyBuild[gatesOnlyBuild.indexOf('--outDir') + 1], `${gatesOnlyFolder()}/site-check`);
  assert.equal(gatesOnlyFolder(42), 'artifacts/preflight/gates-only-42');
  const fullLogs = logFolderFor(['--skip-tests']);
  const gatesOnlyLogs = logFolderFor(['--skip-tests', '--gates-only'], 42);
  assert.notEqual(gatesOnlyLogs, fullLogs);
  assert.match(gatesOnlyLogs.replace(/\\/g, '/'), /artifacts\/preflight\/gates-only-42$/);
});

test('manualChecksFor matches backend parity for render modules and shader files anywhere', () => {
  for (const path of ['src/glaze-webgpu.js', 'src/fog-shader.js']) {
    assert.ok(manualChecksFor([path]).some(check => check.command === 'npm run parity:backends'), path);
  }
});
