import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  addTokenUsage,
  callRoutedModel,
  computeRetryDelayMs,
  consumeAnthropicSseStream,
  consumeOpenAiResponsesSseStream,
  consumeOpenAiSseStream,
  convertMessagesToOpenAi,
  convertMessagesToOpenAiResponses,
  emptyTokenUsage,
  fetchProviderModels,
  normalizeAnthropicResponse,
  normalizeOpenAiResponse,
  normalizeOpenAiResponsesPayload,
  sanitizeSchemaForOpenAi,
  toAnthropicWireMessages,
  toOpenAiResponsesToolDefinitions,
  toOpenAiToolDefinitions,
} from '../bin/crucible-ai-transport.mjs';
import { classifyClaudeThinkingMode } from '../bin/crucible-claude-reasoning.mjs';
import { listTools } from '../scripts/measure-tool-cost.mjs';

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
    minItems: 3,
    maxItems: 3,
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

const TRANSLATION_TUPLE_SCHEMA = {
  type: 'array',
  prefixItems: [{ type: 'number' }, { type: 'number' }, { type: 'number' }],
  items: false,
  minItems: 3,
  maxItems: 3,
  description: 'Translation in meters',
};

test('sanitizeSchemaForOpenAi turns a closed number tuple into a bounded number array and keeps its description', () => {
  assert.deepEqual(sanitizeSchemaForOpenAi(TRANSLATION_TUPLE_SCHEMA), {
    type: 'array',
    items: { type: 'number' },
    minItems: 3,
    maxItems: 3,
    description: 'Translation in meters',
  });
});

test('sanitizeSchemaForOpenAi gives an array of unknown values scalar or number list items instead of empty objects', () => {
  assert.deepEqual(sanitizeSchemaForOpenAi({ type: 'array', items: {} }).items, {
    anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'array', items: { type: 'number' } }, { type: 'object' }],
  });
});

test('sanitizeSchemaForOpenAi bounds a tuple that carries no length and reads the array form of items', () => {
  const expected = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
  assert.deepEqual(sanitizeSchemaForOpenAi({ type: 'array', items: [{ type: 'number' }, { type: 'number' }] }), expected);
  assert.deepEqual(sanitizeSchemaForOpenAi({ type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], items: false }), expected);
});

test('sanitizeSchemaForOpenAi unions the element schemas of a mixed tuple', () => {
  const sanitized = sanitizeSchemaForOpenAi({
    type: 'array',
    prefixItems: [{ type: 'string' }, { type: 'number' }],
    items: false,
  });
  assert.deepEqual(sanitized.items, { anyOf: [{ type: 'string' }, { type: 'number' }] });
  assert.equal(sanitized.minItems, 2);
  assert.equal(sanitized.maxItems, 2);
});

test('sanitizeSchemaForOpenAi reaches tuples inside objects, arrays, unions with null and $defs', () => {
  const sanitized = sanitizeSchemaForOpenAi({
    type: 'object',
    properties: {
      nodes: { type: 'array', items: { type: 'object', properties: { translation: TRANSLATION_TUPLE_SCHEMA } } },
      optional: { anyOf: [TRANSLATION_TUPLE_SCHEMA, { type: 'null' }] },
    },
    $defs: { Vector3: TRANSLATION_TUPLE_SCHEMA },
  });
  const expectedItems = { type: 'number' };
  assert.deepEqual(sanitized.properties.nodes.items.properties.translation.items, expectedItems);
  assert.deepEqual(sanitized.properties.optional.anyOf[0].items, expectedItems);
  assert.deepEqual(sanitized.properties.optional.anyOf[1], { type: 'null' });
  assert.deepEqual(sanitized.$defs.Vector3.items, expectedItems);
});

