import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import {
  buildMcpServerArgs,
  buildProviderToolDefinitions,
  compareAblations,
  defaultOutputPath,
  estimateTokenCostUsd,
  parseProviderBenchArguments,
  resolveBenchRoutePlan,
  runProviderBench,
  scoreRunResult,
  selectSuiteTasks,
  summarizeProviderBench,
} from '../bench/agent-modeling/provider-runner.mjs';
import { ASK_USER_FIXTURE_VARIABLE } from '../scripts/ask-user-fixture.mjs';
import { SCENE_REFERENCES } from '../bench/agent-modeling/scenes.mjs';
import { BENCH_TASKS } from '../bench/agent-modeling/suite.mjs';
import {
  V2_BENCH_TASKS,
  V2_REFERENCES,
  V2_TASKS,
  gradeV2Task,
  v2TaskById,
} from '../bench/agent-modeling/v2-tasks.mjs';

const repository = resolve(import.meta.dirname, '..');

function createFakeMcpClientFactory(exportedRecipe, {
  capturedCalls = [],
  capturedOptions = [],
  lookReturnsImage = true,
} = {}) {
  const rawTools = [
    { name: 'scene_create', description: 'Create scene', inputSchema: { type: 'object', properties: { recipe: { type: 'object' } } } },
    { name: 'scene_apply', description: 'Apply operations', inputSchema: { type: 'object', properties: { operations: { type: 'array' } } } },
    { name: 'scene_look', description: 'Look at scene', inputSchema: { type: 'object', properties: { camera: { type: 'string' }, overlays: { type: 'boolean' }, view: { type: 'string' } } } },
    { name: 'scene_review', description: 'Review scene', inputSchema: { type: 'object', properties: { shots: { type: 'array' }, overlays: { type: 'boolean' } } } },
    { name: 'scene_export_recipe', description: 'Export recipe', inputSchema: { type: 'object', properties: {} } },
  ];
  const anthropicTools = rawTools.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));

  return async options => {
    capturedOptions.push(options);
    let currentRecipe = null;
    return {
      tools: anthropicTools,
      rawTools,
      async callTool(name, toolArguments) {
        capturedCalls.push({ name, arguments: toolArguments });
        if (name === 'scene_create') {
          currentRecipe = structuredClone(toolArguments.recipe ?? exportedRecipe);
          const payload = { sessionId: 'session-1', revision: 0 };
          return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
        }
        if (name === 'scene_apply') {
          if (currentRecipe && Array.isArray(toolArguments.operations)) {
            currentRecipe = structuredClone(exportedRecipe);
          }
          const payload = { sessionId: 'session-1', revision: 1 };
          return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
        }
        if (name === 'scene_look' || name === 'scene_review') {
          const payload = { revision: 1, view: toolArguments?.view ?? 'beauty' };
          const content = [{ type: 'text', text: JSON.stringify(payload) }];
          if (lookReturnsImage) {
            content.push({ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==' });
          }
          return { content, structuredContent: payload };
        }
        if (name === 'scene_export_recipe') {
          const payload = { recipe: structuredClone(currentRecipe ?? exportedRecipe), revision: 1 };
          return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
        }
        return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] };
      },
      async close() {},
    };
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('resolveBenchRoutePlan supports anthropic, openai, gemini (openai format), and mock without network', async () => {
  const anthropicPlan = await resolveBenchRoutePlan({ provider: 'anthropic', environment: {} });
  assert.equal(anthropicPlan.primaryProvider, 'anthropic');
  assert.equal(anthropicPlan.routes[0].format, 'anthropic');

  const openaiPlan = await resolveBenchRoutePlan({ provider: 'openai', model: 'gpt-4o', modelExplicit: true, environment: {} });
  assert.equal(openaiPlan.primaryProvider, 'openai');
  assert.equal(openaiPlan.routes[0].format, 'openai-responses');
  assert.equal(openaiPlan.primaryModel, 'gpt-4o');

  const geminiPlan = await resolveBenchRoutePlan({ provider: 'gemini', environment: {} });
  assert.equal(geminiPlan.primaryProvider, 'gemini');
  assert.equal(geminiPlan.routes[0].format, 'openai');
  assert.match(geminiPlan.routes[0].baseUrl, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai$/);

  const mockPlan = await resolveBenchRoutePlan({ provider: 'mock', environment: {} });
  assert.equal(mockPlan.primaryProvider, 'mock');
  assert.equal(mockPlan.routes[0].format, 'mock');
  assert.equal(mockPlan.primaryModel, 'mock-vlm-1');

  const rawTools = [{ name: 'scene_look', description: 'Inspect', inputSchema: { type: 'object', properties: {} } }];
  assert.equal(buildProviderToolDefinitions(rawTools, [], 'anthropic')[0].input_schema.type, 'object');
  assert.equal(buildProviderToolDefinitions(rawTools, [], 'openai-responses')[0].type, 'function');
  assert.equal(buildProviderToolDefinitions(rawTools, [], 'openai')[0].function.name, 'scene_look');
});

test('provider-runner executes offline multi-turn tool loops for anthropic, openai, and gemini via callRoutedModel', async () => {
  const taskId = 'v2-desk-stack';
  const referenceRecipe = V2_REFERENCES[taskId];

  // 1. Anthropic /v1/messages format
  {
    const capturedOptions = [];
    const capturedCalls = [];
    let fetchTurn = 0;
    const anthropicFetch = async (url, init) => {
      assert.match(url, /^https:\/\/api\.anthropic\.com\/v1\/messages$/);
      assert.equal(init.headers['x-api-key'], 'test-anthropic-key');
      const turn = fetchTurn++;
      if (turn === 0) {
        return jsonResponse({
          id: 'msg_1',
          model: 'claude-sonnet-5-5',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'scene_create', input: { recipe: referenceRecipe } }],
          usage: { input_tokens: 400, output_tokens: 120 },
        });
      }
      if (turn === 1) {
        return jsonResponse({
          id: 'msg_2',
          model: 'claude-sonnet-5-5',
          stop_reason: 'tool_use',
          content: [
            { type: 'tool_use', id: 'toolu_2', name: 'scene_look', input: { camera: 'auto', overlays: true, view: 'wireframe' } },
            { type: 'tool_use', id: 'toolu_3', name: 'scene_export_recipe', input: {} },
          ],
          usage: { input_tokens: 600, output_tokens: 80 },
        });
      }
      return jsonResponse({
        id: 'msg_3',
        model: 'claude-sonnet-5-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Built desk stack.' }],
        usage: { input_tokens: 200, output_tokens: 30 },
      });
    };

    const result = await runProviderBench(
      ['--provider', 'anthropic', '--suite', 'v2', '--tasks', taskId, '--linter', 'on', '--v2', 'on', '--nbv', 'on', '--backend', 'cpu'],
      {
        environment: { ANTHROPIC_API_KEY: 'test-anthropic-key', OPENAI_API_KEY: 'secret-openai', GEMINI_API_KEY: 'secret-gemini' },
        fetchImplementation: anthropicFetch,
        mcpClientFactory: createFakeMcpClientFactory(referenceRecipe, { capturedCalls, capturedOptions }),
        writeResults: false,
      },
    );

    assert.equal(result.records.length, 1);
    const record = result.records[0];
    assert.equal(record.pass, true);
    assert.equal(record.provider, 'anthropic');
    assert.equal(record.nbvCalls, 1);
    assert.equal(record.overlayCalls, 1);
    assert.deepEqual(record.viewPassesUsed, ['wireframe']);
    assert.equal(record.v2ConstraintCalls, 1);
    assert.equal(record.imagesRead, 1);
    assert.equal(record.inputTokens, 1200);
    assert.equal(record.outputTokens, 230);
    assert.equal(record.totalTokens, 1430);
    // Verify credentials are scrubbed from MCP child environment and flags forwarded via serverArgs.
    assert.equal(capturedOptions[0].environment.ANTHROPIC_API_KEY, undefined);
    assert.equal(capturedOptions[0].environment.OPENAI_API_KEY, undefined);
    assert.equal(capturedOptions[0].environment.GEMINI_API_KEY, undefined);
    assert.ok(capturedOptions[0].serverArgs.includes('--linter'));
    assert.ok(capturedOptions[0].serverArgs.includes('--v2'));
    assert.ok(capturedOptions[0].serverArgs.includes('--nbv'));
  }

  // 2. OpenAI Responses API format
  {
    let fetchTurn = 0;
    const openaiFetch = async (url, init) => {
      assert.match(url, /^https:\/\/api\.openai\.com\/v1\/responses$/);
      assert.equal(init.headers.authorization, 'Bearer test-openai-key');
      const turn = fetchTurn++;
      if (turn === 0) {
        return jsonResponse({
          id: 'resp_1',
          model: 'gpt-4o',
          status: 'completed',
          output: [
            { type: 'function_call', call_id: 'call_1', name: 'scene_create', arguments: JSON.stringify({ recipe: referenceRecipe }) },
          ],
          usage: { input_tokens: 300, output_tokens: 90 },
        });
      }
      if (turn === 1) {
        return jsonResponse({
          id: 'resp_2',
          model: 'gpt-4o',
          status: 'completed',
          output: [
            { type: 'function_call', call_id: 'call_2', name: 'scene_export_recipe', arguments: '{}' },
          ],
          usage: { input_tokens: 250, output_tokens: 40 },
        });
      }
      return jsonResponse({
        id: 'resp_3',
        model: 'gpt-4o',
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Completed.' }] }],
        usage: { input_tokens: 150, output_tokens: 20 },
      });
    };

    const result = await runProviderBench(
      ['--provider', 'openai', '--model', 'gpt-4o', '--suite', 'v2', '--tasks', taskId, '--backend', 'cpu'],
      {
        environment: { OPENAI_API_KEY: 'test-openai-key' },
        fetchImplementation: openaiFetch,
        mcpClientFactory: createFakeMcpClientFactory(referenceRecipe),
        writeResults: false,
      },
    );
    assert.equal(result.records[0].pass, true);
    assert.equal(result.records[0].format, 'openai-responses');
    assert.equal(result.records[0].totalTokens, 850);
  }

  // 3. Gemini OpenAI-compatible Chat Completions format
  {
    let fetchTurn = 0;
    const geminiFetch = async (url, init) => {
      assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
      assert.equal(init.headers.authorization, 'Bearer test-gemini-key');
      const turn = fetchTurn++;
      if (turn === 0) {
        return jsonResponse({
          id: 'chat_1',
          model: 'gemini-2.5-flash',
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'gcall_1', type: 'function', function: { name: 'scene_create', arguments: JSON.stringify({ recipe: referenceRecipe }) } }],
            },
          }],
          usage: { prompt_tokens: 280, completion_tokens: 70 },
        });
      }
      if (turn === 1) {
        return jsonResponse({
          id: 'chat_2',
          model: 'gemini-2.5-flash',
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'gcall_2', type: 'function', function: { name: 'scene_look', arguments: JSON.stringify({ view: 'depth', camera: { mode: 'nbv' }, overlays: ['penetration', 'floating'] }) } },
                { id: 'gcall_3', type: 'function', function: { name: 'scene_export_recipe', arguments: '{}' } },
              ],
            },
          }],
          usage: { prompt_tokens: 310, completion_tokens: 60 },
        });
      }
      return jsonResponse({
        id: 'chat_3',
        model: 'gemini-2.5-flash',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
        usage: { prompt_tokens: 100, completion_tokens: 15 },
      });
    };

    const result = await runProviderBench(
      ['--provider', 'gemini', '--suite', 'v2', '--tasks', taskId, '--backend', 'cpu'],
      {
        environment: { GEMINI_API_KEY: 'test-gemini-key' },
        fetchImplementation: geminiFetch,
        mcpClientFactory: createFakeMcpClientFactory(referenceRecipe),
        writeResults: false,
      },
    );
    assert.equal(result.records[0].pass, true);
    assert.equal(result.records[0].provider, 'gemini');
    assert.equal(result.records[0].format, 'openai');
    assert.equal(result.records[0].nbvCalls, 1);
    assert.equal(result.records[0].overlayCalls, 1);
    assert.deepEqual(result.records[0].viewPassesUsed, ['depth']);
  }
});

