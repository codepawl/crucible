import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  addTokenUsage,
  callRoutedModel,
  computeRetryDelayMs,
  convertMessagesToOpenAi,
  emptyTokenUsage,
  fetchProviderModels,
  normalizeAnthropicResponse,
  normalizeOpenAiResponse,
  sanitizeSchemaForOpenAi,
  toOpenAiToolDefinitions,
} from '../bin/crucible-ai-transport.mjs';

test('sanitizeSchemaForOpenAi and toOpenAiToolDefinitions strip $schema, collapse prefixItems, and keep object schemas valid', () => {
  const sanitized = sanitizeSchemaForOpenAi({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      position: {
        type: 'array',
        prefixItems: [{ type: 'number' }, { type: 'number' }, { type: 'number' }],
      },
      metadata: {
        description: 'Arbitrary key-value metadata',
      },
    },
  });

  assert.equal('$schema' in sanitized, false);
  assert.deepEqual(sanitized.properties.position, {
    type: 'array',
    items: { type: 'number' },
  });
  assert.deepEqual(sanitized.properties.metadata, {
    description: 'Arbitrary key-value metadata',
    type: 'object',
    properties: {},
  });

  const tools = toOpenAiToolDefinitions([{
    name: 'scene_create',
    description: 'Create scene',
    inputSchema: { type: 'object' },
  }]);
  assert.deepEqual(tools, [{
    type: 'function',
    function: {
      name: 'scene_create',
      description: 'Create scene',
      parameters: { type: 'object', properties: {} },
    },
  }]);
});

test('convertMessagesToOpenAi converts assistant tool_calls, tool results, and optional base64 vision images', () => {
  const history = [
    { role: 'user', content: 'Build a lantern' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Creating lantern' },
        { type: 'tool_use', id: 'call_1', name: 'scene_look', input: { width: 320 } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call_1',
          is_error: false,
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
            { type: 'text', text: '{"ok":true}' },
          ],
        },
      ],
    },
  ];

  const withVision = convertMessagesToOpenAi(history, { includeVision: true });
  assert.equal(withVision[0].role, 'system');
  assert.equal(withVision[1].role, 'user');
  assert.equal(withVision[2].role, 'assistant');
  assert.equal(withVision[2].tool_calls[0].function.name, 'scene_look');
  assert.deepEqual(withVision[3], { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' });
  assert.equal(withVision[4].role, 'user');
  assert.equal(withVision[4].content[1].type, 'image_url');
  assert.equal(withVision[4].content[1].image_url.url, 'data:image/png;base64,QUJD');

  const withoutVision = convertMessagesToOpenAi(history, { includeVision: false });
  assert.equal(withoutVision.length, 4);
});

test('normalizeOpenAiResponse handles valid tool calls, malformed JSON arguments, and usage totals', () => {
  const normalized = normalizeOpenAiResponse({
    id: 'chatcmpl-1',
    model: 'gpt-4o',
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        content: 'Inspecting first.',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'scene_inspect', arguments: '{"limit":5}' } },
          { id: 'c2', type: 'function', function: { name: 'scene_apply', arguments: '{"broken": ' } },
        ],
      },
    }],
    usage: { prompt_tokens: 120, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 30 } },
  });

  assert.equal(normalized.stopReason, 'tool_use');
  assert.equal(normalized.content[0].text, 'Inspecting first.');
  assert.deepEqual(normalized.content[1], { type: 'tool_use', id: 'c1', name: 'scene_inspect', input: { limit: 5 } });
  assert.equal(normalized.content[2].malformed, true);
  assert.equal(normalized.malformedToolCalls.length, 1);
  assert.deepEqual(normalized.usage, {
    inputTokens: 120,
    outputTokens: 45,
    cacheReadTokens: 30,
    cacheCreationTokens: 0,
  });

  const totals = emptyTokenUsage();
  addTokenUsage(totals, normalized.usage);
  addTokenUsage(totals, normalizeAnthropicResponse({
    content: [{ type: 'text', text: 'Done' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
  }).usage);
  assert.deepEqual(totals, {
    inputTokens: 130,
    outputTokens: 50,
    cacheReadTokens: 32,
    cacheCreationTokens: 3,
  });
});

