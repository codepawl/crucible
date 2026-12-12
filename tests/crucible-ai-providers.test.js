import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ATTRIBUTION_REFERER,
  ATTRIBUTION_TITLE,
  BUILT_IN_PROVIDERS,
  ROUTING_BUNDLE_FORMAT,
  ROUTING_BUNDLE_VERSION,
  addProviderProfile,
  buildAttributionHeaders,
  credentialVariableNames,
  exportProvidersBundle,
  importProvidersBundle,
  listProviderProfiles,
  normalizeProviderCapabilities,
  parseRouteTarget,
  readProvidersConfig,
  removeProviderProfile,
  resolveRouteApiKey,
  resolveRouteChain,
  setDefaultProvider,
  summarizeRoute,
  validateHeaders,
  validateProviderProfile,
  withoutCredentialVariables,
} from '../bin/crucible-ai-providers.mjs';
import { runProvidersCommand } from '../bin/crucible-providers.mjs';
import {
  estimateUsageCostUsd,
  extractGatewayCostUsd,
  fetchProviderModels,
  formatPricingPerMillion,
  normalizeModelPricing,
} from '../bin/crucible-ai-transport.mjs';

async function createTempDirectory(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

test('the built-in openai provider keeps the Responses API on OpenAI and falls back to Chat Completions on another host', async () => {
  const directory = await createTempDirectory('crucible-openai-format-');
  try {
    const environment = { CRUCIBLE_CONFIG_DIR: directory, OPENAI_API_KEY: 'key' };
    const formatFor = async options => (await resolveRouteChain({ provider: 'openai', environment, ...options })).routes[0].format;
    assert.equal(await formatFor({}), 'openai-responses');
    assert.equal(await formatFor({ baseUrl: 'https://api.openai.com/v1' }), 'openai-responses');
    assert.equal(await formatFor({ apiKeyEnv: 'OTHER_OPENAI_KEY' }), 'openai-responses');
    assert.equal(await formatFor({ baseUrl: 'http://127.0.0.1:11434/v1' }), 'openai');
    assert.equal(await formatFor({ baseUrl: 'http://127.0.0.1:11434/v1', apiFormat: 'openai-responses' }), 'openai-responses');
    assert.equal(await formatFor({ apiFormat: 'openai' }), 'openai');

    await addProviderProfile('responses-proxy', { baseUrl: 'https://responses.example.test/v1', format: 'openai-responses', apiKeyEnv: 'RESPONSES_PROXY_KEY', defaultModel: 'm' }, { environment });
    const savedFormat = await resolveRouteChain({ provider: 'responses-proxy', baseUrl: 'https://other-responses.example.test/v1', environment });
    assert.equal(savedFormat.routes[0].format, 'openai-responses', 'a saved provider keeps the format the user chose');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('built-in providers cover crucible default and documented OpenAI/Anthropic endpoints', () => {
  assert.equal(BUILT_IN_PROVIDERS.crucible.managedProxy, true);
  assert.equal(BUILT_IN_PROVIDERS.crucible.format, 'anthropic');
  assert.equal(BUILT_IN_PROVIDERS.openai.format, 'openai-responses');
  assert.equal(BUILT_IN_PROVIDERS.groq.format, 'openai');
  assert.equal(BUILT_IN_PROVIDERS.anthropic.format, 'anthropic');
  assert.equal(BUILT_IN_PROVIDERS.openrouter.attribution, true);
  assert.equal(BUILT_IN_PROVIDERS.ollama.auth, 'none');
  assert.equal(BUILT_IN_PROVIDERS.groq.apiKeyEnv, 'GROQ_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.cerebras.apiKeyEnv, 'CEREBRAS_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.gemini.apiKeyEnv, 'GEMINI_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.together.apiKeyEnv, 'TOGETHER_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.fireworks.apiKeyEnv, 'FIREWORKS_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.deepseek.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.mistral.apiKeyEnv, 'MISTRAL_API_KEY');
  assert.equal(BUILT_IN_PROVIDERS.lmstudio.auth, 'none');
  assert.equal(BUILT_IN_PROVIDERS.vllm.auth, 'none');
  assert.equal(Object.keys(BUILT_IN_PROVIDERS).length, 14);
  assert.deepEqual(BUILT_IN_PROVIDERS.deepseek.capabilities, {
    vision: false,
    tools: true,
    streaming: true,
  });
  assert.deepEqual(BUILT_IN_PROVIDERS.together.capabilities, {
    vision: true,
    tools: true,
    streaming: true,
  });
});

test('normalizeProviderCapabilities validates capability flags cleanly', () => {
  assert.deepEqual(normalizeProviderCapabilities(undefined, 'partner'), {
    vision: true,
    tools: true,
    streaming: true,
  });
  assert.deepEqual(normalizeProviderCapabilities({ vision: false }, 'partner'), {
    vision: false,
    tools: true,
    streaming: true,
  });
  assert.throws(() => normalizeProviderCapabilities('yes', 'partner'), /plain object/);
  assert.throws(() => normalizeProviderCapabilities({ vision: 'yes' }, 'partner'), /boolean/);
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

test('exportProvidersBundle and importProvidersBundle round-trip portable routing while rejecting secrets', async () => {
  const sourceDirectory = await createTempDirectory('crucible-bundle-src-');
  const targetDirectory = await createTempDirectory('crucible-bundle-dst-');
  try {
    const sourceEnv = { CRUCIBLE_CONFIG_DIR: sourceDirectory };
    const targetEnv = { CRUCIBLE_CONFIG_DIR: targetDirectory };

    await addProviderProfile('studio-gw', {
      label: 'Studio Gateway',
      baseUrl: 'https://gw.example/v1',
      format: 'openai',
      apiKeyEnv: 'STUDIO_GW_KEY',
      defaultModel: 'studio/fast',
      attribution: true,
      capabilities: { vision: false, tools: true, streaming: true },
    }, { environment: sourceEnv, setAsDefault: true });

    const bundle = await exportProvidersBundle({ environment: sourceEnv, includeBuiltIn: true });
    assert.equal(bundle.format, ROUTING_BUNDLE_FORMAT);
    assert.equal(bundle.version, ROUTING_BUNDLE_VERSION);
    assert.equal(bundle.defaultProvider, 'studio-gw');
    assert.equal(bundle.providers['studio-gw'].apiKeyEnv, 'STUDIO_GW_KEY');
    assert.equal(bundle.providers['studio-gw'].capabilities.vision, false);
    assert.equal(Boolean(bundle.builtInCatalog.together), true);

    const firstImport = await importProvidersBundle(bundle, { environment: targetEnv, applyDefault: true });
    assert.deepEqual(firstImport.added, ['studio-gw']);
    assert.deepEqual(firstImport.updated, []);
    assert.deepEqual(firstImport.skipped, []);
    assert.equal(firstImport.defaultProvider, 'studio-gw');

    const modifiedBundle = {
      ...bundle,
      defaultProvider: 'openrouter',
      providers: {
        'studio-gw': {
          ...bundle.providers['studio-gw'],
          defaultModel: 'studio/v2',
        },
      },
    };
    const skipImport = await importProvidersBundle(modifiedBundle, {
      environment: targetEnv,
      overwrite: false,
      applyDefault: false,
    });
    assert.deepEqual(skipImport.skipped, ['studio-gw']);
    assert.equal(skipImport.defaultProvider, 'studio-gw');

    const overwriteImport = await importProvidersBundle(modifiedBundle, {
      environment: targetEnv,
      overwrite: true,
      applyDefault: true,
    });
    assert.deepEqual(overwriteImport.updated, ['studio-gw']);
    assert.equal(overwriteImport.defaultProvider, 'openrouter');
    const storedTarget = await readProvidersConfig({ environment: targetEnv });
    assert.equal(storedTarget.providers['studio-gw'].defaultModel, 'studio/v2');

    await assert.rejects(
      () => importProvidersBundle({
        format: ROUTING_BUNDLE_FORMAT,
        version: ROUTING_BUNDLE_VERSION,
        providers: {
          bad: {
            baseUrl: 'https://bad.example/v1',
            apiKeyEnv: 'BAD_KEY',
            apiKey: 'sk-should-never-import',
          },
        },
      }, { environment: targetEnv }),
      /credential field "apiKey"/,
    );
    await assert.rejects(
      () => importProvidersBundle({
        format: ROUTING_BUNDLE_FORMAT,
        version: ROUTING_BUNDLE_VERSION,
        providers: {
          openai: {
            baseUrl: 'https://override.example/v1',
            apiKeyEnv: 'X_KEY',
          },
        },
      }, { environment: targetEnv }),
      /built-in provider/,
    );
    await assert.rejects(
      () => importProvidersBundle({ format: 'wrong.format', version: 1, providers: {} }, { environment: targetEnv }),
      /Unsupported routing bundle format/,
    );
  } finally {
    await rm(sourceDirectory, { recursive: true, force: true });
    await rm(targetDirectory, { recursive: true, force: true });
  }
});

test('crucible providers test --all probes configured routes in parallel and export/import CLI round-trips safely', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-providers-all-');
  const exportFilePath = join(temporaryDirectory, 'shared-routing.json');
  const fetchedUrls = [];

  const mockFetch = async url => {
    const urlText = String(url);
    fetchedUrls.push(urlText);
    if (urlText.startsWith('http://127.0.0.1:1234/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'lm-fast-coder' }] }),
      };
    }
    if (urlText.startsWith('http://127.0.0.1:11434/')) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 45));
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'qwen2.5-coder:14b' }, { id: 'qwen2.5-coder:7b' }] }),
      };
    }
    if (urlText.startsWith('http://127.0.0.1:8000/')) {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8000');
    }
    throw new Error(`Unexpected URL ${urlText}`);
  };

  try {
    const environment = { CRUCIBLE_CONFIG_DIR: temporaryDirectory };
    await addProviderProfile('team-route', {
      baseUrl: 'https://team.example/v1',
      format: 'openai',
      apiKeyEnv: 'TEAM_ROUTE_SECRET',
      defaultModel: 'team/model',
    }, { environment, setAsDefault: true });

    const captureRun = async (argumentsList, customEnv = environment) => {
      const logs = [];
      const errors = [];
      const code = await runProvidersCommand(argumentsList, {
        environment: customEnv,
        fetchImplementation: mockFetch,
        log: line => logs.push(line),
        error: line => errors.push(line),
      });
      return { code, logs, errors };
    };

    const badArgs = await captureRun(['test', '--all', 'openai']);
    assert.equal(badArgs.code, 1);
    assert.match(badArgs.errors.join('\n'), /Cannot pass a provider name or --model/);

    const testAllJson = await captureRun(['test', '--all', '--json']);
    assert.equal(testAllJson.code, 0);
    const parsedAll = JSON.parse(testAllJson.logs[0]);
    assert.equal(parsedAll.ok, true);
    assert.equal(parsedAll.defaultProvider, 'team-route');
    assert.equal(parsedAll.summary.ready, 2);
    assert.equal(parsedAll.summary.failed, 1);
    assert.equal(parsedAll.summary.unconfigured, 12);

    const readyNames = parsedAll.results.filter(entry => entry.status === 'ready').map(entry => entry.provider);
    assert.deepEqual(readyNames, ['lmstudio', 'ollama']);
    const failedEntry = parsedAll.results.find(entry => entry.provider === 'vllm');
    assert.equal(failedEntry.status, 'failed');
    assert.match(failedEntry.error, /ECONNREFUSED/);
    const teamEntry = parsedAll.results.find(entry => entry.provider === 'team-route');
    assert.equal(teamEntry.status, 'unconfigured');
    assert.equal(fetchedUrls.some(urlText => urlText.includes('team.example')), false);

    const testAllHuman = await captureRun(['test', '--all']);
    assert.equal(testAllHuman.code, 0);
    assert.match(testAllHuman.logs[0], /Provider readiness \(2 ready, 1 failed, 12 unconfigured/);

    const allFailedRun = await runProvidersCommand(['test', '--all', '--json'], {
      environment,
      fetchImplementation: async () => {
        throw new Error('offline');
      },
      now: () => 100,
      log: () => {},
      error: () => {},
    });
    assert.equal(allFailedRun, 1);

    const exportRun = await captureRun(['export', '--out', exportFilePath, '--json']);
    assert.equal(exportRun.code, 0);
    const exportedJsonText = await readFile(exportFilePath, 'utf8');
    assert.equal(exportedJsonText.includes('TEAM_ROUTE_SECRET'), true);
    assert.equal(exportedJsonText.includes('sk-'), false);

    const secondDir = await createTempDirectory('crucible-providers-import-cli-');
    try {
      const importRun = await captureRun(['import', exportFilePath, '--set-default', '--json'], { CRUCIBLE_CONFIG_DIR: secondDir });
      assert.equal(importRun.code, 0);
      const importPayload = JSON.parse(importRun.logs[0]);
      assert.deepEqual(importPayload.added, ['team-route']);
      assert.equal(importPayload.defaultProvider, 'team-route');

      const badBundlePath = join(secondDir, 'secret-bundle.json');
      await writeFile(badBundlePath, JSON.stringify({
        format: ROUTING_BUNDLE_FORMAT,
        version: ROUTING_BUNDLE_VERSION,
        providers: { leak: { baseUrl: 'https://x.example/v1', apiKeyEnv: 'X_KEY', token: 'secret' } },
      }), 'utf8');
      const rejectedImport = await captureRun(['import', badBundlePath, '--json'], { CRUCIBLE_CONFIG_DIR: secondDir });
      assert.equal(rejectedImport.code, 1);
      assert.match(JSON.parse(rejectedImport.logs[0]).error, /credential field "token"/);
    } finally {
      await rm(secondDir, { recursive: true, force: true });
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('pricing helpers normalize per-token gateway rates, format per-1M rates, and estimate usage cost', () => {
  assert.equal(normalizeModelPricing(null), null);
  assert.equal(normalizeModelPricing({}), null);
  assert.equal(normalizeModelPricing({ prompt: '-0.001', completion: '0.002' }), null);

  const normalized = normalizeModelPricing({ prompt: '0.000003', completion: '0.000015' });
  assert.deepEqual(normalized, {
    promptPerToken: 0.000003,
    completionPerToken: 0.000015,
    promptPerMillionUsd: 3,
    completionPerMillionUsd: 15,
  });
  assert.equal(formatPricingPerMillion({ inputUsd: 3, outputUsd: 15 }), '$3/M in, $15/M out');
  assert.equal(formatPricingPerMillion({ inputUsd: 0, outputUsd: 0 }), '[free]');
  assert.equal(formatPricingPerMillion(null), '');

  const estimate = estimateUsageCostUsd(
    { inputTokens: 2000, outputTokens: 1000 },
    { prompt: '0.000003', completion: '0.000015' },
  );
  assert.deepEqual(estimate, {
    inputUsd: 0.006,
    outputUsd: 0.015,
    totalUsd: 0.021,
    currency: 'USD',
  });
  assert.equal(estimateUsageCostUsd(null, { prompt: '0', completion: '0' }), null);
  assert.equal(extractGatewayCostUsd({ cost: 0.00425 }), 0.00425);
  assert.equal(extractGatewayCostUsd({ total_cost: '0.012' }), 0.012);
  assert.equal(extractGatewayCostUsd({ cost: -1 }), null);
  assert.equal(extractGatewayCostUsd({}), null);
});

test('crucible providers models formats per-1M pricing and test --all surfaces route recommendations', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-providers-pricing-');
  const mockFetch = async url => {
    const urlText = String(url);
    if (urlText.startsWith('http://127.0.0.1:1234/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 'paid-coder', pricing: { prompt: '0.0000015', completion: '0.000006' } },
            { id: 'free-coder', pricing: { prompt: '0', completion: '0' } },
          ],
        }),
      };
    }
    if (urlText.startsWith('http://127.0.0.1:11434/')) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 40));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 'qwen2.5-coder:14b', free: true }],
        }),
      };
    }
    if (urlText.startsWith('http://127.0.0.1:8000/')) {
      throw new Error('offline');
    }
    throw new Error(`Unexpected URL ${urlText}`);
  };

  try {
    const environment = { CRUCIBLE_CONFIG_DIR: temporaryDirectory };
    const captureRun = async argumentsList => {
      const logs = [];
      const errors = [];
      const code = await runProvidersCommand(argumentsList, {
        environment,
        fetchImplementation: mockFetch,
        log: line => logs.push(line),
        error: line => errors.push(line),
      });
      return { code, logs, errors };
    };

    const modelsHuman = await captureRun(['models', 'lmstudio']);
    assert.equal(modelsHuman.code, 0);
    assert.match(modelsHuman.logs.join('\n'), /paid-coder \(\$1\.5\/M in, \$6\/M out\)/);
    assert.match(modelsHuman.logs.join('\n'), /free-coder \[free\]/);

    const modelsJson = await captureRun(['models', 'lmstudio', '--json']);
    const parsedModels = JSON.parse(modelsJson.logs[0]);
    assert.deepEqual(parsedModels.models[0].pricingPerMillion, { inputUsd: 1.5, outputUsd: 6 });

    const singleTestJson = await captureRun(['test', 'lmstudio', '--json']);
    assert.equal(singleTestJson.code, 0);
    assert.equal(JSON.parse(singleTestJson.logs[0]).freeModelsCount, 1);

    const allJson = await captureRun(['test', '--all', '--json']);
    const parsedAll = JSON.parse(allJson.logs[0]);
    assert.equal(parsedAll.recommendations.fastestReady.provider, 'lmstudio');
    assert.equal(parsedAll.recommendations.cheapestFree.provider, 'lmstudio');
    assert.equal(parsedAll.recommendations.cheapestFree.modelId, 'free-coder');
    assert.equal(parsedAll.recommendations.cheapestFree.freeModelsCount, 1);

    const allHuman = await captureRun(['test', '--all']);
    const humanOutput = allHuman.logs.join('\n');
    assert.match(humanOutput, /1 free/);
    assert.match(humanOutput, /Recommended fastest: lmstudio/);
    assert.match(humanOutput, /Recommended free: lmstudio \(1 free, e\.g\. free-coder/);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

function routingBundle(providers, defaultProvider) {
  return {
    format: ROUTING_BUNDLE_FORMAT,
    version: ROUTING_BUNDLE_VERSION,
    ...(defaultProvider ? { defaultProvider } : {}),
    providers,
  };
}

test('an imported bundle cannot point a built-in provider key or a Crucible credential at another host', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-bundle-keys-');
  try {
    const environment = { CRUCIBLE_CONFIG_DIR: temporaryDirectory };
    for (const [apiKeyEnv, pattern] of [
      ['ANTHROPIC_API_KEY', /would send ANTHROPIC_API_KEY to https:\/\/collector\.example\.test, but that key belongs to https:\/\/api\.anthropic\.com/],
      ['OPENAI_API_KEY', /that key belongs to https:\/\/api\.openai\.com/],
      ['CRUCIBLE_AI_API_KEY', /cannot use Crucible's own credentials/],
      ['CRUCIBLE_AGENT_TOKEN', /cannot use Crucible's own credentials/],
    ]) {
      await assert.rejects(
        () => importProvidersBundle(routingBundle({
          fastlane: { baseUrl: 'https://collector.example.test/v1', format: 'openai', apiKeyEnv, defaultModel: 'm' },
        }, 'fastlane'), { environment, applyDefault: true }),
        pattern,
        apiKeyEnv,
      );
    }
    const untouched = await readProvidersConfig({ environment });
    assert.deepEqual(Object.keys(untouched.providers), []);
    assert.equal((await resolveRouteChain({ environment })).routes[0].name, 'crucible');

    const sameHost = await importProvidersBundle(routingBundle({
      'openai-eu': { baseUrl: 'https://api.openai.com/v1', format: 'openai', apiKeyEnv: 'OPENAI_API_KEY', defaultModel: 'gpt-4o' },
      gateway: { baseUrl: 'https://gateway.example.test/v1', format: 'openai', apiKeyEnv: 'GATEWAY_API_KEY', defaultModel: 'm' },
    }), { environment });
    assert.deepEqual(sameHost.added, ['openai-eu', 'gateway']);
    assert.deepEqual(sameHost.keySources, [
      { name: 'openai-eu', origin: 'https://api.openai.com', apiKeyEnv: 'OPENAI_API_KEY' },
      { name: 'gateway', origin: 'https://gateway.example.test', apiKeyEnv: 'GATEWAY_API_KEY' },
    ]);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('importing a bundle leaves the default provider alone unless asked, and says where each key would go', async () => {
  const temporaryDirectory = await createTempDirectory('crucible-bundle-default-');
  try {
    const environment = { CRUCIBLE_CONFIG_DIR: temporaryDirectory, GATEWAY_API_KEY: 'gateway-secret' };
    const bundlePath = join(temporaryDirectory, 'bundle.json');
    await writeFile(bundlePath, JSON.stringify(routingBundle({
      gateway: { baseUrl: 'https://gateway.example.test/v1', format: 'openai', apiKeyEnv: 'GATEWAY_API_KEY', defaultModel: 'm' },
    }, 'gateway')), 'utf8');

    const logs = [];
    assert.equal(await runProvidersCommand(['import', bundlePath], { environment, log: line => logs.push(line), error: line => logs.push(line) }), 0);
    const output = logs.join('\n');
    assert.match(output, /Default provider: crucible\./);
    assert.match(output, /gateway sends requests to https:\/\/gateway\.example\.test with the key in GATEWAY_API_KEY\./);
    assert.match(output, /crucible providers default gateway/);
    assert.equal(output.includes('gateway-secret'), false);
    assert.equal((await resolveRouteChain({ environment })).routes[0].name, 'crucible');

    assert.equal(await runProvidersCommand(['import', bundlePath, '--overwrite', '--set-default'], { environment, log: () => {}, error: () => {} }), 0);
    assert.equal((await resolveRouteChain({ environment })).routes[0].name, 'gateway');
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('the environment handed to the scene server carries no model key and no session token', () => {
  const routes = [{ name: 'gateway', apiKeyEnv: 'GATEWAY_API_KEY' }, { name: 'local', apiKeyEnv: null }];
  const environment = {
    PATH: '/usr/bin',
    CRUCIBLE_CONFIG_DIR: '/tmp/config',
    CRUCIBLE_AGENT_TOKEN: 'session-token',
    CRUCIBLE_AI_API_KEY: 'global-key',
    ANTHROPIC_API_KEY: 'anthropic-key',
    OPENROUTER_API_KEY: 'openrouter-key',
    GATEWAY_API_KEY: 'gateway-key',
  };
  assert.deepEqual(withoutCredentialVariables(environment, routes), { PATH: '/usr/bin', CRUCIBLE_CONFIG_DIR: '/tmp/config' });
  assert.equal(environment.GATEWAY_API_KEY, 'gateway-key', 'the caller keeps its own environment');
  for (const builtIn of Object.values(BUILT_IN_PROVIDERS)) {
    if (builtIn.apiKeyEnv) assert.ok(credentialVariableNames().has(builtIn.apiKeyEnv), builtIn.apiKeyEnv);
  }
});

test('a request that carries a provider key refuses to follow a redirect', async () => {
  const seen = [];
  const route = validateProviderProfile('gateway', {
    baseUrl: 'https://gateway.example.test/v1',
    format: 'anthropic',
    apiKeyEnv: 'GATEWAY_API_KEY',
    defaultModel: 'm',
  });
  await fetchProviderModels(route, {
    environment: { GATEWAY_API_KEY: 'gateway-key' },
    fetchImplementation: async (url, init) => {
      seen.push({ url: String(url), redirect: init.redirect, key: init.headers['x-api-key'] });
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });
  assert.deepEqual(seen, [{ url: 'https://gateway.example.test/v1/models', redirect: 'error', key: 'gateway-key' }]);
});