function isPlainObjectValue(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyItemSchema(value) {
  if (!isPlainObjectValue(value)) {
    return false;
  }
  const keys = Object.keys(value);
  const isBareObject = value.type === 'object' && keys.length === 2 && isPlainObjectValue(value.properties)
    && Object.keys(value.properties).length === 0;
  return keys.length === 0 || isBareObject;
}

function findEmptyArrayItems(schemaNode, path, findings) {
  if (Array.isArray(schemaNode)) {
    schemaNode.forEach((entry, index) => findEmptyArrayItems(entry, `${path}[${index}]`, findings));
    return;
  }
  if (!isPlainObjectValue(schemaNode)) {
    return;
  }
  const { items } = schemaNode;
  const hasEmptyItems = Array.isArray(items) ? items.some(isEmptyItemSchema) : isEmptyItemSchema(items);
  if (hasEmptyItems) {
    findings.push(path);
  }
  for (const [key, value] of Object.entries(schemaNode)) {
    findEmptyArrayItems(value, `${path}.${key}`, findings);
  }
}

test('no tool schema sent to the OpenAI format has an array whose items are an empty object', async () => {
  const definitions = toOpenAiToolDefinitions(await listTools());
  assert.ok(definitions.length > 0);
  const findings = [];
  for (const definition of definitions) {
    findEmptyArrayItems(definition.function.parameters, definition.function.name, findings);
  }
  assert.deepEqual(findings, []);
  const sceneCreate = definitions.find(definition => definition.function.name === 'scene_create');
  assert.equal(sceneCreate.function.parameters.$defs.Vector3.items.type, 'number');
  assert.equal(sceneCreate.function.parameters.$defs.Vector3.maxItems, 3);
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

test('consumeAnthropicSseStream and consumeOpenAiSseStream assemble incremental text, tool calls, usage, and ttftMs', async () => {
  const encoder = new TextEncoder();
  const anthropicStream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode([
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg_s1","model":"claude-sonnet-5-5","usage":{"input_tokens":45,"cache_read_input_tokens":10}}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Building "}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"mug."}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"scene_inspect","input":{}}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"kind\\":"}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"counts\\"}"}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":18}}',
        '',
        '',
      ].join('\n')));
      controller.close();
    },
  });

  const anthropicDeltas = [];
  let tick = 1000;
  const anthropicOutcome = await consumeAnthropicSseStream(
    new Response(anthropicStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    {
      startedAt: 1000,
      now: () => {
        tick += 12;
        return tick;
      },
      onTextDelta: chunk => anthropicDeltas.push(chunk),
    },
  );
  assert.equal(anthropicOutcome.streamed, true);
  assert.equal(anthropicOutcome.ttftMs, 12);
  assert.deepEqual(anthropicDeltas, ['Building ', 'mug.']);
  assert.equal(anthropicOutcome.payload.stopReason, 'tool_use');
  assert.equal(anthropicOutcome.payload.content[0].text, 'Building mug.');
  assert.deepEqual(anthropicOutcome.payload.content[1].input, { kind: 'counts' });
  assert.deepEqual(anthropicOutcome.payload.usage, {
    inputTokens: 45,
    outputTokens: 18,
    cacheReadTokens: 10,
    cacheCreationTokens: 0,
  });

  const openAiStream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode([
        'data: {"id":"chatcmpl_1","model":"gpt-5.2","choices":[{"index":0,"delta":{"content":"On "}}]}',
        '',
        'data: {"id":"chatcmpl_1","model":"gpt-5.2","choices":[{"index":0,"delta":{"content":"it.","tool_calls":[{"index":0,"id":"call_o1","type":"function","function":{"name":"scene_","arguments":"{\\"ok\\":"}}]}}]}',
        '',
        'data: {"id":"chatcmpl_1","model":"gpt-5.2","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"look","arguments":"true}"}}]},"finish_reason":"tool_calls"}]}',
        '',
        'data: {"id":"chatcmpl_1","model":"gpt-5.2","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":8}}',
        '',
        'data: [DONE]',
        '',
        '',
      ].join('\n')));
      controller.close();
    },
  });

  const openAiDeltas = [];
  const openAiOutcome = await consumeOpenAiSseStream(
    new Response(openAiStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    { onTextDelta: chunk => openAiDeltas.push(chunk), startedAt: 500, now: () => 525 },
  );
  assert.equal(openAiOutcome.streamed, true);
  assert.equal(openAiOutcome.ttftMs, 25);
  assert.deepEqual(openAiDeltas, ['On ', 'it.']);
  assert.equal(openAiOutcome.payload.content[0].text, 'On it.');
  assert.equal(openAiOutcome.payload.content[1].name, 'scene_look');
  assert.deepEqual(openAiOutcome.payload.content[1].input, { ok: true });
  assert.equal(openAiOutcome.payload.usage.inputTokens, 20);
  assert.equal(openAiOutcome.payload.usage.outputTokens, 8);
});