test('provider-runner supports --offline-mock script files and injected mockTurnHandler', async context => {
  const tempDir = await mkdtemp(join(tmpdir(), 'crucible-provider-mock-'));
  context.after(() => rm(tempDir, { recursive: true, force: true }));

  const mockScriptPath = join(tempDir, 'mock-turns.json');
  const referenceRecipe = V2_REFERENCES['v2-csg-bracket-attach'];
  await writeFile(mockScriptPath, JSON.stringify({
    tasks: {
      'v2-csg-bracket-attach': [
        {
          content: [{ type: 'tool_use', id: 'm1', name: 'scene_create', input: { recipe: referenceRecipe } }],
          usage: { inputTokens: 100, outputTokens: 50 },
        },
        {
          content: [
            { type: 'tool_use', id: 'm2', name: 'scene_look', input: { view: 'objectId', overlays: ['axes'] } },
            { type: 'tool_use', id: 'm3', name: 'scene_export_recipe', input: {} },
          ],
          usage: { inputTokens: 110, outputTokens: 30 },
        },
      ],
    },
  }));

  const outPath = join(tempDir, 'provider-out.json');
  const fileResult = await runProviderBench(
    ['--offline-mock', mockScriptPath, '--suite', 'v2', '--tasks', 'v2-csg-bracket-attach', '--out', outPath, '--backend', 'cpu'],
    {
      mcpClientFactory: createFakeMcpClientFactory(referenceRecipe),
      writeResults: true,
    },
  );
  assert.equal(fileResult.provider, 'mock');
  assert.equal(fileResult.records[0].pass, true);
  assert.deepEqual(fileResult.records[0].viewPassesUsed, ['objectId']);
  assert.equal(fileResult.outPath, outPath);

  const handlerResult = await runProviderBench(
    ['--provider', 'mock', '--suite', 'v2', '--tasks', 'v2-room-occlusion', '--backend', 'cpu'],
    {
      mcpClientFactory: createFakeMcpClientFactory(V2_REFERENCES['v2-room-occlusion']),
      mockTurnHandler: ({ turn }) => {
        if (turn === 0) {
          return {
            content: [{ type: 'tool_use', id: 'h1', name: 'scene_create', input: { recipe: V2_REFERENCES['v2-room-occlusion'] } }],
            usage: { inputTokens: 80, outputTokens: 20 },
          };
        }
        if (turn === 1) {
          return {
            content: [
              { type: 'tool_use', id: 'h2', name: 'scene_look', input: { camera: 'auto', overlays: true } },
              { type: 'tool_use', id: 'h3', name: 'scene_apply', input: { operations: [{ type: 'set-node', id: 'prop', place: [{ kind: 'rest_on', to: 'pedestal' }] }] } },
              { type: 'tool_use', id: 'h4', name: 'scene_export_recipe', input: {} },
            ],
            usage: { inputTokens: 90, outputTokens: 25 },
          };
        }
        return { content: [{ type: 'text', text: 'Fixed occlusion defect.' }], usage: { inputTokens: 30, outputTokens: 10 } };
      },
      writeResults: false,
    },
  );
  assert.equal(handlerResult.records[0].pass, true);
  assert.equal(handlerResult.records[0].nbvCalls, 1);
  assert.equal(handlerResult.records[0].overlayCalls, 1);
  assert.equal(handlerResult.records[0].v2ConstraintCalls, 2);
});

