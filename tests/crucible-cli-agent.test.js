import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_MAX_TOKENS,
  MODEL_ALIASES,
  parseAgentArguments,
  resolveModelId,
  runAgentCommand,
} from '../bin/crucible-agent.mjs';
import {
  CORE_TOOL_NAMES,
  createCrucibleMcpClient,
} from '../bin/crucible-mcp-client.mjs';
import { addProviderProfile } from '../bin/crucible-ai-providers.mjs';
import { ACCOUNTS_WEB_URL } from '../bin/crucible-auth.mjs';

function extractHttpsUrls(text) {
  return (text.match(/https:\/\/[^\s)]+/g) ?? []).map(rawUrl => new URL(rawUrl.replace(/[.,;)]+$/, '')));
}

async function createTempDirectory(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

function readRequestBody(request) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    request.on('error', rejectBody);
  });
}

async function writeMockMcpServer(directory) {
  const scriptPath = join(directory, 'mock-mcp-server.mjs');
  const scriptSource = `
import { readFileSync } from 'node:fs';
let buffer = '';
let currentRecipe = null;
let revision = 0;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n');
}

const ALL_TOOLS = [
  'scene_capabilities', 'scene_create', 'scene_apply', 'scene_inspect', 'scene_look',
  'mesh_inspect', 'mesh_edit', 'scene_checkpoint', 'scene_restore', 'scene_review',
  'scene_export_recipe', 'scene_dispose', 'scene_asset_catalog', 'scene_create_asset', 'scene_ask_user',
  'scene_render_submit', 'extra_unlisted_tool'
].map(name => ({
  name,
  description: 'Mock ' + name,
  inputSchema: { type: 'object', properties: {} },
}));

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
      send({ jsonrpc: '2.0', id: request.id, result: { tools: ALL_TOOLS } });
    } else if (request.method === 'tools/call') {
      const toolName = request.params?.name;
      const toolArguments = request.params?.arguments ?? {};
      if (toolName === 'scene_create') {
        currentRecipe = structuredClone(toolArguments.recipe ?? { format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] });
        revision = 0;
        const payload = {
          sessionId: 'session-mock-1',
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
        const payload = { sessionId: 'session-mock-1', revision, committed: true };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else if (toolName === 'scene_look') {
        const payload = { width: 64, height: 64, revision };
        send({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            content: [
              { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', mimeType: 'image/png' },
              { type: 'text', text: JSON.stringify(payload) },
            ],
            structuredContent: payload,
          },
        });
      } else if (toolName === 'scene_export_recipe') {
        const payload = { sessionId: 'session-mock-1', revision, recipe: currentRecipe };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else if (toolName === 'scene_inspect') {
        const payload = { sessionId: 'session-mock-1', revision, callCount: toolArguments.tag ?? 'ok' };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else {
        const payload = { ok: true, toolName };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      }
    }
  }
});
`;
  await writeFile(scriptPath, scriptSource, 'utf8');
  return scriptPath;
}

async function startMockAgentProxy(handler, { usageCredits = 242 } = {}) {
  const capturedRequests = [];
  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (requestUrl.pathname === '/v1/messages') {
      const bodyText = await readRequestBody(request);
      const parsedBody = JSON.parse(bodyText);
      capturedRequests.push({
        headers: request.headers,
        body: parsedBody,
      });
      const reply = await handler(capturedRequests.length - 1, parsedBody, request.headers);
      response.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(reply.body));
      return;
    }
    if (requestUrl.pathname === '/v1/usage') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ creditsRemaining: usageCredits }));
      return;
    }
    response.writeHead(404);
    response.end('Not found');
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    proxyUrl: `http://127.0.0.1:${address.port}`,
    capturedRequests,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

