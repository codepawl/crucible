import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createCallLogger } from '../scripts/mcp-call-log.mjs';
import { createProblemReporter, MAX_PROBLEM_ENTRIES, MAX_PROBLEM_MESSAGE_BYTES, normalizeProblemMessage } from '../scripts/mcp-problem-report.mjs';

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

test('with no report path nothing is written, even after failures', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: undefined });
  assert.equal(logCall, null);
  const record = createProblemReporter(undefined);
  assert.equal(record, null);
  assert.equal(existsSync(reportPath), false);
});

test('a run with no failures writes no report', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  await logCall('scene_inspect', async () => ({ content: [{ type: 'text', text: '{}' }] }));
  assert.equal(existsSync(reportPath), false);
});

test('repeated failures group by tool and message with call numbers, not times', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  const fail = text => async () => ({ isError: true, content: [{ type: 'text', text }] });
  await logCall('scene_apply', fail('scene_apply failed: unknown node'));
  await logCall('scene_inspect', async () => ({ content: [{ type: 'text', text: '{}' }] }));
  await logCall('scene_apply', fail('scene_apply failed: unknown node'));
  await logCall('scene_look', fail('scene_look failed: no scene'));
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
    await logCall('scene_apply', async () => ({ isError: true, content: [{ type: 'text', text: 'bad' }] }));
    await logCall('mesh_edit', async () => { throw new Error('boom'); }).catch(() => {});
  }
  assert.equal(readFileSync(firstPath, 'utf8'), readFileSync(secondPath, 'utf8'));
});

test('a thrown error is recorded and still thrown', async context => {
  const reportPath = await temporaryReportPath(context);
  const logCall = createCallLogger(undefined, { problemReportPath: reportPath });
  await assert.rejects(() => logCall('mesh_edit', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(readReport(reportPath).problems[0].message, 'boom');
});

test('distinct problems stop at the entry cap and the rest are only counted', async context => {
  const reportPath = await temporaryReportPath(context);
  const record = createProblemReporter(reportPath);
  for (let index = 0; index < MAX_PROBLEM_ENTRIES + 7; index += 1) {
    record('scene_apply', `problem number ${index}`);
  }
  const report = readReport(reportPath);
  assert.equal(report.problems.length, MAX_PROBLEM_ENTRIES);
  assert.equal(report.otherFailedCalls, 7);
  assert.equal(report.failedCalls, MAX_PROBLEM_ENTRIES + 7);
  assert.ok(statSync(reportPath).size < 32 * 1024);
});

test('a long message is cut to the byte cap and paths and tokens are removed', () => {
  const long = normalizeProblemMessage('x '.repeat(500));
  assert.ok(Buffer.byteLength(long) <= MAX_PROBLEM_MESSAGE_BYTES);
  const scrubbed = normalizeProblemMessage('cannot read /Users/someone/secret/model.glb with key abcdefghijklmnopqrstuvwxyz0123');
  assert.equal(scrubbed, 'cannot read <path> with key <token>');
});

test('a relative report path is refused with what to pass', () => {
  assert.throws(() => createProblemReporter('problems.json'), /must be an absolute file path.*Got "problems.json"/);
});

test('the server writes a report for a failing tool call and counts the repeat', async context => {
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
  const report = readReport(reportPath);
  assert.equal(report.problems.length, 1);
  assert.equal(report.problems[0].tool, 'scene_dispose');
  assert.equal(report.problems[0].count, 2);
});