test('ablation flags (--linter, --v2, --nbv) forward to serverArgs and compareAblations reports deltas', async () => {
  const argsOff = buildMcpServerArgs({ backend: 'cpu', linter: 'off', v2: 'off', nbv: 'off', tools: 'core' });
  assert.deepEqual(argsOff.slice(argsOff.indexOf('--linter'), argsOff.indexOf('--tools')), [
    '--linter', 'off', '--v2', 'off', '--nbv', 'off',
  ]);

  const brokenOcclusionRecipe = structuredClone(V2_TASKS.find(task => task.id === 'v2-room-occlusion').startRecipe);
  const fixedOcclusionRecipe = V2_REFERENCES['v2-room-occlusion'];

  const baselineRun = await runProviderBench(
    ['--provider', 'mock', '--label', 'ablation-off', '--linter', 'off', '--v2', 'off', '--nbv', 'off', '--suite', 'v2', '--tasks', 'v2-room-occlusion', '--backend', 'cpu'],
    {
      mcpClientFactory: createFakeMcpClientFactory(brokenOcclusionRecipe),
      mockTurnHandler: ({ turn }) => (
        turn === 0
          ? { content: [{ type: 'tool_use', id: 'a1', name: 'scene_export_recipe', input: {} }], usage: { inputTokens: 200, outputTokens: 50 } }
          : { content: [{ type: 'text', text: 'Done' }], usage: { inputTokens: 50, outputTokens: 10 } }
      ),
      writeResults: false,
    },
  );

  const wave3Run = await runProviderBench(
    ['--provider', 'mock', '--label', 'wave3-full', '--linter', 'on', '--v2', 'on', '--nbv', 'on', '--suite', 'v2', '--tasks', 'v2-room-occlusion', '--backend', 'cpu'],
    {
      mcpClientFactory: createFakeMcpClientFactory(fixedOcclusionRecipe),
      mockTurnHandler: ({ turn }) => {
        if (turn === 0) {
          return {
            content: [
              { type: 'tool_use', id: 'w1', name: 'scene_look', input: { camera: 'auto', overlays: true } },
              { type: 'tool_use', id: 'w2', name: 'scene_apply', input: { operations: [{ type: 'set-node', id: 'prop', place: [{ kind: 'rest_on', to: 'pedestal' }] }] } },
              { type: 'tool_use', id: 'w3', name: 'scene_export_recipe', input: {} },
            ],
            usage: { inputTokens: 180, outputTokens: 40 },
          };
        }
        return { content: [{ type: 'text', text: 'Fixed.' }], usage: { inputTokens: 40, outputTokens: 10 } };
      },
      writeResults: false,
    },
  );

  assert.equal(baselineRun.ablation.linter, 'off');
  assert.equal(baselineRun.ablation.v2, 'off');
  assert.equal(baselineRun.ablation.nbv, 'off');
  assert.equal(baselineRun.records[0].pass, false);
  assert.ok(baselineRun.records[0].physical.penetrationCount >= 1);
  assert.ok(baselineRun.records[0].physical.floatingCount >= 1);

  assert.equal(wave3Run.records[0].pass, true);
  assert.equal(wave3Run.records[0].fixRounds, 1);
  assert.equal(wave3Run.records[0].physical.penetrationCount, 0);
  assert.equal(wave3Run.records[0].physical.floatingCount, 0);

  const comparison = compareAblations([baselineRun.summary, wave3Run.summary]);
  assert.equal(comparison.rows.length, 2);
  assert.equal(comparison.deltas.length, 1);
  assert.equal(comparison.deltas[0].passAt1Delta, 1);
  assert.ok(comparison.deltas[0].penetrationDelta < 0);
  assert.ok(comparison.deltas[0].floatingDelta < 0);
  assert.equal(comparison.deltas[0].fixRoundsDelta, 1);
});