test('parseAgentArguments resolves model aliases, defaults, and rejects invalid flags', () => {
  assert.equal(resolveModelId(), MODEL_ALIASES.haiku);
  assert.equal(resolveModelId('sonnet'), 'claude-sonnet-5-5');
  assert.equal(resolveModelId('opus'), 'claude-opus-5-5');
  assert.equal(resolveModelId('claude-custom-model'), 'claude-custom-model');

  const parsed = parseAgentArguments(['Build a lamp', '--model', 'sonnet', '--max-turns', '12', '--backend', 'cpu', '--json', '--quiet']);
  assert.equal(parsed.prompt, 'Build a lamp');
  assert.equal(parsed.modelId, 'claude-sonnet-5-5');
  assert.equal(parsed.maxTurns, 12);
  assert.equal(parsed.backend, 'cpu');
  assert.equal(parsed.json, true);
  assert.equal(parsed.quiet, true);
  assert.match(parsed.outPath, /scene\.json$/);

  const sceneDefault = parseAgentArguments(['Edit scene', '--scene', 'desk.json']);
  assert.match(sceneDefault.outPath, /desk\.json$/);

  assert.throws(() => parseAgentArguments([]), /Pass a prompt string/);
  assert.throws(() => parseAgentArguments(['prompt', '--max-turns', '0']), /from 1 to 60/);
  assert.throws(() => parseAgentArguments(['prompt', '--max-turns', '61']), /from 1 to 60/);
  assert.throws(() => parseAgentArguments(['prompt', '--backend', 'vulkan']), /cpu or gpu/);
  assert.throws(() => parseAgentArguments(['prompt', '--unknown']), /unknown option/);
});