test('callRoutedModel streams OpenAI SSE over HTTP, falls back on JSON, forwards effort, and aborts immediately without failover', async () => {
  const seenBodies = [];
  let mode = 'sse';
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenBodies.push(body);
      if (mode === 'sse') {
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.write('data: {"id":"s1","model":"router-model","choices":[{"index":0,"delta":{"content":"Streamed "}}]}\n\n');
        response.write('data: {"id":"s1","model":"router-model","choices":[{"index":0,"delta":{"content":"reply."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\n');
        response.write('data: [DONE]\n\n');
        response.end();
        return;
      }
      if (mode === 'json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id: 'j1',
          model: 'router-model',
          choices: [{ finish_reason: 'stop', message: { content: 'Plain JSON fallback.' } }],
          usage: { prompt_tokens: 9, completion_tokens: 3 },
        }));
        return;
      }
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Should not reach when aborted' } }));
    });
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const route = {
    name: 'router',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKeyEnv: 'ROUTER_KEY',
    model: 'router-model',
    attribution: false,
    headers: {},
  };

  try {
    const streamedChunks = [];
    const sseTurn = await callRoutedModel({
      routes: [route],
      messages: [{ role: 'user', content: 'Hi' }],
      maxTokens: 512,
      stream: true,
      effort: 'high',
      onTextDelta: delta => streamedChunks.push(delta),
      environment: { ROUTER_KEY: 'secret-token' },
    });
    assert.equal(seenBodies[0].stream, true);
    assert.equal(seenBodies[0].reasoning_effort, 'high');
    assert.equal(sseTurn.streamed, true);
    assert.deepEqual(streamedChunks, ['Streamed ', 'reply.']);
    assert.equal(sseTurn.payload.content[0].text, 'Streamed reply.');

    mode = 'json';
    const fallbackChunks = [];
    const jsonTurn = await callRoutedModel({
      routes: [route],
      messages: [{ role: 'user', content: 'Hi again' }],
      maxTokens: 512,
      stream: true,
      onTextDelta: delta => fallbackChunks.push(delta),
      environment: { ROUTER_KEY: 'secret-token' },
    });
    assert.equal(seenBodies[1].reasoning_effort, undefined);
    assert.equal(jsonTurn.streamed, false);
    assert.deepEqual(fallbackChunks, ['Plain JSON fallback.']);

    const controller = new AbortController();
    controller.abort();
    const requestCountBeforeAbort = seenBodies.length;
    await assert.rejects(
      () => callRoutedModel({
        routes: [route, { ...route, name: 'backup' }],
        messages: [{ role: 'user', content: 'Cancelled' }],
        maxTokens: 512,
        signal: controller.signal,
        environment: { ROUTER_KEY: 'secret-token' },
      }),
      error => error.category === 'aborted' && error.code === 'ABORT_ERR',
    );
    assert.equal(seenBodies.length, requestCountBeforeAbort, 'pre-aborted signal must not hit network or failover');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolveClose => server.close(resolveClose));
  }
});

const CLAUDE_ANSWER = {
  id: 'msg_1',
  model: 'claude-sonnet-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'done' }],
  usage: { input_tokens: 3, output_tokens: 2 },
};

function createRecordingFetch(answerBuilder = () => new Response(JSON.stringify(CLAUDE_ANSWER), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})) {
  const requests = [];
  const fetchImplementation = async (url, init) => {
    requests.push({ url, bodyText: init.body, body: JSON.parse(init.body) });
    return answerBuilder(requests.length);
  };
  return { requests, fetchImplementation };
}

function claudeRoutes(model) {
  return {
    managed: {
      name: 'crucible',
      format: 'anthropic',
      auth: 'oauth',
      managedProxy: true,
      model,
      headers: {},
    },
    direct: {
      name: 'claude-direct',
      format: 'anthropic',
      auth: 'anthropic-key',
      managedProxy: false,
      baseUrl: 'https://claude.example.test/v1',
      apiKeyEnv: 'CLAUDE_KEY',
      model,
      attribution: false,
      headers: {},
    },
  };
}

const CLAUDE_ENVIRONMENT = {
  CLAUDE_KEY: 'key',
  CRUCIBLE_AGENT_TOKEN: 'token',
  CRUCIBLE_AGENT_PROXY: 'https://proxy.example.test',
};

async function sendClaudeTurn(route, { effort, stream = false, maxTokens = 4096, messages, fetchImplementation }) {
  return callRoutedModel({
    routes: [route],
    messages: messages ?? [{ role: 'user', content: 'Hi' }],
    anthropicTools: [],
    maxTokens,
    stream,
    effort,
    environment: CLAUDE_ENVIRONMENT,
    fetchImplementation,
    runId: 'run-effort',
  });
}

