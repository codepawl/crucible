// End-to-end and unit tests for the Node Studio host bridge (`bin/crucible-studio-bridge.mjs`, #2851).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createStudioAgentBridge } from '../bin/crucible-studio-bridge.mjs';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const INITIAL_RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [
    { id: 'cube', type: 'box', bevel: 0 },
    { id: 'lanternMesh', type: 'box', bevel: 0 },
  ],
  materials: [
    { id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 },
    { id: 'brass', tag: 'surface', color: [0.9, 0.72, 0.28], roughness: 0.25, metallic: 0.85 },
  ],
  nodes: [
    { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
  ],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function readRequestBody(request) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    request.on('error', rejectBody);
  });
}

async function writeBridgeTestProcessScripts(directory) {
  const mcpScriptPath = join(directory, 'mock-mcp-server.mjs');
  const mcpSource = `
const TOOLS = ['scene_capabilities', 'scene_create', 'scene_apply', 'scene_inspect', 'scene_export_recipe']
  .map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
let buffer = '';
let currentRecipe = null;
let revision = 0;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n');
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let newlineIndex = buffer.indexOf('\\n');
  while (newlineIndex !== -1) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    newlineIndex = buffer.indexOf('\\n');
    if (!line) continue;
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    if (request.method === 'initialize') {
      send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } } });
    } else if (request.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: request.id, result: { tools: TOOLS } });
    } else if (request.method === 'tools/call') {
      const toolName = request.params?.name;
      const toolArguments = request.params?.arguments ?? {};
      if (toolName === 'scene_create') {
        currentRecipe = structuredClone(toolArguments.recipe);
        revision = 0;
        const payload = {
          sessionId: 'session-bridge-1',
          revision,
          inspection: {
            counts: {
              parts: (currentRecipe.nodes ?? []).length,
              geometries: (currentRecipe.geometries ?? []).length,
              materials: (currentRecipe.materials ?? []).length,
            },
            nodes: currentRecipe.nodes ?? [],
          },
        };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else if (toolName === 'scene_apply') {
        revision += 1;
        for (const operation of toolArguments.operations ?? []) {
          if (operation.type === 'add-node') {
            currentRecipe.nodes = [...(currentRecipe.nodes ?? []), operation.node];
          }
        }
        const payload = { sessionId: 'session-bridge-1', revision, committed: true };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else if (toolName === 'scene_export_recipe') {
        const payload = { recipe: currentRecipe, revision };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      }
    }
  }
});
`;
  await writeFile(mcpScriptPath, mcpSource, 'utf8');

  const agentModuleUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bin', 'crucible-agent.mjs')).href;
  const runnerScriptPath = join(directory, 'agent-cli-runner.mjs');
  const runnerSource = `
import { runAgentCommand } from ${JSON.stringify(agentModuleUrl)};
const argumentsAfterSubcommand = process.argv.slice(3);
const code = await runAgentCommand(argumentsAfterSubcommand, {
  mcpClientOptions: {
    serverCommand: process.execPath,
    serverArgs: [${JSON.stringify(mcpScriptPath)}],
  },
  installSignalHandlers: true,
});
process.exit(code);
`;
  await writeFile(runnerScriptPath, runnerSource, 'utf8');
  return runnerScriptPath;
}