test('v2-tasks.mjs preserves 33 v1 BENCH_TASKS and grades reference and defective v2 recipes accurately', async () => {
  assert.equal(BENCH_TASKS.length, 33);
  assert.equal(V2_BENCH_TASKS.length, V2_TASKS.length);
  assert.equal(selectSuiteTasks({ suite: 'v1' }).length, 33);
  assert.equal(selectSuiteTasks({ suite: 'v2' }).length, V2_TASKS.length);
  assert.equal(selectSuiteTasks({ suite: 'all' }).length, 33 + V2_TASKS.length);

  for (const task of V2_TASKS) {
    const reference = V2_REFERENCES[task.id];
    assert.ok(reference, `Missing reference recipe for ${task.id}`);
    const grade = await gradeV2Task(task, reference, { scene_look: 1 });
    assert.equal(grade.pass, true, `${task.id} failed reference grade: ${JSON.stringify(grade.results.filter(item => !item.pass))}`);
  }

  // Verify defective mutations fail as expected.
  const brokenKeepInside = structuredClone(V2_REFERENCES['v2-shelf-keep-inside']);
  brokenKeepInside.nodes.find(node => node.id === 'crate_b').place = [{ kind: 'rest_on', to: 'tray' }];
  brokenKeepInside.nodes.find(node => node.id === 'crate_b').translation = [-0.34, 0, 0];
  const keepInsideGrade = await gradeV2Task(v2TaskById('v2-shelf-keep-inside'), brokenKeepInside, {});
  assert.equal(keepInsideGrade.pass, false);
  const failedKinds = new Set(keepInsideGrade.results.filter(item => !item.pass).map(item => item.kind));
  assert.ok(failedKinds.has('clearOf') || failedKinds.has('linterClean'));

  const strippedPlaceKinds = structuredClone(V2_REFERENCES['v2-desk-stack']);
  strippedPlaceKinds.nodes.find(node => node.id === 'top').place = [{ kind: 'rest_on', to: 'leg_fl' }];
  strippedPlaceKinds.nodes.find(node => node.id === 'top').translation = [0, 0, 0];
  const missingAlignGrade = await gradeV2Task(v2TaskById('v2-desk-stack'), strippedPlaceKinds, {});
  assert.equal(missingAlignGrade.pass, false);
  assert.ok(missingAlignGrade.results.some(item => !item.pass && item.kind === 'placeKinds'));

  const missingLookGrade = await gradeV2Task(v2TaskById('v2-room-occlusion'), V2_REFERENCES['v2-room-occlusion'], {});
  assert.equal(missingLookGrade.pass, false);
  assert.ok(missingLookGrade.results.some(item => !item.pass && item.kind === 'toolCalled'));
});

