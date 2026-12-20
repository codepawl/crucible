import assert from 'node:assert/strict';
import test from 'node:test';
import { MCP_TOOL_PRESETS } from '../bin/crucible-mcp-flags.mjs';
import { benchmarkRouting, readSuite } from '../scripts/benchmark-skill-routing.mjs';
import { chooseRoute, routingMenu } from '../scripts/skill-routing-menu.mjs';

const tools = new Set([...MCP_TOOL_PRESETS.export, ...MCP_TOOL_PRESETS.render]);
const cli = ['crucible_inspect', 'crucible_review', 'crucible_convert', 'answer_only'];

test('the routing suites use distinct requests and real action names', () => {
  const requests = new Set();
  for (const split of ['development', 'evaluation', 'transfer']) {
    const suite = readSuite(split);
    assert.ok(new Set(suite.map(row => row[0])).size >= 12);
    assert.deepEqual(new Set(suite.map(row => row[2])), new Set(['build', 'render', 'none']));
    for (const [, request, skill, action] of suite) {
      assert.ok(request.trim() && !requests.has(request), 'Replace duplicate questions with new requests.');
      requests.add(request);
      if (skill === 'none') assert.equal(action, undefined);
      else assert.ok(tools.has(action) || cli.includes(action), `Unknown next action: ${action}`);
    }
  }
});

test('stage one gets descriptions only and stage two follows the prediction, including wrong guesses', async () => {
  const cases = [
    ['en', 'first', 'render', 'scene_render_status'],
    ['en', 'second', 'render', 'scene_render_status'],
    ['en', 'third', 'none'],
    ['en', 'fourth', 'none'],
  ];
  const sources = {
    build: '---\ndescription: first description\n---\nbuild body',
    render: '---\ndescription: second description\n---\nrender body',
  };
  const calls = [];
  const rows = await benchmarkRouting({ cases, sources, complete: async (prompt, stage) => {
    calls.push(stage);
    if (stage === 'select') {
      assert.match(prompt, /first description/);
      assert.doesNotMatch(prompt, /body|scene_render_status/);
      return '{"q1":"build","q2":"render","q3":"none","q4":"other"}';
    }
    assert.match(prompt, new RegExp(stage + ' body'));
    assert.doesNotMatch(prompt, /third|fourth/);
    const requests = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(requests, stage === 'build' ? { q1: 'first' } : { q2: 'second' });
    return '{"q1":"scene_render_status","q2":"scene_render_status"}';
  } });
  assert.deepEqual(calls, ['select', 'build', 'render']);
  assert.deepEqual(rows.map(row => row.passed), [false, true, true, false]);
});

test('malformed predictions count as misses, including unrelated requests', async () => {
  const rows = await benchmarkRouting({ cases: readSuite('evaluation'), complete: async () => 'bad output' });
  assert.ok(rows.every(row => !row.matched && !row.passed));
});

test('a compact menu respects the available tools and leaves unrelated work unassigned', async () => {
  assert.deepEqual([...routingMenu([]).keys()], ['none']);
  const available = ['scene_render_result', 'scene_look'];
  for (const [answer, skill] of [['scene_look', 'build-crucible-scene'], ['scene_render_result', 'render-crucible-media'],
    ['none', 'none'], ['scene_apply', null]]) {
    const result = await chooseRoute(available, 'sample', async (context, choices) => {
      assert.doesNotMatch(context, /scene_apply/);
      assert.deepEqual(choices, ['scene_look', 'scene_render_result', 'none']);
      return { answer };
    });
    assert.equal(result.skill, skill);
  }
});

test('every public MCP tool has a route, filtered to the current server', () => {
  const menu = routingMenu([...tools]);
  assert.deepEqual(new Set(menu.keys()), new Set([...tools, 'none']), 'Add every missing public tool to skills/routing.md.');
  for (const name of tools) {
    const expected = name.startsWith('scene_render_') ? 'render-crucible-media' : 'build-crucible-scene';
    assert.equal(menu.get(name).skill, expected);
    assert.deepEqual([...routingMenu([name]).keys()], [name, 'none']);
  }
  const cases = readSuite('transfer');
  for (const name of tools) assert.ok(cases.some(row => row[3] === name), 'Add a transfer case for ' + name);
});
