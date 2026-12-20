import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  DEFAULT_MAX_TOKENS,
  MODEL_ALIASES,
  OMITTED_IMAGE_PLACEHOLDER,
  describeToolStep,
  loadAgentSessionFile,
  parseAgentArguments,
  pruneOlderImagesInMessages,
  resolveModelId,
  runAgentCommand,
} from '../bin/crucible-agent.mjs';
import {
  CORE_TOOL_NAMES,
  createCrucibleMcpClient,
  resolveAgentToolSelection,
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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
let buffer = '';
let currentRecipe = null;
let revision = 0;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n');
}

const ALL_TOOLS = [
  'scene_capabilities', 'scene_create', 'scene_apply', 'scene_inspect', 'scene_look',
  'mesh_inspect', 'mesh_edit', 'mesh_stack', 'scene_checkpoint', 'scene_restore', 'scene_review',
  'scene_export_recipe', 'scene_export_glb', 'scene_export_web', 'scene_dispose',
  'scene_asset_catalog', 'scene_create_asset', 'scene_ask_user',
  'scene_render_submit', 'scene_render_status', 'scene_render_result', 'extra_unlisted_tool'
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
      } else if (toolName === 'scene_render_submit' || toolName === 'scene_render_status') {
        const payload = toolName === 'scene_render_submit'
          ? { jobId: 'job-a', state: 'queued' }
          : { jobId: 'job-a', state: 'completed', nextTool: 'scene_render_result' };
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
      } else if (toolName === 'scene_export_glb') {
        const glbPath = join(${JSON.stringify(directory)}, 'mock-export.glb');
        writeFileSync(glbPath, Buffer.from('glTF-mock-binary'));
        const payload = { path: glbPath, byteLength: 16, sha256: 'abc123' };
        send({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } });
      } else if (toolName === 'scene_export_web') {
        const webDir = join(${JSON.stringify(directory)}, 'mock-web-build');
        mkdirSync(webDir, { recursive: true });
        writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Mock</title>');
        writeFileSync(join(webDir, 'game.json'), JSON.stringify({ ok: true }));
        const payload = { sessionId: 'session-mock-1', revision, entry: join(webDir, 'index.html') };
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
  assert.match(parsed.outPath, /scene\.cru$/);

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

test('deferred discovery changes the next provider request without exposing a disabled tool', async context => {
  const folder = await createTempDirectory('crucible-deferred-');
  context.after(() => rm(folder, { recursive: true, force: true }));
  const mockPath = await writeMockMcpServer(folder);
  const proxy = await startMockAgentProxy(index => {
    const content = index === 2
      ? [{ type: 'text', text: 'Ready.' }]
      : [{ type: 'tool_use', id: `load_${index}`, name: 'load_tools',
        input: { names: [index === 0 ? 'scene_render_submit' : 'mesh_edit'] } }];
    return { body: { id: `msg_${index}`, role: 'assistant', content, stop_reason: index === 2 ? 'end_turn' : 'tool_use' } };
  });
  context.after(() => proxy.close());
  const code = await runAgentCommand(['Compare views', '--defer-tools', '--quiet', '--out', join(folder, 'test.cru')], {
    environment: { CRUCIBLE_AGENT_TOKEN: 'test-token', CRUCIBLE_AGENT_PROXY: proxy.proxyUrl },
    mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockPath] },
  });
  assert.equal(code, 0);
  const requests = proxy.capturedRequests.map(request => request.body);
  assert.deepEqual(requests.map(request => request.tools.some(tool => tool.name === 'mesh_edit')), [false, false, true]);
  assert.equal(requests[1].messages.at(-1).content[0].is_error, true);
  assert.ok(requests.every(request => request.tools.every(tool => tool.name !== 'scene_render_submit')));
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

test('a repeated snapshot after status returns its completed job instead of submitting again', async context => {
  const folder = await createTempDirectory('crucible-job-');
  context.after(() => rm(folder, { recursive: true, force: true }));
  const mockPath = await writeMockMcpServer(folder);
  const settings = { width: 128, height: 128, kind: 'image' };
  const proxy = await startMockAgentProxy(index => {
    const content = index === 0 ? [
      { type: 'tool_use', id: 'a', name: 'scene_render_submit', input: { expectedRevision: 1, settings } },
      { type: 'tool_use', id: 'b', name: 'scene_render_status', input: { jobId: 'job-a' } },
      { type: 'tool_use', id: 'c', name: 'scene_render_submit', input: { settings, expectedRevision: 1 } },
      { type: 'tool_use', id: 'd', name: 'scene_render_submit', input: { settings, expectedRevision: 2 } },
    ] : [{ type: 'text', text: 'Done.' }];
    return { body: { id: 'msg_' + index, role: 'assistant', content, stop_reason: index ? 'end_turn' : 'tool_use' } };
  });
  context.after(() => proxy.close());
  const code = await runAgentCommand(['Export', '--tools', 'full', '--quiet', '--out', join(folder, 'test.cru')], {
    environment: { CRUCIBLE_AGENT_TOKEN: 'test-token', CRUCIBLE_AGENT_PROXY: proxy.proxyUrl },
    mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockPath] },
  });
  assert.equal(code, 0);
  const results = proxy.capturedRequests[1].body.messages.at(-1).content;
  assert.deepEqual(results.map(item => item.is_error), [false, false, true, false]);
  const hint = JSON.parse(results[2].content[0].text);
  assert.equal(hint.jobId, 'job-a');
  assert.equal(hint.nextTool, 'scene_render_result');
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

test('resolveAgentToolSelection and parseAgentArguments support presets, MCP forwarding flags, sessions, and direct exports', () => {
  const coreSelection = resolveAgentToolSelection('core');
  assert.equal(coreSelection.allowAll, false);
  assert.equal(coreSelection.allowedNames.length, 15);

  const exportSelection = resolveAgentToolSelection('export');
  assert.equal(exportSelection.allowAll, false);
  assert.equal(exportSelection.allowedNames.includes('scene_export_glb'), true);
  assert.equal(exportSelection.allowedNames.includes('scene_export_web'), true);

  const mixedSelection = resolveAgentToolSelection('core,scene_export_glb,scene_export_glb');
  assert.equal(mixedSelection.allowedNames.length, 16);

  const fullSelection = resolveAgentToolSelection('full');
  assert.equal(fullSelection.allowAll, true);
  assert.equal(fullSelection.allowedNames, null);

  assert.throws(() => resolveAgentToolSelection(''), /--tools must name a preset/);
  assert.throws(() => resolveAgentToolSelection('BadToolName'), /invalid tool or preset/);

  const parsed = parseAgentArguments([
    '--prompt-file', 'prompt.txt',
    '--tools', 'modeling',
    '--assets', 'my-assets',
    '--packs', 'none',
    '--audio', 'my-audio',
    '--memory', '512',
    '--gpu-queue', 'gpu-lock.sh',
    '--max-images', '3',
    '--session', 'session.json',
    '--render', 'preview.png',
    '--export-glb', 'out.glb',
    '--export-web', 'dist-web',
  ]);
  assert.equal(parsed.prompt, null);
  assert.equal(parsed.promptFile, 'prompt.txt');
  assert.equal(parsed.tools, 'modeling');
  assert.equal(parsed.assets, 'my-assets');
  assert.equal(parsed.packs, 'none');
  assert.equal(parsed.audio, 'my-audio');
  assert.equal(parsed.memory, 512);
  assert.equal(parsed.gpuQueue, 'gpu-lock.sh');
  assert.equal(parsed.maxImages, 3);
  assert.match(parsed.sessionPath, /session\.json$/);
  assert.match(parsed.renderPath, /preview\.png$/);
  assert.match(parsed.exportGlbPath, /out\.glb$/);
  assert.match(parsed.exportWebPath, /dist-web$/);

  const stdinPrompt = parseAgentArguments(['--prompt-file', '-']);
  assert.equal(stdinPrompt.promptFile, '-');

  assert.throws(() => parseAgentArguments(['Inline prompt', '--prompt-file', 'file.txt']), /not both/);
  assert.throws(() => parseAgentArguments(['Prompt', '--memory', '16']), /from 32 to 4096/);
  assert.throws(() => parseAgentArguments(['Prompt', '--max-images', '11']), /from 0 to 10/);
  assert.throws(() => parseAgentArguments(['Prompt', '--tools', 'Bad-Name']), /invalid tool or preset/);
});

test('createCrucibleMcpClient forwards runtime flags and honors expanded --tools presets', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-mcp-forward-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const { spawn } = await import('node:child_process');
  const spawnedArgs = [];

  try {
    const client = await createCrucibleMcpClient({
      backend: 'cpu',
      jobsDir: join(temporaryDirectory, 'jobs'),
      tools: 'export',
      assetsDir: join(temporaryDirectory, 'assets'),
      packsDir: 'none',
      audioDir: join(temporaryDirectory, 'audio'),
      memoryMiB: 768,
      gpuQueue: 'gpu-lock.sh',
      spawnImplementation: (command, argumentsList, spawnOptions) => {
        spawnedArgs.push(...argumentsList);
        return spawn(command, [mockMcpPath], spawnOptions);
      },
    });
    try {
      const toolFlagIndex = spawnedArgs.indexOf('--tools');
      assert.notEqual(toolFlagIndex, -1);
      assert.equal(spawnedArgs.includes('--assets'), true);
      assert.equal(spawnedArgs[spawnedArgs.indexOf('--packs') + 1], 'none');
      assert.equal(spawnedArgs.includes('--audio'), true);
      assert.equal(spawnedArgs[spawnedArgs.indexOf('--memory') + 1], '768');
      assert.equal(spawnedArgs[spawnedArgs.indexOf('--gpu-queue') + 1], 'gpu-lock.sh');
      assert.equal(spawnedArgs[spawnedArgs.indexOf('--warm-preview') + 1], 'on', 'Chrome starts while the model writes its first answer');
      assert.equal(client.tools.some(tool => tool.name === 'mesh_stack'), true);
      assert.equal(client.tools.some(tool => tool.name === 'scene_export_glb'), true);
      assert.equal(client.tools.some(tool => tool.name === 'scene_render_submit'), false);
    } finally {
      await client.close();
    }

    const fullClient = await createCrucibleMcpClient({
      serverCommand: process.execPath,
      serverArgs: [mockMcpPath],
      tools: 'full',
    });
    try {
      assert.equal(fullClient.tools.some(tool => tool.name === 'scene_render_submit'), true);
      assert.equal(fullClient.tools.some(tool => tool.name === 'extra_unlisted_tool'), true);
    } finally {
      await fullClient.close();
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('pruneOlderImagesInMessages preserves only newest images without mutating input messages', () => {
  const original = [
    { role: 'user', content: 'Build' },
    {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_1',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'IMG_1' } },
          { type: 'text', text: 'first' },
        ],
      }],
    },
    {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_2',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'IMG_2' } }],
      }],
    },
    {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_3',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'IMG_3' } }],
      }],
    },
  ];
  const snapshotBefore = JSON.stringify(original);
  const pruned = pruneOlderImagesInMessages(original, 2);
  assert.equal(JSON.stringify(original), snapshotBefore, 'input array must not be mutated');
  assert.deepEqual(pruned[1].content[0].content[0], { type: 'text', text: OMITTED_IMAGE_PLACEHOLDER });
  assert.equal(pruned[2].content[0].content[0].source.data, 'IMG_2');
  assert.equal(pruned[3].content[0].content[0].source.data, 'IMG_3');

  const strippedAll = pruneOlderImagesInMessages(original, 0);
  assert.deepEqual(strippedAll[3].content[0].content[0], { type: 'text', text: OMITTED_IMAGE_PLACEHOLDER });
});

