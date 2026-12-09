import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { parseAgentArguments, runAgentCommand } from '../bin/crucible-agent.mjs';
import { resolveRouteChain } from '../bin/crucible-ai-providers.mjs';
import {
  callRoutedModel,
  consumeOpenAiSseStream,
  toAnthropicWireMessages,
} from '../bin/crucible-ai-transport.mjs';
import { getValidAccessToken, loginWithOAuth } from '../bin/crucible-auth.mjs';
import { readAuthSession, writeAuthSession } from '../bin/crucible-auth-store.mjs';
import { createCrucibleMcpClient } from '../bin/crucible-mcp-client.mjs';
import { runProvidersCommand } from '../bin/crucible-providers.mjs';

const encoder = new TextEncoder();

function sseFrame(payload, eventName = null) {
  return encoder.encode(`${eventName ? `event: ${eventName}\n` : ''}data: ${JSON.stringify(payload)}\n\n`);
}

function streamResponse(frames, { failAfter = false } = {}) {
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(frame);
      }
      if (failAfter) {
        setTimeout(() => controller.error(new TypeError('terminated')), 5);
      } else {
        controller.close();
      }
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const routedCallDefaults = {
  messages: [{ role: 'user', content: 'hi' }],
  maxTokens: 256,
  stream: true,
  runId: 'run',
  sleep: async () => {},
  signedOutMessageBuilder: () => '',
  outOfCreditsMessageBuilder: () => '',
};
const openAiRoute = { name: 'local', model: 'm', format: 'openai', auth: 'none', baseUrl: 'http://127.0.0.1:1/v1', headers: {} };
const anthropicRoute = { ...openAiRoute, name: 'claude', format: 'anthropic' };

async function withTemporaryDirectory(prefix, run) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('a stream that breaks after showing text is not retried, so the text is never printed twice', async () => {
  let requests = 0;
  let printed = '';
  await assert.rejects(
    callRoutedModel({
      ...routedCallDefaults,
      routes: [openAiRoute, { ...openAiRoute, name: 'backup' }],
      onTextDelta: chunk => { printed += chunk; },
      fetchImplementation: async () => {
        requests += 1;
        return streamResponse([sseFrame({ choices: [{ delta: { content: 'Hel' } }] })], { failAfter: true });
      },
    }),
    /local \(m\) stopped partway through its answer, so the text above is incomplete: .*Run the request again\./,
  );
  assert.equal(requests, 1, 'no retry and no failover');
  assert.equal(printed, 'Hel');
});

test('a stream that breaks before any text is still retried', async () => {
  let requests = 0;
  let printed = '';
  const result = await callRoutedModel({
    ...routedCallDefaults,
    routes: [openAiRoute],
    onTextDelta: chunk => { printed += chunk; },
    fetchImplementation: async () => {
      requests += 1;
      if (requests === 1) {
        return streamResponse([], { failAfter: true });
      }
      return streamResponse([
        sseFrame({ choices: [{ delta: { content: 'Hello' } }] }),
        sseFrame({ choices: [{ finish_reason: 'stop', delta: {} }] }),
      ]);
    },
  });
  assert.equal(requests, 2);
  assert.equal(printed, 'Hello');
  assert.equal(result.payload.content[0].text, 'Hello');
});