test('Claude request bodies carry adaptive thinking and output_config.effort per level on the managed and direct routes', async () => {
  for (const routeKind of ['managed', 'direct']) {
    for (const stream of [false, true]) {
      for (const effort of ['low', 'medium', 'high']) {
        const recording = createRecordingFetch();
        await sendClaudeTurn(claudeRoutes('claude-sonnet-5-5')[routeKind], { effort, stream, fetchImplementation: recording.fetchImplementation });
        const { body } = recording.requests[0];
        assert.deepEqual(body.thinking, { type: 'adaptive' }, `${routeKind} stream=${stream} ${effort}`);
        assert.deepEqual(body.output_config, { effort });
        assert.equal(body.temperature, undefined);
        assert.equal(body.stream, stream ? true : undefined);
      }
    }
  }
});

test('Claude request bodies are byte-identical to the pre-effort shape when --effort is not set', async () => {
  const baseline = {
    managed: '{"model":"claude-sonnet-5-5","max_tokens":4096,"tools":[],"messages":[{"role":"user","content":"Hi"}],"cache_control":{"type":"ephemeral"}}',
    direct: `{"model":"claude-sonnet-5-5","max_tokens":4096,"system":${JSON.stringify(
      JSON.parse((await captureDirectBody()).bodyText).system,
    )},"tools":[],"messages":[{"role":"user","content":"Hi"}]}`,
  };
  for (const routeKind of ['managed', 'direct']) {
    const recording = createRecordingFetch();
    await sendClaudeTurn(claudeRoutes('claude-sonnet-5-5')[routeKind], { fetchImplementation: recording.fetchImplementation });
    assert.equal(recording.requests[0].bodyText, baseline[routeKind], routeKind);
  }
});

async function captureDirectBody() {
  const recording = createRecordingFetch();
  await sendClaudeTurn(claudeRoutes('claude-sonnet-5-5').direct, { fetchImplementation: recording.fetchImplementation });
  return recording.requests[0];
}

test('Claude models with a fixed thinking budget get budget_tokens below max_tokens and no effort field', async () => {
  const route = claudeRoutes('claude-haiku-4-5').direct; // house-lint-disable-line code/no-old-claude-model -- fixed-budget models are the case under test
  const recording = createRecordingFetch();
  await sendClaudeTurn(route, { effort: 'high', maxTokens: 4096, fetchImplementation: recording.fetchImplementation });
  assert.deepEqual(recording.requests[0].body.thinking, { type: 'enabled', budget_tokens: 4095 });
  assert.equal(recording.requests[0].body.output_config, undefined);

  await sendClaudeTurn(route, { effort: 'low', maxTokens: 64000, fetchImplementation: recording.fetchImplementation });
  assert.deepEqual(recording.requests[1].body.thinking, { type: 'enabled', budget_tokens: 1024 });

  await assert.rejects(
    () => sendClaudeTurn(route, { effort: 'medium', maxTokens: 1024, fetchImplementation: recording.fetchImplementation }),
    error => /--max-tokens above 1024/.test(error.message),
  );
  assert.equal(recording.requests.length, 2, 'the refused request never reaches the network');
});

test('classifyClaudeThinkingMode separates adaptive-thinking models from fixed-budget ones', () => {
  const adaptive = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-4-6', 'anthropic/claude-sonnet-5-5', 'sonnet', 'opus']; // house-lint-disable-line code/no-old-claude-model -- the classifier is tested on old ids
  const budget = ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-opus-4-1', 'claude-sonnet-4-5-20250929', 'claude-3-7-sonnet-20250219']; // house-lint-disable-line code/no-old-claude-model -- the classifier is tested on old ids
  for (const model of adaptive) {
    assert.equal(classifyClaudeThinkingMode(model), 'adaptive', model);
  }
  for (const model of budget) {
    assert.equal(classifyClaudeThinkingMode(model), 'budget', model);
  }
  assert.equal(classifyClaudeThinkingMode('claude-3-5-sonnet-20241022'), 'none'); // house-lint-disable-line code/no-old-claude-model -- models with no thinking are the case under test
  assert.equal(classifyClaudeThinkingMode('claude-3-haiku-20240307'), 'none'); // house-lint-disable-line code/no-old-claude-model -- models with no thinking are the case under test
});