test('createStudioAgentBridge drives Studio Agent card end-to-end through crucible agent --events and reloads scene edits', async testContext => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-studio-bridge-e2e-'));
  const scenePath = join(temporaryDirectory, 'scene.json');
  await writeFile(scenePath, `${JSON.stringify(INITIAL_RECIPE, null, 2)}\n`, 'utf8');
  const runnerScriptPath = await writeBridgeTestProcessScripts(temporaryDirectory);

  let turnCount = 0;
  const routerServer = createServer(async (request, response) => {
    await readRequestBody(request);
    turnCount += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    if (turnCount === 1) {
      response.write('data: {"id":"b_1","model":"mock/builder","choices":[{"index":0,"delta":{"content":"Adding lantern "}}]}\n\n');
      const applyArguments = JSON.stringify({
        operations: [
          {
            type: 'add-node',
            node: {
              id: 'lantern',
              geometry: 'lanternMesh',
              material: 'brass',
              translation: [1.5, 0.5, 0],
            },
          },
        ],
      });
      response.write(`data: {"id":"b_1","model":"mock/builder","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_add","type":"function","function":{"name":"scene_apply","arguments":${JSON.stringify(applyArguments)}}}]},"finish_reason":"tool_calls"}]}\n\n`);
    } else {
      response.write('data: {"id":"b_2","model":"mock/builder","choices":[{"index":0,"delta":{"content":"Lantern added."},"finish_reason":"stop"}],"usage":{"prompt_tokens":40,"completion_tokens":12}}\n\n');
    }
    response.write('data: [DONE]\n\n');
    response.end();
  });

  await new Promise(resolveListen => routerServer.listen(0, '127.0.0.1', resolveListen));
  const address = routerServer.address();

  const dom = installStudioDom();
  let studio = null;
  testContext.after(async () => {
    studio?.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
    routerServer.closeAllConnections?.();
    await new Promise(resolveClose => routerServer.close(resolveClose));
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  const sceneUpdates = [];
  const bridge = createStudioAgentBridge({
    scenePath,
    outPath: scenePath,
    model: 'mock/builder',
    effort: 'medium',
    tools: 'core',
    cliArgs: [runnerScriptPath],
    extraArgs: [
      '--base-url',
      `http://127.0.0.1:${address.port}/v1`,
      '--api-format',
      'openai',
      '--backend',
      'cpu',
    ],
    environment: {
      ...process.env,
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      CRUCIBLE_AI_API_KEY: 'bridge-test-secret',
    },
    onSceneUpdated: async update => {
      sceneUpdates.push(update);
      await studio.loadExternalTextFile(update.text, {
        filePath: update.outPath,
        fileName: 'scene.json',
        agent: true,
      });
    },
  });

  const eventsObserved = [];
  let resolveRunFinished;
  const runFinished = new Promise(resolve => {
    resolveRunFinished = resolve;
  });
  const unsubscribe = bridge.subscribe(event => {
    eventsObserved.push(event);
    if (event.type === 'done' || event.type === 'error' || event.type === 'stopped') {
      resolveRunFinished();
    }
  });
  globalThis.crucibleShell = { agentChat: bridge };

  studio = createStudio(dom.container, {
    recipe: INITIAL_RECIPE,
    renderer: createFakeRenderer(),
    preferenceStorage: { getItem: () => null, setItem: () => {} },
  });

  const root = dom.container.firstElementChild;
  const field = root.querySelector('.crucible-studio-agent-field');
  field.value = 'Add a brass lantern';
  dispatch(field, 'keydown', { key: 'Enter' });

  await runFinished;
  await new Promise(resolveTick => setImmediate(resolveTick));
  unsubscribe();

  assert.equal(eventsObserved.some(event => event.type === 'done'), true, `eventsObserved: ${JSON.stringify(eventsObserved)}`);
  assert.ok(eventsObserved.some(event => event.type === 'step'), 'emits step event from crucible agent --events');
  assert.ok(sceneUpdates.length >= 1, 'reloads updated scene file');
  assert.deepEqual(
    studio.exportRecipe().nodes.map(node => node.id),
    ['hero', 'lantern'],
    'Studio scene reloads the added lantern node written by crucible agent',
  );
  assert.ok(root.querySelector('.crucible-studio-agent-cursor'), 'Studio shows the agent pointer on the edited node');
  const diskRecipe = JSON.parse(await readFile(scenePath, 'utf8'));
  assert.deepEqual(diskRecipe.nodes.map(node => node.id), ['hero', 'lantern']);

  const messages = root.querySelectorAll('.crucible-studio-agent-message');
  assert.ok(messages.length >= 2);
  assert.equal(messages.at(-1).dataset.outcome, 'done');
  assert.equal(messages.at(-1).textContent, 'Done');
});

test('createStudioAgentBridge validates inputs and supports selectModel, retry, stop, and exit error fallback', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-studio-bridge-unit-'));
  const scenePath = join(temporaryDirectory, 'scene.json');
  await writeFile(scenePath, JSON.stringify(INITIAL_RECIPE), 'utf8');

  try {
    assert.throws(() => createStudioAgentBridge({}), /outPath/);
    assert.throws(() => createStudioAgentBridge({ outPath: scenePath, effort: 'ultra' }), /effort must be low/);

    const spawned = [];
    const bridge = createStudioAgentBridge({
      scenePath,
      outPath: scenePath,
      provider: 'openrouter',
      model: 'Sonnet 5.5',
      modelId: 'anthropic/claude-sonnet-5-5',
      models: [
        { id: 'anthropic/claude-sonnet-5-5', label: 'Sonnet 5.5', provider: 'openrouter' },
        { id: 'qwen/qwen-2.5-coder', label: 'Qwen Coder', provider: 'openrouter', free: true },
        { id: 'qwen/qwen-2.5-coder', label: 'Duplicate ignored' },
        null,
      ],
      tools: 'modeling',
      sessionPath: join(temporaryDirectory, 'session.json'),
      spawnProcess: (command, argumentsList) => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.killedWith = [];
        child.kill = signalName => {
          child.killedWith.push(signalName ?? 'DEFAULT');
          child.emit('close', 130);
          return true;
        };
        spawned.push({ command, argumentsList, child });
        return child;
      },
    });

    assert.throws(() => bridge.subscribe('nope'), /must be a function/);
    await assert.rejects(() => bridge.send('   '), /non-empty string/);
    await assert.rejects(() => bridge.retry(), /No previous prompt/);
    assert.throws(() => bridge.selectModel(''), /non-empty string/);

    const received = [];
    const unsubscribe = bridge.subscribe(event => received.push(event));
    assert.equal(received[0].type, 'status');
    assert.equal(received[0].modelId, 'anthropic/claude-sonnet-5-5');
    assert.equal(received[0].models.length, 2);

    bridge.selectModel('qwen/qwen-2.5-coder');
    assert.equal(received.at(-1).model, 'Qwen Coder');
    assert.equal(received.at(-1).modelId, 'qwen/qwen-2.5-coder');

    const runPromise = bridge.send('Make a pedestal');
    assert.throws(() => bridge.selectModel('other'), /while an agent run is in progress/);
    await assert.rejects(() => bridge.send('Second prompt'), /already active/);

    await new Promise(resolveTick => setTimeout(resolveTick, 15));
    assert.equal(spawned.length, 1);
    assert.ok(spawned[0].argumentsList.includes('--model'));
    assert.ok(spawned[0].argumentsList.includes('qwen/qwen-2.5-coder'));
    assert.ok(spawned[0].argumentsList.includes('--tools'));
    assert.ok(spawned[0].argumentsList.includes('modeling'));
    const promptFlagIndex = spawned[0].argumentsList.indexOf('--prompt-file');
    assert.equal(spawned[0].argumentsList[promptFlagIndex + 1], '-');
    assert.equal(spawned[0].argumentsList.some(argument => argument.includes('Make a pedestal')), false, 'the prompt is not an argument');
    assert.equal(spawned[0].child.stdin.read().toString('utf8'), 'Make a pedestal');
    assert.equal(spawned[0].child.stdin.writableEnded, true);

    spawned[0].child.stdout.write(`${JSON.stringify({ type: 'text', text: 'Working' })}\nnot-json\n`);
    await new Promise(resolveTick => setTimeout(resolveTick, 15));
    bridge.stop();
    await runPromise;
    assert.equal(received.at(-1).type, 'stopped');

    const retryPromise = bridge.retry();
    await new Promise(resolveTick => setTimeout(resolveTick, 15));
    assert.equal(spawned.length, 2);
    spawned[1].child.stderr.write('Gateway unreachable');
    spawned[1].child.emit('close', 1);
    await retryPromise;
    assert.deepEqual(received.at(-1), { type: 'error', message: 'Gateway unreachable' });
    unsubscribe();
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