test('crucible agent supports --prompt-file, image pruning, multi-turn --session resume, --tools unlocking, and post-run exports', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-wave4-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const promptPath = join(temporaryDirectory, 'prompt.txt');
  const sessionPath = join(temporaryDirectory, 'agent-session.json');
  const outPath = join(temporaryDirectory, 'mug.json');
  const renderOutPath = join(temporaryDirectory, 'render.png');
  const glbOutPath = join(temporaryDirectory, 'mug.glb');
  const webOutDir = join(temporaryDirectory, 'web-dist');

  await writeFile(promptPath, 'Build a mug and inspect it twice', 'utf8');

  let requestCount = 0;
  const seenImageCountsPerRequest = [];
  const proxy = await startMockAgentProxy((callIndex, body) => {
    requestCount += 1;
    let imagesInRequest = 0;
    for (const message of body.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type === 'tool_result' && Array.isArray(block.content)) {
          imagesInRequest += block.content.filter(inner => inner?.type === 'image').length;
        }
      }
    }
    seenImageCountsPerRequest.push(imagesInRequest);

    if (requestCount === 1) {
      return {
        body: {
          id: 'msg_w4_1',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'call_w4_1',
            name: 'scene_create',
            input: {
              recipe: {
                format: 'crucible.scene',
                schemaVersion: 1,
                geometries: [{ id: 'cyl', type: 'cylinder' }],
                materials: [{ id: 'clay', color: [0.8, 0.8, 0.8] }],
                nodes: [{ id: 'mug', geometry: 'cyl', material: 'clay' }],
              },
            },
          }],
        },
      };
    }
    if (requestCount >= 2 && requestCount <= 4) {
      return {
        body: {
          id: `msg_w4_${requestCount}`,
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: `call_w4_${requestCount}`,
            name: 'scene_look',
            input: { tag: `look_${requestCount}` },
          }],
        },
      };
    }
    if (requestCount === 5) {
      return {
        body: {
          id: 'msg_w4_5',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'call_w4_5',
            name: 'mesh_stack',
            input: { target: 'mug' },
          }],
        },
      };
    }
    if (requestCount === 6) {
      return {
        body: {
          id: 'msg_w4_6',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'call_w4_6',
            name: 'scene_apply',
            input: {
              operations: [{
                type: 'add-node',
                node: { id: 'coaster', geometry: 'cyl', material: 'clay' },
              }],
            },
          }],
        },
      };
    }
    if (requestCount === 7) {
      return {
        body: {
          id: 'msg_w4_7',
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{
            type: 'tool_use',
            id: 'call_w4_7',
            name: 'scene_export_glb',
            input: {},
          }],
        },
      };
    }
    return {
      body: {
        id: `msg_w4_${requestCount}`,
        role: 'assistant',
        content: [{ type: 'text', text: requestCount === 8 ? 'Turn 1 complete.' : 'Turn 2 added rim.' }],
      },
    };
  });

  try {
    const environment = {
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      CRUCIBLE_AGENT_PROXY: proxy.proxyUrl,
      CRUCIBLE_AGENT_TOKEN: 'agent-wave4-token',
    };

    const stdoutTurn1 = [];
    const stderrTurn1 = [];
    const exitCode1 = await runAgentCommand(
      [
        '--prompt-file', promptPath,
        '--tools', 'export',
        '--max-images', '2',
        '--out', outPath,
        '--session', sessionPath,
        '--render', renderOutPath,
        '--export-glb', glbOutPath,
        '--export-web', webOutDir,
        '--json',
      ],
      {
        environment,
        log: line => stdoutTurn1.push(line),
        error: line => stderrTurn1.push(line),
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
      },
    );

    assert.equal(exitCode1, 0, stderrTurn1.join('\n'));
    const summary1 = JSON.parse(stdoutTurn1[0]);
    assert.equal(summary1.ok, true);
    assert.equal(summary1.tools, 'export');
    assert.equal(summary1.recipeUpdated, true);
    assert.equal(summary1.renderedPath, renderOutPath);
    assert.equal(summary1.exportedGlbPath, glbOutPath);
    assert.equal(summary1.exportedWebPath, webOutDir);
    assert.equal(summary1.sessionPath, sessionPath);

    // 3 scene_look images arrived before request 5; maxImages=2 capped request 5 to 2 images!
    assert.deepEqual(seenImageCountsPerRequest.slice(0, 5), [0, 0, 1, 2, 2]);
    assert.equal((await readFile(renderOutPath)).length > 0, true);
    assert.equal(await readFile(glbOutPath, 'utf8'), 'glTF-mock-binary');
    assert.match(await readFile(join(webOutDir, 'index.html'), 'utf8'), /Mock/);

    const savedSession = await loadAgentSessionFile(sessionPath);
    assert.equal(savedSession.version, 1);
    assert.equal(savedSession.outPath, outPath);
    assert.equal(
      JSON.stringify(savedSession.messages).includes('"type":"image"'),
      false,
      'saved session strips base64 images to stay compact',
    );

    // Turn 2: read prompt from stdin stream & resume session cleanly without --scene
    const stdoutTurn2 = [];
    const exitCode2 = await runAgentCommand(
      ['--prompt-file', '-', '--out', outPath, '--session', sessionPath, '--json'],
      {
        environment,
        stdin: Readable.from(['Add a saucer under the mug']),
        log: line => stdoutTurn2.push(line),
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
      },
    );
    assert.equal(exitCode2, 0);
    const summary2 = JSON.parse(stdoutTurn2[0]);
    assert.equal(summary2.text, 'Turn 2 added rim.');

    const turn2FirstRequest = proxy.capturedRequests.at(-1).body;
    assert.equal(turn2FirstRequest.messages.length > 2, true, 'turn 2 includes resumed conversation history');
    assert.match(
      JSON.stringify(turn2FirstRequest.messages.at(-1)),
      /Opened scene from .*mug\.json.*Add a saucer under the mug/,
      'turn 2 reloads recipe automatically from session outPath and appends new prompt',
    );
  } finally {
    await proxy.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('describeToolStep and parseAgentArguments support --events, --no-stream, --effort, --timeout, and --max-tokens', () => {
  assert.deepEqual(
    describeToolStep('scene_create', {
      recipe: { nodes: [{ id: 'pedestal', geometry: 'cyl', material: 'stone' }] },
    }),
    { label: 'Created scene', nodeId: 'pedestal' },
  );
  assert.deepEqual(
    describeToolStep('scene_apply', {
      operations: [{ type: 'update-node', id: 'lamp', translation: [0, 2, 0] }],
    }),
    { label: 'Updated lamp', nodeId: 'lamp' },
  );
  assert.deepEqual(
    describeToolStep('scene_apply', {
      operations: [{ type: 'set-material', id: 'gold' }],
    }),
    { label: 'Updated material gold' },
  );
  assert.deepEqual(
    describeToolStep('scene_apply', {
      operations: [
        { type: 'add-node', node: { id: 'ring', geometry: 'torus', material: 'gold' } },
        { type: 'set-environment', sky: 'studio' },
      ],
    }),
    { label: 'Applied 2 scene edits', nodeId: 'ring' },
  );
  assert.deepEqual(describeToolStep('mesh_edit', { target: 'mug_body' }), {
    label: 'Edited mesh on mug_body',
    nodeId: 'mug_body',
  });
  assert.deepEqual(describeToolStep('scene_look', {}), { label: 'Inspected scene view' });
  assert.equal(describeToolStep('scene_apply', { operations: [{ type: 'add-node', node: { id: 'a'.repeat(200) } }] }).label.length, 120);

  const parsed = parseAgentArguments([
    'Build lantern',
    '--events',
    '--no-stream',
    '--effort', 'medium',
    '--timeout', '90',
    '--max-tokens', '2048',
  ]);
  assert.equal(parsed.events, true);
  assert.equal(parsed.noStream, true);
  assert.equal(parsed.effort, 'medium');
  assert.equal(parsed.timeout, 90);
  assert.equal(parsed.maxTokens, 2048);

  assert.throws(() => parseAgentArguments(['Build lantern', '--events', '--json']), /cannot be combined/);
  assert.throws(() => parseAgentArguments(['Build lantern', '--effort', 'xhigh']), /must be one of/);
  assert.throws(() => parseAgentArguments(['Build lantern', '--timeout', '5']), /from 10 to 600/);
  assert.throws(() => parseAgentArguments(['Build lantern', '--max-tokens', '100']), /from 256 to 64000/);
});

test('crucible agent --events streams Studio parseAgentChatEvent-compatible NDJSON and supports AbortSignal cancellation', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-events-');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);
  const outPath = join(temporaryDirectory, 'lantern.json');
  const abortController = new AbortController();

  let completionCalls = 0;
  let mode = 'events';
  const routerServer = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      if (requestUrl.pathname !== '/v1/chat/completions') {
        response.writeHead(404);
        response.end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(body.stream, true);
      completionCalls += 1;

      if (mode === 'events') {
        if (completionCalls === 1) {
          response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
          response.write('data: {"id":"evt_1","model":"router-fast","choices":[{"index":0,"delta":{"content":"Creating the lantern "}}]}\n\n');
          response.write(`data: {"id":"evt_1","model":"router-fast","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_ev_1","type":"function","function":{"name":"scene_create","arguments":${JSON.stringify(JSON.stringify({ recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'brass', color: [0.9, 0.7, 0.2] }], nodes: [{ id: 'lantern', geometry: 'box', material: 'brass' }] } }))}}}]},"finish_reason":"tool_calls"}]}\n\n`);
          response.write('data: [DONE]\n\n');
          response.end();
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.write('data: {"id":"evt_2","model":"router-fast","choices":[{"index":0,"delta":{"content":"Lantern "}}]}\n\n');
        response.write('data: {"id":"evt_2","model":"router-fast","choices":[{"index":0,"delta":{"content":"is ready."},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":10}}\n\n');
        response.write('data: [DONE]\n\n');
        response.end();
        return;
      }

      if (completionCalls === 3) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id: 'cancel_1',
          model: body.model,
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [{
                id: 'call_cancel_1',
                type: 'function',
                function: {
                  name: 'scene_apply',
                  arguments: JSON.stringify({
                    operations: [{
                      type: 'add-node',
                      node: { id: 'cap', geometry: 'box', material: 'brass' },
                    }],
                  }),
                },
              }],
            },
          }],
        }));
        return;
      }
      // Trigger cancellation deterministically as soon as turn 2 starts after turn 1's atomic recipe write.
      request.on('close', () => {
        if (!response.writableEnded) {
          response.end();
        }
      });
      abortController.abort();
    });
  });

  await new Promise(resolveListen => routerServer.listen(0, '127.0.0.1', resolveListen));

  try {
    const environment = {
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      ROUTER_KEY: 'events-secret',
    };
    await addProviderProfile('studio-router', {
      baseUrl: `http://127.0.0.1:${routerServer.address().port}/v1`,
      format: 'openai',
      apiKeyEnv: 'ROUTER_KEY',
      defaultModel: 'router-fast',
    }, { environment });

    const eventLines = [];
    const exitCode = await runAgentCommand(
      ['Build lantern', '--provider', 'studio-router', '--effort', 'high', '--out', outPath, '--events'],
      {
        environment,
        log: line => eventLines.push(line),
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
        installSignalHandlers: false,
      },
    );

    assert.equal(exitCode, 0);
    const parsedEvents = eventLines.map(line => JSON.parse(line));
    for (const rawEvent of parsedEvents) {
      assert.equal(typeof rawEvent.type, 'string', `every emitted event must carry a string type: ${JSON.stringify(rawEvent)}`);
    }
    const statusEvent = parsedEvents.find(event => event.type === 'status');
    assert.equal(statusEvent.model, 'router-fast');
    assert.equal(statusEvent.effort, 'high');
    assert.equal(statusEvent.mode, 'core');
    assert.equal(parsedEvents.filter(event => event.type === 'text').map(event => event.text).join(''), 'Creating the lantern Lantern is ready.');
    assert.deepEqual(parsedEvents.find(event => event.type === 'step'), {
      type: 'step',
      label: 'Created scene',
      nodeId: 'lantern',
    });
    assert.equal(parsedEvents.at(-1).type, 'done');

    mode = 'cancel';
    const cancelledLines = [];
    const cancelExitCode = await runAgentCommand(
      ['Add cap', '--scene', outPath, '--out', outPath, '--provider', 'studio-router', '--events'],
      {
        environment,
        signal: abortController.signal,
        log: line => cancelledLines.push(line),
        error: () => {},
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
        installSignalHandlers: false,
      },
    );

    assert.equal(cancelExitCode, 130);
    const cancelledEvents = cancelledLines.map(line => JSON.parse(line));
    assert.equal(cancelledEvents.at(-1).type, 'stopped');
    const savedRecipe = JSON.parse(await readFile(outPath, 'utf8'));
    assert.deepEqual(savedRecipe.nodes.map(node => node.id), ['lantern', 'cap']);
  } finally {
    routerServer.closeAllConnections?.();
    await new Promise(resolveClose => routerServer.close(resolveClose));
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent accumulates gateway-reported usage.cost into summary costUsd across turns', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-agent-cost-');
  const outPath = join(temporaryDirectory, 'scene.json');
  const mockMcpPath = await writeMockMcpServer(temporaryDirectory);

  let turnCount = 0;
  const routerServer = createServer(async (request, response) => {
    const body = JSON.parse(await readRequestBody(request));
    turnCount += 1;
    if (body.stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (turnCount === 1) {
        response.write(`data: {"id":"c_1","model":"openrouter/coder","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"scene_create","arguments":${JSON.stringify(JSON.stringify({ recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'stone', color: [0.6, 0.6, 0.7] }], nodes: [{ id: 'crystal', geometry: 'box', material: 'stone' }] } }))}}}]},"finish_reason":"tool_calls"}]}\n\n`);
        response.write('data: {"id":"c_1","model":"openrouter/coder","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"cost":0.00125}}\n\n');
      } else {
        response.write('data: {"id":"c_2","model":"openrouter/coder","choices":[{"index":0,"delta":{"content":"Built the crystal."},"finish_reason":"stop"}],"usage":{"prompt_tokens":150,"completion_tokens":30,"cost":0.002}}\n\n');
      }
      response.write('data: [DONE]\n\n');
      response.end();
      return;
    }

    response.writeHead(200, { 'content-type': 'application/json' });
    if (turnCount === 1 || turnCount === 3) {
      response.end(JSON.stringify({
        id: `c_${turnCount}`,
        model: 'openrouter/coder',
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [{
              id: `call_${turnCount}`,
              type: 'function',
              function: {
                name: 'scene_create',
                arguments: JSON.stringify({
                  recipe: {
                    format: 'crucible.scene',
                    schemaVersion: 1,
                    geometries: [{ id: 'box', type: 'box' }],
                    materials: [{ id: 'stone', color: [0.6, 0.6, 0.7] }],
                    nodes: [{ id: 'crystal', geometry: 'box', material: 'stone' }],
                  },
                }),
              },
            }],
          },
        }],
        usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.00125 },
      }));
      return;
    }
    response.end(JSON.stringify({
      id: `c_${turnCount}`,
      model: 'openrouter/coder',
      choices: [{ finish_reason: 'stop', message: { content: 'Built the crystal.' } }],
      usage: { prompt_tokens: 150, completion_tokens: 30, cost: 0.002 },
    }));
  });

  await new Promise(resolveListen => routerServer.listen(0, '127.0.0.1', resolveListen));
  const address = routerServer.address();

  try {
    const stdoutLines = [];
    const stderrLines = [];
    const jsonCode = await runAgentCommand(
      [
        'Build a crystal',
        '--out',
        outPath,
        '--base-url',
        `http://127.0.0.1:${address.port}/v1`,
        '--api-format',
        'openai',
        '--model',
        'openrouter/coder',
        '--json',
      ],
      {
        environment: {
          CRUCIBLE_CONFIG_DIR: temporaryDirectory,
          CRUCIBLE_AI_API_KEY: 'cost-test-key',
        },
        log: line => stdoutLines.push(line),
        error: line => stderrLines.push(line),
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
        installSignalHandlers: false,
      },
    );

    assert.equal(jsonCode, 0, stderrLines.join('\n'));
    const summary = JSON.parse(stdoutLines[0]);
    assert.equal(summary.costUsd, 0.00325);
    assert.deepEqual(summary.usage, {
      inputTokens: 250,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });

    turnCount = 0;
    const streamedStdout = [];
    const streamedStderr = [];
    const streamCode = await runAgentCommand(
      [
        'Build a crystal',
        '--out',
        outPath,
        '--base-url',
        `http://127.0.0.1:${address.port}/v1`,
        '--api-format',
        'openai',
        '--model',
        'openrouter/coder',
      ],
      {
        environment: {
          CRUCIBLE_CONFIG_DIR: temporaryDirectory,
          CRUCIBLE_AI_API_KEY: 'cost-test-key',
        },
        log: line => streamedStdout.push(line),
        stdoutWrite: chunk => streamedStdout.push(chunk),
        error: line => streamedStderr.push(line),
        mcpClientOptions: { serverCommand: process.execPath, serverArgs: [mockMcpPath] },
        installSignalHandlers: false,
      },
    );
    assert.equal(streamCode, 0, streamedStderr.join('\n'));
    assert.match(streamedStderr.join('\n'), /Gateway cost: \$0\.00325/);
  } finally {
    routerServer.closeAllConnections?.();
    await new Promise(resolveClose => routerServer.close(resolveClose));
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent starts the scene server without model keys or the session token', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-agent-server-env-'));
  try {
    let serverEnvironment = null;
    writeFileSync(join(temporaryDirectory, 'providers.json'), JSON.stringify({
      version: 1,
      defaultProvider: 'crucible',
      providers: { parked: { baseUrl: 'https://parked.example.test/v1', format: 'openai', apiKeyEnv: 'PARKED_API_KEY', defaultModel: 'm' } },
    }));
    const exitCode = await runAgentCommand(
      ['Make a cube', '--base-url', 'http://127.0.0.1:9/v1', '--api-key-env', 'GATEWAY_API_KEY', '--model', 'm', '--out', join(temporaryDirectory, 'out.json')],
      {
        environment: {
          CRUCIBLE_CONFIG_DIR: temporaryDirectory,
          KEEP_ME: '1',
          GATEWAY_API_KEY: 'gateway-key',
          PARKED_API_KEY: 'key of a saved provider this run does not use',
          OPENAI_API_KEY: 'openai-key',
          CRUCIBLE_AI_API_KEY: 'global-key',
          CRUCIBLE_AGENT_TOKEN: 'session-token',
        },
        log: () => {},
        error: () => {},
        createMcpClient: async options => {
          serverEnvironment = options.environment;
          throw new Error('stop before any model request');
        },
      },
    );
    assert.equal(exitCode, 1);
    assert.deepEqual(serverEnvironment, { CRUCIBLE_CONFIG_DIR: temporaryDirectory, KEEP_ME: '1', CRUCIBLE_BRANCHES_FILE: join(temporaryDirectory, 'out.json.branches.json') });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent refreshes an expired session while the scene server starts', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-agent-refresh-early-'));
  try {
    writeFileSync(join(temporaryDirectory, 'auth.json'), JSON.stringify({
      version: 1,
      issuer: 'https://accounts.codepawl.com/api/auth',
      proxyUrl: 'https://agent.codepawl.com',
      clientId: 'crucible-cli',
      accessToken: 'expired-access-token',
      refreshToken: 'refresh-token',
      expiresAt: 1,
    }));
    const requestedUrls = [];
    const fetchImplementation = async url => {
      requestedUrls.push(String(url));
      if (String(url).includes('/.well-known/')) {
        return new Response(JSON.stringify({
          issuer: 'https://accounts.codepawl.com/api/auth',
          authorization_endpoint: 'https://accounts.codepawl.com/api/auth/oauth2/authorize',
          token_endpoint: 'https://accounts.codepawl.com/api/auth/oauth2/token',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ access_token: 'fresh-access-token', refresh_token: 'next-refresh-token', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    let urlsSeenWhileServerStarted = null;
    const exitCode = await runAgentCommand(
      ['Make a cube', '--out', join(temporaryDirectory, 'out.json')],
      {
        environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory },
        fetchImplementation,
        log: () => {},
        error: () => {},
        createMcpClient: async () => {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
          urlsSeenWhileServerStarted = [...requestedUrls];
          throw new Error('stop before any model request');
        },
      },
    );
    assert.equal(exitCode, 1);
    assert.ok(urlsSeenWhileServerStarted.some(url => url.endsWith('/oauth2/token')), `the refresh ran beside the server start: ${urlsSeenWhileServerStarted.join(', ')}`);
    assert.equal(urlsSeenWhileServerStarted.some(url => new URL(url).hostname === 'agent.codepawl.com'), false, 'no model request yet');
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible agent --debug traces routes, model requests and tool calls on stderr without the key', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-agent-debug-'));
  try {
    const stderrLines = [];
    const stdoutLines = [];
    let modelCalls = 0;
    const fetchImplementation = async () => {
      modelCalls += 1;
      const content = modelCalls === 1
        ? [{ type: 'tool_use', id: 'call-1', name: 'scene_inspect', input: {} }]
        : [{ type: 'text', text: 'Done.' }];
      return new Response(JSON.stringify({ content, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const exitCode = await runAgentCommand(
      ['Make a cube', '--provider', 'anthropic', '--out', join(temporaryDirectory, 'out.json'), '--json', '--debug', '--no-stream'],
      {
        environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory, ANTHROPIC_API_KEY: 'sk-secret-debug-key' },
        fetchImplementation,
        log: line => stdoutLines.push(line),
        error: line => stderrLines.push(line),
        createMcpClient: async () => ({
          tools: [{ name: 'scene_inspect', description: 'Inspect', input_schema: { type: 'object' } }],
          rawTools: [{ name: 'scene_inspect', description: 'Inspect', inputSchema: { type: 'object' } }],
          callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'No scene is open.\nCall scene_create first.' }] }),
          close: async () => {},
        }),
      },
    );
    assert.equal(exitCode, 0, stderrLines.join('\n'));
    const trace = stderrLines.join('\n');
    assert.match(trace, /\[debug \+\d+\.\d\ds\] crucible \S+, node v\d+/);
    assert.match(trace, /route 1: anthropic \S+ \(anthropic\) at api\.anthropic\.com/);
    assert.match(trace, /scene server ready in \d+ ms with 1 tools/);
    assert.match(trace, /turn 1 model anthropic \S+ attempt 1: ok in \d+ ms/);
    assert.match(trace, /turn 1 tool scene_inspect: error: No scene is open\. Call scene_create first\. in \d+ ms/);
    assert.equal(trace.includes('sk-secret-debug-key'), false);
    assert.equal(trace.includes('Make a cube'), false);
    assert.equal(stdoutLines.length, 1, 'stdout still carries only the JSON result');
    assert.equal(JSON.parse(stdoutLines[0]).ok, true);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('a failed crucible agent run points at --debug, and a failed model request is traced with its status', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'crucible-agent-debug-fail-'));
  try {
    const run = async extraArguments => {
      const stderrLines = [];
      const exitCode = await runAgentCommand(
        ['Make a cube', '--provider', 'anthropic', '--out', join(temporaryDirectory, 'out.json'), '--no-stream', ...extraArguments],
        {
          environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory, ANTHROPIC_API_KEY: 'sk-secret-debug-key' },
          fetchImplementation: async () => new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404, headers: { 'content-type': 'application/json' } }),
          log: () => {},
          error: line => stderrLines.push(line),
          createMcpClient: async () => ({ tools: [], rawTools: [], callTool: async () => ({}), close: async () => {} }),
        },
      );
      return { exitCode, text: stderrLines.join('\n') };
    };
    const plain = await run([]);
    assert.equal(plain.exitCode, 1);
    assert.match(plain.text, /Run it again with --debug/);
    const traced = await run(['--debug']);
    assert.equal(traced.exitCode, 1);
    assert.match(traced.text, /turn 1 model anthropic \S+ attempt 1: failed \(404\) in \d+ ms: .*model not found/);
    assert.equal(traced.text.includes('Run it again with --debug'), false);
    assert.equal(traced.text.includes('sk-secret-debug-key'), false);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('describeToolStep gives the removed set-game operation the generic label', () => {
  assert.deepEqual(
    describeToolStep('scene_apply', { operations: [{ type: 'set-game', game: { mode: 'play' } }] }),
    { label: 'Applied set-game' },
  );
});
