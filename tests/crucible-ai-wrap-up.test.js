import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentCommand } from '../bin/crucible-agent.mjs';
import {
  WRAP_UP_MAX_TURNS_BEFORE_LIMIT,
  buildWrapUpNotice,
  wrapUpThresholdTurns,
} from '../bin/crucible-agent-wrap-up.mjs';

const NOTICE_MARKER = 'Notice: this run has';

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
}

function anthropicAnswer(turnNumber, finishAtTurn) {
  if (turnNumber >= finishAtTurn) {
    return jsonResponse({ content: [{ type: 'text', text: 'All done.' }], usage: {} });
  }
  return jsonResponse({
    content: [{ type: 'tool_use', id: `t${turnNumber}`, name: 'scene_apply', input: { operations: [{ n: turnNumber }] } }],
    usage: {},
  });
}

function openAiAnswer(turnNumber, finishAtTurn) {
  if (turnNumber >= finishAtTurn) {
    return jsonResponse({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'All done.' } }], usage: {} });
  }
  return jsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: `t${turnNumber}`, type: 'function', function: { name: 'scene_apply', arguments: JSON.stringify({ operations: [{ n: turnNumber }] }) } }],
      },
    }],
    usage: {},
  });
}

function openAiResponsesAnswer(turnNumber, finishAtTurn) {
  if (turnNumber >= finishAtTurn) {
    return jsonResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'All done.' }] }], usage: {} });
  }
  return jsonResponse({
    status: 'completed',
    output: [{ type: 'function_call', call_id: `t${turnNumber}`, name: 'scene_apply', arguments: JSON.stringify({ operations: [{ n: turnNumber }] }) }],
    usage: {},
  });
}

const FAKE_ROUTES = {
  anthropic: { arguments: ['--provider', 'anthropic'], answer: anthropicAnswer },
  openai: { arguments: ['--provider', 'openai', '--api-format', 'openai'], answer: openAiAnswer },
  'openai-responses': { arguments: ['--provider', 'openai'], answer: openAiResponsesAnswer },
};

