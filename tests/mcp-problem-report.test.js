import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createCallLogger } from '../scripts/mcp-call-log.mjs';
import { createProblemReporter, MAX_PROBLEM_ENTRIES, MAX_PROBLEM_MESSAGE_BYTES, normalizeProblemMessage, replaceFileAtomically } from '../scripts/mcp-problem-report.mjs';

const PROBLEM_MODULE = new URL('../scripts/mcp-problem-report.mjs', import.meta.url).href;

const runtime = {
  activeSessionId: () => null,
  async close() {},
  async inspect() {
    return { assets: [] };
  },
  async dispose() {
    throw new Error('No scene is active.');
  },
};

async function temporaryReportPath(context) {
  const directory = await mkdtemp(join(tmpdir(), 'crucible-problem-report-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'problems.json');
}

async function connect(context) {
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'problem-report-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

const readReport = reportPath => JSON.parse(readFileSync(reportPath, 'utf8'));
const failureOf = text => async () => ({ isError: true, content: [{ type: 'text', text }] });

test('with no report path nothing is created', () => {
  assert.equal(createCallLogger(undefined, { problemReportPath: undefined }), null);
  assert.equal(createProblemReporter(undefined), null);
});

test('a run with no failures writes no report', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  await logCall('scene_inspect', async () => ({ content: [{ type: 'text', text: '{}' }] }));
  logCall.flushProblemReport();
  assert.equal(existsSync(reportPath), false);
});

test('repeated failures group by tool and message with call numbers, not times', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  await logCall('scene_apply', failureOf('scene_apply failed: unknown node'));
  await logCall('scene_inspect', async () => ({ content: [{ type: 'text', text: '{}' }] }));
  await logCall('scene_apply', failureOf('scene_apply failed: unknown node'));
  await logCall('scene_look', failureOf('scene_look failed: no scene'));
  logCall.flushProblemReport();
  const report = readReport(reportPath);
  assert.equal(report.calls, 4);
  assert.equal(report.failedCalls, 3);
  assert.deepEqual(report.problems, [
    { tool: 'scene_apply', message: 'scene_apply failed: unknown node', count: 2, firstCall: 1, lastCall: 3 },
    { tool: 'scene_look', message: 'scene_look failed: no scene', count: 1, firstCall: 4, lastCall: 4 },
  ]);
});

test('the same calls write the same bytes', async context => {
  const firstPath = await temporaryReportPath(context);
  const secondPath = await temporaryReportPath(context);
  for (const reportPath of [firstPath, secondPath]) {
    const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
    await logCall('scene_apply', failureOf('bad'));
    await logCall('mesh_edit', async () => { throw new Error('boom'); }).catch(() => {});
    logCall.flushProblemReport();
  }
  assert.equal(readFileSync(firstPath, 'utf8'), readFileSync(secondPath, 'utf8'));
});

test('a thrown error is recorded and still thrown', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  await assert.rejects(() => logCall('mesh_edit', async () => { throw new Error('boom'); }), /boom/);
  logCall.flushProblemReport();
  assert.equal(readReport(reportPath).problems[0].message, 'boom');
});

test('distinct problems stop at the entry cap and the rest are only counted', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let index = 0; index < MAX_PROBLEM_ENTRIES + 7; index += 1) {
    record('scene_apply', `problem ${letters[index % 26]}${letters[Math.floor(index / 26)]}`);
  }
  record.flush();
  const report = readReport(reportPath);
  assert.equal(report.problems.length, MAX_PROBLEM_ENTRIES);
  assert.equal(report.otherFailedCalls, 7);
  assert.equal(report.failedCalls, MAX_PROBLEM_ENTRIES + 7);
  assert.ok(statSync(reportPath).size < 32 * 1024);
});

test('a long message is cut on a whole character at the byte cap', () => {
  const long = normalizeProblemMessage('x '.repeat(500));
  assert.ok(Buffer.byteLength(long) <= MAX_PROBLEM_MESSAGE_BYTES);
  const emoji = normalizeProblemMessage(`${'x '.repeat(99)}\u{1F600}`);
  assert.ok(Buffer.byteLength(emoji) <= MAX_PROBLEM_MESSAGE_BYTES);
  assert.ok(!emoji.includes('\u{1F600}'));
  assert.ok(!/[\ud800-\udfff]/.test(normalizeProblemMessage('\u00e9'.repeat(150))));
});