test('callRoutedModel retries 429 with Retry-After, fails over on 503, and falls back when vision is rejected', async () => {
  let primaryCalls = 0;
  let secondaryCalls = 0;

  const primaryServer = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    primaryCalls += 1;
    if (request.url.endsWith('/chat/completions') && primaryCalls === 1) {
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      response.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: `upstream overloaded for ${body.model}` } }));
  });

  const secondaryServer = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    secondaryCalls += 1;
    if (request.url.endsWith('/chat/completions')) {
      const hasImageUrl = JSON.stringify(body.messages).includes('image_url');
      if (hasImageUrl && secondaryCalls === 1) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'This model does not support image_url vision blocks.' } }));
        return;
      }
      assert.equal(request.headers['x-api-key'], undefined);
      assert.equal(request.headers.authorization, 'Bearer backup-secret');
      assert.equal(request.headers['x-title'], 'Crucible');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        id: 'backup-1',
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content: 'Handled cleanly without vision.' } }],
        usage: { prompt_tokens: 40, completion_tokens: 12 },
      }));
      return;
    }
    response.writeHead(404);
    response.end();
  });

  await Promise.all([
    new Promise(resolveListen => primaryServer.listen(0, '127.0.0.1', resolveListen)),
    new Promise(resolveListen => secondaryServer.listen(0, '127.0.0.1', resolveListen)),
  ]);

  try {
    const primaryUrl = `http://127.0.0.1:${primaryServer.address().port}/v1`;
    const secondaryUrl = `http://127.0.0.1:${secondaryServer.address().port}/v1`;
    assert.equal(computeRetryDelayMs(new Headers({ 'retry-after': '2' }), 0), 2000);

    const routed = await callRoutedModel({
      routes: [
        {
          name: 'primary',
          format: 'openai',
          auth: 'bearer',
          managedProxy: false,
          baseUrl: primaryUrl,
          apiKeyEnv: 'PRIMARY_KEY',
          model: 'primary-model',
          attribution: false,
          headers: {},
        },
        {
          name: 'secondary',
          format: 'openai',
          auth: 'bearer',
          managedProxy: false,
          baseUrl: secondaryUrl,
          apiKeyEnv: 'SECONDARY_KEY',
          model: 'secondary-model',
          attribution: true,
          headers: {},
        },
      ],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect this image' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
          ],
        },
      ],
      rawTools: [],
      anthropicTools: [],
      maxTokens: 1024,
      runId: 'run-failover-1',
      environment: {
        PRIMARY_KEY: 'primary-secret',
        SECONDARY_KEY: 'backup-secret',
      },
      sleep: () => Promise.resolve(),
    });

    assert.equal(primaryCalls, 3);
    assert.equal(secondaryCalls, 2);
    assert.equal(routed.routeUsed.name, 'secondary');
    assert.equal(routed.payload.content[0].text, 'Handled cleanly without vision.');
    assert.equal(routed.routeHistory.length, 4);

    const listedModels = await fetchProviderModels({
      name: 'crucible',
      managedProxy: true,
      auth: 'oauth',
    }, { environment: { CRUCIBLE_CONFIG_DIR: primaryUrl } });
    assert.equal(listedModels.source, 'aliases');
    assert.equal(listedModels.models.length, 3);
  } finally {
    primaryServer.closeAllConnections?.();
    secondaryServer.closeAllConnections?.();
    await Promise.all([
      new Promise(resolveClose => primaryServer.close(resolveClose)),
      new Promise(resolveClose => secondaryServer.close(resolveClose)),
    ]);
  }
});