test('scoreRunResult measures fixRounds, linter findings, compiler codes, topology health, and token cost', async () => {
  const conflictingRecipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'matte', color: [0.6, 0.6, 0.6] }],
    nodes: [
      {
        id: 'box_a',
        geo: { type: 'box', width: 0.4, height: 0.4, depth: 0.4 },
        material: 'matte',
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'align', to: 0, axis: 'y' },
        ],
      },
    ],
  };

  const steps = [
    { name: 'scene_create', input: { recipe: conflictingRecipe } },
    { name: 'scene_look', input: { camera: 'auto', overlays: ['grid', 'penetration'] } },
    { name: 'scene_apply', input: { operations: [] } },
    { name: 'scene_look', input: { view: 'wireframe' } },
    { name: 'scene_apply', input: { operations: [] } },
    { name: 'scene_export_recipe', input: {} },
  ];

  const scored = await scoreRunResult({
    task: v2TaskById('v2-desk-stack'),
    recipe: conflictingRecipe,
    steps,
    toolsByName: { scene_create: 1, scene_look: 2, scene_apply: 2, scene_export_recipe: 1 },
    toolCalls: 6,
    toolErrors: 1,
    imagesRead: 2,
    nbvCalls: 1,
    overlayCalls: 1,
    viewPassCalls: { wireframe: 1 },
    v2ConstraintCalls: 1,
    usage: { inputTokens: 1000, outputTokens: 250, cacheReadTokens: 100, cacheCreationTokens: 0 },
    wallMs: 1234,
  });

  assert.equal(scored.pass, false);
  assert.equal(scored.fixRounds, 2);
  assert.ok(scored.physical.compilerErrorCount >= 1);
  assert.ok(scored.physical.byCode.CONFLICTING_CONSTRAINTS >= 1);
  assert.equal(scored.inputTokens, 1000);
  assert.equal(scored.outputTokens, 250);
  assert.equal(scored.totalTokens, 1250);
  assert.equal(scored.wallMs, 1234);

  // Missing recipe fails cleanly without throwing.
  const missingRecipeScore = await scoreRunResult({
    task: v2TaskById('v2-desk-stack'),
    recipe: null,
    steps: [],
    usage: { inputTokens: 50, outputTokens: 10 },
    wallMs: 40,
  });
  assert.equal(missingRecipeScore.pass, false);
  assert.equal(missingRecipeScore.passed, 0);
  assert.equal(missingRecipeScore.fixRounds, 0);

  // Valid recipe topology inspection via inspectMeshes / lintMesh.
  const validScore = await scoreRunResult({
    task: v2TaskById('v2-csg-bracket-attach'),
    recipe: V2_REFERENCES['v2-csg-bracket-attach'],
    steps: [
      { name: 'scene_create', input: {} },
      { name: 'scene_look', input: { view: 'beauty' } },
      { name: 'scene_export_recipe', input: {} },
    ],
    usage: { inputTokens: 400, outputTokens: 100 },
    wallMs: 500,
  });
  assert.equal(validScore.pass, true);
  assert.equal(validScore.topology.ok, true);
  assert.ok(validScore.topology.meshCount >= 2);
  assert.equal(validScore.physical.penetrationCount, 0);
  assert.equal(validScore.physical.floatingCount, 0);

  const summary = summarizeProviderBench([validScore, missingRecipeScore].map((item, index) => ({
    ...item,
    task: `t-${index}`,
    attempt: 1,
  })), {
    runs: 1,
    ablation: { linter: 'on', v2: 'on', nbv: 'on' },
    label: 'summary-check',
    provider: 'mock',
    model: 'mock-vlm-1',
    suite: 'v2',
  });
  assert.equal(summary.runs, 2);
  assert.equal(summary.passAt1, 0.5);
  assert.equal(summary.tokens.totalTokens, 560);
});