test('thinking blocks from a non-streaming Claude answer go back unmodified on the next tool-use turn', async () => {
  const thinkingBlock = { type: 'thinking', thinking: 'plan the cube', signature: 'sig-abc==' };
  const redactedBlock = { type: 'redacted_thinking', data: 'opaque' };
  const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'scene_create', input: { recipe: {} } };
  const answer = { ...CLAUDE_ANSWER, stop_reason: 'tool_use', content: [thinkingBlock, redactedBlock, toolUse] };
  const recording = createRecordingFetch(() => new Response(JSON.stringify(answer), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }));
  const route = claudeRoutes('claude-sonnet-5-5').direct;
  const firstTurn = await sendClaudeTurn(route, { effort: 'high', fetchImplementation: recording.fetchImplementation });
  assert.deepEqual(firstTurn.payload.content, [thinkingBlock, redactedBlock, toolUse]);

  const history = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: firstTurn.payload.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'ok' }] }] },
  ];
  await sendClaudeTurn(route, { effort: 'high', messages: history, fetchImplementation: recording.fetchImplementation });
  assert.deepEqual(recording.requests[1].body.messages[1].content, [thinkingBlock, redactedBlock, toolUse]);
});

test('a streamed Claude answer rebuilds thinking blocks with their signature in order before the tool call', async () => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg_s', model: 'claude-sonnet-5-5', usage: { input_tokens: 5 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan ' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'it' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'xyz' } }],
    ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } }],
    ['content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_9', name: 'scene_create', input: {} } }],
    ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const sseText = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  const recording = createRecordingFetch(() => new Response(sseText, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  }));
  const turn = await sendClaudeTurn(claudeRoutes('claude-sonnet-5-5').managed, {
    effort: 'medium',
    stream: true,
    fetchImplementation: recording.fetchImplementation,
  });
  assert.equal(turn.streamed, true);
  assert.deepEqual(turn.payload.content, [
    { type: 'thinking', thinking: 'plan it', signature: 'sig-xyz' },
    { type: 'redacted_thinking', data: 'opaque' },
    { type: 'tool_use', id: 'toolu_9', name: 'scene_create', input: { a: 1 } },
  ]);
});

const OPENAI_CHAT_ANSWER = {
  id: 'chatcmpl-astra',
  model: 'gpt-6.2-astra',
  choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
};

function openAiCompatibleRoute(name, baseUrl, model) {
  return {
    name,
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl,
    apiKeyEnv: 'OPENAI_COMPAT_KEY',
    model,
    attribution: false,
    headers: {},
  };
}