async function runFakeAgent({ maxTurns, finishAtTurn, route = 'anthropic' }) {
  const directory = await mkdtemp(join(tmpdir(), 'crucible-wrap-up-'));
  const requestBodies = [];
  const errors = [];
  try {
    const outPath = join(directory, 'scene.json');
    const sessionPath = join(directory, 'session.json');
    const fakeRoute = FAKE_ROUTES[route];
    const exitCode = await runAgentCommand(
      ['edit', '--max-turns', String(maxTurns), '--out', outPath, '--session', sessionPath, '--tools', 'scene_apply', '--no-stream', ...fakeRoute.arguments],
      {
        environment: { CRUCIBLE_CONFIG_DIR: directory, ANTHROPIC_API_KEY: 'test-key', OPENAI_API_KEY: 'test-key' },
        installSignalHandlers: false,
        log: () => {},
        error: line => errors.push(line),
        sleep: async () => {},
        fetchImplementation: async (url, init) => {
          requestBodies.push(init.body);
          const turnNumber = requestBodies.length;
          return fakeRoute.answer(turnNumber, finishAtTurn);
        },
        createMcpClient: async () => ({
          tools: [{ name: 'scene_apply', description: '', input_schema: { type: 'object' } }],
          rawTools: [{ name: 'scene_apply', inputSchema: { type: 'object' } }],
          callTool: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
          exportAndWriteRecipe: async path => writeFile(path, '{"edited":true}'),
          close: async () => {},
        }),
      },
    );
    return { exitCode, requestBodies, errors: errors.join('\n'), outPath, sessionPath };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function turnsWithNotice(requestBodies) {
  return requestBodies
    .map((body, index) => (body.includes(NOTICE_MARKER) ? index + 1 : null))
    .filter(turn => turn !== null);
}

test('the threshold is 20 percent of the limit, at least 1 turn and at most the cap', () => {
  assert.equal(wrapUpThresholdTurns(10), 2);
  assert.equal(wrapUpThresholdTurns(3), 1);
  assert.equal(wrapUpThresholdTurns(1), 1);
  assert.equal(wrapUpThresholdTurns(30), 6);
  assert.equal(wrapUpThresholdTurns(60), WRAP_UP_MAX_TURNS_BEFORE_LIMIT);
});

test('with a limit of 10 the notice appears once, on turn 9, with the right count', async () => {
  const { requestBodies } = await runFakeAgent({ maxTurns: 10, finishAtTurn: 99 });
  assert.equal(requestBodies.length, 10);
  assert.equal(requestBodies[8].split(NOTICE_MARKER).length - 1, 1);
  assert.match(requestBodies[8], /this run has 2 turns left, counting this one \(limit 10\)/);
  assert.equal(requestBodies[9].split(NOTICE_MARKER).length - 1, 1, 'turn 10 carries the same notice in its history, no second one');
  assert.equal(requestBodies[7].includes(NOTICE_MARKER), false);
  assert.equal(requestBodies[9].includes('this run has 1 turn'), false);
});

test('with a limit of 3 the notice appears once, on turn 3', async () => {
  const { requestBodies } = await runFakeAgent({ maxTurns: 3, finishAtTurn: 99 });
  assert.equal(requestBodies.length, 3);
  assert.deepEqual(turnsWithNotice(requestBodies), [3]);
  assert.match(requestBodies[2], /this run has 1 turn left, counting this one \(limit 3\)/);
});

test('the OpenAI route carries the notice as a user message after the tool results', async () => {
  const { requestBodies } = await runFakeAgent({ maxTurns: 10, finishAtTurn: 99, route: 'openai' });
  assert.equal(requestBodies.length, 10);
  assert.equal(requestBodies[8].split(NOTICE_MARKER).length - 1, 1);
  assert.equal(requestBodies[7].includes(NOTICE_MARKER), false);
  const messages = JSON.parse(requestBodies[8]).messages;
  assert.equal(messages.at(-2).role, 'tool');
  assert.equal(messages.at(-1).role, 'user');
  assert.match(messages.at(-1).content, /^Notice: this run has 2 turns left/);
});

test('the OpenAI Responses route carries the notice as a user input item after the tool output', async () => {
  const { requestBodies } = await runFakeAgent({ maxTurns: 10, finishAtTurn: 99, route: 'openai-responses' });
  assert.equal(requestBodies.length, 10);
  assert.equal(requestBodies[8].split(NOTICE_MARKER).length - 1, 1);
  assert.equal(requestBodies[7].includes(NOTICE_MARKER), false);
  const input = JSON.parse(requestBodies[8]).input;
  assert.equal(input.at(-2).type, 'function_call_output');
  assert.equal(input.at(-1).role, 'user');
  assert.match(input.at(-1).content, /^Notice: this run has 2 turns left/);
});

test('a run that ends at turn 2 of 10 sends the same request bodies as one with a limit that is never near', async () => {
  const nearLimit = await runFakeAgent({ maxTurns: 10, finishAtTurn: 2 });
  const farFromLimit = await runFakeAgent({ maxTurns: 60, finishAtTurn: 2 });
  assert.equal(nearLimit.requestBodies.length, 2);
  assert.deepEqual(nearLimit.requestBodies, farFromLimit.requestBodies);
  assert.deepEqual(turnsWithNotice(nearLimit.requestBodies), []);
  assert.equal(nearLimit.exitCode, 0);
});

test('earlier messages are never rewritten: turn 9 starts with the exact body prefix of turn 8', async () => {
  const { requestBodies } = await runFakeAgent({ maxTurns: 10, finishAtTurn: 99 });
  const earlierMessages = JSON.parse(requestBodies[7]).messages;
  const laterMessages = JSON.parse(requestBodies[8]).messages;
  assert.deepEqual(laterMessages.slice(0, earlierMessages.length), earlierMessages);
});

test('the notice names no outside product', () => {
  const notice = buildWrapUpNotice({ turnIndex: 8, maxTurns: 10 });
  assert.doesNotMatch(notice, /blender|unity|unreal|godot|maya|houdini|cinema 4d|claude|anthropic|openai|gpt/i);
});

test('at the limit the final message names the limit, what was saved and how to continue', async () => {
  const { exitCode, errors, outPath, sessionPath } = await runFakeAgent({ maxTurns: 3, finishAtTurn: 99 });
  assert.equal(exitCode, 1);
  assert.match(errors, /Stopped at the --max-turns limit \(3 turns\) before the model finished\./);
  assert.ok(errors.includes(`Your scene edits so far are saved to ${outPath}.`));
  assert.ok(errors.includes(`Pass a higher --max-turns up to 60 to continue with --session ${sessionPath}.`));
});