test('provider-runner.mjs CLI parsing forwards --v2 and --nbv and validates flags', () => {
  const providerParsed = parseProviderBenchArguments([
    '--provider', 'gemini',
    '--linter', 'off',
    '--v2', 'on',
    '--nbv', 'off',
    '--suite', 'v2',
    '--tasks', 'v2-desk-stack',
    '--runs', '2',
    '--backend', 'cpu',
    '--max-turns', '12',
    '--label', 'gemini-ablation',
    '--dry-run',
    '--json',
  ]);
  assert.equal(providerParsed.provider, 'gemini');
  assert.equal(providerParsed.linter, 'off');
  assert.equal(providerParsed.v2, 'on');
  assert.equal(providerParsed.nbv, 'off');
  assert.equal(providerParsed.suite, 'v2');
  assert.deepEqual(providerParsed.tasks, ['v2-desk-stack']);
  assert.equal(providerParsed.runs, 2);
  assert.equal(providerParsed.maxTurns, 12);

  const cliDryRun = spawnSync(
    process.execPath,
    [
      join(repository, 'bench', 'agent-modeling', 'provider-runner.mjs'),
      '--provider', 'gemini',
      '--v2', 'on',
      '--nbv', 'off',
      '--linter', 'on',
      '--suite', 'v2',
      '--tasks', 'v2-desk-stack',
      '--backend', 'cpu',
      '--dry-run',
      '--json',
    ],
    { cwd: repository, encoding: 'utf8' },
  );
  assert.equal(cliDryRun.status, 0, cliDryRun.stderr);
  const dryRunJson = JSON.parse(cliDryRun.stdout);
  assert.equal(dryRunJson.dryRun, true);
  assert.equal(dryRunJson.provider, 'gemini');
  assert.equal(dryRunJson.routes[0].format, 'openai');
  assert.equal(dryRunJson.ablation.nbv, 'off');
  assert.ok(dryRunJson.serverArgs.includes('--nbv'));
});