const SECRET_CASES = [
  ['failed at /Users/an/Documents/x.glb now', ['Users', 'Documents', 'x.glb']],
  ['C:\\Users\\An Nguyen\\a.glb bad', ['Nguyen', 'An ', 'a.glb']],
  ['C:/Users/bob/a', ['bob']],
  ['file:///Users/an/a.glb', ['Users', 'a.glb']],
  ['/Users/an/My Docs/secret file.glb', ['Docs', 'secret', 'My']],
  ['bad ../../etc/passwd and ../secret/x.json', ['passwd', 'secret', 'x.json']],
  ['key sk-ant-api03-abcDEF123 short', ['abcDEF', 'api03']],
  ['sk-proj-abcdefghijklmnopqrstuvwxyz0123456789', ['proj', 'abcdef']],
  ['ghp_abcdefghijklmnopqrstuvwxyz0123456789AB', ['abcdef']],
  ['Authorization: Bearer abc.def.ghi', ['abc', 'def', 'ghi']],
  ['Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig', ['eyJ', 'sig']],
  ['deadbeef0123456789abcdef0123456789', ['deadbeef']],
  ['mail an@codepawl.com ok', ['an@', 'codepawl']],
  ['https://api.x.com/v1/a?token=abc123&user=an', ['api.x.com', 'abc123', 'http']],
  ['the folder /Users/an/My Docs/secret stuff holds it, so retry', ['Users', 'Docs', 'secret']],
  ['cannot read C:\\Users\\An Nguyen\\My Models\\a.glb', ['Nguyen', 'Models', 'a.glb']],
  ['cannot open /Users/an/My Docs/a.glb: file is locked', ['Users', 'Docs', 'a.glb']],
  ['copy /home/alice/one.glb to /home/bob/two.glb', ['alice', 'bob', 'one.glb', 'two.glb']],
  ['auth failed with token=abcdefghijklmnopqrstuvwxyz and more', ['abcdefghijkl']],
  ['bad value "my secret value" for field', ['my secret']],
  ['bad "hunter2 \\" pass" x', ['hunter', 'pass']],
  ['"abc\\"hunter2"', ['hunter']],
  ['can\'t read hunter2 now', ['hunter']],
  ['key sk_live_abc and pk_test_xyz and rk_live_q', ['live', 'abc', 'xyz']],
  ['line one\nhunter-line\ttab \u0085 next', ['\n', '\t', '\u0085']],
];

test('redaction keeps the shape of a message and no secret fragment', () => {
  for (const [input, fragments] of SECRET_CASES) {
    const output = normalizeProblemMessage(input);
    for (const fragment of fragments) {
      assert.ok(!output.includes(fragment), `"${fragment}" leaked from ${JSON.stringify(input)}: ${JSON.stringify(output)}`);
    }
  }
});

test('field and node names stay, numbers become <n> and near duplicates match', () => {
  assert.equal(normalizeProblemMessage('"radius" must be a number from 0 to 10'), '"radius" must be a number from <n> to <n>');
  assert.equal(normalizeProblemMessage('unknown node "wheel-1"'), 'unknown node "wheel-<n>"');
  assert.equal(normalizeProblemMessage('node 0 missing at index 0'), normalizeProblemMessage('node 7 missing at index 21'));
});

test('five failures that differ only in numbers make one group', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  for (let index = 0; index < 5; index += 1) {
    record('scene_apply', `node ${index} missing at index ${index * 7}`);
  }
  record.flush();
  const report = readReport(reportPath);
  assert.equal(report.problems.length, 1);
  assert.equal(report.problems[0].count, 5);
});

test('60 groups of worst-case messages stay under the documented 32 KB', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  for (let index = 0; index < 60; index += 1) {
    const worstCase = `${'\\'.repeat(100)}${'x'.repeat(index)}${'\n'.repeat(60)}${'"'.repeat(40)}`;
    record('scene_create_asset', `${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))} ${worstCase}`);
  }
  record.flush();
  const reportBytes = readFileSync(reportPath);
  assert.ok(reportBytes.length < 32 * 1024, `size ${reportBytes.length}`);
  assert.ok(!reportBytes.toString('utf8').includes('\\n\\n\\n'));
});

