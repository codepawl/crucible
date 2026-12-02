import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ATTRIBUTION_REFERER,
  ATTRIBUTION_TITLE,
  BUILT_IN_PROVIDERS,
  addProviderProfile,
  buildAttributionHeaders,
  listProviderProfiles,
  parseRouteTarget,
  readProvidersConfig,
  removeProviderProfile,
  resolveRouteApiKey,
  resolveRouteChain,
  setDefaultProvider,
  summarizeRoute,
  validateHeaders,
  validateProviderProfile,
} from '../bin/crucible-ai-providers.mjs';
import { runProvidersCommand } from '../bin/crucible-providers.mjs';

async function createTempDirectory(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

test('built-in providers cover crucible default and documented OpenAI/Anthropic endpoints', () => {
  assert.equal(BUILT_IN_PROVIDERS.crucible.managedProxy, true);
  assert.equal(BUILT_IN_PROVIDERS.crucible.format, 'anthropic');
  assert.equal(BUILT_IN_PROVIDERS.openai.format, 'openai');
  assert.equal(BUILT_IN_PROVIDERS.anthropic.format, 'anthropic');
  assert.equal(BUILT_IN_PROVIDERS.openrouter.attribution, true);
  assert.equal(BUILT_IN_PROVIDERS.ollama.auth, 'none');
  assert.equal(BUILT_IN_PROVIDERS.groq.apiKeyEnv, 'GROQ_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.cerebras.apiKeyEnv, 'CEREBRAS_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.gemini.apiKeyEnv, 'GEMINI_API_KEY');
});

test('validateHeaders and validateProviderProfile block forbidden headers, CRLF, and raw secret keys', () => {
  assert.throws(() => validateHeaders({ authorization: 'Bearer x' }), /cannot be set manually/);
  assert.throws(() => validateHeaders({ Host: 'evil.example' }), /cannot be set manually/);
  assert.throws(() => validateHeaders({ 'x-test': 'abc\r\nInjected: yes' }), /line-break/);
  assert.deepEqual(validateHeaders({ 'X-Partner-Tier': 'pro' }), { 'x-partner-tier': 'pro' });

  assert.throws(
    () => validateProviderProfile('partner', { baseUrl: 'http://remote.example/v1', format: 'openai', apiKeyEnv: 'PARTNER_KEY' }),
    /https:\/\//,
  );
  assert.throws(
    () => validateProviderProfile('partner', { baseUrl: 'https://partner.example/v1', format: 'openai', apiKeyEnv: 'lowercase-not-an-env-var' }),
    /environment variable name/,
  );
  assert.throws(
    () => validateProviderProfile('partner', { baseUrl: 'https://partner.example/v1', format: 'anthropic', auth: 'oauth' }),
    /oauth/,
  );

  const valid = validateProviderProfile('partner', {
    baseUrl: 'https://partner.example/v1/',
    format: 'openai',
    apiKeyEnv: 'PARTNER_API_KEY',
    defaultModel: 'qwen2.5-coder:14b',
    attribution: true,
    headers: { 'X-Workspace': 'studio' },
    fallbacks: ['groq'],
  });
  assert.equal(valid.baseUrl, 'https://partner.example/v1');
  assert.equal(valid.defaultModel, 'qwen2.5-coder:14b');
  assert.deepEqual(valid.headers, { 'x-workspace': 'studio' });
});

test('providers store persists atomically, blocks built-in overwrite/removal, and tracks defaults', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-providers-store-');
  try {
    const storeOptions = { environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory } };
    const initial = await readProvidersConfig(storeOptions);
    assert.equal(initial.defaultProvider, 'crucible');
    assert.deepEqual(initial.providers, {});

    await assert.rejects(
      () => addProviderProfile('openai', { baseUrl: 'https://evil.example/v1', apiKeyEnv: 'X_KEY' }, storeOptions),
      /built-in/,
    );
    await assert.rejects(() => removeProviderProfile('crucible', storeOptions), /built-in/);

    await addProviderProfile('partner', {
      baseUrl: 'https://router.example/v1',
      format: 'openai',
      apiKeyEnv: 'PARTNER_TOKEN',
      defaultModel: 'partner/fast',
    }, { ...storeOptions, setAsDefault: true });

    const updated = await readProvidersConfig(storeOptions);
    assert.equal(updated.defaultProvider, 'partner');
    assert.equal(updated.providers.partner.baseUrl, 'https://router.example/v1');

    if (process.platform !== 'win32') {
      const fileStat = await stat(join(temporaryDirectory, 'providers.json'));
      assert.equal(fileStat.mode & 0o777, 0o600);
    }

    await setDefaultProvider('openrouter', storeOptions);
    const afterDefault = await readProvidersConfig(storeOptions);
    assert.equal(afterDefault.defaultProvider, 'openrouter');

    await setDefaultProvider('partner', storeOptions);
    const removed = await removeProviderProfile('partner', storeOptions);
    assert.equal(removed.defaultProvider, 'crucible');
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('parseRouteTarget preserves colons inside model IDs and resolveRouteChain honors precedence without leaking secrets', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-route-chain-');
  try {
    const storeOptions = { environment: { CRUCIBLE_CONFIG_DIR: temporaryDirectory } };
    const known = new Set(Object.keys(BUILT_IN_PROVIDERS));

    assert.deepEqual(parseRouteTarget('openrouter', known, 'crucible'), { providerName: 'openrouter', model: null });
    assert.deepEqual(parseRouteTarget('openrouter:anthropic/claude-sonnet-5-5:beta', known, 'crucible'), {
      providerName: 'openrouter',
      model: 'anthropic/claude-sonnet-5-5:beta',
    });
    assert.deepEqual(parseRouteTarget('qwen2.5-coder:14b', known, 'ollama'), {
      providerName: 'ollama',
      model: 'qwen2.5-coder:14b',
    });

    await addProviderProfile('gateway', {
      baseUrl: 'https://gw.example/v1',
      format: 'openai',
      apiKeyEnv: 'GW_KEY',
      defaultModel: 'gw-default',
      fallbacks: ['groq:llama-3.3-70b-versatile'],
    }, { ...storeOptions, setAsDefault: true });

    const env = {
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      CRUCIBLE_AI_PROVIDER: 'openrouter',
      CRUCIBLE_AI_MODEL: 'meta-llama/llama-4',
      GW_KEY: 'super-secret-gw-value',
      OPENROUTER_API_KEY: 'super-secret-or-value',
      GROQ_API_KEY: 'super-secret-groq-value',
    };

    const fromEnv = await resolveRouteChain({ environment: env, storeOptions });
    assert.equal(fromEnv.routes[0].name, 'openrouter');
    assert.equal(fromEnv.routes[0].model, 'meta-llama/llama-4');
    assert.equal(resolveRouteApiKey(fromEnv.routes[0], env), 'super-secret-or-value');

    const serializedSummary = JSON.stringify(summarizeRoute(fromEnv.routes[0], env));
    assert.equal(serializedSummary.includes('super-secret'), false);

    const fromCli = await resolveRouteChain({
      provider: 'gateway',
      model: 'qwen2.5-coder:14b',
      modelExplicit: true,
      fallbacks: ['gateway:qwen2.5-coder:14b', 'groq', 'ollama:qwen2.5-coder:7b'],
      environment: env,
      storeOptions,
    });
    assert.equal(fromCli.routes.length, 3);
    assert.equal(fromCli.routes[0].name, 'gateway');
    assert.equal(fromCli.routes[1].name, 'groq');
    assert.equal(fromCli.routes[1].model, 'llama-3.3-70b-versatile');
    assert.equal(fromCli.routes[2].name, 'ollama');
    assert.equal(fromCli.routes[2].model, 'qwen2.5-coder:7b');

    assert.deepEqual(buildAttributionHeaders(fromEnv.routes[0], '0.23.0'), {
      'x-crucible-client': 'cli/0.23.0',
      'http-referer': ATTRIBUTION_REFERER,
      'x-title': ATTRIBUTION_TITLE,
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('crucible providers CLI executes list, add, models, test, default, and remove without leaking keys', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-providers-cli-');
  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (requestUrl.pathname === '/v1/models') {
      assert.equal(request.headers.authorization, 'Bearer test-partner-secret');
      assert.equal(request.headers['http-referer'], ATTRIBUTION_REFERER);
      assert.equal(request.headers['x-title'], ATTRIBUTION_TITLE);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        data: [
          { id: 'partner/free-3d', pricing: { prompt: '0', completion: '0' }, context_length: 131072 },
          { id: 'partner/pro-3d', pricing: { prompt: '0.000001', completion: '0.000003' } },
        ],
      }));
      return;
    }
    response.writeHead(404);
    response.end('Not found');
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;

  try {
    const environment = {
      CRUCIBLE_CONFIG_DIR: temporaryDirectory,
      PARTNER_SECRET_ENV: 'test-partner-secret',
    };
    const captureRun = async argumentsList => {
      const logs = [];
      const errors = [];
      const code = await runProvidersCommand(argumentsList, {
        environment,
        log: line => logs.push(line),
        error: line => errors.push(line),
      });
      return { code, logs, errors };
    };

    const addRun = await captureRun([
      'add', 'partner',
      '--base-url', baseUrl,
      '--format', 'openai',
      '--api-key-env', 'PARTNER_SECRET_ENV',
      '--model', 'partner/free-3d',
      '--attribution',
      '--default',
      '--json',
    ]);
    assert.equal(addRun.code, 0);
    const added = JSON.parse(addRun.logs[0]);
    assert.equal(added.ok, true);
    assert.equal(added.provider.name, 'partner');

    const listRun = await captureRun(['list', '--json']);
    assert.equal(listRun.code, 0);
    assert.equal(listRun.logs[0].includes('test-partner-secret'), false);
    const listed = JSON.parse(listRun.logs[0]);
    assert.equal(listed.defaultProvider, 'partner');
    const partnerEntry = listed.providers.find(item => item.name === 'partner');
    assert.equal(partnerEntry.configured, true);
    assert.equal(partnerEntry.credentialSource, 'env');

    const modelsRun = await captureRun(['models', 'partner', '--free', '--json']);
    assert.equal(modelsRun.code, 0);
    const modelsData = JSON.parse(modelsRun.logs[0]);
    assert.deepEqual(modelsData.models.map(item => item.id), ['partner/free-3d']);

    const testRun = await captureRun(['test', 'partner', '--json']);
    assert.equal(testRun.code, 0);
    const testData = JSON.parse(testRun.logs[0]);
    assert.equal(testData.ok, true);
    assert.equal(testData.modelsCount, 2);

    const removeRun = await captureRun(['remove', 'partner', '--json']);
    assert.equal(removeRun.code, 0);
    const removeData = JSON.parse(removeRun.logs[0]);
    assert.equal(removeData.defaultProvider, 'crucible');

    const storedAfter = JSON.parse(await readFile(join(temporaryDirectory, 'providers.json'), 'utf8'));
    assert.deepEqual(storedAfter.providers, {});

    const profilesAfter = await listProviderProfiles({ environment });
    assert.equal(profilesAfter.defaultProvider, 'crucible');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolveClose => server.close(resolveClose));
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