test('OpenAI platform routes send max_completion_tokens and other OpenAI-compatible gateways keep max_tokens', async () => {
  const cases = [
    { route: openAiCompatibleRoute('openai', 'https://api.openai.com/v1', 'gpt-6.2-astra'), field: 'max_completion_tokens', absent: 'max_tokens' },
    { route: openAiCompatibleRoute('groq', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile'), field: 'max_tokens', absent: 'max_completion_tokens' },
    { route: openAiCompatibleRoute('ollama', 'http://127.0.0.1:11434/v1', 'qwen2.5-coder:14b'), field: 'max_tokens', absent: 'max_completion_tokens' },
  ];
  for (const { route, field, absent } of cases) {
    const recording = createRecordingFetch(() => new Response(JSON.stringify(OPENAI_CHAT_ANSWER), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const turn = await callRoutedModel({
      routes: [route],
      messages: [{ role: 'user', content: 'Build a lantern' }],
      maxTokens: 8192,
      effort: 'high',
      environment: { OPENAI_COMPAT_KEY: 'key' },
      fetchImplementation: recording.fetchImplementation,
      runId: 'run-output-limit',
    });
    const { url, body } = recording.requests[0];
    assert.equal(url, `${route.baseUrl}/chat/completions`, route.name);
    assert.equal(body.model, route.model);
    assert.equal(body[field], 8192, `${route.name} sends ${field}`);
    assert.equal(body[absent], undefined, `${route.name} omits ${absent}`);
    assert.equal(body.reasoning_effort, 'high');
    assert.deepEqual(turn.payload.content, [{ type: 'text', text: 'done' }]);
  }
});

const RESPONSES_HISTORY = [
  { role: 'user', content: 'Build a lantern' },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Looking first.' },
      { type: 'tool_use', id: 'call_look', name: 'scene_look', input: { view: 'front' } },
    ],
  },
  {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'call_look',
        content: [
          { type: 'text', text: '{"ok":true}' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        ],
      },
      { type: 'text', text: 'Make it warmer.' },
    ],
  },
];

test('convertMessagesToOpenAiResponses replays tool calls by call_id and puts rendered views inside the tool output', () => {
  assert.deepEqual(convertMessagesToOpenAiResponses(RESPONSES_HISTORY), [
    { role: 'user', content: 'Build a lantern' },
    { role: 'assistant', content: 'Looking first.' },
    { type: 'function_call', call_id: 'call_look', name: 'scene_look', arguments: '{"view":"front"}' },
    {
      type: 'function_call_output',
      call_id: 'call_look',
      output: [
        { type: 'input_text', text: '{"ok":true}' },
        { type: 'input_image', image_url: 'data:image/png;base64,QUJD' },
      ],
    },
    { role: 'user', content: 'Make it warmer.' },
  ]);
  const withoutVision = convertMessagesToOpenAiResponses(RESPONSES_HISTORY, { includeVision: false });
  assert.deepEqual(withoutVision[3], { type: 'function_call_output', call_id: 'call_look', output: '{"ok":true}' });
});

test('toOpenAiResponsesToolDefinitions flattens tools and turns strict mode off', () => {
  const [definition] = toOpenAiResponsesToolDefinitions([
    { name: 'scene_look', description: 'Look', inputSchema: { type: 'object', properties: { view: { type: 'string' } } } },
  ]);
  assert.equal(definition.type, 'function');
  assert.equal(definition.name, 'scene_look');
  assert.equal(definition.description, 'Look');
  assert.equal(definition.strict, false);
  assert.equal(definition.parameters.properties.view.type, 'string');
  assert.equal(definition.function, undefined);
});

test('normalizeOpenAiResponsesPayload maps text, tool calls, malformed arguments, the output limit and cached tokens', () => {
  const normalized = normalizeOpenAiResponsesPayload({
    id: 'resp_1',
    model: 'gpt-6.2-astra',
    status: 'completed',
    output: [
      { type: 'reasoning', id: 'rs_1', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: 'Placing the lantern.' }] },
      { type: 'function_call', call_id: 'call_a', name: 'scene_apply', arguments: '{"limit":2}' },
      { type: 'function_call', call_id: 'call_b', name: 'scene_apply', arguments: '{"broken": ' },
    ],
    usage: { input_tokens: 90, output_tokens: 40, input_tokens_details: { cached_tokens: 12 } },
  });
  assert.equal(normalized.stopReason, 'tool_use');
  assert.deepEqual(normalized.content[0], { type: 'text', text: 'Placing the lantern.' });
  assert.deepEqual(normalized.content[1], { type: 'tool_use', id: 'call_a', name: 'scene_apply', input: { limit: 2 } });
  assert.equal(normalized.content[2].malformed, true);
  assert.deepEqual(normalized.usage, { inputTokens: 90, outputTokens: 40, cacheReadTokens: 12, cacheCreationTokens: 0 });

  const cutOff = normalizeOpenAiResponsesPayload({
    status: 'incomplete',
    incomplete_details: { reason: 'max_output_tokens' },
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'Half' }] }],
  });
  assert.equal(cutOff.stopReason, 'max_tokens');
  assert.equal(normalizeOpenAiResponsesPayload({ status: 'completed', output: [] }).stopReason, 'end_turn');
  const filtered = normalizeOpenAiResponsesPayload({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] });
  assert.equal(filtered.stopReason, 'content_filter');
});