test('a symbolic link planted at a temp name is never written through and the report lands', async context => {
  const reportPath = await temporaryReportPath(context);
  const folder = join(reportPath, '..');
  const victim = join(folder, 'victim.txt');
  writeFileSync(victim, 'VICTIM');
  symlinkSync(victim, join(folder, '.problems.json.planted.tmp'));
  const suffixes = ['planted', 'fresh'];
  replaceFileAtomically(reportPath, '{"ok":true}\n', () => suffixes.shift());
  assert.equal(readFileSync(victim, 'utf8'), 'VICTIM');
  assert.deepEqual(readReport(reportPath), { ok: true });
  assert.deepEqual(readdirSync(folder).sort(), ['.problems.json.planted.tmp', 'problems.json', 'victim.txt']);
});

test('a relative path is refused with what to pass', () => {
  assert.throws(() => createProblemReporter('problems.json'), /must be an absolute file path.*Got "problems.json"/);
});

test('a symbolic link or a directory as the target stops startup', async context => {
  const reportPath = await temporaryReportPath(context);
  const folder = join(reportPath, '..');
  const realFile = join(folder, 'real.json');
  writeFileSync(realFile, 'ORIGINAL');
  symlinkSync(realFile, reportPath);
  assert.throws(() => createProblemReporter(reportPath), /not a symbolic link\. Pass a new file path/);
  const directoryPath = join(folder, 'folder-target');
  mkdirSync(directoryPath);
  assert.throws(() => createProblemReporter(directoryPath), /not a directory\. Pass a new file path/);
  assert.equal(readFileSync(realFile, 'utf8'), 'ORIGINAL');
});

test('a target that becomes a symbolic link is skipped, not written through', async context => {
  const reportPath = await temporaryReportPath(context);
  const realFile = join(reportPath, '..', 'real.json');
  writeFileSync(realFile, 'ORIGINAL');
  const record = createProblemReporter(reportPath);
  symlinkSync(realFile, reportPath);
  record('scene_apply', 'bad');
  record.flush();
  assert.equal(readFileSync(realFile, 'utf8'), 'ORIGINAL');
});

test('a write replaces the file atomically and leaves no temp file', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  record('scene_apply', 'first');
  record.flush();
  record('scene_apply', 'second');
  record.flush();
  assert.equal(readReport(reportPath).failedCalls, 2);
  assert.deepEqual(readdirSync(join(reportPath, '..')), ['problems.json']);
});

test('the file waits for the batch, then holds every failure', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  record('scene_apply', 'bad');
  assert.equal(existsSync(reportPath), false);
  for (let index = 0; index < 9; index += 1) {
    record('scene_apply', 'bad');
  }
  assert.equal(readReport(reportPath).failedCalls, 10);
});

test('failures fewer than a batch are written at process exit', async context => {
  const reportPath = await temporaryReportPath(context);
  const script = `import { createProblemReporter } from ${JSON.stringify(PROBLEM_MODULE)}; const record = createProblemReporter(${JSON.stringify(reportPath)}); record('scene_apply', 'bad'); record('scene_apply', 'bad');`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script]);
  assert.equal(result.status, 0, String(result.stderr));
  assert.equal(readReport(reportPath).problems[0].count, 2);
});

test('the server collects a failing tool call into the report', async context => {
  const reportPath = await temporaryReportPath(context);
  const previous = process.env.CRUCIBLE_MCP_PROBLEM_REPORT;
  process.env.CRUCIBLE_MCP_PROBLEM_REPORT = reportPath;
  context.after(() => {
    if (previous === undefined) {
      delete process.env.CRUCIBLE_MCP_PROBLEM_REPORT;
    } else {
      process.env.CRUCIBLE_MCP_PROBLEM_REPORT = previous;
    }
  });
  const client = await connect(context);
  await client.callTool({ name: 'scene_dispose', arguments: {} });
  await client.callTool({ name: 'scene_dispose', arguments: {} });
  await new Promise(resolve => setTimeout(resolve, 1300));
  const report = readReport(reportPath);
  assert.equal(report.problems.length, 1);
  assert.equal(report.problems[0].tool, 'scene_dispose');
  assert.equal(report.problems[0].count, 2);
});