test('defaultOutputPath resolves inside bench/agent-modeling/results without file: segments', () => {
  const outputPath = defaultOutputPath('wave3-check');
  assert.equal(outputPath, join(repository, 'bench', 'agent-modeling', 'results', 'provider-wave3-check.json'));
  assert.equal(outputPath.includes('file:'), false);
});

test('runProviderTask wires --assets with robot.glb for asset tasks, merges askUserEnvironment for askUser tasks, and cleans up temp dirs', async () => {
  const capturedRobotOptions = [];
  let robotGlbExistedInsideCall = false;
  let capturedAssetsDir = null;

  const baseFactory = createFakeMcpClientFactory(V2_REFERENCES['v2-desk-stack']);
  const robotResult = await runProviderBench(
    ['--provider', 'mock', '--suite', 'v1', '--tasks', 'robot-shot', '--backend', 'cpu'],
    {
      mcpClientFactory: async options => {
        capturedRobotOptions.push(options);
        capturedAssetsDir = options.assetsDir;
        robotGlbExistedInsideCall = Boolean(capturedAssetsDir) && existsSync(join(capturedAssetsDir, 'robot.glb'));
        return baseFactory(options);
      },
      mockTurnHandler: () => ({ content: [{ type: 'text', text: 'Done.' }], usage: { inputTokens: 10, outputTokens: 5 } }),
      writeResults: false,
    },
  );

  assert.equal(robotResult.records.length, 1);
  assert.ok(capturedAssetsDir, 'robot-shot must populate assetsDir');
  assert.equal(robotGlbExistedInsideCall, true, 'temp assetsDir must contain robot.glb during MCP server run');
  const assetsFlagIndex = capturedRobotOptions[0].serverArgs.indexOf('--assets');
  assert.ok(assetsFlagIndex >= 0, 'serverArgs must include --assets for asset tasks');
  assert.equal(capturedRobotOptions[0].serverArgs[assetsFlagIndex + 1], capturedAssetsDir);
  assert.equal(existsSync(dirname(capturedAssetsDir)), false, 'temp asset working dir must be removed after run');

  const capturedAskUserOptions = [];
  const askUserFactory = createFakeMcpClientFactory(SCENE_REFERENCES['ask-user-pin']);
  const askUserResult = await runProviderBench(
    ['--provider', 'mock', '--suite', 'v1', '--tasks', 'ask-user-pin', '--backend', 'cpu'],
    {
      environment: { ANTHROPIC_API_KEY: 'should-be-scrubbed' },
      mcpClientFactory: async options => {
        capturedAskUserOptions.push(options);
        return askUserFactory(options);
      },
      mockTurnHandler: ({ turn }) => (
        turn === 0
          ? { content: [{ type: 'tool_use', id: 'ask1', name: 'scene_export_recipe', input: {} }], usage: { inputTokens: 20, outputTokens: 10 } }
          : { content: [{ type: 'text', text: 'Done.' }], usage: { inputTokens: 10, outputTokens: 5 } }
      ),
      writeResults: false,
    },
  );

  assert.equal(askUserResult.records[0].pass, true);
  assert.equal(capturedAskUserOptions[0].assetsDir, undefined);
  assert.equal(capturedAskUserOptions[0].serverArgs.includes('--assets'), false);
  assert.equal(capturedAskUserOptions[0].environment.ANTHROPIC_API_KEY, undefined);
  assert.equal(
    capturedAskUserOptions[0].environment[ASK_USER_FIXTURE_VARIABLE],
    join(repository, 'bench', 'agent-modeling', 'ask-user-pin.json'),
  );
});