test('crucible-mcp-client filters tools strictly to CORE_TOOL_NAMES and closes child cleanly', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-mcp-client-');
  try {
    const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
    const client = await createCrucibleMcpClient({
      serverCommand: process.execPath,
      serverArgs: [mockMcpPath],
    });
    try {
      assert.deepEqual(client.tools.map(tool => tool.name), [...CORE_TOOL_NAMES]);
      assert.equal(client.tools.some(tool => tool.name === 'scene_render_submit'), false);
      assert.equal(client.tools.some(tool => tool.name === 'extra_unlisted_tool'), false);
    } finally {
      await client.close();
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent sends no system field, handles image tool results, and atomically writes --out after mutations', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-loop-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const outPath = join(temporaryDirectory, 'out-scene.json');

  const proxy = await startMockAgentProxy((callIndex, body) => {
    assert.equal('system' in body, false, 'request body must NEVER include a system field');
    assert.equal(body.max_tokens, DEFAULT_MAX_TOKENS);
    assert.deepEqual(body.cache_control, { type: 'ephemeral' });

    if (callIndex === 0) {
      return {
        body: {
          id: 'msg_1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'call_1',
              name: 'scene_create',
              input: {
                recipe: {
                  format: 'crucible.scene',
                  schemaVersion: 1,
                  geometries: [{ id: 'cube', type: 'box' }],
                  materials: [{ id: 'clay', color: [0.8, 0.4, 0.3] }],
                  nodes: [{ id: 'mug', geometry: 'cube', material: 'clay' }],
                },
              },
            },
            {
              type: 'tool_use',
              id: 'call_2',
              name: 'scene_look',
              input: {},
            },
          ],
        },
      };
    }

    if (callIndex === 1) {
      const toolResults = body.messages.at(-1).content;
      assert.equal(toolResults.length, 2);
      const imageBlock = toolResults[1].content.find(block => block.type === 'image');
      assert.ok(imageBlock, 'image MCP block must be forwarded in tool_result');
      assert.equal(imageBlock.source.type, 'base64');
      assert.equal(imageBlock.source.media_type, 'image/png');
      return {
        body: {
          id: 'msg_2',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'call_3',
              name: 'scene_apply',
              input: {
                expectedRevision: 0,
                operations: [{ type: 'add-node', node: { id: 'handle', geometry: 'cube', material: 'clay' } }],
              },
            },
          ],
        },
      };
    }

    return {
      body: {
        id: 'msg_3',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Created the mug scene with a handle.' }],
      },
    };
  });

  try {
    const environment = {
      CRUCIBLE_AGENT_TOKEN: 'test-bearer-token',
      CRUCIBLE_AGENT_PROXY: proxy.proxyUrl,
    };
    const stdoutLines = [];
    const stderrLines = [];
    const exitCode = await runAgentCommand(
      ['Make a ceramic mug', '--out', outPath, '--json'],
      {
        environment,
        log: line => stdoutLines.push(line),
        error: line => stderrLines.push(line),
        mcpClientOptions: {
          serverCommand: process.execPath,
          serverArgs: [mockMcpPath],
        },
      },
    );

    assert.equal(exitCode, 0);
    assert.equal(proxy.capturedRequests.length, 3);
    assert.equal(proxy.capturedRequests[0].headers.authorization, 'Bearer test-bearer-token');
    assert.match(proxy.capturedRequests[0].headers['x-crucible-run-id'], /^[0-9a-f-]{36}$/i);

    const summary = JSON.parse(stdoutLines[0]);
    assert.equal(summary.ok, true);
    assert.equal(summary.recipeUpdated, true);
    assert.equal(summary.turns, 3);
    assert.equal(summary.creditsRemaining, 242);
    assert.equal(summary.text, 'Created the mug scene with a handle.');

    const writtenRecipe = JSON.parse(await readFile(outPath, 'utf8'));
    assert.deepEqual(writtenRecipe.nodes.map(node => node.id), ['mug', 'handle']);
    const remainingFiles = await readdir(temporaryDirectory);
    assert.equal(remainingFiles.some(fileName => fileName.endsWith('.tmp')), false);
  } finally {
    await proxy.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent opens --scene with opening digest and blocks 3 identical tool calls in a row', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-repeat-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const scenePath = join(temporaryDirectory, 'existing.json');
  await writeFile(scenePath, JSON.stringify({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'wood', color: [0.5, 0.3, 0.1] }],
    nodes: [{ id: 'table', geometry: 'box', material: 'wood' }],
  }), 'utf8');

  const proxy = await startMockAgentProxy((callIndex, body) => {
    if (callIndex === 0) {
      assert.match(body.messages[0].content, /Opened scene from/);
      assert.match(body.messages[0].content, /Node IDs: table/);
      return {
        body: {
          id: 'msg_repeat',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [
            { type: 'tool_use', id: 'repeat_1', name: 'scene_inspect', input: { a: 1, b: 2 } },
            { type: 'tool_use', id: 'repeat_2', name: 'scene_inspect', input: { b: 2, a: 1 } },
            { type: 'tool_use', id: 'repeat_3', name: 'scene_inspect', input: { a: 1, b: 2 } },
          ],
        },
      };
    }
    const results = body.messages.at(-1).content;
    assert.equal(results[0].is_error, false);
    assert.equal(results[1].is_error, false);
    assert.equal(results[2].is_error, true);
    assert.match(results[2].content[0].text, /3 times in a row/);
    return {
      body: {
        id: 'msg_done',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Stopped repeating.' }],
      },
    };
  });

  try {
    const exitCode = await runAgentCommand(
      ['Inspect table', '--scene', scenePath, '--quiet'],
      {
        environment: { CRUCIBLE_AGENT_TOKEN: 'ci-token', CRUCIBLE_AGENT_PROXY: proxy.proxyUrl },
        log: () => {},
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
      },
    );
    assert.equal(exitCode, 0);
  } finally {
    await proxy.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent prints actionable signed-out and HTTP 402 messages and honors CRUCIBLE_NO_PROMO', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-errors-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);

  const signedOutErrors = [];
  const signedOutCode = await runAgentCommand(['Make a box'], {
    environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory },
    log: () => {},
    error: line => signedOutErrors.push(line),
    mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
  });
  assert.equal(signedOutCode, 1);
  assert.ok(signedOutErrors[0].includes('crucible auth login'));
  assert.ok(signedOutErrors[0].includes('250 free credits, no card needed'));
  assert.ok(extractHttpsUrls(signedOutErrors[0]).some(parsedUrl => parsedUrl.origin === ACCOUNTS_WEB_URL && parsedUrl.pathname === '/'));
  assert.ok(signedOutErrors[0].includes('crucible-mcp'));

  const noPromoErrors = [];
  await runAgentCommand(['Make a box'], {
    environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory, CRUCIBLE_NO_PROMO: '1' },
    log: () => {},
    error: line => noPromoErrors.push(line),
    mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
  });
  assert.equal(noPromoErrors[0].includes('250 free credits'), false);

  const proxy402 = await startMockAgentProxy(() => ({
    status: 402,
    body: { error: { message: 'Out of credits' } },
  }));
  try {
    const creditsErrors = [];
    const creditsCode = await runAgentCommand(['Make a box', '--quiet'], {
      environment: { CRUCIBLE_AGENT_TOKEN: 'ci-token', CRUCIBLE_AGENT_PROXY: proxy402.proxyUrl },
      log: () => {},
      error: line => creditsErrors.push(line),
      mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
    });
    assert.equal(creditsCode, 1);
    assert.ok(creditsErrors[0].includes('HTTP 402'));
    assert.ok(extractHttpsUrls(creditsErrors[0]).some(parsedUrl => parsedUrl.origin === ACCOUNTS_WEB_URL && parsedUrl.pathname === '/account'));
    assert.ok(creditsErrors[0].includes('crucible-mcp'));
  } finally {
    await proxy402.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent drives OpenAI-compatible router end-to-end with vision images, attribution headers, and usage totals', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-openai-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const outPath = join(temporaryDirectory, 'openai-scene.json');
  const requests = [];
  let usageCalled = false;

  const routerServer = createServer(async (request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (requestUrl.pathname === '/v1/usage') {
      usageCalled = true;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ creditsRemaining: 999 }));
      return;
    }
    if (requestUrl.pathname === '/v1/chat/completions') {
      const body = JSON.parse(await readRequestBody(request));
      requests.push({ headers: request.headers, body });
      const callIndex = requests.length - 1;
      if (callIndex === 0) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id: 'chatcmpl_1',
          model: body.model,
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_oa_1',
                  type: 'function',
                  function: {
                    name: 'scene_create',
                    arguments: JSON.stringify({
                      recipe: {
                        format: 'crucible.scene',
                        schemaVersion: 1,
                        geometries: [{ id: 'box', type: 'box' }],
                        materials: [{ id: 'stone', color: [0.6, 0.6, 0.6] }],
                        nodes: [{ id: 'pedestal', geometry: 'box', material: 'stone' }],
                      },
                    }),
                  },
                },
                {
                  id: 'call_oa_2',
                  type: 'function',
                  function: { name: 'scene_look', arguments: '{}' },
                },
              ],
            },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 30 },
        }));
        return;
      }
      if (callIndex === 1) {
        const serializedMessages = JSON.stringify(body.messages);
        assert.equal(serializedMessages.includes('image_url'), true);
        assert.equal(serializedMessages.includes('data:image/png;base64,'), true);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id: 'chatcmpl_2',
          model: body.model,
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [{
                id: 'call_oa_3',
                type: 'function',
                function: {
                  name: 'scene_apply',
                  arguments: JSON.stringify({
                    expectedRevision: 0,
                    operations: [{ type: 'add-node', node: { id: 'gem', geometry: 'box', material: 'stone' } }],
                  }),
                },
              }],
            },
          }],
          usage: { prompt_tokens: 140, completion_tokens: 25 },
        }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        id: 'chatcmpl_3',
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content: 'Finished pedestal and gem.' } }],
        usage: { prompt_tokens: 160, completion_tokens: 15 },
      }));
      return;
    }
    response.writeHead(404);
    response.end('Not found');
  });

  await new Promise(resolveListen => routerServer.listen(0, '127.0.0.1', resolveListen));
  const routerBaseUrl = `http://127.0.0.1:${routerServer.address().port}/v1`;

  try {
    const stdoutLines = [];
    const exitCode = await runAgentCommand(
      [
        'Build a pedestal and gem',
        '--base-url', routerBaseUrl,
        '--api-format', 'openai',
        '--model', 'partner/builder-3d',
        '--attribution',
        '--out', outPath,
        '--json',
      ],
      {
        environment: {
          CRUCIBLE_CONFIG_DIR: temporaryDirectory,
          CRUCIBLE_AI_API_KEY: 'partner-test-key',
        },
        log: line => stdoutLines.push(line),
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
      },
    );

    assert.equal(exitCode, 0);
    assert.equal(usageCalled, false);
    assert.equal(requests.length, 3);
    assert.equal(requests[0].headers.authorization, 'Bearer partner-test-key');
    assert.equal(requests[0].headers['http-referer'], 'https://crucible.codepawl.com');
    assert.equal(requests[0].headers['x-title'], 'Crucible');
    assert.match(requests[0].headers['x-crucible-client'], /^cli\//);
    assert.equal(requests[0].body.messages[0].role, 'system');

    const summary = JSON.parse(stdoutLines[0]);
    assert.equal(summary.ok, true);
    assert.equal(summary.provider, 'custom');
    assert.equal(summary.model, 'partner/builder-3d');
    assert.equal(summary.recipeUpdated, true);
    assert.equal(summary.creditsRemaining, null);
    assert.deepEqual(summary.usage, {
      inputTokens: 400,
      outputTokens: 70,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });

    const writtenRecipe = JSON.parse(await readFile(outPath, 'utf8'));
    assert.deepEqual(writtenRecipe.nodes.map(node => node.id), ['pedestal', 'gem']);
  } finally {
    routerServer.closeAllConnections?.();
    await new Promise(resolveClose => routerServer.close(resolveClose));
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent returns malformed OpenAI tool JSON errors for self-correction and fails over cleanly on 503', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-recover-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const outPath = join(temporaryDirectory, 'recovered.json');

  const failingPrimary = createServer((_request, response) => {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Primary overloaded' } }));
  });

  let secondaryCallCount = 0;
  const recoveringSecondary = createServer(async (request, response) => {
    if (!request.url.endsWith('/chat/completions')) {
      response.writeHead(404);
      response.end();
      return;
    }
    const body = JSON.parse(await readRequestBody(request));
    secondaryCallCount += 1;
    if (secondaryCallCount === 1) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        id: 'sec_1',
        model: body.model,
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [{
              id: 'bad_json_call',
              type: 'function',
              function: { name: 'scene_create', arguments: '{not valid json' },
            }],
          },
        }],
      }));
      return;
    }
    if (secondaryCallCount === 2) {
      const toolFeedback = body.messages.find(message => message.role === 'tool' && message.tool_call_id === 'bad_json_call');
      assert.ok(toolFeedback);
      assert.match(toolFeedback.content, /Invalid JSON/);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        id: 'sec_2',
        model: body.model,
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [{
              id: 'good_call',
              type: 'function',
              function: {
                name: 'scene_create',
                arguments: JSON.stringify({
                  recipe: {
                    format: 'crucible.scene',
                    schemaVersion: 1,
                    geometries: [{ id: 'box', type: 'box' }],
                    materials: [{ id: 'clay', color: [0.5, 0.5, 0.5] }],
                    nodes: [{ id: 'recovered', geometry: 'box', material: 'clay' }],
                  },
                }),
              },
            }],
          },
        }],
      }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      id: 'sec_3',
      model: body.model,
      choices: [{ finish_reason: 'stop', message: { content: 'Recovered and created scene.' } }],
    }));
  });

  await Promise.all([
    new Promise(resolveListen => failingPrimary.listen(0, '127.0.0.1', resolveListen)),
    new Promise(resolveListen => recoveringSecondary.listen(0, '127.0.0.1', resolveListen)),
  ]);

  try {
    const environment = {
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      PRIMARY_KEY: 'primary-secret',
      BACKUP_KEY: 'backup-secret',
    };
    await addProviderProfile('primary-gw', {
      baseUrl: `http://127.0.0.1:${failingPrimary.address().port}/v1`,
      format: 'openai',
      apiKeyEnv: 'PRIMARY_KEY',
      defaultModel: 'primary-fast',
    }, { environment });
    await addProviderProfile('backup-gw', {
      baseUrl: `http://127.0.0.1:${recoveringSecondary.address().port}/v1`,
      format: 'openai',
      apiKeyEnv: 'BACKUP_KEY',
      defaultModel: 'backup-smart',
    }, { environment });

    const stdoutLines = [];
    const exitCode = await runAgentCommand(
      ['Build cube', '--provider', 'primary-gw', '--fallback', 'backup-gw', '--out', outPath, '--json'],
      {
        environment,
        log: line => stdoutLines.push(line),
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
        sleep: () => Promise.resolve(),
      },
    );

    assert.equal(exitCode, 0);
    const summary = JSON.parse(stdoutLines[0]);
    assert.equal(summary.ok, true);
    assert.equal(summary.provider, 'backup-gw');
    assert.equal(summary.model, 'backup-smart');
    assert.equal(summary.recipeUpdated, true);
    const writtenRecipe = JSON.parse(await readFile(outPath, 'utf8'));
    assert.deepEqual(writtenRecipe.nodes.map(node => node.id), ['recovered']);

    const dryRunLogs = [];
    let mcpSpawnedOnDryRun = false;
    const dryRunCode = await runAgentCommand(
      ['Build cube', '--provider', 'primary-gw', '--fallback', 'backup-gw', '--dry-run', '--json'],
      {
        environment,
        log: line => dryRunLogs.push(line),
        error: () => {},
        createMcpClient: () => {
          mcpSpawnedOnDryRun = true;
          throw new Error('Must not spawn MCP during --dry-run');
        },
      },
    );
    assert.equal(dryRunCode, 0);
    assert.equal(mcpSpawnedOnDryRun, false);
    const dryRunSummary = JSON.parse(dryRunLogs[0]);
    assert.equal(dryRunSummary.dryRun, true);
    assert.equal(dryRunSummary.routes.length, 2);
    assert.equal(dryRunSummary.routes[0].credentialReady, true);
    assert.equal(dryRunSummary.enabledTools.length, CORE_TOOL_NAMES.length);
  } finally {
    failingPrimary.closeAllConnections?.();
    recoveringSecondary.closeAllConnections?.();
    await Promise.all([
      new Promise(resolveClose => failingPrimary.close(resolveClose)),
      new Promise(resolveClose => recoveringSecondary.close(resolveClose)),
    ]);
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