test('an error event inside an Anthropic stream fails the turn; it is not returned as a short answer', async () => {
  const frames = [
    sseFrame({ type: 'message_start', message: { id: '1', model: 'm', usage: { input_tokens: 5 } } }, 'message_start'),
    sseFrame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start'),
    sseFrame({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'error'),
  ];
  let requests = 0;
  await assert.rejects(
    callRoutedModel({ ...routedCallDefaults, routes: [anthropicRoute], fetchImplementation: async () => { requests += 1; return streamResponse(frames); } }),
    /The provider reported an error partway through its answer: Overloaded/,
  );
  assert.ok(requests > 1, 'an overloaded stream with no text shown is retried');
});

test('an Anthropic stream that ends without a stop reason is a failure, and an error chunk in an OpenAI stream is too', async () => {
  const cutOff = [
    sseFrame({ type: 'message_start', message: { id: '1', model: 'm' } }, 'message_start'),
    sseFrame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start'),
  ];
  await assert.rejects(
    callRoutedModel({ ...routedCallDefaults, routes: [anthropicRoute], fetchImplementation: async () => streamResponse(cutOff) }),
    /the stream ended before the answer was complete/,
  );
  await assert.rejects(
    callRoutedModel({ ...routedCallDefaults, routes: [openAiRoute], fetchImplementation: async () => streamResponse([sseFrame({ error: { message: 'rate limit exceeded', type: 'rate_limit' } })]) }),
    /rate limit exceeded/,
  );
});

test('streamed OpenAI tool calls without an index stay separate calls', async () => {
  const toolCallFrame = toolCall => sseFrame({ choices: [{ delta: { tool_calls: [toolCall] } }] });
  const { payload } = await consumeOpenAiSseStream(streamResponse([
    toolCallFrame({ id: 'call_a', function: { name: 'scene_look', arguments: '{"a"' } }),
    toolCallFrame({ function: { arguments: ':1}' } }),
    toolCallFrame({ id: 'call_b', function: { name: 'scene_inspect', arguments: '{"b":2}' } }),
  ]));
  assert.deepEqual(
    payload.content.filter(block => block.type === 'tool_use').map(block => ({ id: block.id, name: block.name, input: block.input })),
    [{ id: 'call_a', name: 'scene_look', input: { a: 1 } }, { id: 'call_b', name: 'scene_inspect', input: { b: 2 } }],
  );
});

test('a tool call whose arguments did not parse goes back to an Anthropic route with only the API fields', () => {
  const messages = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'scene_apply', input: {}, rawArguments: '{bad', malformed: true, parseError: 'Invalid JSON' }] },
  ];
  const wire = toAnthropicWireMessages(messages);
  assert.deepEqual(wire[1].content, [{ type: 'tool_use', id: 't1', name: 'scene_apply', input: {} }]);
  assert.equal(wire[0], messages[0], 'untouched messages are passed through as they are');
  assert.equal(messages[1].content[0].malformed, true, 'the agent loop keeps its own copy');
});

test('a refresh that loses to another crucible process uses that process’s new session and keeps the file', async () => {
  await withTemporaryDirectory('crucible-refresh-race-', async directory => {
    const environment = { CRUCIBLE_CONFIG_DIR: directory };
    const issuer = 'https://accounts.codepawl.com/api/auth';
    const storedSession = { issuer, proxyUrl: 'https://agent.codepawl.com', clientId: 'crucible-cli', accessToken: 'old', refreshToken: 'R1', expiresAt: Date.now() - 1000 };
    await writeAuthSession(storedSession, { environment });
    const fetchImplementation = async url => {
      if (String(url).includes('.well-known')) {
        return new Response('{}', { status: 404 });
      }
      // The other process finishes its refresh while this one's request is in flight.
      await writeAuthSession({ ...storedSession, accessToken: 'access-from-other-process', refreshToken: 'R2', expiresAt: Date.now() + 3600 * 1000 }, { environment });
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    };
    const result = await getValidAccessToken({ environment, fetchImplementation });
    assert.equal(result.token, 'access-from-other-process');
    assert.equal((await readAuthSession({ environment })).refreshToken, 'R2');
  });
});