test('a Responses turn keeps its order, each message phase and the encrypted reasoning, and replays them to the same model only', () => {
  const normalized = normalizeOpenAiResponsesPayload({
    model: 'gpt-6.3-astra',
    status: 'completed',
    output: [
      { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking the light.' }] },
      { type: 'reasoning', id: 'rs_9', summary: [], encrypted_content: 'ENC' },
      { type: 'function_call', call_id: 'call_a', name: 'scene_look', arguments: '{}' },
      { type: 'message', phase: 'final_answer', content: [{ type: 'refusal', refusal: 'No.' }] },
    ],
  });
  assert.deepEqual(normalized.content, [
    { type: 'text', text: 'Checking the light.', phase: 'commentary' },
    { type: 'openai_reasoning', encryptedContent: 'ENC', summary: [], model: 'gpt-6.3-astra' },
    { type: 'tool_use', id: 'call_a', name: 'scene_look', input: {} },
    { type: 'text', text: 'No.', phase: 'final_answer' },
  ]);

  const history = [{ role: 'user', content: 'Build' }, { role: 'assistant', content: [
    { type: 'thinking', thinking: 'Claude thought', signature: 'sig' },
    ...normalized.content,
  ] }];
  assert.deepEqual(convertMessagesToOpenAiResponses(history, { model: 'gpt-6.3-astra' }).slice(1), [
    { role: 'assistant', content: 'Checking the light.', phase: 'commentary' },
    { type: 'reasoning', summary: [], encrypted_content: 'ENC' },
    { type: 'function_call', call_id: 'call_a', name: 'scene_look', arguments: '{}' },
    { role: 'assistant', content: 'No.', phase: 'final_answer' },
  ]);
  const otherModel = convertMessagesToOpenAiResponses(history, { model: 'gpt-6.2-astra' });
  assert.equal(otherModel.some(item => item.type === 'reasoning'), false);
  const datedSnapshot = [{ role: 'assistant', content: [{ ...normalized.content[1], model: 'gpt-4o-2024-08-06' }] }];
  assert.equal(convertMessagesToOpenAiResponses(datedSnapshot, { model: 'gpt-4o' })[0].type, 'reasoning');
  assert.deepEqual(convertMessagesToOpenAiResponses(datedSnapshot), []);
  for (const [writer, requested] of [['gpt-4o-mini-2024-07-18', 'gpt-4o'], ['gpt-4o', 'gpt-4'], ['gpt-6.3-astra', 'gpt-6.3']]) {
    const sibling = [{ role: 'assistant', content: [{ ...normalized.content[1], model: writer }] }];
    assert.deepEqual(convertMessagesToOpenAiResponses(sibling, { model: requested }), [], `${writer} reasoning stays away from ${requested}`);
  }
});

test('a turn that held only OpenAI reasoning is left out on the Claude and Chat Completions wires', () => {
  const history = [
    { role: 'user', content: 'Build' },
    { role: 'assistant', content: [{ type: 'openai_reasoning', encryptedContent: 'ENC', summary: [], model: 'gpt-6.3-astra' }] },
    { role: 'user', content: 'Again' },
  ];
  assert.deepEqual(toAnthropicWireMessages(history), [history[0], history[2]]);
  assert.deepEqual(convertMessagesToOpenAi(history).filter(message => message.role === 'assistant'), []);
});

test('the Claude wire drops OpenAI reasoning and the phase field a Responses turn left in the history', () => {
  const history = [{ role: 'assistant', content: [
    { type: 'text', text: 'Checking.', phase: 'commentary' },
    { type: 'openai_reasoning', encryptedContent: 'ENC', summary: [], model: 'gpt-6.3-astra' },
    { type: 'tool_use', id: 'call_a', name: 'scene_look', input: {} },
  ] }];
  assert.deepEqual(toAnthropicWireMessages(history), [{ role: 'assistant', content: [
    { type: 'text', text: 'Checking.' },
    { type: 'tool_use', id: 'call_a', name: 'scene_look', input: {} },
  ] }]);
  const plain = [{ role: 'assistant', content: [{ type: 'text', text: 'Hi' }] }];
  assert.equal(toAnthropicWireMessages(plain)[0], plain[0]);
  const phaseOnly = [{ role: 'assistant', content: [{ type: 'text', text: 'Done.', phase: 'final_answer' }] }];
  assert.deepEqual(toAnthropicWireMessages(phaseOnly), [{ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }]);
});

test('a failed Responses payload throws, retryable only for server-side codes', () => {
  assert.throws(
    () => normalizeOpenAiResponsesPayload({ status: 'failed', error: { code: 'server_error', message: 'boom' }, output: [] }),
    error => error.category === 'retryable' && /boom/.test(error.message),
  );
  assert.throws(
    () => normalizeOpenAiResponsesPayload({ status: 'failed', error: { code: 'invalid_prompt', message: 'bad prompt' }, output: [] }),
    error => error.category === 'fatal' && error.status === 'invalid_prompt',
  );
});

test('the openai-responses route posts to /responses with instructions, input, max_output_tokens, store false and reasoning effort', async () => {
  const recording = createRecordingFetch(() => new Response(JSON.stringify({
    id: 'resp_2',
    status: 'completed',
    output: [{ type: 'function_call', call_id: 'call_1', name: 'scene_look', arguments: '{}' }],
    usage: { input_tokens: 5, output_tokens: 3 },
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const turn = await callRoutedModel({
    routes: [{ ...openAiCompatibleRoute('openai', 'https://api.openai.com/v1', 'gpt-6.2-astra'), format: 'openai-responses' }],
    messages: [
      RESPONSES_HISTORY[0],
      { ...RESPONSES_HISTORY[1], content: [{ type: 'openai_reasoning', encryptedContent: 'ENC', summary: [], model: 'gpt-6.2-astra' }, ...RESPONSES_HISTORY[1].content] },
      RESPONSES_HISTORY[2],
    ],
    rawTools: [{ name: 'scene_look', description: 'Look', inputSchema: { type: 'object', properties: {} } }],
    maxTokens: 16000,
    effort: 'high',
    environment: { OPENAI_COMPAT_KEY: 'key' },
    fetchImplementation: recording.fetchImplementation,
    runId: 'run-responses',
  });
  const { url, body } = recording.requests[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(body.model, 'gpt-6.2-astra');
  assert.equal(typeof body.instructions, 'string');
  assert.ok(body.instructions.length > 0);
  assert.equal(body.input.length, 6);
  assert.deepEqual(body.input[1], { type: 'reasoning', summary: [], encrypted_content: 'ENC' }, 'the route model gets its own reasoning back');
  assert.equal(body.max_output_tokens, 16000);
  assert.equal(body.store, false);
  assert.deepEqual(body.include, ['reasoning.encrypted_content']);
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.equal(body.tools[0].name, 'scene_look');
  assert.equal(body.tool_choice, 'auto');
  for (const chatField of ['messages', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'stream_options']) {
    assert.equal(body[chatField], undefined, `no ${chatField} on the Responses API`);
  }
  assert.equal(turn.payload.stopReason, 'tool_use');
  assert.equal(turn.payload.content[0].name, 'scene_look');
  assert.equal(turn.routeHistory[0].format, 'openai-responses');
});

function sseResponse(events) {
  const text = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('consumeOpenAiResponsesSseStream streams text deltas and takes the turn from the completed response', async () => {
  const deltas = [];
  const decoded = await consumeOpenAiResponsesSseStream(sseResponse([
    { type: 'response.created', response: { id: 'resp_3', status: 'in_progress', output: [] } },
    { type: 'response.output_text.delta', delta: 'Warm ' },
    { type: 'response.output_text.delta', delta: 'glow.' },
    {
      type: 'response.completed',
      response: {
        id: 'resp_3',
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Warm glow.' }] }],
        usage: { input_tokens: 4, output_tokens: 2 },
      },
    },
  ]), { onTextDelta: chunk => deltas.push(chunk), now: () => 10, startedAt: 4 });
  assert.deepEqual(deltas, ['Warm ', 'glow.']);
  assert.equal(decoded.streamed, true);
  assert.equal(decoded.ttftMs, 6);
  assert.deepEqual(decoded.payload.content, [{ type: 'text', text: 'Warm glow.' }]);
  assert.equal(decoded.payload.usage.outputTokens, 2);

  const refusalDeltas = [];
  await consumeOpenAiResponsesSseStream(sseResponse([
    { type: 'response.refusal.delta', delta: 'I cannot ' },
    { type: 'response.refusal.delta', delta: 'build that.' },
    { type: 'response.refusal.done', refusal: 'I cannot build that.' },
    { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot build that.' }] }] } },
  ]), { onTextDelta: chunk => refusalDeltas.push(chunk) });
  assert.deepEqual(refusalDeltas, ['I cannot ', 'build that.']);
});

test('consumeOpenAiResponsesSseStream throws on a failed response and on a stream that never completes', async () => {
  await assert.rejects(
    consumeOpenAiResponsesSseStream(sseResponse([
      { type: 'response.failed', response: { status: 'failed', error: { message: 'server overloaded' } } },
    ])),
    error => /server overloaded/.test(error.message) && error.category === 'retryable',
  );
  await assert.rejects(
    consumeOpenAiResponsesSseStream(sseResponse([
      { type: 'error', code: 'context_length_exceeded', message: 'too long' },
    ])),
    error => /too long/.test(error.message) && error.category === 'fatal',
  );
  await assert.rejects(
    consumeOpenAiResponsesSseStream(sseResponse([{ type: 'response.output_text.delta', delta: 'Half' }])),
    /ended before the response completed/,
  );
});