test('provider-runner supports --concurrency with deterministic record ordering and validates bounds', async () => {
  assert.throws(() => parseProviderBenchArguments(['--concurrency', '0']), /--concurrency must be an integer/);
  assert.throws(() => parseProviderBenchArguments(['--concurrency', '9']), /--concurrency must be an integer/);

  let activeWorkers = 0;
  let peakWorkers = 0;
  const tasks = ['v2-desk-stack', 'v2-shelf-keep-inside', 'v2-room-occlusion', 'v2-csg-bracket-attach'];
  const result = await runProviderBench(
    ['--provider', 'mock', '--suite', 'v2', '--concurrency', '3', '--backend', 'cpu'],
    {
      mcpClientFactory: async () => createFakeMcpClientFactory(V2_REFERENCES['v2-desk-stack'])(),
      mockTurnHandler: async ({ task, turn }) => {
        if (turn === 0) {
          activeWorkers += 1;
          peakWorkers = Math.max(peakWorkers, activeWorkers);
          await new Promise(resolveDelay => setTimeout(resolveDelay, 15));
          activeWorkers -= 1;
          return {
            content: [{ type: 'tool_use', id: `c_${task.id}`, name: 'scene_export_recipe', input: {} }],
            usage: { inputTokens: 100, outputTokens: 20 },
          };
        }
        return { content: [{ type: 'text', text: 'Done.' }], usage: { inputTokens: 10, outputTokens: 5 } };
      },
      writeResults: false,
    },
  );

  assert.equal(result.concurrency, 3);
  assert.ok(peakWorkers >= 2, `expected parallel execution, peakWorkers=${peakWorkers}`);
  assert.deepEqual(result.records.map(record => record.task), tasks);
});

test('provider-runner enforces --max-cost-usd cap and estimates token costs by model family', async () => {
  assert.throws(() => parseProviderBenchArguments(['--max-cost-usd', '0']), /--max-cost-usd must be a finite number above 0/);
  assert.throws(() => parseProviderBenchArguments(['--max-cost-usd=-1']), /--max-cost-usd must be a finite number above 0/);
  assert.throws(() => parseProviderBenchArguments(['--max-cost-usd', 'nope']), /--max-cost-usd must be a finite number above 0/);

  assert.equal(estimateTokenCostUsd({ model: 'claude-haiku-5-5', inputTokens: 1_000_000, outputTokens: 100_000 }), 1.5);
  assert.equal(estimateTokenCostUsd({ model: 'claude-sonnet-5-5', inputTokens: 1_000_000, outputTokens: 100_000 }), 4.5);

  const result = await runProviderBench(
    ['--provider', 'mock', '--model', 'claude-sonnet-5-5', '--suite', 'v2', '--concurrency', '1', '--max-cost-usd', '0.5', '--backend', 'cpu'],
    {
      mcpClientFactory: createFakeMcpClientFactory(V2_REFERENCES['v2-desk-stack']),
      mockTurnHandler: ({ turn }) => (
        turn === 0
          ? { content: [{ type: 'tool_use', id: 'cap1', name: 'scene_export_recipe', input: {} }], usage: { inputTokens: 200_000, outputTokens: 10_000 } }
          : { content: [{ type: 'text', text: 'Done.' }], usage: { inputTokens: 100, outputTokens: 50 } }
      ),
      writeResults: false,
    },
  );

  assert.equal(result.stoppedByCostCap, true);
  assert.equal(result.summary.stoppedByCostCap, true);
  assert.equal(result.maxCostUsd, 0.5);
  assert.equal(result.records.length, 1);
  assert.ok(result.summary.tokens.estimatedCostUsd >= 0.5);
});