test('a refresh the issuer refuses with nothing newer on disk still signs out', async () => {
  await withTemporaryDirectory('crucible-refresh-refused-', async directory => {
    const environment = { CRUCIBLE_CONFIG_DIR: directory };
    await writeAuthSession({ issuer: 'https://accounts.codepawl.com/api/auth', proxyUrl: 'https://agent.codepawl.com', clientId: 'crucible-cli', accessToken: 'old', refreshToken: 'R1', expiresAt: Date.now() - 1000 }, { environment });
    const fetchImplementation = async url => (String(url).includes('.well-known')
      ? new Response('{}', { status: 404 })
      : new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    await assert.rejects(getValidAccessToken({ environment, fetchImplementation }), /session expired/);
    assert.equal(await readAuthSession({ environment }), null);
  });
});

test('a sign-in refused while the browser is still opening is reported, not raised as an unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await withTemporaryDirectory('crucible-login-refused-', async directory => {
      const openBrowser = async authorizeUrl => {
        const parsed = new URL(authorizeUrl);
        const redirect = new URL(parsed.searchParams.get('redirect_uri'));
        redirect.searchParams.set('state', parsed.searchParams.get('state'));
        redirect.searchParams.set('error', 'access_denied');
        await fetch(redirect);
        await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
      };
      await assert.rejects(
        loginWithOAuth({ environment: { CRUCIBLE_CONFIG_DIR: directory }, openBrowser, error: () => {}, fetchImplementation: async () => new Response('{}', { status: 404 }) }),
        /Sign-in failed \(access_denied\)/,
      );
      await new Promise(resolveDelay => setImmediate(resolveDelay));
    });
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

function fakeSceneServer({ onToolCall }) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  let buffered = '';
  child.stdin.on('data', data => {
    buffered += data.toString();
    let newlineIndex = buffered.indexOf('\n');
    while (newlineIndex !== -1) {
      const message = JSON.parse(buffered.slice(0, newlineIndex));
      buffered = buffered.slice(newlineIndex + 1);
      newlineIndex = buffered.indexOf('\n');
      if (message.id === undefined) {
        continue;
      }
      if (message.method === 'tools/call') {
        onToolCall(child, message);
        continue;
      }
      const result = message.method === 'tools/list' ? { tools: [{ name: 'scene_inspect', inputSchema: { type: 'object' } }] } : {};
      child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
    }
  });
  child.stdin.end = () => { setImmediate(() => child.emit('close', 0, null)); };
  child.kill = () => {};
  return child;
}

test('a character split across two reads of the scene server’s output arrives whole', async () => {
  const child = fakeSceneServer({
    onToolCall: (server, message) => {
      const line = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'node: Hộp quà' }] } })}\n`);
      const cut = line.indexOf(Buffer.from('ộ')) + 1;
      server.stdout.write(line.subarray(0, cut));
      setTimeout(() => server.stdout.write(line.subarray(cut)), 5);
    },
  });
  const client = await createCrucibleMcpClient({ tools: 'scene_inspect', spawnImplementation: () => child });
  const result = await client.callTool('scene_inspect', {});
  assert.equal(result.content[0].text, 'node: Hộp quà');
  await client.close();
});

test('a scene server that stops reading fails the waiting call with a message, not an uncaught error', async () => {
  const child = fakeSceneServer({
    onToolCall: server => {
      const writeError = new Error('write EPIPE');
      writeError.code = 'EPIPE';
      server.stdin.emit('error', writeError);
    },
  });
  const client = await createCrucibleMcpClient({ tools: 'scene_inspect', spawnImplementation: () => child });
  await assert.rejects(client.callTool('scene_inspect', {}), /MCP server stopped reading requests \(EPIPE\)/);
  await assert.rejects(client.callTool('scene_inspect', {}), /MCP server connection is closed/);
  await client.close();
});

test('a custom endpoint with no model asks for one; the agent’s default alias is not sent to it', async () => {
  await assert.rejects(
    resolveRouteChain({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'haiku', modelExplicit: false, environment: {}, storeOptions: { environment: {} } }),
    /No model specified for provider "custom"\. Pass --model/,
  );
  const chosen = await resolveRouteChain({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3', modelExplicit: true, environment: {}, storeOptions: { environment: {} } });
  assert.equal(chosen.routes[0].model, 'llama3');
});

test('providers test fails for the Crucible proxy when it cannot be reached or refuses the session', async () => {
  await withTemporaryDirectory('crucible-providers-test-', async directory => {
    const environment = { CRUCIBLE_CONFIG_DIR: directory, CRUCIBLE_AGENT_TOKEN: 'test-token' };
    const runTest = async fetchImplementation => {
      const lines = [];
      const exitCode = await runProvidersCommand(['test', 'crucible', '--json'], { environment, fetchImplementation, log: line => lines.push(line), error: line => lines.push(line) });
      return { exitCode, text: lines.join('\n') };
    };
    const unreachable = await runTest(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    assert.equal(unreachable.exitCode, 1);
    assert.match(unreachable.text, /Could not reach the Crucible proxy at agent\.codepawl\.com: ECONNREFUSED/);
    assert.equal(unreachable.text.includes('test-token'), false);
    const refused = await runTest(async () => new Response('{}', { status: 401 }));
    assert.equal(refused.exitCode, 1);
    assert.match(refused.text, /answered HTTP 401 for its model list\. Run `crucible auth login`/);
    const reachable = await runTest(async () => new Response(JSON.stringify({ data: [{ id: 'haiku' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    assert.equal(reachable.exitCode, 0);
  });
});

test('crucible agent takes a prompt that starts with "--" after a lone "--", and refuses blank or non-decimal numbers', () => {
  assert.equal(parseAgentArguments(['--max-turns', '5', '--', '--make the mug blue']).prompt, '--make the mug blue');
  assert.throws(() => parseAgentArguments(['--make the mug blue']), /A prompt that starts with "--" goes after a lone "--"/);
  assert.throws(() => parseAgentArguments(['first', '--', 'second']), /After "--" pass exactly one prompt/);
  assert.throws(() => parseAgentArguments(['--', 'one', 'two']), /After "--" pass exactly one prompt/);
  assert.throws(() => parseAgentArguments(['hi', '--max-images', '']), /--max-images must be a whole number from 0 to 10, got ""/);
  assert.throws(() => parseAgentArguments(['hi', '--max-turns', '0x10']), /--max-turns must be a whole number/);
  assert.equal(parseAgentArguments(['hi', '--max-turns', '7']).maxTurns, 7);
});

test('a run that stops at --max-turns keeps its session, so --session can continue it', async () => {
  await withTemporaryDirectory('crucible-max-turns-', async directory => {
    const sessionPath = join(directory, 'session.json');
    const outPath = join(directory, 'scene.json');
    const errors = [];
    const exitCode = await runAgentCommand(
      ['edit', '--max-turns', '1', '--session', sessionPath, '--out', outPath, '--provider', 'anthropic', '--tools', 'scene_apply', '--no-stream'],
      {
        environment: { CRUCIBLE_CONFIG_DIR: directory, ANTHROPIC_API_KEY: 'test-key' },
        installSignalHandlers: false,
        log: () => {},
        error: line => errors.push(line),
        fetchImplementation: async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', id: 't1', name: 'scene_apply', input: { operations: [] } }], usage: {} }), { status: 200, headers: { 'content-type': 'application/json' } }),
        createMcpClient: async () => ({
          tools: [{ name: 'scene_apply', description: '', input_schema: { type: 'object' } }],
          rawTools: [{ name: 'scene_apply', inputSchema: { type: 'object' } }],
          callTool: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
          exportAndWriteRecipe: async path => writeFile(path, '{"edited":true}'),
          close: async () => {},
        }),
      },
    );
    assert.equal(exitCode, 1);
    await access(outPath);
    await access(sessionPath);
    assert.match(errors.join('\n'), new RegExp(`to continue with --session ${sessionPath.replaceAll('\\', '\\\\')}`));
  });
});
